// providers/minimax.mjs — MiniMax Code CLI（mcode）provider descriptor。
//
// 基线 = 官方文档（agent.minimaxi.com/docs/cli）+ 本机实测 mcode 0.7.9（Windows）：
//   • 无头执行 = `mcode exec [flags] <prompt>`；交互式 TUI 是 `mcode`（本桥不用）。
//   • `--output-format json` 输出**一条** ExecResult JSON（schemaVersion/type/status/output/
//     model/usage/durationMs），不是流；`stream-json` 才是 NDJSON 事件流。
//   • 退出码稳定：0 成功 / 2 参数错 / 3 配置错 / 4 任务失败 / 6 超时 / 7 超限 / 130 取消。
//   • `--permission smart|full|off`（默认 smart）；`ask` 在无头下会被直接拒绝。
//   • 续聊：`--session <id>` 或 `--continue`（两者互斥；`--resume` 是 --session 兼容别名）。
//   • `--cwd <path>` 由 CLI 自己切换工作区（不需要靠 spawn 的 cwd，但两者都给更稳）。
//   • 模型清单：CLI 没有 `models` 子命令，只能从配置/Provider 列表读（`mcode provider list --json`）。
//
// 红线（PROVIDER-CONTRACT.md §8 + §1）：
//  - 本文件会被 build 内联进 dynamic 沙箱（new Function）：绝不出现 import.meta 字面量；
//    process 只经 deps 注入或 typeof 守卫读取；宿主能力全部走 deps/attach(hostOpts)。
//  - 只允许 import '../core/bridge-kit.mjs'（以及同目录 minimax-*.mjs 片文件）。
import { createStatusEngine, createRunner, clampInt, isLimited } from '../core/bridge-kit.mjs'
import {
  minimaxExeCandidates, minimaxResolveExePrefix,
  minimaxParseModelList, minimaxCachedModels, minimaxRememberModels,
  minimaxNormalizeBackupModels, minimaxBackupModelCount
} from './minimax-cli.mjs'

export { minimaxExeCandidates, minimaxResolveExePrefix, minimaxParseModelList }

function nowIso() { return new Date().toISOString() }

// ── 三工具 schema ────────────────────────────────────────────────────────────
const MODEL_DESC = 'Optional model id for this run only, e.g. "MiniMax-M3.1-Flash". Omit to use the CLI Bridge settings default or mcode\'s own configured model. A "#variant" suffix (e.g. "MiniMax-M3.1-Flash#thinking") selects a model variant.'
const PROMPT_DESC = 'The task instruction for MiniMax Code. On first dispatch for a topic, include a compact CONTEXT preamble (goal, repo root, key paths, decisions/constraints; point at paths, do not paste file contents — mcode reads the repo itself). For follow-ups on the same topic, use minimax_continue with latest=true or sessionId.'

const RUN_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['prompt'],
  properties: {
    prompt: { type: 'string', description: PROMPT_DESC },
    model: { type: 'string', description: MODEL_DESC },
    effort: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Reasoning effort for this run only (mapped to --effort; must be a level the model supports).' },
    promptMode: { type: 'string', enum: ['tui', 'coding', 'work'], description: 'System instruction set: coding = coding agent template (recommended for repo work), work = general work tasks, tui = terminal default. Maps to --prompt-mode.' },
    permission: { type: 'string', enum: ['smart', 'full', 'off'], description: 'Permission policy: full = auto-approve everything (unattended default here), smart = CLI decides, off = deny tools. "ask" is rejected in headless mode, so it is not offered.' },
    cwd: { type: 'string', description: 'Working directory for the task (passed as --cwd). Defaults to the DSH session directory.' },
    timeoutSec: { type: 'integer', description: 'Execution timeout seconds (10-3600, default 600). Also passed to mcode as --timeout.' },
    maxSteps: { type: 'integer', description: 'Optional cap on assistant steps (passed to --max-steps).' }
  }
}
const CONTINUE_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: ['prompt'],
  properties: {
    prompt: { type: 'string', description: 'Follow-up instruction for the ongoing MiniMax Code session. State only what is new; mcode preserves session context.' },
    sessionId: { type: 'string', description: 'mcode session id to resume (from a prior minimax_run result).' },
    latest: { type: 'boolean', description: 'Continue the most recent session in this working directory (--continue) instead of a specific id.' },
    model: { type: 'string', description: MODEL_DESC },
    promptMode: RUN_PARAMS.properties.promptMode,
    permission: RUN_PARAMS.properties.permission,
    cwd: RUN_PARAMS.properties.cwd,
    timeoutSec: RUN_PARAMS.properties.timeoutSec,
    maxSteps: RUN_PARAMS.properties.maxSteps
  }
}
const STATUS_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: [],
  properties: { cwd: { type: 'string', description: 'Optional: filter the snapshot to a single project (working directory).' } }
}
const MODELS_PARAMS = {
  type: 'object',
  additionalProperties: false,
  required: [],
  properties: {
    filter: { type: 'string', description: 'Optional case-insensitive substring filter on model id.' },
    limit: { type: 'integer', description: 'Max models to return (default 80, 1-1000).' },
    refresh: { type: 'boolean', description: 'Re-read the list from `mcode provider list --json` instead of the cached copy.' }
  }
}

// 限流/额度文案（MiniMax 专属；不用 kit 通用表，保持与旧 provider 同构）。
const MINIMAX_LIMIT_RE = /rate.?limit|ratelimit|429|too many|quota|insufficient|credit|balance|exhausted|exceeded|积分|余额|额度|限流|free service has ended/i

export default function defineProvider(deps = {}) {
  const env = deps.env || {}
  let host = null
  let settingsRef = { binPath: '', defaultModel: '', permission: 'full', backupModels: '' }

  /** 当前生效设置：readSettings（设置文件）> host.getSettings（面板）> attach 快照。 */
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
        const s = host.getSettings('minimax')
        if (s && typeof s === 'object') Object.assign(out, s)
      }
    } catch (e) { }
    return out
  }

  const descriptor = {
    id: 'minimax', label: 'MINIMAX', presetId: 'cli-bridge-first', defaultBackend: null, defaultMode: 'auto',
    exeName: 'mcode', binEnvVars: ['MINIMAX_BIN', 'MCODE_BIN'], unavailableStatus: 'MINIMAX_UNAVAILABLE',

    // MiniMax Code 自己管理账号与模型供应商，桥不引入第二个后端概念。
    backends() { return null },
    normalizeBackend() { return null },
    resolveBackend() { return null },

    /**
     * argv 契约（实测 mcode 0.7.9）。
     * 顺序固定：exec → [flags] → prompt 位置参数（prompt 必须最后）。
     * 模型/思考强度只对本次运行生效（CLI 语义：不写回会话）。
     */
    buildArgv(exePrefix, args, opts) {
      const o = opts || {}
      const s = currentSettings()
      const a = args || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      argv.push('exec')
      argv.push('--output-format', 'json')
      const timeoutSec = clampInt(a.timeoutSec, 600, 10, 3600)
      // 超时同时交给 CLI（它自己会以退出码 6 结束），桥另有一层硬杀保护。
      argv.push('--timeout', String(timeoutSec) + 's')
      // 权限：面板/调用指定优先；非法值回落 full（同样落地 --permission，绝不出现空的标志）。
      const permRaw = String(a.permission || s.permission || 'full')
      const perm = (permRaw === 'smart' || permRaw === 'full' || permRaw === 'off') ? permRaw : 'full'
      argv.push('--permission', perm)
      // 模型：调用参数 > 设置默认 > 不传（mcode 自决）。
      const model = a.model || s.defaultModel || ''
      if (model) argv.push('--model', String(model))
      const effort = a.effort || ''
      if (effort === 'low' || effort === 'medium' || effort === 'high') argv.push('--effort', effort)
      const mode = a.promptMode || ''
      if (mode === 'tui' || mode === 'coding' || mode === 'work') argv.push('--prompt-mode', mode)
      if (Number.isFinite(Number(a.maxSteps)) && Number(a.maxSteps) > 0) argv.push('--max-steps', String(Math.floor(Number(a.maxSteps))))
      // 工作区：CLI 自己切（cwd 也由 spawn 给，双保险）。
      if (a.cwd) argv.push('--cwd', String(a.cwd))
      // 续聊：--session 与 --continue 互斥（CLI 会拒绝组合）。
      if (a.sessionId) argv.push('--session', String(a.sessionId))
      else if (a.continueLatest) argv.push('--continue')
      argv.push(String(a.prompt))
      return { argv, mode: 'auto', timeoutSec }
    },

    /**
     * 解析 `--output-format json` 的单条 ExecResult。
     * 终止判据是 status 字段（succeeded/failed/timeout/cancelled/limit_exceeded），
     * 退出码只是辅助 —— 两者都要看，绝不只看其中一个。
     */
    parseJson(stdoutText) {
      const trimmed = String(stdoutText || '').trim()
      if (!trimmed) return null
      // 正常是一行 JSON；容忍前后夹杂日志（取最后一个能解析出 type/status 的对象）。
      const lines = trimmed.split(/\r?\n/)
      let found = null
      for (const line of lines) {
        const t = line.trim()
        if (!t || t[0] !== '{') continue
        try {
          const o = JSON.parse(t)
          if (o && (o.status || o.type === 'exec.result' || o.output != null)) found = o
        } catch (e) { /* 非 JSON 行跳过 */ }
      }
      if (found) return found
      // 整串就是 JSON 的兜底。
      try {
        const o = JSON.parse(trimmed)
        return (o && typeof o === 'object') ? o : null
      } catch (e) { return null }
    },

    /** ExecResult → 统一结果形状（契约 §1）。 */
    buildResult(parsed, outcome, mode, stderrText, stdoutText, backend) {
      const exitCode = outcome && typeof outcome.exitCode === 'number' ? outcome.exitCode : null
      const mk = (over) => Object.assign({
        ok: false, status: 'UNKNOWN', mode: mode || 'auto', backend: backend || null,
        response: '', sessionId: null, durationSeconds: null, numTurns: null, totalTokens: null,
        exitCode: exitCode, stderr: String(stderrText || '').slice(-4000), rawStdout: String(stdoutText || '').slice(-2000)
      }, over)
      if (!parsed || typeof parsed !== 'object') {
        // 没有 JSON：按退出码给出诚实的分类，绝不假造成功。
        if (exitCode === 0) return mk({ status: 'PARSE_ERROR', ok: false, stderr: (String(stderrText || '') + ' [no JSON ExecResult in stdout]').trim() })
        return mk({ status: exitCode === 130 ? 'ABORTED' : 'CLI_ERROR' })
      }
      const status = String(parsed.status || '')
      const usage = parsed.usage && typeof parsed.usage === 'object' ? parsed.usage : null
      const durationMs = Number(parsed.durationMs)
      const base = {
        mode: mode || 'auto', backend: backend || null,
        response: typeof parsed.output === 'string' ? parsed.output : '',
        sessionId: parsed.sessionId ? String(parsed.sessionId) : null,
        durationSeconds: Number.isFinite(durationMs) ? Math.round(durationMs / 100) / 10 : null,
        totalTokens: usage && Number.isFinite(Number(usage.totalTokens)) ? Number(usage.totalTokens) : null,
        exitCode: exitCode,
        rawStdout: String(stdoutText || '').slice(-2000)
      }
      if (status === 'succeeded' && exitCode === 0) return mk(Object.assign(base, { ok: true, status: 'SUCCESS' }))
      const errText = parsed.error && (parsed.error.message || parsed.error.code)
        ? String(parsed.error.message || parsed.error.code)
        : String(stderrText || '')
      if (status === 'timeout' || exitCode === 6) return mk(Object.assign(base, { status: 'HUNG_TIMEOUT', stderr: (errText || 'mcode reported timeout').slice(-4000) }))
      if (status === 'limit_exceeded' || exitCode === 7) return mk(Object.assign(base, { status: 'LIMIT_EXCEEDED', stderr: (errText || 'mcode reported run limit exceeded').slice(-4000) }))
      if (status === 'cancelled' || exitCode === 130) return mk(Object.assign(base, { status: 'ABORTED', stderr: errText.slice(-4000) }))
      if (exitCode === 2) return mk(Object.assign(base, { status: 'BAD_ARGS', stderr: errText.slice(-4000) }))
      if (exitCode === 3) return mk(Object.assign(base, { status: 'CONFIG_ERROR', stderr: errText.slice(-4000) }))
      return mk(Object.assign(base, { status: exitCode === 0 ? 'INCOMPLETE' : 'FAILED', stderr: (errText || '').slice(-4000) }))
    },

    /** 状态快照折叠：ExecResult 是终态对象，只在结束时落一条（无流式事件）。 */
    foldStreamEvent(state) { return state },

    isLimited(res) {
      if (!res || res.ok) return false
      return MINIMAX_LIMIT_RE.test(String(res.stderr || '')) || res.status === 'LIMIT_EXCEEDED'
    },

    isSuccessStatus(st) { return st === 'SUCCESS' },

    /** 可行动诊断（面板只原样显示，必须自带下一步）。 */
    failureHint(res) {
      const hay = String((res && (res.stderr + ' ' + res.status)) || '')
      if (/MINIMAX_UNAVAILABLE/.test(hay)) return '[诊断] 没找到 mcode：请 `npm i -g @minimax-ai/code`（或官方安装器），或在设置面板填「mcode 可执行文件路径」。'
      if (/未登录|not logged|login|unauthor|401|403/i.test(hay)) return '[诊断] mcode 未登录或凭据失效：在终端跑一次 `mcode login`（国际账号加 `--region global`）完成浏览器登录后再试。'
      if (/积分|余额|额度|quota|credit|balance|limit_exceeded/i.test(hay)) return '[诊断] 额度/积分不足：去 MiniMax Code 查看 M Plan 与积分余额，或换一个模型；不要循环重试。'
      if (/timeout|HUNG_TIMEOUT/i.test(hay)) return '[诊断] 任务超时：调大 timeoutSec（最高 3600），或把任务拆小；本次是被超时保护终止的，不是失败重试能解决的。'
      if (/模型|model/i.test(hay) && /(not|invalid|unknown|不支持)/i.test(hay)) return '[诊断] 模型 id 不被接受：用 minimax_models 看当前可用清单，或把设置面板的默认模型改成其中一个。'
      return ''
    },

    tools: {
      run: { name: 'minimax_run', description: 'Dispatch a coding/build/debug/investigation task to the local MiniMax Code CLI (`mcode exec`, headless). Prefer this for implementation, edits, refactors, multi-file investigation and debugging. DSH fully controls mcode: it always runs non-interactively with --output-format json and a permission policy that cannot block on a prompt. Returns the ExecResult-based unified result; the CLI exit code and the JSON status are both checked.', inputSchema: RUN_PARAMS },
      continue: { name: 'minimax_continue', description: 'Continue an existing MiniMax Code session with a follow-up prompt (mcode `--session <id>` or `--continue`). Pass sessionId from a prior minimax_run result, or latest=true to resume the most recent session in this working directory. Same non-interactive, DSH-controlled execution as minimax_run.', inputSchema: CONTINUE_PARAMS },
      status: { name: 'minimax_status', description: 'Read a live snapshot of what the local MiniMax Code agent is currently doing. Returns one section per project (working directory): running count, the current step, the recent trail, and the last completed run status + session id. Optional cwd filters to a single project.', inputSchema: STATUS_PARAMS }
    },

    /**
     * 模型清单：mcode 没有 `models` 子命令，唯一来源是配置侧（`mcode provider list --json`）。
     * 这里只读缓存；真正的探测由 settings.refreshModels / minimax_models(refresh) 触发。
     */
    extraTools: [{
      name: 'minimax_models',
      description: 'List the models the local MiniMax Code CLI can use, read from its provider configuration (`mcode provider list --json`). mcode has no `models` subcommand, so this is the only authoritative local source. Pass refresh=true to re-read it; defaults to the cached copy. Free/credit notes are decorated when the CLI reports them.',
      inputSchema: MODELS_PARAMS,
      render(args, value) {
        const v = value || {}
        if (!v.ok) return [{ type: 'text', text: 'minimax_models failed: ' + String(v.error || 'unknown') }]
        const list = Array.isArray(v.models) ? v.models : []
        const lines = ['minimax models (' + list.length + '):']
        for (const m of list.slice(0, 60)) lines.push('  ' + m.id + (m.providerId && m.providerId !== 'minimax' ? '  [' + m.providerId + ']' : ''))
        if (list.length > 60) lines.push('  … and ' + (list.length - 60) + ' more')
        if (v.note) lines.push('note: ' + v.note)
        return [{ type: 'text', text: lines.join('\n') }]
      },
      async logic(args) {
        const a = args || {}
        let models = minimaxCachedModels()
        let source = 'cache'
        if (a.refresh === true || !models) {
          const r = await minimaxFetchModels(env, deps, currentSettings().binPath)
          if (!r.ok) return { ok: false, models: [], error: r.error }
          minimaxRememberModels(r.models)
          models = r.models
          source = 'live:mcode provider list'
        }
        let list = models
        if (a.filter) {
          const q = String(a.filter).toLowerCase()
          list = list.filter((m) => String(m.id).toLowerCase().indexOf(q) >= 0)
        }
        if (!list.length) return { ok: false, models: [], error: 'no models matched filter=' + JSON.stringify(String(a.filter || '')) + ' (that is an empty filter result, not an empty CLI list)' }
        const limit = Number.isFinite(Number(a.limit)) ? Math.max(1, Math.min(Math.floor(Number(a.limit)), 1000)) : 80
        return { ok: true, models: list.slice(0, limit), count: list.length, source }
      }
    }],

    // ── 设置分区（契约 §3）───────────────────────────────────────────────────
    // 一键安装声明（core/install-kit.mjs 消费）。
    // 面板据此渲染「一键安装」按钮；这里是唯一真相，不要在 UI 里硬编码命令。
    install: {
      kind: 'npm',
      package: '@minimax-ai/code',
      bin: 'mcode',
      note: "与 mimo 同源：MiniMax Code CLI。"
    },
    settings: {
      keys: ['binPath', 'defaultModel', 'permission', 'backupModels'],
      defaults: () => ({ binPath: '', defaultModel: '', permission: 'full', backupModels: '' }),
      normalize(raw) {
        const r = raw && typeof raw === 'object' ? raw : {}
        const pick = (v) => (typeof v === 'string' ? String(v).trim() : '')
        const perm = pick(r.permission)
        return {
          binPath: pick(r.binPath),
          defaultModel: pick(r.defaultModel),
          permission: (perm === 'smart' || perm === 'full' || perm === 'off') ? perm : 'full',
          backupModels: minimaxNormalizeBackupModels(r.backupModels)
        }
      },
      meta() {
        const options = minimaxCachedModels().map((m) => ({ value: m.id, label: m.id }))
        const exeCandidates = minimaxExeCandidates(env)
        return {
          titleSuffix: 'MiniMax Code',
          fields: [
            {
              key: 'binPath', label: 'mcode 可执行文件路径', type: 'select', allowCustom: true,
              options: exeCandidates.map((p) => ({ value: p, label: p })),
              placeholder: '留空 = MINIMAX_BIN / MCODE_BIN / PATH 的 mcode',
              note: '留空即按 env › PATH 顺序解析；填 .mjs/.js 会经 node 启动（测试夹具形态）。'
            },
            {
              key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
              options,
              refresh: { label: '拉取可用模型' },
              placeholder: '留空 = 由 mcode 自身配置决定',
              note: options.length
                ? '共 ' + options.length + ' 个（上次从 `mcode provider list` 读到的结果）。点「拉取可用模型」重新读取；调用时传 model 可覆盖本项，也支持 "模型#variant" 形式。'
                : '还没读取过模型清单 —— 点「拉取可用模型」从 mcode 的 provider 配置读取（mcode 没有 `models` 子命令）。也可直接手动输入模型 id。'
            },
            {
              key: 'permission', label: '权限策略', type: 'select',
              options: [
                { value: 'full', label: 'full（免确认，无人值守，默认）' },
                { value: 'smart', label: 'smart（由 mcode 自行判断）' },
                { value: 'off', label: 'off（禁用工具）' }
              ],
              note: '对应 --permission。无头模式下 "ask" 会被 CLI 直接拒绝，故不提供；默认 full 与其余六家的免确认档一致。'
            },
            {
              key: 'backupModels', label: '备用模型', type: 'multiselect',
              placeholder: '例如 MiniMax-M3.1-Flash, MiniMax-M3.1-Flash#thinking（逗号或换行分隔）',
              refresh: { label: '拉取可用模型' },
            note: '仅作**手动**备选清单：minimax_run 失败（额度/模型下线/账号问题）时，由你或智能体显式把 model 参数改成其中一个再重试。本桥绝不自动切换模型、绝不自动重试。以「拉取可用模型」和 minimax_models 的实时结果为准。'
            }
          ]
        }
      },
      /**
       * 手动拉取（契约 §3.2）：面板按钮 → keystone POST /cli-bridge/settings/models。
       * 唯一来源 = `mcode provider list --json`；失败必须 ok:false + 可操作原因，
       * 绝不返回 { ok:true, ids:[] }，也绝不编造模型清单。
       */
        async refreshModels(settings, envArg) {
          const s = descriptor.settings.normalize(settings)
          const e = (envArg && typeof envArg === 'object') ? envArg : env
          const r = await minimaxFetchModels(e, deps, s.binPath)
          if (!r.ok) {
            // spawn ENOENT 有两种完全不同的原因，必须分开说，否则用户会去重装已经装好的东西：
            //   ① 完全没装 mcode CLI
            //   ② 装了 MiniMax Code 桌面版，但桌面版**不提供** mcode 命令行
            //      （本机实测：主逻辑打包在 368MB 的 app.asar 里，无法作为命令调用；
            //        resources 下的 mcode-tools/cli.mjs 是 connector 工具，不是主 CLI）
            let hint = ''
            const raw = String(r.error || '')
            if (/ENOENT|not found|spawn/i.test(raw)) {
              try {
                const fs = deps.nodeFs
                const local = String(e.LOCALAPPDATA || '')
                const desktop = local + '\\Programs\\MiniMax Code\\MiniMax Code.exe'
                if (fs && typeof fs.existsSync === 'function' && desktop && fs.existsSync(desktop)) {
                  hint = ' 已检测到 MiniMax Code 桌面版，但它不提供 mcode 命令行入口，' +
                    '所以桥接无法调用它。请安装独立 CLI：npm i -g @minimax/mcode，' +
                    '或用官方 CLI 安装包，然后在设置里确认「可执行文件路径」或 MCODE_BIN。'
                } else {
                  hint = ' 本机未找到 mcode 命令行。请安装：npm i -g @minimax/mcode，' +
                    '或在设置里填写「可执行文件路径」/ 设置 MCODE_BIN 环境变量。'
                }
              } catch { hint = '' }
            }
            return { ok: false, ids: [], source: 'mcode-provider-list', error: raw + hint }
          }
          minimaxRememberModels(r.models)
        const ids = r.models.map((m) => String(m.id))
        const labels = Object.create(null)
        for (const m of r.models) labels[m.id] = m.providerId && m.providerId !== 'minimax' ? m.id + '  [' + m.providerId + ']' : m.id
        return { ok: true, ids, labels, source: 'mcode-provider-list' }
      },
      diagnose(settings) {
        const s = descriptor.settings.normalize(settings)
        const bits = []
        bits.push(s.binPath ? 'bin=设置:' + s.binPath : 'bin=' + (minimaxExeCandidates(env)[0] || 'PATH:mcode'))
        bits.push(s.defaultModel ? 'model=' + s.defaultModel : 'model=(mcode 自决)')
          bits.push('permission=' + s.permission)
          const bk = minimaxBackupModelCount(s.backupModels)
          if (bk) bits.push('backup=' + bk + '(手动可选，不自动切换)')
          // 明确区分「没装 CLI」与「装了桌面版但桌面版不含 CLI」。
          // 后者很常见且极易误判：桌面版装着、能正常用，但命令行里没有 mcode，
          // 于是「拉取模型」报 spawn ENOENT，看起来像桥坏了。
          try {
            const fs = deps.nodeFs
            if (fs && typeof fs.existsSync === 'function') {
              const local = String(env.LOCALAPPDATA || '')
              const desktop = local + '\\Programs\\MiniMax Code\\MiniMax Code.exe'
              // 只看「真实存在且不是裸名 mcode」的候选
              const hasCli = minimaxExeCandidates(env).some((c) => {
                if (!c || c === 'mcode') return false
                try { return fs.existsSync(c) } catch { return false }
              })
              if (!hasCli && desktop && fs.existsSync(desktop)) {
                bits.push('⚠ 检测到 MiniMax Code 桌面版，但它不提供 mcode 命令行；'
                  + '拉取模型需要独立 CLI（npm i -g @minimax/mcode 或官方 CLI 安装包）')
              }
            }
          } catch { /* 诊断尽力而为，不影响主流程 */ }
          return bits.join(' · ')
      }
    },

    mcp: { version: '0.2.2' }
  }

  /**
   * 从 `mcode provider list --json` 读模型清单（同步 spawnSync，供 refreshModels/meta 之外的显式调用）。
   * 没有任何可用清单时返回 ok:false + 可操作原因，绝不返回空清单当成功。
   */
  async function minimaxFetchModels(e, d, binPath) {
    const prefix = minimaxResolveExePrefix(e, binPath)
    const res = await runMinimaxCommand(prefix, ['provider', 'list', '--json'], e)
    if (!res.ok) return { ok: false, models: [], error: res.error }
    const parsed = minimaxParseModelList(res.stdout)
    if (!parsed.ok) return { ok: false, models: [], error: parsed.error }
    return { ok: true, models: parsed.models }
  }

  descriptor.runToolLogic = function (args, exec) {
    return this.runner.coreExecute(args || {}, exec)
  }
  descriptor.continueToolLogic = function (args, exec) {
    const a = args || {}
    const mapped = Object.assign({}, a)
    if (a.sessionId) { mapped.sessionId = a.sessionId; delete mapped.latest }
    else if (a.latest === true) { mapped.continueLatest = true; delete mapped.sessionId }
    delete mapped.latest
    return this.runner.coreExecute(mapped, exec)
  }
  descriptor.statusToolLogic = function (args) {
    const a = args || {}
    const snap = this.engine.statusSnapshot()
    if (a.cwd) {
      const want = String(a.cwd)
      const filtered = (snap.projects || []).filter((p) => String(p.cwd) === want)
      return Object.assign({}, snap, { projects: filtered })
    }
    return snap
  }

  descriptor.attach = function (hostOpts) {
    host = hostOpts || {}
    this.engine = createStatusEngine({
      providerId: descriptor.id,
      publish: host && host.publish,
      nowIso
    })
    this.runner = createRunner({
      provider: descriptor,
      engine: this.engine,
      ctx: host && host.ctx,
      subprocess: host && host.subprocess,
      resolveExe: host && host.resolveExe,
      getCwdFallback: host && host.getCwdFallback,
      getSettings: host && host.getSettings
    })
    return descriptor
  }

  descriptor.hostOptions = () => host
  descriptor._internals = {
    MINIMAX_LIMIT_RE,
    minimaxParseModelList,
    minimaxNormalizeBackupModels,
    minimaxBackupModelCount
  }
  return descriptor
}

/**
 * 跑一条 mcode 命令并收集输出（promise 形态；供模型清单读取等非工具路径使用）。
 * 用 node:child_process（sandbox 走 typeof 守卫），失败一律返回 { ok:false, error }。
 */
function runMinimaxCommand(prefix, argv, e) {
  return new Promise((resolve) => {
    let child = null
    try {
      const proc = globalThis.process
      const nodeChild = proc && typeof proc.getBuiltinModule === 'function' ? proc.getBuiltinModule('node:child_process') : null
      child = nodeChild && typeof nodeChild.spawn === 'function' ? nodeChild : null
    } catch (err) { child = null }
    if (!child) { resolve({ ok: false, error: 'no subprocess capability in this host form' }); return }
    let stdout = '', stderr = '', done = false
    let p
    try {
      p = child.spawn(prefix[0], prefix.slice(1).concat(argv), { env: e, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: false })
    } catch (err) {
      resolve({ ok: false, error: 'failed to start ' + prefix.join(' ') + ': ' + String(err && err.message || err) })
      return
    }
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r) }
    const timer = setTimeout(() => { try { p.kill() } catch (err) { } finish({ ok: false, error: 'provider list timed out after 20s' }) }, 20000)
    p.stdout.on('data', (c) => { stdout += c.toString() })
    p.stderr.on('data', (c) => { stderr += c.toString() })
    p.on('error', (err) => finish({ ok: false, error: 'spawn: ' + String(err && err.message || err) }))
    p.on('close', (code) => finish({ ok: true, code, stdout, stderr: stderr.slice(-2000) }))
  })
}
