import { MAX_LOG_ENTRIES, RingLogBuffer } from './log-buffer.mjs'

// 原来的完整数组在每条新日志到达时都会替换，环形覆盖后还会改变历史记录索引，
// 用户向上查看旧日志时若继续替换虚拟列表数据，会造成滚动锚点跳动。
// 因此状态机把后台有界缓冲与当前显示快照分开管理，目的是在稳定阅读位置的同时，
// 保证后台缓冲和冻结快照都不会突破 5,000 条的明确内存边界。
export class LogStreamState {
  constructor({ capacity = MAX_LOG_ENTRIES } = {}) {
    this.buffer = new RingLogBuffer(capacity)
    this.pendingEntries = []
    this.displayLogs = []
    this.pendingCount = 0
    this.isFollowing = true
  }

  enqueue(entry) {
    // 队列保存副本的原因是调用方可能复用或修改传入对象；
    // 隔离写入数据可以保证批量刷新时得到的是日志到达当刻的内容。
    this.pendingEntries.push({ ...entry })
  }

  flush() {
    if (this.pendingEntries.length === 0) return this.view()

    const entries = this.pendingEntries
    this.pendingEntries = []
    this.buffer.appendMany(entries)

    if (this.isFollowing) {
      this.displayLogs = this.buffer.snapshot()
      this.pendingCount = 0
    } else {
      this.pendingCount += entries.length
    }

    return this.view()
  }

  freeze() {
    this.isFollowing = false
    return this.view()
  }

  resume() {
    this.isFollowing = true
    this.displayLogs = this.buffer.snapshot()
    this.pendingCount = 0
    return this.view()
  }

  clear() {
    // 仅清空 React 快照会让定时器尚未提交的旧日志再次出现。
    // 这里同时清除环形缓冲、待提交队列、冻结计数和跟随状态，
    // 目的是让“清空”成为立即且完整的用户操作，之后只显示新到达的日志。
    this.buffer.clear()
    this.pendingEntries = []
    this.displayLogs = []
    this.pendingCount = 0
    this.isFollowing = true
    return this.view()
  }

  view() {
    return {
      // 每次返回新的数组和记录副本，避免 React 侧的排序、调试或误修改污染状态机。
      logs: this.displayLogs.map(entry => ({ ...entry })),
      pendingCount: this.pendingCount,
      isFollowing: this.isFollowing
    }
  }
}
