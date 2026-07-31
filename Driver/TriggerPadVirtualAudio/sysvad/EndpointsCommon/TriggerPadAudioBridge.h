#pragma once

#include <ntddk.h>

// 修改原因：SysVAD 的渲染流和捕获流原本分别保存文件与生成测试音，彼此没有数据连接。
// 达成目标：提供一个只负责 PCM 帧搬运的内核桥接接口，让播放端数据能够被录音端读取。
VOID TriggerPadAudioBridgeInitialize();

VOID TriggerPadAudioBridgeWrite(
    _In_reads_bytes_(byteCount) const UCHAR* source,
    _In_ ULONG byteCount
);

VOID TriggerPadAudioBridgeRead(
    _Out_writes_bytes_(byteCount) UCHAR* destination,
    _In_ ULONG byteCount
);
