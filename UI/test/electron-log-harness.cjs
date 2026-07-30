const path = require('node:path')
const { app, BrowserWindow, ipcMain } = require('electron')

const projectRoot = path.resolve(__dirname, '..')
const logCount = Number.parseInt(process.env.TRIGGERPAD_TEST_LOG_COUNT || '10000', 10)
const resultMarker = 'TRIGGERPAD_LOG_TEST_RESULT='

// 该进程只用于真实 Electron 渲染验收，不连接用户配置、音频目录或服务进程。
// 使用受控 IPC 返回值的原因是把测试范围限定在日志数据流与 DOM 渲染，
// 目的是在不触碰个人数据的前提下，复现生产 preload 接收服务日志的完整路径。
function registerControlledIpc() {
  ipcMain.handle('config:read', () => ({ Settings: { SmoothScroll: false } }))
  ipcMain.handle('audio:list', () => [])
  ipcMain.handle('audio:list-output-devices', () => [])
  ipcMain.handle('window:is-maximized', () => false)
  ipcMain.handle('window:is-always-on-top', () => false)
  ipcMain.handle('window:get-accent-color', () => '#3d82f5')
}

async function waitForRenderer(window, predicateSource, timeoutMs = 30000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    const matched = await window.webContents.executeJavaScript(predicateSource, true)
    if (matched) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`等待渲染器状态超时：${predicateSource}`)
}

async function run() {
  app.commandLine.appendSwitch('disable-gpu')
  await app.whenReady()
  registerControlledIpc()

  const window = new BrowserWindow({
    show: false,
    width: 1000,
    height: 700,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(projectRoot, 'electron', 'preload.cjs')
    }
  })

  await window.loadFile(path.join(projectRoot, 'dist', 'index.html'))
  await waitForRenderer(window, `Boolean(document.querySelector('.tabs'))`)
  await window.webContents.executeJavaScript(`
    [...document.querySelectorAll('.tabs button')].find(button => button.textContent.trim() === '日志').click()
  `, true)

  // 一次性发送 10,000 条日志会让原实现创建同等数量的 React 状态和 DOM 节点。
  // 保留这条真实压力路径，是为了证明修改后的数据上限与虚拟挂载数量都不会随输入总数增长。
  for (let index = 0; index < logCount; index += 1) {
    window.webContents.send('server:log', { level: 'INFO', message: `压力日志 ${index}` })
  }

  await waitForRenderer(
    window,
    `document.body.textContent.includes('压力日志 ${logCount - 1}')`,
    45000
  )

  const result = await window.webContents.executeJavaScript(`(() => {
    const retainedText = document.querySelector('.log-retained-count')?.textContent || ''
    const retainedMatch = retainedText.match(/(\\d+)\\s*\\/\\s*5000/)
    const lines = [...document.querySelectorAll('.console-line')]
    return {
      retainedCount: retainedMatch ? Number(retainedMatch[1]) : null,
      mountedLineCount: lines.length,
      lastMessage: lines.at(-1)?.querySelector('span')?.textContent || ''
    }
  })()`, true)

  process.stdout.write(`${resultMarker}${JSON.stringify(result)}\n`)
  window.destroy()
  app.quit()
}

run().catch(error => {
  process.stderr.write(`${error.stack || error.message}\n`)
  app.exit(1)
})

