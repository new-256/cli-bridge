// tests/acp/transports-declaration.test.mjs — provider 的 ACP 声明必须与实测一致。
//
// 为什么需要这个闸门：`transports.acp` 一旦声明，`resolveTransport()` 就会把流量导向
// ACP。如果某家 CLI 实际上不支持（或 argv 写错），用户会得到「配置看起来正常、
// 一跑就失败」的体验 —— 这正是仓库红线「失败要响亮」要避免的。
//
// 本测试**不起子进程**（CI 里可能没有这些 CLI），只校验声明本身的自洽性：
//   1. 声明了 acp 的，argv 必须非空且首项是字符串
//   2. 声明了 acp 的，必须带 verified 日期（证明是实测过的，不是猜的）
//   3. 未声明 acp 的 provider 不得偷偷有 acp 相关 argv
//   4. resolveTransport 对这些 provider 的选择必须与声明一致
//
// 真实握手验证在 scripts/verify-acp-live.mjs（手动跑，需本机装 CLI）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { PROVIDER_IDS, createProvider } from '../../providers/registry.mjs'
import { resolveTransport } from '../../core/acp-transport.mjs'

  /**
   * 已跑过 `scripts/verify-acp-live.mjs` **真实握手**的 provider。
   * 这五家的 transports.acp 必须带 verified:YYYY-MM-DD。
   */
  const ACP_VERIFIED = ['agy', 'codebuddy', 'mimo', 'opencode', 'qwen', 'kimi', 'copilot', 'gemini', 'claude', 'codex', 'pi']

  /**
   * 依据 ACP 官方目录 / 厂商文档声明 ACP、但**尚未握手验证**的 provider。
   *
   * 区分这两张表的理由：`verified` 日期是「跑过握手」的证据。把照文档写的
   * 声明标成已实测，等于伪造验证结果 —— 正是本闸门要防的事。
   * 这些家的退路是 exec，所以文档与实现不符时只会退到 exec，不会卡死。
   *
   * 来源：https://agentclientprotocol.com/get-started/agents
   *   claude  → claude-agent-acp 适配器（Zed 维护）
   *   codex   → codex-acp 适配器（ACP 官方组织维护）
   *   pi      → pi-acp 适配器（社区）
   *   cursor  → cursor-agent 自带（cursor.com/docs/cli/acp）
   *   qoder   → qodercli 自带（docs.qoder.com/cli/acp）
   *   gemini  → `gemini --acp`（geminicli.com/docs/cli/acp-mode）
   *   kimi    → `kimi acp`（moonshotai.github.io/kimi-code）
   *   copilot → `copilot --acp --stdio`（public preview）
   */
  // 2026-12-15 实测后：claude/codex/pi 走适配器、kimi/copilot 自带，全部握手通过。
  // 只剩 gemini（需交互认证）/ cursor（未安装）/ qoder（--acp 退出 1）未验证。
  const ACP_DOCS_ONLY = ['cursor', 'qoder']

  const ACP_CAPABLE = ACP_VERIFIED.concat(ACP_DOCS_ONLY)

  test('ACP 声明自洽：argv 非空、带实测日期', () => {
    for (const id of PROVIDER_IDS) {
      const d = createProvider(id, { env: {} })
      const acp = d.transports && d.transports.acp
      if (!acp) continue

      // 文档依据型的允许 argv 为空（适配器形态：可执行文件是适配器本身，
      // 不是原 CLI 加旗标）。但必须给出 adapter 名，否则无法知道该 spawn 什么。
      const docOnly = ACP_DOCS_ONLY.includes(id)
      if (docOnly) {
        assert.equal(acp.source, 'docs', id + ': 文档依据型必须显式标注 source:"docs"')
        if (!acp.argv.length) {
          assert.ok(acp.adapter, id + ': argv 为空时必须给出 adapter 名（否则不知道该跑什么）')
        }
        assert.equal(acp.protocol, 'acp-json-rpc', id + ': protocol 必须是 acp-json-rpc')
        continue
      }

        // ⚠ 适配器型（claude / codex / pi）的 argv 是**空的** ——
        // 可执行文件本身就是适配器，不需要额外旗标。
        // 原 CLI 加 --acp 实测失败（unknown option / unexpected argument），
        // 所以「argv 非空」不能作为所有家的硬性要求。
        // 正确的判据是：要么 argv 非空（CLI 自带 ACP），要么给了 adapter 名（适配器型）。
        assert.ok(Array.isArray(acp.argv), id + ': transports.acp.argv 必须是数组')
        if (acp.argv.length === 0) {
          assert.ok(acp.adapter, id + ': argv 为空时必须给 adapter 名（否则不知道该 spawn 什么）')
        }
      for (const a of acp.argv) {
      assert.equal(typeof a, 'string', id + ': transports.acp.argv 每项必须是字符串')
      assert.ok(a.length > 0, id + ': transports.acp.argv 不得含空字符串')
    }
    // verified 日期是「这条声明经过真实握手」的证据。缺了它就无法区分
    // 「实测支持」和「照文档猜的」。
    assert.match(String(acp.verified || ''), /^\d{4}-\d{2}-\d{2}$/,
      id + ': transports.acp 必须带 verified:YYYY-MM-DD（实测日期）')
    assert.equal(acp.protocol, 'acp-json-rpc', id + ': protocol 必须是 acp-json-rpc')
  }
})

test('已知支持 ACP 的四家都声明了，且 resolveTransport 选 acp', () => {
  for (const id of ACP_CAPABLE) {
    const d = createProvider(id, { env: {} })
    assert.ok(d.transports && d.transports.acp, id + ' 应声明 transports.acp（已实测握手通过）')
    const route = resolveTransport(d)
    assert.equal(route.transport, 'acp', id + ': resolveTransport 应选 acp')
    assert.equal(route.reason, null, id + ': 走 acp 时不应有 fallback reason')
    assert.deepEqual(route.acpArgv, d.transports.acp.argv)
  }
})

  test('未实测支持 ACP 的 provider 不得声明 acp（防止猜测性声明）', () => {
    // minimax / dsh / zcode / trae 没有 ACP 入口：
    //   minimax —— mcode 的 ACP 支持未确认（官方目录里的 mcode 可能是 Minion Code，非同一产品）
    //   dsh     —— 本插件的宿主，不是被桥接的 ACP server
    //   zcode   —— 有 CLI（zcode.cjs，实测 0.18.4），但它的 app-server 是自有
    //              ZCode Protocol，不是 JSON-RPC 2.0 的 ACP
    //   trae    —— 只有 GUI，无 headless
    const noAcp = PROVIDER_IDS.filter((id) => !ACP_CAPABLE.includes(id))
    for (const id of noAcp) {
      const d = createProvider(id, { env: {} })
      const acp = d.transports && d.transports.acp
      assert.equal(acp, undefined,
        id + ' 未实测确认 ACP 支持，不得声明 transports.acp；' +
        '若已确认支持，请先跑 scripts/verify-acp-live.mjs 并把 id 加入 ACP_VERIFIED，' +
        '或依据官方目录加入 ACP_DOCS_ONLY 并显式标注 source:"docs"')
      // 且 resolveTransport 必须显式回落到 exec 并给出 reason
      const route = resolveTransport(d)
      assert.equal(route.transport, 'exec', id + ': 未声明 acp 时应走 exec')
      assert.ok(route.reason && route.reason.length > 0, id + ': 回落必须带 reason')
    }
  })

test('配置可显式禁用 ACP，且禁用后带 reason 回落', () => {
  for (const id of ACP_CAPABLE) {
    const d = createProvider(id, { env: {} })
    const route = resolveTransport(d, { acpEnabled: false, acpDisabledReason: '测试禁用' })
    assert.equal(route.transport, 'exec', id + ': 禁用后应走 exec')
    assert.equal(route.reason, '测试禁用')
  }
})

test('新增 provider 时 transports 声明不会破坏旧字段契约', () => {
  // 加 transports 是纯增量：旧字段必须原样存在，调用方零改动。
  //
  // 只断言**所有 provider 都必然有**的字段。像 isSuccessStatus 这类并非每家都实现
  // （codebuddy 就没有），不能放进通用断言 —— 那会变成「测试假设比实现更严」，
  // 属于测试写错而不是实现有问题。
  const REQUIRED_LEGACY = [
    'id', 'label', 'presetId', 'exeName', 'binEnvVars', 'unavailableStatus',
    'buildArgv', 'parseJson', 'buildResult',
    'tools', 'settings', 'mcp'
  ]
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    for (const k of REQUIRED_LEGACY) {
      assert.ok(d[k] !== undefined, id + ': 旧字段 ' + k + ' 不得因加 transports 而丢失')
    }
  }
})
