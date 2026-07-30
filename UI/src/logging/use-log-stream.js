import { useCallback, useEffect, useRef, useState } from 'react'
import { formatLogTime, LOG_FLUSH_INTERVAL_MS } from './log-buffer.mjs'
import { LogStreamState } from './log-stream-state.mjs'

export function useLogStream() {
  const stateRef = useRef(null)
  if (stateRef.current === null) stateRef.current = new LogStreamState()

  const timerRef = useRef(null)
  const [view, setView] = useState(() => stateRef.current.view())

  const flushPendingLogs = useCallback(() => {
    timerRef.current = null
    setView(stateRef.current.flush())
  }, [])

  const addLog = useCallback((level, message) => {
    stateRef.current.enqueue({
      time: formatLogTime(),
      level: String(level || 'INFO').toUpperCase(),
      message: String(message ?? '')
    })

    // 原实现每收到一条日志就调用 setState，高频输入时会产生大量 React 调度和重复渲染。
    // 这里让同一 100ms 窗口内的日志共用一个单次定时器，再一次性发布测试过的状态快照；
    // 目的是显著降低渲染提交次数，同时保证日志先后顺序不会因批量处理而改变。
    if (timerRef.current === null) {
      timerRef.current = setTimeout(flushPendingLogs, LOG_FLUSH_INTERVAL_MS)
    }
  }, [flushPendingLogs])

  const clearLogs = useCallback(() => {
    // 只清状态而不取消定时器，会让清空前安排的回调在稍后再次触发界面更新。
    // 因此清空同步撤销定时器并重置完整状态机，目的是确保旧队列不会“复活”。
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setView(stateRef.current.clear())
  }, [])

  const freezeLogs = useCallback(() => {
    setView(current => current.isFollowing ? stateRef.current.freeze() : current)
  }, [])

  const showLatestLogs = useCallback(() => {
    setView(stateRef.current.resume())
  }, [])

  useEffect(() => () => {
    // 组件卸载后继续执行批量回调会保留无效闭包，并尝试更新已经销毁的界面。
    // 清理定时器的目的，是让日志流生命周期严格跟随应用组件，避免隐藏的内存与调度残留。
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    timerRef.current = null
  }, [])

  return {
    ...view,
    addLog,
    clearLogs,
    freezeLogs,
    showLatestLogs
  }
}
