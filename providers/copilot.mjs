// providers/copilot.mjs — GitHub Copilot CLI。
//
// 调用事实：
//   • npm 包 `@github/copilot`（v1.0.126，bin = copilot → npm-loader.js）
//   • ACP：`copilot --acp --stdio`（来源：ACP 官方 Agent 目录 + GitHub 文档，
//     目前是 **public preview**）
//
// ⚠ 注意 `--stdio`：Copilot 的 ACP 要**同时**给 `--acp` 和 `--stdio` 两个旗标，
// 只给 --acp 不一定是 stdio 传输。这与其它家只给一个旗标不同。
//
// 本机状态：**未安装**。run 与 ACP 路径均未验证。
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine, createRunner } from '../core/bridge-kit.mjs'

export function copilotExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.COPILOT_BIN)
  push(e.COPILOT_CLI_BIN)
  const appdata = String(e.APPDATA || '')
  if (appdata) push(joinPath(appdata, 'npm', 'copilot.cmd'))
  const local = String(e.LOCALAPPDATA || '')
  if (local) push(joinPath(local, 'Programs', 'copilot', 'copilot.exe'))
  push('copilot')
  return out
}

export function copilotResolveExePrefix(env, binPath) {
  const e = env || {}
  const node = process.execPath || 'node'
  const explicit = String(binPath || '').trim()
  if (explicit) return /\.(mjs|cjs|js)$/i.test(explicit) ? [node, explicit] : [explicit]
  for (const c of copilotExeCandidates(e)) {
    if (!c || c === 'copilot') continue
    try {
      if (existsSync(c)) return /\.(mjs|cjs|js)$/i.test(c) ? [node, c] : [c]
    } catch { /* 继续 */ }
  }
  return ['copilot']
}

export default function defineCopilot(deps) {
  const d = deps || {}
  const env = d.env || {}
  let host = {}

  const descriptor = defineProvider({
    id: 'copilot',
    label: 'COPILOT',
    presetId: 'cli-bridge-first',
    exeName: 'copilot',
    binEnvVars: ['COPILOT_BIN', 'COPILOT_CLI_BIN'],
    defaultMode: 'auto',
    unavailableStatus: 'COPILOT_UNAVAILABLE',

    // ACP 官方目录：`copilot --acp --stdio`。两个旗标都要（public preview）。
    transports: {
      acp: { argv: ['--acp', '--stdio'], protocol: 'acp-json-rpc',
        source: 'verified',
        verified: '2026-12-15' },
      exec: { protocol: 'json-lines' }
    },

    versionProbeNames: ['copilot'],

    install: {
      kind: 'npm',
      package: '@github/copilot',
      bin: 'copilot',
      note: 'GitHub Copilot CLI 官方 npm 包。ACP 支持目前是 public preview。安装后需 copilot 登录 GitHub 账号。'
    },

    buildArgv(exePrefix, args) {
      const o = args || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      argv.push('-p')
      if (o.model) argv.push('--model', String(o.model))
      if (o.sessionId) argv.push('--resume', String(o.sessionId))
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
      const text = p.response || p.result || p.text || p.message || ''
      const ok = c.exitCode === 0 || c.exitCode === undefined
      return { status: ok ? 'ok' : 'FAILED', text: String(text || ''), sessionId: p.sessionId || p.session_id || null, raw: p }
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
        titleSuffix: 'Copilot',
        fields: [
          { key: 'binPath', label: '可执行文件路径', type: 'text', placeholder: '留空 = 自动探测（PATH / npm 全局）', note: '一般留空。' },
          {
            key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
            placeholder: '留空 = 用 copilot 自身配置', options: [],
            refresh: { label: '拉取可用模型' },
            note: 'Copilot 的可用模型取决于 GitHub 订阅等级；这里列出官方公开型号，实际可用性以账号为准。'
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
        const prefix = copilotResolveExePrefix(env, s.binPath)
        lines.push('可执行文件: ' + (Array.isArray(prefix) ? prefix.join(' ') : String(prefix)))
        let installed = false
        try {
          installed = Array.isArray(prefix)
            ? (prefix.length > 1 ? existsSync(prefix[1]) : prefix[0] !== 'copilot' && existsSync(prefix[0]))
            : prefix !== 'copilot' && existsSync(prefix)
        } catch { installed = false }
        if (!installed) lines.push('⚠ 本机未检测到 copilot：run 与 ACP 路径均未验证。安装后重载本面板即可。')
        lines.push('ACP: copilot --acp --stdio（public preview；两个旗标都要）')
        lines.push('默认模型: ' + (String(s.defaultModel || '').trim() || '(copilot 自身配置)'))
        const bk = String(s.backupModels || '').split(',').filter(Boolean)
        lines.push('备用模型: ' + (bk.length ? bk.length + ' 个（手动可选，不自动切换）' : '(未设置)'))
        return lines.join('\n')
      },
      /**
       * Copilot 的模型清单按订阅等级放行，CLI 没有 models 子命令。
       * 这里返回官方公开型号并明确标注「实际可用性以账号为准」—— 不伪造账号级清单。
       */
      refreshModels() {
        const ids = ['claude-sonnet-5', 'gpt-5.6', 'gemini-3.1-pro']
        const labels = {}
        for (const id of ids) labels[id] = id + ' · Copilot 公开型号（可用性取决于订阅等级）'
        return { ok: true, ids, labels, source: 'copilot-known-models' }
      }
    },

    mcp: { kind: 'spawn', sessionFile: 'cli-bridge-mcp-copilot.json' }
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
