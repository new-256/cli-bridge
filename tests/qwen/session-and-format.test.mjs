// tests/qwen/session-and-format.test.mjs — qwen 的 stream-json 解析与续接语义。
//
// 这些断言全部来自**真实调用**（2026-12-14，本机 qwen 0.30.0 + 第三方 API）：
//   - qwen --output-format stream-json 输出是**多行 NDJSON**，最终结果在
//     `{"type":"result", "result":"...", "session_id":"..."}` 那一行；
//   - 不加 `--chat-recording` 时历史不落盘，续接必然拿不到上下文；
//   - `--continue` 接「最近一次会话」，连续调用会接错（实测接到无关会话）；
//   - `--resume <sessionId>` 精确续接，session_id 保持不变。
//
// 这些不是设计推测，是踩过坑之后钉下来的行为，改动它们等于改对外语义。
import test from 'node:test'
import assert from 'node:assert/strict'
import defineQwen from '../../providers/qwen.mjs'

const P = defineQwen({ env: {} })

/** 一段真实形态的 qwen stream-json 输出（裁剪过，保留关键帧）。 */
const REAL_OUTPUT = [
  '{"type":"system","subtype":"init","uuid":"u1","session_id":"sid-1","cwd":"C:\\\\work","model":"auto/x","permission_mode":"default"}',
  '{"type":"stream_event","uuid":"u2","session_id":"sid-1","event":{"type":"goal_state"}}',
  '{"type":"assistant","uuid":"u3","session_id":"sid-1","message":{"role":"assistant","content":[{"type":"text","text":"你好"}]}}',
  '{"type":"result","subtype":"success","uuid":"u4","session_id":"sid-1","is_error":false,"result":"你好","num_turns":1,"usage":{"total_tokens":12224}}'
].join('\n')

test('parseJson：多行 NDJSON 取最终 result 帧，不是第一帧', () => {
  const p = P.parseJson(REAL_OUTPUT)
  assert.ok(p, '必须解析出结果')
  assert.equal(p.type, 'result', '应取 type=result 那一帧')
  assert.equal(p.result, '你好')
  assert.equal(p.session_id, 'sid-1')
})

test('parseJson：stderr 混进 stdout 的警告行不影响解析', () => {
  // 真实场景：qwen 会往输出里混 Node 版本警告与 MCP 启动失败警告。
  const noisy = [
    'Warning: Node.js 24.4.0 can cause high temporary memory usage during shell safety checks.',
    'Warning: MCP server(s) failed to start: magpie, 9remote. Continuing with built-in tools.',
    REAL_OUTPUT
  ].join('\n')
  const p = P.parseJson(noisy)
  assert.equal(p.type, 'result')
  assert.equal(p.result, '你好')
})

test('parseJson：空输入 / 纯垃圾输入返回 null，不抛错', () => {
  for (const bad of ['', '   ', 'not json', '{"partial":', 'null']) {
    assert.doesNotThrow(() => P.parseJson(bad))
  }
  assert.equal(P.parseJson(''), null)
})

test('buildResult：成功帧 → status ok + text + sessionId', () => {
  const r = P.buildResult(P.parseJson(REAL_OUTPUT), { exitCode: 0 })
  assert.equal(r.status, 'ok')
  assert.equal(r.text, '你好')
  assert.equal(r.sessionId, 'sid-1')
})

test('buildResult：非零退出码 → 不是 ok（即便有 result 文本）', () => {
  const r = P.buildResult(P.parseJson(REAL_OUTPUT), { exitCode: 1 })
  assert.notEqual(r.status, 'ok')
})

test('buildArgv：默认带 --chat-recording（否则续接必然失效）', () => {
  const b = P.buildArgv(['qwen'], { prompt: 'hi' })
  assert.ok(b.argv.includes('--chat-recording'),
    '默认必须开记录：不开则 --continue/--resume 拿不到历史（实测）')
  assert.ok(b.argv.includes('--output-format'))
  assert.equal(b.argv[b.argv.indexOf('--output-format') + 1], 'stream-json')
})

test('buildArgv：sessionId → --resume（精确续接），不是 --continue', () => {
  const b = P.buildArgv(['qwen'], { prompt: 'hi', sessionId: 'sid-9' })
  const i = b.argv.indexOf('--resume')
  assert.ok(i >= 0, '有 sessionId 时必须用 --resume')
  assert.equal(b.argv[i + 1], 'sid-9')
  assert.ok(!b.argv.includes('--continue'),
    '有 sessionId 时不得同时给 --continue（实测会接错会话）')
})

test('buildArgv：只有 continueLatest 时才用 --continue', () => {
  const b = P.buildArgv(['qwen'], { prompt: 'hi', continueLatest: true })
  assert.ok(b.argv.includes('--continue'))
  assert.ok(!b.argv.includes('--resume'))
})

test('buildArgv：--continue 路径在结果里带风险提示', () => {
  // qwen --continue 接「最近一次」，连续调用会接错。必须让调用方看得见。
  const r = P.buildResult(P.parseJson(REAL_OUTPUT), { exitCode: 0, usedContinue: true })
  assert.ok(r.sessionWarning, '--continue 必须带 sessionWarning')
  assert.match(r.sessionWarning, /最近一次/)
})

test('buildArgv：未知 approvalMode 响亮失败，不悄悄塞给 CLI', () => {
  assert.throws(() => P.buildArgv(['qwen'], { prompt: 'x', approvalMode: 'nonsense' }), /未知 approvalMode/)
})

test('buildArgv：prompt 是末尾位置参数（不能被选项吞掉）', () => {
  const b = P.buildArgv(['qwen'], { prompt: 'do the thing', model: 'm1' })
  assert.equal(b.argv[b.argv.length - 1], 'do the thing')
})

test('buildArgv：timeoutSec 透传，非法值回落到默认', () => {
  assert.equal(P.buildArgv(['qwen'], { prompt: 'x', timeoutSec: 120 }).timeoutSec, 120)
  assert.equal(P.buildArgv(['qwen'], { prompt: 'x' }).timeoutSec, 600)
  assert.equal(P.buildArgv(['qwen'], { prompt: 'x', timeoutSec: 0 }).timeoutSec, 600)
})
