// providers/zcode.mjs — ZCode CLI（Z.AI）。
//
// ⚠ 事实修正（2026-12-15 实测）：之前我判定「ZCode 只有桌面客户端、没有 CLI」，
// 那是**错的**。CLI 就在桌面安装目录里，只是位置不常见：
//
//   C:\Program Files\ZCode\resources\glm\zcode.cjs   ← 16 MB，node 直接跑
//   node zcode.cjs --version  →  0.18.4
//
// 它不在 PATH 上、也不在 %LOCALAPPDATA%\Programs 下（装在 Program Files），
// 所以早先按常见路径排查时漏掉了。
//
// 调用事实（node zcode.cjs --help 实测）：
//   node zcode.cjs -p <prompt> --json --no-color --mode <build|edit|plan|yolo|guarded>
//                  [--cwd <dir>] [--resume <sess_xxx>] [-c]
//   • -p/--prompt   无头执行单条提示词（不开 TUI）
//   • --mode        权限模式；--prompt 默认 yolo
//   • --json        机器可读输出
//   • --resume      按 sessionId（sess_...）恢复
//   • -c/--continue 恢复当前目录最近一次会话
//   另有 `app-server`（ZCode Protocol stdio）—— 那不是 ACP，是它自有协议。
import { existsSync, statSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine, createRunner } from '../core/bridge-kit.mjs'

/**
 * zcode 可执行文件候选。
 *
 * 首要是桌面安装目录里的 node bundle（实测 0.18.4 可用）；
 * 其余是用户可能自己加的 PATH/env 覆盖。
 */
export function zcodeExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.ZCODE_BIN)
  push(e.ZCODE_CLI_BIN)
  // 桌面安装目录（实测落点）
  const pf = String(e.ProgramFiles || e.PROGRAMFILES || 'C:\\Program Files')
  push(joinPath(pf, 'ZCode', 'resources', 'glm', 'zcode.cjs'))
  const pf86 = String(e['ProgramFiles(x86)]'] || 'C:\\Program Files (x86)')
  push(joinPath(pf86, 'ZCode', 'resources', 'glm', 'zcode.cjs'))
  const local = String(e.LOCALAPPDATA || '')
  if (local) push(joinPath(local, 'Programs', 'ZCode', 'resources', 'glm', 'zcode.cjs'))
  // 用户级落点
  const home = String(e.USERPROFILE || e.HOME || '')
  if (home) {
    push(joinPath(home, '.zcode', 'bin', 'zcode.cjs'))
    push(joinPath(home, '.zcode', 'bin', 'zcode.exe'))
    push(joinPath(home, '.zcode', 'bin', 'zcode.cmd'))
  }
  push('zcode')
  return out
}

/** .js/.cjs/.mjs 要走 node 包装；.exe/.cmd 原样。 */
function isNodeScript(p) {
  return /\.(mjs|cjs|js)$/i.test(String(p || ''))
}

export function zcodeResolveExePrefix(env, binPath) {
  const e = env || {}
  const node = process.execPath || 'node'
  const explicit = String(binPath || '').trim()
  if (explicit) return isNodeScript(explicit) ? [node, explicit] : [explicit]
  for (const c of zcodeExeCandidates(e)) {
    if (!c || c === 'zcode') continue
    try {
      if (!existsSync(c)) continue
      // 跳过目录（同名目录会骗过 existsSync）
      let st = null
      try { st = statSync(c) } catch { st = null }
      if (st && typeof st.isDirectory === 'function' && st.isDirectory()) continue
      return isNodeScript(c) ? [node, c] : [c]
    } catch { /* 继续 */ }
  }
  return ['zcode']
}

/**
 * 版本探测名：直接给出 node bundle 路径（裸名 zcode 不在 PATH 上）。
 *
 * ⚠ 对 .cjs/.js 必须返回 **[node, 脚本]** 两段式，不能只给脚本路径：
 * Windows 上没有 .cjs 的文件关联，直接 spawn 一个 .cjs 会立刻退出且无输出，
 * 探测就报 "no output" —— 表现为「装了但识别不到」。实测踩到。
 */
export function zcodeProbeNames() {
  const e = (typeof process !== 'undefined' && process.env) || {}
  const node = (typeof process !== 'undefined' && process.execPath) || 'node'
  return zcodeExeCandidates(e)
    .filter((c) => c !== 'zcode')
    .map((c) => (isNodeScript(c) ? [node, c] : [c]))
}

/** --mode 的合法值（--help 实测）。 */
const MODES = ['build', 'edit', 'plan', 'yolo', 'guarded']

export default function defineZcode(deps) {
  const d = deps || {}
  const env = d.env || {}
  let host = {}

  const descriptor = defineProvider({
    id: 'zcode',
    label: 'ZCODE',
    presetId: 'cli-bridge-first',
    exeName: 'zcode',
    binEnvVars: ['ZCODE_BIN', 'ZCODE_CLI_BIN'],
    defaultMode: 'auto',
    unavailableStatus: 'ZCODE_UNAVAILABLE',

    // zcode 的 app-server 是自有 ZCode Protocol，**不是** ACP。
    transports: { exec: { protocol: 'json-lines' } },

    versionProbeNames: zcodeProbeNames(),

    install: {
      // 它随 ZCode 桌面版分发，没有独立 npm 包。
      kind: 'manual',
      bin: 'zcode',
      note: 'ZCode CLI 随 ZCode 桌面版（z.ai）一起安装，位置在 '
        + '%ProgramFiles%\\ZCode\\resources\\glm\\zcode.cjs。'
        + '装好桌面版后本桥会自动探测到；首次使用需运行 `zcode login` 完成浏览器授权。'
    },

    runExtraProps: {
      zcodeMode: {
        type: 'string',
        enum: MODES,
        description: 'zcode --mode. Permission level for the prompt (default yolo for --prompt).'
      }
    },

    buildArgv(exePrefix, args) {
      const o = args || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      const mode = o.zcodeMode || o.permissionMode || 'yolo'
      if (MODES.indexOf(mode) < 0) {
        throw new Error('zcode: 未知 mode ' + JSON.stringify(mode) + '（可选 ' + MODES.join('/') + '）')
      }
      // -p <prompt>：无头执行单条提示词
      argv.push('-p', String(o.prompt || ''))
      argv.push('--json', '--no-color', '--mode', mode)
      if (o.cwd) argv.push('--cwd', String(o.cwd))
      if (o.sessionId) argv.push('--resume', String(o.sessionId))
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
      const text = p.result || p.response || p.text || p.message || p.content || ''
      const ok = c.exitCode === 0 || c.exitCode === undefined
      return {
        status: ok ? 'ok' : 'FAILED',
        text: String(text || ''),
        sessionId: p.sessionId || p.session_id || null,
        raw: p
      }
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
        titleSuffix: 'ZCode',
        fields: [
          {
            key: 'binPath', label: '可执行文件路径', type: 'text',
            placeholder: '留空 = 自动探测（%ProgramFiles%\\ZCode\\resources\\glm\\zcode.cjs）',
            note: '一般留空。ZCode CLI 随桌面版安装，本桥会自动找到它。'
          },
          {
            key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
            placeholder: '留空 = 用 zcode 自身配置', options: [],
            refresh: { label: '拉取可用模型' },
            note: 'ZCode 的模型在它自己的配置里（~/.zcode）；也可手输。'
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
        const prefix = zcodeResolveExePrefix(env, s.binPath)
        lines.push('可执行文件: ' + (Array.isArray(prefix) ? prefix.join(' ') : String(prefix)))
        let installed = false
        try {
          installed = Array.isArray(prefix)
            ? (prefix.length > 1 ? existsSync(prefix[1]) : prefix[0] !== 'zcode' && existsSync(prefix[0]))
            : prefix !== 'zcode' && existsSync(prefix)
        } catch { installed = false }
        if (!installed) {
          lines.push('⚠ 未检测到 ZCode CLI。它随 ZCode 桌面版分发，'
            + '安装后应位于 %ProgramFiles%\\ZCode\\resources\\glm\\zcode.cjs')
        }
        lines.push('默认模型: ' + (String(s.defaultModel || '').trim() || '(zcode 自身配置)'))
        const bk = String(s.backupModels || '').split(',').filter(Boolean)
        lines.push('备用模型: ' + (bk.length ? bk.length + ' 个（手动可选，不自动切换）' : '(未设置)'))
        return lines.join('\n')
      },
      /**
       * 拉取可用模型：读 ZCode 自己的配置。
       *
       * ZCode 有 `--json` 但**没有 models 子命令**（--help 实测：commands / doctor /
       * login / plugins / skills / version / app-server）。所以只能读它的配置目录。
       * 读不到就如实报错，不编造清单。
       */
      refreshModels() {
        const e = env
        const home = String(e.USERPROFILE || e.HOME || '')
        if (!home) {
          return { ok: false, ids: [], source: 'zcode-config', error: '无法定位用户目录（USERPROFILE/HOME 都不可用）' }
        }
        // ZCode 把模型配置放在 ~/.zcode 下；具体文件名随版本变，这里按常见位置试。
        const cands = [
          joinPath(home, '.zcode', 'cli', 'config.json'),
          joinPath(home, '.zcode', 'config.json'),
          joinPath(home, '.zcode', 'settings.json')
        ]
        let found = null
        for (const c of cands) {
          try { if (existsSync(c)) { found = c; break } } catch { /* 继续 */ }
        }
        if (!found) {
          return {
            ok: false, ids: [], source: 'zcode-config',
            error: '没找到 ZCode 的配置文件（尝试过 ' + cands.join(' / ') + '）。' +
              '先在终端运行一次 zcode 完成登录与配置；或直接在「默认模型」里手输。'
          }
        }
        let text = ''
        try { text = String(deps.nodeFs ? deps.nodeFs.readFileSync(found, 'utf8') : '') } catch { text = '' }
        const ids = []
        const seen = new Set()
        // 只认显式的 model 字段（不猜 URL / 文件名 —— 那条路踩过）
        const re = /(?:^|[\s"'])model\s*[:=]\s*["']?([\w.:-]+(?:\/[\w.:-]+)?)["']?/gm
        let m
        while ((m = re.exec(text)) !== null) {
          const v = m[1]
          if (v.length < 2 || seen.has(v)) continue
          if (/^https?:/i.test(v)) continue
          if (/\.(ya?ml|json|mjs|cjs|js|txt|md)$/i.test(v)) continue
          seen.add(v)
          ids.push(v)
        }
        if (!ids.length) {
          return {
            ok: false, ids: [], source: 'zcode-config',
            error: '配置文件里没有识别出模型条目（' + found + '）。' +
              '可直接在「默认模型」里手输，或用 zcode 的 TUI 选好模型后再试。'
          }
        }
        const labels = {}
        for (const id of ids) labels[id] = id
        return { ok: true, ids, labels, source: 'zcode-config' }
      }
    },

    mcp: { kind: 'spawn', sessionFile: 'cli-bridge-mcp-zcode.json' }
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
    else if (a.latest === true) { mapped.sessionId = null; mapped.continueLatest = true }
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
