// mcp/providers/minimax.mjs — minimax（MiniMax Code / mcode）MCP 工具面（契约 §4）。
// framing/生命周期归 keystone 统一服务器 mcp/cli-bridge-mcp.mjs。
//
// 与 codex/opencode 面结构同构：直接 spawn mcode（MINIMAX_BIN / MCODE_BIN 覆盖；
// .js/.mjs 目标经 process.execPath 包装，供测试夹具使用）。无 ctx.emit：状态走快照文件
// {homeDir}/cli-bridge-mcp-minimax.json（bridge-kit buildMcpBridgePayload + 原子写 tmp→rename）。
//
// mcode 面的特有事实（实测 0.7.9，Windows）：
//   • `mcode exec --output-format json` 输出**一条** ExecResult（不是 NDJSON 流），
//     所以实时折叠只能按「行到达即尝试解析」处理，末尾再统一判定。
//   • 退出码与 JSON.status 双判据（0 成功 / 2 参数 / 3 配置 / 4 失败 / 6 超时 / 7 限流 / 130 取消）。
//   • 本机 npm 全局前缀被 DSH 指到 backend\.npm-prefix，且 Windows 上入口是 .cmd
//     —— 候选表与 shell 兜底都必须覆盖，否则「装好了却 spawn 不到」。
import { spawn as nodeSpawn } from 'node:child_process'
import { resolveCwdWithSession } from '../session-cwd.mjs'
import { resolve as resolvePath } from 'node:path'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'

import defineProvider, { minimaxResolveExePrefix, minimaxExeCandidates } from '../../providers/minimax.mjs'
import { createStatusEngine, createLineStream, buildMcpBridgePayload, isLimited, renderStatus } from '../../core/bridge-kit.mjs'
import { packageVersion } from '../version.mjs'

export const meta = { id: 'minimax', label: 'MINIMAX', version: packageVersion() }

// ── 统一设置文件分区读（MCP 子进程无 ctx.get，只读 env/文件）───────────────────
const SETTINGS_FILE_NAME = 'cli-bridge-settings.json'

function resolveSettingsFile(env) {
  try {
    if (env.CLI_BRIDGE_SETTINGS_FILE) return env.CLI_BRIDGE_SETTINGS_FILE
    if (env.DSH_HOME) return resolvePath(env.DSH_HOME, SETTINGS_FILE_NAME)
    if (process.platform === 'win32' && env.APPDATA) return resolvePath(env.APPDATA, 'DSH Desktop', 'dsh-home', SETTINGS_FILE_NAME)
    if (env.HOME) return resolvePath(env.HOME, '.dsh', SETTINGS_FILE_NAME)
  } catch (e) { /* 无 env 能力 */ }
  return null
}

function readPartition(env) {
  const p = resolveSettingsFile(env)
  if (!p) return { partition: null, path: null, home: null }
  try {
    const all = JSON.parse(readFileSync(p, 'utf8'))
    return { partition: (all && typeof all === 'object' && all.minimax) ? all.minimax : null, path: p, home: dirname(p) }
  } catch (e) {
    return { partition: null, path: p, home: dirname(p) }
  }
}

const provider = defineProvider({
  env: process.env,
  process,
  nodeChild: { spawn: nodeSpawn },
  readSettings: () => readPartition(process.env)
})

let lastIo = null
function publishSnapshot(snapshot) {
  const io = lastIo
  if (!io) return
  try {
    const target = io.path.join(io.homeDir, 'cli-bridge-mcp-minimax.json')
    const payload = buildMcpBridgePayload(snapshot, process.pid, Date.now())
    const tmp = target + '.' + process.pid + '.tmp'
    try { io.fs.mkdirSync(io.path.dirname(target), { recursive: true }) } catch (e) { /* 目录已存在 */ }
    io.fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8')
    io.fs.renameSync(tmp, target)
  } catch (e) { /* 灯数据尽力而为，绝不影响工具调用 */ }
}

// provider.engine 在 attach 后才存在；MCP 形态不 attach，用本模块的 engine。
const engine = createStatusEngine({ provider, publish: publishSnapshot })
provider.engine = engine

// ── exe / cwd 解析 ────────────────────────────────────────────────────────────
function exePrefix() {
  const s = provider.settings.normalize(readPartition(process.env).partition)
  return minimaxResolveExePrefix(process.env, s.binPath)
}

function resolveCwd(a) {
  if (a && a.cwd) return resolvePath(String(a.cwd))
  // 兜底链：用户 env 覆盖 → **会话真实目录** → process.cwd()。末两级很关键：
  // MCP server 由 DSH 以空 cwd 启动，process.cwd() 是 DSH 主进程目录而非用户项目。
  const envCwd = process.env.MINIMAX_BRIDGE_CWD
  if (envCwd) return resolvePath(String(envCwd))
  return resolveCwdWithSession(null, '', resolvePath)
}

function baseResult(over) {
  return Object.assign({
    ok: false, status: 'ERROR', response: '', sessionId: null, durationSeconds: null,
    numTurns: null, totalTokens: null, exitCode: null, mode: 'auto', backend: null, stderr: ''
  }, over)
}

/**
 * spawn 规格。
 *
 * 正常情况下不需要 shell：minimaxResolveExePrefix 已把 `.cmd` 垫片改写成
 * [node, cli.js]（见 providers/minimax-cli.mjs），所以这里拿到的是原生可执行 + 普通参数。
 * 只有在极端情况（面板手填了一个无法推断入口的 .cmd/.bat）才退回 cmd.exe，并给出明确错误。
 * @returns {{file:string, args:string[], viaShell:boolean, error?:string}}
 */
function spawnSpec(argv) {
  const head = String(argv[0] || '')
  if (/\.(cmd|bat)$/i.test(head)) {
    // 走到这里说明垫片没被改写成 JS 入口：与其抛难懂的 EINVAL，不如说清楚怎么修。
    return {
      file: '', args: [], viaShell: false,
      error: 'cannot execute the npm .cmd shim directly on Windows (Node rejects .cmd/.bat since CVE-2024-27980). ' +
        'Point the settings "mcode 可执行文件路径" at mcode.cmd inside a standard npm prefix (the bridge rewrites it to its cli.js), ' +
        'or set MINIMAX_BIN / MCODE_BIN to the CLI entry JS. Current: ' + head
    }
  }
  return { file: head, args: argv.slice(1).map(String), viaShell: false }
}

// ── spawn（ExecResult 为单条 JSON：行到达即尝试折叠）───────────────────────────
function runMinimax(args) {
  return new Promise((resolve) => {
    const a = args || {}
    const prefix = exePrefix()
    const built = provider.buildArgv(prefix, a, { planActive: false, defaultMode: 'auto' })
    const cwd = resolveCwd(a)
    const spec = spawnSpec(built.argv)
    if (spec.error) {
      const res = baseResult({ status: 'MINIMAX_UNAVAILABLE', mode: built.mode, stderr: spec.error })
      engine.begin(cwd); engine.end(res, cwd)
      resolve(res)
      return
    }
    let child
    try {
      child = nodeSpawn(spec.file, spec.args, {
        cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        env: process.env
      })
    } catch (e) {
      const res = baseResult({ status: 'MINIMAX_UNAVAILABLE', mode: built.mode, stderr: 'mcode spawn failed: ' + String(e && e.message || e) })
      engine.begin(cwd); engine.end(res, cwd)
      resolve(res)
      return
    }
    engine.begin(cwd)
    let out = ''
    let err = ''
    let killed = false
    const timer = setTimeout(() => { killed = true; try { child.kill() } catch (e) { /* 已退出 */ } }, (built.timeoutSec + 60) * 1000)
    const stream = createLineStream((ln) => {
      const t = ln.trim()
      if (t.charAt(0) !== '{') return
      try { engine.foldEvent(JSON.parse(t), cwd) } catch (e) { /* 坏行跳过 */ }
    })
    child.stdout.on('data', (d) => {
      out += d
      if (out.length > 4000000) out = out.slice(-2000000)
      stream.pushChunk(String(d))
    })
    child.stderr.on('data', (d) => { err += d; if (err.length > 1000000) err = err.slice(-500000) })
    child.on('error', (e) => {
      clearTimeout(timer)
      stream.flush()
      const res = baseResult({ status: 'MINIMAX_UNAVAILABLE', mode: built.mode, stderr: 'mcode spawn failed: ' + String(e && e.message || e) })
      engine.end(res, cwd)
      resolve(res)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      stream.flush()
      const outcome = { exitCode: killed ? 124 : code }
      let res = provider.buildResult(provider.parseJson(out), outcome, built.mode, err, out, null)
      if (killed && !res.ok) {
        res.status = 'HUNG_TIMEOUT'
        res.stderr = (res.stderr ? res.stderr + ' ' : '') + '[killed by DSH timeout guard after ' + built.timeoutSec + 's; if this was a long-running task raise timeoutSec]'
      }
      engine.end(res, cwd)
      resolve(res)
    })
  })
}

function textResult(res) {
  if (res.fallback) {
    return 'minimax unavailable (' + res.reason + '). Use native tools / the local model for this task; do not retry minimax.'
  }
  const limited = !res.ok && provider.isLimited(res)
  const head = 'minimax ' + (res.ok ? 'OK' : 'FAILED') + ' [status=' + res.status +
    (res.sessionId ? ' session=' + res.sessionId : '') +
    (res.totalTokens != null ? ' tokens=' + res.totalTokens : '') + ']'
  const hint = typeof provider.failureHint === 'function' ? provider.failureHint(res) : ''
  let note = ''
  if (limited) note = '\n\n[Note: this looks like a rate-limit / quota failure. Do NOT retry minimax in a loop; finish the task with your own tools, or ask the user.]'
  const body = res.response || (res.stderr ? '[stderr] ' + res.stderr : (res.rawStdout ? '[raw] ' + res.rawStdout : ''))
  return head + (body ? '\n\n' + body : '') + (hint ? '\n\n' + hint : '') + note
}

// ── 工具面（与描述符同源：名字/schema 一律从 descriptor 取，禁止第二份定义）──────
function toolList(env) {
  const d = provider.tools
  const extra = provider.extraTools || []
  return [d.run, d.continue, d.status].concat(extra.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })))
    .map((t) => Object.assign({}, t))
}

export function tools(env) {
  return toolList(env)
}

export async function call(name, args, io) {
  if (io) lastIo = io
  if (!lastIo) return 'minimax error: MCP io not initialized'
  const a = args || {}
  const d = provider.tools
  if (name === d.status.name) {
    return renderStatus(provider.statusToolLogic(a), provider)[0].text
  }
  const extra = provider.extraTools || []
  const hit = extra.find((t) => t.name === name)
  if (hit) {
    const res = await hit.logic(a)
    return hit.render(a, res)[0].text
  }
  if (!a.prompt || !String(a.prompt).trim()) return 'minimax error: prompt is required'
  const mapped = Object.assign({}, a)
  if (name === d.continue.name) {
    // continue 的会话语义：sessionId 优先，否则 latest → --continue。
    if (!mapped.sessionId && mapped.latest) mapped.continueLatest = true
    delete mapped.latest
  }
  const res = await runMinimax(mapped)
  return textResult(res)
}

export function check(env) {
  const ts = tools(env)
  const names = ts.map((t) => t.name)
  for (const t of ts) {
    if (!t.name || !t.description || !t.inputSchema || t.inputSchema.type !== 'object') throw new Error('minimax mcp: bad tool def ' + JSON.stringify(t && t.name))
  }
  // MCP 面必须覆盖 descriptor 三件套（名字一致，提示词连续性红线）。
  for (const k of ['run', 'continue', 'status']) {
    if (!names.includes(provider.tools[k].name)) throw new Error('minimax mcp: tools surface missing descriptor name ' + provider.tools[k].name)
  }
  // argv 契约漂移锁（实测 mcode 0.7.9 的旗集）。
  const b = provider.buildArgv(['mcode'], { prompt: 'x' }, { planActive: false })
  for (const f of ['exec', '--output-format', 'json', '--permission']) {
    if (b.argv.indexOf(f) < 0) throw new Error('minimax mcp: argv contract drift: ' + f)
  }
  // prompt 必须是最后一个位置参数（mcode 的位置参数语义）。
  if (b.argv[b.argv.length - 1] !== 'x') throw new Error('minimax mcp: prompt must be the trailing positional argument')
  // --permission ask 在无头模式会被 CLI 拒绝，本桥绝不发它。
  if (b.argv.indexOf('ask') >= 0) throw new Error('minimax mcp: must never emit --permission ask (headless rejects it)')
  // 续聊：--session 与 --continue 互斥。
  const r = provider.buildArgv(['mcode'], { prompt: 'x', sessionId: 'sid-1' }, { planActive: false })
  if (r.argv.indexOf('--session') < 0 || r.argv.indexOf('--session') >= 0 && r.argv[r.argv.indexOf('--session') + 1] !== 'sid-1') {
    throw new Error('minimax mcp: sessionId must land as --session <id>')
  }
  if (r.argv.indexOf('--continue') >= 0) throw new Error('minimax mcp: sessionId and --continue are mutually exclusive')
  // 设置分区键漂移锁。
  const keys = provider.settings.keys
  if (keys.indexOf('backupModels') < 0) throw new Error('minimax mcp: settings.keys must include backupModels')
  // 模型工具必须在面上（mcode 无 models 子命令，这是唯一清单入口）。
  const mt = ts.find((t) => /_models$/.test(t.name))
  if (!mt) throw new Error('minimax mcp: missing minimax_models tool')
  if (!/provider list/.test(String(mt.description))) throw new Error('minimax mcp: minimax_models must document the provider list source')
  return true
}
