// tests/minimax/descriptor.test.mjs — minimax（MiniMax Code / mcode）描述符契约测试。
//
// 全部断言基于**实测事实**（mcode 0.7.9，Windows）：
//   • 无头执行是 `mcode exec --output-format json <prompt>`，prompt 是最后的**位置参数**；
//   • `--permission` 只接受 smart|full|off（ask 在无头下被 CLI 拒绝，桥绝不发它）；
//   • `--session` 与 `--continue` 互斥；`--resume` 只是 --session 的兼容别名；
//   • 退出码语义：0 成功 / 2 参数 / 3 配置 / 4 失败 / 6 超时 / 7 限流 / 130 取消；
//   • stdout 是**一条** ExecResult JSON（不是 NDJSON 流），status 字段与退出码双判据；
//   • `mcode provider list --json` 用 providerId/modelId 命名（不是 id/model）；
//   • Windows 上 npm 只给 .cmd 垫片，Node 拒绝直接 spawn → 必须改写成 [node, cli.js]。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

import defineProvider from '../../providers/minimax.mjs'
import {
  minimaxParseModelList, minimaxNormalizeBackupModels, minimaxBackupModelCount,
  minimaxExeCandidates, minimaxResolveExePrefix, minimaxCliEntryFromShim,
  minimaxCachedModels, minimaxRememberModels, minimaxResetModelCache
} from '../../providers/minimax-cli.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const mk = (env) => defineProvider({ env: env || {} })

// ── 注册表 / 预设接线 ────────────────────────────────────────────────────────
test('进注册表：minimax 在单一 id 轴中，且既有顺序不变', async () => {
  const reg = await import('../../providers/registry.mjs')
  assert.ok(reg.PROVIDER_IDS.includes('minimax'))
  assert.deepEqual(reg.PROVIDER_IDS.slice(0, 6), ['agy', 'codebuddy', 'mimo', 'opencode', 'claude', 'codex'])
  // 意图是「新 provider 一律追加在末尾、既有顺序永不重排」，而不是「最后一家必须是
  // minimax」—— 后者每加一家就要改一次断言，且改法容易变成掩盖真实的重排回归。
  // 这里改为断言 minimax 的位置固定在第 7（下标 6），后续 provider 只能排在它之后。
  assert.equal(reg.PROVIDER_IDS.indexOf('minimax'), 6, 'minimax 位置固定在既有顺序之后')
  assert.ok(reg.PROVIDER_IDS.length >= 7, 'registry 至少含七家')
  assert.equal(reg.PRESET_DIRS.minimax, 'minimax-first')
  assert.equal(reg.createProvider('minimax', { env: {} }).id, 'minimax')
})

test('预设单源：minimax-first 存在，id/桥接行与 exports 子路径一致', async () => {
  const mod = await import('../../preset/minimax-first/plugin-list.mjs')
  assert.equal(mod.meta.id, 'minimax-first')
  assert.ok(mod.meta.description.includes('minimax_run'))
  assert.ok(mod.meta.description.includes('MiniMax'))
  const rows = mod.buildPlugins({ bridgeName: '@luchenglong/cli-bridge/preset-minimax' })
  const bridge = rows[rows.length - 1]
  assert.equal(bridge.id, 'cli-bridge-minimax')
  assert.equal(bridge.name, '@luchenglong/cli-bridge/preset-minimax')
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./preset-minimax'], './preset/minimax-first/cli-bridge.mjs')
  assert.equal(pkg.exports['./providers/minimax'], './providers/minimax.mjs')
})

// ── argv 契约 ────────────────────────────────────────────────────────────────
test('buildArgv：exec + json + permission + prompt 结尾位置参数', () => {
  const p = mk()
  const b = p.buildArgv(['mcode'], { prompt: 'do it' }, {})
  assert.equal(b.argv[0], 'mcode')
  assert.equal(b.argv[1], 'exec')
  const i = b.argv.indexOf('--output-format')
  assert.ok(i > 0)
  assert.equal(b.argv[i + 1], 'json')
  assert.ok(b.argv.includes('--permission'), 'permission is always explicit (never blocks on a prompt)')
  assert.equal(b.argv[b.argv.length - 1], 'do it', 'prompt must be the trailing positional')
})

test('buildArgv：permission 只发 smart|full|off，默认 full，绝不发 ask', () => {
  const p = mk()
  for (const v of ['smart', 'full', 'off']) {
    const b = p.buildArgv(['mcode'], { prompt: 'x', permission: v }, {})
    assert.equal(b.argv[b.argv.indexOf('--permission') + 1], v)
  }
  // 非法值回落默认 full
  const bad = p.buildArgv(['mcode'], { prompt: 'x', permission: 'ask' }, {})
  assert.equal(bad.argv[bad.argv.indexOf('--permission') + 1], 'full', 'ask is rejected by the CLI in headless mode')
  assert.ok(!bad.argv.includes('ask'))
  // 无参数 → 设置默认 full
  assert.equal(p.buildArgv(['mcode'], { prompt: 'x' }, {}).argv.includes('full'), true)
})

test('buildArgv：model 优先级 = 调用参数 > 设置 defaultModel > 不传', () => {
  let panel = ''
  const p = defineProvider({
    env: {},
    readSettings: () => ({ partition: { defaultModel: panel } })
  })
  assert.ok(!p.buildArgv(['mcode'], { prompt: 'x' }, {}).argv.includes('--model'), 'no --model when nothing configured')
  panel = 'from-settings'
  const fromSettings = p.buildArgv(['mcode'], { prompt: 'x' }, {})
  assert.equal(fromSettings.argv[fromSettings.argv.indexOf('--model') + 1], 'from-settings')
  const fromArg = p.buildArgv(['mcode'], { prompt: 'x', model: 'from-arg' }, {})
  assert.equal(fromArg.argv[fromArg.argv.indexOf('--model') + 1], 'from-arg', 'explicit arg wins')
})

test('buildArgv：effort / promptMode / maxSteps / cwd 只在合法时落地', () => {
  const p = mk()
  const b = p.buildArgv(['mcode'], { prompt: 'x', effort: 'high', promptMode: 'coding', maxSteps: 7, cwd: 'C:/w' }, {})
  assert.equal(b.argv[b.argv.indexOf('--effort') + 1], 'high')
  assert.equal(b.argv[b.argv.indexOf('--prompt-mode') + 1], 'coding')
  assert.equal(b.argv[b.argv.indexOf('--max-steps') + 1], '7')
  assert.equal(b.argv[b.argv.indexOf('--cwd') + 1], 'C:/w')
  // 非法值一律不落地（不把脏值透传给 CLI）
  const bad = p.buildArgv(['mcode'], { prompt: 'x', effort: 'ultra', promptMode: 'nope', maxSteps: -1 }, {})
  assert.ok(!bad.argv.includes('--effort'))
  assert.ok(!bad.argv.includes('--prompt-mode'))
  assert.ok(!bad.argv.includes('--max-steps'))
})

test('buildArgv：sessionId 与 continueLatest 互斥（各自映射到 --session / --continue）', () => {
  const p = mk()
  const a = p.buildArgv(['mcode'], { prompt: 'x', sessionId: 'sid-1' }, {})
  assert.equal(a.argv[a.argv.indexOf('--session') + 1], 'sid-1')
  assert.ok(!a.argv.includes('--continue'))
  const b = p.buildArgv(['mcode'], { prompt: 'x', continueLatest: true }, {})
  assert.ok(b.argv.includes('--continue'))
  assert.ok(!b.argv.includes('--session'))
})

test('buildArgv：timeoutSec 夹取 10..3600，并同步成 --timeout <n>s', () => {
  const p = mk()
  const low = p.buildArgv(['mcode'], { prompt: 'x', timeoutSec: 1 }, {})
  assert.equal(low.timeoutSec, 10)
  assert.equal(low.argv[low.argv.indexOf('--timeout') + 1], '10s')
  const high = p.buildArgv(['mcode'], { prompt: 'x', timeoutSec: 99999 }, {})
  assert.equal(high.timeoutSec, 3600)
  assert.equal(high.argv[high.argv.indexOf('--timeout') + 1], '3600s')
  assert.equal(p.buildArgv(['mcode'], { prompt: 'x' }, {}).timeoutSec, 600)
})

// ── 解析与结果判定 ───────────────────────────────────────────────────────────
test('parseJson：取带 status 的那一条 ExecResult，容忍前后杂日志', () => {
  const p = mk()
  const line1 = JSON.stringify({ type: 'exec.result', status: 'succeeded', output: 'A' })
  assert.equal(p.parseJson('log line\n' + line1 + '\ntrailing').status, 'succeeded')
  // 整串 JSON
  assert.equal(p.parseJson(JSON.stringify({ status: 'failed' })).status, 'failed')
  // 纯文本 → null（绝不假造）
  assert.equal(p.parseJson('not json at all'), null)
  assert.equal(p.parseJson(''), null)
})

test('buildResult：成功要求 status=succeeded 且 exitCode=0（双判据）', () => {
  const p = mk()
  const ok = p.buildResult({ status: 'succeeded', output: 'X', sessionId: 's1', usage: { totalTokens: 9 }, durationMs: 1500 }, { exitCode: 0 }, 'auto', '', '')
  assert.equal(ok.ok, true)
  assert.equal(ok.status, 'SUCCESS')
  assert.equal(ok.sessionId, 's1')
  assert.equal(ok.totalTokens, 9)
  assert.equal(ok.durationSeconds, 1.5)
  // status 说成功但退出码非 0 → 不能当成功
  const lying = p.buildResult({ status: 'succeeded', output: 'X' }, { exitCode: 4 }, 'auto', '', '')
  assert.equal(lying.ok, false)
})

test('buildResult：退出码→状态映射（超时/限流/取消/参数/配置/失败）', () => {
  const p = mk()
  const cases = [
    [{ status: 'timeout' }, 6, 'HUNG_TIMEOUT'],
    [{ status: 'limit_exceeded' }, 7, 'LIMIT_EXCEEDED'],
    [{ status: 'cancelled' }, 130, 'ABORTED'],
    [{ status: 'failed' }, 2, 'BAD_ARGS'],
    [{ status: 'failed' }, 3, 'CONFIG_ERROR'],
    [{ status: 'failed' }, 4, 'FAILED']
  ]
  for (const [parsed, exitCode, want] of cases) {
    assert.equal(p.buildResult(parsed, { exitCode }, 'auto', '', '').status, want, 'exit ' + exitCode)
  }
})

test('buildResult：没有 JSON 时按退出码诚实分类，绝不假造成功', () => {
  const p = mk()
  assert.equal(p.buildResult(null, { exitCode: 0 }, 'auto', '', 'garbage').status, 'PARSE_ERROR')
  assert.equal(p.buildResult(null, { exitCode: 130 }, 'auto', '', '').status, 'ABORTED')
  assert.equal(p.buildResult(null, { exitCode: 1 }, 'auto', '', '').status, 'CLI_ERROR')
})

test('isLimited：额度/积分/限流文案命中；成功与普通错误不命中', () => {
  const p = mk()
  assert.equal(p.isLimited({ ok: false, stderr: 'quota exceeded' }), true)
  assert.equal(p.isLimited({ ok: false, stderr: '积分不足' }), true)
  assert.equal(p.isLimited({ ok: false, status: 'LIMIT_EXCEEDED' }), true)
  assert.equal(p.isLimited({ ok: true }), false)
  assert.equal(p.isLimited({ ok: false, stderr: 'syntax error in file' }), false)
})

test('failureHint：未安装/未登录/额度/超时/模型各有可行动指引', () => {
  const p = mk()
  assert.match(p.failureHint({ status: 'MINIMAX_UNAVAILABLE', stderr: 'MINIMAX_UNAVAILABLE' }), /npm i -g/)
  assert.match(p.failureHint({ status: 'FAILED', stderr: 'not logged in' }), /mcode login/)
  assert.match(p.failureHint({ status: 'LIMIT_EXCEEDED', stderr: 'quota' }), /额度/)
  assert.match(p.failureHint({ status: 'HUNG_TIMEOUT', stderr: 'timeout' }), /timeoutSec/)
  assert.match(p.failureHint({ status: 'FAILED', stderr: 'model not found' }), /minimax_models/)
})

// ── 模型清单解析（用真实输出形态）────────────────────────────────────────────
test('parseModelList：真实 provider list 形态（providerId/modelId，激活面可能为空）', () => {
  const real = JSON.stringify({
    minimaxModelSource: 'token_plan',
    providers: [
      { providerId: 'minimax_oauth', kind: 'minimax-oauth', active: true, models: [] },
      {
        providerId: 'custom_provider:9router', kind: 'custom', active: false,
        models: [
          { modelId: 'cbcn/glm-5.2', displayName: 'cbcn/glm-5.2', contextLimit: 1000000 },
          { modelId: 'mm/MiniMax-M3.1-Flash', displayName: 'mm/MiniMax-M3.1-Flash', contextLimit: 512000 }
        ]
      }
    ]
  })
  const r = minimaxParseModelList(real)
  assert.equal(r.ok, true)
  assert.deepEqual(r.models.map((m) => m.id), ['cbcn/glm-5.2', 'mm/MiniMax-M3.1-Flash'])
  assert.equal(r.models[0].providerId, 'custom_provider:9router')
  assert.equal(r.models[0].contextLimit, 1000000)
})

test('parseModelList：容忍顶层数组/字符串模型/前后日志；空与畸形一律 ok:false', () => {
  assert.deepEqual(minimaxParseModelList('[{"id":"a"},{"id":"b"}]').models.map((m) => m.id), ['a', 'b'])
  assert.deepEqual(minimaxParseModelList('{"models":["x","y"]}').models.map((m) => m.id), ['x', 'y'])
  const noisy = 'some log\n{"providers":[{"providerId":"p","models":["m1"]}]}\nbye'
  assert.deepEqual(minimaxParseModelList(noisy).models.map((m) => m.id), ['m1'])
  assert.equal(minimaxParseModelList('').ok, false)
  assert.equal(minimaxParseModelList('no json').ok, false)
  // JSON 合法但没有模型 → 失败（绝不把空清单当成功）
  assert.equal(minimaxParseModelList('{"providers":[]}').ok, false)
  assert.equal(minimaxParseModelList('{"providers":[{"providerId":"x","models":[]}]}').ok, false)
})

test('模型缓存：只读快照，remember 后可命中，reset 清空', () => {
  minimaxResetModelCache()
  assert.deepEqual(minimaxCachedModels(), [])
  minimaxRememberModels([{ id: 'a' }])
  assert.deepEqual(minimaxCachedModels().map((m) => m.id), ['a'])
  // 返回副本：外部改动不影响缓存
  const snap = minimaxCachedModels()
  snap.push({ id: 'b' })
  assert.equal(minimaxCachedModels().length, 1)
  minimaxResetModelCache()
})

// ── 设置分区（含备用模型）────────────────────────────────────────────────────
test('settings：keys/defaults/normalize（含 backupModels 与 permission 枚举）', () => {
  const p = mk()
  assert.deepEqual(p.settings.keys, ['binPath', 'defaultModel', 'permission', 'backupModels'])
  assert.deepEqual(p.settings.defaults(), { binPath: '', defaultModel: '', permission: 'full', backupModels: '' })
  assert.deepEqual(
    p.settings.normalize({ binPath: ' C:/m.cmd ', defaultModel: ' mm/x ', permission: 'smart', junk: 1 }),
    { binPath: 'C:/m.cmd', defaultModel: 'mm/x', permission: 'smart', backupModels: '' }
  )
  // 非法 permission 回落 full
  assert.equal(p.settings.normalize({ permission: 'ask' }).permission, 'full')
  assert.equal(p.settings.normalize(null).permission, 'full')
})

test('backupModels：手动备选清单归一（分隔符/去重/保序），诊断报条数', () => {
  assert.equal(minimaxNormalizeBackupModels(' a , b,, a '), 'a,b')
  assert.equal(minimaxNormalizeBackupModels('x;y\nx'), 'x,y')
  assert.equal(minimaxNormalizeBackupModels(['p', 'q', 'p']), 'p,q')
  assert.equal(minimaxNormalizeBackupModels(null), '')
  assert.equal(minimaxBackupModelCount('a,b'), 2)
  assert.equal(minimaxBackupModelCount(''), 0)
  const p = mk()
  assert.match(p.settings.diagnose({ backupModels: 'a,b' }), /backup=2\(手动可选，不自动切换\)/)
  // 关键红线：备用模型绝不影响 argv（不自动切换）
  const b = p.buildArgv(['mcode'], { prompt: 'x' }, { settings: { backupModels: 'a,b' } })
  assert.ok(!b.argv.some((v) => v === 'a' || v === 'b'), 'backup models must never be injected into argv')
})

  test('settings.meta：四字段，defaultModel 只读缓存（不探测），backupModels 是多选下拉', () => {
  minimaxResetModelCache()
  const p = mk()
  const meta = p.settings.meta()
  assert.deepEqual(meta.fields.map((f) => f.key), ['binPath', 'defaultModel', 'permission', 'backupModels'])
  const model = meta.fields.find((f) => f.key === 'defaultModel')
  assert.deepEqual(model.options, [], 'meta() must not probe (contract §3.2)')
  assert.deepEqual(model.refresh, { label: '拉取可用模型' })
    const backup = meta.fields.find((f) => f.key === 'backupModels')
    // 0.4.1：备用模型改为多选下拉（从「拉取可用模型」的清单里勾选），
    // 不再要求用户手输逗号分隔的 id —— 那样用户既不知道有哪些可选，也容易打错。
    assert.equal(backup.type, 'multiselect')
    assert.ok(backup.refresh, 'backupModels 需要自己的拉取入口')
  assert.match(String(backup.note), /手动/)
  const perm = meta.fields.find((f) => f.key === 'permission')
  assert.deepEqual(perm.options.map((o) => o.value), ['full', 'smart', 'off'], 'ask is not offered (headless rejects it)')
})

// ── Windows .cmd 垫片（实测踩到的真缺陷）─────────────────────────────────────
test('exeCandidates：裸名 mcode 在前，绝不硬编码桌面版内部的假想 exe', () => {
  const list = minimaxExeCandidates({ APPDATA: 'C:\\A', LOCALAPPDATA: 'C:\\L' })
  assert.equal(list[0], 'mcode')
  assert.ok(list.includes('C:\\A\\npm\\mcode.cmd'))
  assert.ok(!list.some((p) => /resources\\resources\\mcode-tools\\mcode\.exe$/.test(p)), 'no invented desktop exe path')
})

test('resolveExePrefix：.js 经 node 包装；.cmd 垫片被改写成 [node, cli.js]（绕开 EINVAL）', () => {
  const dir = join(tmpdir(), 'clb-minimax-shim-' + process.pid)
  try {
    mkdirSync(join(dir, 'node_modules', '@minimax-ai', 'code'), { recursive: true })
    const entry = join(dir, 'node_modules', '@minimax-ai', 'code', 'cli.js')
    writeFileSync(entry, '#!/usr/bin/env node\n', 'utf8')
    const shim = join(dir, 'mcode.cmd')
    writeFileSync(shim, '@ECHO off\n', 'utf8')

    // 垫片 → 入口 JS（两次调用都应是 2 项，首项是 node 可执行）
    const fromShim = minimaxCliEntryFromShim(shim)
    assert.equal(fromShim, entry, 'shim resolves to its package entry JS')
    const prefix = minimaxResolveExePrefix({}, shim)
    assert.equal(prefix.length, 2)
    assert.equal(prefix[1], entry)
    assert.ok(!/\.cmd$/i.test(prefix[0]), 'first element must not be a .cmd shim')

    // 推断不出入口时退回原样（由调用方给可行动错误，而不是静默失败）
    const orphan = join(dir, 'orphan.cmd')
    writeFileSync(orphan, '@ECHO off\n', 'utf8')
    assert.equal(minimaxCliEntryFromShim(orphan), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveExePrefix：.mjs 目标经 node 包装（测试夹具形态）', () => {
  const prefix = minimaxResolveExePrefix({}, 'probe-fixture.mjs')
  assert.equal(prefix.length, 2)
  assert.equal(prefix[1], 'probe-fixture.mjs')
})

// ── 模块导出契约 ─────────────────────────────────────────────────────────────
test('模块导出契约：name / inject / apply（preset 形态）', async () => {
  const mod = await import('../../preset/minimax-first/cli-bridge.mjs')
  assert.equal(mod.name, 'cli-bridge-minimax')
  assert.ok(Array.isArray(mod.inject) && mod.inject.includes('tools'))
  assert.equal(typeof mod.apply, 'function')
})

test('描述符：presetId / exeName / 三件套 + minimax_models', () => {
  const p = mk()
  assert.equal(p.id, 'minimax')
  assert.equal(p.presetId, 'cli-bridge-first')
  assert.equal(p.exeName, 'mcode')
  assert.equal(p.unavailableStatus, 'MINIMAX_UNAVAILABLE')
  assert.deepEqual(
    [p.tools.run.name, p.tools.continue.name, p.tools.status.name, p.extraTools[0].name],
    ['minimax_run', 'minimax_continue', 'minimax_status', 'minimax_models']
  )
  for (const t of [p.tools.run, p.tools.continue, p.tools.status]) {
    assert.equal(t.inputSchema.type, 'object')
  }
  assert.deepEqual(p.tools.run.inputSchema.required, ['prompt'])
})
