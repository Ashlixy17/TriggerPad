const test = require('node:test')
const assert = require('node:assert/strict')
const {
  NORMALIZED_WEIGHT_MODE,
  PERCENTAGE_TOTAL_MODE,
  calculateProbabilities,
  convertBindingsForMode,
  normalizeProbabilityMode,
  readAudioBindings,
  selectAudioBinding,
  validateAudioBindings,
} = require('../electron/event-audio-bindings.cjs')

const safeFileName = value => /^[^/\\]+\.mp3$/i.test(value)

test('旧 AudioName 会迁移为概率 100 的单项绑定', () => {
  assert.deepEqual(readAudioBindings({ AudioName: 'legacy.mp3' }), [
    { AudioName: 'legacy.mp3', Weight: 100 },
  ])
  assert.deepEqual(readAudioBindings({ AudioName: null }), [])
})

test('绑定校验限制数量、重复文件名和概率范围', () => {
  assert.throws(
    () => validateAudioBindings([
      { AudioName: 'same.mp3', Weight: 50 },
      { AudioName: 'SAME.mp3', Weight: 50 },
    ], NORMALIZED_WEIGHT_MODE, safeFileName),
    /重复绑定/,
  )
  assert.throws(
    () => validateAudioBindings([{ AudioName: 'one.mp3', Weight: 101 }], NORMALIZED_WEIGHT_MODE, safeFileName),
    /0 至 100/,
  )
  assert.throws(
    () => validateAudioBindings(Array.from({ length: 6 }, (_, index) => ({ AudioName: `${index}.mp3`, Weight: 1 })), NORMALIZED_WEIGHT_MODE, safeFileName),
    /最多绑定 5 个/,
  )
})

test('空绑定允许保存，非空绑定不能全部为零', () => {
  assert.deepEqual(validateAudioBindings([], NORMALIZED_WEIGHT_MODE, safeFileName), [])
  assert.throws(
    () => validateAudioBindings([{ AudioName: 'silent.mp3', Weight: 0 }], NORMALIZED_WEIGHT_MODE, safeFileName),
    /至少一个音频/,
  )
})

test('单音频概率 25 会保留 75% 不播放概率', () => {
  const bindings = [{ AudioName: 'one.mp3', Weight: 25 }]
  const model = calculateProbabilities(bindings, NORMALIZED_WEIGHT_MODE)
  assert.equal(model.bindings[0].probability, 0.25)
  assert.equal(model.noPlaybackProbability, 0.75)
  assert.equal(selectAudioBinding(bindings, NORMALIZED_WEIGHT_MODE, 0.249)?.AudioName, 'one.mp3')
  assert.equal(selectAudioBinding(bindings, NORMALIZED_WEIGHT_MODE, 0.25), null)
})

test('自动归一模式仅在合计超过 100 时压缩概率', () => {
  const model = calculateProbabilities([
    { AudioName: 'one.mp3', Weight: 100 },
    { AudioName: 'two.mp3', Weight: 100 },
  ], NORMALIZED_WEIGHT_MODE)
  assert.deepEqual(model.bindings.map(binding => binding.probability), [0.5, 0.5])
  assert.equal(model.noPlaybackProbability, 0)
})

test('百分比合计模式允许不足 100 并拒绝超过 100', () => {
  assert.doesNotThrow(() => validateAudioBindings([
    { AudioName: 'one.mp3', Weight: 20 },
    { AudioName: 'two.mp3', Weight: 30 },
  ], PERCENTAGE_TOTAL_MODE, safeFileName))
  assert.throws(() => validateAudioBindings([
    { AudioName: 'one.mp3', Weight: 60 },
    { AudioName: 'two.mp3', Weight: 41 },
  ], PERCENTAGE_TOTAL_MODE, safeFileName), /不能超过 100/)
})

test('切换到百分比模式时使用最大余数法换算超额权重', () => {
  const converted = convertBindingsForMode([
    { AudioName: 'one.mp3', Weight: 100 },
    { AudioName: 'two.mp3', Weight: 100 },
    { AudioName: 'three.mp3', Weight: 100 },
  ], NORMALIZED_WEIGHT_MODE, PERCENTAGE_TOTAL_MODE)
  assert.deepEqual(converted.map(binding => binding.Weight), [34, 33, 33])
  assert.equal(converted.reduce((sum, binding) => sum + binding.Weight, 0), 100)
})

test('未知概率模式回退为权重自动归一', () => {
  assert.equal(normalizeProbabilityMode('unknown'), NORMALIZED_WEIGHT_MODE)
})
