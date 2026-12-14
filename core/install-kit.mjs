// core/install-kit.mjs — 一键安装的声明与执行（零依赖）。
//
// 设计原则：
//   1. **声明式**：每个 provider 只声明「怎么装」，安装逻辑统一在这里。
//   2. **绝不静默降级**：任何一步失败都要把真实命令与真实输出带回去，
//      不返回「安装失败，请重试」这种没有信息量的文案。
//   3. **不自动执行用户没要求的安装**：install 只能被面板按钮显式触发。
//   4. **命令可见**：结果里必须带实际执行的命令行，用户能自己复核。
//
// 为什么不用 npm link / 全局 npm install 之外的花样：
//   - 仓库红线禁止 npm link。
//   - 全局 npm install 是这些 CLI 官方文档给出的标准方式，也是最能复现的。

/** 支持的安装方式。 */
export const INSTALL_KINDS = ['npm', 'powershell', 'winget', 'manual']

/**
 * 规范化一个 provider 的 install 声明。
 *
 * 返回 null 表示该 provider 不支持一键安装（例如 ZCode/Trae 只有 GUI）。
 *
 * @param {object|null} spec provider 声明的 install
 * @returns {{kind:string, package?:string, script?:string, args?:string[], note?:string, verify?:string, bin?:string}|null}
 */
export function normalizeInstallSpec(spec) {
  if (!spec || typeof spec !== 'object') return null
  const kind = String(spec.kind || '').trim()
  if (INSTALL_KINDS.indexOf(kind) < 0) return null
  const out = { kind }
  const str = (v) => (typeof v === 'string' ? v.trim() : '')
  if (str(spec.package)) out.package = str(spec.package)
  if (str(spec.script)) out.script = str(spec.script)
  if (Array.isArray(spec.args)) out.args = spec.args.map((a) => String(a)).filter(Boolean)
  if (str(spec.note)) out.note = str(spec.note)
  if (str(spec.verify)) out.verify = str(spec.verify)
  if (str(spec.bin)) out.bin = str(spec.bin)

  // 每种方式必须有它能用的字段，否则声明是残的 —— 响亮失败，不要到执行时才炸。
  if (kind === 'npm' && !out.package) {
    throw new Error('install: npm 方式必须声明 package（例如 @qoder-ai/qodercli）')
  }
  if (kind === 'powershell' && !out.script) {
    throw new Error('install: powershell 方式必须声明 script（例如 https://qoder.com/install.ps1）')
  }
  if (kind === 'winget' && !out.package) {
    throw new Error('install: winget 方式必须声明 package（winget 包 id）')
  }
  out.args = out.args || []
  return out
}

/**
 * 把 install 声明翻译成可执行的命令（不执行）。
 *
 * 返回 { argv, shell, display }：
 *   argv    —— 可空：shell 为 true 时表示要用 shell 执行 display
 *   display —— 给用户看的命令行原文（结果里必须带上它）
 *
 * @param {object} spec 已规范化的 install 声明
 * @param {object} env
 */
export function buildInstallCommand(spec, env) {
  const e = env || {}
  const s = spec || {}
  if (s.kind === 'npm') {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const argv = [npm, 'install', '-g', s.package].concat(s.args || [])
    return { argv, shell: false, display: argv.join(' ') }
  }
  if (s.kind === 'powershell') {
    // 官方给的是 `irm <url> | iex`。用 -Command 形式执行同一段脚本。
    const pwsh = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
    const cmd = 'irm ' + s.script + ' | iex'
    return { argv: [pwsh, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], shell: false, display: pwsh + ' -NoProfile -Command "' + cmd + '"' }
  }
  if (s.kind === 'winget') {
    const argv = ['winget', 'install', '--id', s.package, '--accept-package-agreements', '--accept-source-agreements']
    return { argv, shell: false, display: argv.join(' ') }
  }
  if (s.kind === 'manual') {
    return { argv: null, shell: false, display: s.note || '按官方文档手动安装', manual: true }
  }
  throw new Error('install: 未知安装方式 ' + JSON.stringify(s.kind))
}

/**
 * 解析命令输出里是否有「安装成功」的可信信号。
 *
 * 这里刻意宽松但**不猜测**：npm 成功会打印 `added N packages` 或 `changed N packages`；
 * 退出码为 0 本身就是主信号。没有任何信号时返回 basedOn:'exit-code'，
 * 让调用方把它标成「按退出码判定」，而不是伪装成确定成功。
 */
export function summarizeInstallOutput(stdout, stderr, exitCode) {
  const out = String(stdout || '')
  const err = String(stderr || '')
  const m = out.match(/\b(added|changed|up to date|removed)\s+(\d+)\s+packages?/i)
  const basedOn = m ? 'output' : 'exit-code'
  const detail = m ? m[0] : (exitCode === 0 ? 'exit 0' : 'exit ' + exitCode)
  return {
    ok: exitCode === 0,
    basedOn,
    detail,
    // 只回传尾部：整段 npm 输出可能几百行，面板放不下，而且前面都是进度条噪声。
    tail: (out + (err ? '\n' + err : '')).trim().split(/\r?\n/).slice(-12).join('\n')
  }
}
