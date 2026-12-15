// tests/keystone/client-render.test.mjs — 真渲染闸门（v2 面板）。
//
// 为什么需要它：client-ui-surface.test.mjs 是**正则静态检查**，只能证明「标识符有声明」，
// 证明不了「渲染真的不抛错」。历史事故（0.2.x）正是这一类：一次 edit 让 handler 未定义，
// 正则检查全绿，但面板一打开就 ReferenceError 白屏 —— 静态闸门抓不到。
//
// 本闸门真的执行 client.js 的 factory、真的用 react-dom/server 渲染 SettingsPanel
// 「已加载」状态，并断言 v2 设计稿（docs/design/cli-bridge-panel-v2.html）的核心结构
// 出现在真实输出里。hook 用有序垫片注入，绕开异步 fetch。
//
// 依赖：react / react-dom 由仓库根 node_modules 提供（开发期依赖，非运行时依赖；
// 红线 §5.5「零运行时依赖」不受影响 —— 本文件只在 node --test 里跑）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const require = createRequire(import.meta.url)

// react / react-dom 缺失时跳过（CI 只装生产依赖也不该红）。
let React = null
let renderToStaticMarkup = null
try {
  React = require('react')
  renderToStaticMarkup = require('react-dom/server').renderToStaticMarkup
} catch (e) { /* 下面按 skip 处理 */ }

const SKIP = React === null || renderToStaticMarkup === null
  ? 'react / react-dom not installed (dev-only render gate)'
  : false

/** 在受控的 window/document 垫片下执行 client.js，返回其 factory 导出的 API。 */
function loadClient() {
  const src = readFileSync(join(ROOT, 'home-plugin', 'cli-bridge-indicator', 'lib', 'client.js'), 'utf8')
  let registered = null
  const styleTags = []
  globalThis.window = { __ModuleLoader__: { load: (m) => { registered = m } } }
  globalThis.document = {
    querySelector: () => null,
    createElement: () => ({ setAttribute() {}, set textContent(v) { styleTags.push(v) } }),
    head: { appendChild() {} },
    addEventListener() {},
    removeEventListener() {}
  }
  const mod = { exports: {} }
  const req = (id) => { if (id === 'react') return React; throw new Error('unexpected require: ' + id) }
  // client.js 是 IIFE 形态（无顶层 import/export），可直接用 Function 包装执行。
  new Function('module', 'exports', 'require', src)(mod, mod.exports, req)
  const api = registered.factory(req)
  return { api, registered, styleTags }
}

/** 抓 apply() 注册到 settings.section 槽位的组件。 */
function grabSettingsComponent(api) {
  let settingsComp = null
  const slots = {
    register(cfg, comp) { if (cfg.name === 'settings.section') settingsComp = comp; return () => {} },
    inject(_n, fn) { fn() }
  }
  const scope = { get: (k) => (k === 'slots' ? slots : undefined), slots: { inject: (_n, fn) => fn() } }
  api.apply({ inject: (_deps, fn) => fn(scope) })
  return settingsComp
}

const VIEW = {
  fileName: 'cli-bridge-settings.json',
  updatedAt: 1,
  providers: {
    agy: {
      present: true, persisted: true,
      values: { backupModels: 'gemini-3.8-flash, gemini-2.5-pro' },
      secrets: {},
      meta: { titleSuffix: 'AGY', fields: [{ key: 'backupModels', label: '备用模型', type: 'text', note: '手动备选' }] },
      diagnosis: 'backup models: 2 个'
    },
    opencode: {
      present: true, persisted: true,
      values: { defaultModel: 'opencode-go/beam-contributor', backupModels: '' },
      secrets: {},
      meta: { fields: [{ key: 'defaultModel', label: '默认模型', type: 'text', refresh: { label: '拉取可用模型' } }] },
      diagnosis: ''
    }
  },
  scheduling: {
    enabled: ['agy', 'opencode'],
    priority: ['agy', 'opencode', 'codex'],
    order: ['agy', 'opencode'],
    all: ['agy', 'opencode', 'codex'],
    labels: { agy: 'AGY', opencode: 'OpenCode', codex: 'Codex' }
  }
}

/** 用有序 useState 垫片把面板灌到「已加载 + 选中某 provider」状态。 */
function renderLoaded(tab) {
  const { api } = loadClient()
  const comp = grabSettingsComponent(api)
  assert.ok(comp, 'settings.section component must register')

  const SEQ = [
    VIEW,                                                                        // view
    { agy: { backupModels: 'gemini-3.8-flash, gemini-2.5-pro' }, opencode: { defaultModel: 'opencode-go/beam-contributor', backupModels: '' } }, // form
    {},                                                                          // clears
    null,                                                                        // msg
      false,                                                                       // loading
      false,                                                                       // saving（偏好自动保存状态）
      { ord: ['agy', 'opencode', 'codex'], enabled: ['agy', 'opencode'] },         // disp
      tab                                                                          // tab
  ]
  let idx = 0
  const realUseState = React.useState
  React.useState = function (init) {
    const v = idx < SEQ.length ? SEQ[idx] : init
    idx++
    return [v, function () {}]
  }
  React.useEffect = function () {}
  React.useCallback = function (fn) { return fn }
  React.useSyncExternalStore = function () { return '\u0000unknown' }
  // Node ≥21 的 globalThis.navigator 是只读 getter，直接赋值会抛 TypeError。
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true, writable: true })
  globalThis.fetch = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(VIEW) })

  try {
    idx = 0
    return renderToStaticMarkup(React.createElement(comp))
  } finally {
    React.useState = realUseState
  }
}

/**
 * 渲染一份「某家已启用但描述符不可用（present:false）」的视图。
 * 用于验证：不可用的 CLI 仍然显示并标为不可用，而不是静默消失。
 */
function renderAbsent() {
  const { api } = loadClient()
  const comp = grabSettingsComponent(api)
  assert.ok(comp, 'settings.section component must register')

  const absentView = {
    fileName: 'cli-bridge-settings.json',
    updatedAt: 1,
    providers: {
      agy: { present: true, persisted: true, values: {}, secrets: {}, meta: { fields: [] }, diagnosis: '' },
      // 关键：ghost 已启用，但描述符不可用 → 必须显示为「不可用」
      ghost: { present: false }
    },
    scheduling: {
      enabled: ['agy', 'ghost'],
      priority: ['agy', 'ghost'],
      order: ['agy', 'ghost'],
      all: ['agy', 'ghost'],
      labels: { agy: 'AGY', ghost: 'GHOST' }
    }
  }

  const SEQ = [
    absentView,
    { agy: {} },
    {},
      null,
      false,
      false,  // saving（偏好自动保存状态）
      { ord: ['agy', 'ghost'], enabled: ['agy', 'ghost'] },
      'global'
  ]
  let idx = 0
  const realUseState = React.useState
  React.useState = function (init) {
    const v = idx < SEQ.length ? SEQ[idx] : init
    idx++
    return [v, function () {}]
  }
  React.useEffect = function () {}
  React.useCallback = function (fn) { return fn }
  React.useSyncExternalStore = function () { return '\u0000unknown' }
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true, writable: true })
  globalThis.fetch = () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(absentView) })

  try {
    idx = 0
    return renderToStaticMarkup(React.createElement(comp))
  } finally {
    React.useState = realUseState
  }
}

test('client.js factory 可执行，CSS 注入含 v2 结构类', { skip: SKIP }, () => {
  const { api, registered, styleTags } = loadClient()
  assert.equal(registered.id, '@luchenglong/cli-bridge', 'load id byte-identical (red line 4)')
  assert.equal(typeof api.apply, 'function', 'apply exported')
  assert.deepEqual(api.inject, ['slots'], 'inject contract intact')
  assert.equal(styleTags.length, 1, 'exactly one style tag injected')
  for (const cls of ['clbv-wrap', 'clbv-rail', 'clbv-item', 'clbv-matrix', 'clbv-rank']) {
    assert.ok(styleTags[0].includes(cls), 'CSS must define ' + cls)
  }
})

test('SettingsPanel 已加载态真渲染不抛错，且 v2 结构齐全', { skip: SKIP }, () => {
  const html = renderLoaded('agy')
  assert.ok(html.length > 500, 'renders a real tree, got ' + html.length)
  // 两栏骨架
  assert.ok(html.includes('clbv-wrap'), 'two-column shell')
  assert.ok(html.includes('clbv-rail'), 'left rail')
  // rail 行：每个 CLI 一行，含名次与启用态
  assert.ok(html.includes('AGY'), 'rail lists AGY')
  assert.ok(html.includes('OpenCode'), 'rail lists OpenCode')
  assert.ok(html.includes('#1'), 'rail shows priority rank')
  // 行为（0.3.2，用户明确要求）：rail **只列已启用的 CLI**；未勾选的不显示。
  // 但要区分两种「不显示」：
  //   ① 未启用（用户没勾）        → 按要求隐藏，Codex 在夹具里就是这种。
  //   ② 描述符不可用（没装/加载失败）→ 不是用户的选择，仍要显示并标不可用，
  //      否则会「莫名消失」、无法排查。见下方专门用例。
  assert.ok(!html.includes('Codex'), 'disabled CLIs are hidden from the rail')
  assert.ok(html.includes('AGY'), 'enabled CLIs remain visible')
  // 右栏：选中 provider 的偏好卡 + 三形态矩阵
  assert.ok(html.includes('备用模型'), 'selected provider fields rendered')
  assert.ok(html.includes('三形态生效面'), 'matrix card rendered')
  // 动作区
    // 「保存偏好」与「重载」按钮都已删除（2026-12-15）：偏好改为自动保存，
    // 切进设置本来就会自动拉取。这里改断言「自动保存」状态指示存在，
    // 它取代了按钮，让用户知道改动会自己存。
    assert.ok(!html.includes('保存偏好'), '手动保存按钮应已移除')
    assert.ok(!html.includes('>重载<'), '重载按钮应已移除')
    assert.ok(html.includes('自动保存'), 'autosave indicator rendered')
})

test('选中总设置时渲染调度卡而非 provider 卡，矩阵不出现', { skip: SKIP }, () => {
  const html = renderLoaded('global')
  assert.ok(html.includes('clbv-rail'), 'rail still present')
  assert.ok(html.includes('调度'), 'dispatch card rendered for global tab')
  assert.ok(!html.includes('三形态生效面'), 'matrix only for a selected provider')
  assert.ok(!html.includes('备用模型'), 'no provider fields on global tab')
})

test('rail 副标题只陈述已配置事实（不伪造运行状态）', { skip: SKIP }, () => {
  const html = renderLoaded('opencode')
  // opencode 配了 defaultModel → 副标题出现该模型名；没有绿点伪状态类
  assert.ok(html.includes('opencode-go/beam-contributor'), 'configured model shown in rail subtitle')
  assert.ok(!html.includes('clbv-dot-ok'), 'no fake status dot in the settings rail')
})

test('未勾选的 CLI 不在 rail 上显示（用户要求）', { skip: SKIP }, () => {
  // 用户明确要求：「我没勾选的就不显示」。
  // 夹具里 enabled = [agy, opencode]，所以 codex（在 all 里但未启用）必须不出现。
  const html = renderLoaded('global')
  assert.ok(!html.includes('Codex'), 'disabled CLI is not rendered in the rail')
  assert.ok(html.includes('AGY'), 'enabled CLI is rendered')
  assert.ok(html.includes('OpenCode'), 'enabled CLI is rendered')
})

  test('CLI 卡片总是显示全部家，未启用的也能直接点开启用', { skip: SKIP }, () => {
    // 调度卡（含它的「显示未启用的 N 家…」折叠入口）已移除，
    // 现在卡片网格是唯一的启用入口。
    //
    // 语义变化值得记一笔：调度卡当年折叠未启用项，是因为它是**唯一**入口 ——
    // 全藏起来用户就无处可点。卡片网格里这个矛盾不存在：每家一张卡，
    // 卡上就有启用开关，所以全部显示反而更好（一眼看到所有家及其状态）。
    const html = renderLoaded('global')
    assert.ok(!html.includes('显示未启用的'), '调度卡的折叠入口应已移除')
    // 卡片网格存在
    assert.ok(html.includes('clbs-cli-grid'), 'CLI 卡片网格应渲染')
  })

test('描述符不可用的 CLI 仍显示为「不可用」，不静默消失', { skip: SKIP }, () => {
  // 与「未启用」区分：不可用不是用户的选择，隐藏会让它莫名消失、无法排查。
  // 用一份 present:false 的视图单独验证。
  const html = renderAbsent()
  assert.ok(html.includes('clbv-item-absent'),
    'unavailable entries carry the absent modifier')
  assert.ok(html.includes('不可用') || html.includes('unavailable'),
    'unavailable state is stated, not implied by absence')
})

// ── 视觉验收回归（真浏览器截图时发现的两个真实缺陷）────────────────────────────

test('卡头标题不重复：titleSuffix 与 label 相同时只显示一次', { skip: SKIP }, () => {
  // 实测缺陷：agy 的 meta.titleSuffix 就是 "AGY"，旧代码无条件拼 " · " + suffix，
  // 渲染成「AGY · AGY」。真浏览器截图才看得见，正则闸门抓不到。
  const html = renderLoaded('agy')
  assert.ok(!html.includes('AGY · AGY'), 'must not render a duplicated provider label')
  assert.ok(html.includes('>AGY<'), 'plain label still rendered')
})

test('布局按真实容器宽度适配，而不是按设计稿的宽舞台', { skip: SKIP }, () => {
  // 真机事故：按 1000px 设计两栏，但 DSH 设置弹窗内容区实际只有约 590 CSS px
  // （--device-scale-factor=1.5 下量得），结果 rail 吃掉 36% 宽度、字段标签折三行。
  const { styleTags } = loadClient()
  const css = styleTags[0]
  // rail 必须是可换行的横向 chip 条（窄容器下不能竖向堆 8 行）。
  assert.match(css, /\.clbv-rail\{[^}]*flex-direction:row/, 'rail is a horizontal chip row')
  assert.match(css, /\.clbv-rail\{[^}]*flex-wrap:wrap/, 'rail chips wrap')
  // 字段必须单列（标签在上），不能是「130px 标签 + 细控件」的两列。
  assert.match(css, /\.clbs-grid\{[^}]*grid-template-columns:minmax\(0,1fr\)/, 'fields are single column')
  assert.match(css, /\.clbs-label\{[^}]*text-align:left/, 'labels left-aligned (not a right-aligned label column)')
  // 长说明默认截断，可展开。
  assert.match(css, /\.clbs-note\{[^}]*-webkit-line-clamp:1/, 'notes clamp to one line by default')
  assert.match(css, /\.clbs-note-open\{[^}]*line-clamp:unset/, 'notes expand on demand')
})

test('三形态矩阵默认折叠（设置面板一屏内要能看到保存按钮）', { skip: SKIP }, () => {
  const html = renderLoaded('agy')
  // 折叠态：只有可点击标题，没有表格行与说明。
  assert.ok(html.includes('三形态生效面'), 'matrix title still rendered')
  assert.ok(!html.includes('Agent Preset'), 'matrix body collapsed by default')
  assert.ok(html.includes('clbv-matrix-toggle'), 'title is a toggle')
})

test('配色全部走 DSH 主题变量（不硬编码深色，浅色主题才不破）', { skip: SKIP }, () => {
  const { styleTags } = loadClient()
  const css = styleTags[0]
  // v2 新增的类块里不得出现硬编码的深色底/白字。
  const v2Blocks = css.match(/\.clbv-[^{]*\{[^}]*\}/g) || []
  assert.ok(v2Blocks.length > 5, 'v2 blocks present, got ' + v2Blocks.length)
  for (const block of v2Blocks) {
    assert.ok(!/#0[0-9a-f]{2,5}\b/i.test(block) || /var\(--dsw-/.test(block),
      'v2 block must not hardcode a dark background: ' + block.slice(0, 80))
      assert.ok(!/color:\s*#fff\b/i.test(block) || /var\(--dsw-/.test(block),
        'v2 block must not hardcode white text: ' + block.slice(0, 80))
    }
  })

test('备用模型是多选下拉：渲染 checkbox 列表，值仍按逗号分隔字符串存取', { skip: SKIP }, () => {
  // 0.4.1：备用模型从「手输逗号分隔」改为「从拉取到的清单里勾选」。
  //
  // 设计取舍记录：不用原生 <select multiple>，因为 Windows 上它要求按住 Ctrl
  // 才能多选，用户经常误操作成单选。checkbox 列表更直观，也能直接看到已选几项。
  // 存储格式**不变**（仍是逗号分隔字符串），所以旧配置文件继续有效。
  const { styleTags } = loadClient()
  const css = styleTags[0]
  assert.ok(/\.clbs-ms\{/.test(css), 'multiselect container style present')
  assert.ok(/\.clbs-ms-row\{/.test(css), 'multiselect row style present')
  assert.ok(/\.clbs-ms-orphan\{/.test(css), 'orphan (selected-but-unknown) style present')
  // 配色仍走主题变量（浅色主题不破）
  const msBlocks = css.match(/\.clbs-ms[^{]*\{[^}]*\}/g) || []
  assert.ok(msBlocks.length > 0, 'multiselect blocks present')
  for (const block of msBlocks) {
    assert.ok(!/color:\s*#fff\b/i.test(block), 'multiselect must not hardcode white text: ' + block.slice(0, 60))
  }
})
