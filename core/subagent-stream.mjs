// core/subagent-stream.mjs — 子会话的「流式」写入（0.14.0）。
//
// 用户要求：CLI 子 agent 的回传要和 DSH 官方子代理一样**实时**（不是跑完才写一条）。
//
// 官方本地子代理的做法：执行过程中把每一步都 append 进子会话的 event log，
// 界面订阅该 log 就能边跑边出。session log 的约束（dsh-session/assertSessionEventEnvelope）：
//   · seq 必须连续（每次 append 从当前 data.seq 开始）
//   · envelope 只允许 type/seq/time/data/surfaceOp/sourceEventSeqs/ignorable
//   · 产生消息的 surface 事件（user/assistant/tool/result）必须带 surfaceOp
//   · 没有 turn/step 状态机硬校验 —— 中途 append 是合法的
//
// 设计：一次 CLI 调用 = 一个 turn。
//   · 新子会话：seed 里带 turn/start + step/start + descriptor + system/message + user/message，
//     之后流式追加 tool/call、tool/result、assistant/message，最后补 step/end + turn/end。
//   · 已有子会话（同 CLI sessionId）：open 后沿用，turn 号 +1，重新写 turn/start + step/start + user/message。
//
// 两条执行路径共用同一个 sink：
//   · exec（NDJSON 流）：每次 JSON 行 → sink.exec(ev)
//   · ACP（session/update）：每条通知 → sink.acp(update)
//
// 该模块不 import @deepseek-ai/*；全部走 ctx.get(...)。
import { randomUUID } from 'node:crypto'
import { readSubagentMap, writeSubagentMap, cliSubagentLabel, CLI_SESSION_FORMAT_VERSION, SUBAGENT_DESCRIPTOR_VERSION, CLI_SUBAGENT_PROVIDER } from './subagent-session.mjs'

/**
 * 子会话写入互斥（0.14.3）。
 *
 * 实测事故：ACP 的 stream sink 与 recordCliSubagentSession 可能**同时**对同一个 childId
 * 调 `sessionData.open(id, {mode:'write'})`，两次都从同一个 `data.seq` 起算写事件 →
 * seq 交叉、turn/end 排到 tool/call 前面（a3095fd5 就是这样）。
 * 这里按 childId 串行化「open → 写 → close」：后到者等前者写完再打开，能读到最新 seq。
 */
const writeLocks = new Map()

/** 等到该 childId 上没有正在进行的写入，返回 release 函数。 */
export function acquireChildLock(childId) {
  const key = String(childId)
  const prev = writeLocks.get(key) || Promise.resolve()
  let release
  const gate = new Promise((res) => { release = res })
  writeLocks.set(key, prev.then(() => gate))
  return prev.then(() => release)
}

/**
 * 开始一次流式 turn。返回 sink；结束时调用 sink.close() / sink.abort()。
 * 失败/服务不可用返回 null（调用方照常执行，不流式写）。
 * @param {object} ctx
 * @param {object} exec  ToolExecution（.agent.session）
 * @param {object} args  { prompt }
 * @param {{ providerId?:string, cwd?:string, label?:string, cliSessionId?:string, turn?:number }} [info]
 * @returns {Promise<object|null>} sink 或 null
 */
export async function startCliStreamTurn(ctx, exec, args, info) {
  try {
    if (!ctx || typeof ctx.get !== 'function') return null
    const agent = exec && exec.agent
    const session = agent && agent.session
    if (!session || typeof session.append !== 'function' || !session.id) return null
    const sessionData = ctx.get('sessionData')
    const agentsSvc = ctx.get('agents')
    if (!sessionData || typeof sessionData.open !== 'function') return null

    const info0 = info || {}
    const providerId = String(info0.providerId || 'cli')
    const prompt = String((args && args.prompt) || '')
    const key = info0.cliSessionId ? providerId + '::' + String(info0.cliSessionId) : ''
    const map = readSubagentMap()
    const rec = key ? map[key] : null

    if (rec && rec.childId) {
      // 已有子会话 → 下一个 turn
      const turn = Number(rec.turns || 1) + 1
      const release = await acquireChildLock(rec.childId)
      let data
      try { data = await sessionData.open(rec.childId, { mode: 'write' }) } catch (e) { release(); throw e }
      const sink = makeSink(data, { turn, prompt })
      sink._release = release
      // 补 descriptor（老记录）
      if (!rec.hasDescriptor) {
        const d = sink.rawEvent('subagent/descriptor', { version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'one-shot', provider: CLI_SUBAGENT_PROVIDER, label: rec.label || cliSubagentLabel(providerId, prompt) })
        void d
      }
      await sink.begin()
      sink._meta = { key, childId: rec.childId, turn, label: rec.label || cliSubagentLabel(providerId, prompt) }
      return sink
    }

    // 新子会话
    if (typeof sessionData.create !== 'function' || !agentsSvc || typeof agentsSvc.createFromData !== 'function') return null
    const now = Date.now()
    const childId = randomUUID()
    const label = String(info0.label || cliSubagentLabel(providerId, prompt))
    const header = { version: CLI_SESSION_FORMAT_VERSION, id: childId, createdAt: now, isSeeded: false, origin: 'subagent', parentSession: session.id }
    if (info0.cwd) header.cwd = info0.cwd
    // 0.14.4：seed 不能带「开着的 turn」。sessionData.open(mode:'write') 会对
    // 「最后事件还在 turn 里」的日志调用 interruptedTurnClosers()，自动补
    // step/end + turn/end{kind:'interrupted'}（实测 a3095fd5 / bc974a3f 的 seq 9-10）。
    // 那些 closer 会把 turn 边界提前关掉，之后流式写的事件全落在它后面、乱序。
    // 所以 seed 只放 subagent/descriptor（openTurnClosers 见不到 turn/start → 无 closer）；
    // turn 的头部（turn/start、step/start、user/message）由 await sink.begin() 在 open 之后写。
    const seed = [
      { type: 'subagent/descriptor', data: { version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'one-shot', provider: CLI_SUBAGENT_PROVIDER, label } }
    ]
    seed.forEach((e, i) => { e.seq = i; e.time = now })
    const data = await sessionData.create(header, { seed })
    const handle = await agentsSvc.createFromData(data, { mode: 'create', signal: new AbortController().signal })
    // 0.14.8：不 dispose —— 用 handle.agent.session.append() 写事件，
    // 它会触发 session/event → 投影更新 → UI 能看到（data.append 绕过了这条链路）。
    // sink.close() 时才 dispose。
    session.append('subagent/catalog', { version: 1, childId, childCreatedAt: now, mode: 'one-shot', label })
    if (key) { map[key] = { childId, turns: 1, hasDescriptor: true, label }; writeSubagentMap(map) }

    // 新建：seed 已开了 turn 1；open 写句柄接着写（seq = data.seq 之后）
    const release = await acquireChildLock(childId)
    let writeData
    try { writeData = await sessionData.open(childId, { mode: 'write' }) } catch (e) { release(); throw e }
    const sink = makeSink(writeData, { turn: 1, prompt, session: handle.agent.session, handle })
    sink._release = release
    sink._meta = { key, childId, turn: 1, label }
    await sink.begin()
    return sink
  } catch (e) { return null }
}

function makeSink(data, opts) {
  const o = opts || {}
  let seq = Number(data.seq || 0)
  const turn = Number(o.turn || 1)
  const step = 1
  let closed = false
  let textBuf = ''
  let lastFlush = 0
  let toolSeq = 0
  const toolCalls = new Map()

  async function event(type, payload, extra) {
    // 0.14.8：优先用 Session.append（触发 session/event → 投影更新 → UI 可见）。
    // 0.14.9：session.append 的 commit 只写内存，必须 flush() 才能持久化。
    // 0.14.10：flush() 是异步的，必须 await，否则异步错误被吞掉（实测 dd9c8141 仍只剩骨架）。
    if (o.session && typeof o.session.append === 'function') {
      const appendOpts = extra && extra.surfaceOp ? { surfaceOp: extra.surfaceOp } : undefined
      const ev = o.session.append(type, payload, appendOpts)
      try { await data.flush() } catch (e) { /* ignore */ }
      return ev
    }
    const ev = Object.assign({ type, seq: seq++, time: Date.now(), data: payload }, extra || {})
    data.append([ev])
    try { await data.flush() } catch (e) { /* ignore */ }
    return ev
  }
  /** 段落级写入：字符数够或间隔够就落一条 assistant/message（边跑边出字，又不至于碎片化）。 */
  async function maybeFlush() {
    if (!textBuf) return
    const now = Date.now()
    if (textBuf.length >= 200 || now - lastFlush >= 800) await flushText()
  }
  async function flushText() {
    if (!textBuf) { textBuf = ''; return }
    const text = textBuf
    textBuf = ''
    lastFlush = Date.now()
    await event('assistant/message', {
      turn, step,
      message: {
        id: randomUUID(), role: 'assistant',
        content: [{ type: 'text', text }],
        source: { kind: 'model', provider: 'cli-bridge', model: 'cli' }
      },
      stream: []
    }, { surfaceOp: 'append' })
  }

  const sink = {
    rawEvent(type, payload) { return event(type, payload) },
    /** 拿到 CLI sessionId 后调用：把子会话登记到多轮映射，后续 *_continue 能接上。 */
    bindSessionId(providerId, cliSessionId) {
      try {
        if (!cliSessionId || !sink._meta || !sink._meta.childId) return
        const p0 = String(providerId || 'cli')
        const key = p0 + '::' + String(cliSessionId)
        const m = readSubagentMap()
        m[key] = { childId: sink._meta.childId, turns: Number(sink._meta.turn || 1), hasDescriptor: true, label: sink._meta.label || '' }
        writeSubagentMap(m)
        sink._meta.key = key
      } catch (e) { /* ignore */ }
    },
    /** 已有子会话：写本 turn 的开头。 */
    async begin() {
      await event('turn/start', { turn })
      await event('step/start', { turn, step })
      // 0.14.7：turn 1 补 system/message —— 它是 UI surface 投影的第 0 号节点
      // （对话容器根）。0.14.4 改 seed 时把它删了，子会话点开只有
      // 「一次性子智能体记录」提示、没有对话（实测 session-2b4317e1）。
      // 放在 turn 内部，与 core/subagent-session.mjs 的 buildCliRunSeed 一致。
      if (turn === 1) {
        await event('system/message', {
          turn, step,
          message: { id: randomUUID(), role: 'system', content: [], source: { kind: 'system-prompt' } }
        }, { surfaceOp: 'append' })
      }
      if (o.prompt) {
        await event('user/message', {
          id: randomUUID(), role: 'user',
          content: [{ type: 'text', text: String(o.prompt) }],
          source: { kind: 'user' }
        }, { surfaceOp: 'append' })
      }
    },
    acp(update) {
      if (closed) return
      const u = update || {}
      const kind = String(u.sessionUpdate || '')
      if (kind === 'tool_call') {
        flushText()
        const callId = String(u.toolCallId || ('call-' + (++toolSeq)))
        toolCalls.set(callId, String(u.name || u.title || u.kind || 'tool'))
        event('tool/call', {
          turn, step,
          callId,
          name: String(u.name || u.title || u.kind || 'tool'),
          arguments: JSON.stringify(u.rawInput === undefined ? {} : u.rawInput)
        })
        return
      }
      if (kind === 'tool_call_update') {
        const st = String(u.status || '')
        if (st === 'completed' || st === 'failed') {
          const callId = String(u.toolCallId || '')
          event('tool/result', {
            turn, step,
            message: {
              id: randomUUID(), role: 'tool', isError: st === 'failed',
              source: { kind: 'tool', callId }, toolCallId: callId,
              content: [{ type: 'text', text: st === 'failed' ? '[tool failed]' : '[tool completed]' }]
            }
          }, { surfaceOp: 'append' })
        }
        return
      }
      if (kind === 'agent_message_chunk') {
        const c = u.content || {}
        if (c.type === 'text' && c.text) {
          // 段落级写入：字符数够或间隔够就落一条 assistant/message（边跑边出字又不碎片）
          textBuf += String(c.text)
          maybeFlush()
        }
        return
      }
      // agent_thought_chunk / plan / usage_update … 不进 surface
    },
    exec(ev) {
      if (closed || !ev || typeof ev !== 'object') return
      const type = ev.type
      const part = ev.part && typeof ev.part === 'object' ? ev.part : {}
      if (type === 'tool_use') {
        flushText()
        const st = part.state && typeof part.state === 'object' ? part.state : {}
        const status = String(st.status || '')
        const callId = String(part.id || part.callID || ('call-' + (++toolSeq)))
        toolCalls.set(callId, String(part.tool || part.name || 'tool'))
        event('tool/call', {
          turn, step, callId,
          name: String(part.tool || part.name || 'tool'),
          arguments: JSON.stringify(st.input || part.input || {})
        })
        if (status === 'completed' || status === 'failed') {
          event('tool/result', {
            turn, step,
            message: {
              id: randomUUID(), role: 'tool', isError: status === 'failed',
              source: { kind: 'tool', callId }, toolCallId: callId,
              content: [{ type: 'text', text: status === 'failed' ? '[tool failed]' : '[tool completed]' }]
            }
          }, { surfaceOp: 'append' })
        }
        return
      }
      if (type === 'text' && typeof part.text === 'string' && part.text) {
        textBuf += part.text
        maybeFlush()
        return
      }
      if (type === 'step_finish') flushText()
    },
    async close(reason) {
      if (closed || !data) return
      closed = true
      try {
        await flushText()
        await event('step/end', { turn, step })
        await event('turn/end', { turn, reason: reason || { kind: 'completed' } })
        if (sink._meta && sink._meta.label) {
          event('session/title', { title: sink._meta.label, messageSeqs: [], source: { kind: 'user' } })
        }
        await data.flush()
      } finally {
        try { await data.close() } catch (e) { /* ignore */ }
      }
      try {
        const m = readSubagentMap()
        if (sink._meta && sink._meta.key && m[sink._meta.key]) {
          m[sink._meta.key] = Object.assign({}, m[sink._meta.key], { turns: turn, hasDescriptor: true })
          writeSubagentMap(m)
        }
      } catch (e) { /* ignore */ }
      try { if (o.handle) await o.handle.dispose() } catch (e) { /* ignore */ }
      try { if (sink._release) { sink._release(); sink._release = null } } catch (e) { /* ignore */ }
    },
    async abort() {
      if (closed || !data) return
      closed = true
      try { await data.flush() } catch (e) { /* ignore */ }
      try { await data.close() } catch (e) { /* ignore */ }
      try { if (sink._release) { sink._release(); sink._release = null } } catch (e) { /* ignore */ }
    },
    get writing() { return !closed },
    get childId() { return sink._meta ? sink._meta.childId : null },
    get turn() { return turn }
  }
  return sink
}
