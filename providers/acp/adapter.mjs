// providers/acp/adapter.mjs — adapter 层的 ACP 传输声明（ARCHITECTURE-LAYERS.md §1 / §3）。
//
// 这一层只回答两件事：
//   1. 这家 CLI 怎么把 ACP 子进程跑起来（bin + argv + env 覆盖）；
//   2. 握手实测上报了哪些能力（**不是**文档推断，不是五家齐平的假设）。
//
// 不含任何 DSH / harness 概念：没有 tool 定义、没有 preset、没有 settings schema。
// 能力数据来源：2026-12-14 本机 `node scripts/probe-acp.mjs --all` 的真实 initialize 响应。
// 空数组 = 实测没有该能力，上层必须如实使用，不得脑补或静默套用别家能力。

export const ACP_PROTOCOL = 'acp-json-rpc'

/**
 * 五家已实测握手成功的 ACP 启动配置与能力。
 *
 * ⚠️ opencode 的 bin 是 V2 桌面版 `opencode-cli`（provider 描述符的 exeName），
 * PATH 上的 npm 包装 `opencode2` 是 fallback；探针两者都验证过。
 * ⚠️ codebuddy / qwen 用 `--acp`（长旗），其余三家用 `acp` 子命令。
 */
export const ACP_ADAPTERS = Object.freeze({
  opencode: {
    bin: 'opencode-cli',
    binEnv: 'OPENCODE_BIN',
    fallbackBin: 'opencode2',
    argv: ['acp'],
    verified: '2026-12-14',
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze(['list', 'resume', 'fork', 'delete', 'close', 'additionalDirectories']),
      promptCapabilities: Object.freeze(['embeddedContext', 'image'])
    })
  },
  agy: {
    bin: 'agy',
    binEnv: null,
    fallbackBin: null,
    argv: ['acp'],
    verified: '2026-12-14',
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze(['resume', 'close', 'load', 'list', 'additionalDirectories', 'fork']),
      promptCapabilities: Object.freeze(['image', 'audio', 'embeddedContext'])
    })
  },
  mimo: {
    bin: 'mimo',
    binEnv: null,
    fallbackBin: null,
    argv: ['acp'],
    verified: '2026-12-14',
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze(['fork', 'list', 'resume']),
      promptCapabilities: Object.freeze(['embeddedContext', 'image'])
    })
  },
  codebuddy: {
    bin: 'codebuddy',
    binEnv: null,
    fallbackBin: null,
    argv: ['--acp'],
    verified: '2026-12-14',
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze([]),
      promptCapabilities: Object.freeze(['image', 'embeddedContext'])
    })
  },
  qwen: {
      bin: 'qwen',
      binEnv: null,
      fallbackBin: null,
      argv: ['--acp'],
    verified: '2026-12-14',
      capabilities: Object.freeze({
        loadSession: true,
        // 2026-12-14 用 scripts/verify-acp-live.mjs 真实握手复测：
        //   via=shim-to-node（qwen 是 .cmd 垫片 → 解析到 cli-entry.js 由 node 启动）
        //   sessionCapabilities = [list, resume]        ← 早前误记为 []（当时没走垫片）
        //   promptCapabilities  = [image, audio, embeddedContext]  ← 补上 embeddedContext
        sessionCapabilities: Object.freeze(['list', 'resume']),
        promptCapabilities: Object.freeze(['image', 'audio', 'embeddedContext'])
      })
    },
  kimi: {
    bin: 'kimi',
    binEnv: 'KIMI_BIN',
    fallbackBin: null,
    argv: ['acp'],
    verified: '2026-12-15',
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze(['list']),
      promptCapabilities: Object.freeze(['image'])
    })
  },
  copilot: {
    bin: 'copilot',
    binEnv: 'COPILOT_BIN',
    fallbackBin: null,
    argv: ['--acp', '--stdio'],
    verified: '2026-12-15',
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze([]),
      promptCapabilities: Object.freeze([])
    })
  },
  cursor: {
    bin: 'cursor-agent',
    binEnv: 'CURSOR_BIN',
    fallbackBin: null,
    argv: ['--acp'],
    verified: null,
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze([]),
      promptCapabilities: Object.freeze([])
    })
  },
  qoder: {
    bin: 'qodercli',
    binEnv: 'QODER_BIN',
    fallbackBin: null,
    argv: ['--acp'],
    verified: null,
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze([]),
      promptCapabilities: Object.freeze([])
    })
  },
  gemini: {
    bin: 'gemini',
    binEnv: 'GEMINI_BIN',
    fallbackBin: null,
    argv: ['--acp'],
    // 2026-12-15 实测握手通过（认证完成后 ACP 正常响应）。
    // 注意：首次使用需交互认证，未认证时 --acp 不响应 initialize —— 这不算「不支持 ACP」，
    // 是前置条件未满足。
    verified: '2026-12-15',
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze([]),
      promptCapabilities: Object.freeze([])
    })
  },
  claude: {
    bin: 'claude-agent-acp',
    binEnv: 'CLAUDE_AGENT_ACP_BIN',
    fallbackBin: null,
    argv: [],
    adapter: '@zed-industries/claude-agent-acp',
    verified: '2026-12-15',
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze(['fork', 'list', 'resume', 'close']),
      promptCapabilities: Object.freeze(['image', 'embeddedContext'])
    })
  },
  codex: {
    bin: 'codex-acp',
    binEnv: 'CODEX_ACP_BIN',
    fallbackBin: null,
    argv: [],
    adapter: '@agentclientprotocol/codex-acp',
    verified: '2026-12-15',
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze(['resume', 'list', 'close', 'delete', 'fork', 'options', 'title', 'additionalDirectories', 'systemPrompt']),
      promptCapabilities: Object.freeze(['embeddedContext', 'image'])
    })
  },
  pi: {
    bin: 'pi-acp',
    binEnv: 'PI_ACP_BIN',
    fallbackBin: null,
    argv: [],
    adapter: 'pi-acp',
    verified: '2026-12-15',
    capabilities: Object.freeze({
      loadSession: true,
      sessionCapabilities: Object.freeze(['list', 'close', 'delete']),
      promptCapabilities: Object.freeze(['image', 'audio', 'embeddedContext'])
    })
  }
})

/** 已声明 ACP 的 id（含尚未进 PROVIDER_IDS 的 qwen —— 实测过就如实声明）。 */
export const ACP_CAPABLE_IDS = Object.freeze(Object.keys(ACP_ADAPTERS))

/**
 * **已跑过真实 ACP 握手**的 provider（verified 有日期）。
 *
 * 与 ACP_CAPABLE_IDS 的区别：
 *   ACP_CAPABLE_IDS  —— 声明了 ACP 的所有家（含依据官方目录、尚未握手的）
 *   ACP_VERIFIED_IDS —— 只在真机上 initialize 成功过的
 *
 * 为什么必须分开：把「照文档写的」和「实测过的」混成一个列表，
 * 任何基于它的判断（比如「这家肯定能用 ACP」）都会变成猜测。
 */
export const ACP_VERIFIED_IDS = Object.freeze(
  Object.keys(ACP_ADAPTERS).filter((id) => !!ACP_ADAPTERS[id].verified)
)

/** 声明了 ACP 但**尚未握手验证**的（依据官方目录 / 厂商文档）。 */
export const ACP_UNVERIFIED_IDS = Object.freeze(
  Object.keys(ACP_ADAPTERS).filter((id) => !ACP_ADAPTERS[id].verified)
)

/** 取 adapter 声明；未声明返回 null（调用方据此显式回落 exec，不许猜）。 */
export function getAcpAdapter(id) {
  return Object.prototype.hasOwnProperty.call(ACP_ADAPTERS, id) ? ACP_ADAPTERS[id] : null
}

/**
 * 构造 ACP 启动 spec（交给 core/acp-transport.mjs 的 createAcpTransport）。
 * env 覆盖优先级：声明里的 binEnv（如 OPENCODE_BIN）> 默认 bin；fallbackBin 只在
 * 启动探测失败时由调用方显式尝试，不在声明层偷偷换（选路要可诊断）。
 */
export function acpLaunchSpec(id, opts) {
  const a = getAcpAdapter(id)
  if (!a) return null
  const o = opts || {}
  const env = o.env || {}
  const overridden = a.binEnv ? String(env[a.binEnv] || '').trim() : ''
  return {
    id,
    bin: overridden || a.bin,
    argv: a.argv.slice(),
    protocol: ACP_PROTOCOL,
    fallbackBin: a.fallbackBin,
    binEnv: a.binEnv
  }
}

/** 能力快照（副本，防止调用方改坏全局声明）。 */
export function acpCapabilities(id) {
  const a = getAcpAdapter(id)
  if (!a) return null
  const c = a.capabilities
  return {
    loadSession: c.loadSession,
    sessionCapabilities: c.sessionCapabilities.slice(),
    promptCapabilities: c.promptCapabilities.slice()
  }
}
