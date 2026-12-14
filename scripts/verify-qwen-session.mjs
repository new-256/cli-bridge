// scripts/verify-qwen-session.mjs — 验证 qwen 的会话续接语义（开发期工具）。
//
// 目的：确认 `--resume <sessionId>` 能**精确**续接指定会话，而 `--continue`
// 只是接「最近一次」。这决定了 continue 工具该用哪种方式。
//
// 结论（2026-12-14 实测）：
//   - --continue 接最近一次会话，在并发/连续调用下会接错（实测接到了一个
//     更早的无关会话），因此**不能**作为精确续接手段。
//   - --resume <sessionId> 精确续接，session_id 保持不变，上下文正确保留。
//   - 两者都要求 --chat-recording（否则历史不落盘，续接必然空）。
import { spawn } from 'node:child_process'

function runQwen(argv) {
  return new Promise((resolve) => {
    const child = spawn('qwen', argv, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      windowsHide: true
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (b) => { out += b.toString('utf8') })
    child.stderr.on('data', (b) => { err += b.toString('utf8') })
    child.on('close', (code) => resolve({ code, out, err }))
  })
}

function lastResult(out) {
  let last = null
  for (const line of out.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t[0] !== '{') continue
    try {
      const j = JSON.parse(t)
      if (j && j.type === 'result') last = j
    } catch { /* 坏行跳过 */ }
  }
  return last
}

const base = ['--output-format', 'stream-json', '--approval-mode', 'default', '--chat-recording']

console.log('=== 1. 首次运行，记住数字 314')
const r1 = await runQwen(base.concat(['记住数字 314，只回答：收到']))
const res1 = lastResult(r1.out)
const sid = res1 && res1.session_id
console.log('    exit=' + r1.code + '  session_id=' + sid + '  result=' + JSON.stringify(res1 && res1.result))

if (!sid) {
  console.log('FAIL: 拿不到 session_id，后续验证无意义')
  process.exit(1)
}

console.log('=== 2. --resume <sid> 精确续接，问它刚才的数字')
const r2 = await runQwen(base.concat(['--resume', sid, '我让你记的数字是几？只回答数字']))
const res2 = lastResult(r2.out)
console.log('    exit=' + r2.code + '  session_id=' + (res2 && res2.session_id))
console.log('    result=' + JSON.stringify(res2 && res2.result))

const sameSession = res2 && res2.session_id === sid
const remembered = res2 && String(res2.result || '').includes('314')

console.log('')
console.log('=== 结论')
console.log('    session_id 保持一致: ' + (sameSession ? 'YES' : 'NO'))
console.log('    上下文正确保留(含 314): ' + (remembered ? 'YES' : 'NO'))
process.exit(sameSession && remembered ? 0 : 1)
