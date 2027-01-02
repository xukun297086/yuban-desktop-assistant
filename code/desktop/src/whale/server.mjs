// 启动桌宠挂件服务（鲸鱼娘形象 + 交互）作为独立 node 进程
// 用法：node src/whale/server.mjs
// 退出：Ctrl+C；通过 SIGTERM 进程监听优雅关闭
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWhaleCtx } from './cordis-shim.mjs'
import { apply, name as widgetName } from './whale.js'

// ESM 没有 __dirname，这里换算出来（本文件位于 src/whale/）
const __dirname = path.dirname(fileURLToPath(import.meta.url))

const PORT = Number(process.env.WHALE_PORT || 0) // 0 = 让 OS 分配空闲端口
const HOST = process.env.WHALE_HOST || '127.0.0.1'

// 入口 HTML —— 鲸鱼娘在 widget.js 里会自动注入 .dshwv-root 到 document.body
// 这里只放一个空的 body，让它挂载
// 读取用户保存的默认大小（每次请求都读，改完默认值重新打开宠物即生效）
function readInitScale() {
  try {
    const p = path.join(process.env.APPDATA || '', 'aigc-desktop-pet', 'pet-data', 'pet-size.json')
    const doc = JSON.parse(fs.readFileSync(p, 'utf8'))
    const v = Number(doc && (doc.defaultScale != null ? doc.defaultScale : doc.scale))
    if (Number.isFinite(v)) return Math.min(2.5, Math.max(0.6, v))
  } catch (err) {}
  return null
}

const INDEX_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<script>window.__DSHW_INIT_SCALE = __INIT_SCALE__;</script>
<title>桌面宠物</title>
<style>html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden}</style>
</head>
<body></body>
</html>`

;(async () => {
  const { ctx, server, port, host, dispose } = await createWhaleCtx({ port: PORT, host: HOST })

  // 鲸鱼娘没有注册 / 路由，我们手动注册 / 返回入口 HTML
  ctx.webServer.register({
    kind: 'exact',
    path: '/',
    handler: (req, res) => {
      const sc = readInitScale()
const html = ctx.webServer.getTappedIndexHtml(INDEX_HTML.replace('__INIT_SCALE__', sc === null ? 'null' : String(sc)))
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(html)
    },
  })
  // 兼容一些工具直接请求 /index.html
  ctx.webServer.register({
    kind: 'exact',
    path: '/index.html',
    handler: (req, res) => {
      const sc = readInitScale()
const html = ctx.webServer.getTappedIndexHtml(INDEX_HTML.replace('__INIT_SCALE__', sc === null ? 'null' : String(sc)))
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(html)
    },
  })

  // —— 控制台页面（独立窗口用它，普通窗口非透明）——
  //    页面从磁盘按请求读取：改 control.html 后刷新即可，不用重启 server。
  try {
    const controlPath = path.join(__dirname, 'control.html')
    ctx.webServer.register({
      kind: 'exact',
      path: '/control',
      handler: (req, res) => {
        try {
          const html = fs.readFileSync(controlPath, 'utf8')
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          })
          res.end(html)
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('control.html 缺失：' + e.message)
        }
      },
    })
    console.log('[whale-server] 控制台路由已注册：/control')
  } catch (err) {
    console.warn('[whale-server] 控制台路由注册失败：', err.message)
  }

  // 启动 widget
  const widgetDispose = apply(ctx)
  console.log(`[whale-server] widget="${widgetName}" listening http://${host}:${port}/`)

  // —— 桌宠窗口跟随桥接注入 ——
  // 用独立 <script> 注入 bridge.js，它负责把“拖动鲸鱼”翻译成 IPC 窗口移动。
  // 不修改 whale.js 内部逻辑；bridge 挂 window 捕获阶段监听，天然先于
  // whale.js 挂在 document 上的拖拽监听（window 先于 document 派发）。
  try {
    const bridgePath = path.join(__dirname, 'bridge.js')
    const bridgeSrc = fs.readFileSync(bridgePath, 'utf8')
    // 开发实时预览：PET_HOT=1 时每请求重新读 bridge.js（保存后重载页面即生效，不用重启服务）
    const bridgeHot = process.env.PET_HOT === '1'
    ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-whale/bridge.js',
      handler: (req, res) => {
        let src = bridgeSrc
        if (bridgeHot) { try { src = fs.readFileSync(bridgePath, 'utf8') } catch (e) {} }
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(src)
      },
    })
    ctx.webServer.tapIndex((html) => {
      if (html.indexOf('/dsh-whale/bridge.js') !== -1) return html
      const tag = '<script defer src="/dsh-whale/bridge.js"></script>'
      if (html.indexOf('</body>') !== -1) return html.replace('</body>', tag + '</body>')
      return html + tag
    })
    console.log('[whale-server] bridge.js 已注入（窗口跟随拖拽桥接）')
  } catch (err) {
    console.warn('[whale-server] 注入 bridge.js 失败：', err.message)
  }

  // —— 本地去背算法注入 ——
  // matting-local.js 挂 window.Matting，供 bridge 的“更换形象”流程调用
  // （纯色背景本地抠；实景/低对比 → needsCloud，转 Remove.bg）。
  try {
    const mattingPath = path.join(__dirname, 'matting-local.js')
    const mattingSrc = fs.readFileSync(mattingPath, 'utf8')
    ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-whale/matting-local.js',
      handler: (req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(mattingSrc)
      },
    })
    ctx.webServer.tapIndex((html) => {
      if (html.indexOf('/dsh-whale/matting-local.js') !== -1) return html
      const tag = '<script defer src="/dsh-whale/matting-local.js"></script>'
      if (html.indexOf('</body>') !== -1) return html.replace('</body>', tag + '</body>')
      return html + tag
    })
    console.log('[whale-server] matting-local.js 已注入（本地去背）')
  } catch (err) {
    console.warn('[whale-server] 注入 matting-local.js 失败：', err.message)
  }

  // —— 画笔编辑器注入 ——
  // skin-editor.js 挂 window.SkinEditor，用于「白衣+白底」等场景让用户圈保留区
  try {
    const editorPath = path.join(__dirname, 'skin-editor.js')
    const editorSrc = fs.readFileSync(editorPath, 'utf8')
    ctx.webServer.register({
      kind: 'exact',
      path: '/dsh-whale/skin-editor.js',
      handler: (req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(editorSrc)
      },
    })
    ctx.webServer.tapIndex((html) => {
      if (html.indexOf('/dsh-whale/skin-editor.js') !== -1) return html
      const tag = '<script defer src="/dsh-whale/skin-editor.js"></script>'
      if (html.indexOf('</body>') !== -1) return html.replace('</body>', tag + '</body>')
      return html + tag
    })
    console.log('[whale-server] skin-editor.js 已注入（保留画笔编辑器）')
  } catch (err) {
    console.warn('[whale-server] 注入 skin-editor.js 失败：', err.message)
  }

  // 把端口写到 launcher 约定的临时文件
  const portFile = path.join(os.tmpdir(), 'aigc-desktop-pet-whale.port')
  try { fs.writeFileSync(portFile, String(port), 'utf8') } catch (err) {
    console.warn('[whale-server] 写端口文件失败：', err.message)
  }

  // 优雅退出
  function shutdown(sig) {
    console.log(`[whale-server] received ${sig}, shutting down...`)
    try { widgetDispose && widgetDispose() } catch {}
    try { dispose() } catch {}
    setTimeout(() => process.exit(0), 200)
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
})().catch((err) => {
  console.error('[whale-server] failed to start', err)
  process.exit(1)
})
