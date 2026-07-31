export class LogBatchScheduler {
  constructor({
    onFlush,
    setTimer = (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimer = timerId => clearTimeout(timerId)
  }) {
    this.onFlush = onFlush
    this.setTimer = setTimer
    this.clearTimer = clearTimer
    this.timerId = null
  }

  get isScheduled() {
    return this.timerId !== null
  }

  schedule(delayMs) {
    // 原日志流若为同一批次重复创建定时器，会重新产生接近逐条刷新的大量 React 调度。
    // 已有定时器时直接复用，是为了确保一个时间窗口只发布一次状态快照，
    // 最终目的，是让刷新次数由配置间隔控制，而不是由日志输入数量控制。
    if (this.isScheduled) return false

    this.timerId = this.setTimer(() => {
      this.timerId = null
      this.onFlush()
    }, delayMs)
    return true
  }

  reschedule(delayMs) {
    // 旧定时器会继续沿用创建时的间隔，导致用户修改设置后当前批次仍按旧速度刷新。
    // 仅对正在等待的批次执行取消和重排，可以让新设置立即生效；
    // 没有待提交日志时不创建空定时器，避免无事件状态下产生无意义唤醒。
    if (!this.isScheduled) return false

    this.clearTimer(this.timerId)
    this.timerId = null
    return this.schedule(delayMs)
  }

  cancel() {
    if (!this.isScheduled) return false

    this.clearTimer(this.timerId)
    this.timerId = null
    return true
  }
}
