# P1 Dynamic Virtual Log Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将无界、全量渲染的运行日志改为最多保留 5,000 条、每约 100ms 批量刷新且只挂载视口附近节点的动态行高虚拟列表。

**Architecture:** 使用独立的纯 JavaScript 环形缓冲区约束数据量，使用 React Hook 管理待提交队列、冻结快照和恢复跟随，再由独立虚拟列表组件负责动态测量行高与滚动交互。`App.jsx` 只组合这些模块，现有业务仍通过 `addLog(level, message)` 写入日志。

**Tech Stack:** React 19、Vite、Node 内置测试运行器、`@tanstack/react-virtual@3.14.9`

## Global Constraints

- 环形缓冲区最多保留最近 5,000 条日志。
- 同一批日志按照 `Settings.LogFlushInterval` 等待后一次提交给 React；允许值为 50、100、500、1,000ms，默认及非法值回退为 100ms。
- 虚拟列表 overscan 使用 20 行，并支持自动换行后的动态行高。
- 用户查看历史时冻结显示快照，后台继续有界接收；恢复跟随后显示最新快照。
- 所有新增或修改的关键代码必须使用简体中文注释，注释必须说明原问题、修改原因和修改目的。
- 不得修改或提交仓库根目录的个人 `config.json` 与 `audio/`。

---

### Task 1: 有界环形日志缓冲区

**Files:**
- Create: `UI/src/logging/log-buffer.mjs`
- Create: `UI/test/log-buffer.test.cjs`

**Interfaces:**
- Produces: `MAX_LOG_ENTRIES`、`LOG_FLUSH_INTERVAL_MS`、`formatLogTime(date)`、`RingLogBuffer`
- `RingLogBuffer.appendMany(entries)` consumes `{ time, level, message }[]`
- `RingLogBuffer.snapshot()` returns `{ id, time, level, message }[]`
- `RingLogBuffer.clear()` removes retained entries without reusing prior IDs

- [ ] **Step 1: Write the failing capacity and ordering tests**

Add tests that import the not-yet-existing module and assert normal append order, overflow order, oversized batch behavior, snapshot isolation, clear behavior, and strictly increasing IDs:

```js
const test = require('node:test')
const assert = require('node:assert/strict')

const loadModule = () => import('../src/logging/log-buffer.mjs')
const entry = value => ({ time: '12:00:00', level: 'INFO', message: `日志 ${value}` })

test('超过容量后只保留最新日志并维持时间顺序', async () => {
  const { RingLogBuffer } = await loadModule()
  const buffer = new RingLogBuffer(3)

  buffer.appendMany([entry(1), entry(2), entry(3), entry(4)])

  assert.deepEqual(buffer.snapshot().map(item => item.message), ['日志 2', '日志 3', '日志 4'])
})

test('清空后继续追加时不会复用旧日志编号', async () => {
  const { RingLogBuffer } = await loadModule()
  const buffer = new RingLogBuffer(2)
  buffer.appendMany([entry(1), entry(2)])
  const previousId = buffer.snapshot().at(-1).id

  buffer.clear()
  buffer.appendMany([entry(3)])

  assert.equal(buffer.size, 1)
  assert.ok(buffer.snapshot()[0].id > previousId)
})
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `cd UI; node --test test/log-buffer.test.cjs`

Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `src/logging/log-buffer.mjs`.

- [ ] **Step 3: Implement the minimal ring buffer**

Create the constants, formatter and circular storage. Include a detailed Simplified Chinese design comment such as:

```js
// 原实现把日志无限追加到 React 数组，既没有内存上限，每次追加还会复制整个历史数组。
// 这里使用固定容量的环形缓冲区，是为了让写入成本和内存占用不再随累计日志数量增长；
// 达到的目的，是持续接收数万条日志时始终只保留最近 5,000 条，并维持稳定的输出顺序。
export class RingLogBuffer {
  constructor(capacity = MAX_LOG_ENTRIES) {
    if (!Number.isInteger(capacity) || capacity <= 0) throw new RangeError('日志缓冲区容量必须是正整数')
    this.capacity = capacity
    this.items = new Array(capacity)
    this.start = 0
    this.length = 0
    this.nextId = 1
  }
}
```

Implement `appendMany`, `snapshot`, `clear`, and `size` without resetting `nextId` during clear.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run: `cd UI; node --test test/log-buffer.test.cjs`

Expected: all log-buffer tests PASS with no warnings.

- [ ] **Step 5: Commit the buffer and tests**

Run:

```powershell
git add -- UI/src/logging/log-buffer.mjs UI/test/log-buffer.test.cjs
git commit --only -m "feat: 添加有界日志环形缓冲区" -- UI/src/logging/log-buffer.mjs UI/test/log-buffer.test.cjs
```

Expected: the commit contains only the two listed files.

---

### Task 2: 批量日志流与冻结快照状态机

**Files:**
- Create: `UI/src/logging/log-stream-state.mjs`
- Create: `UI/src/logging/use-log-stream.js`
- Create: `UI/test/log-stream-state.test.cjs`

**Interfaces:**
- Consumes: `RingLogBuffer`, `MAX_LOG_ENTRIES`, `LOG_FLUSH_INTERVAL_MS`, `formatLogTime`
- Produces: `LogStreamState.enqueue(entry)`, `LogStreamState.flush()`, `LogStreamState.freeze()`, `LogStreamState.resume()`, `LogStreamState.clear()`
- Produces: `useLogStream()` returning `{ logs, addLog, clearLogs, pendingCount, isFollowing, freezeLogs, showLatestLogs }`

- [ ] **Step 1: Write failing state-machine tests**

The pure state model must prove that flushing while following publishes the newest snapshot, flushing while frozen preserves the displayed snapshot and counts new entries, resume replaces the frozen snapshot, and clear removes both pending and retained entries:

```js
test('查看历史时冻结显示快照但后台继续接收有界日志', async () => {
  const { LogStreamState } = await import('../src/logging/log-stream-state.mjs')
  const state = new LogStreamState({ capacity: 3 })
  state.enqueue(entry(1))
  state.flush()
  state.freeze()
  state.enqueue(entry(2))
  state.enqueue(entry(3))

  const frozenResult = state.flush()

  assert.deepEqual(frozenResult.logs.map(item => item.message), ['日志 1'])
  assert.equal(frozenResult.pendingCount, 2)
  assert.deepEqual(state.resume().logs.map(item => item.message), ['日志 1', '日志 2', '日志 3'])
})
```

- [ ] **Step 2: Run the state test and verify RED**

Run: `cd UI; node --test test/log-stream-state.test.cjs`

Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `src/logging/log-stream-state.mjs`.

- [ ] **Step 3: Implement the pure state model**

Use `RingLogBuffer` internally. Include a detailed Simplified Chinese comment explaining why the display snapshot is frozen:

```js
// 原来的完整数组在每条新日志到达时都会替换，环形覆盖后还会改变历史记录索引，
// 用户向上查看旧日志时若继续替换虚拟列表数据，会造成滚动锚点跳动。
// 因此离开底部后冻结最多 5,000 条的显示快照，后台仍写入有界缓冲区；
// 这样既保持用户正在阅读的位置，又确保前后台两份数据都有明确的内存上限。
```

Return immutable view objects from every state transition.

- [ ] **Step 4: Run the state test and verify GREEN**

Run: `cd UI; node --test test/log-stream-state.test.cjs`

Expected: all state-machine tests PASS.

- [ ] **Step 5: Write the React hook using the tested state model**

Use `useCallback`, `useEffect`, `useRef`, and `useState`. Queue raw entries immediately, schedule only one timeout per batch, flush after `LOG_FLUSH_INTERVAL_MS`, and clear the timer on unmount or clear. Include a detailed Simplified Chinese comment around timer coalescing:

```js
// 原实现每收到一条日志就调用 setState，高频输入时会产生大量 React 调度和重复渲染。
// 这里让同一 100ms 窗口内的日志共用一个单次定时器，再一次性发布测试过的状态快照；
// 目的是显著降低渲染提交次数，同时保证清空和组件卸载后不会残留异步更新。
```

- [ ] **Step 6: Run all current tests and build**

Run: `cd UI; npm test`

Expected: all existing and new tests PASS.

Run: `cd UI; npm run build`

Expected: Vite build succeeds.

- [ ] **Step 7: Commit the state model and hook**

Run:

```powershell
git add -- UI/src/logging/log-stream-state.mjs UI/src/logging/use-log-stream.js UI/test/log-stream-state.test.cjs
git commit --only -m "feat: 批量发布并冻结历史日志快照" -- UI/src/logging/log-stream-state.mjs UI/src/logging/use-log-stream.js UI/test/log-stream-state.test.cjs
```

Expected: the commit contains only the three listed files.

---

### Task 3: 动态行高虚拟列表与 App 集成

**Files:**
- Create: `UI/src/components/VirtualLogList.jsx`
- Modify: `UI/src/App.jsx`
- Modify: `UI/src/styles.css`
- Modify: `UI/package.json`
- Modify: `UI/package-lock.json`
- Create: `UI/test/electron-log-harness.cjs`
- Create: `UI/test/virtual-log.integration.test.cjs`

**Interfaces:**
- Consumes: `useLogStream()` result
- Produces: `VirtualLogList({ logs, pendingCount, isFollowing, onFreeze, onShowLatest, onClear, scrollClass })`
- Changes `App.jsx` to use `addLog` and `clearLogs` from `useLogStream`

- [ ] **Step 1: Write the failing Electron integration test**

Build the real renderer, launch a hidden Electron window with the production preload, register controlled IPC responses, send 10,000 `server:log` events, open the log tab, and inspect real DOM behavior:

```js
test('输入一万条日志后只保留有界数据并挂载视口附近节点', async () => {
  const result = await runElectronLogHarness({ logCount: 10000 })

  assert.equal(result.retainedCount, 5000)
  assert.ok(result.mountedLineCount > 0)
  assert.ok(result.mountedLineCount < 200)
  assert.equal(result.lastMessage, '压力日志 9999')
})
```

The Electron harness must query application behavior through visible status text and rendered DOM counts. It must not grep source text or mock React/TanStack internals.

- [ ] **Step 2: Run the contract test and verify RED**

Run: `cd UI; npm run build; node --test test/virtual-log.integration.test.cjs`

Expected against the original implementation: FAIL because all 10,000 logs are retained and rendered rather than being capped and virtualized.

- [ ] **Step 3: Install the pinned virtualizer dependency**

Run: `cd UI; npm install --save-exact @tanstack/react-virtual@3.14.9`

Expected: `package.json` contains `"@tanstack/react-virtual": "3.14.9"` and `package-lock.json` records the same resolved version.

- [ ] **Step 4: Implement `VirtualLogList`**

Configure:

```js
const virtualizer = useVirtualizer({
  count: logs.length,
  getScrollElement: () => boxRef.current,
  estimateSize: () => 20,
  overscan: 20,
  getItemKey: index => logs[index].id
})
```

Render a total-height spacer and absolutely positioned measured rows. Add a detailed Simplified Chinese comment:

```jsx
{/* 原组件对全部日志执行 map，累计数千条后会同时创建数千个 DOM 节点并参与每次 React 对比。
    这里仅挂载虚拟器计算出的可见行，并测量自动换行后的真实高度；
    目的是让 DOM 数量只与窗口高度相关，而不随已保留日志总数增长。 */}
```

When the user leaves the bottom threshold of 32px, call `onFreeze`. When they return to the bottom or click the new-log button, call `onShowLatest` and scroll to the final index. Preserve the empty state, clear action, level classes, `role="log"`, and an accessible new-log notification.

- [ ] **Step 5: Integrate the hook and component in `App.jsx`**

Import `useLogStream` and `VirtualLogList`, remove `[logs, setLogs]`, remove the old one-line `addLog`, and remove the inline `Logs` function. Destructure:

```js
const {
  logs,
  addLog,
  clearLogs,
  pendingCount,
  isFollowing,
  freezeLogs,
  showLatestLogs
} = useLogStream()
```

Pass these values and callbacks to `VirtualLogList`. Existing business operations continue calling `addLog(type, message)`.

- [ ] **Step 6: Add virtual-list styles**

Add styles for the total-height inner container, absolute rows, and new-log action. Preserve `.console-line` wrapping. Add a Simplified Chinese CSS comment before the layout block explaining that absolute positioning is required to keep only measured visible rows mounted and that the goal is bounded DOM cost.

- [ ] **Step 7: Run focused tests, full tests, and build**

Run: `cd UI; node --test test/virtual-log.integration.test.cjs`

Expected: PASS.

Run: `cd UI; npm test`

Expected: all tests PASS without warnings.

Run: `cd UI; npm run build`

Expected: Vite build succeeds and resolves `@tanstack/react-virtual@3.14.9`.

- [ ] **Step 8: Commit virtual rendering and integration**

Run:

```powershell
git add -- UI/src/components/VirtualLogList.jsx UI/src/App.jsx UI/src/styles.css UI/package.json UI/package-lock.json UI/test/electron-log-harness.cjs UI/test/virtual-log.integration.test.cjs
git commit --only -m "perf: 虚拟化运行日志渲染" -- UI/src/components/VirtualLogList.jsx UI/src/App.jsx UI/src/styles.css UI/package.json UI/package-lock.json UI/test/electron-log-harness.cjs UI/test/virtual-log.integration.test.cjs
```

Expected: the commit excludes root `config.json` and `audio/`.

---

### Task 4: 高频日志验收与回归验证

**Files:**
- Create: `UI/scripts/verify-log-performance.cjs`
- Modify: `UI/package.json`
- Create: `UI/test/log-performance.test.cjs`

**Interfaces:**
- Consumes: `RingLogBuffer`, production build output
- Produces: npm script `verify-logs`

- [ ] **Step 1: Write the stress-behavior regression test**

Append 100,000 entries in deterministic batches and assert:

```js
test('持续输入十万条日志后缓冲区仍只保留五千条', async () => {
  const { MAX_LOG_ENTRIES, RingLogBuffer } = await import('../src/logging/log-buffer.mjs')
  const buffer = new RingLogBuffer()

  for (let batch = 0; batch < 100; batch += 1) {
    buffer.appendMany(Array.from({ length: 1000 }, (_, index) => entry(batch * 1000 + index)))
  }

  assert.equal(buffer.size, MAX_LOG_ENTRIES)
  assert.equal(buffer.snapshot()[0].message, '日志 95000')
  assert.equal(buffer.snapshot().at(-1).message, '日志 99999')
})
```

- [ ] **Step 2: Run the stress test against the completed buffer**

Run: `cd UI; node --test test/log-performance.test.cjs`

Expected: PASS. This task adds release evidence for the already test-driven buffer behavior and does not introduce new production behavior, so it must not create an artificial failure or modify production code merely to force a RED phase.

- [ ] **Step 3: Add a repeatable verification script**

Create `verify-log-performance.cjs` to run the same 100,000-entry workload, measure elapsed time and heap delta for diagnostic output, and fail only on functional invariants:

- final size must equal 5,000;
- first retained record must be 95,000;
- last retained record must be 99,999;
- IDs must be unique and increasing.

The script must state that elapsed time and heap delta are recorded evidence rather than machine-independent hard thresholds. Include a detailed Simplified Chinese comment explaining that fixed thresholds would be unstable across machines, while bounded size and bounded mounted DOM are deterministic acceptance conditions.

- [ ] **Step 4: Add and run the verification command**

Add `"verify-logs": "node scripts/verify-log-performance.cjs"` to `package.json`.

Run: `cd UI; npm run verify-logs`

Expected: prints retained count `5000`, workload count `100000`, elapsed time, and heap delta; exits 0.

- [ ] **Step 5: Run final regression verification**

Run:

```powershell
cd UI
npm test
npm run build
npm run verify-logs
npm ls @tanstack/react-virtual --depth=0
```

Expected:

- all tests PASS;
- Vite build succeeds;
- stress verifier exits 0 with retained count 5,000;
- dependency tree reports exactly `@tanstack/react-virtual@3.14.9`.

- [ ] **Step 6: Inspect repository scope and commit verification**

Run:

```powershell
git diff --check
git status --short
git diff --name-only HEAD
```

Confirm root `config.json` remains only the user's pre-existing staged change and `audio/` remains untracked.

Run:

```powershell
git add -- UI/scripts/verify-log-performance.cjs UI/test/log-performance.test.cjs UI/package.json
git commit --only -m "test: 增加日志高负载验收" -- UI/scripts/verify-log-performance.cjs UI/test/log-performance.test.cjs UI/package.json
```

Expected: only the three listed files are committed.

## Self-Review

- Spec coverage: capacity, overwrite order, batching, frozen snapshot, clear semantics, dynamic height, stable keys, overscan, pinned dependency, stress verification and Chinese comment requirements each map to a task.
- Placeholder scan: no `TBD`, `TODO`, “implement later”, or undefined follow-up action remains.
- Type consistency: buffer entries are `{ id, time, level, message }`; queued entries omit only `id`; hook and component use the same property names.
- Scope safety: every commit uses explicit paths, and root personal data is excluded.

---

### Task 5: 可配置日志刷新间隔

**Files:**
- Create: `UI/src/logging/log-batch-scheduler.mjs`
- Create: `UI/test/log-batch-scheduler.test.cjs`
- Modify: `UI/src/logging/log-buffer.mjs`
- Modify: `UI/src/logging/use-log-stream.js`
- Modify: `UI/src/App.jsx`

**Interfaces:**
- Produces: `LOG_FLUSH_INTERVAL_OPTIONS`、`DEFAULT_LOG_FLUSH_INTERVAL_MS`、`normalizeLogFlushInterval(value)`
- Produces: `LogBatchScheduler.schedule(delayMs)`、`reschedule(delayMs)`、`cancel()`
- Changes: `useLogStream({ flushIntervalMs })`
- Changes: default setting `LogFlushInterval: 100`

- [ ] **Step 1: Write failing interval normalization tests**

Assert that 50, 100, 500 and 1,000 remain unchanged, while missing, string, zero, negative and unsupported values return 100.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `cd UI; node --test test/log-batch-scheduler.test.cjs`

Expected: FAIL because the scheduler module and normalization exports do not exist.

- [ ] **Step 3: Write failing deterministic reschedule tests**

Inject fake `setTimer` and `clearTimer` functions. Assert that:

- repeated `schedule` calls create only one timer;
- `reschedule(500)` clears the previous timer and creates one 500ms timer;
- firing the callback releases the scheduled state and invokes flush once;
- `cancel()` clears a pending timer but creates no replacement.

- [ ] **Step 4: Implement normalization and the minimal scheduler**

Add detailed Simplified Chinese comments explaining that a hard-coded 100ms cannot support the future settings option, unrestricted values could create busy polling or excessive delay, and rescheduling is required for a setting change to take effect immediately.

- [ ] **Step 5: Update the hook and App setting**

Change the hook to `useLogStream({ flushIntervalMs = DEFAULT_LOG_FLUSH_INTERVAL_MS } = {})`. Use the normalized value for scheduling and reschedule an already pending timer when it changes. Add `LogFlushInterval: 100` to `defaultSettings`, and call:

```js
useLogStream({ flushIntervalMs: settings.LogFlushInterval })
```

Do not add a settings control in this task.

- [ ] **Step 6: Run all verification**

Run:

```powershell
cd UI
npm test
npm run build
npm run verify-logs
```

Expected: all tests pass, production build succeeds, and the 100,000-entry verifier retains exactly 5,000 logs.

- [ ] **Step 7: Commit**

Run:

```powershell
git add -- UI/src/logging/log-batch-scheduler.mjs UI/test/log-batch-scheduler.test.cjs UI/src/logging/log-buffer.mjs UI/src/logging/use-log-stream.js UI/src/App.jsx
git commit --only -m "feat: 支持可配置日志刷新间隔" -- UI/src/logging/log-batch-scheduler.mjs UI/test/log-batch-scheduler.test.cjs UI/src/logging/log-buffer.mjs UI/src/logging/use-log-stream.js UI/src/App.jsx
```
