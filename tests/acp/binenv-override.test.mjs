// tests/acp/binenv-override.test.mjs — binEnv 声明必须真的被消费。
//
// 真机事故（2026-12-14）：adapter 里给 opencode 声明了 `binEnv: 'OPENCODE_BIN'`，
// 但 `resolveAcpSpawn` 从未读取它 —— 声明了却不生效。表现是 opencode 的 ACP
// 启动直接失败（子进程 exit 1），而「配置看起来完全正常」。
//
// 这类「声明存在、代码不消费」的缺陷靠读代码很难发现，必须用测试钉死。
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveAcpSpawn } from '../../core/acp-transport.mjs'

const baseDeps = (env) => ({
  env: env || {},
  platform: 'win32',
  nodeExe: 'C:\\node\\node.exe'
})

test('binEnv 单字符串：环境变量有值时覆盖 spec.bin', () => {
  const r = resolveAcpSpawn(
    { bin: 'opencode-cli', binEnv: 'OPENCODE_BIN', argv: ['acp'] },
    baseDeps({ OPENCODE_BIN: 'D:\\custom\\opencode-cli.exe' })
  )
  assert.equal(r.command, 'D:\\custom\\opencode-cli.exe',
    'binEnv 指向的环境变量必须覆盖 spec.bin')
  assert.deepEqual(r.args, ['acp'])
})

test('binEnv 环境变量为空时回落到 spec.bin（不能变成空命令）', () => {
  for (const env of [{}, { OPENCODE_BIN: '' }, { OPENCODE_BIN: '   ' }]) {
    const r = resolveAcpSpawn(
      { bin: 'opencode-cli', binEnv: 'OPENCODE_BIN', argv: ['acp'] },
      baseDeps(env)
    )
    assert.equal(r.command, 'opencode-cli', 'env 缺失/空白时必须回落到 bin')
  }
})

test('binEnv 数组：按顺序取第一个非空值', () => {
  const r = resolveAcpSpawn(
    { bin: 'fallback-bin', binEnv: ['A_BIN', 'B_BIN'], argv: ['acp'] },
    baseDeps({ A_BIN: '', B_BIN: 'b.exe' })
  )
  assert.equal(r.command, 'b.exe', '跳过空的 A_BIN，取 B_BIN')

  const r2 = resolveAcpSpawn(
    { bin: 'fallback-bin', binEnv: ['A_BIN', 'B_BIN'], argv: ['acp'] },
    baseDeps({ A_BIN: 'a.exe', B_BIN: 'b.exe' })
  )
  assert.equal(r2.command, 'a.exe', 'A_BIN 优先')
})

test('未声明 binEnv 时行为不变（纯增量，不破坏既有 provider）', () => {
  const r = resolveAcpSpawn(
    { bin: 'agy', argv: ['acp'] },
    baseDeps({ OPENCODE_BIN: 'should-not-matter.exe' })
  )
  assert.equal(r.command, 'agy', '没有 binEnv 时不得读取任何环境变量')
})

  test('真实 adapter 声明：各家的 binEnv 与 argv 自洽（适配器型 argv 可为空）', async () => {
    const { ACP_ADAPTERS } = await import('../../providers/acp/adapter.mjs')
    for (const [id, spec] of Object.entries(ACP_ADAPTERS)) {
      assert.ok(typeof spec.bin === 'string' && spec.bin.length > 0, id + ': bin 必须非空')
      // ⚠ 适配器型（claude / codex / pi）的 argv 是**空的**：
      // 可执行文件本身就是适配器，不需要额外旗标。原 CLI 加 --acp 实测失败。
      // 正确判据：argv 必须是数组；为空时必须有 adapter 名。
      assert.ok(Array.isArray(spec.argv), id + ': argv 必须是数组')
      if (spec.argv.length === 0) {
        assert.ok(spec.adapter, id + ': argv 为空时必须给 adapter 名')
      }
    // binEnv 要么是 null，要么是非空字符串/数组 —— 不允许「声明了但为空」。
    if (spec.binEnv !== null && spec.binEnv !== undefined) {
      const list = Array.isArray(spec.binEnv) ? spec.binEnv : [spec.binEnv]
      assert.ok(list.length > 0, id + ': binEnv 不得为空数组')
      for (const k of list) {
        assert.equal(typeof k, 'string', id + ': binEnv 每项必须是字符串')
        assert.ok(k.length > 0, id + ': binEnv 不得含空字符串')
      }
    }
  }
})
