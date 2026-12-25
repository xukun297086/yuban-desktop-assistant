// 最小 cordis 兼容层 —— 让鲸鱼娘挂件能在脱离平台的裸 node 环境下运行：
// 只实现它 apply(ctx) 真正用到的两个 ctx 接口（webServer、effect）。
//
// 不去复刻 cordis 全部生命周期（plugin / service / dispose 链），只为这一个挂件服务。
// 设计原则：能用就行，0 业务逻辑。

import http from 'node:http'
import { URL } from 'node:url'

/**
 * 创建最小 webServer 兼容实例
 *  - register({ kind, path, handler })  注册路由
 *  - tapIndex(fn)                        在入口 HTML 上做一次插入
 * 实际请求由 createRequestHandler 处理；它按 path 匹配路由后调用 handler(req, res)。
 */
function createWebServer() {
  const routes = [] // { kind, path, handler, regex? }
  const tapIndexFns = [] // 多槽：whale.js 与 server.mjs 各可注入一次，按注册顺序依次套用

  function register(spec) {
    if (!spec || typeof spec.handler !== 'function') {
      throw new Error('cordis-shim: webServer.register 需要 handler 函数')
    }
    const entry = { kind: spec.kind || 'exact', path: spec.path, handler: spec.handler, regex: null }
    if (entry.kind === 'prefix') {
      entry.regex = new RegExp('^' + spec.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    }
    routes.push(entry)
    return () => {
      const i = routes.indexOf(entry)
      if (i >= 0) routes.splice(i, 1)
    }
  }

  function tapIndex(fn) {
    if (typeof fn === 'function') tapIndexFns.push(fn)
    // 返回清理函数（与 cordis webServer.tapIndex 语义一致）
    return () => {
      const i = tapIndexFns.indexOf(fn)
      if (i >= 0) tapIndexFns.splice(i, 1)
    }
  }

  // 解析请求并分发
  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1')
    const p = url.pathname
    for (const r of routes) {
      if (r.kind === 'exact' && r.path === p) {
        try { await r.handler(req, res) } catch (err) {
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          try { res.end('whale route error: ' + (err && err.message || err)) } catch {}
        }
        return true
      }
      if (r.kind === 'prefix' && r.regex && r.regex.test(p)) {
        try { await r.handler(req, res) } catch (err) {
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          try { res.end('whale route error: ' + (err && err.message || err)) } catch {}
        }
        return true
      }
    }
    return false // 未匹配
  }

  function getTappedIndexHtml(rawHtml) {
    let html = rawHtml
    for (const fn of tapIndexFns) {
      try {
        html = fn(html) || html
      } catch (err) {
        console.error('[cordis-shim] tapIndex error:', err)
      }
    }
    return html
  }

  return { register, tapIndex, handle, getTappedIndexHtml }
}

/**
 * 最小 effect：返回清理函数
 *  - effect(fn)              立刻执行 fn()；fn 返回的函数（若有）作为清理器
 */
function createEffectHost() {
  const cleaners = []
  return {
    effect(fn) {
      let ret
      try { ret = fn() } catch (err) { console.error('[cordis-shim] effect error', err); return }
      if (typeof ret === 'function') cleaners.push(ret)
    },
    disposeAll() {
      while (cleaners.length) {
        const c = cleaners.pop()
        try { c() } catch (err) { console.error('[cordis-shim] effect dispose error', err) }
      }
    },
  }
}

/**
 * 创建完整 ctx：挂件 apply(ctx) 用到的全部接口
 * 同时返回一个 http server 实例（已 listen），主进程可以拿到端口告知 BrowserWindow。
 */
export function createWhaleCtx({ port = 0, host = '127.0.0.1' } = {}) {
  const webServer = createWebServer()
  const effectHost = createEffectHost()

  const ctx = {
    webServer,
    effect: (fn) => effectHost.effect(fn),
  }

  // 创建 http server，未匹配路由交给 widget webServer.handle
  const server = http.createServer(async (req, res) => {
    // widget 自己注册的路由优先
    const handled = await webServer.handle(req, res)
    if (handled) return
    // 其它请求：未匹配 -> 404
    if (!res.headersSent) res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    try { res.end('not found') } catch {}
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      const addr = server.address()
      const realPort = typeof addr === 'object' && addr ? addr.port : port
      resolve({
        ctx,
        server,
        port: realPort,
        host,
        dispose() {
          effectHost.disposeAll()
          try { server.close() } catch {}
        },
      })
    })
  })
}
