// providers/pi.mjs — Pi（Pi Shell / @mariozechner/pi-coding-agent）CLI。
//
// 用 providers/_scaffold/provider-kit.mjs 声明式接入：本文件只写「pi 怎么调」。
//
// 调用事实（2026-12-14 本机 `pi --help` 实测 + 参照项目 Invoke-AdditionalProvider.ps1 逐行核对）：
//   pi --mode json -p [--tools read,grep,find,ls] [--model <m>] [--session <id>]
//      [--thinking <level>] <prompt>
//
// 本机状态：已安装（%APPDATA%\npm\pi.ps1），但**未配置 API key**，
// 所以 run 路径未做端到端验证。诊断里如实标注。
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine, createRunner } from '../core/bridge-kit.mjs'

/** pi 的可执行文件候选（参照项目 Invoke-AdditionalProvider.ps1 L195-205 逐字核对）。 */
export function piExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.PI_BIN)
  push(e.PI_CLI_BIN)
  const home = String(e.USERPROFILE || e.HOME || '')
  if (home) {
    push(joinPath(home, '.pi', 'bin', 'pi.exe'))
    push(joinPath(home, '.pi', 'bin', 'pi'))
  }
  const appdata = String(e.APPDATA || '')
  if (appdata) {
    push(joinPath(appdata, 'npm', 'node_modules', '@mariozechner', 'pi-coding-agent', 'dist', 'cli.js'))
    push(joinPath(appdata, 'npm', 'pi.cmd'))
  }
  const local = String(e.LOCALAPPDATA || '')
  if (local) push(joinPath(local, 'Programs', 'Pi Shell', 'pi.exe'))
  // 裸名交给 PATH 解析（本机就是这条路径）
  push('pi')
  return out
}

/**
 * 解析可执行前缀：.js/.mjs 目标经 node 包装，其余原样。
 * 返回数组前缀（buildArgv 接受数组）。
 */
export function piResolveExePrefix(env, binPath) {
  const e = env || {}
  const explicit = String(binPath || '').trim()
  if (explicit) {
    if (/\.(mjs|cjs|js)$/i.test(explicit)) return [process.execPath || 'node', explicit]
    return [explicit]
  }
  for (const c of piExeCandidates(e)) {
    if (!c || c === 'pi') continue
    try {
      if (existsSync(c)) return /\.(mjs|cjs|js)$/i.test(c) ? [process.execPath || 'node', c] : [c]
    } catch { /* 继续下一个候选 */ }
  }
  // 回落到裸名：让宿主 subprocess 去解析 PATH（Windows 上会命中 pi.cmd/.ps1 垫片）
  return ['pi']
}

/** pi 的只读模式 = 显式限制工具集，不是权限开关。 */
const PLAN_TOOLS = 'read,grep,find,ls'

/** pi 支持的 thinking 级别（--help 实测）。 */
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh']

export default function definePi(deps) {
  const d = deps || {}
  const env = d.env || {}
  let host = {}

  const descriptor = defineProvider({
    id: 'pi',
    label: 'PI',
    presetId: 'cli-bridge-first',
    exeName: 'pi',
    binEnvVars: ['PI_BIN', 'PI_CLI_BIN'],
    defaultMode: 'auto',
    unavailableStatus: 'PI_UNAVAILABLE',

    // ACP 传输声明（docs/ARCHITECTURE-LAYERS.md §3）。
    //
    // ⚠ 两个容易混淆的事实，都在这里说清楚：
    //   1. pi **自己**的 `--mode rpc` 不是 ACP（它是自有协议，不是 JSON-RPC 2.0 标准）。
    //   2. 但 pi 有社区适配器 `pi-acp`（ACP 官方目录收录），它把 pi 包装成 ACP server。
    // 所以 ACP 能力来自适配器，不是 pi 二进制本身 —— adapter 字段标明这一点。
    transports: {
      acp: {
        // ⚠ 关键：ACP 由**独立适配器**提供，不是原 CLI 加旗标。
        // 原 CLI 加 --acp 实测失败（报 unknown option / unexpected argument）。
        // 所以 bin 是适配器名，argv 为空。
        bin: 'pi-acp',
        argv: [],
        protocol: 'acp-json-rpc',
        adapter: 'pi-acp',
        adapterPackage: 'pi-acp',
        source: 'verified',
        verified: '2026-12-15',
        capabilities: {
          loadSession: true,
          sessionCapabilities: ['list', 'close', 'delete'],
          promptCapabilities: ['image', 'audio', 'embeddedContext']
        }
      },
      exec: { protocol: 'json-lines' }
    },

    runExtraProps: {
      thinking: {
        type: 'string',
        enum: THINKING_LEVELS,
        description: 'pi --thinking. Reasoning effort level.'
      },
      planTools: {
        type: 'boolean',
        description: 'When true, restrict pi to the read-only tool set (read,grep,find,ls). ' +
          'pi expresses read-only through a tool allowlist rather than a permission mode.'
      }
    },

    buildArgv(exePrefix, args) {
      const o = args || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      argv.push('--mode', 'json', '-p')
      // 只读模式：pi 的做法是**限制工具集**，不是切权限模式。
      // 这是它和其它 CLI 的语义差异，照抄语义而不是硬套 --mode plan。
      if (o.planTools === true || o.permissionMode === 'plan') {
        argv.push('--tools', PLAN_TOOLS)
      }
      if (o.model) argv.push('--model', String(o.model))
      if (o.thinking) {
        const t = String(o.thinking)
        if (THINKING_LEVELS.indexOf(t) < 0) {
          throw new Error('pi: 未知 thinking 级别 ' + JSON.stringify(t) +
            '（可选 ' + THINKING_LEVELS.join('/') + '）')
        }
        argv.push('--thinking', t)
      }
      // 续接：--session <id> 指定会话；--continue 接最近一次。
      if (o.sessionId) argv.push('--session', String(o.sessionId))
      else if (o.continueLatest) argv.push('--continue')
      argv.push(String(o.prompt || ''))
      return { argv, mode: 'auto', timeoutSec: Number(o.timeoutSec) > 0 ? Number(o.timeoutSec) : 600 }
    },

    /** pi --mode json 输出 NDJSON；取最后一条带内容的结果。 */
    parseJson(raw) {
      const text = String(raw == null ? '' : raw).trim()
      if (!text) return null
      if (text[0] === '{') {
        try { return JSON.parse(text) } catch { /* 落到逐行 */ }
      }
      let last = null
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim()
        if (!t || t[0] !== '{') continue
        try {
          const j = JSON.parse(t)
          if (j && typeof j === 'object') last = j
        } catch { /* 坏行跳过 */ }
      }
      return last
    },

    buildResult(parsed, ctx) {
      const p = parsed || {}
      const c = ctx || {}
      // pi 的结果字段随版本有差异，按优先级取。
      const text = p.result || p.text || p.response || p.message
        || (p.type === 'result' ? p.result : '')
        || (p.content && typeof p.content === 'string' ? p.content : '')
        || ''
      const ok = c.exitCode === 0 || c.exitCode === undefined
      return {
        status: ok ? 'ok' : 'FAILED',
        text: String(text || ''),
        sessionId: p.sessionId || p.session_id || p.session || null,
        raw: p
      }
    },

    // 一键安装声明（core/install-kit.mjs 消费）。
    // 面板据此渲染「一键安装」按钮；这里是唯一真相，不要在 UI 里硬编码命令。
    install: {
      kind: 'npm',
      package: '@mariozechner/pi-coding-agent',
      bin: 'pi',
      note: "Pi 官方 npm 包。安装后需配置模型 provider 凭据。"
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
        titleSuffix: 'Pi',
        fields: [
          {
            key: 'binPath', label: '可执行文件路径', type: 'text',
            placeholder: '留空 = 自动探测（PATH / ~/.pi/bin / npm 全局）',
            note: '一般留空。装了但探测不到时，在这里填 pi 的绝对路径。'
          },
          {
            key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
            placeholder: '留空 = 用 pi 自身配置',
            options: [],
            refresh: { label: '拉取可用模型' },
            note: '点「拉取可用模型」读取 pi 已配置的模型；也可手输（支持 "provider/id" 与 ":<thinking>" 后缀）。'
          },
          {
            key: 'backupModels', label: '备用模型', type: 'multiselect',
            placeholder: '从「拉取可用模型」里勾选',
            options: [],
            refresh: { label: '拉取可用模型' },
            note: '仅作**手动**备选清单：pi_run 失败时由你或智能体显式改 model 再重试。本桥绝不自动切换、绝不自动重试。'
          }
        ]
      }),
      diagnose(snap) {
        const s = snap && typeof snap === 'object' ? snap : {}
        const lines = []
        const prefix = piResolveExePrefix(env, s.binPath)
        lines.push('可执行文件: ' + (Array.isArray(prefix) ? prefix.join(' ') : String(prefix)))
        lines.push('默认模型: ' + (String(s.defaultModel || '').trim() || '(pi 自身配置)'))
        const bk = String(s.backupModels || '').split(',').filter(Boolean)
        lines.push('备用模型: ' + (bk.length ? bk.length + ' 个（手动可选，不自动切换）' : '(未设置)'))
        return lines.join('\n')
      },
      /**
       * 拉取可用模型。
       *
       * pi 没有 `models` 子命令（`pi --help` 实测：只有 install/remove/update/list/config）。
       * 它的模型来自自身配置文件（~/.pi/config.json 或 settings），里面记录
       * provider 与 model 配置。探测不到就如实报错，不返回空数组冒充成功。
       */
      refreshModels(settings, envOverride) {
        const e = envOverride || env
        const home = String(e.USERPROFILE || e.HOME || '')
        if (!home) {
          return { ok: false, ids: [], source: 'pi-config', error: '无法定位用户目录（USERPROFILE/HOME 都不可用）' }
        }
        const cands = [
          joinPath(home, '.pi', 'config.json'),
          joinPath(home, '.pi', 'settings.json'),
          joinPath(home, '.pi', 'models.json')
        ]
        let found = null
        for (const c of cands) {
          try { if (existsSync(c)) { found = c; break } } catch { /* 继续 */ }
        }
        if (!found) {
          return {
            ok: false, ids: [], source: 'pi-config',
            error: '没找到 pi 的配置文件（尝试过 ' + cands.join(' / ') + '）。' +
              '先在终端运行一次 pi 完成配置，或直接用「默认模型」手输模型 id。'
          }
        }
        let j
        try {
          j = JSON.parse(deps.nodeFs ? deps.nodeFs.readFileSync(found, 'utf8') : '{}')
        } catch (err) {
          return { ok: false, ids: [], source: 'pi-config', error: 'pi 配置文件不是合法 JSON（' + found + '）：' + String(err && err.message || err) }
        }
        // 尽力收集：配置里可能把模型放在 models / providers 下，形状不固定。
        const ids = []
        const seen = new Set()
        const collect = (v, depth) => {
          if (depth > 4 || v == null) return
          if (typeof v === 'string') {
            if (/^[\w.-]+\/[\w.:-]+$/.test(v) && !seen.has(v)) { seen.add(v); ids.push(v) }
            return
          }
          if (Array.isArray(v)) { for (const x of v) collect(x, depth + 1); return }
          if (typeof v === 'object') {
            for (const k of Object.keys(v)) {
              // 形如 { id: 'provider/model' } 或 { model: 'x' } 的条目
              if ((k === 'id' || k === 'model' || k === 'name') && typeof v[k] === 'string') {
                const val = String(v[k]).trim()
                if (val && !seen.has(val)) { seen.add(val); ids.push(val) }
              }
              collect(v[k], depth + 1)
            }
          }
        }
        try { collect(j, 0) } catch { /* 尽力而为 */ }
        if (!ids.length) {
          return {
            ok: false, ids: [], source: 'pi-config',
            error: 'pi 配置文件里没有识别出模型条目（' + found + '）。' +
              '可直接在「默认模型」里手输（例如 provider/model）。'
          }
        }
        const labels = {}
        for (const id of ids) labels[id] = id
        return { ok: true, ids, labels, source: 'pi-config' }
      }
    },

    mcp: { kind: 'spawn', sessionFile: 'cli-bridge-mcp-pi.json' }
  }, d)

  descriptor.attach = function (hostOpts) {
    host = hostOpts || {}
    this.engine = createStatusEngine({ providerId: descriptor.id, publish: host && host.publish })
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
  descriptor.runToolLogic = function (args, exec) { return this.runner.coreExecute(args || {}, exec) }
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
      return Object.assign({}, snap, { projects: (snap.projects || []).filter((p) => String(p.cwd) === want) })
    }
    return snap
  }
  descriptor.hostOptions = () => host

  return descriptor
}
