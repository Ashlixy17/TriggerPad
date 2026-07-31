export const MAX_AUDIO_BINDINGS = 5
export const NORMALIZED_WEIGHT_MODE = 'normalized-weight'
export const PERCENTAGE_TOTAL_MODE = 'percentage-total'

export function normalizeProbabilityMode(value) {
  return value === PERCENTAGE_TOTAL_MODE ? PERCENTAGE_TOTAL_MODE : NORMALIZED_WEIGHT_MODE
}

export function eventBindingRows(eventConfig) {
  const bindings = Array.isArray(eventConfig?.AudioBindings)
    ? eventConfig.AudioBindings
    : eventConfig?.AudioName
      ? [{ AudioName: eventConfig.AudioName, Weight: 100 }]
      : []
  const normalized = bindings.slice(0, MAX_AUDIO_BINDINGS).map(binding => ({
    AudioName: typeof binding?.AudioName === 'string' ? binding.AudioName : '',
    Weight: Math.max(0, Math.min(100, Number.isInteger(Number(binding?.Weight)) ? Number(binding.Weight) : 100)),
  }))
  return normalized.length ? normalized : [{ AudioName: '', Weight: 100 }]
}

export function savedBindings(rows) {
  return rows
    .filter(row => row.AudioName)
    .map(row => ({ AudioName: row.AudioName, Weight: Number(row.Weight) }))
}

export function validateBindingRows(rows, mode) {
  const bindings = savedBindings(rows)
  const names = new Set()
  for (const binding of bindings) {
    const key = binding.AudioName.toLocaleLowerCase('zh-CN')
    if (names.has(key)) return { valid: false, message: '同一事件不能重复绑定音频', bindings }
    names.add(key)
    if (!Number.isInteger(binding.Weight) || binding.Weight < 0 || binding.Weight > 100) {
      return { valid: false, message: '概率必须是 0 至 100 的整数', bindings }
    }
  }

  const total = bindings.reduce((sum, binding) => sum + binding.Weight, 0)
  if (bindings.length && total === 0) return { valid: false, message: '至少一个音频的概率必须大于 0', bindings, total }
  if (normalizeProbabilityMode(mode) === PERCENTAGE_TOTAL_MODE && total > 100) {
    return { valid: false, message: '百分比合计不能超过 100%', bindings, total }
  }
  return { valid: true, message: '', bindings, total }
}

export function probabilityModel(rows, mode) {
  const bindings = savedBindings(rows)
  const total = bindings.reduce((sum, binding) => sum + binding.Weight, 0)
  const denominator = normalizeProbabilityMode(mode) === NORMALIZED_WEIGHT_MODE ? Math.max(100, total) : 100
  return {
    total,
    noPlaybackPercent: denominator ? Math.max(0, denominator - total) * 100 / denominator : 100,
    bindings: bindings.map(binding => ({
      ...binding,
      probabilityPercent: denominator ? binding.Weight * 100 / denominator : 0,
    })),
  }
}

export function selectDraftBinding(rows, mode, randomValue = Math.random()) {
  const model = probabilityModel(rows, mode)
  const denominator = normalizeProbabilityMode(mode) === NORMALIZED_WEIGHT_MODE ? Math.max(100, model.total) : 100
  const target = randomValue * denominator
  let cumulative = 0
  for (const binding of model.bindings) {
    cumulative += binding.Weight
    if (target < cumulative) return binding
  }
  return null
}
