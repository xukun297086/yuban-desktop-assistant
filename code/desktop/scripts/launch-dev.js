/**
 * 启动器：先 spawn whale-server，等待它把端口写到临时文件，再 spawn Electron
 *
 * 解决了 dev script 想要"server + electron 并发跑、Electron 又依赖 server 端口"的矛盾。
 * 用法：node scripts/launch-dev.js
 * 退出：Ctrl+C 杀掉所有子进程
 */
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const os = require('os')

const portFile = path.join(os.tmpdir(), 'aigc-desktop-pet-whale.port')
// 清理上次的端口文件
try { fs.unlinkSync(portFile) } catch {}

let whaleProc = null
let electronProc = null

function cleanupAndExit(code) {
  try { whaleProc && whaleProc.kill() } catch {}
  try { electronProc && electronProc.kill() } catch {}
  try { fs.unlinkSync(portFile) } catch {}
  process.exit(code ?? 0)
}

process.on('SIGINT', () => cleanupAndExit(130))
process.on('SIGTERM', () => cleanupAndExit(143))

// 1) 启动 whale-server，端口由 OS 分配（server.mjs 里 PORT=0）
console.log('[launch] 启动 whale-server...')
whaleProc = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'whale', 'server.mjs')], {
  stdio: ['ignore', 'inherit', 'inherit'],
})

// 2) 修改 server.mjs 让它启动时把端口写到 portFile
//    —— 这里用一个轻量的旁路：间隔扫描 server stdout 的 "[whale-server] listening" 行，
//    不行；改为 server 启动时同步写文件。下面这一段作为对 server.mjs 写文件的提示。
//    实际写文件逻辑在 server.mjs 里完成（详见该文件 fs.appendFileSync）。
//    主进程只需轮询 portFile 出现。
const start = Date.now()
const POLL_MS = 200
const TIMEOUT_MS = 15000
const poll = setInterval(() => {
  if (Date.now() - start > TIMEOUT_MS) {
    clearInterval(poll)
    console.error('[launch] 等待 whale-server 端口超时')
    cleanupAndExit(1)
    return
  }
  try {
    const txt = fs.readFileSync(portFile, 'utf8').trim()
    if (txt) {
      clearInterval(poll)
      const port = Number(txt)
      if (!Number.isFinite(port) || port <= 0) {
        console.error('[launch] 端口文件内容非法:', txt)
        cleanupAndExit(1)
        return
      }
      console.log(`[launch] whale-server 端口 ${port}，启动 Electron...`)
      launchElectron(port)
    }
  } catch {
    // 文件还没出现，继续轮询
  }
}, POLL_MS)

function launchElectron(port) {
  const env = { ...process.env, WHALE_PORT: String(port) }
  delete env.ELECTRON_RUN_AS_NODE
  const electronPath = require('electron')
  if (typeof electronPath !== 'string' || !electronPath) {
    console.error('[launch] 无法定位 Electron 可执行文件')
    cleanupAndExit(1)
    return
  }
  const projectRoot = path.join(__dirname, '..')
  electronProc = spawn(electronPath, [projectRoot], {
    stdio: 'inherit',
    env,
    cwd: projectRoot,
  })
  electronProc.on('exit', (code) => {
    console.log(`[launch] Electron 退出 code=${code}`)
    cleanupAndExit(code ?? 0)
  })
}

whaleProc.on('exit', (code) => {
  if (code !== null && code !== 0) {
    console.error(`[launch] whale-server 异常退出 code=${code}`)
    cleanupAndExit(code)
  }
})
