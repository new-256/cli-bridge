// providers/qoder.mjs — Qoder CLI（qodercli）。
//
// 调用事实（参照项目 Invoke-Qoder.ps1 L403-408 逐行核对）：
//   qodercli -p --output-format stream-json --permission-mode <mode>
//             [--dangerously-skip-permissions] [--model <m>]
//             [--reasoning-effort <effort>] [--resume <id>] <prompt>
//
// ⚠ 关键差异：bypassPermissions 需要**两个**参数一起给：
//   --permission-mode bypassPermissions  **外加**  --dangerously-skip-permissions
// 只给一个不生效 —— 这是 qoder 独有的双开关，照抄参照项目。
//
// 本机状态：**未安装**（2026-12-14 实测无 qodercli）。run 路径未验证。
import { existsSync, statSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine, createRunner } from '../core/bridge-kit.mjs'

export function qoderExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.QODER_BIN)
  push(e.QODER_CLI_BIN)
  const home = String(e.USERPROFILE || e.HOME || '')
  if (home) {
    push(joinPath(home, '.qoder', 'bin', 'qodercli.exe'))
    push(joinPath(home, '.qoder', 'bin', 'qodercli'))
    // ⚠ 官方安装脚本的真实落点（2026-12-15 实测，v1.1.112）：
    //   %USERPROFILE%\.qoder\bin\qodercli\qodercli.exe
    // 注意多一层 qodercli 目录。之前只找 ...\bin\qodercli.exe，永远探不到已装的
    // Qoder CLI —— 面板会一直显示「未安装」，哪怕安装其实成功了。
    push(joinPath(home, '.qoder', 'bin', 'qodercli', 'qodercli.exe'))
    push(joinPath(home, '.qoder', 'bin', 'qodercli', 'qodercli'))
  }
  const appdata = String(e.APPDATA || '')
  if (appdata) push(joinPath(appdata, 'npm', 'qodercli.cmd'))
  const local = String(e.LOCALAPPDATA || '')
  if (local) push(joinPath(local, 'Programs', 'Qoder', 'qodercli.exe'))
  push('qodercli')
  return out
}

/**
 * qodercli 的版本探测名清单。
 *
 * 按优先级：官方安装脚本的真实落点 → 裸名。
 * 写不存在的路径没有副作用（探测时 ENOENT 跳过）。
 */
export function qoderProbeNames() {
  const out = []
  const e = (typeof process !== "undefined" && process.env) || {}
  const home = String(e.USERPROFILE || e.HOME || "")
  if (home) {
    // 官方安装脚本（qoder.com/install.ps1）实测落点，v1.1.112 验证过
    out.push(joinPath(home, ".qoder", "bin", "qodercli", "qodercli.exe"))
    out.push(joinPath(home, ".qoder", "bin", "qodercli", "qodercli"))
  }
  out.push("qodercli")
  return out
}

export function qoderResolveExePrefix(env, binPath) {
  const e = env || {}
  const node = process.execPath || 'node'
  const explicit = String(binPath || '').trim()
  if (explicit) return /\.(mjs|cjs|js)$/i.test(explicit) ? [node, explicit] : [explicit]
  // ⚠ 必须排除**目录**：官方安装脚本会建出 ~/.qoder/bin/qodercli（目录）和
  // ~/.qoder/bin/qodercli/qodercli.exe（真可执行）。只判 existsSync 会把目录
  // 当成可执行文件，spawn 时 EACCES/ENOEXEC，表现为「装了但探测不到」。
  for (const c of qoderExeCandidates(e)) {
    if (!c || c === 'qodercli') continue
    try {
      if (!existsSync(c)) continue
      // 目录不是可执行文件，跳过（继续找它下面的 .exe）
      let st = null
      try { st = statSync(c) } catch { st = null }
      if (st && typeof st.isDirectory === 'function' && st.isDirectory()) continue
      return /\.(mjs|cjs|js)$/i.test(c) ? [node, c] : [c]
    } catch { /* 继续 */ }
  }
  return ['qodercli']
}

const MODES = ['default', 'plan', 'acceptEdits', 'bypassPermissions']
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export default function defineQoder(deps) {
  const d = deps || {}
  const env = d.env || {}
  let host = {}

  const descriptor = defineProvider({
    id: 'qoder',
    label: 'QODER',
    presetId: 'cli-bridge-first',
    exeName: 'qodercli',
    binEnvVars: ['QODER_BIN', 'QODER_CLI_BIN'],
    defaultMode: 'auto',
    unavailableStatus: 'QODER_UNAVAILABLE',
    // ACP 传输声明（docs/ARCHITECTURE-LAYERS.md §3）。
    // qodercli 自带 ACP：`qoder --acp`（官方目录 + docs.qoder.com/cli/acp）。
    transports: {
      acp: { argv: ['--acp'], protocol: 'acp-json-rpc',
        source: 'docs',
        verified: null },
      exec: { protocol: 'json-lines' }
    },

    /**
     * 版本探测名 —— 含官方安装脚本的真实落点。
     *
     * 只靠 exeName `qodercli` 探不到：它可能不在 PATH 上（安装脚本只提示
     * "restart your terminal to pick up PATH changes"），而真实可执行在
     *   %USERPROFILE%\.qoder\bin\qodercli\qodercli.exe
     * 注意那个多出来的 qodercli 目录层级。
     */
    versionProbeNames: qoderProbeNames(),

    runExtraProps: {
      permissionMode: {
        type: 'string', enum: MODES,
        description: 'qoder --permission-mode. bypassPermissions additionally passes --dangerously-skip-permissions.'
      },
      effort: {
        type: 'string', enum: EFFORTS,
        description: 'qoder --reasoning-effort.'
      }
    },

    buildArgv(exePrefix, args) {
      const o = args || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      const mode = o.permissionMode || o.mode || 'default'
      if (MODES.indexOf(mode) < 0) {
        throw new Error('qoder: 未知 permissionMode ' + JSON.stringify(mode) + '（可选 ' + MODES.join('/') + '）')
      }
      argv.push('-p', '--output-format', 'stream-json', '--permission-mode', mode)
      // 双开关：bypassPermissions 必须额外给 --dangerously-skip-permissions。
      if (mode === 'bypassPermissions') argv.push('--dangerously-skip-permissions')
      if (o.model) argv.push('--model', String(o.model))
      if (o.effort) {
        const ef = String(o.effort)
        if (EFFORTS.indexOf(ef) < 0) throw new Error('qoder: 未知 effort ' + JSON.stringify(ef))
        argv.push('--reasoning-effort', ef)
      }
      if (o.sessionId) argv.push('--resume', String(o.sessionId))
      // prompt 是末尾位置参数
      argv.push(String(o.prompt || ''))
      return { argv, mode: 'auto', timeoutSec: Number(o.timeoutSec) > 0 ? Number(o.timeoutSec) : 600 }
    },

    parseJson(raw) {
      const text = String(raw == null ? '' : raw).trim()
      if (!text) return null
      if (text[0] === '{') { try { return JSON.parse(text) } catch { /* 逐行 */ } }
      let last = null
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim()
        if (!t || t[0] !== '{') continue
        try { const j = JSON.parse(t); if (j && typeof j === 'object') last = j } catch { /* 坏行 */ }
      }
      return last
    },

    buildResult(parsed, ctx) {
      const p = parsed || {}
      const c = ctx || {}
      const text = p.result || p.text || p.response || p.message || ''
      const ok = c.exitCode === 0 || c.exitCode === undefined
      return { status: ok ? 'ok' : 'FAILED', text: String(text || ''), sessionId: p.sessionId || p.session_id || null, raw: p }
    },

    // 一键安装声明（core/install-kit.mjs 消费）。
    // 面板据此渲染「一键安装」按钮；这里是唯一真相，不要在 UI 里硬编码命令。
    install: {
      kind: 'powershell',
      script: 'https://qoder.com/install.ps1',
      bin: 'qodercli',
      note: "Qoder 官方安装脚本（qoder.com/zh/cli 给出）。安装后二进制名为 qodercli。"
    },
    settings: {
      keys: ['binPath', 'defaultModel', 'backupModels'],
      defaults: () => ({ binPath: '', defaultModel: '', backupModels: '' }),
      normalize(raw) {
        const s = raw && typeof raw === 'object' ? raw : {}
        const str = (v) => (typeof v === 'string' ? v.trim() : '')
        return {
          binPath: str(s.binPath),
          defaultModel: str(s.defaultModel),
          backupModels: str(s.backupModels).split(/[,\n]/).map((x) => x.trim()).filter(Boolean).join(',')
        }
      },
      meta: () => ({
        titleSuffix: 'Qoder',
        fields: [
          { key: 'binPath', label: '可执行文件路径', type: 'text', placeholder: '留空 = 自动探测（PATH / ~/.qoder/bin）', note: '一般留空。' },
          {
            key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
            placeholder: '留空 = 用 qoder 自身配置', options: [],
            refresh: { label: '拉取可用模型' },
            note: 'qoder 没有 models 子命令；清单从它自己的配置读取。'
          },
          {
            key: 'backupModels', label: '备用模型', type: 'multiselect',
            placeholder: '从「拉取可用模型」里勾选', options: [],
            refresh: { label: '拉取可用模型' },
            note: '仅作**手动**备选清单。本桥绝不自动切换、绝不自动重试。'
          }
        ]
      }),
      diagnose(snap) {
        const s = snap && typeof snap === 'object' ? snap : {}
        const lines = []
        const prefix = qoderResolveExePrefix(env, s.binPath)
        lines.push('可执行文件: ' + (Array.isArray(prefix) ? prefix.join(' ') : String(prefix)))
        let installed = false
        try {
          installed = Array.isArray(prefix)
            ? (prefix.length > 1 ? existsSync(prefix[1]) : prefix[0] !== 'qodercli' && existsSync(prefix[0]))
            : prefix !== 'qodercli' && existsSync(prefix)
        } catch { installed = false }
        if (!installed) {
          lines.push('⚠ 本机未检测到 qodercli：run 路径未经端到端验证。安装后重载本面板即可。')
        }
        lines.push('默认模型: ' + (String(s.defaultModel || '').trim() || '(qoder 自身配置)'))
        const bk = String(s.backupModels || '').split(',').filter(Boolean)
        lines.push('备用模型: ' + (bk.length ? bk.length + ' 个（手动可选，不自动切换）' : '(未设置)'))
        return lines.join('\n')
      },
      refreshModels() {
        return {
          ok: false, ids: [], source: 'qoder-config',
          error: 'qodercli 未在本机安装，无法读取它的模型清单（本桥不猜测模型 id）。' +
            '请先安装 qodercli；或直接在「默认模型」里手输。'
        }
      }
    },

    mcp: { kind: 'spawn', sessionFile: 'cli-bridge-mcp-qoder.json' }
  }, d)

  descriptor.attach = function (hostOpts) {
    host = hostOpts || {}
    this.engine = createStatusEngine({ providerId: descriptor.id, publish: host && host.publish })
    this.runner = createRunner({
      provider: descriptor, engine: this.engine,
      ctx: host && host.ctx, subprocess: host && host.subprocess,
      resolveExe: host && host.resolveExe, getCwdFallback: host && host.getCwdFallback,
      getSettings: host && host.getSettings
    })
    return descriptor
  }
  descriptor.runToolLogic = function (args, exec) { return this.runner.coreExecute(args || {}, exec) }
  descriptor.continueToolLogic = function (args, exec) {
    const a = args || {}
    const mapped = Object.assign({}, a)
    if (a.sessionId) { mapped.sessionId = a.sessionId; delete mapped.latest }
    delete mapped.latest
    return this.runner.coreExecute(mapped, exec)
  }
  descriptor.statusToolLogic = function (args) {
    const a = args || {}
    const snap = this.engine.statusSnapshot()
    if (a.cwd) {
      const want = String(a.cwd)
      return Object.assign({}, snap, { projects: (snap.projects || []).filter((p) => String(p.cwd) === want) })
    }
    return snap
  }
  descriptor.hostOptions = () => host

  return descriptor
}
