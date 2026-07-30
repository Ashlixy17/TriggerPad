import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DEFAULT_LOG_FLUSH_INTERVAL_MS,
  formatLogTime,
  normalizeLogFlushInterval
} from './log-buffer.mjs'
import { LogBatchScheduler } from './log-batch-scheduler.mjs'
import { LogStreamState } from './log-stream-state.mjs'

export function useLogStream({ flushIntervalMs = DEFAULT_LOG_FLUSH_INTERVAL_MS } = {}) {
  const stateRef = useRef(null)
  if (stateRef.current === null) stateRef.current = new LogStreamState()

  const [view, setView] = useState(() => stateRef.current.view())
  const flushPendingLogs = useCallback(() => {
    setView(stateRef.current.flush())
  }, [])
  const flushCallbackRef = useRef(flushPendingLogs)
  flushCallbackRef.current = flushPendingLogs

  const schedulerRef = useRef(null)
  if (schedulerRef.current === null) {
    schedulerRef.current = new LogBatchScheduler({
      onFlush: () => flushCallbackRef.current()
    })
  }
  const normalizedIntervalMs = normalizeLogFlushInterval(flushIntervalMs)
  const intervalRef = useRef(normalizedIntervalMs)
  intervalRef.current = normalizedIntervalMs

  const addLog = useCallback((level, message) => {
    stateRef.current.enqueue({
      time: formatLogTime(),
      level: String(level || 'INFO').toUpperCase(),
      message: String(message ?? '')
    })

    // 原实现每收到一条日志就调用 setState，高频输入时会产生大量 React 调度和重复渲染。
    // 这里让同一配置时间窗内的日志共用调度器，再一次性发布测试过的状态快照；
    // 目的是支持 50/100/500/1000ms 可变间隔，同时保证日志先后顺序不会因批量处理而改变。
    // App 的服务日志监听器只注册一次，因此 addLog 必须保持稳定引用。
    // 从 ref 读取当前间隔可以避免监听器闭包永久使用初始 100ms，
    // 目的是让未来设置变更同时作用于当前等待批次和之后到达的全部日志。
    schedulerRef.current.schedule(intervalRef.current)
  }, [])

  const clearLogs = useCallback(() => {
    // 只清状态而不取消定时器，会让清空前安排的回调在稍后再次触发界面更新。
    // 因此清空同步撤销定时器并重置完整状态机，目的是确保旧队列不会“复活”。
    schedulerRef.current.cancel()
    setView(stateRef.current.clear())
  }, [])

  const freezeLogs = useCallback(() => {
    setView(current => current.isFollowing ? stateRef.current.freeze() : current)
  }, [])

  const showLatestLogs = useCallback(() => {
    setView(stateRef.current.resume())
  }, [])

  useEffect(() => {
    // 原定时器一旦创建就固定使用旧间隔，设置变化无法影响已经等待提交的日志。
    // 这里在规范化间隔变化时只重排现有批次，目的是让新设置立即生效，
    // 同时避免没有日志时创建周期性或空的定时器。
    schedulerRef.current.reschedule(normalizedIntervalMs)
  }, [normalizedIntervalMs])

  useEffect(() => () => {
    // 组件卸载后继续执行批量回调会保留无效闭包，并尝试更新已经销毁的界面。
    // 清理定时器的目的，是让日志流生命周期严格跟随应用组件，避免隐藏的内存与调度残留。
    schedulerRef.current.cancel()
  }, [])

  return {
    ...view,
    addLog,
    clearLogs,
    freezeLogs,
    showLatestLogs
  }
}
