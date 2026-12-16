// tests/acp/fixtures/fake-acp-agent.mjs — 假 ACP agent：说 JSON-RPC 2.0 over stdio。
//
// 行为：
//   initialize            → { protocolVersion:1, agentCapabilities:{ loadSession:true } }
//   session/new           → { sessionId: 'sess-fake-<n>' }
//   session/prompt        → 先发 session/request_permission 等客户端回应，
//                           再发 tool_call / tool_call_update / agent_message_chunk，
//                           最后 result { stopReason:'end_turn' }
//   session/cancel        → 通知，忽略
//
// 客户端给 permission 的 outcome 会被回显到 agent_message_chunk 里，供断言。
import readline from 'node:readline'

const rl = readline.createInterface({ input: process.stdin })
let n = 0
let pendingPerm = null
let promptMsg = null

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n') }

rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch (e) { return }
  if (!msg || typeof msg !== 'object') return

  // 客户端对 session/request_permission 的回应
  if (pendingPerm && msg.id === pendingPerm) {
    pendingPerm = null
    const outcome = msg.result && msg.result.outcome
    const picked = outcome && outcome.outcome === 'selected' ? String(outcome.optionId || '') : 'cancelled'
    const sid = promptMsg.params.sessionId
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'fake-tool', kind: 'read', status: 'pending' } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' } } })
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello from fake (perm=' + picked + ')' } } } })
    send({ jsonrpc: '2.0', id: promptMsg.id, result: { stopReason: 'end_turn' } })
    promptMsg = null
    return
  }

  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    return
  }
  if (msg.method === 'session/new') {
    n += 1
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-fake-' + n } })
    return
  }
  if (msg.method === 'session/prompt') {
    promptMsg = msg
    pendingPerm = 9001
    const sid = msg.params.sessionId
    send({ jsonrpc: '2.0', id: 9001, method: 'session/request_permission', params: {
      sessionId: sid,
      toolCall: { toolCallId: 'call-1' },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }
      ]
    } })
    return
  }
  if (msg.method === 'session/cancel') return
  if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } })
  }
})
