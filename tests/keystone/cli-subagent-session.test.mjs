// tests/keystone/cli-subagent-session.test.mjs — CLI 调用的「可点开本地子会话」闸门。
//
// 0.12.0：一次成功的 *_run 之后，要在父会话的「子智能体」分栏里放一条可点开的
// 本地子会话（Session origin:'subagent' + 父会话 subagent/catalog 事件）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCliRunSeed, buildCliRunTurnEvents, cliSubagentLabel, recordCliSubagentSession, readSubagentMap, CLI_SESSION_FORMAT_VERSION } from '../../core/subagent-session.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

test('buildCliRunSeed：seq 连续、time 非递减、turn 结构完整（turn/start..turn/end）', () => {
  const ev = buildCliRunSeed({ prompt: 'do it', response: 'done', providerId: 'opencode', createdAt: 1000, endedAt: 2000, title: 'opencode · do it' })
  assert.equal(ev.length, 8)
  ev.forEach((e, i) => {
    assert.equal(e.seq, i, 'seq contiguous')
    assert.equal(typeof e.time, 'number')
    if (i > 0) assert.ok(e.time >= ev[i - 1].time, 'time non-decreasing')
  })
  assert.deepEqual(ev.map((e) => e.type), ['turn/start', 'step/start', 'system/message', 'user/message', 'assistant/message', 'step/end', 'turn/end', 'session/title'])
  assert.equal(ev[0].data.turn, 1)
  assert.equal(ev[3].data.role, 'user')
  assert.deepEqual(ev[3].data.content, [{ type: 'text', text: 'do it' }])
  assert.equal(ev[4].data.message.role, 'assistant')
  assert.deepEqual(ev[4].data.message.content, [{ type: 'text', text: 'done' }])
  assert.equal(ev[4].data.message.source.kind, 'model')
  assert.equal(ev[6].data.reason.kind, 'completed')
  assert.equal(ev[7].data.title, 'opencode · do it')
})

test('buildCliRunSeed：不带 title 时不出 session/title 事件（7 条）', () => {
  const ev = buildCliRunSeed({ prompt: 'p', response: 'r' })
  assert.equal(ev.length, 7)
  assert.equal(ev.some((e) => e.type === 'session/title'), false)
})

test('cliSubagentLabel：provider + 提示词前 60 字（压空白）', () => {
  const s = cliSubagentLabel('opencode', '  hello   world  ')
  assert.equal(s, 'opencode · hello world')
  const long = cliSubagentLabel('qoder', 'x'.repeat(300))
  assert.ok(long.length <= 60 + 20)
  assert.ok(long.endsWith('…'))
})

function mkHost() {
  const calls = { create: null, dispose: 0, append: null }
  const ctx = {
    get(k) {
      if (k === 'sessionData') return { create: async (header, opts) => { calls.create = { header, opts }; return { header } } }
      if (k === 'agents') return { createFromData: async (data, opts) => { calls.createFromData = { data, opts }; return { dispose: async () => { calls.dispose++ } } } }
      return undefined
    }
  }
  const session = { id: 'parent-session-1', append: (type, data) => { calls.append = { type, data } } }
  const exec = { agent: { id: 'parent-session-1', session } }
  return { ctx, exec, calls }
}

test('recordCliSubagentSession：建 origin:subagent + parentSession 的 Session，父会话加 subagent/catalog', async () => {
  const { ctx, exec, calls } = mkHost()
  const id = await recordCliSubagentSession(ctx, exec, { prompt: 'do it' }, { ok: true, response: 'done' }, { providerId: 'opencode', cwd: 'C:/work' })
  assert.equal(typeof id, 'string')
  assert.equal(calls.create.header.id, id)
  assert.equal(calls.create.header.version, CLI_SESSION_FORMAT_VERSION)
  assert.equal(calls.create.header.origin, 'subagent')
  assert.equal(calls.create.header.parentSession, 'parent-session-1')
  assert.equal(calls.create.header.isSeeded, false)
  assert.equal(calls.create.header.cwd, 'C:/work')
  assert.equal(Array.isArray(calls.create.opts.seed), true)
  assert.equal(calls.create.opts.seed.length, 8)
  assert.equal(calls.dispose, 1, 'createFromData handle disposed')
  assert.equal(calls.append.type, 'subagent/catalog')
  assert.equal(calls.append.data.version, 1)
  assert.equal(calls.append.data.mode, 'one-shot')
  assert.equal(calls.append.data.childId, id)
  assert.equal(calls.append.data.childCreatedAt, calls.create.header.createdAt)
  assert.equal(calls.append.data.label, 'opencode · do it')
})

test('recordCliSubagentSession：失败/后台/无 agent → 不造会话', async () => {
  const h = mkHost()
  assert.equal(await recordCliSubagentSession(h.ctx, h.exec, { prompt: 'x' }, { ok: false, response: '' }), null)
  assert.equal(await recordCliSubagentSession(h.ctx, h.exec, { prompt: 'x' }, { ok: true, background: true }), null)
  assert.equal(await recordCliSubagentSession(h.ctx, {}, { prompt: 'x' }, { ok: true, response: 'y' }), null)
  assert.equal(h.calls.create, null)
  assert.equal(h.calls.append, null)
})

test('bridge-kit coreExecute 接上了子会话记录（源码闸门）', () => {
  const s = readFileSync(join(ROOT, 'core', 'bridge-kit.mjs'), 'utf8')
  assert.match(s, /async function recordCliSubagent\(/, 'recordCliSubagent helper exists')
  assert.match(s, /import\('\.\/subagent-session\.mjs'\)/, 'dynamic import of subagent-session')
  assert.match(s, /tryRecordCliSubagentSession\(ctx, exec, args, res, \{ providerId: provider\.id, cwd: cwd \}\)/, 'passes provider id + cwd')
  // 三处成功路径都要接：acp / 主 exec / background
  const hits = s.split('\n').filter((l) => l.includes('recordCliSubagent(') && !l.includes('function recordCliSubagent'))
  assert.ok(hits.length >= 4, 'hook at acp, exec, background, provider.execute paths')

  const m = readFileSync(join(ROOT, 'core', 'subagent-session.mjs'), 'utf8')
  assert.match(m, /origin: 'subagent'/, 'child session origin subagent')
  assert.match(m, /parentSession: session\.id/, 'child links to parent session')
  assert.match(m, /subagent\/catalog/, 'parent catalog event appended')
})

test('buildCliRunTurnEvents：追加 turn（6 条，seq 从 seqStart 起，turn 号递增）', () => {
  const ev = buildCliRunTurnEvents({ turn: 2, seqStart: 8, prompt: 'follow up', response: 'answer', providerId: 'opencode', createdAt: 3000, endedAt: 4000 })
  assert.equal(ev.length, 6)
  assert.deepEqual(ev.map((e) => e.seq), [8, 9, 10, 11, 12, 13])
  assert.deepEqual(ev.map((e) => e.type), ['turn/start', 'step/start', 'user/message', 'assistant/message', 'step/end', 'turn/end'])
  assert.equal(ev[0].data.turn, 2)
  assert.equal(ev[2].data.content[0].text, 'follow up')
  assert.equal(ev[3].data.message.content[0].text, 'answer')
  assert.equal(ev[5].data.reason.kind, 'completed')
})

test('多轮：同 CLI sessionId 的第二次调用 → 追加 turn 到同一条子会话（不再新建）', async () => {
  const tmp = join(tmpdir(), 'clb-subagent-map-' + process.pid + '-' + Date.now())
  mkdirSync(tmp, { recursive: true })
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  try {
    let appends = []
    let opened = null
    const ctx = {
      get(k) {
        if (k === 'sessionData') return {
          create: async (h, o) => ({ header: h }),
          open: async (id, o) => { opened = { id, o }; return { seq: 8, append: (ev) => appends.push(...ev), flush: async () => {}, close: async () => {} } }
        }
        if (k === 'agents') return { createFromData: async () => ({ dispose: async () => {} }) }
        return undefined
      }
    }
    const session = { id: 'parent-x', append: () => {} }
    const exec = { agent: { id: 'parent-x', session } }

    const id1 = await recordCliSubagentSession(ctx, exec, { prompt: 'first' }, { ok: true, response: 'r1', sessionId: 'cli-sess-1' }, { providerId: 'opencode' })
    assert.ok(id1)
    let map = readSubagentMap()
    assert.deepEqual(map['opencode::cli-sess-1'], { childId: id1, turns: 1 })

    const id2 = await recordCliSubagentSession(ctx, exec, { prompt: 'second' }, { ok: true, response: 'r2', sessionId: 'cli-sess-1' }, { providerId: 'opencode' })
    assert.equal(id2, id1, 'same child session reused')
    assert.equal(opened.id, id1)
    assert.deepEqual(opened.o, { mode: 'write' })
    assert.equal(appends.length, 6)
    assert.equal(appends[0].seq, 8)
    assert.equal(appends[0].data.turn, 2)
    map = readSubagentMap()
    assert.equal(map['opencode::cli-sess-1'].turns, 2)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev
  }
})
