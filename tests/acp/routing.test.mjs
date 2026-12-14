// tests/acp/routing.test.mjs — §3.2 选路闸门：ACP 优先、回落必带 reason、能力不得齐平化。
import test from 'node:test'
import assert from 'node:assert/strict'

import { ACP_ADAPTERS, ACP_CAPABLE_IDS, ACP_VERIFIED_IDS, acpCapabilities, acpLaunchSpec } from '../../providers/acp/adapter.mjs'
import { selectTransport, describeTransport, withTransportChoice, EXEC_PROTOCOL } from '../../providers/acp/routing.mjs'
import { PROVIDER_IDS } from '../../providers/registry.mjs'

test('已握手的十一家实测能力表逐字锁定（不是齐平假设）', () => {
  assert.deepEqual(ACP_VERIFIED_IDS.slice(), ['opencode', 'agy', 'mimo', 'codebuddy', 'qwen', 'kimi', 'copilot', 'gemini', 'claude', 'codex', 'pi'])
    assert.deepEqual(acpCapabilities('codebuddy').sessionCapabilities, [])
    // qwen 早前被误记为 []：当时探针没走 .cmd 垫片，起不来子进程所以拿不到能力。
    // 2026-12-14 用 scripts/verify-acp-live.mjs（via=shim-to-node）真实握手复测，
    // 实际有 [list, resume]。这里的期望值以**实测**为准，不以文档或旧记录为准。
    assert.deepEqual(acpCapabilities('qwen').sessionCapabilities, ['list', 'resume'])
    assert.ok(acpCapabilities('qwen').promptCapabilities.includes('embeddedContext'))
  assert.ok(acpCapabilities('agy').sessionCapabilities.includes('load'))
  assert.ok(acpCapabilities('agy').promptCapabilities.includes('audio'))
  assert.ok(acpCapabilities('qwen').promptCapabilities.includes('audio'))
  assert.ok(!acpCapabilities('opencode').promptCapabilities.includes('audio'))
  for (const id of ACP_CAPABLE_IDS) assert.equal(acpCapabilities(id).loadSession, true)
    // codex 2026-12-15 起走 codex-acp 适配器，已有 ACP 能力（实测握手通过）
    assert.ok(acpCapabilities('codex'), 'codex 应有 ACP 能力')
    assert.equal(acpCapabilities('codex').loadSession, true)
})

test('启动方式：各家 acp 的 argv 与二进制形态一致', () => {
  assert.deepEqual(acpLaunchSpec('opencode').argv, ['acp'])
  assert.deepEqual(acpLaunchSpec('agy').argv, ['acp'])
  assert.deepEqual(acpLaunchSpec('mimo').argv, ['acp'])
    assert.deepEqual(acpLaunchSpec('codebuddy').argv, ['--acp'])
    assert.deepEqual(acpLaunchSpec('qwen').argv, ['--acp'])
    // codex 2026-12-15 起走 codex-acp 适配器：bin 是适配器、argv 为空
    assert.equal(acpLaunchSpec('codex').bin, 'codex-acp')
    assert.deepEqual(acpLaunchSpec('codex').argv, [])
    // 适配器型同理：claude / pi
    assert.equal(acpLaunchSpec('claude').bin, 'claude-agent-acp')
    assert.deepEqual(acpLaunchSpec('claude').argv, [])
    assert.equal(acpLaunchSpec('pi').bin, 'pi-acp')
    assert.deepEqual(acpLaunchSpec('pi').argv, [])
    // 未验证的三家仍然声明了 acp（只是 verified=null）
    assert.ok(acpLaunchSpec('gemini'), 'gemini 应声明 acp')
    assert.ok(acpLaunchSpec('cursor'), 'cursor 应声明 acp')
    assert.ok(acpLaunchSpec('qoder'), 'qoder 应声明 acp')
    assert.equal(acpLaunchSpec('opencode', { env: { OPENCODE_BIN: 'X:/custom/opencode.exe' } }).bin, 'X:/custom/opencode.exe')
  })

  test('已声明 ACP 的各家默认走 acp，诊断文本逐字符合契约', () => {
  for (const id of ACP_CAPABLE_IDS) {
    const d = selectTransport(id)
    assert.equal(d.transport, 'acp', id)
    assert.equal(d.protocol, 'acp-json-rpc')
    assert.equal(d.diagnostic, 'transport: acp')
    assert.equal(describeTransport(d), 'transport: acp')
    assert.equal(d.reason, null)
    assert.equal(d.transportFallback, null)
    assert.ok(d.spec && d.spec.bin)
  }
})

test('未声明 ACP 的 provider（codex/claude/minimax）显式回落 exec + reason + fallback', () => {
  for (const id of PROVIDER_IDS.filter((x) => !ACP_ADAPTERS[x])) {
    const d = selectTransport(id)
    assert.equal(d.transport, 'exec', id)
    assert.equal(d.protocol, EXEC_PROTOCOL)
    assert.equal(d.diagnostic, 'transport: exec (reason: ' + d.reason + ')')
    assert.equal(describeTransport(d), d.diagnostic)
    assert.match(d.reason, /未声明 transports\.acp.*不支持 ACP/)
    assert.deepEqual(d.transportFallback, { from: 'acp', to: 'exec', reason: d.reason })
  }
})

test('配置显式禁用 ACP → exec，原因写清楚「配置显式禁用」', () => {
  for (const opts of [
    { disableAcp: true },
    { cfg: { disableAcp: true } },
    { cfg: { transports: { acp: false } } }
  ]) {
    const d = selectTransport('opencode', opts)
    assert.equal(d.transport, 'exec')
    assert.match(d.reason, /配置显式禁用 ACP/)
    assert.match(d.diagnostic, /^transport: exec \(reason: /)
    assert.ok(d.transportFallback)
  }
})

test('运行时探测失败 → exec，reason 保留探测失败原因（禁止静默降级）', () => {
  const d = selectTransport('mimo', { availability: { acp: false, reason: 'initialize 超时（8000ms）' } })
  assert.equal(d.transport, 'exec')
  assert.match(d.reason, /ACP 启动探测失败：initialize 超时（8000ms）/)
  assert.equal(d.transportFallback.reason, d.reason)
  const legacy = selectTransport('mimo', { fallbackReason: '没有凭据' })
  assert.match(legacy.reason, /没有凭据/)
})

test('availability.acp=false 优先于其它 reason（配置禁用仍先判）', () => {
  const d = selectTransport('opencode', { disableAcp: true, availability: { acp: false, reason: 'probe failed' } })
  assert.match(d.reason, /配置显式禁用/)
})

test('withTransportChoice：可选字段挂载，旧 descriptor 字段不被覆盖也不被改写', () => {
  const build = () => ['old']
  const old = { id: 'opencode', label: 'X', buildArgv: build, tools: { run: {} } }
  const wrapped = withTransportChoice(old, 'opencode')
  assert.notEqual(wrapped, old)
  assert.deepEqual(old, { id: 'opencode', label: 'X', buildArgv: build, tools: { run: {} } })
  assert.equal(Object.prototype.hasOwnProperty.call(old, 'transports'), false)
  assert.equal(wrapped.id, 'opencode')
  assert.equal(wrapped.transports.acp.protocol, 'acp-json-rpc')
  assert.equal(wrapped.transports.exec.protocol, 'json-lines')
  assert.equal(wrapped.transportChoice.transport, 'acp')
  assert.equal(wrapped.transportDiagnostic, 'transport: acp')

  const already = { id: 'opencode', transports: { acp: { argv: ['custom'], protocol: 'mine' } } }
  const kept = withTransportChoice(already, 'opencode')
  assert.deepEqual(kept.transports.acp, { argv: ['custom'], protocol: 'mine' })
  assert.equal(kept.transports.exec.protocol, 'json-lines')

    // codex 2026-12-15 起走 codex-acp 适配器，已握手验证 → 现在选 acp 而不是回落 exec。
    // 真正没有 ACP 的家用 minimax 验证回落路径。
    const codexTr = withTransportChoice({ id: 'codex' }, 'codex')
    assert.ok(codexTr.transports.acp, 'codex 应有 acp 声明')
    assert.equal(codexTr.transportChoice.transport, 'acp')

    const fallback = withTransportChoice({ id: 'minimax' }, 'minimax')
    assert.equal(fallback.transports.acp, undefined)
    assert.equal(fallback.transportChoice.transport, 'exec')
    assert.match(fallback.transportDiagnostic, /^transport: exec \(reason: /)
})
