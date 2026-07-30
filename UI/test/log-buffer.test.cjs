const test = require('node:test')
const assert = require('node:assert/strict')

const loadModule = () => import('../src/logging/log-buffer.mjs')
const createEntry = value => ({
  time: '12:00:00',
  level: 'INFO',
  message: `日志 ${value}`
})

// 原日志数组没有容量边界，累计输入会让内存和后续渲染成本持续增长。
// 这些测试先固定“只保留最近记录且顺序正确”的行为，再实现环形存储；
// 目的是确保优化不是简单丢失任意数据，而是可预测地淘汰最旧日志。
test('未达到容量时按照写入顺序返回全部日志', async () => {
  const { RingLogBuffer } = await loadModule()
  const buffer = new RingLogBuffer(3)

  buffer.appendMany([createEntry(1), createEntry(2)])

  assert.equal(buffer.size, 2)
  assert.deepEqual(buffer.snapshot().map(item => item.message), ['日志 1', '日志 2'])
})

test('超过容量后只保留最新日志并维持时间顺序', async () => {
  const { RingLogBuffer } = await loadModule()
  const buffer = new RingLogBuffer(3)

  buffer.appendMany([createEntry(1), createEntry(2), createEntry(3), createEntry(4)])

  assert.equal(buffer.size, 3)
  assert.deepEqual(buffer.snapshot().map(item => item.message), ['日志 2', '日志 3', '日志 4'])
})

test('单次批量写入超过容量时仍只保留批次末尾日志', async () => {
  const { RingLogBuffer } = await loadModule()
  const buffer = new RingLogBuffer(2)

  buffer.appendMany([createEntry(1), createEntry(2), createEntry(3), createEntry(4)])

  assert.deepEqual(buffer.snapshot().map(item => item.message), ['日志 3', '日志 4'])
})

// 原数组状态会直接交给 React 使用，如果缓冲区把内部数组直接暴露出去，
// 外部排序或修改就可能破坏下一次环形覆盖的位置与顺序。
// 这里要求快照与内部存储隔离，目的是让界面只能读取稳定数据，不能反向污染缓冲区。
test('修改返回快照不会破坏缓冲区内部记录', async () => {
  const { RingLogBuffer } = await loadModule()
  const buffer = new RingLogBuffer(2)
  buffer.appendMany([createEntry(1), createEntry(2)])

  const snapshot = buffer.snapshot()
  snapshot[0].message = '已被外部修改'
  snapshot.pop()

  assert.deepEqual(buffer.snapshot().map(item => item.message), ['日志 1', '日志 2'])
})

// React 依赖日志 ID 作为稳定 key；如果清空后从 1 重新编号，
// 清空与新日志到达发生在相邻渲染批次时可能错误复用旧节点。
// 因此测试要求清空只移除数据而不回退序号，目的是保持节点身份始终唯一。
test('清空后继续追加时不会复用旧日志编号', async () => {
  const { RingLogBuffer } = await loadModule()
  const buffer = new RingLogBuffer(2)
  buffer.appendMany([createEntry(1), createEntry(2)])
  const previousId = buffer.snapshot().at(-1).id

  buffer.clear()
  buffer.appendMany([createEntry(3)])

  assert.equal(buffer.size, 1)
  assert.ok(buffer.snapshot()[0].id > previousId)
})

test('拒绝零容量和非整数容量以避免无效环形索引', async () => {
  const { RingLogBuffer } = await loadModule()

  assert.throws(() => new RingLogBuffer(0), /正整数/)
  assert.throws(() => new RingLogBuffer(1.5), /正整数/)
})
