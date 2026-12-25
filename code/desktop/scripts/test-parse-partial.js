/**
 * 解析回归测试：parseLlmReply 在"JSON 只写了一半"时能否把 say 与 detail 都救回来
 *
 * 为什么需要它：回答被 max_tokens 截断时，say 往往已经写完、detail 只写了一半。
 * 早期实现只抠 say，于是用户看到气泡里"整理好啦，四级高频词按类分好，往下看～"，
 * 而真正要的那份词表整段消失（真实事故，见 docs/09 缺陷 3）。
 *
 * 用法：node scripts/test-parse-partial.js
 * 原理：从 bridge.js 里按函数名把解析相关函数源码切出来，在本进程 eval 成真函数再喂样例 ——
 *       这样测的是线上那份代码，不会出现"测试副本与实现不一致"。
 */
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'whale', 'bridge.js'), 'utf8')

// 按"函数名 + 花括号配对"切出函数源码（跳过字符串、注释，以及正则字面量里的括号/引号）
function extractFn(name) {
  const start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('找不到函数 ' + name)
  let i = src.indexOf('{', start)
  let depth = 0
  let inStr = null
  let inLine = false
  let inBlock = false
  let lastSig = ''            // 上一个"有意义的字符"，用来判断 / 是正则还是除号
  for (; i < src.length; i++) {
    const c = src[i]
    const n = src[i + 1]
    if (inLine) { if (c === '\n') inLine = false; continue }
    if (inBlock) { if (c === '*' && n === '/') { inBlock = false; i++ } continue }
    if (inStr) {
      if (c === '\\') { i++; continue }
      if (c === inStr) inStr = null
      continue
    }
    if (c === '/' && n === '/') { inLine = true; i++; continue }
    if (c === '/' && n === '*') { inBlock = true; i++; continue }
    if (c === '/' && /[(,=:[!&|?{};\n]|^$/.test(lastSig)) {
      i++
      let inClass = false
      for (; i < src.length; i++) {
        const rc = src[i]
        if (rc === '\\') { i++; continue }
        if (rc === '[') { inClass = true; continue }
        if (rc === ']') { inClass = false; continue }
        if (rc === '/' && !inClass) break
        if (rc === '\n') break
      }
      lastSig = '/'
      continue
    }
    if (c === '"' || c === "'") { inStr = c; lastSig = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1) }
    if (!/\s/.test(c)) lastSig = c
  }
  throw new Error('函数 ' + name + ' 括号不配对')
}

const code = ['readJsonStringFrom', 'extractLiveSay', 'extractPartialFields', 'repairJson', 'parseLlmReply']
  .map(extractFn).join('\n\n')
const parseLlmReply = new Function(code + '\nreturn parseLlmReply')()

const cases = [
  {
    name: '完整 JSON（正常情况）',
    raw: '{"say":"记好啦","detail":"第一条\\n第二条"}',
  },
  {
    name: '截断：say 完整、detail 写了一半（真实事故的形态）',
    raw: '{"say":"整理好啦，四级高频词按类分好，往下看～","detail":"四级高频词 · 分类整理\\n【1. 学习与教育】\\n- acquire 获得，习得\\n- academic 学术的\\n- curriculum 课程体系\\n- discipl',
    expectDetailContains: 'acquire',
  },
  {
    name: '截断：say 自己就被截断',
    raw: '{"say":"我帮你分成十类，第一类是学习与教',
    expectSayContains: '第一类',
  },
  {
    name: '不是 JSON（模型直接说人话）',
    raw: '今天天气不错，出去走走吧。',
    expectSayContains: '天气不错',
  },
]

let fail = 0
for (const c of cases) {
  const r = parseLlmReply(c.raw)
  console.log('\n=== ' + c.name)
  console.log('  say    (' + r.say.length + ' 字)：' + r.say.replace(/\n/g, ' / '))
  console.log('  detail (' + r.detail.length + ' 字)：' + r.detail.replace(/\n/g, ' / ').slice(0, 120))
  console.log('  partial=' + !!r.partial)
  if (c.expectDetailContains && r.detail.indexOf(c.expectDetailContains) < 0) {
    console.log('  ✗ 失败：detail 里应包含「' + c.expectDetailContains + '」'); fail++
  }
  if (c.expectSayContains && r.say.indexOf(c.expectSayContains) < 0) {
    console.log('  ✗ 失败：say 里应包含「' + c.expectSayContains + '」'); fail++
  }
  if (!fail && (c.expectDetailContains || c.expectSayContains)) console.log('  ✓ 通过')
}
console.log('\n结论：' + (fail ? (fail + ' 个断言失败') : '全部通过'))
process.exit(fail ? 1 : 0)
