// home-plugin/cli-bridge-indicator/lib/index.mjs — CLI Bridge 家级状态灯 host 半（唯一一盏灯）。
//
// 合并 agy-indicator / codebuddy-indicator / mimo-indicator 三个家级插件为单个 host 插件：
//   • 每 provider 一个数据桶（按项目 cwd 聚合），来自三个入口：
//       1) preset 形态：ctx.emit('<id>/status', { snapshot }) + ctx.emit('<id>/mode') 心跳租约
//       2) dynamic 形态：ctx.get('cliBridgeCollector').mergeSnapshot('<id>', snapshot)
//          （同时保留旧服务名 agyCollector/codebuddyCollector/mimoCollector 别名，
//           让「新灯 + 旧包 dynamic 形态」并存期不丢数据）
//       3) MCP 子进程：读 {dsh-home}/cli-bridge-mcp-<id>.json（新）+
//          旧包路径 plugins/agy-indicator/mcp-live.json / codebuddy-indicator-mcp.json /
//          plugins/mimo-indicator/mcp-live.json（兼容）
//   • 单一状态路由 GET /cli-bridge/status 返回
//     { updatedAt, providers: { agy:{...}, codebuddy:{...}, mimo:{...} } }；
//     同时保留三个旧路由（各返回自己的桶），浏览器旧 client / 其它工具不断流。
//   • 设置路由 GET/POST /cli-bridge/settings（统一文件 cli-bridge-settings.json，按
//     provider 分区；token 只回传掩码）。
//   • v1.2.0 同款声明制 preset：向 agentPresets 注册表登记 cordis-agy /
//     codebuddy-first / cordis-mimo（定义由 scripts/gen-preset-decl.mjs 从
//     preset/<id>/agent.cordis.yml 生成到 lib/preset-definitions/<id>.mjs）。
//     旧 DSH（≤0.1.6-alpha.2）上 agentPresets 服务永不出现 → 注入器挂起零副作用。
//
// 家级插件运行在 host 组合的 root realm；会话内插件的 ctx.emit 事件是 app 级广播，
// 不受 isolate realm（只隔离服务）影响。

import { existsSync, readFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PROVIDER_IDS, createProvider } from '../../../providers/registry.mjs'
import { MCP_BRIDGE_STALE_MS, normalizeMcpBridge, projectName } from '../../../core/bridge-kit.mjs'
// 一键安装：声明在 provider 描述符里（providers/<id>.mjs 的 install 字段），
// 执行逻辑在这里，UI 只负责点按钮 —— 命令文本不硬编码在客户端。
import { normalizeInstallSpec, buildInstallCommand, summarizeInstallOutput, resolveSelfUpdateArgv } from '../../../core/install-kit.mjs'
// 版本探测：决定总设置页每家显示「安装按钮 / 版本号 / 升级按钮」。
import { probeLocalVersion, probeNpmLatest, decideVersionState } from '../../../core/version-kit.mjs'
import { settingsView, parseSettingsBody, readSettingsFile, writeSettingsFile, SETTINGS_FILE_NAME, effectiveSettings, schedulingOf } from './settings.mjs'
import { declareBridgePresets } from './preset-declarations.mjs'

export const PRESET_TTL_MS = 75000
/** 运行中/仍在活动的项目的新鲜期（防抖：短暂停顿不该让灯闪）。 */
export const PROJECT_TTL_MS = 10 * 60 * 1000
/**
 * 已完成（running=0 且已有 lastStatus）项目的新鲜期。
 *
 * 0.2.1 用单一 10 分钟 TTL 修「一次失败后灯永久挂着」—— 但 10 分钟对于「刚跑完、
 * 想看到灯灭」来说太长：任务结束后灯要挂满 10 分钟才消失，用户感知是「灯不灭」。
 * 区分两态：运行中（含短暂间隔）保持长 TTL 防抖；已收口的项目走短 TTL 快速淡出。
 * 淡出只影响 pill 渲染（stale 项目仍在弹窗里作历史），不丢数据。
 *
 * 用户要求（0.2.13）：常规会话里「任务跑完后 10 秒内消失」，故取 10s。
 * 注意这**不影响专用模式（preset 会话）的常驻灯** —— 那条路径走客户端 readyShow
 * （iAm===true），与这里的 stale 标记无关：活动期显示活动灯，10s 后自然回落成
 * 常驻的「就绪」灯。
 */
export const PROJECT_DONE_TTL_MS = 10 * 1000
export const MAX_PROJECTS = 24
export const MAX_SESSIONS = 64

export function detectDshHome(env) {
  const e = env || (typeof process !== 'undefined' && process.env ? process.env : {})
  if (e.DSH_HOME) return e.DSH_HOME
  if (e.APPDATA) return join(e.APPDATA, 'DSH Desktop', 'dsh-home')
  if (e.HOME) return join(e.HOME, '.dsh')
  return join('.', '.dsh')
}

// ── 可脱离 Cordis 单测的纯状态机 ──────────────────────────────────────────────
// opts: { now?, ttlMs?, projectTtlMs?, staleMs?, listPresetSessions?(id), isSuccessStatus?(id,st),
//         readMcpFile?(id) -> payload|null, ids? }
export function createIndicatorState(opts) {
  const o = opts || {}
  const now = typeof o.now === 'function' ? o.now : Date.now
  const ttlMs = o.ttlMs != null ? o.ttlMs : PRESET_TTL_MS
  const projectTtlMs = o.projectTtlMs != null ? o.projectTtlMs : PROJECT_TTL_MS
  // doneTtlMs 缺省跟随 projectTtlMs（显式传 projectTtlMs 的测试/调用方同时支配两态，
  // 否则「传短 TTL 却不生效」会静默坑人）；只有走生产默认值时才取更短的
  // PROJECT_DONE_TTL_MS（已完成项目快速淡出）。
  const doneTtlMs = o.doneTtlMs != null ? o.doneTtlMs
    : (o.projectTtlMs != null ? projectTtlMs : PROJECT_DONE_TTL_MS)
  const staleMs = o.staleMs != null ? o.staleMs : MCP_BRIDGE_STALE_MS
  const ids = Array.isArray(o.ids) && o.ids.length ? o.ids.slice() : PROVIDER_IDS.slice()
  const listPresetSessions = typeof o.listPresetSessions === 'function' ? o.listPresetSessions : null
  const isSuccess = typeof o.isSuccessStatus === 'function' ? o.isSuccessStatus : null
  const readMcpFile = typeof o.readMcpFile === 'function' ? o.readMcpFile : null

  // 每 provider 独立桶：projects / sessionLeases / 租约 / 单调序号
  const buckets = Object.create(null)
  let seqCounter = 0
  for (const id of ids) {
    buckets[id] = { projects: Object.create(null), sessionLeases: Object.create(null), presetActiveUntil: 0, lastModeAt: 0 }
  }

  function okStatus(id, st) {
    if (isSuccess) { try { return !!isSuccess(id, st) } catch (e) {} }
    return String(st) === 'SUCCESS'
  }

  function ensure(b, cwd) {
    const key = String(cwd || '')
    let p = b.projects[key]
    if (!p) {
      const keys = Object.keys(b.projects)
      if (keys.length >= MAX_PROJECTS) {
        const idle = keys.filter((k) => !b.projects[k].running)
        if (idle.length) {
          const victim = idle.sort((a, x) => (b.projects[a].updatedAt || 0) - (b.projects[x].updatedAt || 0))[0]
          delete b.projects[victim]
        }
      }
      p = { cwd: key, name: projectName(key), state: 'idle', running: 0, current: null, trail: [], lastStatus: null, lastAt: 0, lastSessionId: null, lastBackend: null, fallbackActive: false, runs: 0, totalTokens: 0, updatedAt: 0, seq: ++seqCounter }
      b.projects[key] = p
    }
    return p
  }

  function mergeSnapshot(id, snap) {
    const b = buckets[id]
    if (!b || !snap) return
    const list = Array.isArray(snap.projects) ? snap.projects : (snap.cwd ? [snap] : [])
    for (const src of list) {
      if (!src || !src.cwd) continue
      const p = ensure(b, src.cwd)
      const srcAt = Number(src.updatedAt) || 0
      if (src.name) p.name = src.name
      if (typeof src.running === 'number') p.running = src.running
      if (src.current !== undefined) p.current = src.current
      if (Array.isArray(src.trail)) p.trail = src.trail.slice(-12)
      if (src.lastStatus) p.lastStatus = src.lastStatus
      if (src.lastAt) p.lastAt = Number(src.lastAt) || p.lastAt
      if (src.lastSessionId) p.lastSessionId = src.lastSessionId
      if (src.lastBackend) p.lastBackend = src.lastBackend
      if (src.fallbackActive !== undefined) p.fallbackActive = !!src.fallbackActive
      if (typeof src.runs === 'number') p.runs = src.runs
      if (typeof src.totalTokens === 'number') p.totalTokens = src.totalTokens
      // state 是派生字段：外部快照只接受它作「运行中」提示，其余本地重算，
      // 避免陈旧/不一致的 state 把灯画错颜色（mimo ACCEPTED 被当 failed 的坑）。
      if (src.state === 'running') p.state = 'running'
      else if (!p.running) p.state = okStatus(id, p.lastStatus) ? 'ok' : (p.fallbackActive ? 'fallback' : (p.lastStatus ? 'failed' : 'idle'))
      p.seq = ++seqCounter
      p.updatedAt = srcAt || now()
    }
  }

  // <id>/mode 事件：active:true 续租（可选带 sessionId 记会话租约）；否则熄灭。
  function onMode(id, payload) {
    const b = buckets[id]
    if (!b) return
    try {
      const sid = payload && typeof payload.sessionId === 'string' && payload.sessionId ? payload.sessionId : null
      if (payload && payload.active) {
        b.presetActiveUntil = now() + ttlMs
        b.lastModeAt = now()
        if (sid) {
          b.sessionLeases[sid] = now() + ttlMs
          const leaseIds = Object.keys(b.sessionLeases)
          if (leaseIds.length > MAX_SESSIONS) {
            leaseIds.sort((a, x) => b.sessionLeases[a] - b.sessionLeases[x])
            for (let i = 0; i < leaseIds.length - MAX_SESSIONS; i++) delete b.sessionLeases[leaseIds[i]]
          }
        }
      } else if (sid) {
        delete b.sessionLeases[sid]
        if (Object.keys(b.sessionLeases).length === 0) b.presetActiveUntil = 0
      } else { b.presetActiveUntil = 0 }
    } catch (e) { }
  }

  function topOf(list) {
    // 顶层聚合只认「最近一次活动」那一个项目，不用 OR 抬历史 fallback（否则
    // 一个早已回退的陈旧项目永久把灯涂成琥珀）。排序确定：seq > updatedAt > cwd。
    let top = null
    for (const p of list) {
      if (!top) { top = p; continue }
      if ((p.seq || 0) !== (top.seq || 0)) { if ((p.seq || 0) > (top.seq || 0)) top = p; continue }
      if ((p.updatedAt || 0) !== (top.updatedAt || 0)) { if ((p.updatedAt || 0) > (top.updatedAt || 0)) top = p; continue }
      if (String(p.cwd) > String(top.cwd)) top = p
    }
    return top
  }

  function bucketSnapshot(id) {
    const b = buckets[id]
    if (!b) return { state: 'idle', running: 0, projects: [], presetActive: false, presetSessions: [], lastModeAt: 0 }
    // MCP 子进程快照（响应时读盘；客户端本就轮询，天然限频）
    if (readMcpFile) {
      try {
        const raw = readMcpFile(id)
        const norm = normalizeMcpBridge(raw, now(), staleMs)
        if (norm && Array.isArray(norm.projects)) mergeSnapshot(id, { projects: norm.projects })
      } catch (e) { }
    }
    const t = now()
    // 会话名单 = 实时枚举（权威）∪ preset 上报租约（兜底）
    const seen = Object.create(null)
    const presetSessions = []
    if (listPresetSessions) {
      try {
        const live = listPresetSessions(id)
        if (Array.isArray(live)) for (const sid of live) { if (typeof sid === 'string' && sid && !seen[sid]) { seen[sid] = 1; presetSessions.push(sid) } }
      } catch (e) { }
    }
    for (const sid of Object.keys(b.sessionLeases)) {
      if (t < b.sessionLeases[sid]) { if (!seen[sid]) { seen[sid] = 1; presetSessions.push(sid) } }
      else delete b.sessionLeases[sid]
    }
    const presetActive = t < b.presetActiveUntil || presetSessions.length > 0
    const list = Object.keys(b.projects).map((k) => b.projects[k]).sort((a, x) => (x.updatedAt || 0) - (a.updatedAt || 0))
    let running = 0
    for (const p of list) running += p.running || 0
    const isStale = (p) => {
      if (p.running > 0) return false
      const at = Number(p.updatedAt) || Number(p.lastAt) || 0
      if (!at) return false
      // 已收口（有终态）的项目走短 TTL → 完成后快速淡出；
      // 仍无终态的（长时间运行中的间隔、或从未跑完）保持长 TTL 防抖。
      const ttl = p.lastStatus ? doneTtlMs : projectTtlMs
      return (t - at) > ttl
    }
    // 顶层聚合只看新鲜（未 stale）项目：陈旧历史不再决定灯色（0.2.1 修复「指示灯长期
    // 存在」的服务端半边 —— 客户端半边在 pill 过滤；无新鲜项目时顶层回落 idle）。
    const freshList = list.filter((p) => !isStale(p))
    const top = topOf(freshList)
    const lastStatus = top ? top.lastStatus : null
    const fallbackActive = top ? !!top.fallbackActive : false
    const state = running > 0 ? 'running' : (lastStatus ? (okStatus(id, lastStatus) ? 'ok' : (fallbackActive ? 'fallback' : 'failed')) : (fallbackActive ? 'fallback' : 'idle'))
    return {
      state, running, lastStatus,
      lastAt: top ? (top.lastAt || 0) : 0,
      lastSessionId: top ? top.lastSessionId : null,
      lastBackend: top ? top.lastBackend : null,
      fallbackActive, presetActive, presetSessions, lastModeAt: b.lastModeAt,
      projects: list.map((p) => ({
        cwd: p.cwd, name: p.name || projectName(p.cwd), provider: id, state: p.state, running: p.running,
        current: p.current, trail: p.trail, lastStatus: p.lastStatus, lastAt: p.lastAt,
        lastSessionId: p.lastSessionId, lastBackend: p.lastBackend, fallbackActive: p.fallbackActive,
        runs: p.runs, totalTokens: p.totalTokens, updatedAt: p.updatedAt, stale: isStale(p)
      }))
    }
  }

  function snapshot() {
    const providers = Object.create(null)
    for (const id of ids) providers[id] = bucketSnapshot(id)
    return { updatedAt: now(), providers }
  }

  return { ids, mergeSnapshot, onMode, bucketSnapshot, snapshot, buckets }
}

// ── Cordis 插件面 ─────────────────────────────────────────────────────────────
export const name = 'cli-bridge-indicator'
export const inject = []

function jsonRes(res, code, obj) {
  try { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)) } catch (e) { }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('body too large')); try { req.destroy() } catch (e) {} ; return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

// ── MCP 快照读盘工厂（可脱离 Cordis/真实 fs 单测；apply() 只注入 home）──────────
// opts: { home, joinFn?, fs? } → readMcpFile(id) → payload|null
// 新文件名 cli-bridge-mcp-<id>.json 优先；旧包名兼容（并存期旧 MCP/dynamic 形态仍写老路径）：
//   agy      <home>/plugins/agy-indicator/mcp-live.json（旧包 1.5.13 引入、1.6.2 修
//            DSH_HOME 锚定；AGY_MCP_LIVE_FILE 只是旧 server 写侧覆盖，读侧无需跟随）
//   codebuddy <home>/codebuddy-indicator-mcp.json
//   mimo     <home>/plugins/mimo-indicator/mcp-live.json
export const LEGACY_MCP_FILES = {
  agy: ['plugins', 'agy-indicator', 'mcp-live.json'],
  codebuddy: ['codebuddy-indicator-mcp.json'],
  mimo: ['plugins', 'mimo-indicator', 'mcp-live.json']
}
export function createMcpFileReader(opts) {
  const o = opts || {}
  const home = o.home
  const joinFn = typeof o.joinFn === 'function' ? o.joinFn : join
  const fsImpl = o.fs || { existsSync, readFileSync }
  if (!home) return () => null
  return function readMcpFile(id) {
    const legacy = LEGACY_MCP_FILES[id]
    const candidates = [joinFn(home, 'cli-bridge-mcp-' + id + '.json')]
      .concat(legacy ? [joinFn(home, ...legacy)] : [])
    for (const p of candidates) {
      try {
        if (!fsImpl.existsSync(p)) continue
        const data = JSON.parse(fsImpl.readFileSync(p, 'utf8'))
        // 兼容 mimo/agy 旧格式 {writtenAt, projects}
        if (data && Number(data.writtenAt) && !data.updatedAt) { data.updatedAt = data.writtenAt }
        return data
      } catch (e) { }
    }
    return null
  }
}

export function apply(ctx) {
  const home = detectDshHome()
  // 构造三个描述符只为拿元信息（isSuccessStatus/backends 等纯逻辑）；失败不致命。
  let descriptors = Object.create(null)
  for (const id of PROVIDER_IDS) { try { descriptors[id] = createProvider(id, { env: process.env }) } catch (e) { descriptors[id] = null } }

  function listPresetSessions(id) {
    try {
      const d = descriptors[id]
      if (!d || !d.presetId) return []
      // 0.10.0：唯一预设 cli-bridge-first 覆盖所有启用家（各家 presetId 都是它）。
      // 未启用的家不该被算成「本会话该家优先」→ 用调度 order 过滤。
      try {
        const snap0 = effectiveSettings({ env: process.env })
        const order0 = schedulingOf(snap0, { env: process.env }).order
        if (Array.isArray(order0) && order0.indexOf(id) < 0) return []
      } catch (e) { /* 调度读不到 → 不过滤 */ }
      const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
      const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined
      if (!agents || typeof agents.list !== 'function') return []
      if (!presets || typeof presets.composedPreset !== 'function') return []
      const out = []
      for (const agent of agents.list()) {
        try {
          if (!agent || !agent.ctx) continue
          if (presets.composedPreset(agent.ctx) !== d.presetId) continue
          const sid = agent.id || (agent.session && agent.session.id)
          if (typeof sid === 'string' && sid) out.push(sid)
        } catch (e) { }
      }
      return out
    } catch (e) { return [] }
  }

  // MCP 快照读盘：新文件名优先，旧包文件名兼容（并存期旧包 dynamic/MCP 形态仍在写老路径）。
  // 表与读盘逻辑见 createMcpFileReader（可注入 fs/join，keystone 测试直接锁三旧路径）。
  const readMcpFile = createMcpFileReader({ home })

  function isSuccessStatus(id, st) {
    const d = descriptors[id]
    if (d && typeof d.isSuccessStatus === 'function') { try { return d.isSuccessStatus(st) } catch (e) { } }
    return String(st) === 'SUCCESS' || String(st) === 'ACCEPTED'
  }

  const st = createIndicatorState({ listPresetSessions, readMcpFile, isSuccessStatus })

  // 事件通道（preset 形态）+ 兼容服务通道（dynamic 形态）。
  for (const id of st.ids) {
    try {
      ctx.on(id + '/status', (payload) => {
        const snap = payload && typeof payload === 'object' && payload.snapshot ? payload.snapshot : payload
        st.mergeSnapshot(id, snap)
      })
    } catch (e) { }
    try { ctx.on(id + '/mode', (payload) => st.onMode(id, payload)) } catch (e) { }
  }
  const collector = {
    mergeSnapshot(id, snap) { st.mergeSnapshot(id, snap) },
    markMode(id) { st.onMode(id, { active: true }) }
  }
  try { ctx.provide('cliBridgeCollector', collector) } catch (e) { }
  for (const id of st.ids) {
    try {
      ctx.provide(id + 'Collector', {
        mergeSnapshot(snap) { st.mergeSnapshot(id, snap) },
        markMode() { st.onMode(id, { active: true }) }
      })
    } catch (e) { }
  }

  // 声明制 preset 注册（新 DSH；旧 DSH 注入器挂起零副作用）。
  try { declareBridgePresets(ctx, { descriptors }) } catch (e) { }

  // HTTP 路由：单一路由 + 三个旧路由（各返回自己的桶）+ 设置路由 + agy 额度（可选）。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (webCtx) => {
      const ws = webCtx.get('webServer')
      if (!ws || typeof ws.register !== 'function') return
      webCtx.effect(() => ws.register({
        kind: 'exact', path: '/cli-bridge/status',
        handler: async (req, res) => {
          const out = st.snapshot()
          // 调度快照（每次轮询现读文件 → 改完即见，无需重启灯）；失败不影响状态本体。
          try {
            const snap = effectiveSettings({ env: process.env })
            const sched = schedulingOf(snap, { env: process.env })
            const labels = Object.create(null)
            for (const id of PROVIDER_IDS) labels[id] = (descriptors[id] && descriptors[id].label) || id
            out.scheduling = { enabled: sched.enabled, priority: sched.priority, order: sched.order, all: PROVIDER_IDS.slice(), labels }
          } catch (e) { }
          jsonRes(res, 200, out)
        }
      }, 'cli-bridge: status route'))
      for (const id of st.ids) {
        webCtx.effect(() => ws.register({
          kind: 'exact', path: '/' + id + '-indicator/status',
          handler: async (req, res) => jsonRes(res, 200, st.bucketSnapshot(id))
        }, 'cli-bridge: legacy status ' + id))
      }
      webCtx.effect(() => ws.register({
        kind: 'exact', path: '/cli-bridge/settings',
        handler: (req, res) => {
          const method = String((req && req.method) || 'GET').toUpperCase()
          if (method === 'GET' || method === 'HEAD') {
            try { jsonRes(res, 200, settingsView({ env: process.env })) }
            catch (e) { jsonRes(res, 500, { error: String(e && e.message || e) }) }
            return
          }
          if (method !== 'POST') { jsonRes(res, 405, { error: 'method not allowed' }); return }
          readBody(req, 64 * 1024).then((text) => {
            const parsed = parseSettingsBody(text, { env: process.env })
            if (!parsed.ok) { jsonRes(res, 400, { error: parsed.error }); return }
            const written = writeSettingsFile(parsed.value, { env: process.env })
            if (!written.ok) { jsonRes(res, 500, { error: written.error }); return }
            jsonRes(res, 200, { ok: true, settings: settingsView({ env: process.env }) })
          }).catch((e) => jsonRes(res, 400, { error: String(e && e.message || e) }))
        }
      }, 'cli-bridge: settings route'))
      // 手动拉取可用项（契约 §3.2）：面板**不自动探测**，用户点按钮才走到这里。
      // 业务失败一律 HTTP 200 + { ok:false, error }，不用 4xx/5xx —— 否则前端容易把
      // 「没拉到」误当网络故障静默吞掉（本项目模型清单反复踩的坑）。
      webCtx.effect(() => ws.register({
        kind: 'exact', path: '/cli-bridge/settings/models',
        handler: (req, res) => {
          const method = String((req && req.method) || 'GET').toUpperCase()
          if (method !== 'POST') { jsonRes(res, 405, { error: 'method not allowed' }); return }
          readBody(req, 16 * 1024).then(async (text) => {
            let provider = ''
            try { provider = String((JSON.parse(text || '{}') || {}).provider || '') } catch (e) {
              jsonRes(res, 200, { ok: false, provider: '', error: 'request body is not valid JSON' }); return
            }
            if (!provider || PROVIDER_IDS.indexOf(provider) < 0) {
              jsonRes(res, 200, { ok: false, provider: provider, error: 'unknown provider ' + JSON.stringify(provider) + '; expected one of ' + PROVIDER_IDS.join(', ') })
              return
            }
            let d = null
            // 注入 nodeChild：refreshModels 需要真的 spawn CLI 子进程去拉模型
            // （agy 走额度脚本、codebuddy 走无效模型探测、opencode 走 models 子命令）。
            // 只给 process 会让这些实现报「no spawn capability」—— 面板上表现为
            // 「点了拉取但永远拿不到」，而原因藏在一层依赖注入里。
            try {
              const nodeChild = await import('node:child_process')
              // nodeFs 也要注入：诊断要判断「装了桌面版但没有 CLI」这类环境事实，
              // 没有 fs 就只能说「找不到 mcode」，用户无从判断该装什么。
              const nodeFs = await import('node:fs')
              d = createProvider(provider, { env: process.env, process, nodeChild, nodeFs })
            } catch (e) {
              jsonRes(res, 200, { ok: false, provider: provider, error: 'provider load failed: ' + String(e && e.message || e) }); return
            }
            const fn = d && d.settings && d.settings.refreshModels
            if (typeof fn !== 'function') {
              jsonRes(res, 200, { ok: false, provider: provider, error: 'provider "' + provider + '" does not implement settings.refreshModels()' }); return
            }
            // 生效设置是扁平结构：snap[providerId] = 该 provider 的分区（见 settings.mjs normalizeAll）。
            const snap = effectiveSettings({ env: process.env })
            const sec = (snap && snap[provider]) || {}
            try {
              const r = (await fn(sec, process.env)) || {}
              if (!r.ok || !Array.isArray(r.ids) || !r.ids.length) {
                jsonRes(res, 200, {
                  ok: false, provider: provider, source: r.source || null,
                  error: r.error || 'provider returned no items'
                })
                return
              }
              const labels = (r.labels && typeof r.labels === 'object') ? r.labels : {}
              jsonRes(res, 200, {
                ok: true, provider: provider, source: r.source || null,
                options: r.ids.map((id) => ({ value: String(id), label: String(labels[id] || id) }))
              })
            } catch (e) {
              jsonRes(res, 200, { ok: false, provider: provider, error: 'refreshModels threw: ' + String(e && e.message || e) })
            }
          }).catch((e) => jsonRes(res, 200, { ok: false, provider: '', error: String(e && e.message || e) }))
        }
      }, 'cli-bridge: settings models route'))
      // agy 额度（可选增强，脚本缺失返回 { ok:false }）
      webCtx.effect(() => ws.register({
        kind: 'exact', path: '/agy-indicator/quota',
        handler: async (req, res) => { agyQuota(res); }
      }, 'cli-bridge: agy quota route'))
      // 版本总览（GET /cli-bridge/versions）—— 总设置页的「安装/升级」按钮数据源。
      //
      // 一次返回全部 14 家的状态，避免面板为每家发一个请求（14 次串行会很慢）。
      // 每家探测两件事：本地版本（`<bin> --version`）与 npm 最新版（`npm view`）。
      // 全部并发 + 各自超时，最坏情况等于单个超时（5~8s），不是累加。
      //
      // 缓存 60s：这页会被反复打开，但版本不会秒级变化。带 force=1 可绕过。
      webCtx.effect(() => ws.register({
        kind: 'exact', path: '/cli-bridge/versions',
        handler: (req, res) => {
          const method = String((req && req.method) || 'GET').toUpperCase()
          if (method !== 'GET' && method !== 'POST') { jsonRes(res, 405, { error: 'method not allowed' }); return }
          const force = /[?&]force=1/.test(String((req && req.url) || ''))
          const now = Date.now()
          if (!force && versionsCache.at && now - versionsCache.at < 60000 && versionsCache.data) {
            jsonRes(res, 200, Object.assign({}, versionsCache.data, { cached: true }))
            return
          }
          Promise.all(PROVIDER_IDS.map(async (id) => {
            let d = null
            try {
              const nodeChild = await import('node:child_process')
              const nodeFs = await import('node:fs')
              d = createProvider(id, { env: process.env, process, nodeChild, nodeFs })
            } catch (e) {
              return { id, installed: false, local: null, latest: null, state: 'absent', error: 'provider load failed' }
            }
            let spec = null
            try { spec = normalizeInstallSpec(d && d.install) } catch (e) { spec = null }
            // 按候选列表逐个试，第一个能报出版本号的即采用。
            // 单个候选失败（PATH 上没有这个名字）不代表没装 —— 见 versionProbeCandidates 的注释。
            let local = { installed: false, version: null, raw: '' }
            let cands = []
            try { cands = versionProbeCandidates(id, d) } catch (e) { cands = [] }
            for (const c of cands) {
              const r = await probeLocalVersion(c, {})
              if (r && r.installed) { local = r; break }
              // 记下最后一次尝试的原始输出，便于诊断（例如「命令存在但不是 CLI」）
              if (!local.raw) local = r || local
            }
            // 只有 npm 安装方式才有可比的「最新版」。manual / powershell 没有中央版本源，
            // 不报「有更新」——不确定比谎报更糟。
            let latest = null
              let latestErr = null
              // versionSource === null：provider 明确声明「没有可比的中央版本源」。
              // 典型是 mimo —— 它的版本号语义是插件版本，npm 上同名包是另一个产品线，
              // 拿它比对版本会得出「0.1.18 → 0.8.8 有更新」这种错误结论。
              // 不查 → latest 保持 null → 面板只显示本地版本，不给升级按钮。
              const noVersionSource = d && d.versionSource === null
              if (!noVersionSource && spec && spec.kind === 'npm' && spec.package) {
                const r = await probeNpmLatest(spec.package, {})
                if (r.ok) latest = r.latest
                else latestErr = r.error
            }
            const dec = decideVersionState({ installed: local.installed, local: local.version, latest })
            return {
              id,
              label: (d && d.label) || id,
              installed: local.installed,
              local: local.version,
              latest,
              state: dec.state,
              badge: dec.badge,
              // install 声明 → 面板决定按钮文案（安装 / 升级）
              install: spec ? { kind: spec.kind, package: spec.package || null, bin: spec.bin || null, manual: spec.kind === 'manual' } : null,
              note: (spec && spec.note) || null,
              // 调用方式与协议：总设置页要能看到每家支持什么。
              // 数据直接来自 provider 的 transports 声明，不在 UI 里另写一份映射。
              transports: summarizeTransports(d),
              error: local.error || latestErr || null
            }
          })).then((rows) => {
            const payload = { ok: true, at: now, providers: rows }
            versionsCache.at = now
            versionsCache.data = payload
            jsonRes(res, 200, payload)
          }).catch((e) => {
            jsonRes(res, 200, { ok: false, error: String(e && e.message || e) })
          })
        }
      }, 'cli-bridge: versions route'))
      // 一键安装（POST /cli-bridge/install { provider, dryRun? }）
      //
      // 只在用户**显式点按钮**时才跑，绝不在挂载时自动执行。
      // 返回里必须带实际命令行与输出尾部：安装失败时要让人能自己复核，
      // 而不是给一句「安装失败，请重试」。
      webCtx.effect(() => ws.register({
        kind: 'exact', path: '/cli-bridge/install',
        handler: (req, res) => {
          const method = String((req && req.method) || 'GET').toUpperCase()
          if (method !== 'POST') { jsonRes(res, 405, { error: 'method not allowed' }); return }
          readBody(req, 8 * 1024).then(async (text) => {
            let body = {}
            try { body = JSON.parse(text || '{}') || {} } catch (e) {
              jsonRes(res, 200, { ok: false, error: 'request body is not valid JSON' }); return
            }
            const provider = String(body.provider || '')
            const dryRun = body.dryRun === true
            if (!provider || PROVIDER_IDS.indexOf(provider) < 0) {
              jsonRes(res, 200, { ok: false, provider, error: 'unknown provider ' + JSON.stringify(provider) })
              return
            }
            let d = null
            try {
              const nodeChild = await import('node:child_process')
              const nodeFs = await import('node:fs')
              d = createProvider(provider, { env: process.env, process, nodeChild, nodeFs })
            } catch (e) {
              jsonRes(res, 200, { ok: false, provider, error: 'provider load failed: ' + String(e && e.message || e) })
              return
            }
            let spec = null
            try {
              spec = normalizeInstallSpec(d && d.install)
            } catch (e) {
              jsonRes(res, 200, { ok: false, provider, error: String(e && e.message || e) })
              return
            }
            if (!spec) {
              // 没有安装声明的 provider（ZCode / Trae 只有 GUI）—— 明确说明，不给假按钮。
              jsonRes(res, 200, {
                ok: false, provider, supported: false,
                error: 'provider "' + provider + '" 没有声明一键安装方式（它可能只有 GUI，没有可安装的 CLI）。'
              })
              return
            }
            let cmd = null
            try {
              cmd = buildInstallCommand(spec, process.env)
              // self-update 方式：把命令名换成真实可执行路径。
              // `mimo upgrade` 里的 mimo 在 PATH 上是 .exe/.ps1 垫片，直接 spawn
              // 会 EINVAL（与 npm.cmd 同一个坑）。用 provider 自己的解析器拿真实路径。
              if (cmd.selfUpdate) {
                let prefix = null
                try {
                  const cands = versionProbeCandidates(provider, d)
                  if (cands.length) prefix = cands[0]
                } catch (e) { prefix = null }
                if (prefix) {
                  const resolved = resolveSelfUpdateArgv(cmd, prefix)
                  cmd = resolved
                }
              }
            } catch (e) {
              jsonRes(res, 200, { ok: false, provider, error: String(e && e.message || e) })
              return
            }
            // manual：不执行，只把说明带回去让面板展示。
            if (cmd.manual || !cmd.argv) {
              jsonRes(res, 200, {
                ok: false, provider, supported: true, manual: true,
                display: cmd.display, note: spec.note || ''
              })
              return
            }
            if (dryRun) {
              jsonRes(res, 200, { ok: true, provider, dryRun: true, display: cmd.display, note: spec.note || '' })
              return
            }
            // 后台执行：立刻返回 jobId，前端轮询 /cli-bridge/install/status。
            //
            // 为什么不等到底：npm 全局安装与官方脚本下载都可能跑几分钟（cursor 就是
            // 长时间无响应的典型）。同步等待时前端只有一个转圈的按钮，用户分不清
            // 「在跑」和「卡死」。异步 + 轮询能显示真实阶段与输出。
            const existing = installJobs[provider]
            if (existing && existing.phase === 'running') {
              jsonRes(res, 200, { ok: true, provider, alreadyRunning: true, job: jobSnapshot(provider) })
              return
            }
            const nodeChild = await import('node:child_process')
            const job = {
              phase: 'running',
              startedAt: Date.now(),
              display: cmd.display,
              tail: '',
              ok: null,
              error: null,
              bin: spec.bin || null,
              note: spec.note || ''
            }
            installJobs[provider] = job
            try {
              const child = nodeChild.spawn(cmd.argv[0], cmd.argv.slice(1), {
                cwd: process.env.USERPROFILE || process.cwd(),
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
                shell: cmd.shell === true
              })
              let so = ''
              let se = ''
              let killed = false
              const timer = setTimeout(() => {
                killed = true
                try { child.kill() } catch (e) { /* ignore */ }
              }, 900000) // 15 分钟：官方脚本 + 慢网络
              const pushTail = () => {
                // 只保留尾部：整段 npm 输出可能几百行，前端放不下也用不到
                const all = (so + (se ? '\n' + se : '')).trim().split(/\r?\n/)
                job.tail = all.slice(-40).join('\n')
              }
              child.stdout.on('data', (b) => { so += b; pushTail() })
              child.stderr.on('data', (b) => { se += b; pushTail() })
              child.on('error', (e) => {
                clearTimeout(timer)
                job.phase = 'done'
                job.ok = false
                job.error = 'spawn: ' + String(e && e.message || e)
                job.finishedAt = Date.now()
              })
              child.on('close', (code) => {
                clearTimeout(timer)
                const summary = summarizeInstallOutput(so, se, killed ? -1 : code)
                job.phase = 'done'
                job.ok = killed ? false : summary.ok
                job.error = killed ? '安装超时（15 分钟）' : null
                job.basedOn = summary.basedOn
                job.detail = summary.detail
                pushTail()
                job.finishedAt = Date.now()
                // 装完让版本缓存失效，下次打开面板立刻看到新版本
                if (job.ok) versionsCache = { at: 0, data: null }
              })
            } catch (e) {
              job.phase = 'done'
              job.ok = false
              job.error = 'spawn: ' + String(e && e.message || e)
              job.finishedAt = Date.now()
            }
            jsonRes(res, 200, { ok: true, provider, started: true, job: jobSnapshot(provider) })
          }).catch((e) => jsonRes(res, 200, { ok: false, error: String(e && e.message || e) }))
        }
      }, 'cli-bridge: install route'))
      // 安装进度查询（GET /cli-bridge/install/status?provider=xxx）
      //
      // 前端每 ~1.2s 拉一次，拿到 phase/tail/elapsedMs 渲染进度条。
      // 任务不存在返回 { ok:true, job:null }（不是 404）—— 前端据此停止轮询。
      webCtx.effect(() => ws.register({
        kind: 'exact', path: '/cli-bridge/install/status',
        handler: (req, res) => {
          const u = String((req && req.url) || '')
          const q = u.indexOf('?') >= 0 ? u.slice(u.indexOf('?') + 1) : ''
          const params = new URLSearchParams(q)
          const provider = String(params.get('provider') || '')
          if (!provider) { jsonRes(res, 200, { ok: false, error: 'provider 必填' }); return }
          jsonRes(res, 200, { ok: true, provider, job: jobSnapshot(provider) })
        }
      }, 'cli-bridge: install status route'))
    })
  }
}

let quotaCache = { at: 0, data: null }

/** 版本总览缓存（60s）：面板反复打开时不必每次都 spawn 14 个进程。 */

/**
 * 安装/升级任务表（provider id → 任务状态）。
 *
 * 为什么需要它：npm 全局安装与官方脚本下载都可能跑几分钟。如果 POST 直接等
 * 到底再返回，前端只能显示一个转圈的按钮，用户不知道是卡住了还是还在跑。
 * 改成「启动即返回 + 轮询状态」，就能显示真实的安装阶段与输出尾部。
 */
const installJobs = Object.create(null)

/**
 * 把内部任务状态压成一个只读快照（前端轮询用）。
 *
 * 刻意不返回 ChildProcess 句柄：跨请求传进程对象既没必要也不安全。
 * elapsedMs 让前端能显示「已用 3:42」这类可感知的进度。
 */
function jobSnapshot(provider) {
  const j = installJobs[provider]
  if (!j) return null
  const now = Date.now()
  return {
    provider,
    phase: j.phase,
    display: j.display || '',
    tail: j.tail || '',
    ok: j.ok,
    error: j.error || null,
    basedOn: j.basedOn || null,
    detail: j.detail || null,
    bin: j.bin || null,
    note: j.note || null,
    elapsedMs: (j.finishedAt || now) - (j.startedAt || now)
  }
}
let versionsCache = { at: 0, data: null }

/**
 * 取某个 provider 的可执行前缀，用于 `--version` 探测。
 *
 * 各家导出自己的解析函数，但命名不统一，且手写的 8 家走 runner 内部解析。
 * 这里按命名约定去找，找不到就退回 exeName（让 PATH 解析）。
 * version 探测只需要「能跑 --version 的东西」，退路足够好。
 */
function resolveProviderExePrefix(id, d) {
  if (!d) return null
  const binEnv = Array.isArray(d.binEnvVars) ? d.binEnvVars : []
  for (const k of binEnv) {
    const v = String(process.env[k] || "").trim()
    if (v) return /\.(mjs|cjs|js)$/i.test(v) ? [process.execPath, v] : [v]
  }
  // dsh / pi 这类有 bin.js 的：优先用它们自己的解析（能处理 node + js 组合）
  const resolverName = id + "ResolveExePrefix"
  if (typeof d[resolverName] === "function") {
    try {
      const r = d[resolverName](process.env, "")
      if (Array.isArray(r) && r.length && r[0]) return r
    } catch (e) { /* 退回下面 */ }
  }
  const exe = String(d.exeName || "").trim()
  return exe ? [exe] : null
}

/**
 * 版本探测的候选前缀列表（按顺序试，第一个能跑出 semver 的即采用）。
 *
 * 为什么需要多个：exeName 是「桥接 spawn 时用的名字」，不一定等于「用户 PATH 上的
 * 命令」。实测踩到的例子：
 *   - opencode 的 exeName 是 opencode-cli，但 PATH 上装的是 opencode
 *     （npm 包 opencode-ai 提供的 bin 就叫 opencode），只用 exeName 永远探不到
 *   - dsh 在桌面版里没有全局命令，只有 backend 下的 bin.js
 * 所以把「自己的解析器 → 环境变量 → exeName → 常见别名」都列上。
 */
/**
 * 把 provider 的 transports 声明整理成面板可直接渲染的形状。
 *
 * 目的：总设置页要让用户**一眼看出每家支持什么调用方式/协议** ——
 * 是 ACP（标准 JSON-RPC）还是只支持 exec（自家的 JSON-lines），
 * 以及 ACP 是 CLI 自带还是靠适配器、有没有经过真实握手。
 *
 * 这几个区分不是学术细节：
 *   - ACP 是跨客户端标准协议，互通性最好；
 *   - exec 是各家自带格式，桥接要按家适配；
 *   - 「文档依据」意味着没在本机握手过，可能装的是别的版本。
 * 全都要显示出来，不能只写一个「支持」。
 */
function summarizeTransports(d) {
  const t = (d && d.transports) || {}
  const out = { acp: null, exec: null }
  if (t.acp) {
    const a = t.acp
    const viaAdapter = !!a.adapter
    out.acp = {
      // 人看的调用方式：CLI 自带旗标 / 适配器名
      command: Array.isArray(a.argv) && a.argv.length ? String(d.exeName || '') + ' ' + a.argv.join(' ') : (viaAdapter ? a.adapter : ''),
      adapter: viaAdapter ? a.adapter : null,
      adapterPackage: a.adapterPackage || null,
      protocol: a.protocol || 'acp-json-rpc',
      // verified 日期 = 真机握手过；source:'docs' = 依据官方目录
      verified: a.verified || null,
      source: a.source || (a.verified ? 'verified' : 'unknown')
    }
  }
  if (t.exec && t.exec.protocol && t.exec.protocol !== 'none') {
    out.exec = { protocol: t.exec.protocol }
  }
  return out
}
function versionProbeCandidates(id, d) {
  const out = []
  const push = (v) => {
    if (!v) return
    const key = Array.isArray(v) ? v.join(" ") : String(v)
    if (!out.some((x) => (Array.isArray(x) ? x.join(" ") : String(x)) === key)) out.push(v)
  }
  if (!d) return out
  const bareNames = /^(dsh|pi|zcode|qodercli|cursor-agent|trae-cn|opencode-cli)$/

  // 0) provider 自己声明的探测名清单（优先级最高，覆盖 exeName 与用户 PATH 不一致的情况）
  const declared = Array.isArray(d.versionProbeNames) ? d.versionProbeNames : []
  for (const n of declared) {
    // 允许两种形态：
    //   字符串          → 裸命令名或单文件路径，包成 [v]
    //   数组            → 已解析好的前缀（如 [node, zcode.cjs]），原样使用
    // 数组形态是必需的：.cjs/.js 在 Windows 上没有文件关联，直接 spawn 会
    // 立刻退出且无输出（探测报 "no output"），必须经 node 跑。
    if (Array.isArray(n)) {
      const parts = n.map((x) => String(x == null ? '' : x)).filter(Boolean)
      if (parts.length) push(parts)
    } else {
      const v = String(n || '').trim()
      if (v) push([v])
    }
  }

  // 1) provider 自己的解析器（能处理 node + bin.js 的组合）
  const resolverName = id + "ResolveExePrefix"
  if (typeof d[resolverName] === "function") {
    try {
      const r = d[resolverName](process.env, "")
      // 解析器返回裸名时跳过 —— 它只是「让它自己去 PATH 找」，没有信息增量
      // 解析器返回「单个裸名」时跳过 —— 那只是「让它自己去 PATH 找」，没有信息增量。
      // 但 [node, bin.js] 这种两段式必须保留：它把真正的脚本路径带出来了
      // （dsh 桌面版就是这种形态，裸名 dsh 在 PATH 上根本不存在）。
      const isSingleBare = Array.isArray(r) && r.length === 1 && bareNames.test(String(r[0]))
      if (Array.isArray(r) && r.length && r[0] && !isSingleBare) push(r)
    } catch (e) { /* 继续 */ }
  }
  // 2) 环境变量显式指定
  const binEnv = Array.isArray(d.binEnvVars) ? d.binEnvVars : []
  for (const k of binEnv) {
    const v = String(process.env[k] || "").trim()
    if (v) push(/\.(mjs|cjs|js)$/i.test(v) ? [process.execPath, v] : [v])
  }
  // 3) exeName
  const exe = String(d.exeName || "").trim()
  if (exe) push([exe])
  // 4) 常见别名：exeName 去掉 -cli 后缀、或 provider id 本身
  const stripped = exe.replace(/[-_]?cli$/i, "")
  if (stripped && stripped !== exe) push([stripped])
  if (id && id !== exe && id !== stripped) push([id])
  return out
}
function agyQuota(res) {
  // 额度脚本定位：CLI_BRIDGE_AGY_QUOTA 显式覆盖 > 本包内 bin/agy-quota.mjs（由模块
  // 真实路径推导）。绝不硬编码用户桌面路径（历史教训：agy 旧版把
  // C:\Users\lcl\Desktop\agy-first-bridge 写死，换机即坏）。
  let script = process.env.CLI_BRIDGE_AGY_QUOTA || null
  if (!script) {
    try {
      const here = dirname(fileURLToPath(import.meta.url))
      script = join(here, '..', '..', '..', 'bin', 'agy-quota.mjs')
    } catch (e) { }
  }
  if (!script || !existsSync(script)) { jsonRes(res, 200, { ok: false, error: 'quota script not found' }); return }
  const now = Date.now()
  if (quotaCache.data && now - quotaCache.at < 5 * 60 * 1000) { jsonRes(res, 200, quotaCache.data); return }
  import('node:child_process').then(({ execFile }) => {
    execFile('node', [script, '--summary'], { timeout: 60000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      let out
      if (err) out = { ok: false, error: String(err.message || err) }
      else { const m = String(stdout || '').match(/\{[\s\S]*\}/); out = m ? JSON.parse(m[0]) : { ok: false, error: 'no JSON' } }
      quotaCache = { at: Date.now(), data: out }
      jsonRes(res, 200, out)
    })
  }).catch((e) => jsonRes(res, 200, { ok: false, error: String(e && e.message || e) }))
}
