// tests/keystone/client-state.test.mjs — 前端 state 访问方式的闸门。
//
// 为什么需要它：`react.useState` 返回的是 **[state, setState] 数组**，
// 不是对象。写成 `st.rows` / `st.phase` 不会报错、不会警告，
// 只是恒为 undefined —— 于是整块 UI 安静地不渲染。
//
// 真实事故（2026-12-15）：CliCards 写了 `const rows = st.rows`，
// 结果总设置页的 17 张 CLI 卡片一张都不显示，只留「没有可探测的 CLI」，
// 面板看起来像功能没做出来，实际是数据早就返回了。
//
// 这类错误靠人工 review 很难抓（看起来像正常属性访问），只能靠断言。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const CLIENT = fileURLToPath(new URL('../../home-plugin/cli-bridge-indicator/lib/client.js', import.meta.url))

/** 取出某个函数的源码片段（从 `function NAME(` 到下一个同缩进的 function/注释分隔）。 */
function sliceFunction(src, name) {
  const start = src.indexOf('function ' + name + '(')
  if (start < 0) return null
  // 往后找下一个同缩进的 function 定义或块注释分隔
  const re = /\n\s{4}(?:\/\/ ──|function )/g
  re.lastIndex = start
  const m = re.exec(src)
  return m ? src.slice(start, m.index) : src.slice(start)
}

test('客户端不得把 useState 的返回值当对象用（st.xxx）', () => {
  const src = readFileSync(CLIENT, 'utf8')

  // 找所有 `const X = react.useState(...)` 的变量名
  const names = []
  const re = /const\s+(\w+)\s*=\s*react\.useState\(/g
  let m
  while ((m = re.exec(src)) !== null) names.push(m[1])

  assert.ok(names.length > 0, '客户端应至少有一处 useState')

  const offenders = []
  for (const n of names) {
    // useState 的返回值是数组：[0]=state, [1]=setter
    // 合法用法：X[0] / X[1]
    // 非法用法：X.foo / X.bar（除非是 X.something 的普通对象 —— 但那不叫 useState）
    const bad = new RegExp('\\b' + n + '\\.[A-Za-z_]', 'g')
    let hit
    while ((hit = bad.exec(src)) !== null) {
      // 排除注释里的说明文字
      const lineStart = src.lastIndexOf('\n', hit.index) + 1
      const line = src.slice(lineStart, src.indexOf('\n', hit.index))
      if (/^\s*(\/\/|\*)/.test(line)) continue
      offenders.push(n + ': ' + line.trim().slice(0, 90))
    }
  }

  assert.deepEqual(offenders, [],
    'useState 返回数组，不能当对象访问属性（值恒为 undefined，UI 会静默不渲染）：\n'
    + offenders.join('\n'))
})

test('CliCards 必须从 useState 的 [0] 取状态', () => {
  const src = readFileSync(CLIENT, 'utf8')
  const fn = sliceFunction(src, 'CliCards')
  assert.ok(fn, '应存在 CliCards 组件')

  // 必须有 st[0] 赋值给 state
  assert.match(fn, /const\s+state\s*=\s*st\[0\]/,
    'CliCards 应从 st[0] 取 state（不是 st.rows / st.phase）')

  // rows 必须来源于 state.rows
  assert.match(fn, /const\s+rows\s*=\s*state\.rows/,
    'rows 应取自 state.rows')

  // 不得残留 st.rows / st.phase / st.err 这类错误访问（注释除外）
  const codeLines = fn.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l))
  const code = codeLines.join('\n')
  for (const bad of ['st.rows', 'st.phase', 'st.err']) {
    assert.ok(!code.includes(bad),
      'CliCards 里不应出现 ' + bad + '（useState 返回值是数组）')
  }
})

test('CliCards 的数组型 state 用下标访问', () => {
  const src = readFileSync(CLIENT, 'utf8')
  const fn = sliceFunction(src, 'CliCards')
  // jobs / drag 都是数组型 state，必须用 [0]/[1]
  assert.match(fn, /const\s+jobMap\s*=\s*jobs\[0\]/, 'jobMap 应取自 jobs[0]')
  assert.match(fn, /const\s+setJobs\s*=\s*jobs\[1\]/, 'setJobs 应取自 jobs[1]')
  assert.match(fn, /const\s+dragState\s*=\s*drag\[0\]/, 'dragState 应取自 drag[0]')
  assert.match(fn, /const\s+setDrag\s*=\s*drag\[1\]/, 'setDrag 应取自 drag[1]')
})

test('CliCards 必须按 props.ord 排序（否则拖动看起来没保存）', () => {
  // 真实事故（2026-12-15）：卡片直接按版本路由返回的顺序渲染，那是
  // PROVIDER_IDS 的固定声明序。拖动只改了本地 rows，切回设置重新拉列表后
  // 又按固定序显示 —— 用户看到的就是「拖动保存后卡片又回原位」。
  const src = readFileSync(CLIENT, 'utf8')
  const fn = sliceFunction(src, 'CliCards')
  assert.ok(fn, '应存在 CliCards 组件')

  assert.match(fn, /const\s+ord\s*=\s*Array\.isArray\(props\.ord\)/,
    'CliCards 应读取 props.ord 作为排序依据')
  assert.match(fn, /rankOf\[/, 'CliCards 应按 ord 建立名次映射')
  assert.match(fn, /\.sort\(function \(a, b\)/, 'CliCards 应对 rows 排序后再渲染')
  // 关键：list 必须来自 rawList 的排序结果，而不是 rawList 本身
  assert.match(fn, /const\s+list\s*=\s*rawList\.slice\(\)\.sort/,
    'list 应由 rawList 排序得到，不能直接等于 rows')
})

test('优先级名次必须从 ord 算，不能从 enabled 算', () => {
  // 真实事故（2026-12-15）：rankNo 用 (props.enabled).indexOf(id) 计算，
  // 而 enabled 的数组顺序与拖动无关（是追加/过滤产生的），
  // 于是「拖动卡片后名次纹丝不动」—— 用户看到顺序变了但编号没变。
  // 正确做法：遍历 props.ord，数途经的已启用项。
  const src = readFileSync(CLIENT, 'utf8')
  const fn = sliceFunction(src, 'CliCards')
  assert.ok(fn, '应存在 CliCards 组件')

  const code = fn.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n')
  assert.ok(!/const rank = \(props\.enabled/.test(code),
    '名次不能取自 enabled 的位置（enabled 顺序与拖动无关）')
  assert.match(code, /const ordList = Array\.isArray\(props\.ord\)/,
    '应从 props.ord 建立顺序列表')
  assert.match(code, /for \(let i = 0; i < ordList\.length; i\+\+\)/,
    '应遍历 ord 累计名次')
})

test('卡片内的操作按钮必须占据文档流，不得绝对定位遮挡内容', () => {
  // 真实事故（2026-12-15）：为了让卡片紧凑，把升级/安装按钮改成
  // `position:absolute; right:8px; bottom:7px`。卡片内容一多（版本 + 协议 +
  // 状态芯片），按钮就压在了信息上 —— 用户反馈「按钮遮挡到信息了」。
  //
  // 原则：紧凑不能让位给遮挡。宁可多一行高度。
  const src = readFileSync(CLIENT, 'utf8')
  const m = src.match(/\.clbs-cli-ft\{([^}]*)\}/)
  assert.ok(m, '应存在 .clbs-cli-ft 样式')
  assert.ok(!/position:\s*absolute/.test(m[1]),
    '.clbs-cli-ft 不得使用 position:absolute（会遮挡卡片内容）')
  // 卡片本身也不需要 relative 了
  const card = src.match(/\.clbs-cli-card\{([^}]*)\}/)
  assert.ok(card, '应存在 .clbs-cli-card 样式')
  assert.ok(!/position:\s*relative/.test(card[1]),
    '.clbs-cli-card 不应再有 position:relative（那是给绝对定位子元素用的）')
})

test('启用与排序必须即时提交，且失败时回滚', () => {
  const src = readFileSync(CLIENT, 'utf8')
  // 提交函数存在
  assert.match(src, /const\s+commitScheduling\s*=\s*function/,
    '应有 commitScheduling（只提交 _scheduling，不碰偏好）')
  assert.match(src, /body:\s*JSON\.stringify\(\{\s*_scheduling:/,
    'commitScheduling 只发 _scheduling')
  // 失败回滚
  assert.match(src, /setDisp\(\{\s*ord:\s*prevOrd,\s*enabled:\s*prevEnabled\s*\}\)/,
    '提交失败时应回滚到提交前的顺序与启用集合')
  // 两处都调用
  assert.match(src, /commitScheduling\(prevOrd, en, prevOrd, prevEnabled\)/,
    'dispToggle 应即时提交')
  assert.match(src, /commitScheduling\(nextOrd\.slice\(\), prevEnabled, prevOrd, prevEnabled\)/,
    'dispReorder 应即时提交')
})

test('版本列表必须有前端缓存（避免切 tab 重拉）', () => {
  const src = readFileSync(CLIENT, 'utf8')
  assert.match(src, /let VERSIONS_CACHE\s*=/, '应有模块级 VERSIONS_CACHE')
  assert.match(src, /VERSIONS_TTL_MS/, '应有缓存 TTL')
  const fn = sliceFunction(src, 'CliCards')
  // 有新鲜缓存时直接返回，不发请求
  assert.match(fn, /if \(!force && fresh\)/, '有新鲜缓存时不应发请求')
  // 已有数据时不切 loading（避免闪烁）
  assert.match(fn, /phase:\s*rows\s*\?\s*"done"\s*:\s*"loading"/,
    '已有数据时不应切到 loading 态（会闪成「探测中…」）')
})
