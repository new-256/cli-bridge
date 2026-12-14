// tests/keystone/mcp-tool-surface.test.mjs — MCP 工具面的完整性闸门。
//
// 为什么需要这个闸门：provider 的 `settings.refreshModels` 实现了，不代表用户
// 用得上。面板（preset/动态形态）和 MCP 工具面是两条独立的暴露路径：
//   - 面板靠 meta.fields 里的 refresh 按钮
//   - MCP 靠 providers/<id>.mjs 里的 toolList
//
// 真实事故：mimo 的 refreshModels 早就可用（能返回 3 个模型），但 MCP 面从未
// 注册 mimo_models，所以智能体完全不知道有这个能力 —— 而面板上是有的。
// 这种「能力存在但某个形态看不见」的不一致，只能靠跨形态断言发现。
import test from 'node:test'
import assert from 'node:assert/strict'
import { PROVIDER_IDS, createProvider } from '../../providers/registry.mjs'

const MCP_DIR = new URL('../../mcp/providers/', import.meta.url)

/** 动态加载某家的 MCP 面模块；不存在则返回 null。 */
async function loadMcp(id) {
  try {
    return await import(new URL(id + '.mjs', MCP_DIR).href)
  } catch {
    return null
  }
}

test('每个 MCP 面都暴露 <id>_run / _continue / _status 三件套', async () => {
  for (const id of PROVIDER_IDS) {
    const m = await loadMcp(id)
    assert.ok(m, id + ': mcp/providers/' + id + '.mjs 必须存在')
    assert.equal(typeof m.tools, 'function', id + ': MCP 面必须导出 tools()')
    const names = m.tools({}).map((t) => t.name)
    for (const suffix of ['_run', '_continue', '_status']) {
      assert.ok(names.includes(id + suffix),
        id + ': MCP 工具面缺少 ' + id + suffix + '（现有: ' + names.join(', ') + '）')
    }
  }
})

test('provider 有 refreshModels 时，MCP 面必须暴露对应的模型清单入口', async () => {
  // 这条断言把「面板能拉模型」与「智能体能拉模型」绑在一起。
  // 例外：agy 用 agy_quota 覆盖（它返回的模型池带 remaining %，比单纯清单更有用），
  // 所以它不需要额外的 agy_models。
  const COVERED_BY_OTHER = { agy: 'agy_quota' }

  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const hasRefresh = typeof (d.settings && d.settings.refreshModels) === 'function'
    if (!hasRefresh) continue

    const m = await loadMcp(id)
    assert.ok(m, id + ': MCP 面缺失')
    const names = m.tools({}).map((t) => t.name)

    const dedicated = id + '_models'
    const covered = COVERED_BY_OTHER[id]
    if (covered) {
      assert.ok(names.includes(covered),
        id + ': 应由 ' + covered + ' 覆盖模型清单，但它不在工具面（现有: ' + names.join(', ') + '）')
      continue
    }
    assert.ok(names.includes(dedicated),
      id + ': 实现了 refreshModels，但 MCP 面没有 ' + dedicated +
      ' —— 面板能拉模型、智能体却不知道有这个能力（现有: ' + names.join(', ') + '）')
  }
})

test('模型清单类工具必须声明为无参数（避免调用方猜参数）', async () => {
  for (const id of PROVIDER_IDS) {
    const m = await loadMcp(id)
    if (!m || typeof m.tools !== 'function') continue
    for (const t of m.tools({})) {
      if (!/_models$|_quota$/.test(t.name)) continue
      const schema = t.inputSchema || {}
      const required = Array.isArray(schema.required) ? schema.required : []
      assert.deepEqual(required, [],
        t.name + ': 模型/额度清单不应有必填参数（现有 required: ' + JSON.stringify(required) + '）')
    }
  }
})

test('每个 MCP 工具都有非空 description（工具面是给智能体看的）', async () => {
  for (const id of PROVIDER_IDS) {
    const m = await loadMcp(id)
    if (!m || typeof m.tools !== 'function') continue
    for (const t of m.tools({})) {
      assert.equal(typeof t.description, 'string', t.name + ': description 必须是字符串')
      assert.ok(t.description.length >= 20,
        t.name + ': description 太短（' + t.description.length + ' 字符），智能体无法判断何时该用')
    }
  }
})

test('call() 对未知工具名返回错误文本，不抛异常', async () => {
  // MCP 服务器把 provider.call 的返回值包进 String()，抛异常会变成整条 RPC 失败，
  // 客户端只看到「内部错误」而不知道是工具名写错了。
  for (const id of PROVIDER_IDS) {
    const m = await loadMcp(id)
    if (!m || typeof m.call !== 'function') continue
    const io = {
      env: process.env,
      homeDir: process.env.TEMP || '.',
      path: await import('node:path'),
      fs: await import('node:fs')
    }
    let out
    try {
      out = await m.call('__no_such_tool__', {}, io)
    } catch (e) {
      assert.fail(id + ': call() 对未知工具抛异常了，应返回错误文本 → ' + String(e && e.message || e))
    }
    assert.equal(typeof out, 'string', id + ': call() 必须返回字符串（服务器会 String() 它）')
    assert.ok(out.length > 0, id + ': 未知工具应给出说明')
  }
})
