/**
 * 预加载脚本（Preload）
 *
 * 作用：在「隔离的渲染进程」和「有系统权限的主进程」之间架一座受控的桥。
 *
 * 为什么需要它：
 *   项目启用了 contextIsolation: true + nodeIntegration: false（Electron 官方安全基线），
 *   此时渲染进程里既没有 require，也拿不到 ipcRenderer，无法直接让窗口移动。
 *   但又不能为了方便就关掉隔离——那会让页面脚本拥有完整的系统权限。
 *
 * 正确做法就是本文件：用 contextBridge 只暴露「白名单」里的几个方法，
 * 渲染进程能做什么被严格限定在这里列出来的几件事上。
 *
 * 论文可用表述：
 *   "系统采用 Electron 上下文隔离（Context Isolation）安全模型，渲染层与主进程
 *    之间通过预加载脚本以受控 IPC 通道通信，页面脚本不具备直接访问系统 API 的能力。"
 */

const { contextBridge, ipcRenderer, webUtils } = require('electron')

// 允许渲染进程监听的频道白名单（主进程 → 渲染进程方向）
const ALLOWED_LISTEN_CHANNELS = [
  'image-picked',           // 主进程原生文件对话框选中图片后，回传 dataURL
  'image-reset',            // 菜单「恢复默认形象」
  'baidu-matting-result',   // 百度云人像分割结果回传
  'edge-ball-state',  // 贴边悬浮球：主进程通知渲染层进入/退出球形态
  'window-settled',   // 拖拽松手后主进程完成贴边吸附：渲染层据此再决定跨中线朝向（避免双翻）
  'pet-cursor',       // 主进程轮询到的光标屏幕坐标：用于"鼠标移开宠物就隐藏三条杠 ☰"
  'todo-due',         // 便签待办到点：主进程通知渲染层"宠物弹出 + 弹气泡"
  'llm-stream',       // 流式对话：主进程把模型逐段生成的正文推给渲染层
  'role-apply',       // 控制台点了某个角色：立即切换形象（不重载窗口）
  'roles-changed',    // 图库有变化（新增角色 / 切换角色）：两边 UI 都刷新
  'glow-changed',     // 控制台改了屏幕光辉参数：宠物窗口重新摆放光带
  'ball-changed',     // 控制台换了悬浮球封面：宠物窗口重新套用球面图案
  'widget-cfg',       // 控制台改了音效/音量/气泡：宠物窗口写回挂件控件
  'apply-scale',      // 控制台实时调大小：宠物窗口直接 setScale
  'quotes-rebuild',   // 控制台点了「立即联网重建」：宠物窗口重生成语录池
  'notes-changed',    // 2027-01-02：拖入文件夹后便签变了 → 控制台刷新便签列表
  'quota-source-changed',   // 2027-01-02：换了气泡余额显示来源
]

contextBridge.exposeInMainWorld('petAPI', {
  // ---- 窗口拖拽（自实现，用于替代 -webkit-app-region）----
  // dragStart 带上按下瞬间的屏幕坐标，主进程以此作为位移基准
  dragStart: (screenX, screenY) => ipcRenderer.send('window-drag-start', { screenX, screenY }),
  dragMove: (screenX, screenY) => ipcRenderer.send('window-drag-move', { screenX, screenY }),
  // dragEnd 携带渲染层上报的几何：{ rawRect, trim } —— rawRect 是**未翻转坐标系**的图框，
  // trim 是 alpha 裁边分数（0~1，图片坐标）。朝向与"可见矩形"换算只在主进程做一次。
  dragEnd: (payload) => ipcRenderer.send('window-drag-end', payload || {}),
  // 翻面补偿：把窗口挪 dx/dy 像素（渲染层的宠物形象在窗口内做了等量反向平移，
  // 两者抵消后宠物在屏幕上不动，只有气泡换到了另一侧）。ms 为动画时长。
  nudgeWindow: (dx, dy, ms) => ipcRenderer.send('window-nudge', { dx, dy, ms }),

  // ---- 其它控制 ----
  // 自动鼠标穿透：渲染层按像素命中判定"是否指到宠物本体/界面"，透明区域让点击落到桌面
  setAutoClickThrough: (enable) => ipcRenderer.send('set-auto-click-through', !!enable),
  // 上报宠物在窗口内的矩形（主进程据此换算悬浮球/恢复位置）
  reportPointer: (state) => ipcRenderer.send('pet-pointer-state', {
    inside: !!(state && state.inside),
    busy: !!(state && state.busy),
    rect: state && state.rect ? state.rect : null,
    // alpha 裁边分数（未镜像原图坐标）：主进程量"启动位可见边缘离工作区边多远"用
    trim: state && state.trim ? state.trim : null,
  }),
  // 贴边悬浮球：半隐 → 点一下展开成完整球；完整球 → 点一下放出宠物
  expandEdgeBall: () => ipcRenderer.send('edge-ball-expand'),
  restoreFromEdgeBall: () => ipcRenderer.send('edge-ball-restore'),
  // 拖完悬浮球松手：请主进程把球吸附到最近的屏幕边（上下左右都算）
  edgeBallDrop: () => ipcRenderer.send('edge-ball-drop'),
  quit: () => ipcRenderer.send('quit-app'),
  // 控制台窗口（P1）：打开控制台 / 重载宠物窗口
  openControl: () => ipcRenderer.send('open-control'),
  applyRole: (id) => ipcRenderer.send('control-apply-role', String(id || '')),
  roleDel: (id) => ipcRenderer.invoke('role-del', String(id || '')),
  reloadPet: () => ipcRenderer.send('pet-reload'),
  // 开机自启（屿伴）
  // 设置页
  // 宠物窗口开关
  // 挂件三项设置（音效/音量/气泡）
  // 对话历史
  chatLogAdd: (rec) => ipcRenderer.invoke('chat-log-add', rec),
  chatLogList: (limit) => ipcRenderer.invoke('chat-log-list', limit),
  chatLogClear: () => ipcRenderer.invoke('chat-log-clear'),
  applyScale: (scale) => ipcRenderer.invoke('apply-scale', Number(scale)),
  widgetCfgSet: (kind, value) => ipcRenderer.invoke('widget-cfg-set', String(kind), String(value)),
  widgetCfgGet: () => ipcRenderer.invoke('widget-cfg-get'),
  // 语录池手动重建
  quotesRebuild: () => ipcRenderer.invoke('quotes-rebuild'),
  quotesRebuilt: (payload) => ipcRenderer.send('quotes-rebuilt', payload || {}),
  petPreviewAssets: () => ipcRenderer.invoke('pet-preview-assets'),
  petShow: () => ipcRenderer.invoke('pet-show'),
  petHide: () => ipcRenderer.invoke('pet-hide'),
  petVisible: () => ipcRenderer.invoke('pet-visible'),
  appInfo: () => ipcRenderer.invoke('app-info'),
  openDataDir: () => ipcRenderer.invoke('open-data-dir'),
  exportSettings: () => ipcRenderer.invoke('export-settings'),
  openLogFile: () => ipcRenderer.invoke('open-log-file'),
  autostartGet: () => ipcRenderer.invoke('autostart-get'),
  autostartSet: (on) => ipcRenderer.invoke('autostart-set', !!on),
  // 触发主进程原生文件对话框选图（结果经 image-picked 回传）
  pickImage: () => ipcRenderer.send('pet-pick-image'),
  // 请求百度云 AI 抠图（结果经 baidu-matting-result 回传）
  // mode: 'segment' 通用智能抠图（默认） | 'body-seg' 人像分割
  baiduMatting: (imageDataUrl, apiKey, secretKey, mode) =>
    ipcRenderer.send('baidu-matting', { imageDataUrl, apiKey, secretKey, mode }),
  // 画笔编辑器：临时放大窗口 / 恢复原尺寸
  enterEditor: () => ipcRenderer.send('editor-enter'),
  exitEditor: () => ipcRenderer.send('editor-exit'),

  // ---- 天气（和风天气）：配置读写与查询 ----
  weatherGetConfig: () => ipcRenderer.invoke('weather-get-config'),
  weatherSetConfig: (patch) => ipcRenderer.invoke('weather-set-config', patch || {}),
  weatherQuery: () => ipcRenderer.invoke('weather-query'),
  // 控制台天气页：按城市名查询（不改桌宠配置）
  weatherQueryCity: (city) => ipcRenderer.invoke('weather-query-city', String(city || '')),
  // 演示用：把 Key 置为「已过期」，用于展示 7 天到期后的重新配置流程
  weatherExpireKey: () => ipcRenderer.invoke('weather-expire-key'),

  // ---- DeepSeek 余额（真实接口）+ 小鲸鱼记账 ----
  // Key 只在主进程读取（环境变量 / DSH 凭据 / 本机配置），渲染层只拿余额与账本摘要，拿不到明文。
  // 取数失败时主进程返回 ok:false + lastBalance（最近一次成功值），渲染层据此显示「（缓存）」。
  balanceGet: (opts) => ipcRenderer.invoke('balance-get', opts || {}),
  balanceState: () => ipcRenderer.invoke('balance-state'),
  // 按天聚合的用量历史（控制台余额曲线用）
  balanceHistory: () => ipcRenderer.invoke('balance-history'),
  // WorkBuddy 独立浏览器授权 + 本机明文登录读取额度（凭据只在主进程）
  workbuddyQuotaGet: () => ipcRenderer.invoke('workbuddy-quota-get'),
  workbuddyLoginStart: () => ipcRenderer.invoke('workbuddy-login-start'),
  workbuddyLoginStatus: () => ipcRenderer.invoke('workbuddy-login-status'),
  workbuddyLoginCancel: () => ipcRenderer.invoke('workbuddy-login-cancel'),
  workbuddyLogout: () => ipcRenderer.invoke('workbuddy-logout'),
  // 2027-01-02：额度来源选择器 + OpenAI(Codex)/豆包 额度
  quotaSourceGet: () => ipcRenderer.invoke('quota-source-get'),
  quotaSourceSet: (source) => ipcRenderer.invoke('quota-source-set', String(source || 'deepseek')),
  quotaDisplayGet: () => ipcRenderer.invoke('quota-display-get'),
  openaiQuotaGet: () => ipcRenderer.invoke('openai-quota-get'),
  doubaoQuotaGet: () => ipcRenderer.invoke('doubao-quota-get'),
  aiQuotaHistoryGet: () => ipcRenderer.invoke('ai-quota-history-get'),
  doubaoQuotaCookieState: () => ipcRenderer.invoke('doubao-quota-cookie-state'),
  doubaoQuotaSetCookie: (raw) => ipcRenderer.invoke('doubao-quota-set-cookie', String(raw || '')),
  doubaoQuotaClearCookie: () => ipcRenderer.invoke('doubao-quota-clear-cookie'),
  // 余额校正：{ day, credits（累计到账）, otherDebits（非调用扣减）, confirmed, revision, action:'reset' }
  balanceCorrect: (payload) => ipcRenderer.invoke('balance-correct', payload || {}),

  // ---- 便签：一条一条记录存到 userData/pet-data/notes/notes.json ----
  // 独立目录 + 固定 JSON 结构，方便以后桌面管理端直接读取这批数据
  notesList: () => ipcRenderer.invoke('notes-list'),
  notesSave: (list) => ipcRenderer.invoke('notes-save', Array.isArray(list) ? list : []),
  notesRevealDir: () => ipcRenderer.invoke('notes-reveal-dir'),
  // 2027-01-02：文件夹便签 —— 拖到宠物身上的文件夹存进便签专属文件夹
  notesSaveDroppedFolders: (paths) => ipcRenderer.invoke('notes-save-dropped-folders', Array.isArray(paths) ? paths : []),
  notesOpenFolder: (folderPath) => ipcRenderer.invoke('notes-open-folder', String(folderPath || '')),
  notesDeleteFolder: (noteId) => ipcRenderer.invoke('notes-delete-folder', String(noteId || '')),
  notesRevealFolders: () => ipcRenderer.invoke('notes-reveal-folders'),
  // Electron 32+ 拿拖入文件真实路径要用 webUtils.getPathForFile（File.path 已移除）
  getPathForFile: (file) => { try { return webUtils.getPathForFile(file) || '' } catch (e) { return '' } },
  // 演示用：立刻触发一次提醒，验证"宠物弹出 + 气泡"这条链路
  notesDemoRemind: () => ipcRenderer.invoke('notes-demo-remind'),

  // ---- 情绪价值语录池：整份存到 userData/pet-data/quotes-pool.json ----
  // 与便签同一套语义：quotesSave 是"整表覆盖"，所以渲染层要先 load → 改 → save。
  // 池子的组装/取句/去重都在渲染层（它才看得到气泡、才走得到 LLM 通道）。
  quotesLoad: () => ipcRenderer.invoke('quotes-load'),
  quotesSave: (obj) => ipcRenderer.invoke('quotes-save', obj || {}),

  // ---- LLM 对话（DeepSeek）：Key 存本机文件、请求从主进程发出，渲染层拿不到明文 Key ----
  llmGetConfig: () => ipcRenderer.invoke('llm-get-config'),
  llmSetConfig: (patch) => ipcRenderer.invoke('llm-set-config', patch || {}),
  llmChat: (payload) => ipcRenderer.invoke('llm-chat', payload || {}),
  // 流式对话：payload 里带 { stream: true, streamId }，正文增量经 on('llm-stream') 推回
  llmChatStream: (payload) => ipcRenderer.invoke('llm-chat', Object.assign({ stream: true }, payload || {})),
  // 停止生成：按 streamId 断开正在进行的 SSE 请求（已收到的内容保留）
  llmAbort: (streamId) => ipcRenderer.send('llm-abort', streamId),
  // 连通性自检：发一次最短请求，返回 HTTP 状态 / 模型 / token，用来确认请求真的发出去了
  llmPing: () => ipcRenderer.invoke('llm-ping'),
  // 自测结果落盘（论文实验数据：pet-data/llm-eval/*.md）
  llmEvalSave: (markdown) => ipcRenderer.invoke('llm-eval-save', markdown),

  // ---- 渲染层设置（凭证 / 自定义形象 / 说话风格 / 光辉配色 …）----
  // 存主进程 pet-data/ui-state.json：页面 origin 每次启动都变（随机端口），
  // localStorage 按 origin 隔离会丢，所以统一由主进程保管
  uiStateAll: () => ipcRenderer.invoke('ui-state-all'),
  uiStateSet: (key, value) => ipcRenderer.invoke('ui-state-set', key, value),
  uiStateDel: (key) => ipcRenderer.invoke('ui-state-del', key),

  // ---- 角色图库（与 DSH 的 dsh-whale-widget 共用 $DSH_HOME/whale-roles）----
  // 读：列角色、按 id 取图片；写：把桌宠里新建的形象追加成新角色（对方也看得到）
  rolesList: () => ipcRenderer.invoke('roles-list'),
  roleImage: (id) => ipcRenderer.invoke('role-image', id),
  roleAdd: (payload) => ipcRenderer.invoke('role-add', payload || {}),

  // ---- 默认桌宠大小（菜单「存为默认 / 回默认」）----
  // 挂件自己的 .dshw-size.json 只记"上次调成多少"，"默认是多少"由主进程存一份
  sizeGetDefault: () => ipcRenderer.invoke('pet-size-get'),
  sizeSetDefault: (scale) => ipcRenderer.invoke('pet-size-set', scale),

  /**
   * 订阅主进程推送。返回取消订阅函数，便于 Vue 组件在 onUnmounted 里清理。
   * 频道不在白名单里时返回空函数并告警，避免渲染进程被诱导监听任意内部事件。
   */
  on: (channel, callback) => {
    if (!ALLOWED_LISTEN_CHANNELS.includes(channel)) {
      console.warn(`[preload] 拒绝监听未授权的频道：${channel}`)
      return () => {}
    }
    const listener = (_event, ...args) => callback(...args)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  },
})
