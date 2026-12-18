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
import { buildCliRunSeed, buildCliRunTurnEvents, cliSubagentLabel, recordCliSubagentSession, readSubagentMap, writeSubagentMap, CLI_SESSION_FORMAT_VERSION } from '../../core/subagent-session.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

test('buildCliRunSeed：seq 连续、time 非递减、turn 结构完整（turn/start..turn/end）', () => {
  const ev = buildCliRunSeed({ prompt: 'do it', response: 'done', providerId: 'opencode', createdAt: 1000, endedAt: 2000, title: 'opencode · do it' })
  assert.equal(ev.length, 9)
  ev.forEach((e, i) => {
    assert.equal(e.seq, i, 'seq contiguous')
    assert.equal(typeof e.time, 'number')
    if (i > 0) assert.ok(e.time >= ev[i - 1].time, 'time non-decreasing')
  })
  assert.deepEqual(ev.map((e) => e.type), ['turn/start', 'step/start', 'subagent/descriptor', 'system/message', 'user/message', 'assistant/message', 'step/end', 'turn/end', 'session/title'])
  // descriptor 必须存在且形状合规（缺了它，点开子会话会报 descriptor is corrupt）
  assert.deepEqual(ev[2].data, { version: 3, mode: 'one-shot', provider: 'cli-bridge', label: 'opencode · do it' })
  assert.equal(ev[0].data.turn, 1)
  assert.equal(ev[4].data.role, 'user')
  assert.deepEqual(ev[4].data.content, [{ type: 'text', text: 'do it' }])
  assert.equal(ev[5].data.message.role, 'assistant')
  assert.deepEqual(ev[5].data.message.content, [{ type: 'text', text: 'done' }])
  assert.equal(ev[5].data.message.source.kind, 'model')
  assert.equal(ev[7].data.reason.kind, 'completed')
  assert.equal(ev[8].data.title, 'opencode · do it')
})

test('buildCliRunSeed：不带 title 时不出 session/title 事件（8 条，descriptor 仍在）', () => {
  const ev = buildCliRunSeed({ prompt: 'p', response: 'r' })
  assert.equal(ev.length, 8)
  assert.equal(ev.some((e) => e.type === 'subagent/descriptor'), true)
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
  assert.equal(calls.create.opts.seed.length, 9)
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
  assert.match(s, /tryRecordCliSubagentSession\(ctx, exec, args, res, Object\.assign\(\{ providerId: provider\.id, cwd: cwd \}, info \|\| \{\}\)\)/, 'passes provider id + cwd, and forwards streamTurn info')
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
    assert.equal(map['opencode::cli-sess-1'].childId, id1)
    assert.equal(map['opencode::cli-sess-1'].turns, 1)

    const id2 = await recordCliSubagentSession(ctx, exec, { prompt: 'second' }, { ok: true, response: 'r2', sessionId: 'cli-sess-1' }, { providerId: 'opencode' })
    assert.equal(id2, id1, 'same child session reused')
    assert.equal(opened.id, id1)
    assert.deepEqual(opened.o, { mode: 'write' })
    // 首次记录的子会话已带 descriptor（0.13.1 起），所以这次是纯 6 条 turn 事件
    assert.equal(appends.length, 6)
    assert.equal(appends[0].type, 'turn/start')
    assert.equal(appends[0].seq, 8)
    assert.equal(appends[1].data.turn, 2)
    map = readSubagentMap()
    assert.equal(map['opencode::cli-sess-1'].turns, 2)
    assert.equal(map['opencode::cli-sess-1'].hasDescriptor, true)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev
  }
})

test('老映射（无 hasDescriptor）追加 turn 时补一条 subagent/descriptor，seq 连续', async () => {
  const tmp = join(tmpdir(), 'clb-subagent-map2-' + process.pid + '-' + Date.now())
  mkdirSync(tmp, { recursive: true })
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = tmp
  try {
    // 手工造一条 0.13.0 时代的映射（没有 hasDescriptor）
    writeSubagentMap({ 'opencode::old-sess': { childId: 'old-child', turns: 1 } })
    let appends = []
    const ctx = {
      get(k) {
        if (k === 'sessionData') return { open: async () => ({ seq: 20, append: (ev) => appends.push(...ev), flush: async () => {}, close: async () => {} }) }
        if (k === 'agents') return { createFromData: async () => ({ dispose: async () => {} }) }
        return undefined
      }
    }
    const exec = { agent: { id: 'p', session: { id: 'p', append: () => {} } } }
    const id = await recordCliSubagentSession(ctx, exec, { prompt: 'p2' }, { ok: true, response: 'r2', sessionId: 'old-sess' }, { providerId: 'opencode' })
    assert.equal(id, 'old-child')
    assert.equal(appends[0].type, 'subagent/descriptor')
    assert.equal(appends[0].data.version, 3)
    assert.equal(appends[0].data.mode, 'one-shot')
    assert.equal(appends[1].type, 'turn/start')
    assert.deepEqual(appends.map((e) => e.seq), [20, 21, 22, 23, 24, 25, 26])
    assert.equal(readSubagentMap()['opencode::old-sess'].hasDescriptor, true)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev
  }
})

test('防重复建：流式已 bind 的会话不再走 recordCliSubagent（一次调用只建一条子会话）', async () => {
  // 实测事故（2026-12-19 测试会话 cae8c728）：ACP 在拿到 sessionId 前就开了流式 sink
  // 并新建子会话；recordCliSubagent 因为 map 里还没登记，又建了一条空壳 ——
  // 同一次调用出现两条子会话（一条有内容，一条只有骨架）。
  const { readFileSync } = await import('node:fs')
  const s = readFileSync(new URL('../../core/bridge-kit.mjs', import.meta.url), 'utf8')
  assert.match(s, /let streamBound = false/, 'streamBound flag declared')
  assert.match(s, /if \(streamBound\) return/, 'recordCliSubagent skips once the stream已bind')
  assert.match(s, /streamSink\.bindSessionId\(provider\.id, r\.sessionId\); streamBound = true/, 'ACP bind marks streamBound')
  assert.match(s, /streamSink\.bindSessionId\(provider\.id, res\.sessionId\); streamBound = true/, 'exec bind marks streamBound')
  // 签名必须接住 info，否则 streamTurn 被丢掉、又走「跑完写一条」重复建
  assert.match(s, /async function recordCliSubagent\(res, cwd, args, exec, info\)/, 'recordCliSubagent accepts info')
})
