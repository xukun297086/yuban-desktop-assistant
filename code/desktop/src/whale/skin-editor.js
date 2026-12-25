/**
 * skin-editor.js —— 换形象前的画笔编辑器（v3：固定布局 + 画布缩放）
 *
 * 流程（edit → preview → apply）：
 *   1. 编辑模式：原图 + 绿色笔迹标保护区；支持撤销上一步 / 清除全部 / 画布缩放
 *   2. 点「预览去背」：本地算法现场抠一遍，展示结果图（棋盘格底看透明）
 *   3. 预览模式：「应用形象」正式替换 / 「返回修改」回去再涂
 *
 * 布局要点：编辑器卡片高度固定占窗口（flex），图片舞台自动撑满并可按需
 * 放大/缩小（画布超出舞台时可滚动），避免"界面过长 / 图太小"。
 *
 * 用法：
 *   window.SkinEditor.open(prepared, { apply }).then(result)
 *     prepared = Matting.prepare() 的中间产物
 *     apply(protectFn|null) → Promise<{ok,dataUrl,...}>
 *     result = { ok:true, dataUrl }（应用） | null（取消）
 */
;(function () {
  if (window.__petSkinEditor) return
  window.__petSkinEditor = true

  var DEFAULT_BRUSH = 24
  var MAX_UNDO = 20
  var MIN_ZOOM = 0.1
  var MAX_ZOOM = 6

  var overlayEl = null
  var stageEl = null
  var wrapEl = null
  var baseCanvas = null
  var maskCanvas = null
  var maskCtx = null
  var previewCanvas = null
  var previewCtx = null
  var maskData = null
  var undoStack = []
  var drawing = false
  var lastX = 0
  var lastY = 0
  var brushR = DEFAULT_BRUSH
  var zoom = 1
  var w = 0
  var h = 0
  var curResolve = null
  var curApply = null
  var busy = false

  // —— CSS ——
  var styleEl = document.createElement('style')
  styleEl.textContent = [
    // 与其余卡片统一：遮罩不要深色底、卡片不要投影（窗口是透明的，
    // 深色遮罩会在卡片四周糊出一圈"深色方块"，看着像窗口带阴影）
    '.pet-editor{position:fixed;inset:0;z-index:9000;background:transparent;display:flex;align-items:center;justify-content:center;font-family:inherit;padding:2vh 2vw;box-sizing:border-box}',
    '.pet-editor-card{background:#fff;border-radius:14px;display:flex;flex-direction:column;overflow:hidden;width:min(96vw,1200px);height:min(94vh,820px)}',
    '.pet-editor-head{padding:10px 16px;border-bottom:1px solid #e6e9f2;color:#203170;font-size:14px;font-weight:600;display:flex;align-items:center;gap:10px;flex-wrap:wrap;flex:0 0 auto}',
    '.pet-editor-head .hint{color:#9fb0d9;font-size:12px;font-weight:400;flex:1;min-width:100px}',
    '.pet-editor-stage{position:relative;overflow:auto;background:repeating-conic-gradient(#eef1f8 0% 25%, #f7f8fc 0% 50%) 0 0/18px 18px;flex:1 1 auto;min-height:0;display:flex;align-items:center;justify-content:center}',
    '.pet-editor-wrap{position:relative;margin:auto;flex:0 0 auto}',
    '.pet-editor-wrap canvas{position:absolute;left:0;top:0;display:block;image-rendering:auto}',
    '.pet-editor-wrap .mask-canvas{pointer-events:auto;cursor:crosshair}',
    '.pet-editor-foot{padding:10px 14px;border-top:1px solid #e6e9f2;display:flex;align-items:center;gap:10px;flex-wrap:wrap;flex:0 0 auto;background:#fff}',
    '.pet-editor-tool{display:flex;align-items:center;gap:8px;color:#536ba9;font-size:12px;white-space:nowrap}',
    '.pet-editor-zoombtn{border:1px solid rgba(32,49,112,.35);background:#fff;color:#203170;font-size:14px;width:24px;height:24px;line-height:1;border-radius:6px;cursor:pointer;padding:0;text-align:center}',
    '.pet-editor-zoombtn:hover{background:rgba(32,49,112,.08)}',
    '.pet-editor-btn{border:1px solid rgba(32,49,112,.4);border-radius:8px;background:#fff;color:#203170;font-size:13px;padding:6px 14px;cursor:pointer}',
    '.pet-editor-btn:hover{background:rgba(32,49,112,.08)}',
    '.pet-editor-btn:disabled{opacity:.45;cursor:not-allowed}',
    '.pet-editor-btn.primary{background:#203170;color:#fff;border-color:#203170}',
    '.pet-editor-btn.primary:hover{background:#2b3f8f}',
    '.pet-editor-btn.success{background:#2fa24c;color:#fff;border-color:#2fa24c}',
    '.pet-editor-btn.success:hover{background:#39b95a}',
    '.pet-editor-btn.danger:hover{background:rgba(224,67,63,.1)}',
    '.pet-editor-note{font-size:12px;color:#2fa24c;background:rgba(47,162,76,.1);border:1px solid rgba(47,162,76,.3);border-radius:8px;padding:6px 10px}',
    '.pet-editor-err{font-size:12px;color:#e0433f;background:rgba(224,67,63,.08);border:1px solid rgba(224,67,63,.3);border-radius:8px;padding:6px 10px}',
    '.pet-editor-status{font-size:12px;color:#9fb0d9;min-height:16px}',
  ].join('\n')
  document.head.appendChild(styleEl)

  // 编辑器打开期间把鲸鱼本体（.dshwv-root）临时隐藏，避免挡住编辑器
  var savedPetDisplay = null
  function hidePetWhileEditing() {
    try {
      var pet = document.querySelector('.dshwv-root')
      if (pet) {
        savedPetDisplay = pet.style.display
        pet.style.display = 'none'
      }
    } catch (err) {}
  }
  function restorePetDisplay() {
    try {
      if (savedPetDisplay === null) return
      var pet = document.querySelector('.dshwv-root')
      if (pet) pet.style.display = savedPetDisplay
      savedPetDisplay = null
    } catch (err) {}
  }

  function destroyEditor() {
    restorePetDisplay()
    if (overlayEl && overlayEl._ro) { try { overlayEl._ro.disconnect() } catch (err) {} }
    if (overlayEl) { overlayEl.remove(); overlayEl = null }
    stageEl = null; wrapEl = null; baseCanvas = null; maskCanvas = null; maskCtx = null
    previewCanvas = null; previewCtx = null
    maskData = null; undoStack = []; drawing = false
    curResolve = null; curApply = null; busy = false
    try { if (window.petAPI && typeof window.petAPI.exitEditor === 'function') window.petAPI.exitEditor() } catch (err) {}
  }

  // —— 画布缩放：把 wrap 与所有画布设为 w*zoom / h*zoom ——
  function applyZoom() {
    if (!wrapEl) return
    wrapEl.style.width = Math.round(w * zoom) + 'px'
    wrapEl.style.height = Math.round(h * zoom) + 'px'
    ;[baseCanvas, maskCanvas, previewCanvas].forEach(function (c) {
      if (c) {
        c.style.width = Math.round(w * zoom) + 'px'
        c.style.height = Math.round(h * zoom) + 'px'
      }
    })
    var zoomLabel = overlayEl.querySelector('.pet-editor-zoomval')
    if (zoomLabel) zoomLabel.textContent = Math.round(zoom * 100) + '%'
  }
  function setZoom(v) {
    zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, v))
    applyZoom()
  }
  // 初次显示：适配舞台（图完整可见），之后再让用户手动放大
  function fitToStage() {
    if (!stageEl || !w || !h) return
    var availW = stageEl.clientWidth - 24
    var availH = stageEl.clientHeight - 24
    var fit = Math.max(MIN_ZOOM, Math.min((availW || 600) / w, (availH || 400) / h, MAX_ZOOM))
    zoom = Math.max(fit, MIN_ZOOM)
    applyZoom()
  }

  // —— mask 渲染 ——
  function renderMask() {
    if (!maskCanvas) return
    maskCtx.clearRect(0, 0, w, h)
    var imgData = maskCtx.createImageData(w, h)
    var px = imgData.data
    for (var i = 0; i < maskData.length; i++) {
      if (maskData[i]) {
        px[i * 4] = 76
        px[i * 4 + 1] = 175
        px[i * 4 + 2] = 80
        px[i * 4 + 3] = 150
      }
    }
    maskCtx.putImageData(imgData, 0, 0)
  }

  function snapshot() {
    undoStack.push(maskData.slice())
    if (undoStack.length > MAX_UNDO) undoStack.shift()
  }
  function canUndo() { return undoStack.length > 0 }

  function paintAt(x, y) {
    var r = brushR
    var r2 = r * r
    var x0 = Math.max(0, Math.floor(x - r))
    var y0 = Math.max(0, Math.floor(y - r))
    var x1 = Math.min(w - 1, Math.ceil(x + r))
    var y1 = Math.min(h - 1, Math.ceil(y + r))
    for (var py = y0; py <= y1; py++) {
      for (var px = x0; px <= x1; px++) {
        var dx = px - x
        var dy = py - y
        if (dx * dx + dy * dy <= r2) maskData[py * w + px] = 1
      }
    }
    maskCtx.beginPath()
    maskCtx.arc(x, y, r, 0, Math.PI * 2)
    maskCtx.fillStyle = 'rgba(76,175,80,.45)'
    maskCtx.fill()
  }
  function strokeTo(e) {
    var rect = maskCanvas.getBoundingClientRect()
    var x = (e.clientX - rect.left) / rect.width * w
    var y = (e.clientY - rect.top) / rect.height * h
    var dist = Math.sqrt((x - lastX) * (x - lastX) + (y - lastY) * (y - lastY))
    var steps = Math.max(1, Math.ceil(dist / Math.max(1, brushR / 2)))
    for (var i = 1; i <= steps; i++) {
      paintAt(lastX + (x - lastX) * i / steps, lastY + (y - lastY) * i / steps)
    }
    lastX = x
    lastY = y
  }

  function makeProtectFn() {
    var count = 0
    for (var i = 0; i < maskData.length; i++) if (maskData[i]) { count++; break }
    if (!count) return null
    var md = maskData
    return function (x, y) { return !!md[y * w + x] }
  }

  function clearAllMask() {
    maskData = new Uint8Array(w * h)
    renderMask()
    updateButtons()
  }

  function btnEl(act, label, cls) {
    var b = document.createElement('button')
    b.className = 'pet-editor-btn' + (cls ? ' ' + cls : '')
    b.textContent = label
    b.dataset.act = act
    return b
  }
  function updateButtons() {
    var undoBtn = overlayEl.querySelector('[data-act=undo]')
    if (undoBtn) undoBtn.disabled = !canUndo() || busy
  }

  function showEditMode() {
    if (previewCanvas) { previewCanvas.remove(); previewCanvas = null }
    if (baseCanvas) baseCanvas.style.display = 'block'
    if (maskCanvas) maskCanvas.style.display = 'block'
    var head = overlayEl.querySelector('.pet-editor-head')
    head.innerHTML = '<span>✏️ 保留画笔</span><span class="hint">在要保留的地方涂抹（白衣/帽子等），可放大后再涂，点「预览去背」查看效果</span>'
    var oldNote = overlayEl.querySelector('.pet-editor-note')
    if (oldNote) oldNote.remove()
    var err = overlayEl.querySelector('.pet-editor-err')
    if (err) err.remove()
    setButtonsEdit()
    fitToStage()
  }
  function setButtonsEdit() {
    var foot = overlayEl.querySelector('.pet-editor-foot')
    foot.innerHTML = ''
    // 工具行：缩放 + 笔刷
    var zoomCtrl = document.createElement('div')
    zoomCtrl.className = 'pet-editor-tool'
    zoomCtrl.innerHTML = ''
    var zoomOut = document.createElement('button')
    zoomOut.className = 'pet-editor-zoombtn'; zoomOut.textContent = '−'
    zoomOut.addEventListener('click', function () { setZoom(zoom / 1.25) })
    var zoomIn = document.createElement('button')
    zoomIn.className = 'pet-editor-zoombtn'; zoomIn.textContent = '+'
    zoomIn.addEventListener('click', function () { setZoom(zoom * 1.25) })
    var zoomVal = document.createElement('span')
    zoomVal.className = 'pet-editor-zoomval'
    zoomCtrl.appendChild(zoomOut)
    zoomCtrl.appendChild(zoomVal)
    zoomCtrl.appendChild(zoomIn)
    applyZoom()

    var brushCtrl = document.createElement('div')
    brushCtrl.className = 'pet-editor-tool'
    var bl = document.createElement('span'); bl.textContent = '笔刷'
    var input = document.createElement('input')
    input.type = 'range'; input.min = '4'; input.max = '80'; input.value = String(brushR)
    input.addEventListener('input', function () { brushR = Number(input.value) || DEFAULT_BRUSH })
    brushCtrl.appendChild(bl); brushCtrl.appendChild(input)

    foot.appendChild(zoomCtrl)
    foot.appendChild(brushCtrl)
    var spacer = document.createElement('span'); spacer.style.flex = '1'
    foot.appendChild(spacer)
    foot.appendChild(btnEl('undo', '↩ 撤销', ''))
    foot.appendChild(btnEl('clear', '清除全部', 'danger'))
    foot.appendChild(btnEl('cancel', '取消', ''))
    foot.appendChild(btnEl('preview', '预览去背 →', 'primary'))
    bindFoot()
    updateButtons()
  }
  function setButtonsPreview() {
    var foot = overlayEl.querySelector('.pet-editor-foot')
    foot.innerHTML = ''
    var status = document.createElement('div')
    status.className = 'pet-editor-status'
    status.textContent = '下面是去背结果（棋盘=透明）。满意点「应用形象」，不满意「返回修改」。'
    foot.appendChild(status)
    var spacer = document.createElement('span'); spacer.style.flex = '1'
    foot.appendChild(spacer)
    foot.appendChild(btnEl('cancel', '取消', ''))
    foot.appendChild(btnEl('back', '↩ 返回修改', ''))
    foot.appendChild(btnEl('apply', '✓ 应用形象', 'success'))
    bindFoot()
  }
  function bindFoot() {
    overlayEl.querySelector('[data-act=cancel]').addEventListener('click', function () {
      if (curResolve) curResolve(null)
      destroyEditor()
    })
    var undoBtn = overlayEl.querySelector('[data-act=undo]')
    if (undoBtn) undoBtn.addEventListener('click', function () {
      if (!canUndo() || busy) return
      maskData = undoStack.pop()
      renderMask()
      updateButtons()
    })
    var clearBtn = overlayEl.querySelector('[data-act=clear]')
    if (clearBtn) clearBtn.addEventListener('click', clearAllMask)
    var previewBtn = overlayEl.querySelector('[data-act=preview]')
    if (previewBtn) previewBtn.addEventListener('click', doPreview)
    var backBtn = overlayEl.querySelector('[data-act=back]')
    if (backBtn) backBtn.addEventListener('click', showEditMode)
    var applyBtn = overlayEl.querySelector('[data-act=apply]')
    if (applyBtn) applyBtn.addEventListener('click', doApply)
  }

  function setBusy(v, text) {
    busy = v
    var status = overlayEl.querySelector('.pet-editor-status')
    if (status) status.textContent = text || ''
    var all = overlayEl.querySelectorAll('.pet-editor-btn')
    for (var i = 0; i < all.length; i++) all[i].disabled = v
    updateButtons()
  }

  function doPreview() {
    if (busy || typeof curApply !== 'function') return
    var head = overlayEl.querySelector('.pet-editor-head')
    head.innerHTML = '<span>⏳ 正在去背…</span><span class="hint">本地色度键控处理中</span>'
    setBusy(true, '处理中…')
    curApply(makeProtectFn()).then(function (r) {
      setBusy(false, '')
      if (!r || !r.ok) {
        showEditMode()
        var foot = overlayEl.querySelector('.pet-editor-foot')
        var err = document.createElement('div')
        err.className = 'pet-editor-err'
        err.textContent = '去背失败：' + ((r && r.reason) || '未知')
        foot.insertBefore(err, foot.firstChild)
        return
      }
      showPreview(r.dataUrl)
    }).catch(function (err) {
      setBusy(false, '')
      showEditMode()
      var foot = overlayEl.querySelector('.pet-editor-foot')
      var e2 = document.createElement('div')
      e2.className = 'pet-editor-err'
      e2.textContent = '去背异常：' + String((err && err.message) || err)
      foot.insertBefore(e2, foot.firstChild)
    })
  }

  function showPreview(dataUrl) {
    if (!previewCanvas) {
      previewCanvas = document.createElement('canvas')
      previewCanvas.className = ''
      previewCanvas.width = w
      previewCanvas.height = h
      previewCtx = previewCanvas.getContext('2d')
      wrapEl.appendChild(previewCanvas)
    }
    var img = new Image()
    img.onload = function () {
      previewCtx.clearRect(0, 0, w, h)
      previewCtx.drawImage(img, 0, 0, w, h)
      applyZoom()
    }
    img.src = dataUrl
    if (baseCanvas) baseCanvas.style.display = 'none'
    if (maskCanvas) maskCanvas.style.display = 'none'
    var note = document.createElement('div')
    note.className = 'pet-editor-note'
    note.textContent = '✓ 去背完成 —— 下面是结果预览'
    var head = overlayEl.querySelector('.pet-editor-head')
    head.innerHTML = '<span>👀 去背预览</span><span class="hint"></span>'
    head.appendChild(note)
    setButtonsPreview()
    fitToStage()
  }

  function doApply() {
    if (!previewCanvas || !curResolve) return
    var dataUrl = previewCanvas.toDataURL('image/png')
    if (curResolve) curResolve({ ok: true, dataUrl: dataUrl })
    destroyEditor()
  }

  /**
   * 打开编辑器
   * @param {object} prepared Matting.prepare() 结果（status==='local'）
   * @param {{apply:Function}} opts apply(protectFn) → Promise<{ok,dataUrl,reason}>
   * @returns {Promise<{ok:true,dataUrl}|null>}
   */
  function open(prepared, opts) {
    return new Promise(function (resolve) {
      if (curResolve) { curResolve(null); destroyEditor() }
      curResolve = resolve
      curApply = (opts && typeof opts.apply === 'function') ? opts.apply : null
      w = prepared.imageData.width
      h = prepared.imageData.height

      try { if (window.petAPI && typeof window.petAPI.enterEditor === 'function') window.petAPI.enterEditor() } catch (err) {}

      overlayEl = document.createElement('div')
      overlayEl.className = 'pet-editor'
      overlayEl.innerHTML =
        '<div class="pet-editor-card">' +
          '<div class="pet-editor-head"></div>' +
          '<div class="pet-editor-stage"><div class="pet-editor-wrap"></div></div>' +
          '<div class="pet-editor-foot"></div>' +
        '</div>'
      document.body.appendChild(overlayEl)
      hidePetWhileEditing() // 遮住右下角鲸鱼，避免挡编辑器
      stageEl = overlayEl.querySelector('.pet-editor-stage')
      wrapEl = overlayEl.querySelector('.pet-editor-wrap')

      // 底图（原图）
      baseCanvas = document.createElement('canvas')
      baseCanvas.width = w
      baseCanvas.height = h
      baseCanvas.getContext('2d').drawImage(prepared.canvas, 0, 0)
      wrapEl.appendChild(baseCanvas)

      // 笔迹层
      maskCanvas = document.createElement('canvas')
      maskCanvas.className = 'mask-canvas'
      maskCanvas.width = w
      maskCanvas.height = h
      maskCtx = maskCanvas.getContext('2d')
      maskData = new Uint8Array(w * h)
      wrapEl.appendChild(maskCanvas)

      maskCanvas.addEventListener('pointerdown', function (e) {
        e.preventDefault(); e.stopPropagation()
        drawing = true
        var rect = maskCanvas.getBoundingClientRect()
        lastX = (e.clientX - rect.left) / rect.width * w
        lastY = (e.clientY - rect.top) / rect.height * h
        snapshot()
        paintAt(lastX, lastY)
        updateButtons()
        try { maskCanvas.setPointerCapture(e.pointerId) } catch (err) {}
      })
      maskCanvas.addEventListener('pointermove', function (e) {
        if (!drawing) return
        e.preventDefault()
        strokeTo(e)
      })
      maskCanvas.addEventListener('pointerup', function () { drawing = false })
      maskCanvas.addEventListener('pointercancel', function () { drawing = false })
      maskCanvas.addEventListener('wheel', function (e) {
        e.preventDefault()
        brushR = Math.max(4, Math.min(80, brushR + (e.deltaY < 0 ? 4 : -4)))
        var inp = overlayEl.querySelector('input[type=range]')
        if (inp) inp.value = String(brushR)
      }, { passive: false })

      showEditMode()
      // 编辑器卡片自身 resize（例如窗口放大完成）后重新适配
      var ro = new ResizeObserver(function () { fitToStage() })
      ro.observe(stageEl)
      overlayEl._ro = ro
    })
  }

  window.SkinEditor = { open: open }
})()
