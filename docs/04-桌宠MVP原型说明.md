# 桌宠 MVP 原型说明（可行性验证）

> 目标：用最小代价验证「透明悬浮桌宠」这个核心形态能否在 Windows 桌面上成立。
> 只有这一步验证通过，后续 7 个模块才值得投入。
> 建立时间：2026-09-04
> 📌 **阶段标注（2026-09-24）**：本文的**技术结论全部仍然成立**（透明窗口四项配置、两个坑与解法）。文末"无后端 / 第 3 周接入 Spring Boot"等"下一步"条目属于 v1.0 计划，最终方案改为无独立后端（见 `00` 第十二节）；当前工程结构见 `00` 第四节与 `README.md`。

---

## 一、本次交付了什么

| 内容 | 位置 | 说明 |
|------|------|------|
| Electron + Vue3 工程骨架 | `code/desktop/` | 可长期复用，后续功能直接往上加 |
| 桌宠形象 | `code/desktop/src/App.vue` | 纯 SVG 绘制，零素材依赖，天然透明通道 |
| 透明悬浮窗主进程 | `code/desktop/electron/main.js` | 透明、置顶、无边框、拖拽、右键菜单 |
| 效果预览页 | `preview/pet-preview.html` | 模拟桌面背景，浏览器直接打开看效果 |

**技术版本（实测）**：Electron 35.7.5（内置 Node 22.16.0）· Vue 3.5.42 · Vite 6.4.3

---

## 二、启动方式

```bash
cd D:\毕设\code\desktop
npm run dev
```

`npm run dev` 会同时拉起两个进程：Vite 开发服务器（5173 端口）+ Electron 窗口。
Electron 内置了等待逻辑，会自动等到 Vite 就绪后再加载页面，无需手动掐时间。

**退出方式**（无边框窗口没有关闭按钮，这三个必须记住）：

| 操作 | 效果 |
|------|------|
| 窗口上点右键 → 退出 | 常规退出 |
| `Ctrl + Shift + Q` | 全局快捷键退出 |
| `Ctrl + Shift + P` | 切换鼠标穿透（开启后点击会穿过桌宠） |

---

## 三、验证清单（请在本机逐项确认）

这是判断「方案是否可行」的依据，跑起来后逐条打勾：

- [ ] **透明悬浮**：桌宠周围能看到桌面壁纸，而不是一个白/黑方块
- [ ] **窗口置顶**：打开浏览器或其他窗口，桌宠仍浮在最上层
- [ ] **拖拽移动**：按住桌宠能拖到屏幕任意位置
- [ ] **点击交互**：单击会切换成月牙眼并弹出对话气泡
- [ ] **双击交互**：双击后对话气泡原地变成输入框（可打字提问）
- [ ] **动作流畅**：浮动、眨眼、摇尾巴动画不卡顿
- [ ] **不占任务栏**：任务栏上不出现多余的窗口图标
- [ ] **右键菜单**：能正常弹出，且「置顶」「穿透」勾选生效

**只要前 3 条通过，核心形态就成立，整个项目可以继续推进。**

---

## 四、主进程关键配置（论文可用）

以下每一条都是踩过或验证过的，写论文第五章时能直接用：

### 1. 透明窗口的四项必要配置

```js
new BrowserWindow({
  transparent: true,        // 透明窗口
  frame: false,             // 无边框
  hasShadow: false,         // 关闭阴影（透明窗的阴影会渲染成黑块）
  backgroundColor: '#00000000',  // ARGB，前两位 00 表示 alpha 全透明
})
```

少了 `backgroundColor` 那一行，Windows 上窗口会显示为不透明白色——**这是最常见的坑**。

### 2. HTML 侧也必须透明

```css
html, body { background: transparent !important; }
```

只要 html 或 body 有背景色，Electron 的 `transparent` 就完全失效。

### 3. 禁用硬件加速

```js
app.disableHardwareAcceleration()
```

Windows 上透明窗口若开启 GPU 加速，可能出现背景发黑、边缘黑块、画面闪烁。
代价是 CSS 动画改为 CPU 渲染，但桌宠窗口仅 320×400，实测无影响。

### 4. 不设置 CSP meta 标签

Electron 打包后用 `file://` 加载本地页面，此时页面 origin 为 opaque（null），
CSP 的 `'self'` 无法匹配，会把脚本和样式全部拦截导致白屏。
本应用只加载本地打包资源，不执行远端脚本，无需 CSP。

---

## 五、本次踩到并已解决的两个坑

### 坑 1：`ELECTRON_RUN_AS_NODE=1` 导致 `app` 为 undefined

**现象**：主进程第一行就崩，`TypeError: Cannot read properties of undefined`

**原因**：部分终端环境（IDE 内置终端、工具链）会注入该环境变量，
使 Electron 以纯 Node 模式启动，此时 `require('electron')` 返回的是
可执行文件路径字符串而非 API 对象。

**解决**：新增 `scripts/start-electron.js`，启动前删除该变量后再 spawn Electron。
同时在 `electron/main.js` 顶部加了自检，遇到同类问题会打印明确原因而不是崩溃栈。

### 坑 2：离屏渲染（offscreen）在无显卡环境不可用

**现象**：`GPU process exited unexpectedly` → `FATAL: GPU process isn't usable`

**原因**：运行环境没有真实 GPU 与显示设备时，Chromium 的离屏渲染无法初始化。

**影响范围**：**仅影响自动化截图验证，不影响用户本机运行。**
用户机器有真实显卡，走正常渲染路径。

**产物**：`scripts/diagnostic/` 下保留了三个诊断脚本，未来排查同类问题可直接复用。

---

## 六、已知限制

| 限制 | 说明 | 应对 |
|------|------|------|
| `D:\毕设\` 含中文 | 经对照实验确认**不是** file:// 加载失败的原因；Java 编译亦无影响 | 仅 Electron 打包阶段需留意，届时若报错可临时拷到英文路径验证 |
| 桌宠为占位形象 | 现在是 SVG 画的示例猫，非用户上传图片 | 后续接入抠图模块替换 |
| 无后端 | 纯前端原型，未接入 Spring Boot | 第 3 周接入 |

---

## 七、下一步

验证通过后，按此顺序推进：

1. **接入真实图片**：把 SVG 换成抠图后的透明 PNG，验证图片 alpha 通道显示
2. **绿幕抠像验证**：这是核心创新点，第 3 周必须完成
3. **后端工程**：Spring Boot 骨架 + 用户模块
4. **Electron 打包**：产出 .exe（注意中文路径风险）

---

## 附：目录结构

```
code/desktop/
├── electron/
│   └── main.js             透明悬浮窗主进程
├── src/
│   ├── App.vue             桌宠形象（SVG）+ 动画 + 交互
│   ├── main.js             Vue 入口
│   └── style.css           全局样式（含透明背景关键配置）
├── scripts/
│   ├── start-electron.js   启动包装（清除 ELECTRON_RUN_AS_NODE）
│   ├── capture.js          离屏截图（需有显卡环境）
│   └── diagnostic/         三个环境诊断脚本
├── index.html
├── package.json
└── vite.config.js
```
