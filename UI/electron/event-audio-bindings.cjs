const MAX_AUDIO_BINDINGS = 5
const NORMALIZED_WEIGHT_MODE = 'normalized-weight'
const PERCENTAGE_TOTAL_MODE = 'percentage-total'
const DEFAULT_BINDING_WEIGHT = 100

const probabilityModes = new Set([NORMALIZED_WEIGHT_MODE, PERCENTAGE_TOTAL_MODE])

function normalizeProbabilityMode(value) {
  return probabilityModes.has(value) ? value : NORMALIZED_WEIGHT_MODE
}

function normalizeAudioName(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeWeight(value) {
  const number = Number(value)
  return Number.isInteger(number) ? number : Number.NaN
}

function readAudioBindings(eventConfig) {
  if (Array.isArray(eventConfig?.AudioBindings)) {
    return eventConfig.AudioBindings
      .map(binding => ({
        AudioName: normalizeAudioName(binding?.AudioName),
        Weight: normalizeWeight(binding?.Weight),
      }))
      .filter(binding => binding.AudioName)
  }

  const legacyAudioName = normalizeAudioName(eventConfig?.AudioName)
  return legacyAudioName ? [{ AudioName: legacyAudioName, Weight: DEFAULT_BINDING_WEIGHT }] : []
}

function validateAudioBindings(bindings, mode, isSafeAudioFileName) {
  if (!Array.isArray(bindings)) throw new Error('音频绑定必须是数组')
  if (bindings.length > MAX_AUDIO_BINDINGS) throw new Error(`每个事件最多绑定 ${MAX_AUDIO_BINDINGS} 个音频`)

  const normalized = bindings
    .map(binding => ({
      AudioName: normalizeAudioName(binding?.AudioName),
      Weight: normalizeWeight(binding?.Weight),
    }))
    .filter(binding => binding.AudioName)

  const names = new Set()
  for (const binding of normalized) {
    if (typeof isSafeAudioFileName === 'function' && !isSafeAudioFileName(binding.AudioName)) {
      throw new Error(`音频文件名无效：${binding.AudioName}`)
    }
    const key = binding.AudioName.toLocaleLowerCase('zh-CN')
    if (names.has(key)) throw new Error(`同一事件不能重复绑定音频：${binding.AudioName}`)
    names.add(key)

    if (!Number.isInteger(binding.Weight) || binding.Weight < 0 || binding.Weight > 100) {
      throw new Error('音频概率必须是 0 至 100 的整数')
    }
  }

  const total = normalized.reduce((sum, binding) => sum + binding.Weight, 0)
  if (normalized.length && total === 0) throw new Error('至少一个音频的概率必须大于 0')
  if (normalizeProbabilityMode(mode) === PERCENTAGE_TOTAL_MODE && total > 100) {
    throw new Error('百分比合计模式下，音频概率总和不能超过 100')
  }

  return normalized
}

function calculateProbabilities(bindings, mode) {
  const total = bindings.reduce((sum, binding) => sum + binding.Weight, 0)
  const denominator = normalizeProbabilityMode(mode) === NORMALIZED_WEIGHT_MODE
    ? Math.max(100, total)
    : 100

  return {
    total,
    denominator,
    noPlaybackProbability: denominator > 0 ? Math.max(0, denominator - total) / denominator : 1,
    bindings: bindings.map(binding => ({
      ...binding,
      probability: denominator > 0 ? binding.Weight / denominator : 0,
    })),
  }
}

function convertBindingsForMode(bindings, previousMode, nextMode) {
  const sourceMode = normalizeProbabilityMode(previousMode)
  const targetMode = normalizeProbabilityMode(nextMode)
  const copied = bindings.map(binding => ({ ...binding }))
  if (sourceMode === targetMode || targetMode !== PERCENTAGE_TOTAL_MODE) return copied

  const total = copied.reduce((sum, binding) => sum + binding.Weight, 0)
  if (total <= 100 || total === 0) return copied

  const converted = copied.map((binding, index) => {
    const exact = binding.Weight * 100 / total
    const floor = Math.floor(exact)
    return { ...binding, Weight: floor, remainder: exact - floor, index }
  })
  let remaining = 100 - converted.reduce((sum, binding) => sum + binding.Weight, 0)
  converted
    .slice()
    .sort((left, right) => right.remainder - left.remainder || left.index - right.index)
    .forEach(binding => {
      if (remaining <= 0) return
      converted[binding.index].Weight += 1
      remaining -= 1
    })

  return converted.map(({ remainder, index, ...binding }) => binding)
}

function selectAudioBinding(bindings, mode, randomValue = Math.random()) {
  if (!Number.isFinite(randomValue) || randomValue < 0 || randomValue >= 1) {
    throw new Error('随机数必须大于等于 0 且小于 1')
  }

  const model = calculateProbabilities(bindings, mode)
  const target = randomValue * model.denominator
  let cumulative = 0
  for (const binding of bindings) {
    cumulative += binding.Weight
    if (target < cumulative) return binding
  }
  return null
}

module.exports = {
  DEFAULT_BINDING_WEIGHT,
  MAX_AUDIO_BINDINGS,
  NORMALIZED_WEIGHT_MODE,
  PERCENTAGE_TOTAL_MODE,
  calculateProbabilities,
  convertBindingsForMode,
  normalizeProbabilityMode,
  readAudioBindings,
  selectAudioBinding,
  validateAudioBindings,
}
