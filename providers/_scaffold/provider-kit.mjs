// providers/_scaffold/provider-kit.mjs — 「加一家 CLI」的声明式脚手架。
//
// 为什么要这个文件
// ----------------
// 现状是每加一家 CLI 要手写约 400 行，其中真正属于「这个 CLI 怎么调」的不足 1/3：
// 其余是 `<id>_run` / `<id>_continue` / `<id>_status` 三个工具的 schema 样板、
// settings 字段样板、preset 声明样板，每家重复一遍。加第 N 家 = 复制第 N-1 家。
//
// 这个 kit 把样板收敛成一份，provider 只声明**差异**：
//   - 调用方式（buildArgv / parseJson / buildResult）
//   - 该家特有的参数（schema 增量）
//   - 该家的 settings 字段
//
// 设计约束（见 docs/ARCHITECTURE-LAYERS.md）
//   - 零 npm 依赖
//   - 不认识 DSH 之外的 harness；harness 相关的东西由 harness/dsh 层注入
//   - 产出仍是 28 字段描述符，`createProvider(id, deps)` 调用方零改动
//   - 失败要响亮：声明不完整就抛错，不生成一个「看起来能用」的假 provider

/** 所有 provider 都有的 run 参数（schema 公共部分）。 */
const BASE_RUN_PROPS = {
  prompt: { type: 'string', description: 'Task instruction for the CLI.' },
  cwd: { type: 'string', description: 'Working directory for the CLI process.' },
  timeoutSec: { type: 'integer', description: 'Wall-clock timeout in seconds.' },
  model: { type: 'string', description: 'Model id; empty uses the CLI default.' }
}

/** 所有 provider 都有的 continue 参数。 */
const BASE_CONTINUE_PROPS = {
  prompt: { type: 'string', description: 'Follow-up instruction.' },
  sessionId: { type: 'string', description: 'Session id to resume.' },
  cwd: { type: 'string', description: 'Working directory for the CLI process.' },
  timeoutSec: { type: 'integer', description: 'Wall-clock timeout in seconds.' }
}

/** 所有 provider 都有的 status 参数。 */
const BASE_STATUS_PROPS = {
  sessionId: { type: 'string', description: 'Session id to inspect.' }
}

function pick(obj, keys) {
  const out = {}
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k]
  return out
}

/**
 * 合并 schema 属性：公共部分 + 该家特有部分。
 * 冲突时**抛错**而不是后者覆盖前者 —— 静默覆盖会让 provider 作者以为自己加上了参数。
 */
function mergeProps(base, extra, where) {
  const out = Object.assign({}, base)
  for (const k of Object.keys(extra || {})) {
    if (Object.prototype.hasOwnProperty.call(base, k)) {
      throw new Error(
        'provider-kit: ' + where + ' 参数 ' + JSON.stringify(k) +
        ' 与公共参数同名；若确实要改公共参数的语义，请改 BASE_* 而不是在 provider 里覆盖'
      )
    }
    out[k] = extra[k]
  }
  return out
}

/**
 * 构造一个 provider 描述符。
 *
 * @param {object} spec 声明式描述（见下）
 * @param {object} [deps] 宿主注入（env / process / nodeChild / ...），原样透传给各钩子
 * @returns {object} 28 字段描述符
 *
 * spec 必填：
 *   id, label, presetId
 *   exeName                 可执行文件名
 *   buildArgv(prefix, args, opts) -> { argv, mode, timeoutSec }
 *   parseJson(raw)          -> 解析 stdout
 *   buildResult(parsed, ctx)-> 统一结果对象
 *
 * spec 选填：
 *   binEnvVars, unavailableStatus, defaultMode, defaultBackend
 *   runExtraProps / continueExtraProps / statusExtraProps   schema 增量
 *   settings                 settings 字段声明（数组）
 *   mcp                      MCP 工具面声明
 *   transports               ACP 等传输声明（见 docs/ARCHITECTURE-LAYERS.md §3）
 *   backends / normalizeBackend / resolveBackend
 *   foldStreamEvent / isTransientCliError / failureHint / isSuccessStatus / listModels
 *   runToolLogic / continueToolLogic / statusToolLogic / attach
 */
export function defineProvider(spec, deps) {
  const s = spec || {}
  const d = deps || {}

  // ── 必填校验：缺什么就响亮报错，不生成半成品 ────────────────────────────
  const required = ['id', 'label', 'presetId', 'exeName', 'buildArgv', 'parseJson', 'buildResult']
  const missing = required.filter((k) => s[k] === undefined || s[k] === null || s[k] === '')
  if (missing.length) {
    throw new Error(
      'provider-kit: provider ' + JSON.stringify(s.id || '<unknown>') +
      ' 缺少必填声明: ' + missing.join(', ')
    )
  }
  for (const fn of ['buildArgv', 'parseJson', 'buildResult']) {
    if (typeof s[fn] !== 'function') {
      throw new Error('provider-kit: ' + s.id + ' 的 ' + fn + ' 必须是函数')
    }
  }

  // ── 三个工具：schema = 公共 + 该家增量 ────────────────────────────────
  const tools = {
    run: {
      name: s.id + '_run',
      description: s.runDescription || ('Run a task with the local ' + s.label + ' CLI.'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['prompt'],
        properties: mergeProps(BASE_RUN_PROPS, s.runExtraProps, s.id + '.run')
      }
    },
    continue: {
      name: s.id + '_continue',
      description: s.continueDescription || ('Continue a ' + s.label + ' session.'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['prompt'],
        properties: mergeProps(BASE_CONTINUE_PROPS, s.continueExtraProps, s.id + '.continue')
      }
    },
    status: {
      name: s.id + '_status',
      description: s.statusDescription || ('Report ' + s.label + ' availability and session state.'),
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: [],
        properties: mergeProps(BASE_STATUS_PROPS, s.statusExtraProps, s.id + '.status')
      }
    }
  }

  // ── 组装描述符：旧字段名逐字保留，调用方零改动 ─────────────────────────
  const descriptor = {
    id: s.id,
    label: s.label,
    presetId: s.presetId,
    defaultBackend: s.defaultBackend !== undefined ? s.defaultBackend : null,
    defaultMode: s.defaultMode || 'auto',
    exeName: s.exeName,
    binEnvVars: s.binEnvVars || [],
    unavailableStatus: s.unavailableStatus || (String(s.id).toUpperCase() + '_UNAVAILABLE'),

    // 传输声明（可选）。ACP 支持与否必须如实声明，见 ARCHITECTURE-LAYERS.md §3.2。
    transports: s.transports,

    // CLI 调用（该家必填）
    buildArgv: (prefix, args, opts) => s.buildArgv(prefix, args, opts || {}),
    parseJson: (raw) => s.parseJson(raw, d),
    // ⚠ bridge-kit 的 coreExecute 按「老描述符契约」调用 buildResult 并读
    // ok / response / mode / backend 这些字段；scaffold 的 buildResult 只写
    // { status, text, sessionId } —— 不补齐的话 renderResult 会把成功结果
    // 渲染成 "FAILED"（v.ok undefined）且正文为空（v.response undefined）。
    // 这里做一层归一：把 scaffold 的 status==='ok' → ok:true、text → response。
    buildResult: (parsed, outcome, mode, stderrText, stdoutText, backend) => {
      const r = s.buildResult(parsed, outcome || {}, d) || {}
      const out = (r && typeof r === 'object') ? r : {}
      if (out.ok === undefined) out.ok = String(out.status || '') === 'ok'
      if (out.response === undefined) out.response = typeof out.text === 'string' ? out.text : ''
      if (out.mode === undefined) out.mode = mode || ''
      if (out.backend === undefined) out.backend = (backend === undefined ? null : backend)
      if (out.exitCode === undefined && outcome && outcome.exitCode !== undefined) out.exitCode = outcome.exitCode
      if (out.stderr === undefined && stderrText) out.stderr = String(stderrText).slice(-2000)
      return out
    },

    // 后端概念（单后端 provider 给 null / 恒等函数）
    backends: s.backends || (() => null),
    normalizeBackend: s.normalizeBackend || (() => null),
    resolveBackend: s.resolveBackend || (() => null),

    // 可选钩子：未声明时给安全默认值（而不是 undefined，避免调用方到处判空）
    foldStreamEvent: s.foldStreamEvent || null,
    isTransientCliError: s.isTransientCliError || (() => false),
    failureHint: s.failureHint || (() => ''),
    isSuccessStatus: s.isSuccessStatus || ((st) => st === 'ok'),
    listModels: s.listModels || null,

    // DSH 特化
    tools,
    // extraTools 必须是**数组**：宿主接线里写的是 `for (const et of provider.extraTools)`，
    // 给对象会抛 "object is not iterable"。没有额外工具时给空数组，不是空对象。
    extraTools: Array.isArray(s.extraTools) ? s.extraTools : [],
    settings: s.settings || { keys: [] },
    mcp: s.mcp || { kind: 'none' },
    // 一键安装声明（core/install-kit.mjs 消费）。未声明 = 不支持一键安装，
    // 面板据此决定是否渲染安装按钮 —— 不给按钮好过一个点了必然失败的按钮。
    install: s.install || null,
    // 版本探测时额外要试的命令名（exeName 不一定等于用户 PATH 上的命令）。
    versionProbeNames: Array.isArray(s.versionProbeNames) ? s.versionProbeNames.slice() : null,
    // 版本比较源：null 表示「没有可比的中央版本源」（面板不提示升级）。
    versionSource: s.versionSource === undefined ? undefined : s.versionSource,

    // 工具执行逻辑：未声明时由调用方（bridge-kit）走通用路径
    runToolLogic: s.runToolLogic || null,
    continueToolLogic: s.continueToolLogic || null,
    statusToolLogic: s.statusToolLogic || null,
    attach: s.attach || null
  }

  return descriptor
}

/**
 * 从声明生成 `providers/registry.mjs` 需要的三样东西。
 * 供批量接入多家 CLI 时使用，避免「加了文件忘了改 registry」。
 *
 * @param {Array<{id:string, factory:Function}>} entries
 * @returns {{ ids: string[], dirs: object, defs: object }}
 */
export function buildRegistry(entries) {
  const ids = []
  const dirs = {}
  const defs = {}
  for (const e of entries) {
    if (!e || !e.id) throw new Error('provider-kit.buildRegistry: 每项必须有 id')
    if (typeof e.factory !== 'function') throw new Error('provider-kit.buildRegistry: ' + e.id + ' 缺少 factory')
    if (defs[e.id]) throw new Error('provider-kit.buildRegistry: 重复的 provider id ' + JSON.stringify(e.id))
    ids.push(e.id)
    dirs[e.id] = e.presetDir || (e.id + '-first')
    defs[e.id] = e.factory
  }
  return { ids, dirs, defs }
}

export const SCHEMA_BASE = Object.freeze({
  run: BASE_RUN_PROPS,
  continue: BASE_CONTINUE_PROPS,
  status: BASE_STATUS_PROPS
})
