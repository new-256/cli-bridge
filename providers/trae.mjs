// providers/trae.mjs — Trae（Trae CN / Trae）CLI。
//
// ⚠ 这是一个**特殊 provider**：Trae 是 GUI 应用，没有 headless 模式。
//
// 事实依据：
//   1. 参照项目 Invoke-AdditionalProvider.ps1 L216-227 的候选表全是 GUI 可执行文件
//      （Trae CN.exe / Trae.exe），**没有任何 headless 调用参数**。
//   2. 本机实测（2026-12-14）：%LOCALAPPDATA%\Programs\Trae CN\Trae CN.exe 存在，
//      但它是 Electron GUI，命令行调用只会启动窗口，不会返回任务结果。
//   3. 参照项目自身也没有给出 trae 的 argv 构造（其它五家都有，唯独 trae 没有）。
//
// 因此本 provider **故意不实现 run 路径**：buildArgv 直接抛错，run 返回
// TRAE_NO_HEADLESS 并说明原因。这符合仓库红线「失败要响亮，不写静默降级」——
// 伪造一个「看起来能跑、实际启动一个 GUI 窗口然后超时」的实现，比不做更糟。
//
// 它仍然注册到面板与调度表，因为「能探测到 Trae 已安装」本身是有用的信息，
// 用户也需要看到「这家被支持到什么程度」。
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine } from '../core/bridge-kit.mjs'

/** Trae 的 GUI 可执行文件候选（参照项目 L216-227）。 */
export function traeExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.TRAE_BIN)
  const local = String(e.LOCALAPPDATA || '')
  if (local) {
    push(joinPath(local, 'Programs', 'Trae CN', 'Trae CN.exe'))
    push(joinPath(local, 'Programs', 'Trae', 'Trae.exe'))
    push(joinPath(local, 'Programs', 'Trae CN', 'bin', 'trae.cmd'))
  }
  push('trae-cn')
  return out
}

/** 探测 Trae 是否已安装（GUI 存在即算装）。 */
export function traeDetect(env) {
  for (const c of traeExeCandidates(env)) {
    if (!c || c === 'trae-cn') continue
    try { if (existsSync(c)) return { found: true, path: c } } catch { /* 继续 */ }
  }
  return { found: false, path: null }
}

/** 无 headless 的统一说明文案（诊断与 run 结果共用，避免两处说法不一致）。 */
const NO_HEADLESS_REASON =
  'Trae 是 GUI 应用，没有 headless 模式：命令行调用只会启动窗口，不会返回任务结果。' +
  '因此本桥不提供 trae_run 的实际执行能力（不伪造一个「启动窗口然后超时」的实现）。' +
  '若你需要用 Trae 的模型能力，请改用它提供的 API，或使用本插件里其它 CLI。'

export default function defineTrae(deps) {
  const d = deps || {}
  const env = d.env || {}
  let host = {}

  const descriptor = defineProvider({
    id: 'trae',
    label: 'TRAE',
    presetId: 'cli-bridge-first',
    exeName: 'trae-cn',
    binEnvVars: ['TRAE_BIN'],
    defaultMode: 'auto',
    unavailableStatus: 'TRAE_NO_HEADLESS',
    transports: { exec: { protocol: 'none' } },

    // buildArgv 必须抛错：不是「暂时没实现」，而是「这个 CLI 根本没有这种用法」。
    // 抛错会让 runner 把结果标成失败并带上原因，而不是静默跑一个空命令。
    buildArgv() {
      throw new Error('trae: ' + NO_HEADLESS_REASON)
    },

    parseJson() { return null },

    buildResult(parsed, ctx) {
      const c = ctx || {}
      return {
        status: 'TRAE_NO_HEADLESS',
        text: '',
        sessionId: null,
        stderr: NO_HEADLESS_REASON + (c.stderr ? '\n\n' + String(c.stderr) : ''),
        raw: parsed || null
      }
    },

    settings: {
      // Trae 没有任何可配置项：它不能跑任务，所以没有模型/bin 路径可填。
      // 空 keys + 空 fields 是**有意**的，settings-consistency 闸门对空集放行。
      keys: [],
      defaults: () => ({}),
      normalize() { return {} },
      meta: () => ({ titleSuffix: 'Trae', fields: [] }),
      diagnose() {
        const det = traeDetect(env)
        const lines = []
        lines.push(det.found
          ? '已检测到 Trae（GUI）: ' + det.path
          : '本机未检测到 Trae。')
        lines.push('⚠ ' + NO_HEADLESS_REASON)
        return lines.join('\n')
      },
      refreshModels() {
        return {
          ok: false, ids: [], source: 'trae',
          error: 'Trae 没有 headless 模式，也没有可读取的模型清单：它不提供命令行任务接口。'
        }
      }
    },

    mcp: { kind: 'none' }
  }, d)

  // 不 attach runner：没有可执行路径，attach 一个 runner 只会让调用方以为能跑。
  descriptor.attach = function (hostOpts) {
    host = hostOpts || {}
    // 仍然建 engine，让状态面板能显示「无 headless」而不是一片空白。
    this.engine = createStatusEngine({ providerId: descriptor.id, publish: host && host.publish })
    return descriptor
  }
  // 三工具逻辑：run/continue 直接返回不可用结果；status 返回引擎快照。
  descriptor.runToolLogic = function () {
    return { ok: false, status: 'TRAE_NO_HEADLESS', response: '', stderr: NO_HEADLESS_REASON }
  }
  descriptor.continueToolLogic = function () {
    return { ok: false, status: 'TRAE_NO_HEADLESS', response: '', stderr: NO_HEADLESS_REASON }
  }
  descriptor.statusToolLogic = function () {
    return this.engine ? this.engine.statusSnapshot() : { projects: [], sessions: {} }
  }
  descriptor.hostOptions = () => host

  return descriptor
}
