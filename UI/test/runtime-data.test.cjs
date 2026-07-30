const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const { initializePackagedRuntimeData } = require('../electron/runtime-data.cjs')

async function createFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'triggerpad-runtime-'))
  const resourcesPath = path.join(root, 'resources')
  const runtimePath = path.join(root, 'user-data', 'runtime')
  await fs.mkdir(path.join(resourcesPath, 'defaults'), { recursive: true })
  await fs.writeFile(
    path.join(resourcesPath, 'defaults', 'config.json'),
    '{"PlayerDied":{"AudioName":null}}\n',
    'utf8'
  )

  return {
    root,
    resourcesPath,
    configPath: path.join(runtimePath, 'config.json'),
    audioPath: path.join(runtimePath, 'audio')
  }
}

test('首次启动复制发布默认配置并创建空音频目录', async t => {
  // 该场景复现干净安装后的初始化路径，验证程序不依赖任何默认音频目录，
  // 同时确保真正写入用户目录的是经过清理的发布配置，而非开发者个人配置。
  const fixture = await createFixture()
  t.after(async () => fs.rm(fixture.root, { recursive: true, force: true }))

  await initializePackagedRuntimeData(fixture)

  assert.deepEqual(JSON.parse(await fs.readFile(fixture.configPath, 'utf8')), {
    PlayerDied: { AudioName: null }
  })
  assert.deepEqual(await fs.readdir(fixture.audioPath), [])
})

test('升级启动不覆盖已有用户配置', async t => {
  // 用户选择卸载时保留配置和音频，因此重装与升级必须把已有运行配置视为
  // 用户资产。这个断言防止初始化逻辑以后退化为每次启动都复制默认配置。
  const fixture = await createFixture()
  t.after(async () => fs.rm(fixture.root, { recursive: true, force: true }))
  await fs.mkdir(path.dirname(fixture.configPath), { recursive: true })
  await fs.writeFile(fixture.configPath, '{"personal":true}\n', 'utf8')

  await initializePackagedRuntimeData(fixture)

  assert.equal(await fs.readFile(fixture.configPath, 'utf8'), '{"personal":true}\n')
})

test('发布包没有默认音频目录时初始化仍成功', async t => {
  // 新发布策略明确不携带默认音频；缺少 resources/defaults/audio 是正常状态，
  // 不能再作为异常或复制来源。测试只要求用户音频目录被创建并保持为空。
  const fixture = await createFixture()
  t.after(async () => fs.rm(fixture.root, { recursive: true, force: true }))

  await initializePackagedRuntimeData(fixture)

  await assert.rejects(fs.access(path.join(fixture.resourcesPath, 'defaults', 'audio')))
  assert.deepEqual(await fs.readdir(fixture.audioPath), [])
})
