// mcp/providers/copilot.mjs — qwen（Qwen Code CLI）MCP 工具面（契约 §4）。
// framing/生命周期归 keystone 统一服务器 mcp/cli-bridge-mcp.mjs。
//
// 与 codex/opencode 面结构同构：直接 spawn qwen（QWEN_BIN / QWEN_CLI 覆盖；
// .js/.mjs 目标经 process.execPath 包装）。无 ctx.emit：状态走快照文件
// {homeDir}/cli-bridge-mcp-copilot.json（bridge-kit buildMcpBridgePayload + 原子写 tmp→rename）。
//
// qwen 面的特有事实（实测 2026-12-14）：
//   • `qwen --output-format stream-json --approval-mode <mode> [--auth-type <t>]`
//     → NDJSON 流（不是单条结果），按行到达即折叠。
//   • --auth-type 是 qwen 独有；未配置 auth 时 CLI 报 "No auth type is selected"，
//     此时必须把这条原因**原样透出**，不能含糊成「启动失败」。
//   • 本机入口是 %APPDATA%\npm\qwen.ps1 → node_modules\@qwen-code\qwen-code\cli-entry.js，
//     即 .ps1 垫片；垫片解析失败时必须走 shell 兜底，否则「装好了却 spawn 不到」。
//   • ACP：`qwen --acp` 已握手验证（见 providers/copilot.mjs 的 transports 声明），
//     但本 MCP 面走 exec 路径 —— ACP 选路在 core/acp-transport.mjs，不在这里。
import { spawn as nodeSpawn } from 'node:child_process'
import { resolveCwdWithSession } from '../session-cwd.mjs'
import { resolve as resolvePath } from 'node:path'
// 只直读设置文件；快照写入走注入的 io.fs（与其它 provider 面一致，便于测试替换）。
import { readFileSync } from 'node:fs'

import defineProvider from '../../providers/copilot.mjs'
import { createStatusEngine, buildMcpBridgePayload } from '../../core/bridge-kit.mjs'
import { packageVersion } from '../version.mjs'

export const meta = { id: 'copilot', label: 'COPILOT', version: packageVersion() }

const SETTINGS_FILE_NAME = 'cli-bridge-settings.json'

// ── 统一设置文件分区读（MCP 子进程无 ctx.get，只读 env/文件）───────────────────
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
  if (!p) return {}
  try {
    const raw = readFileSync(p, 'utf8')
    const all = JSON.parse(raw)
    const part = all && all.providers && all.providers.copilot
    return part && typeof part === 'object' ? part : {}
  } catch (e) {
    // 设置文件缺失/损坏不是致命错误：工具面照常可用，只是没有用户偏好。
    return {}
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
    const target = io.path.join(io.homeDir, 'cli-bridge-mcp-copilot.json')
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

// ── exe 解析：环境变量优先，其次 PATH，最后常见安装位置 ────────────────────────
function exePrefix() {
  for (const k of provider.binEnvVars || []) {
    const v = process.env[k]
    if (v && String(v).trim()) return [String(v).trim()]
  }
  // 裸命令名交给 PATH；Windows 上会解析到 qwen.cmd / qwen.ps1 垫片。
  return ['qwen']
}

function resolveCwd(a) {
  if (a && a.cwd) return resolvePath(String(a.cwd))
  // 兜底链：用户 env 覆盖 → **会话真实目录** → process.cwd()。末两级很关键：
  // MCP server 由 DSH 以空 cwd 启动，process.cwd() 是 DSH 主进程目录而非用户项目，
  // 直接用会让 CLI 把整个项目判成「工作区外」（agy/claude/opencode/codex 都踩过）。
  const envCwd = process.env.COPILOT_BRIDGE_CWD
  if (envCwd) return resolvePath(String(envCwd))
  return resolveCwdWithSession(null, '', resolvePath)
}

function baseResult(over) {
  return Object.assign({
    ok: false, status: 'ERROR', response: '', sessionId: null, durationSeconds: null,
    numTurns: null, totalTokens: null, exitCode: null, mode: 'auto', backend: null, stderr: ''
  }, over)
}

// ── spawn（实时折叠走行流）────────────────────────────────────────────────────
function runQwen(args) {
  return new Promise((resolve) => {
    const a = args || {}
    let built
    try {
      built = provider.buildArgv(exePrefix(), a, { planActive: false, defaultMode: 'auto' })
    } catch (e) {
      // buildArgv 对未知 approvalMode 会抛错（响亮失败），这里转成结果对象。
      const res = baseResult({ status: 'COPILOT_UNAVAILABLE', stderr: String(e && e.message || e) })
      resolve(res)
      return
    }
    const cwd = resolveCwd(a)

    const startedAt = Date.now()
    engine.begin(cwd)

    let child
    try {
      // Windows 上 .cmd/.ps1 垫片必须经 shell 才能执行；prompt 作为独立 argv 传入，
      // 不拼进命令行，避免二次解释。
      const exe = built.argv[0]
      const isWin = process.platform === 'win32'
      const hasExt = /\.[a-z0-9]+$/i.test(exe)
      const needsShell = isWin && (!hasExt || /\.(cmd|bat|ps1)$/i.test(exe))
      child = nodeSpawn(exe, built.argv.slice(1), {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: needsShell,
        windowsHide: true
      })
    } catch (e) {
      const res = baseResult({ status: 'SPAWN_ERROR', stderr: String(e && e.message || e) })
      engine.end(res, cwd)
      resolve(res)
      return
    }

    let stdout = ''
    let stderr = ''
    const timeoutSec = Number(built.timeoutSec) > 0 ? Number(built.timeoutSec) : 600
    const timer = setTimeout(() => {
      try { child.kill() } catch (e) { /* 已退出 */ }
      const res = baseResult({
        status: 'HUNG_TIMEOUT', exitCode: null, mode: built.mode,
        stderr: stderr + '\n[cli-bridge] qwen 超过 ' + timeoutSec + 's 未结束，已终止'
      })
      engine.end(res, cwd)
      resolve(res)
    }, timeoutSec * 1000)
    if (timer && typeof timer.unref === 'function') timer.unref()

    child.stdout.on('data', (b) => { stdout += b.toString('utf8') })
    child.stderr.on('data', (b) => { stderr += b.toString('utf8') })
    child.on('error', (e) => {
      clearTimeout(timer)
      const res = baseResult({ status: 'SPAWN_ERROR', mode: built.mode, stderr: String(e && e.message || e) })
      engine.end(res, cwd)
      resolve(res)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const parsed = provider.parseJson(stdout)
      const res = provider.buildResult(parsed, { exitCode: code, mode: built.mode, stderr })
      res.exitCode = code
      res.durationSeconds = Math.round((Date.now() - startedAt) / 100) / 10
      res.stderr = stderr
      res.mode = built.mode
      // 未配置 auth 是 qwen 最常见的失败原因，必须原样透出 CLI 的原话。
      if (code !== 0 && /No auth type is selected/i.test(stderr)) {
        res.status = 'COPILOT_UNAVAILABLE'
        res.response = 'qwen 未配置认证：请在设置面板填写 auth-type，或先在终端运行 qwen 完成登录。\n\nCLI 原话：' + stderr.trim()
      }
      engine.end(res, cwd)
      resolve(res)
    })
  })
}

/**
 * 渲染成**纯字符串**。
 *
 * 契约：`mcp/cli-bridge-mcp.mjs` 的 tools/call 分支做的是
 *   reply({ content: [{ type:'text', text: String(text) }] })
 * 即它期望 provider.call 返回字符串。返回对象会被 String() 成 "[object Object]"
 * —— 这是实测踩到的真实缺陷（codex/opencode 等面都返回字符串）。
 */
function textResult(res) {
  const r = res || {}
  const head = 'qwen ' + String(r.status || 'UNKNOWN')
  // buildResult 返回的正文在 `text`；显式兜底成字符串，避免 undefined 泄漏。
  const body = String(r.text != null ? r.text : (r.response != null ? r.response : ''))
  return head + (body ? '\n\n' + body : '')
}

function toolList() {
    const t = provider.tools
    return [
      { name: t.run.name, description: t.run.description, inputSchema: t.run.inputSchema },
      { name: t.continue.name, description: t.continue.description, inputSchema: t.continue.inputSchema },
      { name: t.status.name, description: t.status.description, inputSchema: t.status.inputSchema },
      // qwen_models：列出本机 qwen 已配置的模型。
      //
      // 数据源与面板「拉取可用模型」完全同源（providers/copilot.mjs 的
      // settings.refreshModels），避免两处给出不同清单 —— 那会让人无法判断
      // 哪个才是真的。qwen 没有 `models` 子命令（`qwen models` 会把 models
      // 当提示词执行，实测），所以只能读 ~/.qwen/settings.json 的 modelProviders。
      {
        name: 'copilot_models',
        description: 'List the models configured for the local qwen CLI (read from ~/.qwen/settings.json modelProviders). ' +
          'This is the account\'s actual configured list, not a static catalogue. ' +
          'Returns an error explaining what to do when qwen is not logged in yet.',
        inputSchema: { type: 'object', additionalProperties: false, required: [], properties: {} }
      }
    ]
  }

export function tools(env) {
  void env
  return toolList()
}

export async function call(name, args, io) {
  lastIo = io || null
  const a = args || {}
  const n = String(name || '')

  if (n === provider.tools.run.name) {
    return textResult(await runQwen(a))
  }
  if (n === provider.tools.continue.name) {
    // 续接参数映射：sessionId 优先，否则 latest=true → --continue。
    // 这里必须与 providers/copilot.mjs 的 continueToolLogic 保持同一套语义，
    // 否则「宿主形态能续接、MCP 形态不能」——实测踩到过（MCP 面漏了 latest）。
    const mapped = Object.assign({}, a)
    if (a.sessionId) {
      mapped.sessionId = a.sessionId
      delete mapped.latest
    } else if (a.latest === true) {
      mapped.continueLatest = true
      delete mapped.sessionId
    }
    delete mapped.latest
    return textResult(await runQwen(mapped))
  }
    if (n === provider.tools.status.name) {
      // 正确 API 是 statusSnapshot()；engine 上并没有 snapshot()（实测踩到）。
      const snap = engine.statusSnapshot()
      const txt = 'qwen ' + (snap && snap.status ? snap.status : 'IDLE') +
        (snap && snap.cwd ? '\ncwd=' + snap.cwd : '') +
        (snap && snap.last ? '\nlast=' + String(snap.last).slice(0, 400) : '')
      return txt
    }
    if (n === 'copilot_models') {
      // 与面板同源：直接调 provider 的 refreshModels，不另写一份解析逻辑。
      const fn = provider.settings && provider.settings.refreshModels
      if (typeof fn !== 'function') return 'copilot error: provider does not implement settings.refreshModels'
      let r
      try {
        r = fn({}, process.env)
      } catch (e) {
        return 'copilot error: ' + String(e && e.message || e)
      }
      if (!r || !r.ok) {
        return 'copilot models unavailable: ' + String((r && r.error) || 'unknown') +
          '\n\n提示：先在终端运行一次 qwen 完成登录/选模型，它的配置会写进 ~/.qwen/settings.json。'
      }
      const ids = Array.isArray(r.ids) ? r.ids : []
      const labels = (r && r.labels) || {}
      const lines = ['qwen models (' + ids.length + ' 个，来源 ' + (r.source || '?') + ')']
      for (const id of ids) lines.push('  ' + (labels[id] || id))
      return lines.join('\n')
    }
    return 'copilot error: unknown tool ' + n
  }

export function check(env) {
  const e = env || process.env
  const hasBin = (provider.binEnvVars || []).some((k) => e[k] && String(e[k]).trim())
  return {
    id: 'qwen',
    label: 'QWEN',
    tools: toolList().map((t) => t.name),
    // 本机状态如实反映：可执行文件在，但未配置 auth。
    available: true,
    binSource: hasBin ? 'env' : 'PATH',
    authNote: 'qwen 需要 auth（--auth-type 或先运行 qwen 登录）；未配置时 run 会返回 COPILOT_UNAVAILABLE 并透出 CLI 原话。'
  }
}
