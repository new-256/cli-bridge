// providers/kimi.mjs — Moonshot Kimi Code CLI。
//
// 调用事实：
//   • npm 包 `@moonshot-ai/kimi-code`（v2.10.0，bin = kimi → dist/main.mjs）
//   • ACP：`kimi acp`（来源：ACP 官方 Agent 目录 + moonshotai.github.io/kimi-code/.../kimi-acp）
//     官方文档明确写：进入 ACP 模式后**不打印 banner**，直接等 stdin 上的 initialize；
//     日志全走 stderr，保持 ACP 通道干净。这正是我们的 acp-transport 期望的形态。
//   • exec：`kimi -p <prompt> --output-format json`
//
// 本机状态：**未安装**。run 与 ACP 路径均未验证。
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine, createRunner } from '../core/bridge-kit.mjs'

export function kimiExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.KIMI_BIN)
  push(e.KIMI_CLI_BIN)
  const appdata = String(e.APPDATA || '')
  if (appdata) push(joinPath(appdata, 'npm', 'kimi.cmd'))
  const local = String(e.LOCALAPPDATA || '')
  if (local) push(joinPath(local, 'Programs', 'kimi', 'kimi.exe'))
  push('kimi')
  return out
}

export function kimiResolveExePrefix(env, binPath) {
  const e = env || {}
  const node = process.execPath || 'node'
  const explicit = String(binPath || '').trim()
  if (explicit) return /\.(mjs|cjs|js)$/i.test(explicit) ? [node, explicit] : [explicit]
  for (const c of kimiExeCandidates(e)) {
    if (!c || c === 'kimi') continue
    try {
      if (existsSync(c)) return /\.(mjs|cjs|js)$/i.test(c) ? [node, c] : [c]
    } catch { /* 继续 */ }
  }
  return ['kimi']
}

export default function defineKimi(deps) {
  const d = deps || {}
  const env = d.env || {}
  let host = {}

  const descriptor = defineProvider({
    id: 'kimi',
    label: 'KIMI',
    presetId: 'cli-bridge-first',
    exeName: 'kimi',
    binEnvVars: ['KIMI_BIN', 'KIMI_CLI_BIN'],
    defaultMode: 'auto',
    unavailableStatus: 'KIMI_UNAVAILABLE',

    // ACP 官方目录：`kimi acp`（子命令形式，不是 --acp 旗标）。
    transports: {
      acp: { argv: ['acp'], protocol: 'acp-json-rpc',
        source: 'verified',
        verified: '2026-12-15' },
      exec: { protocol: 'json-lines' }
    },

    versionProbeNames: ['kimi'],

    install: {
      kind: 'npm',
      package: '@moonshot-ai/kimi-code',
      bin: 'kimi',
      note: 'Moonshot Kimi Code CLI 官方 npm 包（文档给出 npm install -g @moonshot-ai/kimi-code）。安装后需运行一次 kimi 完成登录。'
    },

    buildArgv(exePrefix, args) {
      const o = args || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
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
        titleSuffix: 'Kimi',
        fields: [
          { key: 'binPath', label: '可执行文件路径', type: 'text', placeholder: '留空 = 自动探测（PATH / npm 全局）', note: '一般留空。' },
          {
            key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
            placeholder: '留空 = 用 kimi 自身配置（~/.kimi-code/config.toml）', options: [],
            refresh: { label: '拉取可用模型' },
            note: 'Kimi 的模型在 ~/.kimi-code/config.toml 里配置；也可手输。'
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
        const prefix = kimiResolveExePrefix(env, s.binPath)
        lines.push('可执行文件: ' + (Array.isArray(prefix) ? prefix.join(' ') : String(prefix)))
        let installed = false
        try {
          installed = Array.isArray(prefix)
            ? (prefix.length > 1 ? existsSync(prefix[1]) : prefix[0] !== 'kimi' && existsSync(prefix[0]))
            : prefix !== 'kimi' && existsSync(prefix)
        } catch { installed = false }
        if (!installed) lines.push('⚠ 本机未检测到 kimi：run 与 ACP 路径均未验证。安装后重载本面板即可。')
        lines.push('ACP: kimi acp（官方目录确认；进 ACP 后不打印 banner，日志走 stderr）')
        lines.push('默认模型: ' + (String(s.defaultModel || '').trim() || '(kimi 自身配置)'))
        const bk = String(s.backupModels || '').split(',').filter(Boolean)
        lines.push('备用模型: ' + (bk.length ? bk.length + ' 个（手动可选，不自动切换）' : '(未设置)'))
        return lines.join('\n')
      },
      refreshModels() {
        return {
          ok: false, ids: [], source: 'kimi-config',
          error: 'kimi 未在本机安装，无法读取 ~/.kimi-code/config.toml（本桥不猜测模型 id）。' +
            '请先安装；或直接在「默认模型」里手输。'
        }
      }
    },

    mcp: { kind: 'spawn', sessionFile: 'cli-bridge-mcp-kimi.json' }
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
