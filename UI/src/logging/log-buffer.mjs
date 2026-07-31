export const MAX_LOG_ENTRIES = 5000
export const LOG_FLUSH_INTERVAL_OPTIONS = Object.freeze([50, 100, 500, 1000])
export const DEFAULT_LOG_FLUSH_INTERVAL_MS = 100

// 原实现把 100ms 写死在日志 Hook 内，无法直接承接以后设置页提供的四档选项；
// 但若不校验配置值，手工写入 0、负数或字符串可能造成忙循环或不可预测的长延迟。
// 这里使用明确白名单并统一回退到 100ms，目的是让动态配置既可扩展又保持安全、确定。
export function normalizeLogFlushInterval(value) {
  return LOG_FLUSH_INTERVAL_OPTIONS.includes(value)
    ? value
    : DEFAULT_LOG_FLUSH_INTERVAL_MS
}

// 日志时间必须在事件进入队列时生成，不能等到批量刷新时统一生成，
// 否则同一批日志会得到近似相同的错误时间，无法还原真实发生顺序。
// 单独提供格式化函数是为了让日志流复用同一规则，并便于使用固定日期验证结果。
export function formatLogTime(date = new Date()) {
  return date.toLocaleTimeString('zh-CN', { hour12: false })
}

// 原实现把日志无限追加到 React 数组，既没有内存上限，每次追加还会复制整个历史数组。
// 这里使用固定容量的环形缓冲区，是为了让写入成本和内存占用不再随累计日志数量增长；
// 达到的目的，是持续接收数万条日志时始终只保留最近 5,000 条，并维持稳定的输出顺序。
export class RingLogBuffer {
  constructor(capacity = MAX_LOG_ENTRIES) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError('日志缓冲区容量必须是正整数')
    }

    this.capacity = capacity
    this.items = new Array(capacity)
    this.start = 0
    this.length = 0
    this.nextId = 1
  }

  get size() {
    return this.length
  }

  appendMany(entries) {
    for (const entry of entries) {
      const record = {
        id: this.nextId,
        time: entry.time,
        level: entry.level,
        message: entry.message
      }
      this.nextId += 1

      if (this.length < this.capacity) {
        const targetIndex = (this.start + this.length) % this.capacity
        this.items[targetIndex] = record
        this.length += 1
        continue
      }

      this.items[this.start] = record
      this.start = (this.start + 1) % this.capacity
    }
  }

  snapshot() {
    const result = new Array(this.length)
    for (let index = 0; index < this.length; index += 1) {
      const record = this.items[(this.start + index) % this.capacity]
      // 返回记录副本而不是内部对象，原因是 React 组件或调试代码可能修改快照；
      // 这样可以保护环形索引对应的数据不受外部污染，保证后续覆盖顺序始终正确。
      result[index] = { ...record }
    }
    return result
  }

  clear() {
    // 清空时保留 nextId 的原因是 React 会把 ID 用作稳定 key；
    // 不复用旧编号可以避免清空与新日志相邻提交时误复用旧 DOM 节点，
    // 最终目的，是保证每条日志在整个应用会话内都有唯一身份。
    this.items.fill(undefined)
    this.start = 0
    this.length = 0
  }
}
