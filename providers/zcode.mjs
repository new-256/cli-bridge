// providers/zcode.mjs — ZCode CLI。
//
// 用 providers/_scaffold/provider-kit.mjs 声明式接入。
//
// 调用事实（参照项目 Invoke-ZCode.ps1 L175-181 / L494-513 逐行核对）：
//   zcode 有**两种形态**，argv 不同，必须都支持：
//     ① node bundle：node <bundle.js> --prompt <p> --json --no-color --cwd <dir> --mode <m>
//     ② 原生 exe：  zcode --prompt <p> --output-format stream-json --cwd <dir> --mode <m>
//   续接：追加 --resume <sessionId>
//
// ⚠ 与其它 CLI 的关键差异：zcode 用 `--prompt <值>` 传提示词（带值选项），
// **不是**末尾位置参数。写成位置参数会让 prompt 被当成子命令。
//
// 本机状态：**未安装**（2026-12-14 实测 Get-Command zcode 无命中，
// ~/.zcode/bin 不存在）。因此 run 路径**未验证**，诊断如实标注。
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine, createRunner } from '../core/bridge-kit.mjs'

/** zcode 的可执行文件候选（参照项目 L175-181）。 */
export function zcodeExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.ZCODE_BIN)
  push(e.ZCODE_CLI_BIN)
  const home = String(e.USERPROFILE || e.HOME || '')
  if (home) {
    push(joinPath(home, '.zcode', 'bin', 'zcode.cmd'))
    push(joinPath(home, '.zcode', 'bin', 'zcode.ps1'))
    push(joinPath(home, '.zcode', 'bin', 'zcode.exe'))
    // node bundle 形态的常见落点
    push(joinPath(home, '.zcode', 'bin', 'zcode.js'))
    push(joinPath(home, '.zcode', 'dist', 'cli.js'))
  }
  push('zcode')
  return out
}

/** 判断候选是否是 node bundle（决定 argv 形态）。 */
function isNodeBundle(p) {
  return /\.(mjs|cjs|js)$/i.test(String(p || ''))
}

export function zcodeResolveExePrefix(env, binPath) {
  const e = env || {}
  const node = process.execPath || 'node'
  const explicit = String(binPath || '').trim()
  if (explicit) return isNodeBundle(explicit) ? [node, explicit] : [explicit]
  for (const c of zcodeExeCandidates(e)) {
    if (!c || c === 'zcode') continue
    try {
      if (existsSync(c)) return isNodeBundle(c) ? [node, c] : [c]
    } catch { /* 继续 */ }
  }
  return ['zcode']
}

/** zcode 的 mode 取值（参照项目 permissionMode 直传）。 */
const MODES = ['plan', 'default', 'auto_edit', 'yolo', 'ask', 'bypassPermissions']

export default function defineZcode(deps) {
  const d = deps || {}
  const env = d.env || {}
  let host = {}

  const descriptor = defineProvider({
    id: 'zcode',
    label: 'ZCODE',
    presetId: 'zcode-first',
    exeName: 'zcode',
    binEnvVars: ['ZCODE_BIN', 'ZCODE_CLI_BIN'],
    defaultMode: 'auto',
    unavailableStatus: 'ZCODE_UNAVAILABLE',

    transports: { exec: { protocol: 'json-lines' } },

    runExtraProps: {
      zcodeMode: {
        type: 'string',
        enum: MODES,
        description: 'zcode --mode. Which autonomy level the CLI runs with.'
      }
    },

    buildArgv(exePrefix, args) {
      const o = args || {}
      const prefix = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      // 形态判定：前缀是 [node, bundle.js] 或单个 .js 路径 → bundle 形态
      const bundleForm = prefix.length >= 2 ? isNodeBundle(prefix[1]) : isNodeBundle(prefix[0])
      const argv = prefix.slice()
      const mode = o.zcodeMode || o.permissionMode || 'default'
      if (MODES.indexOf(mode) < 0) {
        throw new Error('zcode: 未知 mode ' + JSON.stringify(mode) + '（可选 ' + MODES.join('/') + '）')
      }
      // ⚠ 关键差异：zcode 用 --prompt <值>，不是末尾位置参数。
      if (bundleForm) {
        argv.push('--prompt', String(o.prompt || ''))
        argv.push('--json', '--no-color')
      } else {
        argv.push('--prompt', String(o.prompt || ''))
        argv.push('--output-format', 'stream-json')
      }
      if (o.cwd) argv.push('--cwd', String(o.cwd))
      argv.push('--mode', mode)
      if (o.model) argv.push('--model', String(o.model))
      if (o.sessionId) argv.push('--resume', String(o.sessionId))
      return { argv, mode: 'auto', timeoutSec: Number(o.timeoutSec) > 0 ? Number(o.timeoutSec) : 600 }
    },

    parseJson(raw) {
      const text = String(raw == null ? '' : raw).trim()
      if (!text) return null
      if (text[0] === '{') {
        try { return JSON.parse(text) } catch { /* 逐行 */ }
      }
      let last = null
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim()
        if (!t || t[0] !== '{') continue
        try {
          const j = JSON.parse(t)
          if (j && typeof j === 'object') last = j
        } catch { /* 坏行 */ }
      }
      return last
    },

    buildResult(parsed, ctx) {
      const p = parsed || {}
      const c = ctx || {}
      const text = p.result || p.text || p.response || p.message || ''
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
            placeholder: '留空 = 自动探测（PATH / ~/.zcode/bin）',
            note: '一般留空。装了但探测不到时填绝对路径。'
          },
          {
            key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
            placeholder: '留空 = 用 zcode 自身配置',
            options: [],
            refresh: { label: '拉取可用模型' },
            note: 'zcode 没有 models 子命令，清单从它自己的配置文件读取。'
          },
          {
            key: 'backupModels', label: '备用模型', type: 'multiselect',
            placeholder: '从「拉取可用模型」里勾选',
            options: [],
            refresh: { label: '拉取可用模型' },
            note: '仅作**手动**备选清单。本桥绝不自动切换、绝不自动重试。'
          }
        ]
      }),
      diagnose(snap) {
        const s = snap && typeof snap === 'object' ? snap : {}
        const lines = []
        const prefix = zcodeResolveExePrefix(env, s.binPath)
        const resolved = Array.isArray(prefix) ? prefix.join(' ') : String(prefix)
        lines.push('可执行文件: ' + resolved)
        // 本机未安装时如实说明，不假装可用。
        let installed = false
        try {
          installed = Array.isArray(prefix)
            ? (prefix.length > 1 ? existsSync(prefix[1]) : prefix[0] !== 'zcode' && existsSync(prefix[0]))
            : prefix !== 'zcode' && existsSync(prefix)
        } catch { installed = false }
        if (!installed) {
          lines.push('⚠ 本机未检测到 zcode 可执行文件：run 路径未经端到端验证。' +
            '安装 zcode 后重载本面板即可。')
        }
        lines.push('默认模型: ' + (String(s.defaultModel || '').trim() || '(zcode 自身配置)'))
        const bk = String(s.backupModels || '').split(',').filter(Boolean)
        lines.push('备用模型: ' + (bk.length ? bk.length + ' 个（手动可选，不自动切换）' : '(未设置)'))
        return lines.join('\n')
      },
      /**
       * 拉取可用模型。
       *
       * zcode 没有 models 子命令。本机未安装，无法验证它把模型存在哪个文件，
       * 因此**不猜测**：明确返回 ok:false 并说明原因，让用户手输。
       * 这比返回一份编造的清单诚实（红线 §7）。
       */
      refreshModels() {
        return {
          ok: false, ids: [], source: 'zcode-config',
          error: 'zcode 未在本机安装，无法读取它的模型清单（本桥不猜测模型 id）。' +
            '请先安装 zcode；或直接在「默认模型」里手输模型 id。'
        }
      }
    },

    mcp: { kind: 'spawn', sessionFile: 'cli-bridge-mcp-zcode.json' }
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
