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
    `${JSON.stringify({
      Settings: { Theme: 'dark', DefaultVolume: 100, AutoCheckUpdates: true },
      PlayerDied: { Trigger: '玩家死亡', AudioName: null, Enabled: false },
      PlayerFlashAmountChanged: { Trigger: '玩家被闪', AudioName: null, Enabled: false }
    }, null, 2)}\n`,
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
    Settings: { Theme: 'dark', DefaultVolume: 100, AutoCheckUpdates: true },
    PlayerDied: { Trigger: '玩家死亡', AudioName: null, Enabled: false },
    PlayerFlashAmountChanged: { Trigger: '玩家被闪', AudioName: null, Enabled: false }
  })
  assert.deepEqual(await fs.readdir(fixture.audioPath), [])
})

test('升级启动补齐新事件并保留已有用户配置', async t => {
  // 修改原因：旧版运行配置只包含当时已有的事件，完全跳过初始化会让新版事件永远不可见。
  // 达成目的：补齐默认事件和字段，同时保留用户设置、旧绑定以及无法识别的自定义数据。
  const fixture = await createFixture()
  t.after(async () => fs.rm(fixture.root, { recursive: true, force: true }))
  await fs.mkdir(path.dirname(fixture.configPath), { recursive: true })
  await fs.writeFile(fixture.configPath, `${JSON.stringify({
    Settings: { Theme: 'light', AutoCheckUpdates: false },
    PlayerDied: { AudioName: 'death.wav', Enabled: true },
    CustomEvent: { Trigger: '自定义事件', AudioName: 'custom.wav' }
  })}\n`, 'utf8')

  await initializePackagedRuntimeData(fixture)

  assert.deepEqual(JSON.parse(await fs.readFile(fixture.configPath, 'utf8')), {
    Settings: { Theme: 'light', AutoCheckUpdates: false, DefaultVolume: 100 },
    PlayerDied: { Trigger: '玩家死亡', AudioName: 'death.wav', Enabled: true },
    CustomEvent: { Trigger: '自定义事件', AudioName: 'custom.wav' },
    PlayerFlashAmountChanged: { Trigger: '玩家被闪', AudioName: null, Enabled: false }
  })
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
