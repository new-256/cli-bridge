// providers/minimax-cli.mjs — mcode 事实层：可执行探测 / 模型清单解析 / 备用模型归一（片文件）。
//
// 为什么单独成片：providers/minimax.mjs 要留在 600 物理行红线内（规则 §26），而
// scripts/build.mjs 会把 providers/minimax-*.mjs 全部内联进同一 dynamic 沙箱作用域，
// 故这里导出的符号主文件直接可用（不需要 import 也能在沙箱里解析到同名函数）。
//
// 沙箱纪律：不 import 任何模块（import 行会被剥掉）；Node 内建一律经
// globalThis.process.getBuiltinModule + typeof 守卫；顶层标识符统一 minimax 前缀；
// 不得出现 import.meta 字面量。

/**
 * mcode 可执行候选：面板 binPath（调用方传入）> MINIMAX_BIN > MCODE_BIN > PATH 名 mcode。
 *
 * 顺序与取舍（2026-11-22 本机实测，别再凭想象加路径）：
 *   • 裸名 `mcode` 放最前 —— 它由 Node/PATH 解析，配合 minimaxResolveExePrefix 的
 *     「垫片→入口 JS」改写，是最稳的一条（本机 npm 全局前缀被 DSH 指到
 *     backend\.npm-prefix，该目录在 PATH 上，APPDATA\npm 里**没有** mcode.cmd）。
 *   • 显式 .cmd 垫片路径作为兜底：即便被选中，也会被改写成 [node, cli.js]。
 *   • 不再硬编码桌面版内部的假想 exe 路径（本机实测不存在：桌面版只有
 *     resources\resources\mcode-tools\cli.mjs，没有 mcode.exe）。
 * @returns {string[]} 去重后的候选
 */
export function minimaxExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.MINIMAX_BIN)
  push(e.MCODE_BIN)
  push('mcode')
    const appdata = String(e.APPDATA || '')
    if (appdata) push(appdata + '\\npm\\mcode.cmd')
    const localappdata = String(e.LOCALAPPDATA || '')
    if (localappdata) push(localappdata + '\\Microsoft\\WinGet\\Links\\mcode.exe')
    return out
  }

/**
 * mcode 可执行前缀解析。
 *
 * ⚠️ Windows 上的关键事实（本机实测，2026-11-22）：npm 安装只给了 `mcode.cmd` 垫片，
 * 而 Node 从 CVE-2024-27980 起**拒绝直接 spawn .cmd/.bat**（EINVAL）；经 cmd.exe 包装
 * 时含空格的路径+参数又极难正确转义（实测多种写法都报「文件名、目录名或卷标语法不正确」）。
 * 垫片本身只是 `node "<pkg>\cli.js" %*`，所以最稳的路是**绕过垫片，直接用 node 跑入口 JS**：
 *   - 目标是 .cmd/.bat  → 尝试从相邻 node_modules 找到 @minimax-ai/code/cli.js，改成 [node, cli.js]；
 *   - 目标是 .js/.mjs   → 直接 [node, 目标]；
 *   - 其余（原生 exe / 裸名）→ 原样返回，交给 spawn / 宿主解析。
 * 这样既不触发 .cmd 限制，也不需要任何 shell 二次解释。
 * @returns {string[]} argv 前缀（1 或 2 项）
 */
export function minimaxResolveExePrefix(env, binPath) {
  const bin = String(binPath || '').trim() || minimaxExeCandidates(env)[0]
  const nodeExe = minimaxNodeExe()
  if (/\.(mjs|cjs|js)$/i.test(bin)) return [nodeExe, String(bin)]
  if (/\.(cmd|bat)$/i.test(bin)) {
    const entry = minimaxCliEntryFromShim(bin)
    if (entry) return [nodeExe, entry]
  }
  // 裸名（如 'mcode'）：Windows 上 Node 不解析 .cmd，故先按 PATH 找到真实垫片再改写入口。
  if (!/[\\/]/.test(bin) && process.platform === 'win32') {
    const shim = minimaxWhichOnPath(bin)
    if (shim) {
      const entry = minimaxCliEntryFromShim(shim)
      if (entry) return [nodeExe, entry]
    }
  }
  return [String(bin)]
}

/**
 * 在 PATH 上按名字找一个可执行文件（Windows 依次试 PATHEXT 后缀）。
 * 为什么不直接交给 spawn：Node 对 .cmd/.bat 会抛 EINVAL（CVE-2024-27980 后的行为），
 * 而我们要的只是"找到垫片 → 推出真实入口 JS"。
 * @returns {string} 命中的绝对路径；未找到返回空串
 */
export function minimaxWhichOnPath(name) {
  let fs = null
  let path = null
  let e = {}
  try {
    const proc = globalThis.process
    const get = (n) => (proc && typeof proc.getBuiltinModule === 'function') ? proc.getBuiltinModule(n) : null
    fs = get('node:fs'); path = get('node:path'); e = (proc && proc.env) || {}
  } catch (err) { return '' }
  if (!fs || typeof fs.existsSync !== 'function' || !path || typeof path.delimiter !== 'string') return ''
  const exts = String(e.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
  const dirs = String(e.PATH || e.Path || '').split(path.delimiter).filter(Boolean)
  for (const d of dirs) {
    for (const ext of exts) {
      const cand = path.join(d, String(name) + ext.toLowerCase())
      try { if (fs.existsSync(cand)) return cand } catch (err) { /* 继续 */ }
      const candUp = path.join(d, String(name) + ext.toUpperCase())
      try { if (candUp !== cand && fs.existsSync(candUp)) return candUp } catch (err) { /* 继续 */ }
    }
  }
  return ''
}

/** 当前 node 可执行文件（沙箱里可能没有 process，退回裸名 node）。 */
function minimaxNodeExe() {
  try {
    const p = globalThis.process
    return (p && p.execPath) ? String(p.execPath) : 'node'
  } catch (err) { return 'node' }
}

/**
 * 从 npm 的 `mcode.cmd` 垫片位置推出真正的 CLI 入口 JS。
 *
 * 判定依据是**垫片内容**指向哪个入口文件，而不是"同级目录里恰好有 node_modules"——
 * 后者会让一个无关的 orphan.cmd 误命中同目录别家包（实测踩到）。
 * 垫片典型内容：`… "%_prog%"  "%dp0%\node_modules\@minimax-ai\code\cli.js" %*`
 * @returns {string} 入口绝对路径；推断失败返回空串（调用方退回原样并给可行动错误）
 */
export function minimaxCliEntryFromShim(shimPath) {
  const shim = String(shimPath || '')
  if (!shim) return ''
  let fs = null
  let path = null
  try {
    const proc = globalThis.process
    const get = (n) => (proc && typeof proc.getBuiltinModule === 'function') ? proc.getBuiltinModule(n) : null
    fs = get('node:fs'); path = get('node:path')
  } catch (err) { return '' }
  if (!fs || typeof fs.existsSync !== 'function' || typeof fs.readFileSync !== 'function' || !path || typeof path.dirname !== 'function') return ''
  const dir = path.dirname(shim)
  // 1) 先看垫片内容里的真实入口（最可靠：由 npm 生成时写入）。
  let text = ''
  try { text = String(fs.readFileSync(shim, 'utf8')) } catch (err) { text = '' }
  if (text) {
    // 抓 "%dp0%\....\cli.js" 或 "....\cli.js" 这种片段
    const m = text.match(/([^"%\r\n]+\\node_modules\\@minimax-ai\\code\\cli\.js)/i)
      || text.match(/([^"%\r\n]+\/node_modules\/@minimax-ai\/code\/cli\.js)/i)
    if (m) {
      const rel = m[1].replace(/^[\\/]+/, '')
      const abs = path.join(dir, rel)
      try { if (fs.existsSync(abs)) return abs } catch (err) { /* 继续 */ }
    }
  }
  // 2) 内容不可解析时，只认本包标准布局（<prefix>\mcode.cmd 或 <prefix>\node_modules\.bin\mcode.cmd），
  //    且要求垫片文件名本身是 mcode*，避免把无关脚本也认成 mcode。
  const base = String(path.basename ? path.basename(shim) : shim).toLowerCase()
  if (!/^mcode(\.cmd|\.bat)?$/.test(base)) return ''
  const rel = path.join('node_modules', '@minimax-ai', 'code', 'cli.js')
  for (const c of [path.join(dir, rel), path.join(dir, '..', rel)]) {
    try { if (fs.existsSync(c)) return c } catch (err) { /* 继续 */ }
  }
  return ''
}

/**
 * 解析 `mcode provider list --json` 的输出。
 *
 * 实测真实形态（0.7.9，2026-11-22 本机）：
 *   { "minimaxModelSource": "token_plan",
 *     "providers": [ { "providerId": "minimax_oauth", …, "models": [] },
 *                    { "providerId": "custom_provider:9router", …, 
 *                      "models": [ { "modelId": "cbcn/glm-5.2", "displayName": …, "contextLimit": … } ] } ] }
 * 注意三点（都是实测踩到的）：
 *   1. provider 键是 `providerId`（不是 id/name）；
 *   2. 模型键是 `modelId`（不是 id/model）；`displayName` 只是展示名；
 *   3. 当前激活的 minimax_oauth 的 models 可能是**空数组**，真实模型挂在自定义 provider 下
 *      —— 所以必须遍历全部 provider，不能只看 active 的那个。
 * 也容忍顶层直接是数组 / {models:[...]} / 纯字符串数组的变体。
 * 解析不到任何模型 → ok:false（绝不返回空清单冒充成功）。
 * @returns {{ok:boolean, models:Array, error?:string}}
 */
export function minimaxParseModelList(text) {
  const raw = String(text || '').trim()
  if (!raw) return { ok: false, models: [], error: 'mcode provider list returned nothing (empty stdout)' }
  let data = null
  try {
    data = JSON.parse(raw)
  } catch (e) {
    // 有时前后会有日志行：退一步取第一个 '{' 到最后一个 '}' 的片段。
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try { data = JSON.parse(raw.slice(start, end + 1)) } catch (e2) { data = null }
    }
    if (!data) return { ok: false, models: [], error: 'mcode provider list did not return JSON (head: ' + raw.replace(/\s+/g, ' ').slice(0, 160) + ')' }
  }
  const models = []
  const seen = Object.create(null)
  const add = (id, providerId, extra) => {
    const key = String(id || '').trim()
    if (!key || seen[key]) return
    seen[key] = true
    models.push(Object.assign({ id: key, providerId: providerId || 'minimax' }, extra || {}))
  }
  const providers = Array.isArray(data) ? null : (Array.isArray(data.providers) ? data.providers : null)
  if (Array.isArray(data)) {
    // 顶层直接是数组：元素可能是字符串 id，也可能是 {id/modelId} 对象。
    for (const m of data) {
      if (typeof m === 'string') add(m, 'minimax')
      else if (m && typeof m === 'object') add(m.modelId || m.id || m.model || m.name, m.providerId || 'minimax')
    }
  } else if (providers) {
    for (const p of providers) {
      if (!p || typeof p !== 'object') continue
      const pid = p.providerId || p.id || p.name || 'minimax'
      const list = Array.isArray(p.models) ? p.models : []
      for (const m of list) {
        if (typeof m === 'string') { add(m, pid); continue }
        if (!m || typeof m !== 'object') continue
        add(m.modelId || m.id || m.model || m.name, pid, {
          label: m.displayName || undefined,
          variant: m.variant || m.defaultVariant || undefined,
          contextLimit: Number.isFinite(Number(m.contextLimit)) ? Number(m.contextLimit) : undefined,
          active: p.active === true ? true : undefined
        })
      }
    }
  } else if (data && Array.isArray(data.models)) {
    for (const m of data.models) {
      if (typeof m === 'string') add(m, data.providerId || 'minimax')
      else if (m && typeof m === 'object') add(m.modelId || m.id || m.model || m.name, m.providerId || 'minimax')
    }
  }
  if (!models.length) {
    return { ok: false, models: [], error: 'mcode provider list returned JSON but no model ids (nothing to offer; check `mcode provider list` manually)' }
  }
  return { ok: true, models }
}

// 模型清单缓存（内存态；面板 meta() 只读它，绝不 spawn —— 契约 §3.2）。
let MINIMAX_MODEL_CACHE = []

export function minimaxCachedModels() {
  return Array.isArray(MINIMAX_MODEL_CACHE) ? MINIMAX_MODEL_CACHE.slice() : []
}

export function minimaxRememberModels(models) {
  MINIMAX_MODEL_CACHE = Array.isArray(models) ? models.slice() : []
}

/** 供测试重置缓存。 */
export function minimaxResetModelCache() { MINIMAX_MODEL_CACHE = [] }

/**
 * 备用模型清单归一（七家同一语义；各 provider 自带副本以遵守沙箱"同作用域"纪律）。
 * 用户明确要求：备用模型只是**手动备选**，本桥绝不自动切换、绝不自动重试。
 * 规则：逗号/分号/换行分隔 → trim → 丢空 → 去重（保序）→ 逗号重连。
 */
export function minimaxNormalizeBackupModels(raw) {
  if (Array.isArray(raw)) raw = raw.join(',')
  const text = typeof raw === 'string' ? raw : ''
  const out = []
  for (const piece of String(text).split(/[,;\r\n]+/)) {
    const v = piece.trim()
    if (!v) continue
    if (out.indexOf(v) < 0) out.push(v)
  }
  return out.join(',')
}

/** 备用模型数（诊断行用）。 */
export function minimaxBackupModelCount(raw) {
  const norm = minimaxNormalizeBackupModels(raw)
  return norm ? norm.split(',').filter(Boolean).length : 0
}
