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

  for (const [callback, value] of Object.entries(defaults)) {
    if (callback === 'Settings' || !value || typeof value !== 'object') continue
    assert.equal(value.AudioName, null, `${callback}.AudioName 必须为 null`)
  }
})
