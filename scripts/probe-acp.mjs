// scripts/probe-acp.mjs — ACP 握手探针（开发期工具，不进 npm 包）。
//
// 目的：在实现 ACP 传输层**之前**，先确认各 CLI 的 ACP 子进程实际怎么握手、
// 返回什么形状。凭猜测写 JSON-RPC 层是这类工作最常见的返工原因。
//
//   node scripts/probe-acp.mjs opencode
//   node scripts/probe-acp.mjs agy
//   node scripts/probe-acp.mjs --all
//
// 只做 initialize + 一次最小请求，然后杀掉子进程。不修改任何状态。
import { spawn } from 'node:child_process'

/**
 * 各 CLI 的 ACP 启动方式（来自实测 `--help`，2026-12-14）。
 *
 * opencode 的 bin 名容易搞错：provider 描述符里 `exeName` 是 **`opencode-cli`**
 * （V2 桌面版自带在 resources/ 下），而 PATH 上的 npm 包装可能叫 `opencode2`。
 * 两者都能起 ACP，但探针要跟 provider 保持一致，否则「探针通了、真跑不通」。
 */
const ACP_LAUNCH = {
  opencode: { bin: process.env.OPENCODE_BIN || 'opencode-cli', argv: ['acp'], fallbackBin: 'opencode2' },
  agy: { bin: 'agy', argv: ['acp'] },
  mimo: { bin: 'mimo', argv: ['acp'] },
  codebuddy: { bin: 'codebuddy', argv: ['--acp'] },
  qwen: { bin: 'qwen', argv: ['--acp'] }
}

function probe(name, timeoutMs = 8000) {
  const cfg = ACP_LAUNCH[name]
  if (!cfg) return Promise.resolve({ name, ok: false, error: 'unknown cli (known: ' + Object.keys(ACP_LAUNCH).join(', ') + ')' })

  return new Promise((resolve) => {
    const out = []
    const err = []
    let child
    let settled = false
    const done = (r) => { if (settled) return; settled = true; try { child && child.kill() } catch {} resolve(r) }

    try {
      child = spawn(cfg.bin, cfg.argv, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: process.platform === 'win32' })
    } catch (e) {
      return done({ name, ok: false, error: 'spawn failed: ' + (e && e.message) })
    }

    child.stdout.on('data', (b) => out.push(b.toString('utf8')))
    child.stderr.on('data', (b) => err.push(b.toString('utf8')))
    child.on('error', (e) => done({ name, ok: false, error: 'error: ' + (e && e.message) }))

    // ACP 的 initialize 形状：不同实现版本可能不同，先发最保守的一版。
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } }
    try { child.stdin.write(JSON.stringify(init) + '\n') } catch (e) { /* 忽略：有的 CLI 要先读后写 */ }

    setTimeout(() => {
      const stdout = out.join('')
      const stderr = err.join('')
      // 判断是否给出了 JSON-RPC 响应
      let reply = null
      for (const line of stdout.split(/\r?\n/)) {
        const t = line.trim()
        if (!t || t[0] !== '{') continue
        try { const j = JSON.parse(t); if (j.jsonrpc) { reply = j; break } } catch {}
      }
      done({
        name, ok: !!reply,
        reply,
        stdoutHead: stdout.slice(0, 600),
        stderrHead: stderr.slice(0, 600),
        error: reply ? null : 'no json-rpc reply within ' + timeoutMs + 'ms'
      })
    }, timeoutMs)
  })
}

const arg = process.argv[2] || '--all'
const names = arg === '--all' ? Object.keys(ACP_LAUNCH) : [arg]

for (const n of names) {
  const r = await probe(n)
  console.log('\n=== ' + n + ' : ' + (r.ok ? 'ACP OK' : 'NO ACP'))
  if (r.error) console.log('  error: ' + r.error)
  if (r.reply) console.log('  reply: ' + JSON.stringify(r.reply).slice(0, 400))
  if (r.stdoutHead) console.log('  stdout: ' + r.stdoutHead.replace(/\n/g, ' | ').slice(0, 300))
  if (r.stderrHead) console.log('  stderr: ' + r.stderrHead.replace(/\n/g, ' | ').slice(0, 300))
}
