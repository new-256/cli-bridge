// tests/scaffold/provider-kit.test.mjs — 声明式脚手架的行为契约。
//
// 这个 kit 的价值是「用声明替代 400 行样板」。它最大的风险不是少写功能，
// 而是**悄悄生成一个看起来能用、实际缺字段的 provider** —— 那会让每一家
// 用 kit 接入的 CLI 都带着同一个隐藏缺陷。所以这里的断言集中在：
//   1. 缺必填声明必须抛错（不生成半成品）
//   2. schema 合并冲突必须抛错（不静默覆盖）
//   3. 生成的描述符字段完整（28 字段契约不因 kit 而缩水）
//   4. buildRegistry 不允许重复 id（单一 id 轴红线）
import test from 'node:test'
import assert from 'node:assert/strict'
import { defineProvider, buildRegistry, SCHEMA_BASE } from '../../providers/_scaffold/provider-kit.mjs'

/** 一个最小可用的 provider 声明，测试里按需覆盖字段。 */
function minimalSpec(over) {
  return Object.assign({
    id: 'demo',
    label: 'DEMO',
    presetId: 'demo-first',
    exeName: 'demo',
    buildArgv: (prefix, args) => ({ argv: [].concat(prefix, ['run', args.prompt]), mode: 'auto', timeoutSec: 60 }),
    parseJson: (raw) => JSON.parse(raw),
    buildResult: (p) => ({ status: 'ok', text: String(p && p.text || '') })
  }, over || {})
}

test('缺必填声明时抛错，不生成半成品 provider', () => {
  for (const k of ['id', 'label', 'presetId', 'exeName', 'buildArgv', 'parseJson', 'buildResult']) {
    const spec = minimalSpec()
    delete spec[k]
    assert.throws(() => defineProvider(spec), new RegExp(k),
      '缺少 ' + k + ' 时必须抛错并点名该字段')
  }
})

test('buildArgv/parseJson/buildResult 必须真的是函数（不是「有个字段」就算）', () => {
  for (const k of ['buildArgv', 'parseJson', 'buildResult']) {
    const spec = minimalSpec()
    spec[k] = 'not a function'
    assert.throws(() => defineProvider(spec), /必须是函数/)
  }
})

test('生成的描述符字段完整（28 字段契约不因 kit 缩水）', () => {
  const d = defineProvider(minimalSpec())
  const REQUIRED = [
    'id', 'label', 'presetId', 'defaultBackend', 'defaultMode', 'exeName', 'binEnvVars',
    'unavailableStatus', 'backends', 'normalizeBackend', 'resolveBackend',
    'buildArgv', 'parseJson', 'buildResult', 'foldStreamEvent',
    'isTransientCliError', 'failureHint', 'isSuccessStatus', 'listModels',
    'tools', 'extraTools', 'settings', 'mcp',
    'runToolLogic', 'continueToolLogic', 'statusToolLogic', 'attach'
  ]
  for (const k of REQUIRED) {
    assert.ok(k in d, '描述符必须包含字段 ' + k)
  }
  // 工具名必须是 <id>_run/_continue/_status（对外语义 verbatim）
  assert.equal(d.tools.run.name, 'demo_run')
  assert.equal(d.tools.continue.name, 'demo_continue')
  assert.equal(d.tools.status.name, 'demo_status')
})

test('schema 合并：公共参数 + 该家增量，且 required 只有 prompt', () => {
  const d = defineProvider(minimalSpec({
    runExtraProps: { effort: { type: 'string', description: 'reasoning effort' } }
  }))
  const props = d.tools.run.inputSchema.properties
  // 公共部分都在
  for (const k of Object.keys(SCHEMA_BASE.run)) {
    assert.ok(k in props, '公共参数 ' + k + ' 必须保留')
  }
  // 增量也在
  assert.ok('effort' in props, '该家特有参数必须合并进来')
  assert.deepEqual(d.tools.run.inputSchema.required, ['prompt'])
  assert.equal(d.tools.run.inputSchema.additionalProperties, false)
})

test('schema 合并冲突必须抛错，不静默覆盖公共参数', () => {
  // 有人想在 provider 里把 prompt 改成别的类型 —— 必须响亮失败，
  // 否则公共契约被某一家悄悄改掉，调用方按公共契约写的代码就崩了。
  assert.throws(
    () => defineProvider(minimalSpec({
      runExtraProps: { prompt: { type: 'integer' } }
    })),
    /与公共参数同名/
  )
})

test('未声明的可选钩子给安全默认值（不是 undefined）', () => {
  const d = defineProvider(minimalSpec())
  // 调用方不应到处判空：这些默认值让「没实现」表现为「安全的空行为」
  assert.equal(typeof d.isTransientCliError, 'function')
  assert.equal(d.isTransientCliError(new Error('x')), false)
  assert.equal(typeof d.failureHint, 'function')
  assert.equal(d.failureHint(new Error('x')), '')
  assert.equal(typeof d.isSuccessStatus, 'function')
  assert.equal(d.isSuccessStatus('ok'), true)
  assert.equal(d.isSuccessStatus('failed'), false)
  // 后端概念：单后端 provider 给 null
  assert.equal(d.backends(), null)
  assert.equal(d.normalizeBackend(), null)
  assert.equal(d.resolveBackend(), null)
  // 未声明 mcp 时是明确的 none，不是 undefined
  assert.deepEqual(d.mcp, { kind: 'none' })
})

test('extraTools 默认必须是数组（宿主接线按 for...of 消费）', () => {
  // 真机事故：kit 最初把 extraTools 默认成 {}，而宿主接线写的是
  // `for (const et of provider.extraTools)`，于是抛 "object is not iterable"。
  // 这类「默认值与消费方式不匹配」的缺陷只在宿主接线时才暴露，必须钉死。
  const d = defineProvider(minimalSpec())
  assert.ok(Array.isArray(d.extraTools), 'extraTools 默认必须是数组')
  assert.equal(d.extraTools.length, 0)
  // 必须可迭代（这就是宿主接线的真实用法）
  assert.doesNotThrow(() => { for (const _ of d.extraTools) { void _ } })
})

test('显式声明 extraTools 时原样保留', () => {
  const extra = [{ name: 'demo_models', description: 'list models', inputSchema: { type: 'object' } }]
  const d = defineProvider(minimalSpec({ extraTools: extra }))
  assert.equal(d.extraTools.length, 1)
  assert.equal(d.extraTools[0].name, 'demo_models')
})

test('transports 原样透传（ACP 声明不能被 kit 吞掉）', () => {
  const acp = { acp: { argv: ['--acp'], protocol: 'acp-json-rpc', verified: '2026-12-14' } }
  const d = defineProvider(minimalSpec({ transports: acp }))
  assert.deepEqual(d.transports, acp)
})

test('deps 透传给各钩子（宿主注入能力不丢失）', () => {
  let seen = null
  const d = defineProvider(minimalSpec({
    buildResult: (p, ctx, deps) => { seen = deps; return { status: 'ok', text: '' } }
  }), { marker: 'injected' })
  d.buildResult({}, {})
  assert.equal(seen.marker, 'injected', 'deps 必须透传到 buildResult')
})

test('buildRegistry：生成 ids/dirs/defs，presetDir 默认 <id>-first', () => {
  const f = () => ({})
  const r = buildRegistry([
    { id: 'a', factory: f },
    { id: 'b', factory: f, presetDir: 'b-custom' }
  ])
  assert.deepEqual(r.ids, ['a', 'b'])
  assert.equal(r.dirs.a, 'a-first', '默认目录名是 <id>-first')
  assert.equal(r.dirs.b, 'b-custom', '显式 presetDir 优先')
  assert.equal(r.defs.a, f)
})

test('buildRegistry：重复 id 必须抛错（单一 id 轴红线）', () => {
  const f = () => ({})
  assert.throws(() => buildRegistry([
    { id: 'dup', factory: f },
    { id: 'dup', factory: f }
  ]), /重复的 provider id/)
})

test('buildRegistry：缺 id 或缺 factory 必须抛错', () => {
  assert.throws(() => buildRegistry([{ factory: () => ({}) }]), /必须有 id/)
  assert.throws(() => buildRegistry([{ id: 'x' }]), /缺少 factory/)
})
