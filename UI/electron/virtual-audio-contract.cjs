// 修改原因：应用端与自研驱动若各自硬编码端点名称，后续改名会导致自动发现静默失效。
// 达成目标：集中声明 TriggerPad 虚拟音频端点契约，并提供可独立测试的识别函数。
const virtualAudioContract = Object.freeze({
  hardwareId: 'ROOT\\TRIGGERPADVIRTUALAUDIO',
  renderEndpointName: 'TriggerPad Virtual Input',
  captureEndpointName: 'TriggerPad Virtual Microphone',
  sampleRate: 48000,
  channels: 2,
  bitsPerSample: 32,
  sampleFormat: 'IEEE_FLOAT',
})

function findTriggerPadVirtualInput(devices) {
  // 修改原因：Windows 端点 ID 在驱动重装后可能变化，不能把历史 ID 当作产品身份。
  // 达成目标：使用稳定的友好名称重新发现自研播放端，并容忍名称大小写差异。
  const expectedName = virtualAudioContract.renderEndpointName.toLocaleLowerCase('en-US')
  return (devices || []).find(device =>
    typeof device?.Name === 'string' &&
    device.Name.trim().toLocaleLowerCase('en-US') === expectedName
  ) || null
}

module.exports = { virtualAudioContract, findTriggerPadVirtualInput }
