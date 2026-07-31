/*++

Copyright (c) TriggerPad contributors.

Module Name:

    triggerpadformats.h

Abstract:

    TriggerPad 虚拟播放端与虚拟麦克风共享的音频格式定义。

--*/

#ifndef _TRIGGERPAD_FORMATS_H_
#define _TRIGGERPAD_FORMATS_H_

// 修改原因：驱动内部环形缓冲按 48 kHz、双声道、32 位浮点帧读写，不能继续暴露 SysVAD 示例的多种 PCM 格式。
// 达成目标：渲染端和采集端只协商一种与数据桥完全一致的格式，避免声道数或帧字节数不匹配。
static
KSDATAFORMAT_WAVEFORMATEXTENSIBLE TriggerPadSharedFormats[] =
{
    {
        {
            sizeof(KSDATAFORMAT_WAVEFORMATEXTENSIBLE),
            0,
            0,
            0,
            STATICGUIDOF(KSDATAFORMAT_TYPE_AUDIO),
            STATICGUIDOF(KSDATAFORMAT_SUBTYPE_IEEE_FLOAT),
            STATICGUIDOF(KSDATAFORMAT_SPECIFIER_WAVEFORMATEX)
        },
        {
            {
                WAVE_FORMAT_EXTENSIBLE,
                2,
                48000,
                384000,
                8,
                32,
                sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX)
            },
            32,
            KSAUDIO_SPEAKER_STEREO,
            STATICGUIDOF(KSDATAFORMAT_SUBTYPE_IEEE_FLOAT)
        }
    }
};

// 修改原因：游戏、语音软件与 Windows 音频引擎可能以不同处理模式打开端点。
// 达成目标：常用模式全部落到同一共享格式，既保留兼容性，也不引入驱动内格式转换。
static
MODE_AND_DEFAULT_FORMAT TriggerPadRenderModes[] =
{
    { STATIC_AUDIO_SIGNALPROCESSINGMODE_RAW,            &TriggerPadSharedFormats[0].DataFormat },
    { STATIC_AUDIO_SIGNALPROCESSINGMODE_DEFAULT,        &TriggerPadSharedFormats[0].DataFormat },
    { STATIC_AUDIO_SIGNALPROCESSINGMODE_MEDIA,          &TriggerPadSharedFormats[0].DataFormat },
    { STATIC_AUDIO_SIGNALPROCESSINGMODE_MOVIE,          &TriggerPadSharedFormats[0].DataFormat },
    { STATIC_AUDIO_SIGNALPROCESSINGMODE_COMMUNICATIONS, &TriggerPadSharedFormats[0].DataFormat },
    { STATIC_AUDIO_SIGNALPROCESSINGMODE_NOTIFICATION,   &TriggerPadSharedFormats[0].DataFormat }
};

static
MODE_AND_DEFAULT_FORMAT TriggerPadCaptureModes[] =
{
    { STATIC_AUDIO_SIGNALPROCESSINGMODE_RAW,            &TriggerPadSharedFormats[0].DataFormat },
    { STATIC_AUDIO_SIGNALPROCESSINGMODE_DEFAULT,        &TriggerPadSharedFormats[0].DataFormat },
    { STATIC_AUDIO_SIGNALPROCESSINGMODE_SPEECH,         &TriggerPadSharedFormats[0].DataFormat },
    { STATIC_AUDIO_SIGNALPROCESSINGMODE_COMMUNICATIONS, &TriggerPadSharedFormats[0].DataFormat }
};

// 修改原因：Speaker WaveRT 描述符仍包含系统、卸载、回环、桥接和音频引擎五类槽位。
// 达成目标：保持 SysVAD 描述符索引稳定，同时把所有可流式槽位限制为 TriggerPad 的单一格式。
static
PIN_DEVICE_FORMATS_AND_MODES TriggerPadRenderFormatsAndModes[] =
{
    {
        SystemRenderPin,
        TriggerPadSharedFormats,
        SIZEOF_ARRAY(TriggerPadSharedFormats),
        TriggerPadRenderModes,
        SIZEOF_ARRAY(TriggerPadRenderModes)
    },
    {
        OffloadRenderPin,
        TriggerPadSharedFormats,
        SIZEOF_ARRAY(TriggerPadSharedFormats),
        TriggerPadRenderModes,
        SIZEOF_ARRAY(TriggerPadRenderModes)
    },
    {
        RenderLoopbackPin,
        TriggerPadSharedFormats,
        SIZEOF_ARRAY(TriggerPadSharedFormats),
        NULL,
        0
    },
    {
        BridgePin,
        NULL,
        0,
        NULL,
        0
    },
    {
        NoPin,
        TriggerPadSharedFormats,
        SIZEOF_ARRAY(TriggerPadSharedFormats),
        NULL,
        0
    }
};

// 修改原因：MicIn WaveRT 描述符包含一个拓扑桥接槽位和一个系统采集槽位。
// 达成目标：虚拟麦克风只向 Windows 暴露与环形缓冲一致的采集格式。
static
PIN_DEVICE_FORMATS_AND_MODES TriggerPadCaptureFormatsAndModes[] =
{
    {
        BridgePin,
        NULL,
        0,
        NULL,
        0
    },
    {
        SystemCapturePin,
        TriggerPadSharedFormats,
        SIZEOF_ARRAY(TriggerPadSharedFormats),
        TriggerPadCaptureModes,
        SIZEOF_ARRAY(TriggerPadCaptureModes)
    }
};

#endif // _TRIGGERPAD_FORMATS_H_
