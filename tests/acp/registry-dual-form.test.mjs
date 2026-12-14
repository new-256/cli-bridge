// tests/acp/registry-dual-form.test.mjs — 迁移期注册表双形态 + 可选字段挂载（旧行为零回归）。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  PROVIDER_IDS,
  createProvider,
  createProviderAsync,
  providerShape,
  providerTransports,
  providerMeta
} from '../../providers/registry.mjs'

test('providerShape：文件存在性判定双形态；只查 dsh.mjs，不加载模块', () => {
  assert.equal(providerShape('opencode', () => false), 'single')
  assert.equal(providerShape('opencode', () => true), 'dual')
  const seen = []
  providerShape('mimo', (p) => { seen.push(p); return false })
  assert.equal(seen.length, 1)
  assert.match(seen[0].replace(/\\/g, '/'), /\/providers\/mimo\/dsh\.mjs$/)
})

test('createProviderAsync：dual 形态动态 import dsh.mjs；single 形态沿用同步工厂', async () => {
  let called = 0
  const dual = await createProviderAsync('opencode', { env: { X: '1' } }, async (spec) => {
    called++
    assert.equal(spec, './opencode/dsh.mjs')
    return { default: (deps, extra) => ({ id: 'dual-provider', deps, extra }) }
  }, 'dual')
  assert.equal(called, 1)
  assert.equal(dual.id, 'dual-provider')
  assert.deepEqual(dual.deps, { env: { X: '1' } })
  assert.deepEqual(dual.extra, { createAdapterFrom: './opencode/dsh.mjs' })

  let notCalled = true
  const single = await createProviderAsync('opencode', { env: {} }, async () => { notCalled = false }, 'single')
  assert.equal(notCalled, true)
  assert.equal(single.id, 'opencode')
  assert.deepEqual(single.transports, providerTransports('opencode'))
})

test('dual 形态导出不是工厂 → 抛可诊断错误（不静默回落）', async () => {
  await assert.rejects(
    createProviderAsync('mimo', {}, async () => ({ nothing: true }), 'dual'),
    /dual-form provider mimo exports no default factory/
  )
})

test('七家全部可创建；transports 是可选附加字段，28 字段契约不受影响', () => {
  const required = [
    'id', 'label', 'presetId', 'backends', 'normalizeBackend', 'resolveBackend',
    'buildArgv', 'parseJson', 'buildResult', 'unavailableStatus', 'tools', 'settings',
    'runToolLogic', 'attach'
  ]
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    for (const k of required) assert.notEqual(d[k], undefined, id + '.' + k)
    assert.equal(d.id, id)
    assert.ok(d.transports && d.transports.exec, id + ' must expose exec transport')
    for (const t of ['run', 'continue', 'status']) assert.match(d.tools[t].name, new RegExp('^' + id + '_'))
  }
  // 元信息入口依旧只返回四个既有字段（展示层零改动）
  assert.deepEqual(Object.keys(providerMeta('opencode')), ['id', 'label', 'presetId', 'defaultBackend'])
})

test('providerTransports：ACP 声明只给已实测五家；codex 等只有 exec', () => {
  const acp = providerTransports('opencode')
  assert.equal(acp.acp.protocol, 'acp-json-rpc')
  assert.deepEqual(acp.acp.argv, ['acp'])
  assert.equal(acp.exec.protocol, 'json-lines')
  const execOnly = providerTransports('codex')
  assert.equal(execOnly.acp, undefined)
  assert.equal(execOnly.exec.protocol, 'json-lines')
  // 返回值是副本：调用方改了不能污染全局声明
  acp.acp.argv.push('bad')
  assert.deepEqual(providerTransports('opencode').acp.argv, ['acp'])
})
