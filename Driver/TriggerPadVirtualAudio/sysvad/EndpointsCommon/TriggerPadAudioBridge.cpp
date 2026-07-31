#include "TriggerPadAudioBridge.h"

namespace
{
    // 修改原因：第一版驱动契约固定为 48 kHz、双声道、32 位浮点，每帧固定 8 字节。
    // 达成目标：所有读写都按完整音频帧对齐，避免半帧数据造成声道错位和持续噪声。
    constexpr ULONG TriggerPadFrameBytes = 2 * sizeof(float);

    // 修改原因：环形缓冲过大会增加队友听到音效的延迟，过小则无法覆盖常见 10 至 20 毫秒调度抖动。
    // 达成目标：使用 50 毫秒容量，把驱动侧排队延迟限制在 ADR-0003 的目标上限内。
    constexpr ULONG TriggerPadBridgeCapacity =
        48000 * TriggerPadFrameBytes * 50 / 1000;

    KSPIN_LOCK g_TriggerPadBridgeLock;
    UCHAR g_TriggerPadBridgeBuffer[TriggerPadBridgeCapacity];
    ULONG g_TriggerPadBridgeReadOffset = 0;
    ULONG g_TriggerPadBridgeWriteOffset = 0;
    ULONG g_TriggerPadBridgeStoredBytes = 0;

    ULONG AlignToFrame(ULONG byteCount)
    {
        return byteCount - (byteCount % TriggerPadFrameBytes);
    }

    VOID CopyIntoRing(_In_reads_bytes_(byteCount) const UCHAR* source, ULONG byteCount)
    {
        const ULONG firstPart = min(
            byteCount,
            TriggerPadBridgeCapacity - g_TriggerPadBridgeWriteOffset);
        RtlCopyMemory(
            g_TriggerPadBridgeBuffer + g_TriggerPadBridgeWriteOffset,
            source,
            firstPart);
        if (byteCount > firstPart)
        {
            RtlCopyMemory(
                g_TriggerPadBridgeBuffer,
                source + firstPart,
                byteCount - firstPart);
        }
        g_TriggerPadBridgeWriteOffset =
            (g_TriggerPadBridgeWriteOffset + byteCount) % TriggerPadBridgeCapacity;
    }

    VOID CopyFromRing(_Out_writes_bytes_(byteCount) UCHAR* destination, ULONG byteCount)
    {
        const ULONG firstPart = min(
            byteCount,
            TriggerPadBridgeCapacity - g_TriggerPadBridgeReadOffset);
        RtlCopyMemory(
            destination,
            g_TriggerPadBridgeBuffer + g_TriggerPadBridgeReadOffset,
            firstPart);
        if (byteCount > firstPart)
        {
            RtlCopyMemory(
                destination + firstPart,
                g_TriggerPadBridgeBuffer,
                byteCount - firstPart);
        }
        g_TriggerPadBridgeReadOffset =
            (g_TriggerPadBridgeReadOffset + byteCount) % TriggerPadBridgeCapacity;
    }
}

VOID TriggerPadAudioBridgeInitialize()
{
    // 修改原因：音频流的位置更新可能由不同 DPC 并发调用，零初始化变量不能替代显式同步初始化。
    // 达成目标：在驱动加载阶段建立自旋锁并清空历史状态，首次捕获只能读到静音或新数据。
    KeInitializeSpinLock(&g_TriggerPadBridgeLock);
    RtlZeroMemory(g_TriggerPadBridgeBuffer, sizeof(g_TriggerPadBridgeBuffer));
    g_TriggerPadBridgeReadOffset = 0;
    g_TriggerPadBridgeWriteOffset = 0;
    g_TriggerPadBridgeStoredBytes = 0;
}

VOID TriggerPadAudioBridgeWrite(
    _In_reads_bytes_(byteCount) const UCHAR* source,
    _In_ ULONG byteCount
)
{
    if (source == nullptr || byteCount == 0)
    {
        return;
    }

    byteCount = AlignToFrame(byteCount);
    if (byteCount == 0)
    {
        return;
    }

    // 修改原因：单次位置推进若超过总容量，保留旧数据只会增加延迟且最终仍会被覆盖。
    // 达成目标：只保留最新的 50 毫秒完整帧，并将写指针从确定位置重新开始。
    if (byteCount >= TriggerPadBridgeCapacity)
    {
        source += byteCount - TriggerPadBridgeCapacity;
        byteCount = TriggerPadBridgeCapacity;
    }

    KIRQL oldIrql;
    KeAcquireSpinLock(&g_TriggerPadBridgeLock, &oldIrql);

    const ULONG freeBytes = TriggerPadBridgeCapacity - g_TriggerPadBridgeStoredBytes;
    if (byteCount > freeBytes)
    {
        // 修改原因：实时音频线程不能等待慢速消费者，否则会反向阻塞 Windows 音频引擎。
        // 达成目标：溢出时丢弃最旧帧，始终优先传递最新声音并维持有界延迟。
        const ULONG discardBytes = byteCount - freeBytes;
        g_TriggerPadBridgeReadOffset =
            (g_TriggerPadBridgeReadOffset + discardBytes) % TriggerPadBridgeCapacity;
        g_TriggerPadBridgeStoredBytes -= discardBytes;
    }

    CopyIntoRing(source, byteCount);
    g_TriggerPadBridgeStoredBytes += byteCount;

    KeReleaseSpinLock(&g_TriggerPadBridgeLock, oldIrql);
}

VOID TriggerPadAudioBridgeRead(
    _Out_writes_bytes_(byteCount) UCHAR* destination,
    _In_ ULONG byteCount
)
{
    if (destination == nullptr || byteCount == 0)
    {
        return;
    }

    // 修改原因：捕获端在 TriggerPad 未运行、渲染暂停或发生调度欠载时仍必须持续返回确定数据。
    // 达成目标：先将整个目标区清零；环形缓冲中有多少完整帧就覆盖多少，其余保持静音。
    RtlZeroMemory(destination, byteCount);
    const ULONG alignedByteCount = AlignToFrame(byteCount);
    if (alignedByteCount == 0)
    {
        return;
    }

    KIRQL oldIrql;
    KeAcquireSpinLock(&g_TriggerPadBridgeLock, &oldIrql);

    const ULONG readableBytes = min(alignedByteCount, g_TriggerPadBridgeStoredBytes);
    if (readableBytes > 0)
    {
        CopyFromRing(destination, readableBytes);
        g_TriggerPadBridgeStoredBytes -= readableBytes;
    }

    KeReleaseSpinLock(&g_TriggerPadBridgeLock, oldIrql);
}
