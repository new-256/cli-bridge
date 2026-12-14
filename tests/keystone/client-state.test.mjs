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
