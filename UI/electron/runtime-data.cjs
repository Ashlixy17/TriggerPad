const fs = require('node:fs/promises')
const path = require('node:path')
const { writeJsonAtomically } = require('./serialized-json-store.cjs')

function isRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function mergePackagedDefaults(defaultConfig, userConfig) {
  const mergedConfig = { ...userConfig }
  let changed = false

  for (const [key, defaultValue] of Object.entries(defaultConfig)) {
    if (!Object.prototype.hasOwnProperty.call(userConfig, key)) {
      mergedConfig[key] = defaultValue
      changed = true
      continue
    }

    if (!isRecord(defaultValue) || !isRecord(userConfig[key])) continue

    // 修改原因：旧版用户配置可能缺少新版新增的设置字段或事件描述字段。
    // 达成目的：只从发布默认值中补齐缺失字段，已有用户值始终优先，避免升级重置个人设置和绑定。
    const mergedValue = { ...defaultValue, ...userConfig[key] }
    if (Object.keys(defaultValue).some(field => !Object.prototype.hasOwnProperty.call(userConfig[key], field))) {
      changed = true
    }
    mergedConfig[key] = mergedValue
  }

  return { changed, config: mergedConfig }
}

async function initializePackagedRuntimeData({
  resourcesPath,
  configPath,
  audioPath,
  fsApi = fs
}) {
  // 原实现把默认配置初始化和默认音频复制直接写在 Electron 主进程中，
  // 不仅难以在隔离目录中验证，还默认正式安装包一定包含 defaults/audio。
  // 当前产品规则要求安装包不带任何默认音频，因此这里先创建空的用户音频池，
  // 再只处理真正必需的默认配置，彻底取消对默认音频目录的隐式依赖。
  await fsApi.mkdir(audioPath, { recursive: true })

  const defaultConfigPath = path.join(resourcesPath, 'defaults', 'config.json')

  try {
    await fsApi.access(configPath)
  } catch (error) {
    // 已有配置属于用户数据，升级、重装或卸载后重装都不能覆盖。
    // 只有 ENOENT 能证明这是首次初始化；权限、磁盘等其他错误必须继续抛出，
    // 避免用复制默认值掩盖真实故障并造成用户误以为配置已被安全保存。
    if (error?.code !== 'ENOENT') throw error
    await fsApi.copyFile(defaultConfigPath, configPath)
    return
  }

  const [defaultConfigText, userConfigText] = await Promise.all([
    fsApi.readFile(defaultConfigPath, 'utf8'),
    fsApi.readFile(configPath, 'utf8')
  ])
  const migration = mergePackagedDefaults(JSON.parse(defaultConfigText), JSON.parse(userConfigText))

  // 修改原因：此前只保护旧配置而不补充新事件，导致升级后事件列表永久停留在旧版本数量。
  // 达成目的：仅在确有缺失项时原子写回合并结果，新增事件可见且不会破坏已有用户数据。
  if (migration.changed) await writeJsonAtomically(configPath, migration.config)
}

module.exports = { initializePackagedRuntimeData }
