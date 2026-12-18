// core/subagent-session.mjs — CLI 桥接的「可点开的本地子会话」（0.12.0）。
//
// 用户要求：CLI 子 agent 的会话要像官方的子 agent 一样，出现在 DSH 的
// 「子智能体」分栏里，并且**可点开**看这一次调用的对话记录。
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
// seed 事件的形状逐字照 dsh-deepseek-chat-import 的 LogBuilder：
//   turn/start → step/start → system/message(空) → user/message → assistant/message
//   → step/end → turn/end → session/title
//
// 该模块**不 import @deepseek-ai/***（宿主 realm 解析不到）；全部走 ctx.get(...) 拿服务。
// 任何一步失败都只是「没有子会话记录」，绝不能影响 *_run 的结果（调用方 try/catch）。
import { randomUUID } from 'node:crypto'

/** DSH session 的格式版本（dsh-session types.ts: SESSION_FORMAT_VERSION = 4）。 */
export const CLI_SESSION_FORMAT_VERSION = 4

/**
 * 构造一次 CLI 调用的 Session seed 事件（连续 seq、非递减 time）。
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

/** 短 label：给「子智能体」列表里那一行用（`opencode · 前 60 字`）。 */
export function cliSubagentLabel(providerId, prompt) {
  const text = String(prompt || '').replace(/\s+/g, ' ').trim()
  const cut = text.length > 60 ? text.slice(0, 57) + '…' : text
  return (providerId ? String(providerId) + ' · ' : '') + (cut || '(no prompt)')
}

/**
 * 一次 CLI 调用完成后，在父会话的「子智能体」目录里放一条可点开的本地子会话。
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
  if (!sessionData || typeof sessionData.create !== 'function') return null
  if (!agentsSvc || typeof agentsSvc.createFromData !== 'function') return null

  const providerId = String((info && info.providerId) || 'cli')
  const prompt = String((args && args.prompt) || '')
  const response = String(res.response || '')
  const label = String((info && info.label) || cliSubagentLabel(providerId, prompt))
  const now = Date.now()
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

  const events = buildCliRunSeed({ prompt, response, providerId, createdAt: now, endedAt: now, title: label })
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
  return id
}

/**
 * coreExecute 用的守门封装：任何异常都被吞掉（记录子会话失败绝不影响运行结果）。
 */
export async function tryRecordCliSubagentSession(ctx, exec, args, res, info) {
  try { return await recordCliSubagentSession(ctx, exec, args, res, info) } catch (e) { return null }
}
