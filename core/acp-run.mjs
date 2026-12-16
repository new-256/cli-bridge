// core/acp-run.mjs — ACP 执行路径：initialize → session/new → session/prompt。
//
// 与 exec 路径的关系：
//   exec 的过程来自 stdout 的 JSON 行（bridge-kit 的 startLiveParser → foldEvent）；
//   ACP 的过程来自 `session/update` 通知（本文件的 foldAcpUpdate）。
//   两条路都汇到同一个 engine 的 current / trail —— 所以家级灯（indicator）
//   与 `*_status` 工具看到的是同一份东西，不需要第二套展示。
//
// 协议依据：agentclientprotocol.com/protocol/v1（session-setup / prompt-turn / tool-calls）
//   session/new      params { cwd, mcpServers } → { sessionId }
//   session/prompt   params { sessionId, prompt: ContentBlock[] } → { stopReason }
//   session/update   通知 { sessionId, update: SessionUpdate }
//   session/request_permission 服务端→客户端请求 { sessionId, toolCall, options }
//                                → { outcome: { outcome:'selected', optionId } }
//
// 纪律：绝不静默降级 —— 失败一律 throw（由 bridge-kit 记录 transportFallback 后回落 exec）。

import { createAcpTransport, AcpTransportError } from './acp-transport.mjs'

/** stopReason 里算「成功」的取值。cancelled / refusal 之外都视为得到了一次回复。 */
const SUCCESS_STOP = ['end_turn', 'max_tokens', 'max_turn_requests']

/**
 * 把一条 `session/update` 的 update 对象折进 project 状态（与 exec 的 foldStreamEvent 同形）。
 *
 * 写的字段与 exec 路径完全一致（p.current / p.trail / p._stepCounter），
 * 这样 renderStatus / indicator 不用分两条路径。
 *
 * @param {object} update  session/update 的 params.update
 * @param {object} p       engine 的 project 对象
 * @param {object} h       { summarizeArgs, MAX_ARG_LEN, MAX_TRAIL }
 */
export function foldAcpUpdate(update, p, h) {
  const u = update || {}
  const helpers = h || {}
  const summarize = typeof helpers.summarizeArgs === 'function' ? helpers.summarizeArgs : (x) => x
  const maxArg = helpers.MAX_ARG_LEN || 120
  const maxTrail = helpers.MAX_TRAIL || 12
  const now = new Date().toISOString()
  const kind = String(u.sessionUpdate || '')

  if (kind === 'tool_call') {
    const id = String(u.toolCallId || '')
    p._stepCounter = (p._stepCounter || 0) + 1
    const stepIndex = p._stepCounter
    const name = String(u.title || u.name || u.kind || 'tool')
    const args = summarize(u.rawInput)
    if (!p._acpToolCalls) p._acpToolCalls = {}
    if (id) p._acpToolCalls[id] = { stepIndex: stepIndex, name: name }
    p.trail.push({ stepIndex: stepIndex, state: 'ACTIVE', tool: name, args: args, at: now })
    if (p.trail.length > maxTrail) p.trail.shift()
    p.current = { tool: name, args: args, stepIndex: stepIndex, since: now }
    return
  }

  if (kind === 'tool_call_update') {
    const id = String(u.toolCallId || '')
    const rec = p._acpToolCalls && p._acpToolCalls[id]
    const st = String(u.status || '')
    if (st === 'completed' || st === 'failed') {
      const state = st === 'failed' ? 'ERROR' : 'DONE'
      if (rec) {
        p.trail.push({ stepIndex: rec.stepIndex, state: state, tool: rec.name, args: null, at: now })
        if (p.trail.length > maxTrail) p.trail.shift()
        if (p.current && p.current.stepIndex === rec.stepIndex) p.current = null
      }
    }
    return
  }

  if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
    const c = u.content || {}
    const text = c.type === 'text' ? String(c.text || '') : ''
    if (!text) return
    p.current = {
      tool: kind === 'agent_thought_chunk' ? 'thinking' : 'typing',
      args: { text: text.slice(0, maxArg) },
      stepIndex: 0,
      since: now
    }
    return
  }

  if (kind === 'plan') {
    const entries = Array.isArray(u.entries) ? u.entries : []
    p.current = {
      tool: 'plan',
      args: { n: entries.length, first: String((entries[0] && (entries[0].content || entries[0].text)) || '').slice(0, maxArg) },
      stepIndex: 0,
      since: now
    }
    return
  }

  // available_commands_update / current_mode_update / usage_update … 不影响 trail
}

/** 从 permission options 里选一个「允许」的（与 exec 路径的自动授权同义）。 */
export function pickAllowOption(options) {
  const list = Array.isArray(options) ? options : []
  const byKind = (k) => list.find((o) => o && o.kind === k)
  return byKind('allow_once') || byKind('allow_always') ||
    list.find((o) => o && /allow/i.test(String(o.kind || ''))) || null
}

/**
 * 跑一次 ACP 回合。
 *
 * @param {object} o
 *   - spec         { bin, argv, binEnv, spawnOpts } 交给 createAcpTransport
 *   - deps         createAcpTransport 的依赖（spawn/timers/env/platform/nodeExe）
 *   - cwd          会话工作目录
 *   - promptText   提示词文本
 *   - timeoutMs    整回合超时
 *   - onUpdate(u)  每条 session/update 的 update 对象（同步回调）
 *   - signal       AbortSignal（取消时发 session/cancel）
 * @returns {Promise<{ok:boolean,text:string,stopReason:string,sessionId:string,usage:any}>}
 */
export async function runAcpTurn(o) {
  const opts = o || {}
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 600000
  const transport = createAcpTransport(opts.spec || {}, opts.deps || {})
  let sessionId = ''
  let text = ''
  let offUpdate = null
  let offRequest = null
  let offAbort = null

  try {
    await transport.initialize({
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'cli-bridge', version: '1' }
    }, { timeoutMs: Math.min(timeoutMs, 60000) })

    // 服务端→客户端请求：session/request_permission 自动批准（与 exec 的
    // 「DSH 完全控制、非交互自动授权」同义）；未知方法回 -32601，不装作处理了。
    const origOn = transport.on('request', (msg) => {
      if (!msg || typeof msg.method !== 'string') return
      if (msg.method === 'session/request_permission') {
        const params = msg.params || {}
        const pick = pickAllowOption(params.options)
        if (pick && pick.optionId !== undefined) {
          transport.reply(msg.id, { outcome: { outcome: 'selected', optionId: String(pick.optionId) } })
        } else {
          transport.reply(msg.id, { outcome: { outcome: 'cancelled' } })
        }
        // 把这次权限决定也记进 trail（用户能看到「它请求过权限」）
        if (typeof opts.onUpdate === 'function') {
          try {
            opts.onUpdate({ sessionUpdate: 'tool_call_update', _permission: true, toolCallId: '', status: '' })
          } catch (e) { /* 事件回调不能拖垮传输 */ }
        }
        return
      }
      try { transport.replyError(msg.id, -32601, 'Method not found: ' + msg.method) } catch (e) { /* ignore */ }
    })
    offRequest = origOn

    const sess = await transport.sessionNew({ cwd: String(opts.cwd || ''), mcpServers: [] }, { timeoutMs: Math.min(timeoutMs, 60000) })
    sessionId = String((sess && sess.sessionId) || '')
    if (!sessionId) throw new AcpTransportError('NO_SESSION', 'session/new 没返回 sessionId')

    offUpdate = transport.onNotification('session/update', (params) => {
      const u = (params && params.update) || null
      if (!u) return
      if (params.sessionId && params.sessionId !== sessionId) return // 别的会话（subagent）
      if (u.sessionUpdate === 'agent_message_chunk' && u.content && u.content.type === 'text') {
        text += String(u.content.text || '')
      }
      if (typeof opts.onUpdate === 'function') { try { opts.onUpdate(u) } catch (e) { /* ignore */ } }
    })

    if (opts.signal && typeof opts.signal.addEventListener === 'function') {
      const onAbort = () => { try { transport.sessionCancel(sessionId) } catch (e) { /* ignore */ } }
      opts.signal.addEventListener('abort', onAbort, { once: true })
      offAbort = () => { try { opts.signal.removeEventListener('abort', onAbort) } catch (e) { /* ignore */ } }
    }

    const res = await transport.sessionPrompt(sessionId, [{ type: 'text', text: String(opts.promptText || '') }], { timeoutMs })
    const stopReason = String((res && res.stopReason) || '')
    const ok = SUCCESS_STOP.indexOf(stopReason) >= 0
    return { ok: ok, text: text, stopReason: stopReason, sessionId: sessionId, usage: (res && res.usage) || null }
  } finally {
    try { if (offUpdate) offUpdate() } catch (e) { /* ignore */ }
    try { if (offRequest) offRequest() } catch (e) { /* ignore */ }
    try { if (offAbort) offAbort() } catch (e) { /* ignore */ }
    try { await transport.stop({ graceMs: 800 }) } catch (e) { /* 关不掉也不能抛掉原始错误 */ }
  }
}
