// providers/qwen.mjs — Qwen Code CLI（qwen）。
//
// 用 providers/_scaffold/provider-kit.mjs 声明式接入：本文件只写「qwen 怎么调」，
// 三个工具的 schema 样板、settings 骨架、默认钩子全部由 kit 提供。
// 对比手写版（如 minimax.mjs 约 460 行），本文件应显著更短 —— 这是框架是否
// 真正减少重复的检验标准。
//
// 调用事实（2026-12-14 实测 `qwen --help` + 参照项目 Invoke-AdditionalProvider.ps1）：
//   qwen --output-format stream-json --approval-mode <mode> [--auth-type <t>]
//        [--model <m>] [--resume <id>] <prompt>
//   - --auth-type 是 qwen 独有；本机实测未设置时会报 `No auth type is selected`
//   - ACP：`qwen --acp`（已用 scripts/verify-acp-live.mjs 握手验证通过）
//
// 本机状态：可执行文件存在（%APPDATA%\npm\qwen.ps1 → cli-entry.js），
// 但**未配置 auth**，所以 run 路径未做端到端验证；ACP 路径已验证握手。
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine, createRunner } from '../core/bridge-kit.mjs'

const STREAM_JSON = 'stream-json'

/** qwen 的 approval-mode 取值（来自 --help）。 */
const APPROVAL_MODES = ['plan', 'default', 'auto_edit', 'yolo']

export default function defineQwen(deps) {
  const d = deps || {}
  // 宿主注入（attach 后填充）：与其它 provider 同构。
  let host = {}

  const descriptor = defineProvider({
    id: 'qwen',
    label: 'QWEN',
    presetId: 'qwen-first',
    exeName: 'qwen',
    binEnvVars: ['QWEN_BIN', 'QWEN_CLI'],
    defaultMode: 'auto',
    unavailableStatus: 'QWEN_UNAVAILABLE',

    // ACP 传输声明。实测握手通过（via=shim-to-node），capabilities:
    //   session = [list, resume]
    //   prompt  = [image, audio, embeddedContext]
    transports: {
      acp: { argv: ['--acp'], protocol: 'acp-json-rpc', verified: '2026-12-14' },
      exec: { protocol: 'json-lines' }
    },

    // qwen 特有参数
    runExtraProps: {
      approvalMode: {
        type: 'string',
        enum: APPROVAL_MODES,
        description: 'qwen --approval-mode. plan = read-only planning.'
      },
      authType: {
        type: 'string',
        description: 'qwen --auth-type. Required when qwen has no default auth configured ' +
          '(the CLI otherwise fails with "No auth type is selected").'
      }
    },

    buildArgv(exePrefix, args) {
      const o = args || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      argv.push('--output-format', STREAM_JSON)
      const mode = o.approvalMode || o.permissionMode || 'default'
      if (!APPROVAL_MODES.includes(mode)) {
        // 响亮失败：不要把未知模式悄悄塞给 CLI 让它报一句看不懂的错。
        throw new Error('qwen: 未知 approvalMode ' + JSON.stringify(mode) +
          '（可选 ' + APPROVAL_MODES.join('/') + '）')
      }
      argv.push('--approval-mode', mode)
      if (o.authType) argv.push('--auth-type', String(o.authType))
      if (o.model) argv.push('--model', String(o.model))

      // ⚠ qwen 默认**不落盘聊天记录**，`--continue` / `--resume` 因此无法续接
      // （实测：不加 --chat-recording 时 continue 会答「没有你之前的那条消息」）。
      // 只要本次调用涉及续接，就必须同时打开记录；首次 run 也打开，
      // 否则「先 run 再 continue」这条最常见的路径必然断掉。
      // 用户可通过 chatRecording:false 显式关闭（此时 continue 会失去上下文，
      // 属于用户已知取舍，不是桥的静默降级）。
      const recording = o.chatRecording !== false
      if (recording) argv.push('--chat-recording')

      // 续接策略：**只认 sessionId → --resume**，不用 --continue。
      //
      // 实测（scripts/verify-qwen-session.mjs）：`--continue` 接的是「最近一次会话」，
      // 在连续/并发调用下会接错——曾经接到一个更早的无关会话，把上下文串了。
      // `--resume <sessionId>` 精确续接，session_id 保持不变、上下文正确保留。
      // 因此桥在首次 run 时把 session_id 回传，continue 必须带它。
      if (o.sessionId) {
        argv.push('--resume', String(o.sessionId))
      } else if (o.continueLatest) {
        // 用户明确要求「续最近一次」且没给 sessionId：这是 qwen 自身语义，
        // 结果可能接错，因此在结果里标记，让上层/用户能看到风险而不是被蒙在鼓里。
        argv.push('--continue')
      }
      argv.push(String(o.prompt || ''))
      return { argv, mode: 'auto', timeoutSec: Number(o.timeoutSec) > 0 ? Number(o.timeoutSec) : 600 }
    },

    /** qwen 的 stream-json 是逐行 JSON；解析失败返回 null 让上层按坏帧处理。 */
    parseJson(raw) {
      const text = String(raw == null ? '' : raw).trim()
      if (!text) return null
      // 整体是单个 JSON 对象
      if (text[0] === '{') {
        try { return JSON.parse(text) } catch { /* 落到逐行解析 */ }
      }
      // 逐行 JSON：取最后一条带结果的
      let last = null
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim()
        if (!t || t[0] !== '{') continue
        try {
          const j = JSON.parse(t)
          if (j && typeof j === 'object') last = j
        } catch { /* 坏行跳过，由上层根据是否有结果判断 */ }
      }
      return last
    },

    buildResult(parsed, ctx) {
      const p = parsed || {}
      const c = ctx || {}
      // qwen stream-json 的结果字段随版本略有差异，按优先级取。
      const text = p.result || p.response || p.text || p.message
        || (p.type === 'result' ? p.result : '')
        || ''
      const ok = c.exitCode === 0 || c.exitCode === undefined
      const out = {
        status: ok ? 'ok' : 'FAILED',
        text: String(text || ''),
        sessionId: p.session_id || p.sessionId || null,
        raw: p
      }
      // 用 --continue 续接时结果可能来自别的会话（qwen 只接「最近一次」）。
      // 把这件事标出来，而不是让调用方以为上下文一定对。
      if (c.usedContinue === true) {
        out.sessionWarning = 'qwen --continue 接的是最近一次会话，可能是别的会话；' +
          '要精确续接请用上一次返回的 sessionId 调用 continue。'
      }
      return out
    },

    settings: {
      keys: [
        { key: 'defaultModel', label: '默认模型', type: 'string', placeholder: '留空 = 由 qwen 自身配置决定' },
        { key: 'authType', label: 'auth-type', type: 'string', placeholder: '留空 = 用 qwen 已保存的登录态' },
        {
          key: 'backupModels',
          label: '备用模型',
          type: 'string',
          placeholder: '例如 qwen-max、qwen-coder-plus（逗号或换行分隔）',
          note: '仅作**手动**备选清单：qwen_run 失败（地区限制/线路故障/模型下线）时，' +
            '由你或智能体显式把 model 参数改成其中一个再重试。本桥绝不自动切换模型、绝不自动重试。'
        }
      ]
    },

    mcp: { kind: 'spawn', sessionFile: 'cli-bridge-mcp-qwen.json' }
  }, d)

  // ── 宿主接线（preset 宿主形态才需要；MCP 形态不 attach，用 mcp/providers/qwen.mjs 自己的）──
  descriptor.attach = function (hostOpts) {
    host = hostOpts || {}
    this.engine = createStatusEngine({
      providerId: descriptor.id,
      publish: host && host.publish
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

  // ── 三工具执行逻辑 ────────────────────────────────────────────────────────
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

  descriptor.hostOptions = () => host

  return descriptor
}
