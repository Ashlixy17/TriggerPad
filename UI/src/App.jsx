import { useEffect, useMemo, useRef, useState } from 'react'
import { VirtualLogList } from './components/VirtualLogList'
import {
  MAX_AUDIO_BINDINGS,
  NORMALIZED_WEIGHT_MODE,
  PERCENTAGE_TOTAL_MODE,
  eventBindingRows,
  probabilityModel,
  savedBindings,
  selectDraftBinding,
  validateBindingRows,
} from './event-audio-bindings.mjs'
import { useLogStream } from './logging/use-log-stream'

const defaultSettings = {
  LaunchAtStartup: true,
  AutoCheckUpdates: true,
  Theme: 'dark',
  DefaultVolume: 68,
  // 修改原因：虚拟麦克风需要明确知道真人声来自哪个录音端点。
  // 达成目标：默认跟随 Windows 通信麦克风，同时允许用户固定选择真实设备。
  InputDevice: 'default',
  // 修改原因：默认扬声器不能被误认为虚拟麦克风输出端。
  // 达成目标：要求用户明确选择虚拟输出设备，同时让音频池仍默认在本地扬声器/耳机预听。
  OutputDevice: '',
  LocalPreviewOutputDevice: 'default',
  SmoothScroll: true,
  ProbabilityCalculationMode: NORMALIZED_WEIGHT_MODE,
  // 原日志刷新间隔只存在于 Hook 的硬编码中，未来设置页无法读取或保存该行为。
  // 先把 100ms 默认值纳入 Settings 数据模型，是为了让后续四档下拉框只需更新现有字段，
  // 达到不再改动日志底层接口即可切换刷新速率的目的。
  LogFlushInterval: 100
}

const defaultUpdateState = {
  status: 'idle',
  currentVersion: '',
  availableVersion: '',
  releaseNotes: '',
  progress: 0,
  lastCheckedAt: '',
  error: '',
}

function hexToRgba(hex, alpha) {
  const value = String(hex || '').replace('#', '')
  if (!/^[0-9a-f]{6}$/i.test(value)) return `rgba(61, 130, 245, ${alpha})`
  return `rgba(${parseInt(value.slice(0, 2), 16)}, ${parseInt(value.slice(2, 4), 16)}, ${parseInt(value.slice(4, 6), 16)}, ${alpha})`
}

const clampVolume = value => Math.max(0, Math.min(100, Math.round(Number(value) || 0)))

function useSmoothWheel(enabled) {
  const animations = useRef(new Map())

  useEffect(() => {
    const cancelAnimations = () => {
      animations.current.forEach(animation => cancelAnimationFrame(animation.frame))
      animations.current.clear()
    }
    if (!enabled) { cancelAnimations(); return undefined }

    const scrollElement = (element, deltaX, deltaY) => {
      const previous = animations.current.get(element)
      if (previous) cancelAnimationFrame(previous.frame)
      const maxTop = Math.max(0, element.scrollHeight - element.clientHeight)
      const maxLeft = Math.max(0, element.scrollWidth - element.clientWidth)
      const targetTop = Math.max(0, Math.min(maxTop, (previous?.targetTop ?? element.scrollTop) + deltaY))
      const targetLeft = Math.max(0, Math.min(maxLeft, (previous?.targetLeft ?? element.scrollLeft) + deltaX))
      const startTop = element.scrollTop
      const startLeft = element.scrollLeft
      const startTime = performance.now()
      const animation = { frame: 0, targetTop, targetLeft }
      const tick = now => {
        const progress = Math.min(1, (now - startTime) / 150)
        const eased = 1 - Math.pow(1 - progress, 3)
        element.scrollTop = startTop + (targetTop - startTop) * eased
        element.scrollLeft = startLeft + (targetLeft - startLeft) * eased
        if (progress < 1) animation.frame = requestAnimationFrame(tick)
        else animations.current.delete(element)
      }
      animation.frame = requestAnimationFrame(tick)
      animations.current.set(element, animation)
    }

    const handleWheel = event => {
      if (event.defaultPrevented || event.ctrlKey) return
      const multiplier = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? window.innerHeight : 1
      let deltaX = event.deltaX * multiplier
      let deltaY = event.deltaY * multiplier
      if (event.shiftKey && !deltaX) { deltaX = deltaY; deltaY = 0 }
      const candidates = event.composedPath().filter(node => node instanceof HTMLElement && node.classList.contains('smooth-scroll'))
      const target = candidates.find(element => {
        const canY = deltaY < 0 ? element.scrollTop > 0 : deltaY > 0 && element.scrollTop + element.clientHeight < element.scrollHeight - 1
        const canX = deltaX < 0 ? element.scrollLeft > 0 : deltaX > 0 && element.scrollLeft + element.clientWidth < element.scrollWidth - 1
        return canY || canX
      })
      if (!target) return
      event.preventDefault()
      scrollElement(target, deltaX, deltaY)
    }

    window.addEventListener('wheel', handleWheel, { passive: false })
    return () => { window.removeEventListener('wheel', handleWheel); cancelAnimations() }
  }, [enabled])
}

export default function App() {
  const [tab, setTab] = useState('events')
  const [running, setRunning] = useState(false)
  const [audio, setAudio] = useState([])
  const [audioEnabled, setAudioEnabled] = useState({})
  const [events, setEvents] = useState([])
  const [selected, setSelected] = useState('')
  const [audioBindings, setAudioBindings] = useState([{ AudioName: '', Weight: 100 }])
  const [editingAudio, setEditingAudio] = useState('')
  const [renameValue, setRenameValue] = useState('')
  const [renamingAudio, setRenamingAudio] = useState(false)
  const renameCancelled = useRef(false)
  const renameSubmitting = useRef(false)
  const committedEventVolume = useRef({ callback: '', volume: null })
  const [volume, setVolume] = useState(72)
  const [useCustomVolume, setUseCustomVolume] = useState(false)
  const [testingAudio, setTestingAudio] = useState(false)
  const [playingAudio, setPlayingAudio] = useState('')
  const [startingAudio, setStartingAudio] = useState('')
  const [inputDevices, setInputDevices] = useState([])
  const [outputDevices, setOutputDevices] = useState([])
  // 修改原因：GSI 监听状态不能代表真实麦克风直通是否正常。
  // 达成目标：独立展示虚拟麦克风的启动、运行、停止和错误状态。
  const [virtualMicrophoneState, setVirtualMicrophoneState] = useState({ state: 'stopped' })
  const [settings, setSettings] = useState(defaultSettings)
  const [updateState, setUpdateState] = useState(defaultUpdateState)
  const [isMaximized, setIsMaximized] = useState(false)
  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState(false)
  const [accentColor, setAccentColor] = useState('#3d82f5')
  const [toasts, setToasts] = useState([])
  const [toastQueue, setToastQueue] = useState([])
  const toastSequence = useRef(0)
  const [systemTheme, setSystemTheme] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')

  // 原实现把日志保存在无上限的 React 数组中，每条日志都会复制全部历史并触发一次渲染。
  // 这里把日志接收交给有界、批量发布的日志流，再由虚拟列表限制实际 DOM 数量；
  // 修改目的是让业务调用方式保持不变，同时使持续输入数万条日志时内存与渲染成本稳定。
  const {
    logs,
    addLog,
    clearLogs,
    pendingCount,
    isFollowing,
    freezeLogs,
    showLatestLogs
  } = useLogStream({ flushIntervalMs: settings.LogFlushInterval })
  const showToast = message => {
    const id = `${Date.now()}-${++toastSequence.current}`
    setToastQueue(items => [...items, { id, message, closing: false }])
  }
  const beginToastClose = id => setToasts(items => items.map(item => item.id === id ? { ...item, closing: true } : item))
  const removeToast = id => setToasts(items => items.filter(item => item.id !== id))

  useEffect(() => {
    if (!toastQueue.length) return
    if (toasts.length < 5) {
      const count = Math.min(5 - toasts.length, toastQueue.length)
      setToasts(items => [...items, ...toastQueue.slice(0, count)])
      setToastQueue(items => items.slice(count))
      return
    }
    if (!toasts.some(item => item.closing)) beginToastClose(toasts[0].id)
  }, [toasts, toastQueue])

  const loadEvents = async (manual = false) => {
    try {
      const config = await window.triggerPad?.readConfig()
      if (!config) return
      const items = Object.entries(config)
        .filter(([callback, item]) => callback !== 'Settings' && item && typeof item === 'object' && ('Trigger' in item || 'Condition' in item || 'AudioName' in item || 'AudioBindings' in item))
        .map(([callback, item]) => ({ callback, ...item, Enabled: item.Enabled === true }))
      setEvents(items)
      // 修改原因：旧配置中的 default 代表普通默认播放设备，不是可验证的虚拟麦克风端点。
      // 达成目标：迁移时要求重新确认虚拟输出设备，避免事件测试意外播放到扬声器。
      const nextSettings = {
        ...defaultSettings,
        ...(config.Settings || {}),
        OutputDevice: config.Settings?.OutputDevice === 'default' ? '' : (config.Settings?.OutputDevice || ''),
        SmoothScroll: config.Settings?.SmoothScroll !== false,
        ProbabilityCalculationMode: config.Settings?.ProbabilityCalculationMode === PERCENTAGE_TOTAL_MODE
          ? PERCENTAGE_TOTAL_MODE
          : NORMALIZED_WEIGHT_MODE,
      }
      setSettings(nextSettings)
      const next = items.some(item => item.callback === selected) ? selected : (items[0]?.callback ?? '')
      const nextEvent = items.find(item => item.callback === next)
      // 修改原因：手动刷新原先会无条件用磁盘数据覆盖音频行和音量草稿，
      // 导致用户尚未点击“保存绑定”的事件详情看起来被清空。
      // 达成目标：当前事件仍存在时只刷新列表和事件基础信息，保留正在编辑的详情；
      // 只有当前事件已被删除或内部流程明确要求重新加载时，才重新初始化详情表单。
      const preserveCurrentDetail = manual && next === selected && Boolean(nextEvent)
      setSelected(next)
      if (!preserveCurrentDetail) {
        setAudioBindings(eventBindingRows(nextEvent))
        setUseCustomVolume(nextEvent?.UseCustomVolume === true)
        setVolume(clampVolume(nextEvent?.TriggerVolume ?? nextSettings.DefaultVolume))
      }
      if (manual) addLog('INFO', `事件列表已刷新，共加载 ${items.length} 个事件。`)
    } catch (error) { addLog('ERROR', `读取 config.json 失败：${error.message}`) }
  }

  const syncAudioState = files => {
    setAudio(files)
    setAudioEnabled(current => Object.fromEntries(files.map(item => [item.fileName, current[item.fileName] !== false])))
  }
  const loadAudio = async () => {
    try { syncAudioState(await window.triggerPad?.listAudio() || []) }
    catch (error) { addLog('ERROR', `读取音频目录失败：${error.message}`) }
  }
  const loadOutputDevices = async () => {
    try { setOutputDevices(await window.triggerPad?.listOutputDevices?.() || []) }
    catch (error) { addLog('ERROR', `读取音频输出设备失败：${error.message}`) }
  }
  // 修改原因：设置页需要从 Windows 录音端点中选择真实麦克风，而不是复用播放设备列表。
  // 达成目标：独立加载录音设备，并保留默认通信麦克风的标识。
  const loadInputDevices = async () => {
    try { setInputDevices(await window.triggerPad?.listInputDevices?.() || []) }
    catch (error) { addLog('ERROR', `读取真实麦克风失败：${error.message}`) }
  }

  useEffect(() => {
    loadEvents()
    loadAudio()
    loadInputDevices()
    loadOutputDevices()
    window.triggerPad?.getVirtualMicrophoneStatus?.().then(state => state && setVirtualMicrophoneState(state))
    window.triggerPad?.getUpdateState?.().then(state => state && setUpdateState(state))
  }, [])
  useEffect(() => {
    const removeLogListener = window.triggerPad?.onServerLog(entry => addLog(entry.level, entry.message))
    const removeStatusListener = window.triggerPad?.onServerStatus(status => setRunning(status.running))
    const removeAudioListener = window.triggerPad?.onPreviewAudioState(state => {
      if (state.channel === 'pool') {
        if (state.state === 'started') { setPlayingAudio(state.fileName || ''); setStartingAudio('') }
        if (['ended', 'stopped', 'error'].includes(state.state)) { setPlayingAudio(''); setStartingAudio('') }
        if (state.state === 'error') addLog('ERROR', `播放音频失败：${state.message || '未知错误'}`)
      }
      if (state.channel === 'test' && ['ended', 'stopped', 'error'].includes(state.state)) {
        setTestingAudio(false)
        if (state.state === 'error') {
          addLog('ERROR', `音频测试失败：${state.message || '未知错误'}`)
          showToast('音频测试失败')
        }
      }
    })
    // 修改原因：设备切换和异常来自 Audio Host，不能依赖短音效事件推断。
    // 达成目标：实时更新虚拟麦克风状态，并把错误写入现有诊断日志。
    const removeVirtualMicrophoneListener = window.triggerPad?.onVirtualMicrophoneState?.(state => {
      setVirtualMicrophoneState(state || { state: 'stopped' })
      if (state?.state === 'error') addLog('ERROR', `虚拟麦克风：${state.message || '未知错误'}`)
    })
    const removeUpdateListener = window.triggerPad?.onUpdateState?.(state => {
      setUpdateState(state || defaultUpdateState)
      if (state?.status === 'up-to-date') showToast('当前已是最新版本')
      if (state?.status === 'downloaded') showToast('更新已下载完成')
      if (state?.status === 'error') {
        addLog('ERROR', `检查更新失败：${state.error || '未知错误'}`)
        showToast('检查更新失败')
      }
    })
    return () => { removeLogListener?.(); removeStatusListener?.(); removeAudioListener?.(); removeVirtualMicrophoneListener?.(); removeUpdateListener?.() }
  }, [])
  useEffect(() => {
    // 修改原因：USB 麦克风和虚拟音频端点都可能在窗口失焦期间发生热插拔。
    // 达成目标：窗口重新获得焦点时同时刷新录音与播放设备列表。
    const refreshDevices = () => { loadInputDevices(); loadOutputDevices() }
    window.addEventListener('focus', refreshDevices)
    return () => window.removeEventListener('focus', refreshDevices)
  }, [])
  useEffect(() => { if (tab === 'settings') { loadInputDevices(); loadOutputDevices() } }, [tab])
  useEffect(() => {
    let mounted = true
    window.triggerPad?.isMaximizedWindow?.().then(value => { if (mounted) setIsMaximized(Boolean(value)) })
    window.triggerPad?.isAlwaysOnTop?.().then(value => { if (mounted) setIsAlwaysOnTop(Boolean(value)) })
    const removeMaxListener = window.triggerPad?.onWindowMaximized?.(setIsMaximized)
    const removeTopListener = window.triggerPad?.onWindowAlwaysOnTop?.(setIsAlwaysOnTop)
    return () => { mounted = false; removeMaxListener?.(); removeTopListener?.() }
  }, [])
  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    const updateTheme = event => setSystemTheme(event.matches ? 'dark' : 'light')
    mediaQuery.addEventListener('change', updateTheme)
    return () => mediaQuery.removeEventListener('change', updateTheme)
  }, [])
  useEffect(() => {
    let mounted = true
    Promise.resolve(window.triggerPad?.getAccentColor?.()).then(value => {
      if (mounted && /^#[0-9a-f]{6}$/i.test(String(value || ''))) setAccentColor(value)
    })
    return () => { mounted = false }
  }, [])

  const selectedEvent = useMemo(() => events.find(item => item.callback === selected), [events, selected])
  const availableAudio = useMemo(() => audio.filter(item => audioEnabled[item.fileName] !== false), [audio, audioEnabled])
  const bindingValidation = useMemo(
    () => validateBindingRows(audioBindings, settings.ProbabilityCalculationMode),
    [audioBindings, settings.ProbabilityCalculationMode],
  )
  const bindingProbabilityModel = useMemo(
    () => probabilityModel(audioBindings, settings.ProbabilityCalculationMode),
    [audioBindings, settings.ProbabilityCalculationMode],
  )
  const selectedAudioNames = useMemo(
    () => new Set(audioBindings.filter(row => row.AudioName).map(row => row.AudioName)),
    [audioBindings],
  )
  const currentSavedBindings = useMemo(
    () => selectedEvent ? savedBindings(eventBindingRows(selectedEvent)) : [],
    [selectedEvent],
  )
  const canSaveBinding = Boolean(
    selectedEvent
    && bindingValidation.valid
    && JSON.stringify(bindingValidation.bindings) !== JSON.stringify(currentSavedBindings),
  )
  // 修改原因：事件详情测试必须只走虚拟麦克风，不能在未配置时回退到本地扬声器。
  // 达成目标：仅在用户已选择虚拟输出端时允许“测试给队友听”。
  const hasVirtualMicrophoneOutput = Boolean(settings.OutputDevice && settings.OutputDevice !== 'default')
  // 修改原因：按钮需要使用更简洁、通用的界面文案。
  // 达成目标：将事件详情中的队友音频验证入口显示为“播放测试”。
  const eventTestButtonLabel = '播放测试'
  const scrollClass = settings.SmoothScroll ? ' smooth-scroll' : ''
  const effectiveEventVolume = useCustomVolume ? volume : clampVolume(settings.DefaultVolume)
  // 修改原因：用户需要区分“事件监听已启动”和“虚拟麦克风人声直通正常”。
  // 达成目标：把底层状态转换为简短、稳定的中文界面文案。
  const virtualMicrophoneStatusText = {
    running: '已连接',
    starting: '切换中',
    error: '异常',
    stopped: settings.OutputDevice ? '已停止' : '未配置',
  }[virtualMicrophoneState.state] || '未知'
  useSmoothWheel(settings.SmoothScroll !== false)

  useEffect(() => {
    committedEventVolume.current = {
      callback: selectedEvent?.callback || '',
      volume: selectedEvent?.TriggerVolume == null ? null : clampVolume(selectedEvent.TriggerVolume)
    }
  }, [selectedEvent?.callback, selectedEvent?.TriggerVolume])

  const chooseEvent = callback => {
    const event = events.find(item => item.callback === callback)
    setSelected(callback)
    setAudioBindings(eventBindingRows(event))
    setUseCustomVolume(event?.UseCustomVolume === true)
    setVolume(clampVolume(event?.TriggerVolume ?? settings.DefaultVolume))
  }
  const updateBindingRow = (index, changes) => {
    setAudioBindings(rows => rows.map((row, rowIndex) => rowIndex === index ? { ...row, ...changes } : row))
  }
  const addBindingRow = () => {
    setAudioBindings(rows => rows.length >= MAX_AUDIO_BINDINGS
      ? rows
      : [...rows, {
        AudioName: '',
        Weight: settings.ProbabilityCalculationMode === PERCENTAGE_TOTAL_MODE ? 0 : 100,
      }])
  }
  const removeBindingRow = index => {
    setAudioBindings(rows => {
      const next = rows.filter((_, rowIndex) => rowIndex !== index)
      return next.length ? next : [{ AudioName: '', Weight: 100 }]
    })
  }
  const selectAudioFromPool = fileName => {
    setAudioBindings(rows => {
      if (rows.some(row => row.AudioName.toLocaleLowerCase('zh-CN') === fileName.toLocaleLowerCase('zh-CN'))) return rows
      const emptyIndex = rows.findIndex(row => !row.AudioName)
      if (emptyIndex >= 0) return rows.map((row, index) => index === emptyIndex ? { ...row, AudioName: fileName } : row)
      return rows.map((row, index) => index === 0 ? { ...row, AudioName: fileName } : row)
    })
  }
  const toggleEventEnabled = async (callback, enabled) => {
    const previous = events.find(item => item.callback === callback)?.Enabled === true
    setEvents(items => items.map(item => item.callback === callback ? { ...item, Enabled: enabled } : item))
    try {
      await window.triggerPad?.setEventEnabled?.(callback, enabled)
      addLog('INFO', `${callback} 已${enabled ? '启用' : '禁用'}。`)
    } catch (error) {
      setEvents(items => items.map(item => item.callback === callback ? { ...item, Enabled: previous } : item))
      addLog('ERROR', `保存事件状态失败：${error.message}`)
    }
  }
  const updateEventAudio = async changes => {
    if (!selectedEvent) return false
    const callback = selectedEvent.callback
    const previous = { UseCustomVolume: selectedEvent.UseCustomVolume === true, TriggerVolume: selectedEvent.TriggerVolume }
    setEvents(items => items.map(item => item.callback === callback ? { ...item, ...changes } : item))
    try {
      const saved = await window.triggerPad?.updateEventAudio?.(callback, changes)
      if (saved) setEvents(items => items.map(item => item.callback === callback ? { ...item, ...saved } : item))
      addLog('INFO', `${callback} 的事件音量设置已保存。`)
      return true
    } catch (error) {
      setEvents(items => items.map(item => item.callback === callback ? { ...item, ...previous } : item))
      setUseCustomVolume(previous.UseCustomVolume)
      setVolume(clampVolume(previous.TriggerVolume ?? settings.DefaultVolume))
      addLog('ERROR', `保存事件音量失败：${error.message}`)
      return false
    }
  }
  const toggleCustomVolume = enabled => {
    if (!selectedEvent) return
    const nextVolume = clampVolume(selectedEvent.TriggerVolume ?? volume ?? settings.DefaultVolume)
    setUseCustomVolume(enabled)
    setVolume(nextVolume)
    void updateEventAudio(enabled && selectedEvent.TriggerVolume == null
      ? { UseCustomVolume: true, TriggerVolume: nextVolume }
      : { UseCustomVolume: enabled })
  }
  const commitEventVolume = async () => {
    if (!selectedEvent || !useCustomVolume) return
    const nextVolume = clampVolume(volume)
    const committed = committedEventVolume.current
    if (committed.callback === selectedEvent.callback && committed.volume === nextVolume) return
    const previous = { ...committed }
    committedEventVolume.current = { callback: selectedEvent.callback, volume: nextVolume }
    if (!await updateEventAudio({ TriggerVolume: nextVolume })) committedEventVolume.current = previous
  }
  const bindAudio = async () => {
    if (!selectedEvent || !bindingValidation.valid) return
    try {
      await window.triggerPad?.bindAudio(selectedEvent.callback, bindingValidation.bindings)
      setEvents(items => items.map(item => item.callback === selectedEvent.callback
        ? { ...item, AudioBindings: bindingValidation.bindings }
        : item))
      setAudioBindings(eventBindingRows({ AudioBindings: bindingValidation.bindings }))
      addLog('INFO', `${selectedEvent.callback} 已保存 ${bindingValidation.bindings.length} 个音频绑定。`)
      showToast('绑定成功')
    } catch (error) { addLog('ERROR', `保存音频绑定失败：${error.message}`) }
  }
  const testAudio = async () => {
    if (!bindingValidation.valid || !bindingValidation.bindings.length || testingAudio) return
    setTestingAudio(true)
    try {
      if (!window.triggerPad?.playPreviewAudio) throw new Error('音频播放服务不可用')
      // 修改原因：事件详情测试用于验证队友实际听到的效果。
      // 达成目标：将测试音频固定发送至虚拟麦克风输出设备，并在未配置时给出明确提示。
      if (!hasVirtualMicrophoneOutput) throw new Error('请先在播放设置中选择虚拟麦克风输出设备')
      const selectedBinding = selectDraftBinding(audioBindings, settings.ProbabilityCalculationMode)
      if (!selectedBinding) {
        addLog('INFO', `${selectedEvent.callback} 本次测试概率未命中音频。`)
        showToast('本次概率未命中音频')
        setTestingAudio(false)
        return
      }
      if (!availableAudio.some(item => item.fileName === selectedBinding.AudioName)) {
        addLog('WARN', `测试命中的音频不存在或当前不可用：${selectedBinding.AudioName}`)
        showToast('命中音频不可用，本次静默')
        setTestingAudio(false)
        return
      }
      await window.triggerPad.playPreviewAudio({ channel: 'test', fileName: selectedBinding.AudioName, volume: effectiveEventVolume, outputDevice: settings.OutputDevice })
      addLog('INFO', `正在以 ${effectiveEventVolume}% 音量测试 ${selectedBinding.AudioName}。`)
    } catch (error) {
      addLog('ERROR', `播放音频失败：${error.message}`)
      showToast('音频测试失败')
      setTestingAudio(false)
    }
  }
  const playAudioFile = async fileName => {
    if (playingAudio === fileName || startingAudio === fileName) {
      setPlayingAudio('')
      setStartingAudio('')
      try { await window.triggerPad?.stopPreviewAudio?.('pool') }
      catch (error) { addLog('ERROR', `停止音频失败：${error.message}`) }
      return
    }
    setStartingAudio(fileName)
    try {
      if (!window.triggerPad?.playPreviewAudio) throw new Error('音频播放服务不可用')
      // 修改原因：音频池播放只用于用户本地预听，不应进入队友语音链路。
      // 达成目标：将音频池播放固定路由到本地预听输出设备。
      await window.triggerPad.playPreviewAudio({ channel: 'pool', fileName, volume: settings.DefaultVolume, outputDevice: settings.LocalPreviewOutputDevice })
      addLog('INFO', `正在以 ${settings.DefaultVolume}% 音量播放 ${fileName}。`)
    } catch (error) {
      setPlayingAudio('')
      setStartingAudio('')
      addLog('ERROR', `播放音频失败：${error.message}`)
    }
  }
  const toggleRunning = async () => {
    if (running) {
      const result = await window.triggerPad?.stopServer()
      if (!result?.stopped) addLog('WARN', '监听服务当前未运行。')
      return
    }
    const result = await window.triggerPad?.startServer()
    if (result?.started) setRunning(true)
    else if (result?.message) addLog('ERROR', result.message)
  }
  const toggleAlwaysOnTop = async () => {
    const value = await window.triggerPad?.toggleAlwaysOnTop?.()
    if (typeof value === 'boolean') setIsAlwaysOnTop(value)
  }
  const importAudio = async () => {
    try {
      const result = await window.triggerPad?.importAudio()
      if (result?.files) { syncAudioState(result.files); if (!result.canceled) addLog('INFO', '音频文件已导入。') }
    } catch (error) { addLog('ERROR', `导入音频失败：${error.message}`) }
  }
  const removeSound = async fileName => {
    try {
      const files = await window.triggerPad?.removeAudio(fileName) || []
      syncAudioState(files)
      if (editingAudio === fileName) { setEditingAudio(''); setRenameValue('') }
    } catch (error) { addLog('ERROR', `移除音频失败：${error.message}`) }
  }
  const clearAudio = async () => {
    try { syncAudioState(await window.triggerPad?.clearAudio() || []); setEditingAudio(''); setRenameValue('') }
    catch (error) { addLog('ERROR', `清空音频失败：${error.message}`) }
  }
  const beginRenameAudio = fileName => {
    renameCancelled.current = false
    setEditingAudio(fileName)
    setRenameValue(fileName)
  }
  const cancelRenameAudio = () => {
    renameCancelled.current = true
    setEditingAudio('')
    setRenameValue('')
  }
  const submitRenameAudio = event => {
    event.preventDefault()
    event.stopPropagation()
    void saveRenameAudio()
  }
  const saveRenameAudio = async () => {
    if (renamingAudio || renameSubmitting.current || !editingAudio || renameCancelled.current) return
    const oldFileName = editingAudio
    let newFileName = renameValue.trim()
    if (!newFileName) { addLog('ERROR', '音频文件名不能为空。'); return }
    const oldExtension = oldFileName.slice(oldFileName.lastIndexOf('.')).toLowerCase()
    const newExtensionIndex = newFileName.lastIndexOf('.')
    const newExtension = newExtensionIndex > 0 ? newFileName.slice(newExtensionIndex).toLowerCase() : ''
    if (!newExtension) newFileName += oldExtension
    if (newExtension && newExtension !== oldExtension) { addLog('ERROR', '重命名不能修改音频文件后缀。'); return }
    if (/[<>:"/\\|?*\u0000-\u001f]/.test(newFileName) || /[. ]$/.test(newFileName)) { addLog('ERROR', '音频文件名包含 Windows 不允许的字符。'); return }
    if (newFileName === oldFileName) { cancelRenameAudio(); return }
    renameSubmitting.current = true
    setRenamingAudio(true)
    try {
      const result = await window.triggerPad?.renameAudio(oldFileName, newFileName)
      syncAudioState(result?.files || [])
      setAudioBindings(rows => rows.map(row => row.AudioName === oldFileName ? { ...row, AudioName: newFileName } : row))
      await loadEvents()
      setEditingAudio('')
      setRenameValue('')
      addLog('INFO', `${oldFileName} 已重命名为 ${newFileName}。`)
    } catch (error) { addLog('ERROR', `重命名音频失败：${error.message}`) }
    finally { renameSubmitting.current = false; setRenamingAudio(false); renameCancelled.current = false }
  }
  const updateSettings = async changes => {
    const previous = settings
    const next = { ...settings, ...changes }
    setSettings(next)
    try {
      await window.triggerPad?.updateSettings(changes)
      if (Object.prototype.hasOwnProperty.call(changes, 'ProbabilityCalculationMode')) await loadEvents()
      addLog('INFO', '设置已保存。')
      showToast('设置已保存')
      return true
    } catch (error) {
      setSettings(previous)
      addLog('ERROR', `保存设置失败：${error.message}`)
      return false
    }
  }
  const checkForUpdates = async () => {
    try { await window.triggerPad?.checkForUpdates?.() }
    catch (error) {
      addLog('ERROR', `检查更新失败：${error.message}`)
      showToast('检查更新失败')
    }
  }
  const installDownloadedUpdate = async () => {
    try { await window.triggerPad?.installDownloadedUpdate?.() }
    catch (error) {
      addLog('ERROR', `安装更新失败：${error.message}`)
      showToast('安装更新失败')
    }
  }

  const activeTheme = settings.Theme === 'system' ? systemTheme : settings.Theme
  const accentStyle = { '--accent-color': accentColor, '--accent-soft': hexToRgba(accentColor, 0.16), '--accent-muted': hexToRgba(accentColor, 0.09), '--accent-border': hexToRgba(accentColor, 0.58) }
  return <div className={`app-shell theme-${activeTheme}`} style={accentStyle}>
    <header className="window-titlebar">
      <div className="titlebar-drag" onDoubleClick={() => window.triggerPad?.toggleMaximizeWindow?.()}><div className="titlebar-mark"><img src="/TriggerPad.ico" alt="" /></div><strong>TriggerPad</strong><span className="titlebar-version">v{updateState.currentVersion || '—'}</span></div>
      <div className="window-controls" onDoubleClick={event => event.stopPropagation()}><button type="button" className={`pin-window ${isAlwaysOnTop ? 'active' : ''}`} title={isAlwaysOnTop ? '取消置顶' : '窗口置顶'} aria-label={isAlwaysOnTop ? '取消置顶' : '窗口置顶'} onClick={toggleAlwaysOnTop} /><button type="button" className="minimize-window" title="最小化" aria-label="最小化" onClick={() => window.triggerPad?.minimizeWindow?.()} /><button type="button" className={isMaximized ? 'restore-window' : 'maximize-window'} title={isMaximized ? '还原' : '最大化'} aria-label={isMaximized ? '还原' : '最大化'} onClick={() => window.triggerPad?.toggleMaximizeWindow?.()} /><button type="button" className="close-window" title="关闭" aria-label="关闭" onClick={() => window.triggerPad?.closeWindow?.()} /></div>
    </header>
    <nav className="tabs" aria-label="主导航">{[['events', '事件'], ['logs', '日志'], ['tools', '工具'], ['settings', '设置']].map(([id, text]) => <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{text}</button>)}</nav>
    <main className="workspace">
      {tab === 'events' && <>
        <div className="event-sidebar"><aside className="event-queue panel"><PanelHead title="可用触发事件" action="刷新" onAction={() => loadEvents(true)} /><div className={`event-list${scrollClass}`}>{events.map(event => { const isBound = eventBindingRows(event).some(binding => binding.AudioName); return <div className={`event-row ${event.callback === selected ? 'selected' : ''} ${event.Enabled !== true ? 'disabled' : ''}`} role="button" tabIndex="0" aria-pressed={event.callback === selected} key={event.callback} onClick={() => chooseEvent(event.callback)} onKeyDown={keyEvent => { if (keyEvent.target === keyEvent.currentTarget && (keyEvent.key === 'Enter' || keyEvent.key === ' ')) { keyEvent.preventDefault(); chooseEvent(event.callback) } }}><input className="native-check event-check" type="checkbox" checked={event.Enabled === true} onChange={changeEvent => toggleEventEnabled(event.callback, changeEvent.target.checked)} onClick={clickEvent => clickEvent.stopPropagation()} aria-label={`${event.Trigger || event.callback} 启用`} /><span className="event-copy"><strong>{event.Trigger || event.callback}</strong><small>{event.callback}</small></span><span className={`event-status ${event.Enabled !== true ? 'disabled-status' : (isBound ? 'bound' : 'unbound')}`}>{event.Enabled !== true ? '已禁用' : (isBound ? '已启用' : '未绑定')}</span></div> })}{!events.length && <p className="empty-state">尚未从 config.json 读取到事件</p>}</div><div className="queue-footer"><span>{events.length} 个事件</span><span className="hint">点击事件查看详情</span></div></aside><div className="sidebar-start"><StartControl running={running} onToggle={toggleRunning} /></div></div>
        <section className="event-details panel"><PanelHead title="事件详情" />{selectedEvent ? <><div className={`detail-scroll${scrollClass}`}><div className="detail-summary"><span>事件名称</span><strong>{selectedEvent.Trigger || selectedEvent.callback}</strong><code>{selectedEvent.callback}</code></div><div className="condition-row"><span>触发条件</span><p>{selectedEvent.Condition || '未设置条件说明'}</p></div><div className="form-list compact-form">{/* 修改原因：事件音量属于触发行为设置，应先于音频绑定展示；达成目标：让用户按触发条件、音量、音频的顺序完成配置。 */}<Field label={<span className="event-volume-label"><input className="native-check" type="checkbox" checked={useCustomVolume} onChange={event => toggleCustomVolume(event.target.checked)} aria-label="单独使用事件触发音量" /><span>触发音量 · {effectiveEventVolume}%</span></span>}><input type="range" min="0" max="100" value={effectiveEventVolume} disabled={!useCustomVolume} onChange={event => setVolume(clampVolume(event.target.value))} onPointerUp={commitEventVolume} onKeyUp={commitEventVolume} onBlur={commitEventVolume} /></Field><AudioBindingEditor rows={audioBindings} mode={settings.ProbabilityCalculationMode} availableAudio={availableAudio} model={bindingProbabilityModel} validation={bindingValidation} onChange={updateBindingRow} onAdd={addBindingRow} onRemove={removeBindingRow} /></div></div><div className="detail-actions"><button className="secondary" title={hasVirtualMicrophoneOutput ? '按当前概率通过虚拟麦克风播放测试' : '请先在播放设置中选择虚拟麦克风输出设备'} disabled={!bindingValidation.valid || !bindingValidation.bindings.length || testingAudio || !hasVirtualMicrophoneOutput} onClick={testAudio}>{eventTestButtonLabel}</button><button className="primary bind" disabled={!canSaveBinding} onClick={bindAudio}>保存绑定</button></div></> : <div className="empty-detail"><span>⌁</span><strong>选择左侧事件</strong><p>从事件队列中选择一项以查看详情</p></div>}</section>
        <aside className="audio-pool panel"><PanelHead title="音频池" /><div className="audio-pool-meta"><span>本地音频文件</span><strong>{audio.length}</strong></div><div className={`audio-list${scrollClass}`}>{audio.map(item => { const isPlaying = playingAudio === item.fileName || startingAudio === item.fileName; return <div className={`audio-item ${selectedAudioNames.has(item.fileName) ? 'selected' : ''} ${audioEnabled[item.fileName] === false ? 'disabled' : ''}`} key={item.fileName} onClick={() => { if (audioEnabled[item.fileName] !== false && editingAudio !== item.fileName) selectAudioFromPool(item.fileName) }}><input className="native-check audio-check" type="checkbox" checked={audioEnabled[item.fileName] !== false} onChange={event => { const enabled = event.target.checked; setAudioEnabled(current => ({ ...current, [item.fileName]: enabled })) }} onClick={event => event.stopPropagation()} aria-label={`${item.fileName} 可用于绑定`} />{editingAudio === item.fileName ? <form className="audio-rename-form" onSubmit={submitRenameAudio} onClick={event => event.stopPropagation()}><input className="audio-rename-input" value={renameValue} autoFocus disabled={renamingAudio} onChange={event => setRenameValue(event.target.value)} onBlur={() => { if (!renameCancelled.current) saveRenameAudio() }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void saveRenameAudio() } if (event.key === 'Escape') { event.preventDefault(); cancelRenameAudio() } }} onClick={event => event.stopPropagation()} aria-label="重命名音频文件" /></form> : <span title={item.fileName}>{item.fileName}</span>}<div className="audio-item-actions" onClick={event => event.stopPropagation()}><button type="button" className={`audio-action ${isPlaying ? 'audio-pause' : 'audio-play'}`} title={isPlaying ? '停止播放' : '播放音频'} aria-label={isPlaying ? '停止播放' : '播放音频'} onClick={() => playAudioFile(item.fileName)} /><button type="button" className="audio-action audio-rename" title="重命名音频" aria-label="重命名音频" disabled={renamingAudio} onClick={() => beginRenameAudio(item.fileName)} /><button type="button" className="audio-action audio-delete" title="移除音频" aria-label="移除音频" disabled={renamingAudio} onClick={() => removeSound(item.fileName)} /></div></div> })}{!audio.length && <p className="empty-state">还没有音频文件</p>}</div><div className="audio-actions"><button onClick={importAudio}>导入音频</button><button onClick={clearAudio}>清空</button></div></aside>
      </>}
      {tab === 'logs' && <div className="wide-view"><VirtualLogList logs={logs} pendingCount={pendingCount} isFollowing={isFollowing} onFreeze={freezeLogs} onShowLatest={showLatestLogs} onClear={clearLogs} scrollClass={scrollClass} /></div>}
      {tab === 'tools' && <div className="wide-view"><Tools scrollClass={scrollClass} onAudioPoolChanged={loadAudio} onLog={addLog} onToast={showToast} /></div>}
      {tab === 'settings' && <div className="wide-view"><Settings settings={settings} inputDevices={inputDevices} outputDevices={outputDevices} virtualMicrophoneState={virtualMicrophoneState} updateState={updateState} onUpdate={updateSettings} onCheckForUpdates={checkForUpdates} onInstallUpdate={installDownloadedUpdate} onOpenReleases={() => window.triggerPad?.openReleasesPage?.()} /></div>}
    </main>
    <footer className={`app-footer ${tab === 'events' ? 'events-footer' : ''}`}>{tab === 'logs' && <StartControl running={running} onToggle={toggleRunning} />}<div className="status-strip"><Metric label="连接状态" value={running ? '已连接' : '未连接'} good={running} /><Metric label="虚拟麦克风" value={virtualMicrophoneStatusText} good={virtualMicrophoneState.state === 'running'} /><Metric label="事件源" value="CS2 GSI" /></div></footer>
    <ToastStack toasts={toasts} onAutoClose={beginToastClose} onRemove={removeToast} />
  </div>
}

function formatProbability(value) {
  if (!Number.isFinite(value)) return '0%'
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`
}

function AudioBindingEditor({ rows, mode, availableAudio, model, validation, onChange, onAdd, onRemove }) {
  const selectedNames = rows.map(row => row.AudioName.toLocaleLowerCase('zh-CN'))
  return <div className="binding-editor">
    <div className="binding-header"><span>触发概率</span><span>绑定音频</span><span /></div>
    <div className="binding-rows">
      {rows.map((row, index) => {
        const selectedAvailable = availableAudio.some(item => item.fileName === row.AudioName)
        const probability = model.bindings.find(binding => binding.AudioName === row.AudioName)?.probabilityPercent ?? 0
        return <div className="binding-row" key={`${index}-${row.AudioName}`}>
          <div className="number-stepper">
            <input type="number" min="0" max="100" step="1" value={row.Weight} onChange={event => onChange(index, { Weight: Math.max(0, Math.min(100, Math.round(Number(event.target.value) || 0))) })} aria-label={`第 ${index + 1} 个音频的触发概率`} />
            <span className="stepper-buttons"><button type="button" className="stepper-up" onClick={() => onChange(index, { Weight: Math.min(100, row.Weight + 1) })} aria-label="增加概率" /><button type="button" className="stepper-down" onClick={() => onChange(index, { Weight: Math.max(0, row.Weight - 1) })} aria-label="减少概率" /></span>
          </div>
          <select value={row.AudioName} onChange={event => onChange(index, { AudioName: event.target.value })} aria-label={`第 ${index + 1} 个绑定音频`}>
            <option value="">未选择音频</option>
            {row.AudioName && !selectedAvailable && <option value={row.AudioName}>{row.AudioName}（文件不存在或不可用）</option>}
            {availableAudio.map(item => {
              const duplicate = selectedNames.some((name, rowIndex) => rowIndex !== index && name === item.fileName.toLocaleLowerCase('zh-CN'))
              return <option key={item.fileName} value={item.fileName} disabled={duplicate}>{item.fileName}{duplicate ? '（已绑定）' : ''}</option>
            })}
          </select>
          {index > 0 ? <button type="button" className="binding-remove" title="删除此绑定" aria-label={`删除第 ${index + 1} 个音频绑定`} onClick={() => onRemove(index)}>×</button> : <span className="binding-remove-placeholder" />}
          <small className="binding-probability">实际 {formatProbability(probability)}</small>
        </div>
      })}
    </div>
    <div className="binding-footer">
      {rows.length < MAX_AUDIO_BINDINGS && <button type="button" className="add-binding" onClick={onAdd}>添加多个音频</button>}
      <div className={`binding-summary${validation.valid ? '' : ' invalid'}`}>
        <span>{mode === PERCENTAGE_TOTAL_MODE ? '百分比合计' : '输入合计'}：{model.total}</span>
        <span>不播放：{formatProbability(model.noPlaybackPercent)}</span>
        {!validation.valid && <strong>{validation.message}</strong>}
      </div>
    </div>
  </div>
}

function Metric({ label, value, good }) { return <div className="metric"><span>{label}</span><strong className={good ? 'good' : ''}>{value}</strong></div> }
function StartControl({ running, onToggle }) { return <div className="start-block"><div className="listen-row"><span className="start-label">自动监听事件</span><span className={running ? 'signal live' : 'signal'}>{running ? '运行中' : '待启动'}</span></div><button className={running ? 'primary running' : 'primary'} onClick={onToggle}>{running ? '停止软件' : '启动软件'}</button></div> }
function Settings({ settings, inputDevices, outputDevices, virtualMicrophoneState, updateState, onUpdate, onCheckForUpdates, onInstallUpdate, onOpenReleases }) {
  const [activeSection, setActiveSection] = useState('interface')
  const [defaultVolumeDraft, setDefaultVolumeDraft] = useState(clampVolume(settings.DefaultVolume))
  const committedDefaultVolume = useRef(clampVolume(settings.DefaultVolume))
  const scrollRef = useRef(null)
  const sectionRefs = useRef({})
  const categories = [
    { id: 'interface', label: '界面设置' },
    { id: 'playback', label: '播放设置' },
    { id: 'updates', label: '更新设置' },
    { id: 'help', label: '帮助' }
  ]
  const smooth = settings.SmoothScroll !== false
  // 修改原因：固定麦克风断开时必须保留原选项并明确提示，而默认模式始终有效。
  // 达成目标：避免热插拔后选择框静默跳到其他真实麦克风。
  const selectedInputDeviceAvailable = settings.InputDevice === 'default' || inputDevices.some(device => device.id === settings.InputDevice)
  // 修改原因：虚拟输出与本地预听输出的断开提示语义不同。
  // 达成目标：分别校验两类设备，并引导用户只为事件链路选择虚拟输出端。
  const selectedVirtualDeviceAvailable = !settings.OutputDevice || outputDevices.some(device => device.id === settings.OutputDevice)
  const selectedPreviewDeviceAvailable = settings.LocalPreviewOutputDevice === 'default' || outputDevices.some(device => device.id === settings.LocalPreviewOutputDevice)
  const updateStatusText = {
    idle: '等待检查',
    checking: '正在检查更新',
    available: '发现新版本，正在准备下载',
    downloading: `正在下载 · ${Math.round(updateState.progress || 0)}%`,
    downloaded: '更新已就绪，等待安装',
    'up-to-date': '当前已是最新版本',
    error: `检查失败：${updateState.error || '未知错误'}`,
    unsupported: '开发模式不支持在线更新',
  }[updateState.status] || '等待检查'
  const updateActionLabel = updateState.status === 'downloaded'
    ? '重启并安装'
    : updateState.status === 'checking'
      ? '正在检查'
      : updateState.status === 'error'
        ? '重试'
        : '立即检查更新'
  const updateActionDisabled = ['checking', 'available', 'downloading', 'unsupported'].includes(updateState.status)

  useEffect(() => {
    const nextVolume = clampVolume(settings.DefaultVolume)
    committedDefaultVolume.current = nextVolume
    setDefaultVolumeDraft(nextVolume)
  }, [settings.DefaultVolume])

  useEffect(() => {
    const root = scrollRef.current
    if (!root) return undefined
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(entry => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0]
      if (visible?.target?.id) setActiveSection(visible.target.id)
    }, { root, threshold: [0.2, 0.5, 0.8] })
    Object.values(sectionRefs.current).forEach(section => section && observer.observe(section))
    return () => observer.disconnect()
  }, [])

  const jumpTo = id => {
    setActiveSection(id)
    sectionRefs.current[id]?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' })
  }
  const commitDefaultVolume = async () => {
    const nextVolume = clampVolume(defaultVolumeDraft)
    if (nextVolume === committedDefaultVolume.current) return
    const previous = committedDefaultVolume.current
    committedDefaultVolume.current = nextVolume
    if (!await onUpdate({ DefaultVolume: nextVolume })) committedDefaultVolume.current = previous
  }

  return <div className="settings-layout">
    <aside className="settings-nav panel" aria-label="设置分类">
      <div className="settings-nav-head">设置分类</div>
      <div className={`settings-nav-list${smooth ? ' smooth-scroll' : ''}`}>{categories.map(category => <button key={category.id} className={activeSection === category.id ? 'active' : ''} onClick={() => jumpTo(category.id)}>{category.label}</button>)}</div>
    </aside>
    <div className={`settings-scroll${smooth ? ' smooth-scroll' : ''}`} ref={scrollRef}>
      <section id="interface" className="settings-section panel" ref={node => { sectionRefs.current.interface = node }}>
        <PanelHead title="界面设置" />
        <div className="form-list settings-form-list"><Toggle title="开机自动启动" hint="系统登录后自动启动 TriggerPad" value={settings.LaunchAtStartup} setValue={value => onUpdate({ LaunchAtStartup: value })} /><Field label="界面色调"><select value={settings.Theme} onChange={event => onUpdate({ Theme: event.target.value })}><option value="light">太阳模式（亮色）</option><option value="dark">深色模式</option><option value="system">跟随系统</option></select></Field><Toggle title="平滑滚动" hint="启用列表和设置区域的平滑滚动" value={settings.SmoothScroll !== false} setValue={value => onUpdate({ SmoothScroll: value })} /></div>
      </section>
      <section id="playback" className="settings-section panel" ref={node => { sectionRefs.current.playback = node }}>
        <PanelHead title="播放设置" />
        <div className="form-list settings-form-list"><Field label={`默认触发音量 · ${defaultVolumeDraft}%`}><input type="range" min="0" max="100" value={defaultVolumeDraft} onChange={event => setDefaultVolumeDraft(clampVolume(event.target.value))} onPointerUp={commitDefaultVolume} onKeyUp={commitDefaultVolume} onBlur={commitDefaultVolume} /></Field><Field label="概率计算方式"><select value={settings.ProbabilityCalculationMode} onChange={event => onUpdate({ ProbabilityCalculationMode: event.target.value })}><option value={NORMALIZED_WEIGHT_MODE}>权重自动归一</option><option value={PERCENTAGE_TOTAL_MODE}>百分比合计</option></select></Field><Field label={`真实麦克风 · ${virtualMicrophoneState.state === 'running' ? '直通中' : '未直通'}`}><select value={settings.InputDevice} onChange={event => onUpdate({ InputDevice: event.target.value })}><option value="default">跟随 Windows 默认通信麦克风</option>{!selectedInputDeviceAvailable && <option value={settings.InputDevice}>设备不可用（等待恢复或重新选择）</option>}{inputDevices.map(device => <option key={device.id} value={device.id}>{device.name}{device.isDefault ? '（系统默认）' : ''}</option>)}</select></Field><Field label="虚拟麦克风输出设备"><select value={settings.OutputDevice} onChange={event => onUpdate({ OutputDevice: event.target.value })}><option value="">请选择虚拟麦克风输出设备</option>{!selectedVirtualDeviceAvailable && <option value={settings.OutputDevice}>设备不可用（请重新选择）</option>}{outputDevices.map(device => <option key={device.id} value={device.id}>{device.name}{device.isTriggerPadVirtualInput ? '（TriggerPad 内置）' : ''}</option>)}</select></Field><Field label="本地预听输出设备"><select value={settings.LocalPreviewOutputDevice} onChange={event => onUpdate({ LocalPreviewOutputDevice: event.target.value })}><option value="default">系统默认扬声器/耳机</option>{!selectedPreviewDeviceAvailable && <option value={settings.LocalPreviewOutputDevice}>设备不可用（播放时使用默认设备）</option>}{outputDevices.map(device => <option key={device.id} value={device.id}>{device.name}{device.isDefault ? '（系统默认）' : ''}</option>)}</select></Field></div>
      </section>
      <section id="updates" className="settings-section panel" ref={node => { sectionRefs.current.updates = node }}>
        <PanelHead title="更新设置" />
        <div className="form-list settings-form-list update-settings">
          <Toggle title="自动检查更新" hint="启动后检查，并在应用驻留期间每 6 小时检查一次" value={settings.AutoCheckUpdates !== false} setValue={value => onUpdate({ AutoCheckUpdates: value })} />
          <div className="update-summary">
            <div><span>当前版本</span><strong>v{updateState.currentVersion || '—'}</strong></div>
            {updateState.availableVersion && <div><span>可用版本</span><strong>v{updateState.availableVersion}</strong></div>}
            <div><span>更新状态</span><strong>{updateStatusText}</strong></div>
            {updateState.lastCheckedAt && <div><span>最近检查</span><strong>{new Date(updateState.lastCheckedAt).toLocaleString('zh-CN')}</strong></div>}
          </div>
          {updateState.releaseNotes && <div className="update-notes"><strong>更新说明</strong><p>{updateState.releaseNotes}</p></div>}
          <div className="update-actions">
            <button className="primary" type="button" disabled={updateActionDisabled} onClick={updateState.status === 'downloaded' ? onInstallUpdate : onCheckForUpdates}>{updateActionLabel}</button>
            {(updateState.status === 'error' || updateState.status === 'unsupported') && <button className="secondary" type="button" onClick={onOpenReleases}>手动下载</button>}
          </div>
        </div>
      </section>
      <section id="help" className="settings-section panel" ref={node => { sectionRefs.current.help = node }}>
        <PanelHead title="帮助" />
        <HelpContent />
      </section>
    </div>
  </div>
}
function HelpContent() { return <div className="help-body"><div className="help-hero"><span className="help-icon">?</span><div><h1>让游戏事件发出声音</h1><p>TriggerPad 通过 CS2 Game State Integration 监听游戏事件，并播放你绑定的本地音频。</p></div></div><div className="help-steps"><div><b>01</b><strong>导入音频</strong><span>在事件页右侧音频池导入 wav、mp3 等文件。</span></div><div><b>02</b><strong>绑定事件</strong><span>选择左侧事件，挑选音频后保存绑定。</span></div><div><b>03</b><strong>启动监听</strong><span>在事件页或日志页启动软件，开始接收 CS2 GSI 事件。</span></div></div></div> }
function Tools({ scrollClass, onAudioPoolChanged, onLog, onToast }) {
  const [inputFiles, setInputFiles] = useState([])
  const [outputFiles, setOutputFiles] = useState([])
  const [outputSelected, setOutputSelected] = useState({})
  const [targetFormat, setTargetFormat] = useState('')
  const [converting, setConverting] = useState(false)
  const [progressByFile, setProgressByFile] = useState({})

  const syncOutputFiles = files => {
    setOutputFiles(files)
    setOutputSelected(current => Object.fromEntries(files.map(file => [file.fileName, current[file.fileName] !== false])))
  }
  const loadQueues = async () => {
    const [inputs, outputs] = await Promise.all([
      window.triggerPad?.listConverterInput?.() || [],
      window.triggerPad?.listConverterOutput?.() || []
    ])
    setInputFiles(inputs)
    syncOutputFiles(outputs)
  }
  useEffect(() => {
    void loadQueues().catch(error => onLog('ERROR', `读取转换工具失败：${error.message}`))
    const removeProgressListener = window.triggerPad?.onConverterProgress?.(update => {
      if (!update?.fileName) return
      setProgressByFile(current => ({ ...current, [update.fileName]: { state: update.state, progress: update.progress ?? 0, message: update.message || '' } }))
    })
    return () => removeProgressListener?.()
  }, [])

  const importInput = async () => {
    try {
      const result = await window.triggerPad?.importConverterAudio?.()
      if (result?.files) {
        setInputFiles(result.files)
        if (!result.canceled) onLog('INFO', '待转换音频已导入。')
      }
    } catch (error) { onLog('ERROR', `导入待转换音频失败：${error.message}`) }
  }
  const removeInput = async fileName => {
    try {
      setInputFiles(await window.triggerPad?.removeConverterInput?.(fileName) || [])
      setProgressByFile(current => { const next = { ...current }; delete next[fileName]; return next })
    } catch (error) { onLog('ERROR', `移除待转换音频失败：${error.message}`) }
  }
  const clearInput = async () => {
    try {
      await window.triggerPad?.clearConverterInput?.()
      setInputFiles([])
      setProgressByFile({})
    } catch (error) { onLog('ERROR', `清空待转换音频失败：${error.message}`) }
  }
  const startConversion = async () => {
    if (!inputFiles.length || !targetFormat || converting) return
    setConverting(true)
    setProgressByFile(Object.fromEntries(inputFiles.map(file => [file.fileName, { state: 'queued', progress: 0, message: '' }])))
    try {
      const result = await window.triggerPad?.convertAudio?.(targetFormat)
      setInputFiles(result?.inputFiles || inputFiles)
      syncOutputFiles(result?.outputFiles || [])
      if (result?.statuses) setProgressByFile(result.statuses)
      const failed = Object.values(result?.statuses || {}).filter(status => status.state === 'error').length
      onLog(failed ? 'WARN' : 'INFO', failed ? `转换完成，${failed} 个文件失败。` : '音频转换完成。')
      onToast(failed ? '部分音频转换失败' : '音频转换完成')
    } catch (error) {
      onLog('ERROR', `音频转换失败：${error.message}`)
      onToast('音频转换失败')
    } finally { setConverting(false) }
  }
  const clearOutput = async () => {
    try {
      await window.triggerPad?.clearConverterOutput?.()
      setOutputFiles([])
      setOutputSelected({})
    } catch (error) { onLog('ERROR', `清空转换结果失败：${error.message}`) }
  }
  const addSelectedOutput = async () => {
    const selectedFiles = outputFiles.filter(file => outputSelected[file.fileName] !== false).map(file => file.fileName)
    if (!selectedFiles.length) return
    try {
      await window.triggerPad?.addConverterOutputToAudioPool?.(selectedFiles)
      await onAudioPoolChanged()
      onLog('INFO', `已将 ${selectedFiles.length} 个转换结果加入音频池。`)
      onToast('已加入音频池')
    } catch (error) { onLog('ERROR', `加入音频池失败：${error.message}`) }
  }
  const selectedOutputCount = outputFiles.filter(file => outputSelected[file.fileName] !== false).length

  return <section className="panel tools-panel">
    <PanelHead title="音频格式转换器" />
    <div className={`tools-body converter-layout${scrollClass}`}>
      <section className="converter-pool panel" aria-labelledby="converter-input-title">
        <PanelHead title="待转换音频" />
        <div className="audio-pool-meta"><span>支持 MP3、WAV、M4A</span><strong>{inputFiles.length}</strong></div>
        <div className="converter-list">
          {inputFiles.map(file => {
            const status = progressByFile[file.fileName]
            const progress = Math.max(0, Math.min(100, status?.progress || 0))
            return <div className={`converter-input-item ${status?.state || ''}`} key={file.fileName} style={{ '--conversion-progress': `${progress}%` }} title={status?.message || file.fileName}>
              <span>{file.fileName}</span>
              {status?.state === 'running' && <small>{progress}%</small>}
              {status?.state === 'success' && <small>完成</small>}
              {status?.state === 'error' && <small>失败</small>}
              <button type="button" className="audio-action audio-delete" title="移除音频" aria-label="移除音频" disabled={converting} onClick={() => removeInput(file.fileName)} />
            </div>
          })}
          {!inputFiles.length && <p className="empty-state">还没有待转换音频</p>}
        </div>
        <div className="audio-actions"><button disabled={converting} onClick={importInput}>导入音频</button><button disabled={converting || !inputFiles.length} onClick={clearInput}>清空</button></div>
      </section>
      <section className="converter-controls" aria-label="转换控制">
        <button className="primary converter-start" disabled={converting || !inputFiles.length || !targetFormat} onClick={startConversion}>{converting ? '正在转换' : '开始转换'}</button>
        <label className="converter-target"><span>目标格式</span><select value={targetFormat} disabled={converting} onChange={event => setTargetFormat(event.target.value)}><option value="">选择目标格式</option><option value="wav">WAV</option><option value="mp3">MP3</option><option value="m4a">M4A</option></select></label>
      </section>
      <section className="converter-pool panel" aria-labelledby="converter-output-title">
        <PanelHead title="转换结果" />
        <div className="audio-pool-meta"><span>勾选后加入事件音频池</span><strong>{outputFiles.length}</strong></div>
        <div className="converter-list">
          {outputFiles.map(file => <label className="converter-output-item" key={file.fileName}><input className="native-check" type="checkbox" checked={outputSelected[file.fileName] !== false} disabled={converting} onChange={event => setOutputSelected(current => ({ ...current, [file.fileName]: event.target.checked }))} /><span title={file.fileName}>{file.fileName}</span></label>)}
          {!outputFiles.length && <p className="empty-state">还没有转换结果</p>}
        </div>
        <div className="audio-actions"><button disabled={converting || !selectedOutputCount} onClick={addSelectedOutput}>加入音频池</button><button disabled={converting || !outputFiles.length} onClick={clearOutput}>清空</button></div>
      </section>
    </div>
  </section>
}
function PanelHead({ title, action, onAction }) { return <div className="panel-head"><strong>{title}</strong>{action && <button onClick={onAction}>{action}</button>}</div> }
function Field({ label, children }) { return <div className="field"><span>{label}</span>{children}</div> }
function Toggle({ title, hint, value, setValue }) { return <label className="toggle-row"><div><strong>{title}</strong><small>{hint}</small></div><input className="native-check switch" type="checkbox" checked={value} onChange={event => setValue(event.target.checked)} /></label> }
function ToastStack({ toasts, onAutoClose, onRemove }) { return <div className="toast-stack" aria-live="polite">{toasts.map(toast => <Toast key={toast.id} toast={toast} onAutoClose={() => onAutoClose(toast.id)} onRemove={() => onRemove(toast.id)} />)}</div> }
function Toast({ toast, onAutoClose, onRemove }) {
  const timerRef = useRef(null)
  const remainingRef = useRef(3000)
  const startedRef = useRef(0)

  const startTimer = () => {
    if (toast.closing || timerRef.current) return
    startedRef.current = performance.now()
    timerRef.current = setTimeout(() => { timerRef.current = null; remainingRef.current = 0; onAutoClose() }, remainingRef.current)
  }
  const pauseTimer = () => {
    if (!timerRef.current) return
    clearTimeout(timerRef.current)
    timerRef.current = null
    remainingRef.current = Math.max(0, remainingRef.current - (performance.now() - startedRef.current))
  }

  useEffect(() => {
    startTimer()
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])
  useEffect(() => {
    if (!toast.closing) return undefined
    pauseTimer()
    const timer = setTimeout(onRemove, 220)
    return () => clearTimeout(timer)
  }, [toast.closing])

  return <div className={`save-toast${toast.closing ? ' leaving' : ''}`} role="status" onMouseEnter={pauseTimer} onMouseLeave={startTimer}><span>{toast.message}</span><button className="toast-close" type="button" aria-label="关闭提示" title="关闭" onClick={onRemove}>×</button><i className="toast-progress" aria-hidden="true" /></div>
}
