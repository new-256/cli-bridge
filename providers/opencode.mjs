// providers/opencode.mjs — opencode provider descriptor（第四家 CLI，无旧包可迁）。
//
// 基线 = 本机实测 OpenCode V2 CLI v2.0.29（桌面版自带 opencode-cli.exe）+ 源码 emit 全集。
// 完整 CLI 事实表见 docs/HANDOVER.md §13；这里只留写代码时最容易踩的几条：
//   • 非交互 = `opencode run "<prompt>"`，prompt 是【位置参数】（run 子命令无 --prompt；
//     `-p` 是 --password）。`--format json` → NDJSON。`--auto` = 自动批准权限。
//   • ⚠️ V2 无 --dir（cwd 靠 spawn）、无 --variant（并入 --model#variant）。
//   • 退出码才是成败判据：0 成功 / 1 错误 / 130 SIGINT。
//   • ⚠️ 无 result/complete/init 事件；type 全集 = step_start/text/reasoning/tool_use/
//     step_finish/error。文本在 part.text，统计在 step_finish.part —— 两者是不同事件。
//
// 红线（PROVIDER-CONTRACT.md §8 + §1）：
//  - 本文件会被 build 内联进 dynamic 沙箱（new Function）：绝不出现 import.meta 字面量；
//    process 只经 deps 注入或 typeof 守卫读取；宿主能力全部走 deps/attach(hostOpts)。
//  - 只允许 import '../core/bridge-kit.mjs'（以及同目录的 opencode-exe.mjs 片文件，
//    build 会把 providers/opencode-*.mjs 一并内联进同一沙箱作用域）。
// 契约 §3.2：设置面板**不自动探测**模型列表 —— settings.meta() 只读上次手动拉取的
// 缓存（缓存在 providers/opencode-exe.mjs），用户点「拉取可用模型」才走 refreshModels。
import { createStatusEngine, createRunner, clampInt, isLimited } from '../core/bridge-kit.mjs'
import {
  candidateExePaths, resolveExePrefix, parseModelList,
  sortModelsFreeFirst, fetchModelsDetailed, cachedModels, rememberModels
} from './opencode-exe.mjs'
export { candidateExePaths, resolveExePrefix, parseModelList }

function nowIso() { return new Date().toISOString() }

/**
 * opencode 的版本探测名清单。
 *
 * opencode 有两种安装形态，命令名不同，而且本机实测**都不在 PATH 上**：
 *   ① npm 全局包 opencode-ai → PATH 上是 `opencode`
 *   ② 桌面版 → %LOCALAPPDATA%\Programs\ai.opencode.desktop\resources\opencode-cli.exe
 *      （桌面版不把 CLI 加到 PATH，所以纯按名字永远探不到）
 *
 * 这里把两种都列上，探测时逐个试。写不存在的路径没有副作用（会 ENOENT 跳过）。
 */
function buildOpencodeProbeNames() {
  const out = ['opencode', 'opencode-cli']
  const local = String(process.env.LOCALAPPDATA || '').trim()
  if (local) {
    out.push(local + '\\Programs\\ai.opencode.desktop\\resources\\opencode-cli.exe')
  }
  return out
}

/**
 * 备用模型清单归一（六家同一语义；各 provider 自带副本以遵守沙箱"同作用域、禁止跨文件 import"纪律）。
 * 用户明确要求：备用模型只是**手动备选**，本桥绝不自动切换、绝不自动重试。
 */
function normalizeBackupModels(raw) {
  if (Array.isArray(raw)) raw = raw.join(',')
  const text = typeof raw === 'string' ? raw : ''
  const out = []
  for (const piece of String(text).split(/[,;\r\n]+/)) {
    const v = piece.trim()
    if (!v) continue
    if (out.indexOf(v) < 0) out.push(v)
  }
  return out.join(',')
}

/** 备用模型数（诊断行用）。 */
function backupModelCount(raw) {
  const norm = normalizeBackupModels(raw)
  return norm ? norm.split(',').filter(Boolean).length : 0
}

// 模型清单 → 下拉选项 / id→label 映射（免费模型带 [free] 后缀，与 opencode_models 展示一致）。
function modelLabel(m) { return String(m.id) + ((m && m.free) ? '  [free]' : '') }
function modelsToOptions(models) {
  return (Array.isArray(models) ? models : []).map((m) => ({ value: String(m.id), label: modelLabel(m) }))
}

// 可执行文件探测 / 模型清单解析 / 手动拉取缓存全部在 providers/opencode-exe.mjs，
// 本文件只消费（契约 §3.2：settings.meta 只读缓存，绝不在面板渲染时 spawn）。
// 二进制名是 opencode-cli（V2 桌面版自带）：V1/V2 不能并存安装（官方原话），
// 故不做 opencode.exe 兜底，以免误命中另一个版本。

// ── 三工具 schema ────────────────────────────────────────────────────────────
const RUN_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['prompt'],
  properties: {
    prompt: { type: 'string', description: 'The task instruction for opencode. On first dispatch for a topic, include a compact CONTEXT preamble (goal, repo root, key paths, decisions/constraints; point at paths, do not paste file contents — opencode reads the repo itself). For follow-ups on the same topic, use opencode_continue with latest=true or sessionId (opencode keeps session context; state only what is new).' },
    model: { type: 'string', description: 'Optional model in provider/model form (e.g. "opencode/big-pickle"). Prefer a -free model when the task does not need a frontier model. Omit to use the model chosen in the CLI Bridge settings panel, or (if unset there) opencode\'s own default.' },
    agent: { type: 'string', description: 'Optional opencode agent name (primary agents only; subagent names are rejected by opencode itself).' },
    cwd: { type: 'string', description: 'Working directory for opencode. Defaults to the DSH workspace root.' },
    files: { type: 'array', items: { type: 'string' }, description: 'Optional file paths to attach to the message.' },
    title: { type: 'string', description: 'Optional session title (opencode truncates the prompt when omitted).' },
    timeoutSec: { type: 'integer', description: 'Execution timeout seconds (10-3600, default 600).' },
    autoApprove: { type: 'boolean', description: 'Default true: pass --auto so opencode auto-approves permissions and never blocks on a prompt. Set false to require explicit approval (opencode may then block and hit the timeout).' },
    background: { type: 'boolean', description: 'Defaults to true: dispatch returns a jobId immediately; collect with job_output, watch progress with opencode_status. Set false to block for the final answer.' }
  }
}
const CONTINUE_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['prompt'],
  properties: {
    prompt: { type: 'string', description: 'Follow-up instruction for the ongoing opencode session. State only what is new; opencode preserves its session context.' },
    sessionId: { type: 'string', description: 'opencode session id to continue (from a prior opencode_run result).' },
    latest: { type: 'boolean', description: 'Continue the most recent opencode session instead of a specific id.' },
    model: { type: 'string', description: 'Optional model in provider/model form.' },
    agent: { type: 'string', description: 'Optional opencode agent name.' },
    cwd: { type: 'string', description: 'Working directory for opencode.' },
    files: { type: 'array', items: { type: 'string' }, description: 'Optional file paths to attach.' },
    timeoutSec: { type: 'integer', description: 'Execution timeout seconds (10-3600, default 600).' },
    autoApprove: { type: 'boolean', description: 'Default true: pass --auto. Set false to require explicit approval.' },
    background: { type: 'boolean', description: 'Defaults to true: dispatch returns a jobId immediately; collect with job_output, watch progress with opencode_status. Set false to block for the final answer.' }
  }
}
const STATUS_PARAMS = { type: 'object', additionalProperties: false, required: [], properties: { cwd: { type: 'string', description: 'Optional: filter the snapshot to a single project (working directory).' } } }

// opencode_models（附加工具）：列出本机 opencode 可用模型（免费模型优先展示）。
const MODELS_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: [],
  properties: {
    freeOnly: { type: 'boolean', description: 'Return only free models (id ends with -free). Default false = all.' },
    provider: { type: 'string', description: 'Optional provider filter, e.g. "opencode" or "opencode-go".' }
  }
}
const MODELS_DESCRIPTION = 'List the models available to the local opencode CLI (from `opencode models`). Returns { ok, models: [{id, provider, name, free}], count }. Use this to pick a model before opencode_run, or to check which models are free. Prefer a -free model for routine work and reserve paid/frontier models for tasks that genuinely need them. If the CLI is missing or not logged in, this returns ok:false with an actionable error — it never silently invents a model list.'

function renderModels(value) {
  const v = value || {}
  if (!v.ok) return [{ type: 'text', text: 'opencode_models failed: ' + String(v.error || 'unknown') }]
  const list = Array.isArray(v.models) ? v.models : []
  if (!list.length) return [{ type: 'text', text: 'opencode_models: no models returned' }]
  const lines = ['opencode models (' + list.length + '):']
  for (const m of list.slice(0, 40)) lines.push('  ' + m.id + (m.free ? '  [free]' : ''))
  if (list.length > 40) lines.push('  … and ' + (list.length - 40) + ' more')
  const free = list.filter((m) => m.free).length
  lines.push('free: ' + free + ' / ' + list.length)
  return [{ type: 'text', text: lines.join('\n') }]
}

export default function defineProvider(deps = {}) {
  const env = deps.env || {}
  let host = null
  let settingsRef = { binPath: '', defaultModel: '', defaultAgent: '' }

  /**
   * 取当前生效的偏好设置。三条来源按优先级合并，每次 buildArgv 都重新读 ——
   * 面板改默认模型后无需重启即生效：
   *   1) `host.getSettings('opencode')` —— preset/dynamic 形态（attach 时由宿主注入）；
   *   2) `deps.readSettings()` —— MCP 形态（真 Node 进程，每次现读设置文件）；
   *   3) `settingsRef` —— attach 时固化的一次性快照 / 缺省值。
   * 三条都拿不到 → 缺省空值（= 不传 --model，交给 opencode 自身配置决定）。
   *
   * 历史坑：MCP 形态不 attach（自建 engine），只认 host.getSettings 会让面板设置的
   * defaultModel 在 MCP 面对 opencode_run 完全失效 —— 只有 args.model 才落地。
   * 三个形态行为不一致是缺陷，故此处统一把 readSettings 纳入（与 mimo 同构）。
   */
  function currentSettings() {
    const out = Object.assign({}, settingsRef)
    try {
      if (typeof deps.readSettings === 'function') {
        const r = deps.readSettings()
        if (r && typeof r === 'object') {
          const part = ('partition' in r || 'path' in r || 'home' in r) ? r.partition : r
          if (part && typeof part === 'object') Object.assign(out, part)
        }
      }
    } catch (e) { }
    try {
      if (host && typeof host.getSettings === 'function') {
        const s = host.getSettings('opencode')
        if (s && typeof s === 'object') Object.assign(out, s)
      }
    } catch (e) { }
    return out
  }

  const descriptor = {
    id: 'opencode', label: 'OPENCODE', presetId: 'cli-bridge-first', defaultBackend: null, defaultMode: 'auto',
    exeName: 'opencode-cli', binEnvVars: ['OPENCODE_BIN', 'OPENCODE_CLI'], unavailableStatus: 'OPENCODE_UNAVAILABLE',

    // ACP 传输声明（见 docs/ARCHITECTURE-LAYERS.md §3）。
    // 实测握手通过（scripts/verify-acp-live.mjs），capabilities:
    //   session = [additionalDirectories, close, delete, fork, list, resume]
    //   prompt  = [embeddedContext, image]
    // 选路由 core/acp-transport.mjs 的 resolveTransport() 决定，必须显式且带 reason。
    transports: {
      acp: { argv: ['acp'], protocol: 'acp-json-rpc', verified: '2026-12-14' },
      exec: { protocol: 'json-lines' }
    },

    // 单后端：opencode 自身选择 provider/model，桥不引入第二后端概念。
    backends() { return null },
    normalizeBackend() { return null },
    resolveBackend(args, target, preferred) { return null },

    // 实测 flag 集（V2.0.29）。
    buildArgv(exePrefix, args, opts) {
      const o = opts || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      argv.push('run', String(args.prompt), '--format', 'json')
      if (args.autoApprove !== false) argv.push('--auto')
      const timeoutSec = clampInt(args.timeoutSec, 600, 10, 3600)
      // 模型优先级：调用参数 > 设置面板 defaultModel > 不传（交给 opencode 自身默认）。
      // 用户要求「不设默认 → 由 opencode 自决」，故 settingsRef.defaultModel 为空时不落地 --model。
      const model = args.model || currentSettings().defaultModel || ''
      if (model) argv.push('--model', String(model))
      const agent = args.agent || currentSettings().defaultAgent || ''
      if (agent) argv.push('--agent', String(agent))
      if (args.title) argv.push('--title', String(args.title))
      if (Array.isArray(args.files)) for (const f of args.files) { if (f) argv.push('--file', String(f)) }
      if (args.sessionId) argv.push('--session', String(args.sessionId))
      else if (args.continueLatest) argv.push('--continue')
      return { argv, mode: 'auto', timeoutSec }
    },

    // JSONL（每行一个 JSON 对象）。事件 type 取自 CLI 源码 emit 全集（实测一致）：
    // step_start / text / reasoning / tool_use / step_finish / error。
    // ⚠️ 不存在 result/complete/init 事件 —— 终止判据是「进程退出码」，不是某个终态事件。
    // ⚠️ 文本与统计在【不同】事件里：text.part.text 是回复正文，step_finish.part 只有
    //    cost/tokens。若直接取 step_finish 会得到「成功但正文为空」的结果。
    // ⚠️ 因此必须【正向】扫完整个流再决策：倒序会在读到 text 之前就命中末尾的
    //    step_finish 并返回，回填永远为空（第一版实现的真实 bug）。
    //   实测一次真实调用只产生 step_start + text（无 step_finish）—— 末段 text 兜底
    //   是活的必经分支，不是死代码。
    // 决策优先级：error > step_finish > 末段 text > 末条事件；命中前两者时把末段文本
    // 回填进 part.text，让 buildResult 统一从 part.text 读正文。
    // 无 JSON 时返回 null，由 buildResult 走纯文本兜底（绝不假造 status）。
    parseJson(stdoutText) {
      const trimmed = String(stdoutText || '').trim()
      if (!trimmed) return null
      const lines = trimmed.split(/\r?\n/).filter(Boolean)
      let lastText = null
      let lastTextStr = ''
      let terminal = null
      let fallback = null
      for (const raw of lines) {
        const ln = raw.trim()
        if (!ln.startsWith('{')) continue
        let obj
        try { obj = JSON.parse(ln) } catch (e) { continue }
        if (!obj || typeof obj !== 'object') continue
        const part = obj.part && typeof obj.part === 'object' ? obj.part : null
        if (obj.type === 'text' && part && typeof part.text === 'string') {
          lastText = obj
          lastTextStr = part.text
        } else if (obj.type === 'error') {
          terminal = obj
        } else if (obj.type === 'step_finish') {
          if (!terminal || terminal.type !== 'error') terminal = obj
        }
        fallback = obj
      }
      if (terminal) {
        const part = terminal.part && typeof terminal.part === 'object' ? terminal.part : null
        if (lastTextStr && !(part && typeof part.text === 'string')) {
          terminal.part = Object.assign({}, part || {}, { text: lastTextStr })
        }
        return terminal
      }
      return lastText || fallback
    },

    // 统一结果对象（契约 §1 buildResult 行）。
    // 事件负载一律在 part 里（CLI emit: {type,timestamp,sessionID,...data}，data = {part}）。
    // 终止判据 = exit code（0 成功 / 1 错误 / 130 SIGINT），不存在 result 事件可依赖。
    buildResult(parsed, outcome, mode, stderrText, stdoutText, backend) {
      const exitCode = outcome ? outcome.exitCode : null
      const stderr = stderrText ? String(stderrText).slice(-2000) : ''
      if (parsed && typeof parsed === 'object') {
        const sessionId = typeof parsed.sessionID === 'string' ? parsed.sessionID
          : (typeof parsed.sessionId === 'string' ? parsed.sessionId : null)
        const part = parsed.part && typeof parsed.part === 'object' ? parsed.part : {}
        const errObj = parsed.error && typeof parsed.error === 'object' ? parsed.error : null
        const dataObj = errObj && errObj.data && typeof errObj.data === 'object' ? errObj.data : null
        const errMsg = dataObj && typeof dataObj.message === 'string' ? dataObj.message
          : (errObj && typeof errObj.message === 'string' ? errObj.message
            : (typeof parsed.error === 'string' ? parsed.error : ''))
        let response = ''
        if (typeof part.text === 'string') response = part.text
        else if (typeof parsed.response === 'string') response = parsed.response
        const isErrorEvent = parsed.type === 'error'
        let status
        if (exitCode === 130) status = 'ABORTED'
        else if (isErrorEvent) status = 'ERROR'
        else if (typeof parsed.status === 'string') status = parsed.status
        else status = exitCode === 0 ? 'SUCCESS' : 'ERROR'
        const tokens = part.tokens && typeof part.tokens === 'object' ? part.tokens : null
        let totalTokens = null
        if (tokens) {
          if (typeof tokens.total === 'number') totalTokens = tokens.total
          else if (typeof tokens.totalTokens === 'number') totalTokens = tokens.totalTokens
          else {
            let sum = 0
            let any = false
            for (const k of Object.keys(tokens)) {
              if (typeof tokens[k] === 'number') { sum += tokens[k]; any = true }
            }
            if (any) totalTokens = sum
          }
        }
        return {
          ok: exitCode === 0 && !isErrorEvent,
          status,
          response,
          sessionId,
          durationSeconds: null,
          numTurns: null,
          totalTokens,
          exitCode, mode, backend: backend || null,
          stderr: (stderr ? stderr + ' ' : '') + errMsg,
          cost: typeof part.cost === 'number' ? part.cost : null
        }
      }
      const text = String(stdoutText || '').trim()
      return {
        ok: exitCode === 0,
        status: exitCode === 0 ? 'SUCCESS' : 'ERROR',
        response: text,
        sessionId: null,
        durationSeconds: null, numTurns: null, totalTokens: null,
        exitCode, mode, backend: backend || null, stderr,
        rawStdout: text.slice(-2000)
      }
    },

    // 实时步骤折叠（写 project.current/trail）。
    // tool_use.part = { tool:"bash", state:{status,input,output,title,time}, … }
    // text.part     = { text:"…", time:{start,end} }
    foldStreamEvent(ev, p, summarizeArgs, maxArgLen, maxTrail) {
      if (!ev || typeof ev !== 'object') return
      const type = ev.type
      if (!type) return
      const part = ev.part && typeof ev.part === 'object' ? ev.part : {}
      p.updatedAt = Date.now()
      if (type === 'tool_use') {
        const tool = part.tool || part.name || 'tool'
        const st = part.state && typeof part.state === 'object' ? part.state : {}
        const args = summarizeArgs(st.input || part.input)
        const state = st.status === 'completed' ? 'DONE' : (st.status === 'failed' ? 'ERROR' : 'ACTIVE')
        const entry = { stepIndex: p.trail.length, state: state, tool: tool, args: args || null, at: nowIso() }
        p.trail.push(entry)
        const cap = maxTrail || 12
        if (p.trail.length > cap) p.trail.shift()
        if (p.current) p.current = null
      } else if (type === 'text' || type === 'reasoning') {
        const delta = typeof part.text === 'string' ? part.text : ''
        if (!delta) return
        const capLen = maxArgLen || 120
        p.current = { tool: type === 'reasoning' ? 'reasoning' : 'agent_response', args: { text_delta: String(delta).slice(0, capLen) }, stepIndex: p.trail.length, since: nowIso() }
      } else if (type === 'step_finish') {
        if (p.current) p.current = null
      }
    },

    isTransientCliError(res) {
      if (!res || res.ok) return false
      if (isLimited(res)) return false
      return res.status === 'ERROR_DURING_EXECUTION'
    },

    failureHint(res) {
      if (!res || res.ok) return ''
      const st = String(res.status || '')
      if (st === 'OPENCODE_UNAVAILABLE') return '[诊断] 未找到 opencode 可执行文件：请安装 OpenCode（桌面版自带 CLI），或在 CLI Bridge 设置面板填写 opencode 可执行文件路径。'
      const hay = String(res.stderr || '') + ' ' + String(res.response || '')
      if (/Incorrect API key|invalid_api_key|401|unauthorized|not logged|login/i.test(hay) && !/rate.?limit|quota|限流|额度/i.test(hay)) {
        return '[诊断] opencode 凭据问题（未登录 / API key 无效）：请让用户执行 `opencode auth login` 登录 provider。这不是限流。'
      }
      if (/No models available|no models|model not found|Unknown provider|not found.*model/i.test(hay)) {
        return '[诊断] opencode 没有可用模型或模型名无效：先用 opencode_models（或 `opencode models`）列出可用模型，再传 model。'
      }
      if (/quota|额度|exhausted|insufficient|credit|balance/i.test(hay)) {
        return '[诊断] opencode 额度可能耗尽：换一个（优先 -free）模型，或改用原生工具完成本任务。'
      }
      return ''
    },

    isSuccessStatus(st) { return st === 'SUCCESS' },

    tools: {
      run: { name: 'opencode_run', description: 'Dispatch a coding/build/debug/investigation task to the local opencode agent CLI and return its final answer. Prefer this for implementation, edits, refactors, multi-file investigation and debugging in every mode. DSH fully controls opencode: it always runs non-interactively with permissions auto-approved (opencode never blocks on a prompt). Use read-only native tools only for quick lookups and for final build/test verification. Runs in the background by default (returns a jobId immediately; collect with job_output); set background=false to block for the final answer.', inputSchema: RUN_PARAMS },
      continue: { name: 'opencode_continue', description: 'Continue an existing opencode session with a follow-up prompt, reusing opencode context. Pass sessionId from a prior opencode_run result, or set latest=true to continue the most recent opencode session. Same DSH-controlled, no-prompt execution as opencode_run.', inputSchema: CONTINUE_PARAMS },
      status: { name: 'opencode_status', description: 'Read a live snapshot of what the local opencode agent is currently doing. Returns one section per project (working directory): running count, the current step (tool name + arguments being executed, or agent_response thinking/typing), the recent step trail (tools executed, done/error), and the last completed run status + session id. Optional cwd filters to a single project. Call this to check on an in-flight opencode_run/opencode_continue without waiting for it to finish.', inputSchema: STATUS_PARAMS }
    },

    // opencode_models：宿主有 spawn 能力时注册（preset 注入 deps.process / MCP 注入
    // deps.nodeChild；dynamic 沙箱形态省略）。
    extraTools: (deps.process || deps.nodeChild) ? [{
      name: 'opencode_models',
      description: MODELS_DESCRIPTION,
      inputSchema: MODELS_PARAMS,
      render: renderModels,
      async logic(args) {
        return await descriptor.listModels(args || {})
      }
    }] : [],

    /**
     * 列出可用模型（三形态共用）。真实执行 `opencode models`；
     * CLI 缺失/未登录 → { ok:false, error }（绝不凭空造列表）。
     */
    async listModels(args) {
      const a = args || {}
      const child = deps.nodeChild
      if (!child || typeof child.spawn !== 'function') {
        // preset 形态：宿主 subprocess（attach 后可用）。
        if (!(host && host.subprocess)) return { ok: false, error: 'no spawn capability in this host form' }
      }
      const prefix = resolveExePrefix(env, currentSettings().binPath)
      const argv = prefix.slice(1).concat(['models'])
      const run = child && typeof child.spawn === 'function'
        ? spawnModelsNode(child, prefix[0], argv)
        : spawnModelsHost(argv)
      let res
      try { res = await run } catch (e) { return { ok: false, error: String(e && e.message || e) } }
      if (!res.ok) return res
      let list = res.models
      if (a.provider) {
        const pv = String(a.provider).toLowerCase()
        list = list.filter((m) => String(m.provider).toLowerCase() === pv)
      }
      if (a.freeOnly) list = list.filter((m) => m.free)
      // 免费模型优先展示（用户要求：优先用免费模型），与设置面板拉取列表同一排序。
      list = sortModelsFreeFirst(list)
      return { ok: true, models: list, count: list.length }
    },

    // 设置分区：用户可选「用哪个 opencode（exe 路径）」+「默认模型」+「默认 agent」+「备用模型」。
    // 一键安装声明（core/install-kit.mjs 消费）。
    install: {
      kind: 'npm',
      package: 'opencode-ai',
      bin: 'opencode',
      note: 'OpenCode 官方 npm 包。安装后需在终端运行一次 opencode 完成认证。'
    },

    /**
     * 版本探测提示（core/version-kit.mjs 消费）。
     *
     * 为什么需要它：exeName 是 `opencode-cli`（桌面版 resources 下的真实文件名），
     * 但 PATH 上/桌面版默认安装的可执行入口是 `opencode`。只按 exeName 探测会
     * 把已装的 opencode 误报成「未安装」（实测踩到）。
     * 这里把两个名字都列上，探测时逐个试。
     */
    versionProbeNames: buildOpencodeProbeNames(),
    settings: {
      keys: ['binPath', 'defaultModel', 'defaultAgent', 'backupModels'],
      defaults: () => ({ binPath: '', defaultModel: '', defaultAgent: '', backupModels: '' }),
      normalize: (raw) => {
        const r = raw && typeof raw === 'object' ? raw : {}
        const out = { binPath: '', defaultModel: '', defaultAgent: '', backupModels: '' }
        for (const k of ['binPath', 'defaultModel', 'defaultAgent']) {
          if (typeof r[k] === 'string') out[k] = String(r[k]).trim()
        }
        out.backupModels = normalizeBackupModels(r.backupModels)
        return out
      },
      meta: (env2) => {
        const e = env2 && typeof env2 === 'object' ? env2 : {}
        const s = currentSettings()
        // 契约 §3.2：面板渲染**只读缓存**（命中就填 options，没命中留空），绝不 spawn。
        // 探测改由用户点「拉取可用模型」显式触发（settings.refreshModels）。
        const options = modelsToOptions(cachedModels())
        // 默认给「可用 exe 路径」的下拉候选（env 覆盖 > 桌面版探测）。
        const exeCandidates = []
        if (e.OPENCODE_BIN || e.OPENCODE_CLI) exeCandidates.push(String(e.OPENCODE_BIN || e.OPENCODE_CLI))
        for (const p of candidateExePaths(e)) if (exeCandidates.indexOf(p) < 0) exeCandidates.push(p)
        return {
          titleSuffix: 'OpenCode',
          fields: [
            {
              key: 'binPath', label: 'opencode 可执行文件路径', type: 'select', allowCustom: true,
              options: exeCandidates.map((p) => ({ value: p, label: p })),
              placeholder: '留空 = 自动探测桌面版 / PATH',
              note: '检测到 ' + exeCandidates.length + ' 个候选；也可手动粘贴任意路径（含 .mjs 会经 node 启动）。'
            },
            {
              key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
              options: options,
              refresh: { label: '拉取可用模型' },
              placeholder: '留空 = 由 opencode 自身配置决定',
              note: options.length
                ? '共 ' + options.length + ' 个可用模型（上次手动拉取的结果，免费模型已排在前面）。点「拉取可用模型」可重新拉取；调用时传 model 可覆盖本项。'
                : '还没拉取过可用模型清单 —— 点右侧「拉取可用模型」按钮拉取（面板不再自动探测，避免拖慢首屏）。拉取失败会显示具体原因（CLI 未安装 / 未登录 / 超时）。仍可手动输入 provider/model。'
            },
            {
              key: 'defaultAgent', label: '默认 agent', type: 'select', allowCustom: true,
              options: [{ value: 'build', label: 'build（默认，全权限）' }, { value: 'plan', label: 'plan（只读）' }],
              placeholder: '留空 = opencode 默认 agent',
              note: 'opencode 只接受 primary agent；subagent 名会被 opencode 自身拒绝并回退。'
            },
            {
              key: 'backupModels', label: '备用模型', type: 'multiselect',
              placeholder: '例如 opencode-go/hy4-flash-free, opencode-go/longcat-2.5-free（逗号或换行分隔）',
              refresh: { label: '拉取可用模型' },
            note: '仅作**手动**备选清单：opencode_run 失败（地区限制/线路故障/模型下线）时，由你或智能体显式把 model 参数改成其中一个再重试。本桥绝不自动切换模型、绝不自动重试。以「拉取可用模型」与 opencode_models 的实时结果为准。'
            }
          ]
        }
      },
      /**
       * 契约 §3.2：手动拉取可用模型（面板按钮 → POST /cli-bridge/settings/models）。
       * 复用 opencode-exe.mjs 的同步探测（包一层 async 即可 —— 该端点本身就是串行
       * 请求，为它再写一套异步 spawn 只会多一份要维护的探测代码）。
       * 成功写回缓存让随后的 meta() 命中；失败**必须** ok:false + 可操作原因，
       * 绝不返回 { ok:true, ids:[] }，也绝不硬编码模型名冒充清单。
       */
      async refreshModels(settings, envArg) {
        const s = settings && typeof settings === 'object' ? settings : {}
        const e = envArg && typeof envArg === 'object' ? envArg : env
        const binPath = (typeof s.binPath === 'string' && s.binPath.trim()) ? s.binPath.trim() : (currentSettings().binPath || '')
        const r = fetchModelsDetailed(e, binPath, 15000)
        const source = 'opencode-models'
        if (!r.ok) return { ok: false, ids: [], source: source, error: r.error }
        const models = sortModelsFreeFirst(r.models)
        rememberModels(models)
        const labels = Object.create(null)
        for (const m of models) labels[m.id] = modelLabel(m)
        return { ok: true, ids: models.map((m) => String(m.id)), labels: labels, source: source }
      },
      diagnose: (settings, env2) => {
        const s = settings && typeof settings === 'object' ? settings : {}
        const e = env2 && typeof env2 === 'object' ? env2 : {}
        const bits = []
        const found = candidateExePaths(e)
        if (s.binPath) bits.push('bin=设置:' + s.binPath)
        else if (e.OPENCODE_BIN || e.OPENCODE_CLI) bits.push('bin=env:' + (e.OPENCODE_BIN || e.OPENCODE_CLI))
        else if (found.length) bits.push('bin=桌面版:' + found[0].split(/[\\/]/).slice(-3).join('/'))
        else bits.push('bin=PATH:opencode-cli')
        bits.push(s.defaultModel ? 'model=' + s.defaultModel : 'model=(opencode 自决)')
        if (s.defaultAgent) bits.push('agent=' + s.defaultAgent)
        const bk = backupModelCount(s.backupModels)
        if (bk) bits.push('backup=' + bk + '(手动可选，不自动切换)')
        return bits.join(' · ')
      }
    },

    mcp: { version: '0.2.2' }
  }

  // MCP/测试形态：真 child_process。
  function spawnModelsNode(child, exe, argv) {
    return new Promise((resolve) => {
      let c
      try { c = child.spawn(exe, argv, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }) }
      catch (e) { resolve({ ok: false, error: 'spawn: ' + String(e && e.message || e) }); return }
      let out = ''
      let err = ''
      const timer = setTimeout(() => { try { c.kill() } catch (e) {} }, 15000)
      c.stdout.on('data', (d) => { out += d })
      c.stderr.on('data', (d) => { err += d })
      c.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: 'spawn: ' + String(e && e.message || e) }) })
      c.on('close', (code) => {
        clearTimeout(timer)
        if (code !== 0) { resolve({ ok: false, error: '`opencode models` exited ' + code + ': ' + String(err || out).slice(0, 300) }); return }
        const list = parseModelList(out)
        if (!list.length) { resolve({ ok: false, error: 'no models parsed from output: ' + String(out).slice(0, 200) }); return }
        resolve({ ok: true, models: list })
      })
    })
  }

  // preset 形态：DSH subprocess。
  async function spawnModelsHost(argv) {
    try {
      const spec = { argv: [resolveExePrefix(env, currentSettings().binPath)[0]].concat(argv), stdio: { stdin: 'ignore', stdout: { maxBytes: 1000000 }, stderr: { maxBytes: 200000 } }, graceMs: 5000 }
      if (deps.process && typeof deps.process.cwd === 'function') spec.cwd = deps.process.cwd()
      const handle = host.subprocess.spawn(spec)
      const outcome = await handle.done
      const stdoutText = handle.collected && handle.collected.stdout ? handle.collected.stdout.readFrom(0).text : ''
      const stderrText = handle.collected && handle.collected.stderr ? handle.collected.stderr.readFrom(0).text : ''
      if (!outcome || outcome.exitCode !== 0) return { ok: false, error: '`opencode models` exited ' + (outcome && outcome.exitCode) + ': ' + String(stderrText || stdoutText).slice(0, 300) }
      const list = parseModelList(stdoutText)
      if (!list.length) return { ok: false, error: 'no models parsed from output: ' + String(stdoutText).slice(0, 200) }
      return { ok: true, models: list }
    } catch (e) { return { ok: false, error: String(e && e.message || e) } }
  }

  descriptor.runToolLogic = async function (args, exec) {
    const a = args || {}
    const normalized = a.background === undefined ? Object.assign({}, a, { background: false }) : a
    return this.runner.coreExecute(normalized, exec)
  }
  descriptor.continueToolLogic = async function (args, exec) {
    const a = args || {}
    const mapped = {
      prompt: a.prompt, model: a.model, agent: a.agent,
      cwd: a.cwd, files: a.files, timeoutSec: a.timeoutSec, autoApprove: a.autoApprove,
      background: a.background === undefined ? false : a.background
    }
    const sid = a.sessionId || null
    if (sid) mapped.sessionId = sid
    else if (a.latest) mapped.continueLatest = true
    return this.runner.coreExecute(mapped, exec)
  }
  descriptor.statusToolLogic = function (args) {
    const a = args || {}
    const snap = this.engine.statusSnapshot()
    if (a.cwd) {
      const key = String(a.cwd)
      snap.projects = snap.projects.filter((p) => p.cwd === key)
      const g = snap.projects[0]
      if (g) {
        Object.assign(snap, {
          state: g.state, running: g.running, current: g.current, trail: g.trail,
          lastStatus: g.lastStatus, lastAt: g.lastAt, lastSessionId: g.lastSessionId,
          lastBackend: g.lastBackend, fallbackActive: g.fallbackActive, updatedAt: g.updatedAt
        })
      }
    }
    return snap
  }

  descriptor.attach = function (hostOpts) {
    host = hostOpts || {}
    // 宿主注入 getSettings 时才能把面板偏好带进 buildArgv（preset/dynamic 形态）。
    try {
      if (typeof host.getSettings === 'function') {
        const s = host.getSettings('opencode')
        if (s && typeof s === 'object') settingsRef = descriptor.settings.normalize(s)
      }
    } catch (e) { }
    this.engine = createStatusEngine({ provider: this, publish: host.publish })
    const runner = createRunner(Object.assign({}, host, { provider: this, engine: this.engine }))
    this.runner = runner
    return runner
  }
  return descriptor
}
