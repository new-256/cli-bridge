// tests/keystone/settings-consistency.test.mjs — settings 三处定义必须自洽。
//
// 为什么需要这个闸门：一个 provider 的设置字段写在三个地方 ——
//   keys      决定「存什么」（归一/持久化）
//   meta.fields 决定「怎么显示」（面板渲染）
//   normalize 决定「读回来还剩什么」
// 三者不一致的后果都是**用户看不见的静默失效**：
//   - 只在 meta.fields 里 → 面板上能填，一保存就被丢弃（claude 的 proxyUrl 真实事故）
//   - 只在 keys 里         → 存下来了但面板上没入口，等于配不了
//   - normalize 漏字段     → 存了也读不回来，下次打开面板又是空的
// 这三种都不会报错，只能靠断言钉住。
import test from 'node:test'
import assert from 'node:assert/strict'
import { PROVIDER_IDS, createProvider } from '../../providers/registry.mjs'

/** 取 keys 的字段名（keys 允许是字符串数组或 {key} 对象数组）。 */
function keyNames(s) {
  if (!Array.isArray(s.keys)) return []
  return s.keys.map((k) => (typeof k === 'string' ? k : k && k.key)).filter(Boolean)
}

/** 取 meta.fields 的字段名（meta 可能抛错，例如依赖环境）。 */
function fieldNames(s) {
  try {
    const meta = typeof s.meta === 'function' ? s.meta({}) : s.meta
    return ((meta && meta.fields) || []).map((f) => f.key).filter(Boolean)
  } catch {
    return []
  }
}

test('每个 provider 的 keys 与 meta.fields 完全一致（不多不少）', () => {
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const s = d.settings || {}
    const keys = keyNames(s)
    const fields = fieldNames(s)
    if (!keys.length && !fields.length) continue // 无设置面的 provider 不参与

    const onlyKeys = keys.filter((k) => !fields.includes(k))
    const onlyFields = fields.filter((f) => !keys.includes(f))

    assert.deepEqual(onlyKeys, [],
      id + ': 这些字段在 keys 里但面板没有入口，用户根本配不了 → ' + JSON.stringify(onlyKeys))
    assert.deepEqual(onlyFields, [],
      id + ': 这些字段面板能填但不在 keys 里，一保存就被静默丢弃 → ' + JSON.stringify(onlyFields))
  }
})

test('normalize 必须保留 keys 里的每一个字段（不能存了读不回来）', () => {
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const s = d.settings || {}
    const keys = keyNames(s)
    if (!keys.length || typeof s.normalize !== 'function') continue

    // 用合法值探针：字符串字段给非空串，这样能同时发现「被丢弃」与「被清空」。
    const probe = {}
    for (const k of keys) probe[k] = 'probe-value'
    let norm
    try {
      norm = s.normalize(probe)
    } catch (e) {
      assert.fail(id + ': normalize 抛错 → ' + String(e && e.message || e))
    }
    assert.ok(norm && typeof norm === 'object', id + ': normalize 必须返回对象')

    const dropped = keys.filter((k) => !(k in norm))
    assert.deepEqual(dropped, [],
      id + ': 这些字段 normalize 没保留，存进去下次读不出来 → ' + JSON.stringify(dropped))
  }
})

test('defaults 必须与 keys 同集合（默认值漏字段会让首次保存丢配置）', () => {
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const s = d.settings || {}
    const keys = keyNames(s)
    if (!keys.length || typeof s.defaults !== 'function') continue

    let def
    try {
      def = s.defaults()
    } catch (e) {
      assert.fail(id + ': defaults 抛错 → ' + String(e && e.message || e))
    }
    const missing = keys.filter((k) => !(k in def))
    assert.deepEqual(missing, [],
      id + ': defaults 缺少这些字段 → ' + JSON.stringify(missing))
  }
})

test('声明了 refresh 的字段，provider 必须真的实现 refreshModels', () => {
  // 面板上「拉取可用模型」按钮存在但没有实现 = 死按钮。
  // agy 与 qwen 都踩过这个（一个没实现，一个连 meta() 都没有导致按钮根本没渲染）。
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const s = d.settings || {}
    let fields = []
    try {
      fields = (typeof s.meta === 'function' ? (s.meta({}) || {}) : s).fields || []
    } catch { fields = [] }
    const withRefresh = fields.filter((f) => f && f.refresh)
    if (!withRefresh.length) continue

    assert.equal(typeof s.refreshModels, 'function',
      id + ': 面板声明了「' + withRefresh[0].refresh.label + '」按钮，但没有实现 settings.refreshModels —— 死按钮')
  }
})

test('backupModels 在所有 provider 里都是多选下拉（0.4.1 起的统一形态）', () => {
  // 备用模型之前是「手输逗号分隔的 id」：用户既不知道有哪些可选，也容易打错。
  // 现在统一为从拉取结果里勾选，值仍以逗号分隔字符串存储（存储格式不变）。
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const s = d.settings || {}
    let fields = []
    try {
      fields = (typeof s.meta === 'function' ? (s.meta({}) || {}) : s).fields || []
    } catch { fields = [] }
    const bk = fields.find((f) => f && f.key === 'backupModels')
    if (!bk) continue // 没有这个字段的 provider 不参与
    assert.equal(bk.type, 'multiselect', id + ': backupModels 应为 multiselect')
    assert.ok(bk.refresh, id + ': backupModels 需要自己的拉取入口')
  }
})
