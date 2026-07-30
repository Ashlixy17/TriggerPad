const test = require('node:test')
const assert = require('node:assert/strict')

// 此回归测试模拟持续输入远超容量的日志，原无界数组会保留全部 100,000 条。
// 这里检查最终容量与首尾记录，原因是这些结果不受机器性能和垃圾回收时机影响；
// 目的是把“累计输入继续增长但保留数据不再增长”固化成稳定的自动化门禁。
test('持续输入十万条日志后缓冲区仍只保留五千条', async () => {
  const { MAX_LOG_ENTRIES, RingLogBuffer } = await import('../src/logging/log-buffer.mjs')
  const buffer = new RingLogBuffer()

  for (let batch = 0; batch < 100; batch += 1) {
    const entries = Array.from({ length: 1000 }, (_, index) => {
      const sequence = batch * 1000 + index
      return { time: '12:00:00', level: 'INFO', message: `日志 ${sequence}` }
    })
    buffer.appendMany(entries)
  }

  const snapshot = buffer.snapshot()
  assert.equal(buffer.size, MAX_LOG_ENTRIES)
  assert.equal(snapshot[0].message, '日志 95000')
  assert.equal(snapshot.at(-1).message, '日志 99999')
})

