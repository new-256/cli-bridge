// providers/cursor.mjs — Cursor Agent CLI（cursor-agent）。
//
// 调用事实（参照项目 Invoke-AdditionalProvider.ps1 L169-183 / L474-479 逐行核对）：
//   cursor-agent -p --output-format stream-json [--mode <m>] [--model <m>]
//                [--resume <id>] <prompt>
//
// 本机状态：**未安装**（2026-12-14 实测无 cursor-agent）。run 路径未验证。
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine, createRunner } from '../core/bridge-kit.mjs'

export function cursorExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.CURSOR_BIN)
  push(e.CURSOR_AGENT_BIN)
  const home = String(e.USERPROFILE || e.HOME || '')
  if (home) push(joinPath(home, '.local', 'bin', 'cursor-agent.exe'))
  const local = String(e.LOCALAPPDATA || '')
  if (local) push(joinPath(local, 'Programs', 'cursor', 'resources', 'app', 'bin', 'cursor-agent.cmd'))
  const appdata = String(e.APPDATA || '')
  if (appdata) push(joinPath(appdata, 'npm', 'cursor-agent.cmd'))
  push('cursor-agent')
  return out
}

export function cursorResolveExePrefix(env, binPath) {
  const e = env || {}
  const node = process.execPath || 'node'
  const explicit = String(binPath || '').trim()
  if (explicit) return /\.(mjs|cjs|js)$/i.test(explicit) ? [node, explicit] : [explicit]
  for (const c of cursorExeCandidates(e)) {
    if (!c || c === 'cursor-agent') continue
    try {
      if (existsSync(c)) return /\.(mjs|cjs|js)$/i.test(c) ? [node, c] : [c]
    } catch { /* 继续 */ }
  }
  return ['cursor-agent']
}

const MODES = ['plan', 'ask', 'agent']

export default function defineCursor(deps) {
  const d = deps || {}
  const env = d.env || {}
  let host = {}

  const descriptor = defineProvider({
    id: 'cursor',
    label: 'CURSOR',
    presetId: 'cli-bridge-first',
    exeName: 'cursor-agent',
    binEnvVars: ['CURSOR_BIN', 'CURSOR_AGENT_BIN'],
    defaultMode: 'auto',
    unavailableStatus: 'CURSOR_UNAVAILABLE',
    // ACP 传输声明（docs/ARCHITECTURE-LAYERS.md §3）。
    // cursor-agent 自带 ACP（官方目录 + cursor.com/docs/cli/acp），不需要适配器。
    transports: {
      acp: { argv: ['--acp'], protocol: 'acp-json-rpc',
        source: 'docs',
        verified: null },
      exec: { protocol: 'json-lines' }
    },

    runExtraProps: {
      cursorMode: {
        type: 'string', enum: MODES,
        description: 'cursor-agent --mode. plan = read-only planning.'
      }
    },

    buildArgv(exePrefix, args) {
      const o = args || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      argv.push('-p', '--output-format', 'stream-json')
      const mode = o.cursorMode || o.permissionMode || 'plan'
      if (MODES.indexOf(mode) < 0) {
        throw new Error('cursor: 未知 mode ' + JSON.stringify(mode) + '（可选 ' + MODES.join('/') + '）')
      }
      argv.push('--mode', mode)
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
      const text = p.result || p.text || p.response || p.message || ''
      const ok = c.exitCode === 0 || c.exitCode === undefined
      return { status: ok ? 'ok' : 'FAILED', text: String(text || ''), sessionId: p.sessionId || p.session_id || null, raw: p }
    },

    // 一键安装声明（core/install-kit.mjs 消费）。
    // 面板据此渲染「一键安装」按钮；这里是唯一真相，不要在 UI 里硬编码命令。
    install: {
        // ⚠ 事实修正（2026-12-15 实测）：
        //
        //   npm i -g cursor-agent 是**错的** —— 那个包虽然存在（v1.0.3），
        //   但 `npm view cursor-agent bin` 返回 **null**，它根本没有可执行入口，
        //   装了也不会出现 cursor-agent 命令。
        //
        //   npm 上也没有官方 Cursor CLI 包（@cursor/cli、@anysphere/cursor-cli
        //   等全部 NOT FOUND）。Cursor CLI 通过官方安装器分发，不是 npm 包。
        //
        // 所以声明 manual：面板显示安装说明，而不是给一条必然失败的 npm 命令。
        // 给一条装不上的命令比明说「要手动装」更糟。
        kind: 'manual',
        bin: 'cursor-agent',
        note: "Cursor CLI 通过官方安装器分发，**不是 npm 包**（npm 上的 cursor-agent 没有 bin 入口）。"
          + "请在 cursor.com/cli 下载安装器。装好后本桥会自动探测（~/.local/bin/cursor-agent 或 PATH）。"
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
        titleSuffix: 'Cursor',
        fields: [
          { key: 'binPath', label: '可执行文件路径', type: 'text', placeholder: '留空 = 自动探测（PATH / ~/.local/bin）', note: '一般留空。' },
          {
            key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
            placeholder: '留空 = 用 cursor-agent 自身配置', options: [],
            refresh: { label: '拉取可用模型' },
            note: 'cursor-agent 没有 models 子命令；清单从它自己的配置读取。'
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
        const prefix = cursorResolveExePrefix(env, s.binPath)
        lines.push('可执行文件: ' + (Array.isArray(prefix) ? prefix.join(' ') : String(prefix)))
        let installed = false
        try {
          installed = Array.isArray(prefix)
            ? (prefix.length > 1 ? existsSync(prefix[1]) : prefix[0] !== 'cursor-agent' && existsSync(prefix[0]))
            : prefix !== 'cursor-agent' && existsSync(prefix)
        } catch { installed = false }
        if (!installed) {
          lines.push('⚠ 本机未检测到 cursor-agent：run 路径未经端到端验证。安装后重载本面板即可。')
        }
        lines.push('默认模型: ' + (String(s.defaultModel || '').trim() || '(cursor-agent 自身配置)'))
        const bk = String(s.backupModels || '').split(',').filter(Boolean)
        lines.push('备用模型: ' + (bk.length ? bk.length + ' 个（手动可选，不自动切换）' : '(未设置)'))
        return lines.join('\n')
      },
      refreshModels() {
        return {
          ok: false, ids: [], source: 'cursor-config',
          error: 'cursor-agent 未在本机安装，无法读取它的模型清单（本桥不猜测模型 id）。' +
            '请先安装 cursor-agent；或直接在「默认模型」里手输。'
        }
      }
    },

    mcp: { kind: 'spawn', sessionFile: 'cli-bridge-mcp-cursor.json' }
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
