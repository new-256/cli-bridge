// tests/keystone/cli-subagent-stream.test.mjs — 子会话「流式写入」闸门（0.14.0）。
//
// 用户要求：CLI 子 agent 回传要和 DSH 官方子代理一样**实时**（边跑边出，不是跑完才写）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startCliStreamTurn } from '../../core/subagent-stream.mjs'
import { readSubagentMap } from '../../core/subagent-session.mjs'

function mkHost() {
  const records = []
  const catalogs = []
  const sessionData = {
    async create(header, opts) {
      const rec = { header, seq: 0, events: [], closed: false, flushed: false }
      for (const e of opts.seed || []) { rec.events.push(e); rec.seq = e.seq + 1 }
      records.push(rec)
      return mkData(rec)
    },
    async open(id) {
      const rec = records.find((r) => r.header.id === id)
      if (!rec) throw new Error('unknown session ' + id)
      return mkData(rec)
    }
  }
  function mkData(rec) {
    return {
      get seq() { return rec.seq },
      append(evs) { for (const e of evs) { rec.events.push(e); rec.seq = e.seq + 1 } },
      async flush() { rec.flushed = true },
      async close() { rec.closed = true },
      readEvents: async () => rec.events,
      eventAt: (i) => rec.events[i]
    }
  }
  const agents = {
    async createFromData() {
      return {
        agent: {
          id: 'stub-agent',
          session: {
            id: 'stub-session',
            // Session.append(type, data, opts) — 写到最后创建的记录（桩简化）
            append(type, data, opts) {
              const rec = records[records.length - 1]
              if (rec) {
                rec.events.push({ type, data, seq: rec.seq++, time: Date.now(), surfaceOp: opts && opts.surfaceOp })
              }
            }
          }
        },
        dispose: async () => {}
      }
    }
  }
  const ctx = {
    get(k) {
      if (k === 'sessionData') return sessionData
      if (k === 'agents') return agents
      return undefined
    }
  }
  const session = { id: 'parent-1', append: (type, data) => catalogs.push({ type, data }) }
  const exec = { agent: { id: 'parent-1', session } }
  return { ctx, exec, records, catalogs }
}

test('流式：ACP 的每条 session/update 都即时落到子会话 log（不是跑完才写）', async () => {
  const home = join(tmpdir(), 'clb-stream-' + process.pid + '-' + Date.now())
  mkdirSync(home, { recursive: true })
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, exec, records, catalogs } = mkHost()
    const sink = await startCliStreamTurn(ctx, exec, { prompt: 'do it' }, { providerId: 'opencode', cwd: 'C:/w' })
    assert.ok(sink, 'sink created')
    assert.equal(records.length, 1, 'child session created')
    const rec = records[0]
    assert.equal(rec.header.origin, 'subagent')
    assert.equal(rec.header.parentSession, 'parent-1')
    // seed 已含 descriptor + turn/step 头 + user 消息
    assert.equal(rec.events.some((e) => e.type === 'subagent/descriptor'), true)
    assert.equal(catalogs.length, 1, 'parent catalog appended')
    assert.equal(catalogs[0].type, 'subagent/catalog')

    const afterSeed = rec.events.length
    // 模拟 ACP 流：tool_call → tool_call_update → 文本 chunk
    sink.acp({ sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'read', rawInput: { path: 'a.txt' } })
    assert.equal(rec.events.length, afterSeed + 1, 'tool_call written immediately')
    assert.equal(rec.events[rec.events.length - 1].type, 'tool/call')

    sink.acp({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' })
    assert.equal(rec.events[rec.events.length - 1].type, 'tool/result', 'tool result written immediately')

    sink.acp({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello from the CLI' } })
    // 200 字符阈值/800ms 节流：小片段可能留在 buffer，close 时落盘
    await sink.acp({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '!'.repeat(220) } })
    const hasText = rec.events.some((e) => e.type === 'assistant/message')
    assert.equal(hasText, true, 'assistant text flushed by size threshold')

    await sink.close()
    const types = rec.events.map((e) => e.type)
    assert.equal(types[types.length - 1], 'session/title', 'title appended at close')
    assert.equal(types[types.length - 2], 'turn/end', 'turn closed')
    assert.equal(types[types.length - 3], 'step/end', 'step closed')
    assert.equal(rec.closed, true, 'write handle closed')
    assert.equal(rec.flushed, true, 'flushed')
    // seq 连续
    rec.events.forEach((e, i) => assert.equal(e.seq, i, 'seq contiguous at ' + i))
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev
  }
})

test('流式：exec NDJSON（tool_use / text / step_finish）写进子会话', async () => {
  const home = join(tmpdir(), 'clb-stream2-' + process.pid + '-' + Date.now())
  mkdirSync(home, { recursive: true })
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, exec, records } = mkHost()
    const sink = await startCliStreamTurn(ctx, exec, { prompt: 'p' }, { providerId: 'opencode' })
    const rec = records[0]
    const base = rec.events.length
    sink.exec({ type: 'tool_use', part: { id: 't1', tool: 'bash', state: { status: 'completed', input: { command: 'ls' } } } })
    assert.equal(rec.events[base].type, 'tool/call')
    assert.equal(rec.events[base + 1].type, 'tool/result')
    sink.exec({ type: 'text', part: { text: 'x'.repeat(250) } })
    assert.equal(rec.events[base + 2].type, 'assistant/message')
    await sink.close()
    assert.equal(rec.events[rec.events.length - 1].type, 'session/title')
    assert.equal(rec.events[rec.events.length - 2].type, 'turn/end')
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev
  }
})

test('流式：同一 CLI sessionId 的第二次调用复用子会话（不新建）', async () => {
  const home = join(tmpdir(), 'clb-stream3-' + process.pid + '-' + Date.now())
  mkdirSync(home, { recursive: true })
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, exec, records } = mkHost()
    const s1 = await startCliStreamTurn(ctx, exec, { prompt: 'first' }, { providerId: 'opencode', cliSessionId: 'ses-1' })
    assert.ok(s1)
    assert.equal(records.length, 1)
    const id = records[0].header.id
    await s1.close()

    const s2 = await startCliStreamTurn(ctx, exec, { prompt: 'second' }, { providerId: 'opencode', cliSessionId: 'ses-1' })
    assert.ok(s2)
    assert.equal(records.length, 1, 'no new child session')
    assert.equal(s2.childId, id, 'same child')
    assert.equal(s2.turn, 2, 'turn number advanced')
    await s2.close()
    const turns = records[0].events.filter((e) => e.type === 'turn/start').map((e) => e.data.turn)
    assert.deepEqual(turns, [1, 2], 'two turns in one child session')
    assert.equal(readSubagentMap()['opencode::ses-1'].turns, 2)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev
  }
})

test('bridge-kit 把流式接进了 ACP 与 exec 两条路径（源码闸门）', async () => {
  const { readFileSync } = await import('node:fs')
  const s = readFileSync(new URL('../../core/bridge-kit.mjs', import.meta.url), 'utf8')
  assert.match(s, /import\('\.\/subagent-stream\.mjs'\)/, 'dynamic import of stream module')
  assert.match(s, /streamSink\.acp\(u\)/, 'ACP onUpdate feeds the sink')
  assert.match(s, /if \(sink\) sink\.exec\(ev\)/, 'exec NDJSON feeds the sink')
  assert.match(s, /startLiveParser\(handle, cwd, sink\)/, 'live parser receives the sink')
  assert.match(s, /await finishStream\(!!r\.ok\)/, 'ACP closes the stream')
  assert.match(s, /await finishStream\(!!\(res && res\.ok\)\)/, 'exec closes the stream')
  assert.match(s, /streamSink\.bindSessionId\(/, 'bindSessionId maps the CLI session')
  assert.match(s, /streamTurn: \{ completed:/, 'recordCliSubagent told the turn is already written')
})

test('并发写同一个 childId 会串行（seq 不交叉）', async () => {
  // 实测事故（a3095fd5）：ACP 的 stream sink 与 recordCliSubagentSession 同时对同一个
  // childId 调 open()，两次都从同一个 data.seq 起算 → seq 交叉、turn/end 排到 tool/call 前。
  const { acquireChildLock } = await import('../../core/subagent-stream.mjs')
  const order = []
  const rel1 = await acquireChildLock('child-x')
  order.push('A-locked')
  const p2 = acquireChildLock('child-x').then((rel2) => {
    order.push('B-locked')
    return rel2
  })
  // 让 B 有机会抢锁
  await new Promise((r) => setTimeout(r, 30))
  assert.deepEqual(order, ['A-locked'], 'B must wait while A holds the lock')
  rel1()
  const rel2 = await p2
  assert.deepEqual(order, ['A-locked', 'B-locked'], 'B acquires after A releases')
  rel2()
})

test('不同 childId 互不阻塞', async () => {
  const { acquireChildLock } = await import('../../core/subagent-stream.mjs')
  const r1 = await acquireChildLock('child-p')
  let got = false
  const p2 = acquireChildLock('child-q').then((r) => { got = true; return r })
  const rel2 = await p2
  assert.equal(got, true, 'another child is not blocked')
  r1(); rel2()
})

test('新子会话 seed 不再带 turn/start（避免 openWrite 的 interrupted closer 插进半截 turn）', async () => {
  const { readFileSync } = await import('node:fs')
  const s = readFileSync(new URL('../../core/subagent-stream.mjs', import.meta.url), 'utf8')
  const i = s.indexOf('const seed = [')
  const j = s.indexOf(']', i)
  const block = s.slice(i, j)
  assert.equal(block.includes('turn/start'), false, 'seed must not start an open turn')
  assert.equal(block.includes('subagent/descriptor'), true, 'seed still carries the descriptor')
  assert.match(s, /sink\.begin\(\)/, 'turn head is written by sink.begin() after open')
  assert.match(s, /const sink = makeSink\(writeData, \{ turn: 1, prompt, session: handle\.agent\.session, handle \}\)/, 'session passed to makeSink')
})

test('streamBound 声明在 createRunner 作用域（不在 coreExecute 里，否则 record 引用会 ReferenceError）', async () => {
  const { readFileSync } = await import('node:fs')
  const s = readFileSync(new URL('../../core/bridge-kit.mjs', import.meta.url), 'utf8')
  assert.match(s, /\n  let built_env = null\n  let streamBound = false/, 'outer declaration next to built_env')
  assert.match(s, /\n    let streamSink = null\n    streamBound = false\n/, 'coreExecute resets it per call')
  assert.match(s, /streamTurn: \{ completed: !!r\.ok && streamBound \}/, 'ACP completed only when streamBound')
  assert.match(s, /streamTurn: \{ completed: !!\(res && res\.ok\) && streamBound \}/, 'exec completed only when streamBound')
})
