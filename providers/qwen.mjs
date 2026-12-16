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
import { readFileSync } from 'node:fs'
import { join as joinPath } from 'node:path'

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
    presetId: 'cli-bridge-first',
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

    // 一键安装声明（core/install-kit.mjs 消费）。
    // 面板据此渲染「一键安装」按钮；这里是唯一真相，不要在 UI 里硬编码命令。
    install: {
      kind: 'npm',
      package: '@qwen-code/qwen-code',
      bin: 'qwen',
      note: "Qwen Code 官方 npm 包。"
    },
    settings: {
      // keys = 值字段名清单（归一/持久化用）；meta() = 面板渲染用的字段描述。
      // 两者分开是因为：keys 决定「存什么」，meta 决定「怎么显示」。
      // 之前这里只给了 keys（而且把完整字段描述塞进了 keys），面板拿不到 meta()
      // 就渲染不出任何字段 —— 这就是 qwen 一直「拉不到模型」的根本原因：
      // 不是拉取逻辑坏了，是那个按钮压根没被渲染出来。
      keys: ['defaultModel', 'authType', 'backupModels'],
      defaults: () => ({ defaultModel: '', authType: '', backupModels: '' }),
      normalize(raw) {
        const s = raw && typeof raw === 'object' ? raw : {}
        const str = (v) => (typeof v === 'string' ? v.trim() : '')
        return {
          defaultModel: str(s.defaultModel),
          authType: str(s.authType),
          backupModels: str(s.backupModels)
        }
      },
      meta: () => ({
        titleSuffix: 'Qwen',
        fields: [
          {
            key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
            placeholder: '留空 = 由 qwen 自身配置决定',
            options: [],
            refresh: { label: '拉取可用模型' },
            note: '点「拉取可用模型」从 ~/.qwen/settings.json 的 modelProviders 读取本机已配置的模型；' +
              '也可直接手输模型 id。'
          },
          {
            key: 'authType', label: 'auth-type', type: 'text',
            placeholder: '留空 = 用 qwen 已保存的登录态',
            note: 'qwen 的 --auth-type 参数。留空时使用 qwen 自己保存的登录态；' +
              '若 run 报「No auth type is selected」，在这里填上（或先在终端运行 qwen 完成登录）。'
          },
          {
            key: 'backupModels', label: '备用模型', type: 'multiselect',
            placeholder: '从「拉取可用模型」里勾选',
            options: [],
            refresh: { label: '拉取可用模型' },
            note: '仅作**手动**备选清单：qwen_run 失败（地区限制/线路故障/模型下线）时，' +
              '由你或智能体显式把 model 参数改成其中一个再重试。本桥绝不自动切换模型、绝不自动重试。'
          }
        ]
      }),
      /**
       * 诊断行（面板设置卡底部展示）。
       *
       * 只报**已配置的事实**与**已知的阻断原因**，不猜运行状态 —— 实时灯在标题栏，
       * 这里画假状态会与真实灯冲突（历史事故：陈旧状态把灯画错颜色）。
       */
      diagnose(snap) {
        const s = snap && typeof snap === 'object' ? snap : {}
        const lines = []
        const model = String(s.defaultModel || '').trim()
        lines.push('默认模型: ' + (model || '(由 qwen 自身配置决定)'))
        const auth = String(s.authType || '').trim()
        lines.push('auth-type: ' + (auth || '(用 qwen 已保存的登录态)'))
        const bk = String(s.backupModels || '').split(',').map((x) => x.trim()).filter(Boolean)
        lines.push('备用模型: ' + (bk.length ? bk.length + ' 个（手动可选，不自动切换）' : '(未设置)'))
        return lines.join('\n')
      },
      /**
       * 拉取可用模型（面板「拉取可用模型」按钮）。
       *
       * 数据源 = qwen 自己的 `~/.qwen/settings.json` 里的 `modelProviders`。
       * 这是**本机真实可用的清单**：qwen 没有 `models` 子命令（`qwen models` 会把
       * models 当成提示词执行，实测），它把用户配置的 provider/model 全部记在这个文件里，
       * 每组是一个 provider 面（openai 自定义 API / qwen-subscription 订阅 / …）。
       *
       * ⚠ 不要读 `~/.qwen/model-registry.json`：那是 models.dev 的全网模型目录
       * （285 项，含大量本账号根本没有的模型），拿它当可用清单是伪造。
       */
      refreshModels(settings, envOverride) {
        const e = envOverride || process.env
        // 配置文件位置：QWEN_SETTINGS_FILE 可覆盖（测试夹具），否则 ~/.qwen/settings.json
        const home = e.USERPROFILE || e.HOME || ''
        const file = e.QWEN_SETTINGS_FILE || (home ? joinPath(home, '.qwen', 'settings.json') : '')
        if (!file) {
          return { ok: false, ids: [], source: 'qwen-settings', error: '无法定位 qwen 设置文件（USERPROFILE/HOME 都不可用）' }
        }
        let raw
        try {
          raw = readFileSync(file, 'utf8')
        } catch (err) {
          return {
            ok: false, ids: [], source: 'qwen-settings',
            error: '读不到 qwen 设置文件 ' + file + '：' + String(err && err.message || err) +
              '。常见原因：qwen 尚未登录（先在终端运行一次 qwen 完成认证），或用 QWEN_SETTINGS_FILE 指定位置。'
          }
        }
        let j
        try {
          j = JSON.parse(raw)
        } catch (err) {
          return { ok: false, ids: [], source: 'qwen-settings', error: 'qwen 设置文件不是合法 JSON：' + String(err && err.message || err) }
        }
        const mp = (j && j.modelProviders && typeof j.modelProviders === 'object') ? j.modelProviders : {}
        const groups = Object.keys(mp)
        const ids = []
        const labels = {}
        const seen = new Set()
        for (const g of groups) {
          const list = mp[g]
          if (!Array.isArray(list)) continue
          for (const entry of list) {
            const id = String((entry && (entry.id || entry.name)) || '').trim()
            if (!id || seen.has(id)) continue
            seen.add(id)
            ids.push(id)
            const nm = String((entry && entry.name) || '').trim()
            labels[id] = nm && nm !== id ? id + ' · ' + nm + ' · ' + g : id + ' · ' + g
          }
        }
        if (!ids.length) {
          return {
            ok: false, ids: [], source: 'qwen-settings',
            error: 'qwen 设置文件里没有任何 modelProviders 条目（' + file + '）。' +
              '先在终端运行 qwen 并选好模型，或在该文件的 modelProviders 下配置一个 provider。'
          }
        }
        return { ok: true, ids, labels, source: 'qwen-settings' }
      }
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
