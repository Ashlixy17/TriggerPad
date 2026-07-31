const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createMutationQueue, writeJsonAtomically } = require('../electron/serialized-json-store.cjs')

test('修改队列会串行执行异步读改写，避免后写入覆盖先写入', async () => {
  const serialize = createMutationQueue()
  const state = { first: false, second: false }

  const first = serialize(async () => {
    await new Promise(resolve => setTimeout(resolve, 15))
    state.first = true
  })
  const second = serialize(async () => {
    assert.equal(state.first, true, '第二项修改必须在第一项完成后执行')
    state.second = true
  })

  await Promise.all([first, second])
  assert.deepEqual(state, { first: true, second: true })
})

test('一次修改失败后，队列仍会继续执行后续修改', async () => {
  const serialize = createMutationQueue()
  await assert.rejects(serialize(async () => { throw new Error('预期失败') }), /预期失败/)

  let completed = false
  await serialize(async () => { completed = true })
  assert.equal(completed, true)
})

test('原子写入生成完整 JSON，且不会遗留临时文件', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'triggerpad-json-'))
  const filePath = path.join(directory, 'event-state.json')

  try {
    await writeJsonAtomically(filePath, { version: 2, events: { PlayerDied: { Enabled: true } } })
    await writeJsonAtomically(filePath, { version: 2, events: { PlayerDied: { Enabled: false } } })
    const saved = JSON.parse(await fs.readFile(filePath, 'utf8'))
    assert.equal(saved.events.PlayerDied.Enabled, false)
    assert.deepEqual((await fs.readdir(directory)).sort(), ['event-state.json'])
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
})
