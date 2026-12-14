// tests/acp/transport.test.mjs — ACP 传输层：纯 JSON-RPC + 假子进程行为闸门。
// 零真实 CLI 凭据：所有 spawn / fs / timers 均注入假实现。
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import {
  AcpTransportError,
  createJsonRpcPeer,
  createAcpTransport,
  resolveAcpSpawn,
  acpWhichOnPath,
  acpCliEntryFromShim
} from '../../core/acp-transport.mjs'

function fakeTimers() {
  const jobs = new Map()
  let n = 0
  return {
    setTimeout(fn, ms) { const id = ++n; jobs.set(id, { fn, ms }); return id },
    clearTimeout(id) { jobs.delete(id) },
    fireAll() { for (const [id, job] of Array.from(jobs)) { jobs.delete(id); job.fn() } },
    get size() { return jobs.size }
  }
}

function fakeChild() {
  const child = new EventEmitter()
  child.stdin = { writes: [], write(text) { this.writes.push(text); return true } }
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kills = []
  child.kill = (sig) => { child.kills.push(sig); return true }
  child.sendLine = (obj) => child.stdout.emit('data', Buffer.from(JSON.stringify(obj) + '\n'))
  return child
}

function jsonLines(text) {
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l))
}

// ── JSON-RPC 帧与配对 ────────────────────────────────────────────────────────
test('initialize 请求形状逐字符合契约（protocolVersion:1 / clientCapabilities:{}）', async () => {
  const child = fakeChild()
  const t = createAcpTransport({ bin: 'fake-acp', argv: ['acp'] }, { spawn: () => child })
  const pending = t.initialize()
  assert.equal(child.stdin.writes.length, 1)
  assert.deepEqual(jsonLines(child.stdin.writes[0]), [{
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: 1, clientCapabilities: {} }
  }])
  child.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1, capabilities: { loadSession: true } } })
  const result = await pending
  assert.equal(result.protocolVersion, 1)
  assert.deepEqual(t.capabilities, { loadSession: true })
})

test('响应按 id 配对：乱序、分片、CRLF 都正确唤醒；请求 id 自增', async () => {
  const writes = []
  const peer = createJsonRpcPeer({ write: (s) => writes.push(s) })
  const order = []
  const p1 = peer.request('first', { a: 1 }).then((v) => { order.push('first:' + v); return v })
  const p2 = peer.request('second', { b: 2 }).then((v) => { order.push('second:' + v); return v })
  assert.deepEqual(jsonLines(writes.join('')).map((m) => m.id), [1, 2])
  assert.equal(peer.nextRequestId, 3)

  const reply2 = JSON.stringify({ jsonrpc: '2.0', id: 2, result: 'B' })
  // 同一个 CRLF 行被拆成两块：切点落在 JSON 的逗号边界，\r\n 在后块末尾。
  peer.feed(reply2.slice(0, 24))
  assert.equal(peer.pendingCount, 2)
  peer.feed(reply2.slice(24) + '\r\n')
  await p2
  assert.deepEqual(order, ['second:B'])
  peer.feed(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'A' }) + '\n')
  await p1
  assert.deepEqual(order, ['second:B', 'first:A'])
  assert.equal(peer.pendingCount, 0)
})

test('末尾无换行的最后一帧在 flush() 里被消费', async () => {
  const peer = createJsonRpcPeer({ write: () => {} })
  const p = peer.request('last')
  peer.feed(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'ok' }))
  assert.equal(peer.pendingCount, 1)
  peer.flush()
  assert.equal(await p, 'ok')
})

test('JSON-RPC error 响应 → reject，带 rpcCode / method', async () => {
  const peer = createJsonRpcPeer({ write: () => {} })
  const p = peer.request('session/prompt')
  peer.feed(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'not found' } }) + '\n')
  await assert.rejects(p, (e) => {
    assert.equal(e.code, 'RPC_ERROR')
    assert.equal(e.rpcCode, -32601)
    assert.equal(e.method, 'session/prompt')
    return true
  })
})

test('超时：pending 被清理，后续帧不会被误配对', async () => {
  const timers = fakeTimers()
  const peer = createJsonRpcPeer({ write: () => {}, timers })
  const p = peer.request('slow', {}, { timeoutMs: 100 })
  assert.equal(timers.size, 1)
  timers.fireAll()
  await assert.rejects(p, (e) => e.code === 'TIMEOUT' && e.method === 'slow' && e.timeoutMs === 100)
  assert.equal(peer.pendingCount, 0)
  assert.equal(timers.size, 0)
})

test('通知按 method 分发；服务端请求发事件且不自动答复', () => {
  const writes = []
  const peer = createJsonRpcPeer({ write: (s) => writes.push(s) })
  const seen = []
  const off = peer.onNotification('session/update', (params) => seen.push(params))
  peer.feed(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { kind: 'text' } }) + '\n')
  assert.deepEqual(seen, [{ kind: 'text' }])
  off()
  peer.feed(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { kind: 'ignored' } }) + '\n')
  assert.equal(seen.length, 1)

  const requests = []
  peer.on('request', (m) => requests.push(m))
  peer.feed(JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'session/request_permission' }) + '\n')
  assert.equal(requests.length, 1)
  assert.equal(writes.length, 0, '不自动答复，避免误答权限请求')
  peer.reply(42, { outcome: 'approved' })
  peer.replyError(43, -32601, 'Method not found')
  assert.deepEqual(jsonLines(writes.join('')), [
    { jsonrpc: '2.0', id: 42, result: { outcome: 'approved' } },
    { jsonrpc: '2.0', id: 43, error: { code: -32601, message: 'Method not found' } }
  ])
})

test('坏帧 / 孤儿响应发事件但不崩溃（失败要响亮）', () => {
  const peer = createJsonRpcPeer({ write: () => {} })
  const bad = []
  const orphans = []
  peer.on('parseError', (e) => bad.push(e))
  peer.on('orphanReply', (m) => orphans.push(m))
  peer.feed('{not json}\n')
  peer.feed(JSON.stringify({ jsonrpc: '1.0', id: 1, result: 1 }) + '\n')
  peer.feed(JSON.stringify({ jsonrpc: '2.0', id: 999, result: 'nobody waits' }) + '\n')
  assert.equal(bad.length, 2)
  assert.match(bad[0].error, /JSON|Unexpected token|Unexpected|Expected/i)
  assert.equal(orphans.length, 1)
  assert.equal(orphans[0].id, 999)
  assert.equal(peer.pendingCount, 0)
})

test('notify() 发无 id 帧；close() 后 request 直接 reject', async () => {
  const writes = []
  const peer = createJsonRpcPeer({ write: (s) => writes.push(s) })
  peer.notify('session/cancel', { sessionId: 's1' })
  assert.deepEqual(jsonLines(writes.join('')), [{
    jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' }
  }])
  const p = peer.request('x')
  peer.close('bye')
  await assert.rejects(p, (e) => e.code === 'CLOSED' && /bye/.test(e.message))
  await assert.rejects(peer.request('y'), (e) => e.code === 'CLOSED')
})

// ── 子进程生命周期 ───────────────────────────────────────────────────────────
test('子进程 error 事件：pending 以 CHILD_ERROR reject，并记录 error 事件', async () => {
  const child = fakeChild()
  const t = createAcpTransport({ bin: 'fake' }, { spawn: () => child })
  const p = t.request('session/prompt')
  const errors = []
  t.on('error', (e) => errors.push(e))
  child.emit('error', new Error('spawn exploded'))
  await assert.rejects(p, (e) => e.code === 'CHILD_ERROR' && /spawn exploded/.test(e.message))
  assert.equal(errors.length, 1)
})

test('子进程异常退出：flush 残帧后 pending 以 CHILD_EXIT reject，stderr 可读', async () => {
  const child = fakeChild()
  const t = createAcpTransport({ bin: 'fake' }, { spawn: () => child })
  const p = t.request('session/prompt')
  child.stderr.emit('data', Buffer.from('boom details'))
  child.emit('exit', 2, null)
  await assert.rejects(p, (e) => e.code === 'CHILD_EXIT' && e.exitCode === 2)
  assert.match(t.stderr, /boom details/)
  assert.equal(t.closed, true)
})

test('退出前无换行残帧仍能被配对', async () => {
  const child = fakeChild()
  const t = createAcpTransport({ bin: 'fake' }, { spawn: () => child })
  const p = t.request('last')
  child.stdout.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'tail' })))
  child.emit('exit', 0, null)
  assert.equal(await p, 'tail')
})

test('stop()：先关 JSON-RPC，再 SIGTERM；宽限内退出返回 exited:true', async () => {
  const child = fakeChild()
  const t = createAcpTransport({ bin: 'fake' }, { spawn: () => child })
  const p = t.request('running')
  const stopping = t.stop({ reason: 'test done' })
  await assert.rejects(p, (e) => e.code === 'CLOSED' && /test done/.test(e.message))
  assert.deepEqual(child.kills, ['SIGTERM'])
  child.emit('exit', 0, null)
  const r = await stopping
  assert.deepEqual(r, { exited: true, exitInfo: { code: 0, signal: null }, stderr: '', forced: false })
})

test('stop()：宽限超时升级 SIGKILL，结果标注 forced:true（不假装成功）', async () => {
  const timers = fakeTimers()
  const child = fakeChild()
  const t = createAcpTransport({ bin: 'fake' }, { spawn: () => child, timers })
  const stopping = t.stop({ graceMs: 50 })
  assert.deepEqual(child.kills, ['SIGTERM'])
  timers.fireAll()
  const r = await stopping
  assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL'])
  assert.equal(r.forced, true)
  assert.equal(r.exited, false)
})

test('spawn 抛错 → AcpTransportError(SPAWN_FAILED)，不吞异常', () => {
  assert.throws(() => createAcpTransport({ bin: 'fake' }, {
    spawn: () => { throw new Error('EACCES') }
  }), (e) => e instanceof AcpTransportError && e.code === 'SPAWN_FAILED' && /EACCES/.test(e.message))
})

// ── Windows .cmd 垫片处理（照抄 minimax-cli.mjs 的做法）────────────────────────
const winPath = {
  delimiter: ';',
  join: (...xs) => xs.join('\\').replace(/\\+/g, '\\'),
  dirname: (p) => p.slice(0, p.lastIndexOf('\\')),
  basename: (p) => p.slice(p.lastIndexOf('\\') + 1)
}

function winDeps(files = {}) {
  return {
    platform: 'win32',
    nodeExe: 'C:\\node.exe',
    env: { PATH: 'D:\\apps;E:\\tools', PATHEXT: '.COM;.EXE;.BAT;.CMD' },
    'node:path': winPath,
    'node:fs': {
      existsSync: (p) => Object.prototype.hasOwnProperty.call(files, p),
      readFileSync: (p) => files[p]
    }
  }
}

test('win32：.cmd 垫片按内容解析出真实入口 JS → [node, entry, ...argv]', () => {
  const deps = winDeps({
    'D:\\apps\\opencode.cmd': '@echo off\r\n"%_prog%"  "%dp0%\\node_modules\\@scope\\opencode\\cli.js" %*\r\n',
    'D:\\apps\\node_modules\\@scope\\opencode\\cli.js': '// entry'
  })
  const r = resolveAcpSpawn({ bin: 'D:\\apps\\opencode.cmd', argv: ['acp'] }, deps)
  assert.equal(r.via, 'shim-to-node')
  assert.equal(r.command, 'C:\\node.exe')
  assert.deepEqual(r.args, ['D:\\apps\\node_modules\\@scope\\opencode\\cli.js', 'acp'])
  assert.equal(r.spawnOpts.shell, undefined, '解析成功就不走 shell')
  assert.equal(r.spawnOpts.windowsHide, true)
})

test('win32：裸名命中 .cmd 垫片同样改写入口；命中原生 exe 直接跑', () => {
  const deps = winDeps({
    'D:\\apps\\mimo.cmd': '"%_prog%" "%dp0%\\node_modules\\@mimo\\code\\cli.js" %*',
    'D:\\apps\\node_modules\\@mimo\\code\\cli.js': '// entry',
    'E:\\tools\\agy.exe': 'binary'
  })
  const a = resolveAcpSpawn({ bin: 'mimo', argv: ['acp'] }, deps)
  assert.equal(a.via, 'shim-to-node')
  assert.equal(a.command, 'C:\\node.exe')
  assert.equal(a.args[1], 'acp')
  const b = resolveAcpSpawn({ bin: 'agy', argv: ['acp'] }, deps)
  assert.equal(b.via, 'direct')
  assert.equal(b.command, 'E:\\tools\\agy.exe')
})

test('win32：垫片解析失败 → shell:true + reason（明确标注，不静默）', () => {
  const deps = winDeps({ 'D:\\apps\\weird.cmd': 'nothing useful here' })
  const r = resolveAcpSpawn({ bin: 'D:\\apps\\weird.cmd', argv: ['--acp'] }, deps)
  assert.equal(r.via, 'shell')
  assert.equal(r.spawnOpts.shell, true)
  assert.match(r.reason, /无法从 .* 解析出入口 JS/)
  const bare = resolveAcpSpawn({ bin: 'unknown-cli', argv: [] }, deps)
  assert.equal(bare.via, 'shell')
  assert.match(bare.reason, /交由 cmd.exe 解析/)
})

test('win32：.js/.mjs 入口走 node；非 Windows 原样直连', () => {
  const deps = winDeps()
  const r = resolveAcpSpawn({ bin: 'D:\\tools\\cli.mjs', argv: ['acp'] }, deps)
  assert.equal(r.via, 'node-entry')
  assert.deepEqual(r.args, ['D:\\tools\\cli.mjs', 'acp'])
  const posix = resolveAcpSpawn({ bin: 'opencode', argv: ['acp'] }, { platform: 'linux' })
  assert.equal(posix.via, 'direct')
  assert.equal(posix.command, 'opencode')
  assert.equal(posix.spawnOpts.shell, undefined)
})

test('acpWhichOnPath / acpCliEntryFromShim 在缺少 fs 能力时安全返回空串', () => {
  assert.equal(acpWhichOnPath('x', {}, {}), '')
  assert.equal(acpCliEntryFromShim('x.cmd', {}), '')
})

test('空 bin → BAD_SPEC（启动配置错误必须响亮）', () => {
  assert.throws(() => resolveAcpSpawn({ argv: ['acp'] }), (e) => e.code === 'BAD_SPEC')
})
