const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('triggerPad', {
  readConfig: () => ipcRenderer.invoke('config:read'),
  bindAudio: (callback, bindings) => ipcRenderer.invoke('config:bind-audio', { callback, bindings }),
  setEventEnabled: (callback, enabled) => ipcRenderer.invoke('config:set-event-enabled', { callback, enabled }),
  updateEventAudio: (callback, changes) => ipcRenderer.invoke('config:update-event-audio', { callback, changes }),
  updateSettings: changes => ipcRenderer.invoke('settings:update', changes),
  getUpdateState: () => ipcRenderer.invoke('update:get-state'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installDownloadedUpdate: () => ipcRenderer.invoke('update:install'),
  openReleasesPage: () => ipcRenderer.invoke('update:open-releases'),
  listAudio: () => ipcRenderer.invoke('audio:list'),
  // 修改原因：渲染进程不能直接访问 Windows 录音端点。
  // 达成目标：通过受控 IPC 枚举真实麦克风，并读取常驻直通链路状态。
  listInputDevices: () => ipcRenderer.invoke('audio:list-input-devices'),
  listOutputDevices: () => ipcRenderer.invoke('audio:list-output-devices'),
  getVirtualMicrophoneStatus: () => ipcRenderer.invoke('audio:virtual-microphone-status'),
  playPreviewAudio: options => ipcRenderer.invoke('audio:preview-play', options),
  stopPreviewAudio: channel => ipcRenderer.invoke('audio:preview-stop', channel),
  readAudio: fileName => ipcRenderer.invoke('audio:read', fileName),
  importAudio: () => ipcRenderer.invoke('audio:import'),
  renameAudio: (oldFileName, newFileName) => ipcRenderer.invoke('audio:rename', { oldFileName, newFileName }),
  removeAudio: fileName => ipcRenderer.invoke('audio:remove', fileName),
  clearAudio: () => ipcRenderer.invoke('audio:clear'),
  listConverterInput: () => ipcRenderer.invoke('converter:list-input'),
  listConverterOutput: () => ipcRenderer.invoke('converter:list-output'),
  importConverterAudio: () => ipcRenderer.invoke('converter:import'),
  removeConverterInput: fileName => ipcRenderer.invoke('converter:remove-input', fileName),
  clearConverterInput: () => ipcRenderer.invoke('converter:clear-input'),
  convertAudio: targetFormat => ipcRenderer.invoke('converter:convert', targetFormat),
  clearConverterOutput: () => ipcRenderer.invoke('converter:clear-output'),
  addConverterOutputToAudioPool: fileNames => ipcRenderer.invoke('converter:add-to-audio-pool', fileNames),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  isMaximizedWindow: () => ipcRenderer.invoke('window:is-maximized'),
  isAlwaysOnTop: () => ipcRenderer.invoke('window:is-always-on-top'),
  getAccentColor: () => ipcRenderer.invoke('window:get-accent-color'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
  toggleAlwaysOnTop: () => ipcRenderer.invoke('window:toggle-always-on-top'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  startServer: () => ipcRenderer.invoke('server:start'),
  stopServer: () => ipcRenderer.invoke('server:stop'),
  onServerLog: callback => {
    const listener = (_event, entry) => callback(entry)
    ipcRenderer.on('server:log', listener)
    return () => ipcRenderer.removeListener('server:log', listener)
  },
  onServerStatus: callback => {
    const listener = (_event, status) => callback(status)
    ipcRenderer.on('server:status', listener)
    return () => ipcRenderer.removeListener('server:status', listener)
  },
  onPreviewAudioState: callback => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('audio:preview-state', listener)
    return () => ipcRenderer.removeListener('audio:preview-state', listener)
  },
  // 修改原因：虚拟麦克风状态与短音效播放状态生命周期不同。
  // 达成目标：让 UI 独立响应真实麦克风切换、运行和错误状态。
  onVirtualMicrophoneState: callback => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('audio:virtual-microphone-state', listener)
    return () => ipcRenderer.removeListener('audio:virtual-microphone-state', listener)
  },
  onConverterProgress: callback => {
    const listener = (_event, update) => callback(update)
    ipcRenderer.on('converter:progress', listener)
    return () => ipcRenderer.removeListener('converter:progress', listener)
  },
  onUpdateState: callback => {
    const listener = (_event, state) => callback(state)
    ipcRenderer.on('update:state', listener)
    return () => ipcRenderer.removeListener('update:state', listener)
  },
  onWindowMaximized: callback => {
    const listener = (_event, maximized) => callback(Boolean(maximized))
    ipcRenderer.on('window:maximized', listener)
    return () => ipcRenderer.removeListener('window:maximized', listener)
  },
  onWindowAlwaysOnTop: callback => {
    const listener = (_event, alwaysOnTop) => callback(Boolean(alwaysOnTop))
    ipcRenderer.on('window:always-on-top', listener)
    return () => ipcRenderer.removeListener('window:always-on-top', listener)
  }
})
