const fs = require('node:fs/promises')
const path = require('node:path')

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

  try {
    await fsApi.access(configPath)
  } catch (error) {
    // 已有配置属于用户数据，升级、重装或卸载后重装都不能覆盖。
    // 只有 ENOENT 能证明这是首次初始化；权限、磁盘等其他错误必须继续抛出，
    // 避免用复制默认值掩盖真实故障并造成用户误以为配置已被安全保存。
    if (error?.code !== 'ENOENT') throw error
    await fsApi.copyFile(path.join(resourcesPath, 'defaults', 'config.json'), configPath)
  }
}

module.exports = { initializePackagedRuntimeData }
