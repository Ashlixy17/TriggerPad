/*++

Copyright (c) Microsoft Corporation All Rights Reserved

Module Name:

    minipairs.h

Abstract:

    TriggerPad 虚拟播放端和虚拟麦克风的最小端点配对定义。

--*/

#ifndef _SYSVAD_MINIPAIRS_H_
#define _SYSVAD_MINIPAIRS_H_

// 修改原因：上游 SysVAD 同时引入耳机、HDMI、SPDIF、麦克风阵列和关键词检测端点。
// 达成目标：编译单元只保留 TriggerPad 实际注册的一组渲染端和一组采集端。
#include "speakertopo.h"
#include "speakertoptable.h"
#include "speakerwavtable.h"
#include "micintopo.h"
#include "micintoptable.h"
#include "micinwavtable.h"
#include "triggerpadformats.h"

NTSTATUS
CreateMiniportWaveRTSYSVAD
(
    _Out_       PUNKNOWN *,
    _In_        REFCLSID,
    _In_opt_    PUNKNOWN,
    _In_        POOL_FLAGS,
    _In_        PUNKNOWN,
    _In_opt_    PVOID,
    _In_        PENDPOINT_MINIPAIR
);

NTSTATUS
CreateMiniportTopologySYSVAD
(
    _Out_       PUNKNOWN *,
    _In_        REFCLSID,
    _In_opt_    PUNKNOWN,
    _In_        POOL_FLAGS,
    _In_        PUNKNOWN,
    _In_opt_    PVOID,
    _In_        PENDPOINT_MINIPAIR
);

// 修改原因：Windows 音频引擎需要 WaveRT 包大小约束来选择稳定的处理周期。
// 达成目标：渲染和采集端均使用 2 毫秒最小周期，兼顾交互延迟与调度开销。
static struct
{
    KSAUDIO_PACKETSIZE_CONSTRAINTS2 TransportPacketConstraints;
} TriggerPadWaveRtPacketSizeConstraints =
{
    {
        2 * HNSTIME_PER_MILLISECOND,
        FILE_BYTE_ALIGNMENT,
        0,
        1,
        {
            STATIC_AUDIO_SIGNALPROCESSINGMODE_DEFAULT,
            0,
            2 * HNSTIME_PER_MILLISECOND
        }
    }
};

static
const SYSVAD_DEVPROPERTY TriggerPadWaveFilterInterfaceProperties[] =
{
    {
        &DEVPKEY_KsAudio_PacketSize_Constraints2,
        DEVPROP_TYPE_BINARY,
        sizeof(TriggerPadWaveRtPacketSizeConstraints),
        &TriggerPadWaveRtPacketSizeConstraints
    }
};

// 修改原因：虚拟播放端只需把系统渲染流交给 WaveRT 数据桥，不连接真实扬声器硬件。
// 达成目标：复用成熟的 Speaker 拓扑描述，同时将渲染数据送入 TriggerPad 环形缓冲。
static
PHYSICALCONNECTIONTABLE TriggerPadRenderPhysicalConnections[] =
{
    {
        KSPIN_TOPO_WAVEOUT_SOURCE,
        KSPIN_WAVE_RENDER_SOURCE,
        CONNECTIONTYPE_WAVE_OUTPUT
    }
};

static
ENDPOINT_MINIPAIR TriggerPadRenderMiniports =
{
    eSpeakerDevice,
    L"TopologySpeaker",
    NULL,
    CreateMiniportTopologySYSVAD,
    &SpeakerTopoMiniportFilterDescriptor,
    0,
    NULL,
    L"WaveSpeaker",
    NULL,
    CreateMiniportWaveRTSYSVAD,
    &SpeakerWaveMiniportFilterDescriptor,
    ARRAYSIZE(TriggerPadWaveFilterInterfaceProperties),
    TriggerPadWaveFilterInterfaceProperties,
    2,
    TriggerPadRenderFormatsAndModes,
    SIZEOF_ARRAY(TriggerPadRenderFormatsAndModes),
    TriggerPadRenderPhysicalConnections,
    SIZEOF_ARRAY(TriggerPadRenderPhysicalConnections),
    ENDPOINT_LOOPBACK_SUPPORTED,
    NULL,
    0,
    NULL
};

// 修改原因：虚拟麦克风需要把同一环形缓冲暴露给系统采集客户端。
// 达成目标：复用 MicIn 拓扑控制，并以双声道浮点格式向游戏和语音软件供数。
static
PHYSICALCONNECTIONTABLE TriggerPadCapturePhysicalConnections[] =
{
    {
        KSPIN_TOPO_BRIDGE,
        KSPIN_WAVE_BRIDGE,
        CONNECTIONTYPE_TOPOLOGY_OUTPUT
    }
};

static
ENDPOINT_MINIPAIR TriggerPadCaptureMiniports =
{
    eMicInDevice,
    L"TopologyMicIn",
    NULL,
    CreateMiniportTopologySYSVAD,
    &MicInTopoMiniportFilterDescriptor,
    0,
    NULL,
    L"WaveMicIn",
    NULL,
    CreateMiniportWaveRTSYSVAD,
    &MicInWaveMiniportFilterDescriptor,
    ARRAYSIZE(TriggerPadWaveFilterInterfaceProperties),
    TriggerPadWaveFilterInterfaceProperties,
    2,
    TriggerPadCaptureFormatsAndModes,
    SIZEOF_ARRAY(TriggerPadCaptureFormatsAndModes),
    TriggerPadCapturePhysicalConnections,
    SIZEOF_ARRAY(TriggerPadCapturePhysicalConnections),
    ENDPOINT_NO_FLAGS,
    NULL,
    0,
    NULL
};

// 修改原因：适配器会遍历这两个数组并为每个条目注册 Wave 与 Topology miniport。
// 达成目标：运行时严格只创建 TriggerPad 的两个产品端点。
static
PENDPOINT_MINIPAIR g_RenderEndpoints[] =
{
    &TriggerPadRenderMiniports
};

#define g_cRenderEndpoints (SIZEOF_ARRAY(g_RenderEndpoints))

static
PENDPOINT_MINIPAIR g_CaptureEndpoints[] =
{
    &TriggerPadCaptureMiniports
};

#define g_cCaptureEndpoints (SIZEOF_ARRAY(g_CaptureEndpoints))

#define g_MaxMiniports ((g_cRenderEndpoints + g_cCaptureEndpoints) * 2)

#endif // _SYSVAD_MINIPAIRS_H_
