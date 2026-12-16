// tests/keystone/client-ui-surface.test.mjs — client.js（无框架 React 面）的静态红线。
//
// 历史事故（本次开发真实踩到）：一次 edit 因 old_string 不匹配而失败，后续步骤没复查，
// 渲染里引用的 dispatchToggle/dispMove/dispLabels 三个 handler 全部未定义 —— 面板一开
// 就 ReferenceError 白屏，而 node --check 只查语法查不出这种「用了没定义」的洞。
// 闸门：
//   1. client.js 必须过 node --check（语法）。
//   2. 渲染引用的每个标识符必须在文件里至少有一处 const/function 定义。
//   3. 调度卡必须有 _scheduling 提交与 view.scheduling 消费（后端契约两端对齐）。
//   4. 红线 4：__ModuleLoader__.load({ id }) 逐字不变（与 client-id.test 双保险）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SRC = readFileSync(join(ROOT, 'home-plugin', 'cli-bridge-indicator', 'lib', 'client.js'), 'utf8')

test('client.js 语法可过 node --check', () => {
  execFileSync(process.execPath, ['--check', join(ROOT, 'home-plugin', 'cli-bridge-indicator', 'lib', 'client.js')], { stdio: 'pipe' })
})

  test('渲染引用的标识符都有定义（防「用了没声明」白屏）', () => {
      // DispatchCard / dispMove 已随调度卡移除（2026-12-15）—— 卡片网格接管了
      // 启用与排序，那两个符号不再存在，留在这里会让本测试假失败。
      // save 已拆成 buildBody / flushSave / scheduleSave（偏好自动保存，按钮已删）。
      for (const sym of ['CliCards', 'MatrixCard', 'dispToggle', 'dispReorder', 'dispLabels', 'railSupported', 'subBits', 'ProviderSettingsCard', 'SettingsPanel', 'Indicator', 'adopt', 'reload', 'buildBody', 'flushSave', 'scheduleSave', 'setDisp', 'tab', 'setTab', 'tabs', 'activeMeta', 'activeOn', 'rankOf', 'orderedMeta', 'fresh', 'providerMetas', 'PRESET_ID_OF', 'FALLBACK_LABEL']) {
        const declared = new RegExp('(^|\\s)(function|const|let|var)\\s+' + sym + '\\b', 'm').test(SRC)
        assert.ok(declared, sym + ' must be declared in client.js')
      }
  })

test('调度卡两端契约：提交 _scheduling，消费 view.scheduling（enabled/priority/all/labels）', () => {
    assert.match(SRC, /body\._scheduling\s*=\s*\{\s*enabled:/, 'buildBody posts enabled first (array order = priority)')
    assert.match(SRC, /priority:\s*od\.slice\(\)/, 'buildBody posts full ord as priority')
  assert.match(SRC, /v\.scheduling/, 'adopt() reads scheduling from view')
  assert.match(SRC, /sc\.enabled/, 'adopt() consumes scheduling.enabled')
  assert.match(SRC, /sc\.priority/, 'adopt() consumes scheduling.priority')
  assert.match(SRC, /sc\.all/, 'adopt() consumes scheduling.all (extensible provider list)')
  assert.match(SRC, /view\.scheduling\.labels/, 'dispatch card labels come from backend view (not hardcoded)')
})

test('过渡窗口护栏：宿主无 scheduling 视图时卡片禁用且不提交 _scheduling', () => {
  // 新 client.js 会先于宿主热加载到浏览器；旧宿主静默丢 _scheduling → 必须禁用交互 +
  // 跳过提交 + 红字提示，绝不「假成功」。
    assert.match(SRC, /const schedSupported = !!\(view && view\.scheduling\)/, 'buildBody probes host capability')
    assert.match(SRC, /if \(schedSupported\) body\._scheduling =/, 'POST omits _scheduling for old host')
    // 调度卡已移除，能力标志现在传给卡片网格（CliCards）。
    // 护栏本身仍必须存在：旧宿主不支持调度时，启用开关要禁用并说明原因。
    assert.match(SRC, /supported: !!\(view && view\.scheduling\)/, 'CliCards receives capability flag')
    assert.match(SRC, /const supported = props\.supported !== false/, 'card defaults to supported when prop absent')
    assert.match(SRC, /disabled: !props\.onToggle \|\| !supported/, 'checkbox disabled without host support')
    // 自动保存没有「半成功」这回事：要么整表写入成功，要么报错。
    // 断言它确实区分了成功与失败两种消息（不静默吞掉失败）。
    assert.match(SRC, /setMsg\(\{ kind: "ok", text: "已自动保存" \}\)/, 'autosave reports success')
    assert.match(SRC, /setMsg\(\{ kind: "err", text: "自动保存失败："/, 'autosave reports failure loudly')
  })

test('红线 4：load id 逐字不动（scoped 包名）', () => {
  assert.ok(SRC.includes('window.__ModuleLoader__.load({'), 'loader call shape intact')
  assert.ok(SRC.includes('id: "@luchenglong/cli-bridge"'), 'load id byte-identical')
})

  test('0.11.0：只留一盏灯，标签 = 当前调用的 CLI 名，stale 项目不点亮', () => {
    // 0.2.1 的 bug（stale 项目让灯永亮）在单灯形态下仍然要防：
    // 选灯时只认 !p.stale 的项目。
    assert.match(SRC, /\.filter\(function \(p\) \{ return !p\.stale; \}\)/, 'candidate projects exclude stale ones')
    // 单灯：只有一个 clb-ind 实例（不再是每 project/每 provider 一个）。
    assert.match(SRC, /const light = react\.createElement\("div", \{\s*className: "clb-ind"/, 'exactly one light element is built')
    assert.doesNotMatch(SRC, /pills\.push/, 'per-provider pill list removed (one light only)')
    // 标签用当前调用的家名（「调用什么的时候显示什么的名字」）。
    assert.match(SRC, /let label = cur\.label/, 'label comes from the active call provider')
    assert.match(SRC, /cur\.label \+ " · " \+ String\(p0\.current\.tool\)/, 'running light also shows the current tool')
    // 点开只讲这一次调用：弹窗收的是单个 cur，而不是全量 snapshot。
    assert.match(SRC, /react\.createElement\(Popup, \{ cur: cur, now: Date\.now\(\)/, 'popup receives only the current call')
    assert.doesNotMatch(SRC, /function Popup\(props\) \{\s*const s = props\.s/, 'popup no longer takes the whole snapshot')
    // 不保留历史：弹窗不再渲染「最近步骤」这种跨次流水。只看**代码行**：
    // 注释里说明这件事不该被判成违规（踩过一次：注释命中导致假失败）。
    const code = SRC.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n')
    assert.doesNotMatch(code, /最近步骤/, 'no history section in the popup')
  })

test('v2 rail 布局：点 chip 切换，页面不长', () => {
  // 0.2.2 的横向标签页在 v2 里被 rail 取代：rail 一栏同时承担「切换 CLI / 勾选启停 /
  // 优先级名次」三件事。**不变式不变**：详情区恒只渲染一张卡，页长不随 provider 数量
  // 增长；扩展 = rail 多一个 chip。
  //
  // 布局形态按**真实容器**定：DSH 设置弹窗内容区约 590 CSS px，rail 必须是可换行的
  // 横向 chip 条；若做成竖向列表会白占 8 行高度（真机截图确认）。
  assert.match(SRC, /clbv-wrap/, 'rail + detail shell rendered')
  assert.match(SRC, /\.clbv-wrap\{display:flex;flex-direction:column/, 'shell stacks rail above detail')
  assert.match(SRC, /\.clbv-rail\{display:flex;flex-direction:row/, 'rail is a horizontal chip row')
  assert.match(SRC, /\.clbv-rail\{[^}]*flex-wrap:wrap/, 'chips wrap instead of overflowing')
  // hook 顺序红线：tab 状态必须与其它 hook 一起声明，且在 `if (!view)` 早期 return 之前，
  // 否则 view 加载瞬间 hook 数量变化 → React 崩面板。
  const hookPos = SRC.indexOf('react.useState("global")')
  const earlyReturn = SRC.indexOf('if (!view) {')
  assert.ok(hookPos > 0, 'tab state declared')
  assert.ok(earlyReturn > 0 && hookPos < earlyReturn, 'tab hook before early return')
  assert.match(SRC, /tab === "global"/, 'global row shows only the dispatch card')
  // rail 行必须在切换前就能看出「启用与否」和「优先级名次」——这是相对旧标签页的净增益。
  assert.match(SRC, /clbv-item-on|clbv-item-off/, 'rail row reflects enabled state')
  assert.match(SRC, /clbv-rank/, 'rail chip shows priority rank')
  assert.match(SRC, /e\.stopPropagation\(\); if \(railSupported\) dispToggle/, 'checkbox toggles without switching the pane')
  assert.match(SRC, /activeMeta \? react\.createElement\(ProviderSettingsCard/, 'selected provider renders a single card')
  assert.doesNotMatch(SRC, /clbs-cards/, 'vertical grid stacking removed (page length must not grow per provider)')
})

test('v2 三形态生效面矩阵：把「改了没生效」画在界面上', () => {
  assert.match(SRC, /function MatrixCard/, 'matrix card declared')
  assert.match(SRC, /clbv-matrix/, 'matrix table class present')
  assert.match(SRC, /Agent Preset/, 'preset form row')
  assert.match(SRC, /动态宿主|Dynamic host/, 'dynamic host form row')
  assert.match(SRC, /MCP server/, 'mcp form row')
  assert.match(SRC, /activeMeta \? react\.createElement\(MatrixCard/, 'matrix only renders for a selected provider')
})

test('v2 rail 副标题只陈述已配置事实，不伪造运行状态', () => {
  // 实时灯在标题栏；设置页里画假绿点会与真实状态冲突（历史事故：陈旧状态把灯画错颜色）。
  assert.doesNotMatch(SRC, /clbv-dot-ok[\s\S]{0,200}subBits/, 'rail subtitle must not inject a fake status dot')
  assert.match(SRC, /subBits\.push\(String\(fm\.defaultModel\)\)/, 'subtitle shows the configured model')
  assert.match(SRC, /fm\.backupModels/, 'subtitle counts configured backup models')
})

test('CLI 卡头状态 chip 保留（与调度视图同源派生）', () => {
  assert.match(SRC, /clbs-chip clbs-chip-on/, 'enabled chip')
  assert.match(SRC, /clbs-chip clbs-chip-off/, 'disabled chip')
  assert.match(SRC, /clbs-chip clbs-chip-rank/, 'priority rank chip')
  assert.match(SRC, /on: activeOn, rank: rankOf\[activeMeta\.id\]/, 'card receives scheduling-derived flags')
})
