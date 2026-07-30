# TriggerPad P0 Release Safety Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复个人资源误打包、默认音频绑定失效、安装范围混乱和卸载失败不可见这四类 P0 发布问题。

**Architecture:** 将可发布默认配置从仓库根目录的个人运行数据中分离，并把打包时运行数据初始化提取为可独立测试的文件系统单元。使用 electron-builder 自定义 NSIS include 强制当前用户安装，同时在删除安装目录后验证结果并显式报告失败。

**Tech Stack:** Electron 43.1.1、electron-builder 26.15.3、NSIS、Node.js 内置 `node:test`、PowerShell、Windows 11

## Global Constraints

- 安装器只支持当前用户安装，不请求管理员权限，并保留安装目录选择。
- 发布默认配置中所有事件的 `AudioName` 必须为 `null`，安装包不携带默认音频。
- 卸载只删除程序、当前用户快捷方式和当前用户注册信息，保留 Electron 用户数据目录。
- 音频端到端测试只覆盖 `.mp3`、`.wav`、`.m4a`。
- 正常卸载在同一基线测试机、相同安装规模下必须在 60 秒内结束。
- 所有允许注释的关键代码修改必须包含详细简体中文注释，解释原问题、修改原因和修改目的。
- `package.json` 是严格 JSON，不能加入非法注释；其变更说明写在相邻实现、设计文档和最终报告中。
- 不修改或提交仓库根目录中用户已有的 `config.json` 与 `audio/`。

---

### Task 1: 发布资源隔离与默认配置

**Files:**
- Create: `UI/test/release-config.test.cjs`
- Create: `UI/build-resources/defaults/config.json`
- Modify: `UI/package.json`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: electron-builder 的 `build.extraResources` 配置。
- Produces: `UI/build-resources/defaults/config.json`，打包目标固定为 `defaults/config.json`；`npm test` 作为后续任务的统一测试入口。

- [ ] **Step 1: 写出失败的发布配置测试**

在 `UI/test/release-config.test.cjs` 中使用 Node 内置测试运行器，读取 `package.json` 和发布默认配置，并加入以下断言：

```js
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const uiRoot = path.join(__dirname, '..')
const packageJson = JSON.parse(fs.readFileSync(path.join(uiRoot, 'package.json'), 'utf8'))

test('发布资源不能引用仓库根目录的个人配置和音频', () => {
  const sources = packageJson.build.extraResources.map(item => item.from.replaceAll('\\', '/'))
  assert.equal(sources.includes('../config.json'), false)
  assert.equal(sources.includes('../audio'), false)
  assert.ok(packageJson.build.extraResources.some(item =>
    item.from === 'build-resources/defaults/config.json' &&
    item.to === 'defaults/config.json'
  ))
})

test('发布默认配置不绑定任何音频', () => {
  const defaults = JSON.parse(fs.readFileSync(
    path.join(uiRoot, 'build-resources', 'defaults', 'config.json'),
    'utf8'
  ))
  for (const [callback, value] of Object.entries(defaults)) {
    if (callback === 'Settings' || !value || typeof value !== 'object') continue
    assert.equal(value.AudioName, null, `${callback}.AudioName 必须为 null`)
  }
})
```

同时在 `package.json` 增加：

```json
"test": "node --test test/*.test.cjs"
```

- [ ] **Step 2: 运行测试并确认按预期失败**

Run: `npm test -- --test-name-pattern="发布资源|发布默认配置"`

Expected: FAIL，原因至少包括 `extraResources` 仍引用 `../config.json` 或发布默认配置文件不存在。

- [ ] **Step 3: 创建最小发布默认配置并切换构建输入**

从 Git 中已跟踪的基础配置字段建立 `UI/build-resources/defaults/config.json`，保留事件、条件和设置默认值，但把每个事件的 `AudioName` 设为 `null`。

把 `UI/package.json` 中：

```json
{ "from": "../config.json", "to": "defaults/config.json" },
{ "from": "../audio", "to": "defaults/audio" }
```

替换为：

```json
{ "from": "build-resources/defaults/config.json", "to": "defaults/config.json" }
```

在 `.gitignore` 的 `UI/build-resources` 规则后加入精确例外：

```gitignore
!/UI/build-resources/defaults/
!/UI/build-resources/defaults/config.json
```

- [ ] **Step 4: 运行测试并确认通过**

Run: `npm test -- --test-name-pattern="发布资源|发布默认配置"`

Expected: 2 tests PASS。

- [ ] **Step 5: 提交发布资源隔离改动**

```powershell
git add -- .gitignore UI/package.json UI/test/release-config.test.cjs UI/build-resources/defaults/config.json
git commit -m "fix: 隔离发布默认资源"
```

提交前运行 `git diff --cached --name-only`，确认不包含根目录 `config.json` 和 `audio/`。

---

### Task 2: 可测试的运行时数据初始化

**Files:**
- Create: `UI/electron/runtime-data.cjs`
- Create: `UI/test/runtime-data.test.cjs`
- Modify: `UI/electron/main.cjs`

**Interfaces:**
- Consumes: `initializePackagedRuntimeData({ resourcesPath, configPath, audioPath, fsApi? })` 的三个绝对路径。
- Produces: `Promise<void>`；首次运行复制默认配置并创建空音频目录，已有配置保持不变。

- [ ] **Step 1: 写出失败的运行时初始化测试**

在 `UI/test/runtime-data.test.cjs` 中创建临时目录并覆盖三个行为：

```js
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { initializePackagedRuntimeData } = require('../electron/runtime-data.cjs')

async function createFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'triggerpad-runtime-'))
  const resourcesPath = path.join(root, 'resources')
  const runtimePath = path.join(root, 'user-data', 'runtime')
  await fs.mkdir(path.join(resourcesPath, 'defaults'), { recursive: true })
  await fs.writeFile(path.join(resourcesPath, 'defaults', 'config.json'), '{"PlayerDied":{"AudioName":null}}\n')
  return {
    root,
    resourcesPath,
    configPath: path.join(runtimePath, 'config.json'),
    audioPath: path.join(runtimePath, 'audio')
  }
}

test('首次启动复制发布默认配置并创建空音频目录', async t => {
  const fixture = await createFixture()
  t.after(() => fs.rm(fixture.root, { recursive: true, force: true }))
  await initializePackagedRuntimeData(fixture)
  assert.deepEqual(JSON.parse(await fs.readFile(fixture.configPath, 'utf8')), {
    PlayerDied: { AudioName: null }
  })
  assert.deepEqual(await fs.readdir(fixture.audioPath), [])
})

test('升级启动不覆盖已有用户配置', async t => {
  const fixture = await createFixture()
  t.after(() => fs.rm(fixture.root, { recursive: true, force: true }))
  await fs.mkdir(path.dirname(fixture.configPath), { recursive: true })
  await fs.writeFile(fixture.configPath, '{"personal":true}\n')
  await initializePackagedRuntimeData(fixture)
  assert.equal(await fs.readFile(fixture.configPath, 'utf8'), '{"personal":true}\n')
})

test('发布包没有默认音频目录时初始化仍成功', async t => {
  const fixture = await createFixture()
  t.after(() => fs.rm(fixture.root, { recursive: true, force: true }))
  await initializePackagedRuntimeData(fixture)
  await assert.rejects(fs.access(path.join(fixture.resourcesPath, 'defaults', 'audio')))
  assert.deepEqual(await fs.readdir(fixture.audioPath), [])
})
```

- [ ] **Step 2: 运行测试并确认按预期失败**

Run: `npm test -- --test-name-pattern="首次启动|升级启动|没有默认音频"`

Expected: FAIL with `Cannot find module '../electron/runtime-data.cjs'`。

- [ ] **Step 3: 实现最小初始化模块**

创建 `UI/electron/runtime-data.cjs`，实现：

```js
const fs = require('node:fs/promises')
const path = require('node:path')

async function initializePackagedRuntimeData({ resourcesPath, configPath, audioPath, fsApi = fs }) {
  // 原实现把“复制默认配置”和“复制默认音频”耦合在 Electron 主进程中，
  // 既难以隔离测试，也暗含发布包一定带有默认音频目录的假设。
  // 这里先创建用户运行目录，再只在配置确实不存在时复制干净默认值；
  // 音频池只创建空目录，从结构上保证个人音频和默认音频都不会被隐式带入。
  await fsApi.mkdir(audioPath, { recursive: true })
  try {
    await fsApi.access(configPath)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    await fsApi.copyFile(path.join(resourcesPath, 'defaults', 'config.json'), configPath)
  }
}

module.exports = { initializePackagedRuntimeData }
```

在 `UI/electron/main.cjs` 顶部引入该函数，并把打包状态下原有的 defaults/audio 复制逻辑替换为：

```js
await initializePackagedRuntimeData({
  resourcesPath: process.resourcesPath,
  configPath,
  audioPath
})
```

相邻位置写详细简体中文注释，明确旧逻辑会把打包默认音频复制到用户池，而新产品规则要求首次启动为空。

- [ ] **Step 4: 运行全部测试并确认通过**

Run: `npm test`

Expected: 所有发布资源与运行时初始化测试 PASS。

- [ ] **Step 5: 提交运行时初始化改动**

```powershell
git add -- UI/electron/main.cjs UI/electron/runtime-data.cjs UI/test/runtime-data.test.cjs
git commit -m "fix: 安全初始化用户运行数据"
```

---

### Task 3: 当前用户安装与卸载失败检测

**Files:**
- Create: `UI/build-resources/installer.nsh`
- Modify: `UI/test/release-config.test.cjs`
- Modify: `UI/package.json`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: electron-builder 26.15.3 支持的 `nsis.include` 和 `customInstallMode`、`customRemoveFiles` 宏。
- Produces: 只使用 HKCU 的辅助安装器；卸载后若安装目录仍含文件则显示错误、设置失败退出码并停止后续成功清理流程。

- [ ] **Step 1: 写出失败的 NSIS 配置测试**

向 `UI/test/release-config.test.cjs` 增加：

```js
test('NSIS 只允许当前用户安装并显式保留用户数据', () => {
  assert.equal(packageJson.build.nsis.oneClick, false)
  assert.equal(packageJson.build.nsis.perMachine, false)
  assert.equal(packageJson.build.nsis.allowElevation, false)
  assert.equal(packageJson.build.nsis.deleteAppDataOnUninstall, false)
  assert.equal(packageJson.build.nsis.include, 'build-resources/installer.nsh')

  const include = fs.readFileSync(
    path.join(uiRoot, 'build-resources', 'installer.nsh'),
    'utf8'
  )
  assert.match(include, /!macro customInstallMode/)
  assert.match(include, /StrCpy \$isForceCurrentInstall "1"/)
  assert.match(include, /!macro customRemoveFiles/)
  assert.match(include, /IfFileExists "\$INSTDIR\\\*\.\*"/)
  assert.match(include, /SetErrorLevel 2/)
  assert.match(include, /Abort/)
})
```

- [ ] **Step 2: 运行测试并确认按预期失败**

Run: `npm test -- --test-name-pattern="NSIS"`

Expected: FAIL，因为 NSIS 选项和自定义 include 尚不存在。

- [ ] **Step 3: 配置并实现自定义 NSIS 宏**

在 `UI/package.json` 的 `build.nsis` 中显式加入：

```json
"perMachine": false,
"allowElevation": false,
"deleteAppDataOnUninstall": false,
"include": "build-resources/installer.nsh"
```

创建 `UI/build-resources/installer.nsh`：

```nsh
!macro customInstallMode
  ; 原安装向导允许在当前用户和所有用户之间选择，历史 HKCU/HKLM 状态会让
  ; 升级与卸载面对两个安装范围。产品现已明确只支持当前用户，因此同时清除
  ; 机器安装标志并强制当前用户标志，让安装页直接跳过范围选择且不触发提权。
  StrCpy $isForceMachineInstall "0"
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customRemoveFiles
  ; electron-builder 默认直接递归删除 $INSTDIR，却不验证结果；删除失败时后续
  ; 仍可能清理快捷方式和注册信息，使界面看似成功但留下大量程序文件。
  ; 这里先离开安装目录再执行删除，并在仍有文件时以失败码中止，确保故障可见。
  SetOutPath "$TEMP"
  ClearErrors
  RMDir /r "$INSTDIR"
  IfFileExists "$INSTDIR\*.*" triggerpad_cleanup_failed triggerpad_cleanup_done

  triggerpad_cleanup_failed:
    MessageBox MB_OK|MB_ICONSTOP "TriggerPad 程序文件未能完全删除。请关闭占用文件的程序后重新运行卸载器。"
    SetErrorLevel 2
    Abort

  triggerpad_cleanup_done:
!macroend
```

在 `.gitignore` 中加入：

```gitignore
!/UI/build-resources/installer.nsh
```

- [ ] **Step 4: 运行全部自动化测试**

Run: `npm test`

Expected: 所有测试 PASS。

- [ ] **Step 5: 构建安装器并检查编译日志**

Run: `npm run package`

Expected: electron-builder 成功生成 `Release/TriggerPad-Setup-0.1.0.exe`，日志显示使用 custom NSIS script，且没有 NSIS 宏或标签编译错误。

- [ ] **Step 6: 提交安装器改动**

```powershell
git add -- .gitignore UI/package.json UI/test/release-config.test.cjs UI/build-resources/installer.nsh
git commit -m "fix: 强制当前用户安装并校验卸载"
```

---

### Task 4: 发布产物与 Windows 端到端验证

**Files:**
- Create: `UI/scripts/verify-release.ps1`
- Modify: `UI/package.json`

**Interfaces:**
- Consumes: `Release/win-unpacked` 或 `Release/TriggerPad-Setup-0.1.0.exe`。
- Produces: `npm run verify-release` 的非零/零退出码和可复核的安装、卸载证据。

- [ ] **Step 1: 写出失败的产物验证脚本调用**

在 `UI/package.json` 增加：

```json
"verify-release": "powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-release.ps1"
```

先运行：

Run: `npm run verify-release`

Expected: FAIL，因为 `UI/scripts/verify-release.ps1` 尚不存在。

- [ ] **Step 2: 实现产物验证脚本**

创建 `UI/scripts/verify-release.ps1`，使用显式路径检查：

```powershell
$ErrorActionPreference = 'Stop'
$releaseRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\Release'))
$resourcesRoot = Join-Path $releaseRoot 'win-unpacked\resources'
$defaultConfig = Join-Path $resourcesRoot 'defaults\config.json'
$defaultAudio = Join-Path $resourcesRoot 'defaults\audio'

# 原发布检查依赖人工查看安装包，无法阻止个人配置或音频再次进入产物。
# 此脚本只读取被 Git 忽略的 Release 输出，并把发布边界变成可重复的失败条件：
# 必须存在干净默认配置，同时必须不存在任何默认音频目录。
if (-not (Test-Path -LiteralPath $defaultConfig -PathType Leaf)) {
  throw "缺少发布默认配置：$defaultConfig"
}
if (Test-Path -LiteralPath $defaultAudio) {
  throw "发布产物不应包含默认音频目录：$defaultAudio"
}

$config = Get-Content -LiteralPath $defaultConfig -Raw | ConvertFrom-Json
foreach ($property in $config.PSObject.Properties) {
  if ($property.Name -eq 'Settings' -or $null -eq $property.Value) { continue }
  if ($null -ne $property.Value.AudioName) {
    throw "$($property.Name).AudioName 不是 null"
  }
}
Write-Host '发布产物资源检查通过。'
```

- [ ] **Step 3: 生成目录产物并运行验证**

Run: `npm run prepare-server`

Expected: Server 发布到 `UI/build-resources/server`。

Run: `npm run build`

Expected: Vite build 成功。

Run: `npx electron-builder --win dir`

Expected: `Release/win-unpacked` 生成成功。

Run: `npm run verify-release`

Expected: 输出“发布产物资源检查通过。”并返回 0。

- [ ] **Step 4: 执行隔离安装和首次启动验收**

使用 `Release/TriggerPad-Setup-0.1.0.exe` 安装到明确的临时目录，例如 `%TEMP%\TriggerPad-P0-Test\app`。确认：

- 安装向导没有“所有用户”选项。
- 安装过程没有 UAC 提权。
- 可以选择安装目录。
- 首次启动的音频池为空，事件均显示未绑定。

测试前记录临时安装目录和 Electron 用户数据测试目录的绝对路径；任何递归删除操作前再次验证目标都位于 `%TEMP%\TriggerPad-P0-Test`。

- [ ] **Step 5: 验证支持格式和用户数据保留**

向隔离用户数据导入各一个 `.mp3`、`.wav`、`.m4a` 测试文件，重启后确认三者仍存在。运行应用时启动卸载器，确认卸载器提示关闭应用并中止。

关闭应用后记录开始时间，重新卸载并确认：

- 60 秒内结束。
- 临时安装目录、快捷方式、HKCU 卸载注册信息被清理。
- 隔离用户数据中的配置和三种测试音频仍存在。
- 重装后能继续读取这些数据。

- [ ] **Step 6: 验证删除失败路径**

在隔离安装目录中创建并独占打开一个测试文件，再运行卸载器。确认卸载器显示程序文件未完全删除的错误、返回失败且不显示成功完成。释放文件句柄后再次卸载，确认清理成功。

- [ ] **Step 7: 运行最终验证**

Run: `npm test`

Expected: 所有 Node 测试 PASS。

Run: `npm run build`

Expected: Vite build 成功。

Run: `npm run verify-release`

Expected: 发布产物检查 PASS。

Run: `git diff --check`

Expected: 无输出，退出码为 0。

- [ ] **Step 8: 提交产物验证脚本**

```powershell
git add -- UI/package.json UI/scripts/verify-release.ps1
git commit -m "test: 增加发布产物安全检查"
```

提交前确认 `git diff --cached --name-only` 不包含 `config.json`、`audio/`、`Release/` 或 `UI/build-resources/server/`。
