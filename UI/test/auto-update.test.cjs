const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const {
  DEFAULT_CHECK_INTERVAL_MS,
  createAutoUpdateController,
  normalizeReleaseNotes,
} = require('../electron/auto-update.cjs')

function createFixture(overrides = {}) {
  const updater = new EventEmitter()
  let checks = 0
  let installs = 0
  const timeouts = []
  const intervals = []
  updater.checkForUpdates = async () => { checks += 1 }
  const controller = createAutoUpdateController({
    updater,
    isPackaged: true,
    currentVersion: '0.1.2',
    readAutoCheckEnabled: async () => true,
    requestInstall: async () => { installs += 1; return true },
    setTimeoutFn: callback => { timeouts.push(callback); return callback },
    clearTimeoutFn: timer => { const index = timeouts.indexOf(timer); if (index >= 0) timeouts.splice(index, 1) },
    setIntervalFn: (callback, delay) => { intervals.push({ callback, delay }); return callback },
    clearIntervalFn: timer => { const index = intervals.findIndex(item => item.callback === timer); if (index >= 0) intervals.splice(index, 1) },
    ...overrides,
  })
  return { controller, updater, timeouts, intervals, get checks() { return checks }, get installs() { return installs } }
}

test('自动检查在启动延迟后执行，并按六小时间隔重复', async () => {
  const fixture = createFixture()
  await fixture.controller.initialize()
  assert.equal(fixture.timeouts.length, 1)
  assert.equal(fixture.intervals[0].delay, DEFAULT_CHECK_INTERVAL_MS)
  assert.equal(fixture.updater.autoDownload, true)
  assert.equal(fixture.updater.autoInstallOnAppQuit, false)
  assert.equal(fixture.updater.allowPrerelease, false)

  fixture.timeouts[0]()
  await new Promise(resolve => setImmediate(resolve))
  fixture.intervals[0].callback()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fixture.checks, 2)
})

test('关闭自动检查取消定时任务，重新开启时恢复调度', async () => {
  const fixture = createFixture()
  await fixture.controller.initialize()
  fixture.controller.setAutoCheckEnabled(false)
  assert.equal(fixture.timeouts.length, 0)
  assert.equal(fixture.intervals.length, 0)

  fixture.controller.setAutoCheckEnabled(true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fixture.timeouts.length, 0)
  assert.equal(fixture.intervals.length, 1)
  assert.equal(fixture.checks, 1)
})

test('手动检查不受自动检查开关影响，且复用并发任务', async () => {
  let resolveCheck
  let checkCalls = 0
  const fixture = createFixture({ readAutoCheckEnabled: async () => false })
  fixture.updater.checkForUpdates = () => {
    checkCalls += 1
    return new Promise(resolve => { resolveCheck = resolve })
  }
  await fixture.controller.initialize()

  const first = fixture.controller.checkForUpdates()
  const second = fixture.controller.checkForUpdates()
  assert.equal(fixture.controller.getState().status, 'checking')
  resolveCheck()
  await Promise.all([first, second])
  assert.equal(checkCalls, 1)
})

test('更新事件形成可展示状态，只有下载完成后允许安装', async () => {
  const fixture = createFixture({ readAutoCheckEnabled: async () => false })
  await fixture.controller.initialize()
  fixture.updater.emit('update-available', { version: '0.1.3', releaseNotes: '修复问题' })
  fixture.updater.emit('download-progress', { percent: 42.5 })
  assert.equal(fixture.controller.getState().status, 'downloading')
  assert.equal(fixture.controller.getState().progress, 42.5)
  await assert.rejects(() => fixture.controller.installDownloadedUpdate(), /尚未下载完成/)

  fixture.updater.emit('update-downloaded', { version: '0.1.3', releaseNotes: '修复问题' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fixture.controller.getState().status, 'downloaded')
  await fixture.controller.installDownloadedUpdate()
  assert.equal(fixture.installs, 1)
})

test('下载完成后仅在用户确认时请求安装', async () => {
  const fixture = createFixture({
    readAutoCheckEnabled: async () => false,
    confirmInstall: async state => state.availableVersion === '0.1.3',
  })
  await fixture.controller.initialize()
  fixture.updater.emit('update-downloaded', { version: '0.1.3', releaseNotes: '准备安装' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fixture.installs, 1)
})

test('开发模式不访问更新服务器', async () => {
  let checked = false
  const controller = createAutoUpdateController({
    updater: { checkForUpdates: () => { checked = true } },
    isPackaged: false,
    currentVersion: '0.1.2',
    readAutoCheckEnabled: async () => true,
  })
  await controller.initialize()
  await controller.checkForUpdates()
  assert.equal(checked, false)
  assert.equal(controller.getState().status, 'unsupported')
})

test('发布说明兼容字符串和 Electron 数组格式', () => {
  assert.equal(normalizeReleaseNotes('  更新内容  '), '更新内容')
  assert.equal(normalizeReleaseNotes([{ version: '0.1.3', note: '修复 A' }, { version: '0.1.4', note: '新增 B' }]), '修复 A\n\n新增 B')
})
