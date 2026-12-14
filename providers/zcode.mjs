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
// ⚠ 重要事实（2026-12-15 用户确认 + 本机核实）：**ZCode 只有桌面客户端，没有 CLI**。
//   - %APPDATA%\ZCode 与 ~/.zcode/ 都是 Electron 客户端的数据目录
//     （~/.zcode/cli 下是 agents/db/log/plugins 等数据，没有可执行文件）
//   - PATH 上没有 zcode，npm 上也没有 @zcode/cli
//   - 用户明确说明：「Zcode 只有客户端」
//
// 因此本 provider 与 trae 同构：**不提供可执行的 run 路径**。
// 保留调度位是为了让面板能报告「客户端已安装」，并明确说明为什么不能派发任务。
// 伪造一个「看起来能跑」的实现比不做更糟（红线「失败要响亮」）。
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine } from '../core/bridge-kit.mjs'

/**
 * zcode 的可执行文件候选（参照项目 L175-181 的路径，加上本机实际数据目录）。
 *
 * ⚠ 这些路径**都是数据目录或客户端**，不是 CLI。保留它们是为了让诊断能说出
 * 「客户端装了，但它不是 CLI」，而不是只报「找不到」。
 */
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
    push(joinPath(home, '.zcode', 'bin', 'zcode.js'))
    push(joinPath(home, '.zcode', 'dist', 'cli.js'))
  }
  push('zcode')
  return out
}

/** 探测 ZCode 桌面客户端是否已安装（数据目录存在即算装了客户端）。 */
export function zcodeDetectClient(env) {
  const e = env || {}
  const home = String(e.USERPROFILE || e.HOME || '')
  const appdata = String(e.APPDATA || '')
  const local = String(e.LOCALAPPDATA || '')
  const cands = []
  if (appdata) cands.push(joinPath(appdata, 'ZCode'))
  if (home) cands.push(joinPath(home, '.zcode'))
  if (local) {
    cands.push(joinPath(local, 'Programs', 'ZCode'))
    cands.push(joinPath(local, 'Programs', 'zcode'))
  }
  for (const c of cands) {
    try { if (existsSync(c)) return { found: true, path: c } } catch { /* 继续 */ }
  }
  return { found: false, path: null }
}

/** ZCode 无 CLI 的统一说明（诊断与 run 结果共用）。 */
const NO_CLI_REASON =
  'ZCode 只有桌面客户端，没有命令行工具：它的数据目录（%APPDATA%\\ZCode、~/.zcode）里' +
  '没有任何可执行入口，PATH 与 npm 上也没有 zcode 命令。' +
  '因此本桥不提供 zcode_run 的实际执行能力（不伪造一个「启动客户端然后超时」的实现）。' +
  '若你需要 ZCode 的模型能力，请改用它提供的 API，或使用本插件里其它 CLI。'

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
    // 与 trae 同一命名家族：不是「没装」，而是「装了但形态不支持命令行」。
    unavailableStatus: 'ZCODE_NO_CLI',

    transports: { exec: { protocol: 'none' } },

    runExtraProps: {
      zcodeMode: {
        type: 'string',
        enum: MODES,
        description: 'zcode --mode（保留字段；当前 ZCode 无 CLI，无法实际派发）。'
      }
    },

    /**
     * ZCode 无 CLI，buildArgv 必须抛错。
     *
     * 保留这段逻辑的价值在于：如果将来 ZCode 发布了 CLI，只需把这里换回真实的
     * argv 构造即可（两种形态的写法已经在本文件的历史版本里验证过）。
     * 但现在不能让它「看起来能跑」——那会让用户对着一个必然超时的命令排查半天。
     */
    buildArgv() {
      throw new Error('zcode: ' + NO_CLI_REASON)
    },

    parseJson() { return null },

    buildResult(parsed, ctx) {
      const c = ctx || {}
      return {
        status: 'ZCODE_NO_CLI',
        text: '',
        sessionId: null,
        stderr: NO_CLI_REASON + (c.stderr ? '\n\n' + String(c.stderr) : ''),
        raw: parsed || null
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
        const lines = []
        const det = zcodeDetectClient(env)
        lines.push(det.found
          ? '已检测到 ZCode 桌面客户端: ' + det.path
          : '本机未检测到 ZCode 客户端。')
        lines.push('⚠ ' + NO_CLI_REASON)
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
          ok: false, ids: [], source: 'zcode',
          error: 'ZCode 没有命令行工具，因此也没有可读取的模型清单：它不提供命令行任务接口。'
        }
      }
    },

    mcp: { kind: 'none' }
  }, d)

  // 不 attach runner：ZCode 没有可执行路径，attach 一个 runner 只会让调用方
  // 以为它能跑。仍然建 engine，让状态面板能显示「无 CLI」而不是一片空白。
  descriptor.attach = function (hostOpts) {
    host = hostOpts || {}
    this.engine = createStatusEngine({ providerId: descriptor.id, publish: host && host.publish })
    return descriptor
  }
  descriptor.runToolLogic = function () {
    return { ok: false, status: 'ZCODE_NO_CLI', response: '', stderr: NO_CLI_REASON }
  }
  descriptor.continueToolLogic = function () {
    return { ok: false, status: 'ZCODE_NO_CLI', response: '', stderr: NO_CLI_REASON }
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
