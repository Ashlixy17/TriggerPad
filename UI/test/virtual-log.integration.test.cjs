const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { spawn } = require('node:child_process')

const resultMarker = 'TRIGGERPAD_LOG_TEST_RESULT='
const uiRoot = path.resolve(__dirname, '..')

async function buildRendererForTest() {
  // 原测试若直接复用 dist，源码改变后可能仍在验证旧构建，产生“测试通过但新代码未运行”的假象。
  // 每次集成测试都调用 Vite 的真实构建接口，目的是确保 Electron 加载的产物与当前工作区源码完全一致。
  const { build } = await import('vite')
  await build({ root: uiRoot, logLevel: 'silent' })
}

function runElectronLogHarness({ logCount }) {
  return new Promise((resolve, reject) => {
    const electronExecutable = require('electron')
    const harnessPath = path.join(__dirname, 'electron-log-harness.cjs')
    const environment = {
      ...process.env,
      TRIGGERPAD_TEST_LOG_COUNT: String(logCount)
    }
    // npm 或上层测试进程可能设置 ELECTRON_RUN_AS_NODE；若继承该变量，
    // Electron 会退化为普通 Node 进程而无法创建真实 BrowserWindow。
    // 删除它的目的是确保测试覆盖 Chromium 渲染、preload IPC 与真实 DOM。
    delete environment.ELECTRON_RUN_AS_NODE

    const child = spawn(electronExecutable, [harnessPath], {
      cwd: uiRoot,
      env: environment,
      windowsHide: true
    })
    let stdout = ''
    let stderr = ''

    child.stdout.on('data', chunk => { stdout += chunk.toString() })
    child.stderr.on('data', chunk => { stderr += chunk.toString() })
    child.on('error', reject)
    child.on('exit', code => {
      if (code !== 0) {
        reject(new Error(`Electron 日志验收进程退出码 ${code}\n${stderr}\n${stdout}`))
        return
      }
      const resultLine = stdout.split(/\r?\n/).find(line => line.startsWith(resultMarker))
      if (!resultLine) {
        reject(new Error(`Electron 日志验收没有返回结果\n${stderr}\n${stdout}`))
        return
      }
      resolve(JSON.parse(resultLine.slice(resultMarker.length)))
    })
  })
}

// 该测试会让原来的无界数组保留并渲染全部 10,000 条日志，因此必须先观察失败。
// 修改后同一测试要求数据最多保留 5,000 条，同时 DOM 只挂载视口附近节点；
// 目的是用真实渲染结果证明内存边界和虚拟化都生效，而不是只验证实现细节。
test('输入一万条日志后只保留有界数据并挂载视口附近节点', { timeout: 60000 }, async () => {
  await buildRendererForTest()
  const result = await runElectronLogHarness({ logCount: 10000 })

  assert.equal(result.retainedCount, 5000)
  assert.ok(result.mountedLineCount > 0)
  assert.ok(result.mountedLineCount < 200)
  assert.equal(result.lastMessage, '压力日志 9999')
})
