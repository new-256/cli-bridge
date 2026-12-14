// scripts/verify-acp-live.mjs — 用真实 CLI 验证 ACP 传输层（开发期工具，不进 npm 包）。
//
// 与 tests/acp/ 的分工：
//   - tests/acp/      用假子进程测协议逻辑，不需要装任何 CLI（CI 可跑）
//   - 本脚本          真起子进程、真握手，证明「实现」与「真实对端」能对上话
//
// 权威定义来自 providers/acp/adapter.mjs（五家的 bin / argv / 实测能力），
// 本脚本**不自己维护第二份**，避免两边漂移。
//
//   node scripts/verify-acp-live.mjs            # 全部
//   node scripts/verify-acp-live.mjs qwen       # 单家
import { spawn } from 'node:child_process'
import { createAcpTransport, resolveAcpSpawn } from '../core/acp-transport.mjs'
import { ACP_ADAPTERS } from '../providers/acp/adapter.mjs'

/**
 * 把 node:child_process 包装成 core 期望的 deps 形态。
 *
 * Windows 关键点：codebuddy / qwen 在 PATH 上是 .cmd 包装，裸 spawn 会 ENOENT。
 * core 的 resolveAcpSpawn 已经处理了「垫片 → 入口 JS」的解析；这里只在
 * 它判定需要 shell 时给 spawn 加 shell 选项。
 */
function makeDeps() {
  return {
    env: process.env,
    // resolveAcpSpawn 依赖这两个来判定 Windows 垫片处理路径；
    // 不传会让它拿不到平台信息、进而走错分支。
    platform: process.platform,
    nodeExe: process.execPath,
    // createAcpTransport 的契约是 spawn(command, args, spawnOpts)，
    // 且 spawnOpts 里已由 resolveAcpSpawn 填好 shell/windowsHide —— 原样透传即可。
    spawn(command, args, spawnOpts) {
      return spawn(command, args, spawnOpts)
    }
  }
}

const arg = process.argv[2]
const ids = arg ? [arg] : Object.keys(ACP_ADAPTERS)

let allOk = true
for (const id of ids) {
  const spec = ACP_ADAPTERS[id]
  if (!spec) {
    console.log('=== ' + id + ' : unknown (known: ' + Object.keys(ACP_ADAPTERS).join(', ') + ')')
    allOk = false
    continue
  }

  let transport
  try {
    // createAcpTransport 内部会调 resolveAcpSpawn，所以这里传**原始 spec**（bin + argv），
    // 不要预先解析 —— 否则它会把已解析的 argv 当 bin，报「缺少 bin」。
    const deps = makeDeps()
    // 传 binEnv，让 OPENCODE_BIN 这类环境变量覆盖生效（否则 opencode 找不到）。
    const resolved = resolveAcpSpawn({ bin: spec.bin, binEnv: spec.binEnv, argv: spec.argv }, deps)
    transport = createAcpTransport(
      { bin: spec.bin, binEnv: spec.binEnv, argv: spec.argv, cwd: process.cwd() },
      deps
    )

    const caps = await transport.initialize({})
    const ac = (caps && caps.agentCapabilities) || {}
    const sess = ac.sessionCapabilities ? Object.keys(ac.sessionCapabilities) : []
    const prompt = ac.promptCapabilities ? Object.keys(ac.promptCapabilities) : []

    console.log('=== ' + id + ' : ACP OK')
    console.log('    argv            = ' + JSON.stringify([resolved.command].concat(resolved.args)) + '  (via=' + resolved.via + ')')
    console.log('    protocolVersion = ' + caps.protocolVersion)
    console.log('    loadSession     = ' + ac.loadSession)
    console.log('    session         = [' + sess.join(', ') + ']')
    console.log('    prompt          = [' + prompt.join(', ') + ']')

    // 与 adapter 声明的能力对账：不一致就响亮报错（防止声明漂移）
    const declared = spec.capabilities || {}
    const declaredSess = Array.isArray(declared.sessionCapabilities) ? declared.sessionCapabilities : null
    if (declaredSess) {
      const a = declaredSess.slice().sort().join(',')
      const b = sess.slice().sort().join(',')
      if (a !== b) {
        console.log('    ⚠ 能力漂移：adapter 声明 [' + a + ']，实测 [' + b + ']')
        console.log('      → 请更新 providers/acp/adapter.mjs')
        allOk = false
      }
    }
  } catch (e) {
    console.log('=== ' + id + ' : FAIL — ' + (e && e.message))
    allOk = false
  } finally {
    if (transport && typeof transport.close === 'function') {
      try { await transport.close() } catch { /* ignore */ }
    }
  }
}

process.exit(allOk ? 0 : 1)
