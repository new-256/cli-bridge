// core/subagent-session.mjs — CLI 桥接的「可点开的本地子会话」（0.12.0 / 0.13.0 多轮）。
//
// 用户要求：CLI 子 agent 的会话要像官方的子 agent 一样，出现在 DSH 的
// 「子智能体」分栏里，**可点开**看对话记录，并且**多轮持久**——
// 同一 CLI 会话（sessionId）的 `*_run` → `*_continue` … 都追加到同一条子会话。
//
// DSH 的官方子代理是 Session（origin:'subagent'）+ 父会话 log 里的一条
// `subagent/catalog` 事件（subagentCatalog 投影的输入）。官方本地子代理走
// ctx.subagents 的本地 agent loop（LLM），不适合「外部 CLI 产出的对话」——
// 所以这里像 @deepseek-ai/dsh-deepseek-chat-import 那样**自己造一个 Session 记录**：
//
//   sessionData.create(header{origin:'subagent', parentSession}, { seed: events })
//   → agents.createFromData(data, { mode:'create' }) → handle.dispose()
//   → 父会话 session.append('subagent/catalog', { version:1, mode:'one-shot', label, … })
//
// 后续 turn（同一 CLI sessionId 的 *_continue）：
//   sessionData.open(childId, { mode:'write' }) → data.append(turnEvents) → flush → close
//   （turn 号 +1，seq 接着 data.seq；父子映射存 {dsh_home}/cli-bridge-subagent-sessions.json）
//
// seed 事件的形状逐字照 dsh-deepseek-chat-import 的 LogBuilder：
//   turn/start → step/start → system/message(空) → user/message → assistant/message
//   → step/end → turn/end → session/title
//
// 该模块**不 import @deepseek-ai/***（宿主 realm 解析不到）；全部走 ctx.get(...) 拿服务。
// 任何一步失败都只是「没有子会话记录」，绝不能影响 *_run 的结果（调用方 try/catch）。
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 按 childId 串行化子会话写入（与 core/subagent-stream.mjs 共用同一张锁表）。
 * 动态 import：subagent-stream 会 import 本文件，静态引入会成环。
 * 拿不到锁就返回 null —— 退化成不串行，不阻断写入。
 */
async function childLock(childId) {
  try {
    const m = await import('./subagent-stream.mjs')
    if (m && typeof m.acquireChildLock === 'function') return await m.acquireChildLock(childId)
  } catch (e) { /* ignore */ }
  return null
}

/** DSH session 的格式版本（dsh-session types.ts: SESSION_FORMAT_VERSION = 4）。 */
export const CLI_SESSION_FORMAT_VERSION = 4

/**
 * `subagent/descriptor` 事件（0.13.1）。
 *
 * 子会话的 `subagent` 投影由**子会话自己的 log** 里的 `subagent/descriptor` 事件
 * 折叠而来（dsh-subagent/descriptor.ts 的 foldSubagentDescriptor）。缺这条事件时，
 * 点开子会话会报「历史加载失败：subagent descriptor is corrupt
 * (subagent/catalog-diagnostic)」——这是 0.12/0.13.0 漏掉的一步。
 *
 * 字段按 OneShotSubagentDescriptorData（version 3 + mode 'one-shot' + provider + label）。
 */
export const SUBAGENT_DESCRIPTOR_VERSION = 3
export const CLI_SUBAGENT_PROVIDER = 'cli-bridge'

/** 多轮映射文件：{ "<providerId>::<cliSessionId>": { childId, turns } }。 */
const SUBAGENT_MAP_FILE = 'cli-bridge-subagent-sessions.json'

function dshHome(env) {
  const e = env || process.env || {}
  if (e.DSH_HOME) return String(e.DSH_HOME)
  if (process.platform === 'win32' && e.APPDATA) return join(String(e.APPDATA), 'DSH Desktop', 'dsh-home')
  if (e.HOME) return join(String(e.HOME), '.dsh')
  return ''
}

export function subagentMapPath(env) {
  const h = dshHome(env)
  return h ? join(h, SUBAGENT_MAP_FILE) : ''
}

export function readSubagentMap(env) {
  try {
    const p = subagentMapPath(env)
    if (p && existsSync(p)) {
      const j = JSON.parse(readFileSync(p, 'utf8'))
      if (j && typeof j === 'object') return j
    }
  } catch (e) { /* 坏文件 → 当空 */ }
  return {}
}

export function writeSubagentMap(map, env) {
  try {
    const p = subagentMapPath(env)
    if (!p) return
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(map, null, 1), 'utf8')
  } catch (e) { /* 写不了 → 下次按没有 */ }
}

/**
 * 构造一次 CLI 调用的 Session seed 事件（第 1 个 turn；连续 seq、非递减 time）。
 * @param {{prompt:string, response:string, providerId?:string, createdAt?:number, endedAt?:number, title?:string}} o
 * @returns {object[]} SessionEvent[]
 */
export function buildCliRunSeed(o) {
  const opt = o || {}
  const createdAt = Number.isFinite(opt.createdAt) ? opt.createdAt : Date.now()
  const endedAt = Number.isFinite(opt.endedAt) ? opt.endedAt : createdAt
  const events = []
  let seq = 0
  const add = (ev, time) => {
    events.push(Object.assign({}, ev, { seq: seq++, time: time === undefined ? createdAt : time }))
  }
  add({ type: 'turn/start', data: { turn: 1 } })
  add({ type: 'step/start', data: { turn: 1, step: 1 } })
  // 子会话自己的 subagent 描述符（必须先于第一次 request；否则点开会报 descriptor corrupt）。
  add({
    type: 'subagent/descriptor',
    data: {
      version: SUBAGENT_DESCRIPTOR_VERSION,
      mode: 'one-shot',
      provider: String(opt.provider || CLI_SUBAGENT_PROVIDER),
      ...(opt.title ? { label: String(opt.title) } : {})
    }
  })
  // 空白 system 头（照 chat-import：第 0 号 surface 节点放空 system message）。
  add({
    type: 'system/message',
    data: { turn: 1, step: 1, message: { id: randomUUID(), role: 'system', content: [], source: { kind: 'system-prompt' } } },
    surfaceOp: 'append'
  })
  add({
    type: 'user/message',
    data: { id: randomUUID(), role: 'user', content: [{ type: 'text', text: String(opt.prompt || '') }], source: { kind: 'user' } },
    surfaceOp: 'append'
  })
  add({
    type: 'assistant/message',
    data: {
      turn: 1, step: 1,
      message: {
        id: randomUUID(), role: 'assistant',
        content: [{ type: 'text', text: String(opt.response || '') }],
        source: { kind: 'model', provider: 'cli-bridge', model: String(opt.providerId || 'cli') }
      },
      stream: []
    },
    surfaceOp: 'append'
  }, endedAt)
  add({ type: 'step/end', data: { turn: 1, step: 1 } }, endedAt)
  add({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }, endedAt)
  if (opt.title) add({ type: 'session/title', data: { title: String(opt.title), messageSeqs: [], source: { kind: 'user' } } }, endedAt)
  return events
}

/**
 * 给已有的子会话追加下一个 turn（*_continue 用）。
 * @param {{turn:number, seqStart:number, prompt:string, response:string, providerId?:string, createdAt?:number, endedAt?:number}} o
 * @returns {object[]} SessionEvent[]（6 条：turn/start, step/start, user/message, assistant/message, step/end, turn/end）
 */
export function buildCliRunTurnEvents(o) {
  const opt = o || {}
  const turn = Number.isFinite(opt.turn) ? opt.turn : 2
  const seqStart = Number.isFinite(opt.seqStart) ? opt.seqStart : 0
  const t0 = Number.isFinite(opt.createdAt) ? opt.createdAt : Date.now()
  const t1 = Number.isFinite(opt.endedAt) ? opt.endedAt : t0
  const events = []
  let seq = seqStart
  const add = (ev, time) => {
    events.push(Object.assign({}, ev, { seq: seq++, time: time === undefined ? t0 : time }))
  }
  add({ type: 'turn/start', data: { turn } })
  add({ type: 'step/start', data: { turn, step: 1 } })
  add({
    type: 'user/message',
    data: { id: randomUUID(), role: 'user', content: [{ type: 'text', text: String(opt.prompt || '') }], source: { kind: 'user' } },
    surfaceOp: 'append'
  })
  add({
    type: 'assistant/message',
    data: {
      turn, step: 1,
      message: {
        id: randomUUID(), role: 'assistant',
        content: [{ type: 'text', text: String(opt.response || '') }],
        source: { kind: 'model', provider: 'cli-bridge', model: String(opt.providerId || 'cli') }
      },
      stream: []
    },
    surfaceOp: 'append'
  }, t1)
  add({ type: 'step/end', data: { turn, step: 1 } }, t1)
  add({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } }, t1)
  return events
}

/** 短 label：给「子智能体」列表里那一行用（`opencode · 前 60 字`）。 */
export function cliSubagentLabel(providerId, prompt) {
  const text = String(prompt || '').replace(/\s+/g, ' ').trim()
  const cut = text.length > 60 ? text.slice(0, 57) + '…' : text
  return (providerId ? String(providerId) + ' · ' : '') + (cut || '(no prompt)')
}

/**
 * 一次 CLI 调用完成后，在父会话的「子智能体」目录里放一条可点开的本地子会话。
 * 同一 CLI sessionId 的后续调用 → 追加 turn 到**同一条**子会话（多轮持久）。
 *
 * @param {object} ctx   preset 的 ctx（有 get(...)）
 * @param {object} exec  ToolExecution（.agent 是调用它的 Agent）
 * @param {object} args  工具参数（.prompt）
 * @param {object} res   coreExecute 的返回值（.response 是 CLI 的回答）
 * @param {{providerId?:string, cwd?:string, label?:string}} [info]
 * @returns {Promise<string|null>} 子 SessionId；不可用/失败返回 null
 */
export async function recordCliSubagentSession(ctx, exec, args, res, info) {
  if (!ctx || typeof ctx.get !== 'function') return null
  if (!res || !res.ok || res.background) return null
  const agent = exec && exec.agent
  const session = agent && agent.session
  if (!session || typeof session.append !== 'function') return null
  if (typeof session.id !== 'string' || !session.id) return null

  const sessionData = ctx.get('sessionData')
  const agentsSvc = ctx.get('agents')
  // 追加路径只需要 open（多轮）；新建路径才要 create + agents.createFromData。
  if (!sessionData) return null
  const canAppend = typeof sessionData.open === 'function'
  const canCreate = typeof sessionData.create === 'function' && !!agentsSvc && typeof agentsSvc.createFromData === 'function'
  if (!canAppend && !canCreate) return null

  // 流式路径（core/subagent-stream.mjs）已在执行过程中把 turn 写完 → 这里只更新映射计数，不重复追加。
  const streamTurn = info && info.streamTurn ? info.streamTurn : null

  const providerId = String((info && info.providerId) || 'cli')
  const prompt = String((args && args.prompt) || '')
  const response = String(res.response || '')
  const label = String((info && info.label) || cliSubagentLabel(providerId, prompt))
  const now = Date.now()
  const key = res.sessionId ? providerId + '::' + String(res.sessionId) : ''

  // ── 多轮：这个 CLI 会话已有子会话 → 追加下一个 turn ─────────────────────
  if (key) {
    const map0 = readSubagentMap()
    const rec = map0[key]
    if (rec && rec.childId && canAppend) {
      // 流式路径已经写完这个 turn（sink.close() 已把 turns 写成最终值）→ 直接返回，
      // **不再 +1**，否则会和 sink 的计数叠成 3/4。
      if (streamTurn && streamTurn.completed) return rec.childId
      try {
        const release = await childLock(rec.childId)
        let data
        try { data = await sessionData.open(rec.childId, { mode: 'write' }) } catch (e) { if (release) release(); throw e }
        const turn = Number(rec.turns || 1) + 1
        const events = buildCliRunTurnEvents({ turn, seqStart: Number(data.seq || 0), createdAt: now, endedAt: now, prompt, response, providerId })
        // 0.13.0 及更早建的子会话缺 subagent/descriptor（会导致点开时
        // 「subagent descriptor is corrupt」）—— 追加 turn 时顺手补上。
        if (!rec.hasDescriptor) {
          events.unshift(Object.assign({
            type: 'subagent/descriptor',
            data: { version: SUBAGENT_DESCRIPTOR_VERSION, mode: 'one-shot', provider: CLI_SUBAGENT_PROVIDER, label: rec.label || label }
          }, { seq: Number(data.seq || 0), time: now }))
          // 上面 unshift 的那条占用了 seqStart，其余整体后移一位
          events.forEach((e, i) => { e.seq = Number(data.seq || 0) + i })
        }
        data.append(events)
        await data.flush()
        await data.close()
        if (release) release()
        writeSubagentMap(Object.assign(map0, { [key]: Object.assign({}, rec, { turns: turn, hasDescriptor: true }) }))
        return rec.childId
      } catch (e) { /* 追加失败 → 退回到新建一条（不丢这次调用） */ }
    }
  }

  // ── 第一次在这个 CLI 会话上调用 → 新建子会话 ───────────────────────────
  // 流式路径若已建好并写完，这里不该再建。
  if (streamTurn && streamTurn.completed) return null
  const id = randomUUID()
  const header = {
    version: CLI_SESSION_FORMAT_VERSION,
    id,
    createdAt: now,
    isSeeded: false,
    origin: 'subagent',
    parentSession: session.id
  }
  const cwd = (info && info.cwd) || undefined
  if (cwd) header.cwd = cwd

  const events = buildCliRunSeed({ prompt, response, providerId, provider: CLI_SUBAGENT_PROVIDER, createdAt: now, endedAt: now, title: label })
  const data = await sessionData.create(header, { seed: events })
  const handle = await agentsSvc.createFromData(data, { mode: 'create', signal: new AbortController().signal })
  try { await handle.dispose() } catch (e) { /* 已创建的会话记录还在 */ }

  // 父会话的 subagentCatalog 投影输入：version 1 的 one-shot 本地条目
  // （v3 的 name 只对 continuable/external 开放；one-shot 没有 name 字段）。
  session.append('subagent/catalog', {
    version: 1,
    childId: id,
    childCreatedAt: now,
    mode: 'one-shot',
    label
  })
  // hasDescriptor: true —— 新建的子会话 seed 里已经带了 subagent/descriptor，
  // 后续追加 turn 时不必再补（否则每轮都会重复插一条）。
  if (key) writeSubagentMap(Object.assign(readSubagentMap(), { [key]: { childId: id, turns: 1, hasDescriptor: true, label } }))
  return id
}

/**
 * coreExecute 用的守门封装：任何异常都被吞掉（记录子会话失败绝不影响运行结果）。
 */
export async function tryRecordCliSubagentSession(ctx, exec, args, res, info) {
  try { return await recordCliSubagentSession(ctx, exec, args, res, info) } catch (e) { return null }
}
