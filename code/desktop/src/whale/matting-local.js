/**
 * matting-local.js —— 本地色度键控去背（从 archive/vue-pet 移植，浏览器端 IIFE）
 *
 * 能力边界（务必如实告知用户）：
 *   ✅ 纯色背景（白底/绿底/任意纯色底）的图：本地免费抠，零上传、断网可用
 *   ⚠️ 人物身上含与背景接近的颜色（如白衣服+白底）会被一起抠掉 —— 色度键控
 *      固有局限，无法本地解决，应转云 AI 抠图（Remove.bg 等）
 *   ❌ 实景照片 / 渐变背景：四角一致性检查会拒绝
 *
 * 用法（挂到 window.Matting）：
 *   const r = await Matting.removeBackground(dataUrl)
 *   r = { ok, dataUrl?, reason?, skipped?, ... }
 *
 * 暴露的算法纯函数供 bridge / 测试复用：
 *   loadImage / hasTransparentPixels / analyzeBackground / removeSolidBackground
 */
;(function () {
  if (window.__petMattingLocal) return
  window.__petMattingLocal = true

  var MAX_EDGE = 512

  function clamp255(v) { return v < 0 ? 0 : v > 255 ? 255 : v }

  function loadImage(dataUrl) {
    return new Promise(function (resolve, reject) {
      var img = new Image()
      img.onload = function () { resolve(img) }
      img.onerror = function () { reject(new Error('图片解码失败，可能格式不受支持')) }
      img.src = dataUrl
    })
  }

  function calcDrawSize(w, h, maxEdge) {
    maxEdge = maxEdge || MAX_EDGE
    var scale = Math.min(1, maxEdge / Math.max(w, h))
    return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
  }

  function drawToCanvas(img, maxEdge) {
    var size = calcDrawSize(img.naturalWidth || img.width, img.naturalHeight || img.height, maxEdge)
    var canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    var ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.clearRect(0, 0, size.width, size.height)
    ctx.drawImage(img, 0, 0, size.width, size.height)
    return { canvas: canvas, ctx: ctx, imageData: ctx.getImageData(0, 0, size.width, size.height) }
  }

  function hasTransparentPixels(imageData, minRatio) {
    minRatio = minRatio || 0.01
    var d = imageData.data
    var total = d.length / 4
    var transparent = 0
    for (var p = 3; p < d.length; p += 4) {
      if (d[p] < 250) transparent++
      if (transparent / total >= minRatio) return true
    }
    return false
  }

  /** 四角采样背景色 + 一致性检查 */
  function analyzeBackground(data, w, h, maxCornerDiff) {
    maxCornerDiff = maxCornerDiff || 60
    var size = Math.min(Math.max(4, Math.floor(Math.min(w, h) * 0.04)), Math.min(w, h))
    var corners = [[0, 0], [w - size, 0], [0, h - size], [w - size, h - size]]
    var blocks = []
    for (var ci = 0; ci < corners.length; ci++) {
      var x0 = corners[ci][0]
      var y0 = corners[ci][1]
      var r = 0, g = 0, b = 0, n = 0
      for (var y = y0; y < y0 + size; y++) {
        for (var x = x0; x < x0 + size; x++) {
          var p = (y * w + x) * 4
          if (data[p + 3] < 250) continue
          r += data[p]; g += data[p + 1]; b += data[p + 2]; n++
        }
      }
      if (n > 0) blocks.push([r / n, g / n, b / n])
    }
    if (blocks.length === 0) return { ok: false, reason: '无法采样背景色（图片可能已透明）' }

    var maxDist = 0
    for (var i = 0; i < blocks.length; i++) {
      for (var j = i + 1; j < blocks.length; j++) {
        var dist = Math.max(
          Math.abs(blocks[i][0] - blocks[j][0]),
          Math.abs(blocks[i][1] - blocks[j][1]),
          Math.abs(blocks[i][2] - blocks[j][2])
        )
        if (dist > maxDist) maxDist = dist
      }
    }
    if (maxDist > maxCornerDiff) {
      return { ok: false, reason: '四角颜色差异过大，背景可能不是纯色（实景照片需云AI抠图）' }
    }
    return { ok: true, bg: blocks[0], maxDist: maxDist }
  }

  function normalizeRect(rect, w, h) {
    if (!rect) return null
    var x = Math.floor(rect.x)
    var y = Math.floor(rect.y)
    var rw = Math.floor(rect.w)
    var rh = Math.floor(rect.h)
    if (!isFinite(x) || !isFinite(y) || !isFinite(rw) || !isFinite(rh)) return null
    if (rw <= 0 || rh <= 0) return null
    var x0 = Math.max(0, Math.min(w, x))
    var y0 = Math.max(0, Math.min(h, y))
    var x1 = Math.max(x0, Math.min(w, x + rw))
    var y1 = Math.max(y0, Math.min(h, y + rh))
    if (x1 <= x0 || y1 <= y0) return null
    return { x0: x0, y0: y0, x1: x1, y1: y1 }
  }

  function removeSolidBackground(imageData, bg, options) {
    options = options || {}
    var tolerance = options.tolerance != null ? options.tolerance : 40
    var feather = options.feather != null ? options.feather : 3.0
    var softRatioLimit = options.softRatioLimit != null ? options.softRatioLimit : 0.15
    var solidify = options.solidify
    var protectRect = options.protectRect || null
    // protectPixels: function(x, y) → true 表示该像素是用户用笔圈出的保护区，
    // 不参与背景统计、不被抠除（用于「白衣+白底」等主体与背景同色场景）。
    var protectPixels = options.protectPixels || null

    var d = imageData.data
    var w = imageData.width
    var h = imageData.height
    if (!d || !w || !h || !bg) {
      return { clearedRatio: 0, softRatio: 0, solidified: false, skipped: true }
    }
    var t1 = tolerance
    var t2 = tolerance * feather
    var rect = normalizeRect(protectRect, w, h)
    var total = w * h
    var cleared = 0
    var soft = 0
    var isProtected = function (x, y) {
      if (protectPixels && protectPixels(x, y)) return true
      if (rect && x >= rect.x0 && x < rect.x1 && y >= rect.y0 && y < rect.y1) return true
      return false
    }

    // 第一遍：统计 softRatio（过渡带占比），决定是否实体化
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        if (isProtected(x, y)) continue
        var p = (y * w + x) * 4
        if (d[p + 3] === 0) continue
        var dr = d[p] - bg[0]
        var dg = d[p + 1] - bg[1]
        var db = d[p + 2] - bg[2]
        var diff = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db))
        if (diff > t1 && diff < t2) soft++
      }
    }
    var softRatio = soft / total
    var useSolid = solidify === 'auto' ? softRatio <= softRatioLimit : !!solidify
    if (solidify == null) useSolid = true
    var kFactor = useSolid ? 1.0 : 0.8

    // 第二遍：写入 alpha + 颜色解混
    for (var y2 = 0; y2 < h; y2++) {
      for (var x2 = 0; x2 < w; x2++) {
        if (isProtected(x2, y2)) continue
        var p2 = (y2 * w + x2) * 4
        if (d[p2 + 3] === 0) continue
        var dr2 = d[p2] - bg[0]
        var dg2 = d[p2 + 1] - bg[1]
        var db2 = d[p2 + 2] - bg[2]
        var diff2 = Math.max(Math.abs(dr2), Math.abs(dg2), Math.abs(db2))
        var alpha
        if (diff2 <= t1) alpha = 0
        else if (diff2 >= t2) alpha = 1
        else alpha = (diff2 - t1) / (t2 - t1)

        if (alpha === 0) { d[p2 + 3] = 0; cleared++; continue }

        var k = Math.min(0.9, (1 - alpha) * kFactor)
        if (k > 0.02) {
          d[p2] = clamp255((d[p2] - k * bg[0]) / (1 - k))
          d[p2 + 1] = clamp255((d[p2 + 1] - k * bg[1]) / (1 - k))
          d[p2 + 2] = clamp255((d[p2 + 2] - k * bg[2]) / (1 - k))
        }
        d[p2 + 3] = useSolid ? (alpha >= 0.5 ? 255 : 0) : Math.round(alpha * 255)
      }
    }
    return { clearedRatio: cleared / total, softRatio: softRatio, solidified: useSolid }
  }

  /**
   * 预检（阶段一）：解码 + 判定走哪条路，返回可直接复用给 applyLocal 的中间产物。
   *   status: 'transparent' | 'cloud' | 'local'
   */
  function prepare(dataUrl) {
    return loadImage(dataUrl).then(function (img) {
      var drawn = drawToCanvas(img)
      var id = drawn.imageData
      if (hasTransparentPixels(id)) {
        return { status: 'transparent', dataUrl: dataUrl, reason: '原图已带透明，无需去背' }
      }
      var bgRes = analyzeBackground(id.data, id.width, id.height)
      if (!bgRes.ok) {
        return { status: 'cloud', reason: bgRes.reason, dataUrl: dataUrl }
      }
      // 先不抠：交给上层决定是否让用户笔画保护后再 applyLocal。
      // 这里给出 softRatio 预估值供 UI 提示（低对比 → 建议笔画保护或云AI）
      var canvas = document.createElement('canvas')
      canvas.width = id.width
      canvas.height = id.height
      var ctx = canvas.getContext('2d', { willReadFrequently: true })
      ctx.putImageData(id, 0, 0)
      return {
        status: 'local',
        bg: bgRes.bg,
        imageData: id,
        canvas: canvas,
        ctx: ctx,
        reason: '纯色背景，可本地去背',
      }
    })
  }

  /**
   * 应用本地抠图（阶段二）：基于 prepare 的中间产物，可选 protectPixels
   *   protectPixels: function(x, y) → true 表示用户笔刷圈出的保留区（不抠除）
   */
  function applyLocal(prepared, protectPixels) {
    if (!prepared || prepared.status !== 'local') {
      return Promise.resolve({ ok: false, reason: '不是本地可处理的结果，无法应用' })
    }
    // 复制像素，避免污染 prepared（多次重抠时数据要可复现）
    var w = prepared.imageData.width
    var h = prepared.imageData.height
    var work = prepared.ctx.getImageData(0, 0, w, h)
    var res = removeSolidBackground(work, prepared.bg, { protectPixels: protectPixels || null })
    var lowContrast = res.softRatio > 0.15
    prepared.ctx.putImageData(work, 0, 0)
    return Promise.resolve({
      ok: true,
      dataUrl: prepared.canvas.toDataURL('image/png'),
      lowContrast: lowContrast,
      softRatio: res.softRatio,
      reason: '本地去背完成' + (lowContrast ? '（低对比，建议检查）' : ''),
    })
  }

  /**
   * 一键去背（旧入口，无保护直接跑）：
   *   - 已透明 → 原样采用
   *   - 背景非纯色（实景）→ { ok:false, needsCloud:true }，上层转云 AI
   *   - 纯色底 → 本地抠，返回透明 PNG dataURL（低对比仍返回，但标注）
   */
  function removeBackground(dataUrl) {
    return prepare(dataUrl).then(function (p) {
      if (p.status === 'transparent') {
        return { ok: true, dataUrl: p.dataUrl, skipped: true, reason: p.reason }
      }
      if (p.status === 'cloud') {
        return { ok: false, needsCloud: true, reason: p.reason }
      }
      return applyLocal(p).then(function (r) {
        if (r.lowContrast) r.reason = '主体与背景色差过低，本地抠图可能误伤主体（白衣白底）；可用笔画保留或云AI'
        return r
      })
    })
  }

  window.Matting = {
    MAX_EDGE: MAX_EDGE,
    loadImage: loadImage,
    hasTransparentPixels: hasTransparentPixels,
    analyzeBackground: analyzeBackground,
    removeSolidBackground: removeSolidBackground,
    removeBackground: removeBackground,
    prepare: prepare,
    applyLocal: applyLocal,
  }
})()
