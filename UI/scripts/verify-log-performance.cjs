const assert = require('node:assert/strict')
const { performance } = require('node:perf_hooks')

const INPUT_COUNT = 100000
const BATCH_SIZE = 1000

async function verifyLogPerformance() {
  const { MAX_LOG_ENTRIES, RingLogBuffer } = await import('../src/logging/log-buffer.mjs')
  const buffer = new RingLogBuffer()
  const heapBefore = process.memoryUsage().heapUsed
  const startedAt = performance.now()

  for (let start = 0; start < INPUT_COUNT; start += BATCH_SIZE) {
    const entries = Array.from({ length: BATCH_SIZE }, (_, offset) => {
      const sequence = start + offset
      return { time: '12:00:00', level: 'INFO', message: `压力日志 ${sequence}` }
    })
    buffer.appendMany(entries)
  }

  const snapshot = buffer.snapshot()
  const elapsedMs = performance.now() - startedAt
  const heapDeltaBytes = process.memoryUsage().heapUsed - heapBefore

  assert.equal(buffer.size, MAX_LOG_ENTRIES, '日志缓冲区超过固定容量')
  assert.equal(snapshot[0].message, '压力日志 95000', '最旧保留日志不正确')
  assert.equal(snapshot.at(-1).message, '压力日志 99999', '最新日志不正确')
  assert.equal(new Set(snapshot.map(entry => entry.id)).size, MAX_LOG_ENTRIES, '日志 ID 存在重复')
  assert.ok(
    snapshot.every((entry, index) => index === 0 || entry.id > snapshot[index - 1].id),
    '日志 ID 没有严格递增'
  )

  // 不同机器、Node 版本和垃圾回收时机会显著影响耗时与瞬时堆差值，
  // 因此它们只作为本次运行的诊断证据，而不设置容易误报的固定阈值。
  // 可重复的硬门禁是容量、覆盖顺序与 ID 唯一性，目的是稳定识别无界增长回归。
  console.log(`输入日志数量：${INPUT_COUNT}`)
  console.log(`最终保留数量：${buffer.size}`)
  console.log(`执行耗时：${elapsedMs.toFixed(2)} ms`)
  console.log(`堆内存变化：${(heapDeltaBytes / 1024 / 1024).toFixed(2)} MiB`)
}

verifyLogPerformance().catch(error => {
  console.error(error.stack || error.message)
  process.exitCode = 1
})

