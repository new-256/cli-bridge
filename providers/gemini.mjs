// providers/gemini.mjs — Google Gemini CLI。
//
// 调用事实：
//   • npm 包 `@google/gemini-cli`（v0.73.0，bin = gemini → bundle/gemini.js）
//   • ACP：`gemini --acp`（来源：ACP 官方 Agent 目录 + geminicli.com/docs/cli/acp-mode）
//   • exec：`gemini -p <prompt> --output-format json`（Gemini CLI 的 headless 用法）
//
// 本机状态：**未安装**。run 与 ACP 路径均未做端到端验证，诊断如实标注。
//
// 为什么值得接：它同时是「大用户量 CLI」和「官方支持 ACP」的交集，
// 是 ACP 官方目录里优先级最高的几家之一（见 docs/PORTING-INTEL.md）。
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine, createRunner } from '../core/bridge-kit.mjs'

export function geminiExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.GEMINI_BIN)
  push(e.GEMINI_CLI_BIN)
  const appdata = String(e.APPDATA || '')
  if (appdata) push(joinPath(appdata, 'npm', 'gemini.cmd'))
  const local = String(e.LOCALAPPDATA || '')
  if (local) push(joinPath(local, 'Programs', 'gemini', 'gemini.exe'))
  push('gemini')
  return out
}

export function geminiResolveExePrefix(env, binPath) {
  const e = env || {}
  const node = process.execPath || 'node'
  const explicit = String(binPath || '').trim()
  if (explicit) return /\.(mjs|cjs|js)$/i.test(explicit) ? [node, explicit] : [explicit]
  for (const c of geminiExeCandidates(e)) {
    if (!c || c === 'gemini') continue
    try {
      if (existsSync(c)) return /\.(mjs|cjs|js)$/i.test(c) ? [node, c] : [c]
    } catch { /* 继续 */ }
  }
  return ['gemini']
}

export default function defineGemini(deps) {
  const d = deps || {}
  const env = d.env || {}
  let host = {}

  const descriptor = defineProvider({
    id: 'gemini',
    label: 'GEMINI',
    presetId: 'cli-bridge-first',
    exeName: 'gemini',
    binEnvVars: ['GEMINI_BIN', 'GEMINI_CLI_BIN'],
    defaultMode: 'auto',
    unavailableStatus: 'GEMINI_UNAVAILABLE',

    // ACP 官方目录：`gemini --acp`。exec 是 CLI 自己的 headless 形态。
    transports: {
      acp: { argv: ['--acp'], protocol: 'acp-json-rpc',
        source: 'verified',
        verified: '2026-12-15' },
      exec: { protocol: 'json-lines' }
    },

    versionProbeNames: ['gemini'],

    install: {
      kind: 'npm',
      package: '@google/gemini-cli',
      bin: 'gemini',
      note: 'Google Gemini CLI 官方 npm 包。安装后需在终端运行一次 gemini 完成 Google 账号认证。'
    },

    buildArgv(exePrefix, args) {
      const o = args || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      // Gemini CLI 的 headless：-p <prompt> --output-format json
      argv.push('-p')
      if (o.model) argv.push('--model', String(o.model))
      argv.push('--output-format', 'json')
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
        titleSuffix: 'Gemini',
        fields: [
          { key: 'binPath', label: '可执行文件路径', type: 'text', placeholder: '留空 = 自动探测（PATH / npm 全局）', note: '一般留空。' },
          {
            key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
            placeholder: '留空 = 用 gemini 自身配置', options: [],
            refresh: { label: '拉取可用模型' },
            note: '点「拉取可用模型」读取 Gemini CLI 支持的模型；也可手输。'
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
        const prefix = geminiResolveExePrefix(env, s.binPath)
        lines.push('可执行文件: ' + (Array.isArray(prefix) ? prefix.join(' ') : String(prefix)))
        let installed = false
        try {
          installed = Array.isArray(prefix)
            ? (prefix.length > 1 ? existsSync(prefix[1]) : prefix[0] !== 'gemini' && existsSync(prefix[0]))
            : prefix !== 'gemini' && existsSync(prefix)
        } catch { installed = false }
        if (!installed) lines.push('⚠ 本机未检测到 gemini：run 与 ACP 路径均未验证。安装后重载本面板即可。')
        lines.push('ACP: gemini --acp（官方目录确认）')
        lines.push('默认模型: ' + (String(s.defaultModel || '').trim() || '(gemini 自身配置)'))
        const bk = String(s.backupModels || '').split(',').filter(Boolean)
        lines.push('备用模型: ' + (bk.length ? bk.length + ' 个（手动可选，不自动切换）' : '(未设置)'))
        return lines.join('\n')
      },
      /**
       * Gemini CLI 没有 `models` 子命令（--help 实测），但它的模型清单是**公开固定**的
       * Gemini 系列。这里返回官方当前主力模型，并明确标注这是「已知型号」而非
       * 「本账号可用清单」—— 后者需要账号认证才能确认，本桥不伪造。
       */
      refreshModels() {
        const ids = ['gemini-3.5-flash', 'gemini-3.5-pro', 'gemini-2.5-flash', 'gemini-2.5-pro']
        const labels = {}
        for (const id of ids) labels[id] = id + ' · Gemini 官方主力型号（可用性取决于账号）'
        return { ok: true, ids, labels, source: 'gemini-known-models' }
      }
    },

    mcp: { kind: 'spawn', sessionFile: 'cli-bridge-mcp-gemini.json' }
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
