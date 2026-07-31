const test = require('node:test')
const assert = require('node:assert/strict')

function createFakeTimers() {
  let nextId = 1
  const scheduled = new Map()
  const cleared = []
  return {
    scheduled,
    cleared,
    setTimer(callback, delayMs) {
      const id = nextId
      nextId += 1
      scheduled.set(id, { callback, delayMs })
      return id
    },
    clearTimer(id) {
      cleared.push(id)
      scheduled.delete(id)
    }
  }
}

// 硬编码 100ms 无法承接未来设置下拉框，而接受任意数值又可能制造零延迟忙循环或过长延迟。
// 这些测试固定允许值白名单和安全回退值，目的是让配置文件即使被手工错误修改也不会破坏日志调度。
test('只接受四个受支持的日志刷新间隔', async () => {
  const {
    DEFAULT_LOG_FLUSH_INTERVAL_MS,
    normalizeLogFlushInterval
  } = await import('../src/logging/log-buffer.mjs')

  assert.equal(normalizeLogFlushInterval(50), 50)
  assert.equal(normalizeLogFlushInterval(100), 100)
  assert.equal(normalizeLogFlushInterval(500), 500)
  assert.equal(normalizeLogFlushInterval(1000), 1000)
  assert.equal(DEFAULT_LOG_FLUSH_INTERVAL_MS, 100)
})

test('缺失或非法刷新间隔统一回退到一百毫秒', async () => {
  const { normalizeLogFlushInterval } = await import('../src/logging/log-buffer.mjs')

  for (const value of [undefined, null, '50', 0, -1, 49, 101, 5000, Number.NaN]) {
    assert.equal(normalizeLogFlushInterval(value), 100)
  }
})

// 原定时器一旦按旧间隔创建就不会响应设置变化，用户从 1s 改成 50ms 后仍可能等待旧周期。
// 这里用假计时器验证取消和重排，不依赖真实时钟抖动；目的是保证设置修改立即作用于正在等待的批次。
test('同一批次只创建一个定时器且间隔变化时重新安排', async () => {
  const { LogBatchScheduler } = await import('../src/logging/log-batch-scheduler.mjs')
  const timers = createFakeTimers()
  let flushCount = 0
  const scheduler = new LogBatchScheduler({
    onFlush: () => { flushCount += 1 },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  })

  scheduler.schedule(100)
  scheduler.schedule(50)

  assert.equal(timers.scheduled.size, 1)
  assert.equal([...timers.scheduled.values()][0].delayMs, 100)

  scheduler.reschedule(500)

  assert.deepEqual(timers.cleared, [1])
  assert.equal(timers.scheduled.size, 1)
  assert.equal([...timers.scheduled.values()][0].delayMs, 500)

  const pendingTimer = [...timers.scheduled.values()][0]
  pendingTimer.callback()

  assert.equal(flushCount, 1)
  assert.equal(scheduler.isScheduled, false)
})

test('没有待提交批次时重排不会创建定时器', async () => {
  const { LogBatchScheduler } = await import('../src/logging/log-batch-scheduler.mjs')
  const timers = createFakeTimers()
  const scheduler = new LogBatchScheduler({
    onFlush: () => {},
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  })

  scheduler.reschedule(1000)

  assert.equal(timers.scheduled.size, 0)
})

test('取消待提交批次后不会创建替代定时器', async () => {
  const { LogBatchScheduler } = await import('../src/logging/log-batch-scheduler.mjs')
  const timers = createFakeTimers()
  const scheduler = new LogBatchScheduler({
    onFlush: () => {},
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  })
  scheduler.schedule(100)

  scheduler.cancel()

  assert.deepEqual(timers.cleared, [1])
  assert.equal(timers.scheduled.size, 0)
  assert.equal(scheduler.isScheduled, false)
})
