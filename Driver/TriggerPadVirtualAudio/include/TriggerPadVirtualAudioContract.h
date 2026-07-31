#pragma once

// 修改原因：虚拟播放端和虚拟录音端必须在驱动、INF 与应用之间使用相同身份。
// 达成目标：集中定义稳定端点名称；驱动重装只改变 Windows 端点 ID，不改变产品名称。
#define TRIGGERPAD_VIRTUAL_AUDIO_HARDWARE_ID      L"ROOT\\TRIGGERPADVIRTUALAUDIO"
#define TRIGGERPAD_VIRTUAL_RENDER_ENDPOINT_NAME   L"TriggerPad Virtual Input"
#define TRIGGERPAD_VIRTUAL_CAPTURE_ENDPOINT_NAME  L"TriggerPad Virtual Microphone"

// 修改原因：用户态混音器与 WaveRT 引脚格式不一致时会触发额外重采样并扩大延迟。
// 达成目标：驱动第一版只暴露 48 kHz、双声道、32 位浮点基准格式，先保证链路稳定。
#define TRIGGERPAD_AUDIO_SAMPLE_RATE      48000
#define TRIGGERPAD_AUDIO_CHANNEL_COUNT    2
#define TRIGGERPAD_AUDIO_BITS_PER_SAMPLE  32

// 修改原因：根枚举设备需要跨版本稳定的硬件身份，不能依赖显示名称参与安装匹配。
// 达成目标：为 INF、安装器和卸载流程提供唯一且可追踪的设备标识。
#define TRIGGERPAD_VIRTUAL_AUDIO_COMPONENT_ID L"{B1A39B46-28B5-4F01-AFE0-79C7AA53DC91}"
