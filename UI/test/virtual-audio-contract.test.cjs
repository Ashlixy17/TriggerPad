const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { virtualAudioContract, findTriggerPadVirtualInput } = require('../electron/virtual-audio-contract.cjs')

test('只把约定名称的播放端识别为 TriggerPad 内置虚拟输入', () => {
  // 修改原因：默认扬声器或第三方虚拟声卡若被误认，会把事件音效发送到错误设备。
  // 达成目标：只有稳定的产品端点名称能够触发内置驱动自动发现。
  const devices = [
    { Id: 'speaker', Name: 'Speakers' },
    { Id: 'third-party', Name: 'CABLE Input' },
    { Id: 'triggerpad', Name: 'TriggerPad Virtual Input' },
  ]

  assert.equal(findTriggerPadVirtualInput(devices)?.Id, 'triggerpad')
  assert.equal(findTriggerPadVirtualInput([{ Id: 'speaker', Name: 'Speakers' }]), null)
})

test('应用契约与驱动共享头文件中的端点名称和格式保持一致', () => {
  // 修改原因：驱动尚未进入同一构建链，跨语言常量存在独立修改后漂移的风险。
  // 达成目标：在普通前端测试中提前阻止端点名称、采样率或声道数不一致。
  const headerPath = path.join(__dirname, '..', '..', 'Driver', 'TriggerPadVirtualAudio', 'include', 'TriggerPadVirtualAudioContract.h')
  const header = fs.readFileSync(headerPath, 'utf8')

  assert.match(header, new RegExp(`L"${virtualAudioContract.renderEndpointName}"`))
  assert.match(header, new RegExp(`L"${virtualAudioContract.captureEndpointName}"`))
  assert.match(header, new RegExp(`TRIGGERPAD_AUDIO_SAMPLE_RATE\\s+${virtualAudioContract.sampleRate}`))
  assert.match(header, new RegExp(`TRIGGERPAD_AUDIO_CHANNEL_COUNT\\s+${virtualAudioContract.channels}`))
  assert.match(header, new RegExp(`TRIGGERPAD_AUDIO_BITS_PER_SAMPLE\\s+${virtualAudioContract.bitsPerSample}`))
})
