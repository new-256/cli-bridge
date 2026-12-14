// providers/registry.mjs — provider 注册表（keystone，Lead 单作者）。
//
// 静态导入 provider 描述符工厂；指示灯 host 半、统一 MCP 服务器、verify 都从这里
// 取数。描述符契约见 PROVIDER-CONTRACT.md §1。新增 provider = 加一行 import + 一项 defs。
//
// 单一 id 轴（契约 §3.1）：本数组是全局唯一 provider 清单来源，调度面板、四形态门禁、
// preset 声明、MCP 工具面、status 视图全部由此派生，禁止第二处硬编码 id 列表。
import defineAgy from './agy.mjs'
import defineClaude from './claude.mjs'
import defineCodebuddy from './codebuddy.mjs'
import defineCodex from './codex.mjs'
import defineMimo from './mimo.mjs'
import defineMinimax from './minimax.mjs'
import defineOpencode from './opencode.mjs'
// qwen 走 providers/_scaffold/provider-kit.mjs 声明式接入（118 行 vs 手写约 450 行）。
// 若框架证明可用，其余待移植 CLI 照此接入。
import defineQwen from './qwen.mjs'
// 补齐参照项目里尚未移植的 6 家（0.5.0）。全部走声明式脚手架。
// 本机可验证性：pi/dsh 可验证；zcode/qoder/cursor 未安装；trae 只有 GUI 无 headless。
import definePi from './pi.mjs'
import defineDsh from './dsh.mjs'
import defineZcode from './zcode.mjs'
import defineQoder from './qoder.mjs'
import defineCursor from './cursor.mjs'
import defineTrae from './trae.mjs'
// 0.7.0：接入 ACP 官方目录里优先级最高的三家（都是官方 npm 包 + 官方 ACP）。
import defineGemini from './gemini.mjs'
import defineKimi from './kimi.mjs'
import defineCopilot from './copilot.mjs'
// 模块命名空间：用于把各家导出的 `resolve*` 辅助函数（可执行文件解析等）
// 挂到描述符上，供面板的版本探测使用。见 createProvider 里的说明。
import * as dshMod from './dsh.mjs'
import * as piMod from './pi.mjs'
import * as opencodeMod from './opencode.mjs'
import * as qoderMod from './qoder.mjs'
import * as cursorMod from './cursor.mjs'
// ACP 传输声明（adapter 层）：只读数据，不执行任何 CLI；旧 provider 行为零改动。
import { ACP_PROTOCOL, getAcpAdapter } from './acp/adapter.mjs'
import { EXEC_PROTOCOL } from './acp/routing.mjs'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 稳定顺序（家级灯渲染顺序 = 此顺序；新增项一律追加在末尾，不重排既有顺序）。 */
export const PROVIDER_IDS = ['agy', 'codebuddy', 'mimo', 'opencode', 'claude', 'codex', 'minimax', 'qwen', 'pi', 'dsh', 'zcode', 'qoder', 'cursor', 'trae', 'gemini', 'kimi', 'copilot']

/**
 * provider id → `preset/<dir>/` 目录名（**单一来源**）。
 *
 * 目录名 ≠ presetId：agy 的 presetId 是 'cordis-agy' 但目录是 'agy-first'，
 * mimo 同理（旧包历史遗留）；新 provider 两者相同（'<id>-first'）。
 *
 * 这份映射原先在 build.mjs / preset-declarations.mjs / verify.mjs 里各硬编码一份，
 * 新增 provider 漏改任一处就会出现「产物静默不生成」或「plugin-list missing」这类
 * 误导性报错（claude/codex 接入时实际踩到）。集中在此后，加第 N 家 provider 时
 * 只需改本文件 + 交付描述符，与契约 §3.1 的单一 id 轴一致。
 */
export const PRESET_DIRS = {
  agy: 'agy-first',
  codebuddy: 'codebuddy-first',
  mimo: 'mimo-first',
  opencode: 'opencode-first',
  claude: 'claude-first',
  codex: 'codex-first',
  minimax: 'minimax-first',
  qwen: 'qwen-first',
  pi: 'pi-first',
  dsh: 'dsh-first',
  zcode: 'zcode-first',
  qoder: 'qoder-first',
  cursor: 'cursor-first',
  trae: 'trae-first',
  gemini: 'gemini-first',
  kimi: 'kimi-first',
  copilot: 'copilot-first'
}

const defs = {
  agy: defineAgy,
  claude: defineClaude,
  codebuddy: defineCodebuddy,
  codex: defineCodex,
  mimo: defineMimo,
  minimax: defineMinimax,
  opencode: defineOpencode,
  qwen: defineQwen,
  pi: definePi,
  dsh: defineDsh,
  zcode: defineZcode,
  qoder: defineQoder,
    cursor: defineCursor,
    trae: defineTrae,
    gemini: defineGemini,
    kimi: defineKimi,
    copilot: defineCopilot
  }

  /** 模块命名空间（只有需要额外辅助函数的 provider 才登记）。 */
  const mods = {
    dsh: dshMod,
    pi: piMod,
    opencode: opencodeMod,
    qoder: qoderMod,
    cursor: cursorMod
  }

/**
 * 构造某 provider 的描述符实例。
 * @param {string} id PROVIDER_IDS 之一。
 * @param {object} [deps] 宿主形态注入（{ env, process, nodeFs, nodeChild, nodePath, log }）。
 * @returns descriptor（见 PROVIDER-CONTRACT.md §1）
 */
  export function createProvider(id, deps) {
    const factory = defs[id]
    if (!factory) throw new Error('cli-bridge: unknown provider ' + JSON.stringify(id))
    const descriptor = factory(deps || {})
    // 新能力用可选字段挂载：既有 28 字段一个不动，旧调用方零感知。
    //
    // ⚠ transports 必须**单一真相**：providerTransports(id) 按 ACP_ADAPTERS 生成，
    // 那是实测能力的唯一来源。provider 文件里手写的那份只用来表达
    // 「这家声明了 acp」，字段细节一律以 providerTransports 为准 ——
    // 否则手写版缺 bin/adapter/source/capabilities，面板就看不到适配器信息（实测踩到：
    // 给 8 家手写 transports 后，它们的 acp 只有 3 个字段，而自动补全的有 8 个）。
    if (descriptor && !Object.isFrozen(descriptor)) {
      const declared = descriptor.transports
      const authoritative = providerTransports(id)
      // provider 声明了 acp 但 ACP_ADAPTERS 没登记 → 响亮失败，不静默降级
      if (declared && declared.acp && !authoritative.acp) {
        throw new Error('cli-bridge: provider "' + id + '" declared transports.acp but has no ACP_ADAPTERS entry')
      }
      // exec 若 provider 明确写了 none（不可用），保留该语义
      if (declared && declared.exec && declared.exec.protocol === 'none') {
        authoritative.exec = { protocol: 'none' }
      }
      descriptor.transports = authoritative
    }
    // 可执行文件解析器挂到描述符上。
    //
    // 各家把 `<id>ResolveExePrefix` 导出在**模块层**（不在描述符上），
    // 而版本探测需要它才能处理 dsh 这种「只有 bin.js、没有全局命令」的形态。
    // 这里按命名约定把它们搬上来，调用方（面板版本路由）不必知道模块内部结构。
    if (descriptor && !Object.isFrozen(descriptor)) {
      const resolverName = id + 'ResolveExePrefix'
      if (typeof descriptor[resolverName] !== 'function' && mods[id] && typeof mods[id][resolverName] === 'function') {
        try { descriptor[resolverName] = mods[id][resolverName] } catch (e) { /* 冻结：跳过 */ }
      }
    }
    return descriptor
  }

/** 轻量元信息（不构造描述符也能拿到，用于路由/展示层预建骨架）。 */
export function providerMeta(id) {
  const d = createProvider(id, { env: {} })
  return { id: d.id, label: d.label, presetId: d.presetId, defaultBackend: d.defaultBackend || null }
}

/**
 * 迁移期的 transports 声明（ARCHITECTURE-LAYERS.md §3.2 / §5.3）。
 * 未声明 ACP 的 provider 只有 exec —— 选路层据此显式给出「不支持 ACP」原因。
 */
  export function providerTransports(id) {
    const out = { exec: { protocol: EXEC_PROTOCOL } }
    const a = getAcpAdapter(id)
    // verified 是「这条声明经真实握手验证」的证据日期（来自实测表，不是当前时间）。
    //
    // ⚠ 必须透传 bin / adapter / source —— 适配器型（claude / codex / pi）的
    // argv 为空，可执行文件本身就是适配器。只给 argv 会让调用方不知道该 spawn 什么
    // （实测：providerTransports('codex').acp.bin 曾是 undefined）。
    if (a) {
      out.acp = { protocol: ACP_PROTOCOL, argv: a.argv.slice() }
      if (a.bin) out.acp.bin = a.bin
      if (a.binEnv) out.acp.binEnv = a.binEnv
      if (a.adapter) out.acp.adapter = a.adapter
      // 有 verified 日期才算「已握手」；没有就如实标 docs 依据
      if (a.verified) {
        out.acp.verified = a.verified
        out.acp.source = 'verified'
      } else {
        out.acp.verified = null
        out.acp.source = 'docs'
      }
      if (a.capabilities) out.acp.capabilities = a.capabilities
    }
    return out
  }

/**
 * 双形态探测：providers/<id>/dsh.mjs 存在 → 'dual'（adapter + dsh 双文件），
 * 否则 → 'single'（providers/<id>.mjs 单文件）。
 * 只做文件存在性判定，**不加载模块**，因此迁移期任何一家都不会因探测而改变行为。
 * exists 可注入，便于测试用假文件系统覆盖两种形态。
 */
export function providerShape(id, exists = existsSync) {
  return exists(join(HERE, String(id), 'dsh.mjs')) ? 'dual' : 'single'
}

/**
 * 同时支持两种形态的异步工厂：
 *   dual  → 动态 import ./<id>/dsh.mjs（迁移完成后的新形态）
 *   single → 沿用上面的同步 defs（当前七家全部走这条，行为逐字不变）
 * 同步 createProvider 保持不变，既有八个调用点零改动。
 */
export async function createProviderAsync(id, deps, load, shape = providerShape(id)) {
  if (shape !== 'dual') return createProvider(id, deps)
  const specifier = './' + String(id) + '/dsh.mjs'
  const mod = load ? await load(specifier) : await import(specifier)
  const factory = mod && (mod.default || mod.createProvider)
  if (typeof factory !== 'function') {
    throw new Error('cli-bridge: dual-form provider ' + id + ' exports no default factory')
  }
  return factory((deps || {}), { createAdapterFrom: specifier })
}
