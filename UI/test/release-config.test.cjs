const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const uiRoot = path.join(__dirname, '..')
const packageJson = JSON.parse(fs.readFileSync(path.join(uiRoot, 'package.json'), 'utf8'))

test('构建输入不会越界读取仓库根目录的个人配置或音频', () => {
  // 这项测试针对原发布配置直接引用 ../config.json 与 ../audio 的问题。
  // 一旦后续修改重新引入仓库外部的个人运行数据，测试会在真正打包前失败，
  // 从而避免开发者的私有配置和音频被静默复制进正式安装包。
  const unsafeSources = packageJson.build.extraResources
    .map(item => item.from.replaceAll('\\', '/'))
    .filter(source => source === '../config.json' || source === '../audio')

  assert.deepEqual(unsafeSources, [])
})

test('发布默认配置存在且所有事件均未绑定音频', () => {
  // 原默认配置绑定了发布包中不存在的音频文件，干净安装后会形成失效引用。
  // 测试逐个验证事件，而不是只检查一个已知事件，确保未来新增事件也必须
  // 以 AudioName=null 的安全状态发布，首次启动时音频池与绑定关系保持一致。
  const defaultConfigPath = path.join(uiRoot, 'build-resources', 'defaults', 'config.json')
  const defaults = JSON.parse(fs.readFileSync(defaultConfigPath, 'utf8'))
  assert.equal(defaults.Settings?.ProbabilityCalculationMode, 'normalized-weight', '发布默认概率模式必须为权重自动归一')
  assert.equal(defaults.Settings?.AutoCheckUpdates, true, '自动检查更新应默认启用')

  for (const [callback, value] of Object.entries(defaults)) {
    if (callback === 'Settings' || !value || typeof value !== 'object') continue
    assert.equal(value.AudioName, null, `${callback}.AudioName 必须为 null`)
  }
})

test('自动更新固定使用 TriggerPad 正式 GitHub Release', () => {
  assert.deepEqual(packageJson.build.publish, {
    provider: 'github',
    owner: 'Ashlixy17',
    repo: 'TriggerPad',
    releaseType: 'release'
  })
  assert.equal(typeof packageJson.dependencies?.['electron-updater'], 'string')
})

test('NSIS 构建清单锁定当前用户范围并保留用户数据', () => {
  // 原配置没有显式锁定安装范围，辅助安装向导会同时暴露当前用户与所有用户，
  // 从而产生 HKCU/HKLM 两套状态。这里验证项目自己的发布承诺，而不是匹配
  // electron-builder 模板文本；宏能否编译及实际安装范围由集成测试继续验证。
  const nsis = packageJson.build.nsis

  assert.equal(nsis.oneClick, false)
  assert.equal(nsis.perMachine, false)
  assert.equal(nsis.allowElevation, false)
  assert.equal(nsis.deleteAppDataOnUninstall, false)
  assert.equal(nsis.include, 'build-resources/installer.nsh')
  assert.equal(
    fs.existsSync(path.join(uiRoot, nsis.include)),
    true,
    '自定义 NSIS include 必须存在'
  )
})
