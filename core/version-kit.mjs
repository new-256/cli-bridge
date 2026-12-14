// core/version-kit.mjs — 探测各 CLI 的本地版本与最新版本，判断该显示什么按钮。
//
// 三种状态决定面板显示什么：
//   未安装        → 显示「安装」按钮
//   已安装且最新  → 只显示版本号（不显示按钮）
//   已安装有新版  → 显示版本号 + 「升级」按钮
//
// 设计要点：
//   1. **版本号来自 CLI 自己**（`<bin> --version`），不猜、不从包名推断。
//   2. **最新版来自 npm registry**，只对 npm 包查；其它安装方式（agy 桌面版、
//      qoder 官方脚本）没有可比对的中央版本源，就不报「有更新」——
//      不确定比报错更糟。
//   3. **超时必须有**：CLI 卡住不能拖住整个面板。默认 5s。
//   4. **semver 比较自己写**：零依赖红线，且只需要处理 x.y.z 与 -prerelease。
import { spawn } from 'node:child_process'

/** 版本探测默认超时。面板是同步阻塞等待的，不能长。 */
export const VERSION_PROBE_TIMEOUT_MS = 5000
/** npm registry 查询超时（网络往返）。 */
export const NPM_LATEST_TIMEOUT_MS = 8000

/**
 * 从任意 `--version` 输出里抽出 semver。
 *
 * 各家格式五花八门，实测样本：
 *   agy        "1.5.30"
 *   claude     "2.1.346 (Claude Code)"
 *   codex      "codex-cli 0.175.0"
 *   mimo       "0.1.18"
 *   qwen       "0.30.0"
 *   pi         "0.73.1"
 * 所以只认第一个形如 x.y.z 的片段，忽略后面的说明文字。
 */
export function parseVersionText(text) {
  const s = String(text == null ? '' : text)
  // 只找第一个形如 x.y.z 的片段，不要求前后有单词边界。
  //
  // 走过的弯路：最早用 /\b(\d+\.\d+\.\d+)/，`opencode v2.5.1` 匹配失败
  // —— "v" 与 "2" 都是单词字符，中间没有 \b，于是已装的 opencode 被误报成
  // 「未安装」。改成「前面不是字母数字」也不行（v 仍挡着）。
  // 正确做法：**完全不加前置断言**，直接找第一个三段式版本号。
  // 各种真实输出都验证过：
  //   "opencode v2.5.1" → 2.5.1        "1.5.30" → 1.5.30
  //   "2.1.346 (Claude Code)" → 2.1.346  "codex-cli 0.175.0" → 0.175.0
  //   "v0.2.2-rc.5" → 0.2.2-rc.5
  const m = s.match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/)
  return m ? m[1] : null
}

/**
 * 比较两个 semver 字符串。
 * @returns {number} a>b → 1，a<b → -1，相等 → 0
 *
 * 只实现 CLI 版本比较需要的部分：主次修订 + prerelease 优先级
 * （prerelease 低于同号正式版，按 semver 2.0 规则逐段比）。
 */
export function compareVersions(a, b) {
  const split = (v) => {
    const s = String(v || '').trim()
    const dash = s.indexOf('-')
    const core = dash >= 0 ? s.slice(0, dash) : s
    const pre = dash >= 0 ? s.slice(dash + 1) : ''
    return {
      nums: core.split('.').map((x) => parseInt(x, 10) || 0),
      pre: pre ? pre.split('.') : []
    }
  }
  const A = split(a)
  const B = split(b)
  const len = Math.max(A.nums.length, B.nums.length)
  for (let i = 0; i < len; i++) {
    const x = A.nums[i] || 0
    const y = B.nums[i] || 0
    if (x > y) return 1
    if (x < y) return -1
  }
  // 主版本相同：无 prerelease 的更高
  if (!A.pre.length && !B.pre.length) return 0
  if (!A.pre.length) return 1
  if (!B.pre.length) return -1
  const plen = Math.max(A.pre.length, B.pre.length)
  for (let i = 0; i < plen; i++) {
    const x = A.pre[i]
    const y = B.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) {
      const d = parseInt(x, 10) - parseInt(y, 10)
      if (d !== 0) return d > 0 ? 1 : -1
    } else if (xn) {
      return -1 // 数字段低于字母段
    } else if (yn) {
      return 1
    } else if (x !== y) {
      return x > y ? 1 : -1
    }
  }
  return 0
}

/**
 * 给 shell 命令行里的可执行名加引号（含空格时必需）。
 * 只做最小处理：不加引号能跑就不加，避免把简单命令弄脏。
 */
function quoteForShell(s) {
  const v = String(s || '')
  return /\s/.test(v) ? '"' + v.replace(/"/g, '\\"') + '"' : v
}

/** 执行一个命令并抓 stdout，带超时。永不 reject —— 失败返回 { ok:false }。 */
function runCapture(argv, opts) {
  const o = opts || {}
  return new Promise((resolve) => {
    let child = null
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    const timer = setTimeout(() => {
      try { child && child.kill() } catch (e) { /* ignore */ }
      finish({ ok: false, timedOut: true, stdout: '', stderr: '' })
    }, o.timeoutMs || VERSION_PROBE_TIMEOUT_MS)
    try {
      child = spawn(argv[0], argv.slice(1), {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: o.shell === true,
        env: o.env || process.env
      })
    } catch (e) {
      clearTimeout(timer)
      finish({ ok: false, error: String(e && e.message || e), stdout: '', stderr: '' })
      return
    }
    let out = ''
    let err = ''
    child.stdout.on('data', (b) => { out += b })
    child.stderr.on('data', (b) => { err += b })
    child.on('error', (e) => { clearTimeout(timer); finish({ ok: false, error: String(e && e.message || e), stdout: out, stderr: err }) })
    child.on('close', (code) => { clearTimeout(timer); finish({ ok: code === 0, exitCode: code, stdout: out, stderr: err }) })
  })
}

/**
 * 探测某个 CLI 的本地版本。
 *
 * @param {string[]} exePrefix 可执行前缀（可能是 [node, bin.js]）
 * @param {object} opts { timeoutMs, env }
 * @returns {Promise<{installed:boolean, version:string|null, raw:string, error?:string}>}
 */
export async function probeLocalVersion(exePrefix, opts) {
  const prefix = Array.isArray(exePrefix) ? exePrefix.filter(Boolean) : [String(exePrefix || '')]
  if (!prefix.length || !prefix[0]) return { installed: false, version: null, raw: '' }
  // 拒绝「只有解释器」的前缀：`node --version` / `npm --version` 会返回解释器
  // 自己的版本，冒充成 CLI 版本。必须有脚本参数才算合法前缀。
  const onlyInterpreter = prefix.length === 1 && /(node|npm|npx|python|python3)(\.exe)?$/i.test(String(prefix[0]))
  if (onlyInterpreter) {
    return { installed: false, version: null, raw: '', error: 'prefix is only an interpreter, not a CLI' }
  }
  const o = opts || {}
  // Windows 上 PATH 里能命中的通常是 .cmd/.ps1 垫片，Node 从 CVE-2024-27980 起
  // 拒绝直接 spawn 它们（EINVAL）。所以：
  //   - 前缀是 [node, x.js] → 直接跑，不需要 shell
  //   - 裸名或 .cmd/.ps1  → 走 shell 让系统自己解析垫片
  const head = String(prefix[0])
  const isNodePair = prefix.length > 1 && /node(\.exe)?$/i.test(head)
  const needsShell = !isNodePair && (prefix.length === 1) && /\.(cmd|bat|ps1)$/i.test(head)
  const bareName = !isNodePair && prefix.length === 1 && !/[\\/]/.test(head)
  // ⚠ node 前缀的坑：`node bin.js --version` 里 --version 会被 **node 自己**吃掉，
  // 返回的是 node 的版本（实测 dsh: 得到 v24.4.0 而不是 dsh 的 0.2.2-rc.5）。
  // 所以 node + script 组合必须显式把 --version 放在脚本路径**之后**，
  // 并确保它落在脚本参数位置 —— prefix 已经是 [node, script]，直接 append 就对；
  // 问题出在「先拿 node 探版本」的候选上：裸 node 绝不能被当作 CLI 前缀。
  const res = (needsShell || bareName)
    // shell 模式下把命令拼成**单条字符串**：给 shell:true 同时传 args 会触发
    // DEP0190（参数不转义直接拼接，有注入风险），也容易因空格路径出错。
    // 这里的变量全部来自 provider 自己的 bin 名/环境变量，不含用户输入。
    ? await runCapture([quoteForShell(head) + ' --version'], {
        timeoutMs: o.timeoutMs || VERSION_PROBE_TIMEOUT_MS, env: o.env, shell: true
      })
    : await runCapture(prefix.concat(['--version']), {
        timeoutMs: o.timeoutMs || VERSION_PROBE_TIMEOUT_MS, env: o.env
      })
  const raw = String(res.stdout || '').trim() || String(res.stderr || '').trim()
  const version = parseVersionText(raw)
  // 判据：拿到了版本号就算装了。ENOENT 或完全无输出算没装。
  if (version) return { installed: true, version, raw }
  if (res.error && /ENOENT/i.test(res.error)) return { installed: false, version: null, raw: '', error: 'not found on PATH' }
  if (res.timedOut) return { installed: false, version: null, raw, error: 'version probe timed out' }
  return { installed: false, version: null, raw, error: raw ? 'no semver in output' : 'no output' }
}

/**
 * 查 npm 上某个包的最新版本。
 *
 * 用 `npm view <pkg> version`（而不是直接打 registry HTTP）：registry 地址可能被
 * 用户配到私有源或镜像，npm 命令会自动用对的那一个。代价是慢一点，但有超时兜底。
 */
export async function probeNpmLatest(pkg, opts) {
  const o = opts || {}
  if (!pkg) return { ok: false, latest: null, error: 'no npm package declared' }
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const res = await runCapture([npm, 'view', String(pkg), 'version'], {
    timeoutMs: o.timeoutMs || NPM_LATEST_TIMEOUT_MS,
    env: o.env,
    shell: process.platform === 'win32'
  })
  const raw = String(res.stdout || '').trim()
  const version = parseVersionText(raw)
  if (!version) {
    return { ok: false, latest: null, error: res.timedOut ? 'npm view timed out' : (raw || String(res.stderr || '').trim() || 'no version') }
  }
  return { ok: true, latest: version }
}

/**
 * 综合出面板要显示的状态。
 *
 * @param {object} p
 * @param {boolean} p.installed
 * @param {string|null} p.local
 * @param {string|null} p.latest   null = 无中央版本源可比（如 agy 桌面版）
 * @returns {{ state:'absent'|'current'|'outdated'|'unknown', badge:string }}
 *   absent    → 显示「安装」按钮
 *   current   → 只显示版本号
 *   outdated  → 显示版本号 + 「升级」按钮
 *   unknown   → 已装但没有可比的最新版，只显示本地版本
 */
export function decideVersionState(p) {
  const i = p || {}
  if (!i.installed) return { state: 'absent', badge: '' }
  const local = i.local || ''
  if (!i.latest) return { state: 'unknown', badge: local }
  const cmp = compareVersions(local, i.latest)
  if (cmp < 0) return { state: 'outdated', badge: local + ' → ' + i.latest }
  return { state: 'current', badge: local }
}
