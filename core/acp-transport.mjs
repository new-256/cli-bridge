// core/acp-transport.mjs — ACP 传输层：JSON-RPC 2.0 over stdio（零 npm 依赖）。
//
// 职责边界（docs/ARCHITECTURE-LAYERS.md §3）：
//   本文件只解决「怎么和 CLI 子进程的 stdio 说话」——帧切分、id 配对、通知分发、
//   超时、子进程生命周期（含 Windows .cmd 垫片的启动处理）。
//   「什么时候走 ACP」的选路决策在 providers/acp/routing.mjs；本层不做静默回落。
//
// 纪律：
//   1. 不 import 任何 npm 包；JSON-RPC 自己实现（仓库红线 §5.5）。
//   2. 宿主能力（spawn / fs / path / timers / process）全部可经 deps 注入 ——
//      测试用假子进程即可覆盖配对、超时、异常退出，无需真实 CLI 凭据。
//   3. 失败要响亮（红线 §5.7）：解析异常、孤儿响应、子进程异常退出都会发事件；
//      未 settled 的 pending 请求一律 reject，绝不静默吞掉。

const RPC_VERSION = '2.0'
/** exec 回落的协议标识（与旧 stdout JSON-lines 路径一致）。 */
export const EXEC_PROTOCOL = 'json-lines'
const DEFAULT_TIMEOUT_MS = 15000
const DEFAULT_GRACE_MS = 3000
const MAX_LINE_CHARS = 1024 * 1024

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key)

export class AcpTransportError extends Error {
  constructor(code, message, extra) {
    super(message)
    this.name = 'AcpTransportError'
    this.code = code
    if (extra && typeof extra === 'object') Object.assign(this, extra)
  }
}

function getProcess(deps) {
  return (deps && deps.process) || globalThis.process || {}
}

/** Node 内建只允许经注入或 process.getBuiltinModule 取（沙箱形态可能没有 import 能力）。 */
function builtin(name, deps) {
  if (deps && deps[name]) return deps[name]
  try {
    const p = globalThis.process
    if (p && typeof p.getBuiltinModule === 'function') return p.getBuiltinModule(name)
  } catch (e) { /* 宿主不是 Node —— 调用方需显式注入 */ }
  return null
}

function timersOf(deps) {
  if (deps && deps.timers && typeof deps.timers.setTimeout === 'function') return deps.timers
  return {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h)
  }
}

function normalizeTimeout(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : (fallback || DEFAULT_TIMEOUT_MS)
}

function createEmitter() {
  const map = new Map()
  return {
    on(event, fn) {
      if (typeof fn !== 'function') return () => {}
      let set = map.get(event)
      if (!set) { set = new Set(); map.set(event, set) }
      set.add(fn)
      return () => { set.delete(fn) }
    },
    emit(event, payload) {
      const set = map.get(event)
      if (!set) return
      for (const fn of Array.from(set)) {
        try { fn(payload) } catch (e) {
          const onErr = map.get('handlerError')
          if (onErr) for (const h of Array.from(onErr)) { try { h({ event, error: e }) } catch (e2) { /* 不能让监听器异常拖垮传输 */ } }
        }
      }
    }
  }
}

/**
 * 纯 JSON-RPC 2.0 对等端：与具体子进程解耦，只吃 feed(chunk) / 吐 deps.write(text)。
 *
 * 帧规则：一行一个 JSON 对象（\n 分隔，容忍 \r 与末尾无换行的最后一帧）。
 * 消息分类：
 *   - 有 id 且有 result/error → 响应，按 id 唤醒 pending；
 *   - 有 id 且有 method     → 服务端发来的请求，发 'request' 事件（不自动答复）；
 *   - 无 id 且有 method     → 通知，发 'notification' 事件 + 按 method 精确分发。
 *
 * @param {object} deps { write, timers, timeoutMs }
 */
export function createJsonRpcPeer(deps = {}) {
  const emitter = createEmitter()
  const timers = timersOf(deps)
  const pending = new Map()
  const noteHandlers = new Map()
  let nextId = 1
  let buffer = ''
  let closed = false
  let closeError = null

  function rejectAll(err) {
    const all = Array.from(pending.values())
    pending.clear()
    for (const p of all) { timers.clearTimeout(p.timer); p.reject(err) }
  }

  function badFrame(text, why) {
    emitter.emit('parseError', { line: String(text).slice(0, 200), error: why })
  }

  function consumeLine(raw) {
    const text = String(raw).trim()
    if (!text) return
    let msg
    try { msg = JSON.parse(text) } catch (e) { badFrame(text, e && e.message || 'invalid JSON'); return }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== RPC_VERSION) {
      badFrame(text, 'not a JSON-RPC 2.0 object'); return
    }
    const hasId = has(msg, 'id') && msg.id !== null && msg.id !== undefined
    const isReply = hasId && (has(msg, 'result') || has(msg, 'error'))
    if (isReply) {
      const p = pending.get(msg.id)
      if (!p) { emitter.emit('orphanReply', msg); return }
      pending.delete(msg.id)
      timers.clearTimeout(p.timer)
      if (msg.error) {
        const e = msg.error || {}
        p.reject(new AcpTransportError('RPC_ERROR', String(e.message || 'JSON-RPC error'), {
          rpcCode: e.code, rpcData: e.data, rpcId: msg.id, method: p.method
        }))
      } else p.resolve(msg.result)
      return
    }
    if (typeof msg.method !== 'string') { badFrame(text, 'missing method'); return }
    if (hasId) { emitter.emit('request', msg); return }
    emitter.emit('notification', msg)
    const set = noteHandlers.get(msg.method)
    if (set) for (const fn of Array.from(set)) {
      try { fn(msg.params, msg) } catch (e) { emitter.emit('handlerError', { method: msg.method, error: e }) }
    }
  }

  function feed(chunk) {
    if (closed || chunk == null) return
    buffer += typeof chunk === 'string' ? chunk : String(chunk)
    let i
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + 1)
      if (line.length > MAX_LINE_CHARS) { badFrame('<long line>', 'line exceeds ' + MAX_LINE_CHARS + ' chars'); continue }
      consumeLine(line)
    }
    if (buffer.length > MAX_LINE_CHARS) { badFrame('<long line>', 'unterminated line exceeds ' + MAX_LINE_CHARS + ' chars'); buffer = '' }
  }

  /** 把末尾没有换行的残帧喂进去（子进程退出前的最后一帧）。 */
  function flush() {
    if (closed) return
    const rest = buffer
    buffer = ''
    if (rest.trim()) consumeLine(rest)
  }

  function send(message) {
    if (closed) throw closeError || new AcpTransportError('CLOSED', 'ACP 连接已关闭')
    if (typeof deps.write !== 'function') throw new AcpTransportError('NO_WRITER', 'ACP 传输缺少写入端（deps.write）')
    deps.write(JSON.stringify(message) + '\n')
  }

  function request(method, params, opts) {
    if (closed) return Promise.reject(closeError || new AcpTransportError('CLOSED', 'ACP 连接已关闭'))
    const o = opts || {}
    const timeoutMs = normalizeTimeout(o.timeoutMs != null ? o.timeoutMs : deps.timeoutMs)
    const id = nextId++
    return new Promise((resolve, reject) => {
      const timer = timers.setTimeout(() => {
        if (!pending.has(id)) return
        pending.delete(id)
        reject(new AcpTransportError('TIMEOUT', method + ' 超时（' + timeoutMs + 'ms）', { method, rpcId: id, timeoutMs }))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer, method })
      try { send({ jsonrpc: RPC_VERSION, id, method, params: params === undefined ? {} : params }) }
      catch (e) { pending.delete(id); timers.clearTimeout(timer); reject(e) }
    })
  }

  function notify(method, params) {
    send({ jsonrpc: RPC_VERSION, method, params: params === undefined ? {} : params })
  }

  function reply(id, result) {
    send({ jsonrpc: RPC_VERSION, id, result: result === undefined ? null : result })
  }

  function replyError(id, code, message, data) {
    const error = { code: Number(code) || -32601, message: String(message || 'Method not found') }
    if (data !== undefined) error.data = data
    send({ jsonrpc: RPC_VERSION, id, error })
  }

  function onNotification(method, fn) {
    if (!noteHandlers.has(method)) noteHandlers.set(method, new Set())
    noteHandlers.get(method).add(fn)
    return () => { const s = noteHandlers.get(method); if (s) s.delete(fn) }
  }

  function close(reason) {
    if (closed) return
    closed = true
    closeError = reason instanceof Error
      ? reason
      : new AcpTransportError('CLOSED', reason || 'ACP 连接已关闭')
    rejectAll(closeError)
    emitter.emit('close', closeError)
  }

  return {
    request, notify, reply, replyError, feed, flush, close,
    on: emitter.on, emit: emitter.emit, onNotification,
    get closed() { return closed },
    get pendingCount() { return pending.size },
    get nextRequestId() { return nextId }
  }
}

/**
 * 显式选路（ARCHITECTURE-LAYERS.md §3.2）：声明了 transports.acp 且未禁用 → acp，
 * 否则 → exec，**任何非 acp 结果都带 reason / diagnostic / transportFallback**。
 *
 * 这是选路的唯一决策原语：provider 描述符（含旧的 transports 字段）与 adapter 声明
 * 都通过它做判定，避免两处规则漂移。只认传入的 descriptor / opts，不读全局配置。
 *
 * @param {object} descriptor 形如 { transports: { acp?: {...}, exec?: {...} } }
 * @param {object} opts { acpEnabled?:false, acpDisabledReason?:string,
 *                        acpAvailable?:false, acpUnavailableReason?:string }
 */
export function resolveTransport(descriptor, opts = {}) {
  const o = opts || {}
  const transports = (descriptor && descriptor.transports) || {}
  const acp = transports.acp
  const execProtocol = (transports.exec && transports.exec.protocol) || EXEC_PROTOCOL

  let reason = null
  if (o.acpEnabled === false) reason = o.acpDisabledReason || '配置显式禁用 ACP'
  else if (!acp) reason = '未声明 transports.acp（不支持 ACP）'
  else if (o.acpAvailable === false) reason = o.acpUnavailableReason || 'ACP 启动探测失败'

  if (reason) {
    return {
      transport: 'exec',
      protocol: execProtocol,
      reason,
      acpArgv: null,
      diagnostic: 'transport: exec (reason: ' + reason + ')',
      transportFallback: { from: 'acp', to: 'exec', reason }
    }
  }
  return {
    transport: 'acp',
    protocol: acp.protocol || 'acp-json-rpc',
    reason: null,
    acpArgv: (acp.argv || []).slice(),
    diagnostic: 'transport: acp',
    transportFallback: null
  }
}

/**
 * 在 PATH 上找一个可执行文件（Windows 依次试 PATHEXT 后缀）。
 * 与 providers/minimax-cli.mjs 的 minimaxWhichOnPath 同构：Node 对 .cmd/.bat 会抛
 * EINVAL（CVE-2024-27980），所以要先把垫片找出来，再改写成 node + 入口 JS。
 */
export function acpWhichOnPath(name, env, deps) {
  const fs = builtin('node:fs', deps)
  const path = builtin('node:path', deps)
  if (!fs || typeof fs.existsSync !== 'function' || !path || typeof path.delimiter !== 'string') return ''
  const exts = String((env && (env.PATHEXT || '.COM;.EXE;.BAT;.CMD')) || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
  const dirs = String((env && (env.PATH || env.Path)) || '').split(path.delimiter).filter(Boolean)
  for (const d of dirs) {
    for (const ext of exts) {
      const lower = path.join(d, String(name) + ext.toLowerCase())
      try { if (fs.existsSync(lower)) return lower } catch (e) { /* 继续 */ }
      const upper = path.join(d, String(name) + ext.toUpperCase())
      try { if (upper !== lower && fs.existsSync(upper)) return upper } catch (e) { /* 继续 */ }
    }
  }
  return ''
}

/**
 * 从 npm 的 .cmd/.bat 垫片内容推出真正入口 JS。
 * 判定依据是**垫片内容**（npm 生成时写入的 "%dp0%\node_modules\..." 片段），
 * 不是「旁边恰好有 node_modules」—— 后者会让无关脚本误命中（minimax 踩过）。
 * 推断不出来就返回空串，由 resolveAcpSpawn 显式标注走 shell 及原因（不静默）。
 */
export function acpCliEntryFromShim(shimPath, deps) {
  const shim = String(shimPath || '')
  if (!shim) return ''
  const fs = builtin('node:fs', deps)
  const path = builtin('node:path', deps)
  if (!fs || typeof fs.readFileSync !== 'function' || !path || typeof path.dirname !== 'function') return ''
  let text = ''
  try { text = String(fs.readFileSync(shim, 'utf8')) } catch (e) { return '' }
  // 直接锚在 \node_modules\ 片段上：垫片里它前面是 "%dp0%"（含 %），
  // 若要求前缀是非 % 字符反而永远匹配不到（照抄别家写法会踩这个坑）。
  const m = text.match(/\\node_modules\\[^"'\r\n%]+\.(?:js|mjs|cjs)/i)
    || text.match(/\/node_modules\/[^"'\r\n%]+\.(?:js|mjs|cjs)/i)
  if (!m) return ''
  const abs = path.join(path.dirname(shim), m[0].replace(/^[\\/]+/, ''))
  try { if (fs.existsSync(abs)) return abs } catch (e) { /* 继续 */ }
  return ''
}

/**
 * 解析 ACP 子进程的启动前缀。Windows 策略照抄 providers/minimax-cli.mjs：
 *   .js/.mjs/.cjs → [node, 入口, ...argv]（绕过 npm 垫片）
 *   .cmd/.bat     → 读垫片内容推出入口 JS → [node, 入口, ...argv]
 *   裸名          → 先按 PATH/PATHEXT 找真实文件；命中垫片同上，命中原生 exe 直接用
 *   推断失败      → shell:true + reason（ACP 的 argv 是固定标志，不含 prompt，无注入风险）
 * 非 Windows 原样直连。返回的 via/reason 供诊断输出使用。
 *
 * @param {{bin:string, argv?:string[], env?:object, spawnOpts?:object}} spec
 * @param {object} deps { platform, process, nodeExe, 'node:fs', 'node:path' }
 */
export function resolveAcpSpawn(spec, deps = {}) {
    const s = typeof spec === 'string' ? { bin: spec } : (spec || {})
    // env 必须最先解析出来：binEnv 覆盖要读它，而它又依赖 deps.env / process.env。
    // deps.env 优先于 globalThis.process.env：测试与沙箱都用注入的假环境。
    const proc0 = getProcess(deps)
    const env = s.env || deps.env || proc0.env || {}

    // binEnv 覆盖（如 OPENCODE_BIN）：adapter 声明了 binEnv 就必须被消费，
    // 否则「声明了却不生效」—— 那是最难查的一类缺陷。支持单个字符串或数组
    // （数组时按顺序取第一个非空的）。
    const binEnvList = Array.isArray(s.binEnv) ? s.binEnv
      : (s.binEnv ? [s.binEnv] : [])
    let binFromEnv = ''
    for (const k of binEnvList) {
      const v = env && env[k]
      if (typeof v === 'string' && v.trim()) { binFromEnv = v.trim(); break }
    }

    const bin = String(binFromEnv || s.bin || s.command || '').trim()
    if (!bin) throw new AcpTransportError('BAD_SPEC', 'ACP 启动配置缺少 bin（形如 { bin: "opencode", argv: ["acp"] }）')
    const argv = (Array.isArray(s.argv) ? s.argv : []).map((a) => String(a))
    const proc = getProcess(deps)
    const isWin = deps.platform ? String(deps.platform) === 'win32' : String(proc.platform || '') === 'win32'
    const baseOpts = Object.assign({ stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }, s.spawnOpts || {})

  if (!isWin) return { command: bin, args: argv, spawnOpts: baseOpts, via: 'direct' }

  const nodeExe = String(deps.nodeExe || proc.execPath || 'node')
  if (/\.(mjs|cjs|js)$/i.test(bin)) {
    return { command: nodeExe, args: [bin].concat(argv), spawnOpts: baseOpts, via: 'node-entry' }
  }
  if (/\.(cmd|bat)$/i.test(bin) || !/[\\/]/.test(bin)) {
    const found = /[\\/]/.test(bin) ? bin : acpWhichOnPath(bin, env, deps)
    if (/\.(cmd|bat)$/i.test(found || bin)) {
      const shim = found || bin
      const entry = acpCliEntryFromShim(shim, deps)
      if (entry) return { command: nodeExe, args: [entry].concat(argv), spawnOpts: baseOpts, via: 'shim-to-node', shim }
      const reason = '无法从 ' + shim + ' 解析出入口 JS，改用 cmd.exe 包装（ACP argv 是固定标志，无 prompt 注入风险）'
      return { command: bin, args: argv, spawnOpts: Object.assign({}, baseOpts, { shell: true }), via: 'shell', reason, shim }
    }
    if (found) return { command: found, args: argv, spawnOpts: baseOpts, via: 'direct' }
    const reason = 'Windows 上 Node 不直接解析裸名 ' + bin + '（可能是 .cmd 垫片），交由 cmd.exe 解析'
    return { command: bin, args: argv, spawnOpts: Object.assign({}, baseOpts, { shell: true }), via: 'shell', reason }
  }
  return { command: bin, args: argv, spawnOpts: baseOpts, via: 'direct' }
}

/**
 * 建一个 ACP 子进程 + JSON-RPC 对等端的组合体。
 *
 * @param {object} spec 传给 resolveAcpSpawn 的启动配置
 * @param {object} deps { spawn, ...resolveAcpSpawn 的 deps, timeoutMs, timers }
 * @returns 传输对象（request/notify/on/stop/initialize/capabilities/...）
 */
export function createAcpTransport(spec, deps = {}) {
  const resolved = resolveAcpSpawn(spec, deps)
  let spawn = deps.spawn
  if (typeof spawn !== 'function') {
    const cp = builtin('node:child_process', deps)
    spawn = cp && cp.spawn
  }
  if (typeof spawn !== 'function') {
    throw new AcpTransportError('NO_SPAWN', '当前宿主没有子进程能力（node:child_process.spawn 不可用，且未注入 deps.spawn）')
  }

  let child
  try { child = spawn(resolved.command, resolved.args, resolved.spawnOpts) }
  catch (e) {
    throw new AcpTransportError('SPAWN_FAILED', '启动 ACP 子进程失败：' + (e && e.message || e), { cause: e })
  }

  const stderrChunks = []
  const peer = createJsonRpcPeer(Object.assign({}, deps, {
    write: (text) => {
      const stdin = child && child.stdin
      if (!stdin || typeof stdin.write !== 'function') {
        throw new AcpTransportError('NO_STDIN', 'ACP 子进程没有可写 stdin')
      }
      stdin.write(text)
    }
  }))

  if (child.stdout && typeof child.stdout.on === 'function') child.stdout.on('data', (b) => peer.feed(b))
  if (child.stderr && typeof child.stderr.on === 'function') {
    child.stderr.on('data', (b) => stderrChunks.push(String(b)))
  }

  let exited = false
  let exitInfo = null
  if (typeof child.on === 'function') {
    child.on('error', (e) => {
      peer.close(new AcpTransportError('CHILD_ERROR', 'ACP 子进程错误：' + (e && e.message || e), { cause: e }))
      peer.emit('error', { error: e })
    })
    child.on('exit', (code, signal) => {
      exited = true
      exitInfo = { code: code, signal: signal }
      peer.flush() // 退出前可能还有一帧没带换行
      peer.close(new AcpTransportError('CHILD_EXIT', 'ACP 子进程退出（code=' + code + ', signal=' + signal + '）', {
        exitCode: code, signal
      }))
      peer.emit('exit', exitInfo)
    })
  }

  let initResult = null

  /** initialize 请求形状由任务契约钉死：protocolVersion:1 + clientCapabilities:{}。 */
  function initialize(params, opts) {
    const p = params && typeof params === 'object' ? params : {}
    const initParams = {
      protocolVersion: p.protocolVersion == null ? 1 : p.protocolVersion,
      clientCapabilities: p.clientCapabilities || {}
    }
    if (p.clientInfo) initParams.clientInfo = p.clientInfo
    return peer.request('initialize', initParams, opts).then((result) => {
      initResult = result
      return result
    })
  }

  // ── 会话级方法（schema: agentclientprotocol.com/protocol/v1/session-setup.md）──
  //
  // 只做「把参数拼成协议形状」，不做业务判定（成功与否由 acp-run 判断）。

  /** session/new → { sessionId }。cwd 必填；mcpServers 至少给 []（协议要求字段在）。 */
  function sessionNew(params, opts) {
    const p = params && typeof params === 'object' ? params : {}
    return peer.request('session/new', {
      cwd: String(p.cwd || ''),
      mcpServers: Array.isArray(p.mcpServers) ? p.mcpServers : []
    }, opts)
  }

  /** session/prompt → { stopReason }。blocks 是 ContentBlock[]（最少 [{type:'text',text}]）。 */
  function sessionPrompt(sessionId, blocks, opts) {
    return peer.request('session/prompt', { sessionId: String(sessionId), prompt: Array.isArray(blocks) ? blocks : [] }, opts)
  }

  /** session/load（需要 loadSession 能力）→ 会先收到一串 session/update 回放，再 resolve。 */
  function sessionLoad(sessionId, params, opts) {
    const p = params && typeof params === 'object' ? params : {}
    return peer.request('session/load', {
      sessionId: String(sessionId),
      cwd: String(p.cwd || ''),
      mcpServers: Array.isArray(p.mcpServers) ? p.mcpServers : []
    }, opts)
  }

  /** session/cancel 是通知（无 id，不等响应）。 */
  function sessionCancel(sessionId) {
    peer.notify('session/cancel', { sessionId: String(sessionId) })
  }

  /**
   * 优雅关闭：先断 JSON-RPC（pending 全部以 CLOSED reject），再 SIGTERM；
   * 宽限期内没退就 SIGKILL 并在结果里标注 forced:true（不假装成功）。
   */
  function stop(opts) {
    const o = opts || {}
    const graceMs = normalizeTimeout(o.graceMs != null ? o.graceMs : DEFAULT_GRACE_MS, DEFAULT_GRACE_MS)
    peer.close(new AcpTransportError('CLOSED', o.reason || 'ACP 传输被主动关闭'))
    const snapshot = () => ({ exited, exitInfo, stderr: stderrChunks.join(''), forced: false })
    if (exited || !child || typeof child.kill !== 'function') return Promise.resolve(snapshot())
    try { child.kill(o.signal || 'SIGTERM') } catch (e) { /* 已经死了 */ }
    const timers = timersOf(deps)
    return new Promise((resolve) => {
      const off = peer.on('exit', (info) => {
        timers.clearTimeout(timer)
        resolve({ exited: true, exitInfo: info, stderr: stderrChunks.join(''), forced: false })
      })
      const timer = timers.setTimeout(() => {
        off()
        if (!exited) { try { child.kill('SIGKILL') } catch (e) { /* 已经死了 */ } }
        resolve({ exited, exitInfo, stderr: stderrChunks.join(''), forced: !exited })
      }, graceMs)
    })
  }

  return {
    request: peer.request,
    notify: peer.notify,
    reply: peer.reply,
    replyError: peer.replyError,
    feed: peer.feed,
    flush: peer.flush,
    on: peer.on,
    onNotification: peer.onNotification,
    close: peer.close,
    initialize,
    sessionNew,
    sessionPrompt,
    sessionLoad,
    sessionCancel,
    stop,
    child,
    spec,
    resolved,
    get closed() { return peer.closed },
    get pendingCount() { return peer.pendingCount },
    get nextRequestId() { return peer.nextRequestId },
    get capabilities() { return (initResult && initResult.capabilities) || null },
    get initResult() { return initResult },
    get stderr() { return stderrChunks.join('') }
  }
}
