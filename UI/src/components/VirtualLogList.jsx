import { useEffect, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { MAX_LOG_ENTRIES } from '../logging/log-buffer.mjs'

const BOTTOM_THRESHOLD_PX = 32
const VIRTUAL_OVERSCAN_ROWS = 20

export function VirtualLogList({
  logs,
  pendingCount,
  isFollowing,
  onFreeze,
  onShowLatest,
  onClear,
  scrollClass
}) {
  const boxRef = useRef(null)
  const lastLogId = logs.at(-1)?.id
  const virtualizer = useVirtualizer({
    count: logs.length,
    getScrollElement: () => boxRef.current,
    estimateSize: () => 20,
    overscan: VIRTUAL_OVERSCAN_ROWS,
    getItemKey: index => logs[index].id
  })

  useEffect(() => {
    if (!isFollowing || logs.length === 0) return undefined

    // 原组件在每次数组增长后直接操作完整日志容器的 scrollHeight，
    // 虚拟列表只拥有当前测量结果，因此必须让虚拟器定位到最后一项；
    // 这样既保留“位于底部时自动跟随”的体验，又不会迫使全部日志进入 DOM。
    const frame = requestAnimationFrame(() => {
      virtualizer.scrollToIndex(logs.length - 1, { align: 'end' })
    })
    return () => cancelAnimationFrame(frame)
  }, [isFollowing, lastLogId, logs.length, virtualizer])

  const handleScroll = event => {
    const box = event.currentTarget
    const isAtBottom = box.scrollHeight - box.scrollTop - box.clientHeight < BOTTOM_THRESHOLD_PX
    if (!isAtBottom && isFollowing) onFreeze()
    if (isAtBottom && !isFollowing) onShowLatest()
  }

  const showLatest = () => {
    onShowLatest()
  }

  return <section className="panel log-panel">
    <div className="panel-head log-panel-head">
      <strong>运行日志</strong>
      <div className="log-head-actions">
        <span className="log-retained-count">已保留 {logs.length} / {MAX_LOG_ENTRIES}</span>
        <button type="button" onClick={onClear}>清空</button>
      </div>
    </div>
    <div
      className={`log-box${scrollClass}`}
      ref={boxRef}
      onScroll={handleScroll}
      role="log"
      aria-live={isFollowing ? 'polite' : 'off'}
    >
      {logs.length ? <div className="virtual-log-space" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        {/* 原组件对全部日志执行 map，累计数千条后会同时创建数千个 DOM 节点并参与每次 React 对比。
            这里仅挂载虚拟器计算出的可见行，并测量自动换行后的真实高度；
            目的是让 DOM 数量只与窗口高度相关，而不随已保留日志总数增长。 */}
        {virtualizer.getVirtualItems().map(virtualRow => {
          const log = logs[virtualRow.index]
          return <div
            className="console-line virtual-console-line"
            key={log.id}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            style={{ transform: `translateY(${virtualRow.start}px)` }}
          >
            <time>[{log.time}]</time>{' '}
            <b className={log.level.toLowerCase()}>{log.level}</b>
            <span>{log.message}</span>
          </div>
        })}
      </div> : <div className="console-empty"><div>TriggerPad&gt;</div><div>暂无日志</div></div>}
    </div>
    {!isFollowing && pendingCount > 0 && <button
      className="new-log-action"
      type="button"
      onClick={showLatest}
      aria-label={`查看 ${pendingCount} 条新日志`}
    >
      有 {pendingCount} 条新日志
    </button>}
  </section>
}

