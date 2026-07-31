const test = require('node:test')
const assert = require('node:assert/strict')

const loadModule = () => import('../src/logging/log-stream-state.mjs')
const createEntry = value => ({
  time: '12:00:00',
  level: value % 2 === 0 ? 'INFO' : 'WARN',
  message: `日志 ${value}`
})

// 原实现让每条新日志立即替换整个 React 数组，高频输入会产生大量调度。
// 这里先测试“队列只有在 flush 时才发布”，目的是让 Hook 能安全地把同一时间窗内的日志合并提交。
test('批量刷新时一次发布队列中的全部日志', async () => {
  const { LogStreamState } = await loadModule()
  const state = new LogStreamState({ capacity: 5 })
  state.enqueue(createEntry(1))
  state.enqueue(createEntry(2))

  assert.deepEqual(state.view().logs, [])

  const result = state.flush()

  assert.deepEqual(result.logs.map(item => item.message), ['日志 1', '日志 2'])
  assert.equal(result.pendingCount, 0)
  assert.equal(result.isFollowing, true)
})

// 环形覆盖会改变历史记录的数组索引，如果用户查看旧日志时仍持续替换数据，
// 虚拟列表的滚动锚点会跳动。测试要求冻结显示快照但继续写后台缓冲，
// 目的是同时保持阅读位置稳定和后台数据容量有界。
test('查看历史时冻结显示快照但后台继续接收有界日志', async () => {
  const { LogStreamState } = await loadModule()
  const state = new LogStreamState({ capacity: 3 })
  state.enqueue(createEntry(1))
  state.flush()
  state.freeze()
  state.enqueue(createEntry(2))
  state.enqueue(createEntry(3))

  const frozenResult = state.flush()

  assert.deepEqual(frozenResult.logs.map(item => item.message), ['日志 1'])
  assert.equal(frozenResult.pendingCount, 2)
  assert.equal(frozenResult.isFollowing, false)
  assert.deepEqual(state.resume().logs.map(item => item.message), ['日志 1', '日志 2', '日志 3'])
})

test('恢复跟随后使用后台最新快照并清零新增数量', async () => {
  const { LogStreamState } = await loadModule()
  const state = new LogStreamState({ capacity: 2 })
  state.enqueue(createEntry(1))
  state.flush()
  state.freeze()
  state.enqueue(createEntry(2))
  state.enqueue(createEntry(3))
  state.flush()

  const result = state.resume()

  assert.deepEqual(result.logs.map(item => item.message), ['日志 2', '日志 3'])
  assert.equal(result.pendingCount, 0)
  assert.equal(result.isFollowing, true)
})

// 用户点击清空时，尚未到达刷新时刻的旧日志也必须一起删除，
// 否则定时器稍后会把“已清空”的内容重新写回界面。
// 此测试固定同步清理所有层级的语义，目的是让清空操作与用户看到的结果一致。
test('清空会同时移除缓冲日志、待提交队列和冻结状态', async () => {
  const { LogStreamState } = await loadModule()
  const state = new LogStreamState({ capacity: 3 })
  state.enqueue(createEntry(1))
  state.flush()
  state.freeze()
  state.enqueue(createEntry(2))

  const cleared = state.clear()

  assert.deepEqual(cleared.logs, [])
  assert.equal(cleared.pendingCount, 0)
  assert.equal(cleared.isFollowing, true)
  assert.deepEqual(state.flush().logs, [])
})

test('返回视图的外部修改不会污染状态机快照', async () => {
  const { LogStreamState } = await loadModule()
  const state = new LogStreamState({ capacity: 2 })
  state.enqueue(createEntry(1))
  const result = state.flush()

  result.logs[0].message = '外部修改'
  result.logs.pop()

  assert.deepEqual(state.view().logs.map(item => item.message), ['日志 1'])
})
