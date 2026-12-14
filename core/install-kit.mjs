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

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 支持的安装方式。
 *
 * `self-update` 是给「自带升级命令」的 CLI 用的（如 `mimo upgrade`）。
 * 这类产品不在 npm 全局目录里，跑 npm i -g 装的是别的东西 —— 必须用它自己的命令。
 */
export const INSTALL_KINDS = ['npm', 'powershell', 'winget', 'self-update', 'manual']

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
  if (Array.isArray(spec.updateArgs)) out.updateArgs = spec.updateArgs.map((a) => String(a)).filter(Boolean)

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
  if (kind === 'self-update' && !out.bin) {
    throw new Error('install: self-update 方式必须声明 bin（要运行哪个可执行文件来升级）')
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
    // ⚠ Windows 关键坑：Node 从 CVE-2024-27980 起**拒绝直接 spawn .cmd/.bat**
    // （EINVAL）。而 npm 在 Windows 上只有 npm.cmd 垫片，所以
    //   spawn('npm.cmd', [...])  →  spawn EINVAL
    // 这是本插件里反复踩到的同一类问题（codebuddy/qwen 的垫片解析早就处理过），
    // 但一键安装一开始漏了，导致所有 npm 安装都失败且只报 "exit -1 / EINVAL"。
    //
    // 正确做法：**绕过垫片，直接用 node 跑 npm-cli.js**。
    // 垫片内容就是 `node "%~dp0\node_modules\npm\bin\npm-cli.js" %*`。
    if (process.platform === 'win32') {
      const nmEntry = npmCliPath()
      if (nmEntry) {
        const argv = [process.execPath, nmEntry, 'install', '-g', s.package].concat(s.args || [])
        return { argv, shell: false, display: 'npm install -g ' + s.package + (s.args && s.args.length ? ' ' + s.args.join(' ') : '') }
      }
      // 兜底：找不到 npm-cli.js 时退回 shell 执行（让 cmd 自己解析垫片）。
      // shell 模式下只给单条字符串，避免 DEP0190 与空格转义问题。
      const cmd = 'npm install -g ' + s.package + (s.args && s.args.length ? ' ' + s.args.join(' ') : '')
      return { argv: [cmd], shell: true, display: cmd }
    }
    const argv = ['npm', 'install', '-g', s.package].concat(s.args || [])
    return { argv, shell: false, display: argv.join(' ') }
  }
  if (s.kind === 'powershell') {
    // 官方给的是 `irm <url> | iex`。用 -Command 形式执行同一段脚本。
    const pwsh = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
    const cmd = 'irm ' + s.script + ' | iex'
    return { argv: [pwsh, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], shell: false, display: pwsh + ' -NoProfile -Command "' + cmd + '"' }
  }
  if (s.kind === 'winget') {
    const args = ['install', '--id', s.package, '--accept-package-agreements', '--accept-source-agreements']
    // winget 在 Windows 上是 .exe（App Installer 别名），可以直接 spawn；
    // 但别名可能解析到 .cmd，所以统一走 shell 更稳。
    if (process.platform === 'win32') {
      const cmd = 'winget ' + args.join(' ')
      return { argv: [cmd], shell: true, display: cmd }
    }
    return { argv: ['winget'].concat(args), shell: false, display: 'winget ' + args.join(' ') }
  }
  if (s.kind === 'manual') {
    return { argv: null, shell: false, display: s.note || '按官方文档手动安装', manual: true }
  }
  if (s.kind === 'self-update') {
    // CLI 自带的升级命令。argv 首项是命令名，由调用方的 exePrefix 解析后替换成
    // 真实路径（见 resolveSelfUpdateArgv）。
    const args = s.updateArgs && s.updateArgs.length ? s.updateArgs : ['upgrade']
    const display = s.bin + ' ' + args.join(' ')
    return { argv: [s.bin].concat(args), shell: false, display, selfUpdate: true }
  }
  throw new Error('install: 未知安装方式 ' + JSON.stringify(s.kind))
}

/**
 * 把 self-update 的 argv 首项换成真实可执行路径。
 *
 * 为什么需要这一步：`mimo upgrade` 里的 mimo 在 PATH 上可能是 .cmd/.ps1 垫片，
 * 直接 spawn 会 EINVAL（与 npm 同一个坑）。调用方传入已解析好的前缀，
 * 这里做替换，让 install-kit 不必知道各家怎么找可执行文件。
 *
 * @param {{argv:string[]}} cmd buildInstallCommand 的返回值
 * @param {string[]} exePrefix 已解析的可执行前缀（如 [node, script.js]）
 */
export function resolveSelfUpdateArgv(cmd, exePrefix) {
  if (!cmd || !cmd.selfUpdate) return cmd
  const prefix = Array.isArray(exePrefix) && exePrefix.length ? exePrefix : null
  if (!prefix) return cmd
  const rest = Array.isArray(cmd.argv) ? cmd.argv.slice(1) : []
  return Object.assign({}, cmd, { argv: prefix.concat(rest) })
}

/**
 * 定位 npm 的 CLI 入口 JS。
 *
 * 与 node 可执行文件同级的 node_modules/npm/bin/npm-cli.js 是官方安装器的布局；
 * 找不到就返回 null（调用方退回 shell 模式）。
 */
export function npmCliPath() {
  try {
    const cand = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    return existsSync(cand) ? cand : null
  } catch (e) {
    return null
  }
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
