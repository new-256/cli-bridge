// preset/minimax-first/cli-bridge.mjs — minimax-first preset 的桥接插件（preset 宿主形态）。
//
// PROVIDER-CONTRACT.md §5：本模块只做「宿主接线」——构造描述符、attach、注册三工具
// （+ minimax_models）、心跳/事件发布、minimax:policy 提示词段。全部执行/状态语义在
// providers/minimax.mjs + core/bridge-kit.mjs。
//
// preset id 'minimax-first' 由 plugin-list.mjs 单源声明。
//
// 本模块是宿主进程内真 ESM：可 import node: 内建与包内相对路径；禁止 import
// @deepseek-ai/*（解析根够不到 harness 包，历史论证 —— 契约 §8）。
import { existsSync } from 'node:fs'

import defineProvider, { minimaxResolveExePrefix, minimaxExeCandidates } from '../../providers/minimax.mjs'
import { renderResult, renderStatus } from '../../core/bridge-kit.mjs'
import { isBridgeEnabled } from '../../core/scheduling.mjs'
import { PROVIDER_IDS } from '../../providers/registry.mjs'

export const name = 'cli-bridge-minimax'
export const inject = ['tools', 'subprocess', 'systemPrompt', 'timer']

const OUTPUT_SCHEMA = { type: 'object', additionalProperties: true }

export function apply(ctx) {
  // 调度门禁（0.2.0）：用户在设置面板关掉 minimax → 本形态不注册任何工具/政策段/心跳。
  // 每次会话装配时现读文件（改设置下次会话即生效，无需重启宿主）；fail-open。
  if (!isBridgeEnabled('minimax', PROVIDER_IDS)) return
  const subprocess = ctx.subprocess
  const sandboxPolicy = ctx.get('sandboxPolicy')

  const provider = defineProvider({ process, env: process.env })

  // 状态快照 → 家级灯（keystone 听 'minimax/status'，事件是 app 级广播）。
  function publish(snapshot) {
    try { ctx.emit('minimax/status', { snapshot }) } catch (e) { /* ignore */ }
  }

  // cwd 兜底：显式 cwd 参数 > env MINIMAX_BRIDGE_CWD > 沙箱 workspaceRoot > process.cwd()。
  function getCwdFallback() {
    if (process.env.MINIMAX_BRIDGE_CWD) return String(process.env.MINIMAX_BRIDGE_CWD)
    if (sandboxPolicy && typeof sandboxPolicy.workspaceRoot === 'string' && sandboxPolicy.workspaceRoot) return sandboxPolicy.workspaceRoot
    return process.cwd()
  }

  // exe 解析优先级：面板 binPath（getSettings）> MINIMAX_BIN / MCODE_BIN > 已知安装点 > PATH。
  // .js/.mjs 目标经 process.execPath 包装（返回数组前缀，buildArgv 接受）。
  // ⚠️ npm 全局前缀在本机被指向 backend\.npm-prefix（非 %APPDATA%\npm），
  // providers/minimax-cli.mjs 的候选表已覆盖这两种落点。
  const binPathSetting = (() => {
    try {
      const s = ctx.get && ctx.get('cliBridgeSettings')
      const v = s && s.minimax ? s.minimax.binPath : ''
      return typeof v === 'string' ? v : ''
    } catch (e) { return '' }
  })()
  const candidates = minimaxResolveExePrefix(process.env, binPathSetting)

  async function resolveExe(backend, signal) {
    for (const c of candidates) {
      if (!c) continue
      if (/\.(mjs|cjs|js)$/i.test(c)) return [process.execPath, c]
      try { if (existsSync(c)) return c } catch (e) { /* 继续下一个候选 */ }
    }
    // Windows 上 npm 的 mcode 是 .cmd（CreateProcess 不解析它）；这里回落到裸名让
    // 宿主 subprocess 去解析（它有 shell 兜底），失败会明确报 MINIMAX_UNAVAILABLE。
    return await subprocess.resolveExecutable('mcode', undefined, signal)
  }

  provider.attach({ ctx, subprocess, resolveExe, getCwdFallback, publish })

  // 宣告 minimax 优先模式：家级灯据此决定常驻显示（presetActive）。挂载即宣告 +
  // 每 30s 心跳续租（TTL 75s，契约 §2）。
  function announceMode() {
    try {
      const sid = (ctx.session && ctx.session.id) || ctx.sessionId || null
      ctx.emit('minimax/mode', sid ? { active: true, sessionId: sid } : { active: true })
    } catch (e) { /* ignore */ }
  }
  announceMode()
  try { const t = ctx.setInterval ? ctx.setInterval(announceMode, 30000) : null; if (t && ctx.effect) ctx.effect(() => () => { try { t() } catch (e) {} }) } catch (e) {}

  // ── 工具注册（执行进描述符三逻辑 + extraTools）──────────────────────────────
  ctx.effect(() => ctx.tools.register({
    name: provider.tools.run.name,
    description: provider.tools.run.description,
    parameters: provider.tools.run.inputSchema,
    output: { schema: OUTPUT_SCHEMA, render: (args, value) => renderResult(value, provider) },
    execute: (args, exec) => provider.runToolLogic(args, exec)
  }))
  ctx.effect(() => ctx.tools.register({
    name: provider.tools.continue.name,
    description: provider.tools.continue.description,
    parameters: provider.tools.continue.inputSchema,
    output: { schema: OUTPUT_SCHEMA, render: (args, value) => renderResult(value, provider) },
    execute: (args, exec) => provider.continueToolLogic(args, exec)
  }))
  ctx.effect(() => ctx.tools.register({
    name: provider.tools.status.name,
    description: provider.tools.status.description,
    parameters: provider.tools.status.inputSchema,
    output: { schema: OUTPUT_SCHEMA, render: (args, value) => renderStatus(value, provider) },
    execute: (args) => provider.statusToolLogic(args)
  }))
  for (const et of provider.extraTools || []) {
    ctx.effect(() => ctx.tools.register({
      name: et.name,
      description: et.description,
      parameters: et.inputSchema,
      output: { schema: OUTPUT_SCHEMA, render: et.render || ((args, value) => renderResult(value, provider)) },
      execute: (args, exec) => et.logic(args, exec)
    }))
  }

  // policy 段（新 provider 无旧文案可 verbatim 继承；按实测 CLI 能力撰写）。
  const policyText = [
    'minimax-first execution policy (local MiniMax Code CLI bridge).',
    '',
    'Local agent CLI "mcode" (MiniMax Code) handles coding tasks under full DSH control. Every dispatch is `mcode exec --output-format json` with an explicit --permission policy, so it never blocks on a prompt. mcode returns one ExecResult JSON whose `status` field (succeeded/failed/timeout/cancelled/limit_exceeded) is authoritative alongside the process exit code — the bridge checks both.',
    '',
    'Decision table for tool selection:',
    '- Single read/glob/grep or short (<30s) command -> Native tools.',
    '- Implementing, editing, refactoring, debugging, builds, multi-file investigation -> minimax_run.',
    '- Follow-ups on the same topic -> minimax_continue (with latest=true or sessionId; mcode preserves session context).',
    '- Final build/test verification of mcode output -> Native tools.',
    '',
    'Context protocol (one topic = one mcode session):',
    '- First dispatch on a topic: provide the task with a compact CONTEXT preamble (point to paths, do not paste file contents):',
    '  CONTEXT: 2-6 lines — goal; repo root; key paths; decisions/constraints; current state.',
    '  TASK: the complete instruction.',
    '- Follow-ups: call minimax_continue and state only what is new.',
    '- Use promptMode="coding" for repo work (mcode default is the terminal/tui instruction set, which is less code-focused).',
    '',
    'Permissions & limits:',
    '- permission defaults to full (unattended: tools auto-approved, which matches the other six providers). "smart" lets mcode decide, "off" denies tools. "ask" is rejected by the CLI in headless mode, so it is not offered.',
    '- timeoutSec is passed to mcode as --timeout AND enforced by a hard guard; on timeout the result is HUNG_TIMEOUT, not a failure to retry. Raise timeoutSec (max 3600) for long builds.',
    '',
    'Execution & Fallback protocol:',
    '- On rate-limit/quota/auth failure a confirmation dialog opens; if the result has fallback=true (status FALLBACK_TO_DSH), the user chose DSH-local: finish with native tools and NEVER call minimax again for this task.',
    '- Never loop minimax calls; never ask mcode to call back into DSH.',
    '',
    'Models & credentials:',
    '- Run minimax_models to see the ids mcode actually has configured (mcode has no `models` subcommand; the list comes from `mcode provider list --json`, which reports every provider, not just the active one).',
    '- Omit model unless you have a reason: mcode then uses the CLI Bridge settings default, or its own configured model. "model#variant" selects a variant.',
    '- Credentials belong to mcode: on auth failures tell the user to run `mcode login` (add --region global for international accounts); do not retry in a loop.',
    '- Backup models are a MANUAL list only: if a run fails for model reasons, pick one from the settings panel explicitly. The bridge never switches models automatically.'
  ].join('\n')

  ctx.effect(() => ctx.systemPrompt.section({
    name: 'minimax:policy',
    order: (typeof ctx.systemPrompt.getSectionOrder === 'function' ? ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT') : 2800) + 10,
    text: policyText
  }))
}
