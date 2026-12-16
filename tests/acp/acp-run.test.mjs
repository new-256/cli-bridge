// tests/acp/acp-run.test.mjs — ACP 执行路径（session/new → session/prompt →
// session/update 折叠）的闸门。
//
// 为什么要有：这条路径是「过程回传」的载体 —— session/update 的每条 update 都要
// 折进 engine 的 current / trail，家级灯与 *_status 才看得到。折错了（或没折）
// 不会有任何报错，只是界面上「什么都没有」。
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { foldAcpUpdate, pickAllowOption, runAcpTurn } from '../../core/acp-run.mjs'
import { createStatusEngine, createRunner } from '../../core/bridge-kit.mjs'
import { createProvider } from '../../providers/registry.mjs'

const FIXTURE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))

function mkProject() {
  return { current: null, trail: [], _stepCounter: 0, updatedAt: 0 }
}
const H = { summarizeArgs: (x) => ({ k: 1 }), MAX_ARG_LEN: 120, MAX_TRAIL: 12 }

test('foldAcpUpdate：tool_call → ACTIVE 步骤 + current；tool_call_update(completed) → DONE 并清 current', () => {
  const p = mkProject()
  foldAcpUpdate({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Read file', kind: 'read', rawInput: { path: 'a' } }, p, H)
  assert.equal(p.trail.length, 1)
  assert.equal(p.trail[0].state, 'ACTIVE')
  assert.equal(p.trail[0].tool, 'Read file')
  assert.ok(p.current && p.current.tool === 'Read file', 'current 应指向正在跑的工具')
  assert.equal(p.current.stepIndex, 1)

  foldAcpUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' }, p, H)
  assert.equal(p.trail[p.trail.length - 1].state, 'DONE')
  assert.equal(p.current, null, '工具完成后 current 应清掉')
})

test('foldAcpUpdate：tool_call_update(failed) → ERROR 状态', () => {
  const p = mkProject()
  foldAcpUpdate({ sessionUpdate: 'tool_call', toolCallId: 'c2', title: 'Run bash' }, p, H)
  foldAcpUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'failed' }, p, H)
  assert.equal(p.trail[p.trail.length - 1].state, 'ERROR')
})

test('foldAcpUpdate：agent_message_chunk → typing；agent_thought_chunk → thinking', () => {
  const p = mkProject()
  foldAcpUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi there' } }, p, H)
  assert.equal(p.current.tool, 'typing')
  assert.equal(p.current.args.text, 'hi there')
  foldAcpUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking...' } }, p, H)
  assert.equal(p.current.tool, 'thinking')
})

test('foldAcpUpdate：无关的 sessionUpdate 不动 trail/current', () => {
  const p = mkProject()
  foldAcpUpdate({ sessionUpdate: 'available_commands_update', availableCommands: [] }, p, H)
  foldAcpUpdate({ sessionUpdate: 'usage_update' }, p, H)
  assert.equal(p.trail.length, 0)
  assert.equal(p.current, null)
})

test('pickAllowOption：优先 allow_once，其次 allow_always；没有 allow 就 null', () => {
  assert.equal(pickAllowOption([{ optionId: 'r', kind: 'reject_once' }, { optionId: 'a', kind: 'allow_once' }]).optionId, 'a')
  assert.equal(pickAllowOption([{ optionId: 'b', kind: 'allow_always' }]).optionId, 'b')
  assert.equal(pickAllowOption([{ optionId: 'r', kind: 'reject_always' }]), null)
  assert.equal(pickAllowOption(undefined), null)
})

test('runAcpTurn：完整回合 —— initialize → session/new → session/prompt → session/update 汇总文本', async () => {
  const r = await runAcpTurn({
    spec: { bin: process.execPath, argv: [FIXTURE] },
    deps: { env: process.env },
    cwd: process.cwd(),
    promptText: 'say hi',
    timeoutMs: 30000,
    onUpdate: () => {}
  })
  assert.equal(r.ok, true)
  assert.equal(r.stopReason, 'end_turn')
  assert.equal(r.sessionId, 'sess-fake-1')
  // permission 自动批准：fake 把我们选中的 optionId 回显在文本里
  assert.match(r.text, /hello from fake \(perm=allow-once\)/)
  assert.match(r.text, /hello from fake \(perm=allow-once\)/)
})

test('bridge-kit coreExecute：transport=acp，过程折进 engine 的 trail/current', async () => {
  const provider = createProvider('opencode', { env: {} })
  const snaps = []
  const engine = createStatusEngine({ provider, publish: (s) => snaps.push(s) })
  const ctx = {
    get() { return null },
    interval() { return () => {} },
    timeout() { return () => {} }
  }
  const runner = createRunner({
    provider, engine, ctx,
    subprocess: { spawn() { throw new Error('exec path used — 应走 ACP') }, resolveExecutable: async () => '' },
    resolveExe: async () => [process.execPath, FIXTURE],
    getCwdFallback: () => process.cwd(),
    getSettings: () => null
  })

  const res = await runner.coreExecute({ prompt: 'hi' }, null)
  assert.equal(res.transport, 'acp')
  assert.equal(res.ok, true)
  assert.equal(res.status, 'SUCCESS', 'opencode 的成功状态名是 SUCCESS（isSuccessStatus 认它）')
  assert.equal(res.sessionId, 'sess-fake-1')
  assert.match(res.response, /hello from fake/)
  assert.equal(res.transportFallback, undefined)

  // 过程回传：trail 有 ACTIVE 与 DONE 两条；且发布过 running 快照
  const proj = engine.statusSnapshot().projects.find((x) => x.cwd === process.cwd()) || engine.statusSnapshot().projects[0]
  assert.ok(proj, '应有 project 快照')
  assert.equal(proj.trail.length, 2, '应有 ACTIVE + DONE 两条 trail（session/update 折进来了）')
  assert.equal(proj.trail[0].tool, 'fake-tool')
  assert.equal(proj.trail[0].state, 'ACTIVE')
  assert.equal(proj.trail[1].state, 'DONE')
  assert.ok(snaps.some((s) => s.state === 'running'), '会话期间发布过 running 快照')
})

test('bridge-kit coreExecute：ACP 失败 → 记 transportFallback 后回落 exec（不静默）', async () => {
  const provider = createProvider('opencode', { env: {} })
  const engine = createStatusEngine({ provider })
  const ctx = {
    get() { return null },
    interval() { return () => {} },
    timeout() { return () => {} }
  }
  let spawnCalls = 0
  const runner = createRunner({
    provider, engine, ctx,
    subprocess: {
      spawn() {
        spawnCalls += 1
        const out = ''
        return {
          collected: { stdout: { readFrom: () => ({ text: out }) }, stderr: { readFrom: () => ({ text: '' }) } },
          done: Promise.resolve({ exitCode: 1 }),
          terminate() {}
        }
      },
      resolveExecutable: async () => ''
    },
    // exePrefix → 一个不存在的路径：ACP 的 initialize 会很快失败（spawn 失败）
    resolveExe: async () => ['C:/definitely/no/such/acp-agent-xyz.exe'],
    getCwdFallback: () => process.cwd(),
    getSettings: () => null
  })

  const res = await runner.coreExecute({ prompt: 'hi' }, null)
  assert.equal(spawnCalls, 1, 'ACP 失败后应回落到 exec 并真的跑了一次')
  assert.ok(res.transportFallback, '必须记录 transportFallback（不许静默降级）')
  assert.equal(res.transportFallback.from, 'acp')
  assert.equal(res.transportFallback.to, 'exec')
  assert.ok(String(res.transportFallback.reason || '').length > 0, 'reason 不能为空')
})
