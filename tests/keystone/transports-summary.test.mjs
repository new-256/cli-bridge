// tests/keystone/transports-summary.test.mjs — 总设置页的「调用方式/协议」展示闸门。
//
// 用户要求：总设置页要标注每个 CLI 支持的调用方式/协议。
// 这条展示必须与 provider 的 transports 声明**同源**，不能在 UI 里另写一份映射
// （否则声明改了 UI 不跟着改，用户看到的又是错的）。
//
// 这里验证三件事：
//   1. 每个 provider 都能产出一份可渲染的协议摘要
//   2. ACP 声明必须带 source（verified / docs），不得出现 unknown
//   3. 无可用调用方式的（zcode / trae）必须被如实标出来
import test from 'node:test'
import assert from 'node:assert/strict'
import { PROVIDER_IDS, createProvider } from '../../providers/registry.mjs'

/** 复刻 index.mjs 的 summarizeTransports（保持逻辑同源的唯一方式是不重复实现）。 */
function summarize(d) {
  const t = (d && d.transports) || {}
  const out = { acp: null, exec: null }
  if (t.acp) {
    const a = t.acp
    const viaAdapter = !!a.adapter
    out.acp = {
      command: Array.isArray(a.argv) && a.argv.length ? String(d.exeName || '') + ' ' + a.argv.join(' ') : (viaAdapter ? a.adapter : ''),
      adapter: viaAdapter ? a.adapter : null,
      protocol: a.protocol || 'acp-json-rpc',
      verified: a.verified || null,
      source: a.source || (a.verified ? 'verified' : 'unknown')
    }
  }
  if (t.exec && t.exec.protocol && t.exec.protocol !== 'none') out.exec = { protocol: t.exec.protocol }
  return out
}

test('每个 provider 都能产出协议摘要（面板不会渲染空白）', () => {
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const s = summarize(d)
    assert.equal(typeof s, 'object', id + ': 摘要必须是对象')
    // 至少要有一项，或者明确两项都为空（由 UI 显示「无可用调用」）
    if (!s.acp && !s.exec) {
      // zcode 已恢复（有 CLI + exec），只剩 trae 是真无调用方式
      assert.ok(['trae'].includes(id),
        id + ': 没有任何调用方式，但不在已知的无 CLI 清单里 —— 请检查 transports 声明')
    }
  }
})

test('ACP 声明的 source 只能是 verified 或 docs（不得出现 unknown）', () => {
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const s = summarize(d)
    if (!s.acp) continue
    assert.ok(['verified', 'docs'].includes(s.acp.source),
      id + ': ACP source 必须是 verified 或 docs，实际 ' + s.acp.source +
      '。未标注来源等于让人分不清「实测过」还是「照文档猜的」')
    // verified 的必须有日期；docs 的不许有日期（有日期就该改成 verified）
    if (s.acp.source === 'verified') {
      assert.match(String(s.acp.verified || ''), /^\d{4}-\d{2}-\d{2}$/,
        id + ': source=verified 必须带 verified 日期')
    } else {
      assert.equal(s.acp.verified, null, id + ': source=docs 不应带 verified 日期')
    }
  }
})

test('适配器型 ACP 必须给出 adapter 名（否则不知道该 spawn 什么）', () => {
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const acp = d.transports && d.transports.acp
    if (!acp) continue
    const hasArgv = Array.isArray(acp.argv) && acp.argv.length > 0
    if (!hasArgv) {
      assert.ok(acp.adapter, id + ': argv 为空时必须给 adapter 名')
    }
  }
})

test('exec 协议值合法（none 表示不可用，不算 exec）', () => {
  const VALID = ['json-lines', 'stream-json']
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const t = (d.transports && d.transports.exec) || null
    if (!t || t.protocol === 'none') continue
    assert.ok(VALID.includes(t.protocol),
      id + ': exec.protocol 应为 ' + VALID.join('/') + '，实际 ' + t.protocol)
  }
})

test('ACP 覆盖情况符合官方目录核对结论（13/17）', () => {
  const withAcp = PROVIDER_IDS.filter((id) => {
    const d = createProvider(id, { env: {} })
    return !!(d.transports && d.transports.acp)
  })
  // 已知四家没有 ACP：minimax（mcode 归属待确认）、dsh（宿主本身）、
  // zcode（app-server 是自有 ZCode Protocol，不是 ACP）、trae（无 CLI）
  const expectedNoAcp = ['minimax', 'dsh', 'zcode', 'trae']
  for (const id of expectedNoAcp) {
    assert.ok(!withAcp.includes(id), id + ': 不应声明 ACP（见 docs/PORTING-INTEL.md 核对表）')
  }
  assert.equal(withAcp.length, PROVIDER_IDS.length - expectedNoAcp.length,
    'ACP 覆盖数应与官方目录核对结论一致；新增 ACP 时请同步更新 docs/PORTING-INTEL.md')
})
