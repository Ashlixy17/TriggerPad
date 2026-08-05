const DEFAULT_STARTUP_DELAY_MS = 10000
const DEFAULT_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

function normalizeReleaseNotes(releaseNotes) {
  if (typeof releaseNotes === 'string') return releaseNotes.trim()
  if (!Array.isArray(releaseNotes)) return ''
  return releaseNotes
    .map(item => typeof item === 'string' ? item : item?.note)
    .filter(Boolean)
    .join('\n\n')
    .trim()
}

function createAutoUpdateController({
  updater,
  isPackaged,
  currentVersion,
  readAutoCheckEnabled,
  broadcast = () => {},
  confirmInstall = async () => false,
  requestInstall = async () => false,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  startupDelayMs = DEFAULT_STARTUP_DELAY_MS,
  checkIntervalMs = DEFAULT_CHECK_INTERVAL_MS,
}) {
  let state = {
    status: isPackaged ? 'idle' : 'unsupported',
    currentVersion,
    availableVersion: '',
    releaseNotes: '',
    progress: 0,
    lastCheckedAt: '',
    error: '',
  }
  let checkPromise = null
  let startupTimer = null
  let intervalTimer = null
  let initialized = false

  const publish = changes => {
    state = { ...state, ...changes }
    broadcast({ ...state })
    return { ...state }
  }

  const applyInfo = info => ({
    availableVersion: info?.version || state.availableVersion,
    releaseNotes: normalizeReleaseNotes(info?.releaseNotes) || state.releaseNotes,
  })

  const checkForUpdates = async () => {
    if (!isPackaged) return publish({ status: 'unsupported', error: '' })
    if (checkPromise || ['available', 'downloading', 'downloaded'].includes(state.status)) return checkPromise || { ...state }

    publish({ status: 'checking', progress: 0, error: '' })
    checkPromise = Promise.resolve(updater.checkForUpdates())
      .catch(error => {
        const message = error?.message || String(error)
        // electron-updater 通常会同时发出 error 事件并拒绝 Promise，避免重复广播同一错误。
        if (state.status !== 'error' || state.error !== message) publish({ status: 'error', error: message, lastCheckedAt: new Date().toISOString() })
        return { ...state }
      })
      .finally(() => { checkPromise = null })
    await checkPromise
    return { ...state }
  }

  const clearSchedule = () => {
    if (startupTimer) clearTimeoutFn(startupTimer)
    if (intervalTimer) clearIntervalFn(intervalTimer)
    startupTimer = null
    intervalTimer = null
  }

  const setAutoCheckEnabled = (enabled, { immediate = true } = {}) => {
    clearSchedule()
    if (!enabled || !isPackaged) return
    if (immediate) void checkForUpdates()
    else {
      // 启动检查稍作延迟，避免网络请求与窗口、音频服务初始化争抢资源。
      startupTimer = setTimeoutFn(() => { startupTimer = null; void checkForUpdates() }, startupDelayMs)
    }
    intervalTimer = setIntervalFn(() => { void checkForUpdates() }, checkIntervalMs)
  }

  const installDownloadedUpdate = async () => {
    if (!isPackaged) throw new Error('开发模式不支持安装更新')
    if (state.status !== 'downloaded') throw new Error('更新尚未下载完成')
    return requestInstall()
  }

  const initialize = async () => {
    if (initialized) return { ...state }
    initialized = true
    if (!isPackaged) {
      publish({ status: 'unsupported' })
      return { ...state }
    }

    updater.autoDownload = true
    updater.autoInstallOnAppQuit = false
    updater.allowPrerelease = false
    updater.on('checking-for-update', () => publish({ status: 'checking', progress: 0, error: '' }))
    updater.on('update-available', info => publish({ status: 'available', ...applyInfo(info), lastCheckedAt: new Date().toISOString(), error: '' }))
    updater.on('update-not-available', () => publish({ status: 'up-to-date', availableVersion: '', releaseNotes: '', progress: 0, lastCheckedAt: new Date().toISOString(), error: '' }))
    updater.on('download-progress', progress => publish({ status: 'downloading', progress: Math.max(0, Math.min(100, Number(progress?.percent) || 0)), error: '' }))
    updater.on('error', error => publish({ status: 'error', error: error?.message || String(error), lastCheckedAt: new Date().toISOString() }))
    updater.on('update-downloaded', async info => {
      try {
        const downloadedState = publish({ status: 'downloaded', ...applyInfo(info), progress: 100, error: '' })
        if (await confirmInstall(downloadedState)) await installDownloadedUpdate()
      } catch (error) {
        publish({ status: 'error', error: error?.message || String(error) })
      }
    })

    setAutoCheckEnabled(await readAutoCheckEnabled(), { immediate: false })
    return { ...state }
  }

  return {
    initialize,
    dispose: clearSchedule,
    getState: () => ({ ...state }),
    checkForUpdates,
    setAutoCheckEnabled,
    installDownloadedUpdate,
  }
}

module.exports = {
  DEFAULT_CHECK_INTERVAL_MS,
  DEFAULT_STARTUP_DELAY_MS,
  createAutoUpdateController,
  normalizeReleaseNotes,
}
