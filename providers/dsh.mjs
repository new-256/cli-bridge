// providers/dsh.mjs — DeepSeek Harness（dsh）CLI。
//
// 用 providers/_scaffold/provider-kit.mjs 声明式接入。
//
// 调用事实（2026-12-14 本机实测 `dsh --version` = 0.2.2-rc.5，`dsh --help` 确认 --profile）：
//   dsh --profile <name> [--json] <prompt>
//
// 本机状态：**可用**。桌面版自带 bin.js（%APPDATA%\DSH Desktop\backend\dsh\...），
// 不需要全局安装 dsh 命令。
//
// ⚠ 注意：本 provider 是「用 dsh 跑任务」，与「本插件运行在 dsh 里」是两件事。
// 前者是把 dsh 当成被调用的 CLI（headless profile），后者是宿主环境。
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { defineProvider } from './_scaffold/provider-kit.mjs'
import { createStatusEngine, createRunner } from '../core/bridge-kit.mjs'

/** dsh 的可执行文件候选（参照项目 Invoke-AdditionalProvider.ps1 L207-213 逐字核对）。 */
export function dshExeCandidates(env) {
  const e = env || {}
  const out = []
  const push = (v) => { const s = String(v || '').trim(); if (s && out.indexOf(s) < 0) out.push(s) }
  push(e.DSH_BIN)
  push(e.DSH_CLI_BIN)
  const appdata = String(e.APPDATA || '')
  if (appdata) {
    push(joinPath(appdata, 'DSH Desktop', 'backend', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'))
  }
  push('dsh')
  return out
}

/** 解析可执行前缀：bin.js 经 node 包装。 */
export function dshResolveExePrefix(env, binPath) {
  const e = env || {}
  const node = process.execPath || 'node'
  const explicit = String(binPath || '').trim()
  if (explicit) {
    return /\.(mjs|cjs|js)$/i.test(explicit) ? [node, explicit] : [explicit]
  }
  for (const c of dshExeCandidates(e)) {
    if (!c || c === 'dsh') continue
    try {
      if (existsSync(c)) return /\.(mjs|cjs|js)$/i.test(c) ? [node, c] : [c]
    } catch { /* 继续 */ }
  }
  return ['dsh']
}

/** dsh 的 profile 名（headless 是参照项目用的那个）。 */
const DEFAULT_PROFILE = 'headless'

export default function defineDsh(deps) {
  const d = deps || {}
  const env = d.env || {}
  let host = {}

  const descriptor = defineProvider({
    id: 'dsh',
    label: 'DSH',
    presetId: 'cli-bridge-first',
    exeName: 'dsh',
    binEnvVars: ['DSH_BIN', 'DSH_CLI_BIN'],
    defaultMode: 'auto',
    unavailableStatus: 'DSH_UNAVAILABLE',

    // dsh 没有 ACP 入口（它是本插件的宿主，不是被桥接的 agent CLI 的 ACP 面）。
    transports: { exec: { protocol: 'json-lines' } },

    runExtraProps: {
      profile: {
        type: 'string',
        description: 'dsh --profile <name>. Defaults to "' + DEFAULT_PROFILE + '". ' +
          'The profile must exist under $DSH_HOME/profiles.'
      }
    },

    buildArgv(exePrefix, args) {
      const o = args || {}
      const argv = Array.isArray(exePrefix) ? exePrefix.slice() : [String(exePrefix)]
      argv.push('--profile', String(o.profile || DEFAULT_PROFILE))
      // --json：让 dsh 输出结构化结果而不是人类可读文本。
      argv.push('--json')
      if (o.sessionId) argv.push('--resume', String(o.sessionId))
      argv.push(String(o.prompt || ''))
      return { argv, mode: 'auto', timeoutSec: Number(o.timeoutSec) > 0 ? Number(o.timeoutSec) : 600 }
    },

    parseJson(raw) {
      const text = String(raw == null ? '' : raw).trim()
      if (!text) return null
      if (text[0] === '{') {
        try { return JSON.parse(text) } catch { /* 逐行 */ }
      }
      let last = null
      for (const line of text.split(/\r?\n/)) {
        const t = line.trim()
        if (!t || t[0] !== '{') continue
        try {
          const j = JSON.parse(t)
          if (j && typeof j === 'object') last = j
        } catch { /* 坏行 */ }
      }
      return last
    },

    buildResult(parsed, ctx) {
      const p = parsed || {}
      const c = ctx || {}
      const text = p.result || p.text || p.response || p.message || ''
      const ok = c.exitCode === 0 || c.exitCode === undefined
      return {
        status: ok ? 'ok' : 'FAILED',
        text: String(text || ''),
        sessionId: p.sessionId || p.session_id || null,
        raw: p
      }
    },

    // 一键安装声明（core/install-kit.mjs 消费）。
    // 面板据此渲染「一键安装」按钮；这里是唯一真相，不要在 UI 里硬编码命令。
    install: {
      kind: 'npm',
      package: '@deepseek-ai/dsh',
      bin: 'dsh',
      note: "DeepSeek Harness CLI。注意：DSH 桌面版已自带 bin.js，通常不需要单独安装。"
    },
    // 版本探测：不在这里声明裸名 —— 桌面版没有全局 dsh 命令，只有 backend 下的
    // bin.js，必须由 dshResolveExePrefix 解析（它会返回 [node, bin.js]）。
    // 若这里写 ['dsh']，探测会先试裸名并失败，掩盖了真正的解析结果。
    settings: {
      keys: ['binPath', 'profile', 'defaultModel', 'backupModels'],
      defaults: () => ({ binPath: '', profile: DEFAULT_PROFILE, defaultModel: '', backupModels: '' }),
      normalize(raw) {
        const s = raw && typeof raw === 'object' ? raw : {}
        const str = (v) => (typeof v === 'string' ? v.trim() : '')
        return {
          binPath: str(s.binPath),
          profile: str(s.profile) || DEFAULT_PROFILE,
          defaultModel: str(s.defaultModel),
          backupModels: str(s.backupModels).split(/[,\n]/).map((x) => x.trim()).filter(Boolean).join(',')
        }
      },
      meta: () => ({
        titleSuffix: 'DSH',
        fields: [
          {
            key: 'binPath', label: '可执行文件路径', type: 'text',
            placeholder: '留空 = 自动探测（桌面版 bin.js / PATH）',
            note: '一般留空。桌面版自带 bin.js，不需要全局安装 dsh 命令。'
          },
          {
            key: 'profile', label: 'profile 名', type: 'text',
            placeholder: DEFAULT_PROFILE,
            note: 'dsh --profile <name>。必须是 $DSH_HOME/profiles 下已存在的 profile；' +
              '留空用 "' + DEFAULT_PROFILE + '"。'
          },
          {
            key: 'defaultModel', label: '默认模型', type: 'select', allowCustom: true,
            placeholder: '留空 = 用 profile 自身配置',
            options: [],
            refresh: { label: '拉取可用模型' },
            note: '点「拉取可用模型」读取 dsh profile 里配置的模型；也可手输。'
          },
          {
            key: 'backupModels', label: '备用模型', type: 'multiselect',
            placeholder: '从「拉取可用模型」里勾选',
            options: [],
            refresh: { label: '拉取可用模型' },
            note: '仅作**手动**备选清单：dsh_run 失败时由你或智能体显式改 model 再重试。'
          }
        ]
      }),
      diagnose(snap) {
        const s = snap && typeof snap === 'object' ? snap : {}
        const lines = []
        const prefix = dshResolveExePrefix(env, s.binPath)
        lines.push('可执行文件: ' + (Array.isArray(prefix) ? prefix.join(' ') : String(prefix)))
        lines.push('profile: ' + (String(s.profile || '').trim() || DEFAULT_PROFILE))
        lines.push('默认模型: ' + (String(s.defaultModel || '').trim() || '(profile 自身配置)'))
        const bk = String(s.backupModels || '').split(',').filter(Boolean)
        lines.push('备用模型: ' + (bk.length ? bk.length + ' 个（手动可选，不自动切换）' : '(未设置)'))
        return lines.join('\n')
      },
      /**
       * 拉取可用模型：读 dsh 的模型相关配置。
       *
       * dsh 没有 `models` 子命令（`--help` 实测：只有 --profile / plugin / 各 app 参数）。
       * 模型由 profile 里的 agent-default-model 插件配置决定，落在
       * $DSH_HOME/profiles/<name>/ 下。探测不到就如实报错。
       */
      refreshModels(settings, envOverride) {
        const e = envOverride || env
        const s = settings && typeof settings === 'object' ? settings : {}
        const profile = String(s.profile || '').trim() || DEFAULT_PROFILE
        // DSH_HOME：环境变量优先，否则桌面版默认位置。
        const home = String(e.DSH_HOME || '').trim() ||
          (e.APPDATA ? joinPath(String(e.APPDATA), 'DSH Desktop', 'dsh-home') : '')
        if (!home) {
          return { ok: false, ids: [], source: 'dsh-profile', error: '无法定位 DSH_HOME（环境变量与 APPDATA 都不可用）' }
        }
        const fs = deps.nodeFs
        if (!fs || typeof fs.existsSync !== 'function') {
          return { ok: false, ids: [], source: 'dsh-profile', error: '宿主没有 fs 能力，无法读取 profile 配置' }
        }

        // profile 候选顺序：用户设置的那个 → headless（run 默认）→ desktop（用户日常在用的）
        // → 其余任何存在的 profile。
        //
        // 为什么不止读一个：run 默认用 headless，但用户真正配置了模型的是 desktop。
        // 只读 headless 会只拿到 1 个模型（实测），看起来像「拉取坏了」。
        // 同时把来源标在 label 里，用户能看出每个 id 来自哪个 profile。
        const candidates = []
        const pushCand = (p) => { if (p && candidates.indexOf(p) < 0) candidates.push(p) }
        pushCand(profile)
        pushCand(DEFAULT_PROFILE)
        pushCand('desktop')
        try {
          for (const name of fs.readdirSync(joinPath(home, 'profiles'))) {
            if (name === 'node_modules' || name.startsWith('.')) continue
            pushCand(name)
          }
        } catch { /* profiles 目录读不到就只用上面几个 */ }

        const ids = []
        const seen = new Set()
        const labels = {}
        let scanned = 0
        const walk = (dir, depth, sourceProfile) => {
          if (depth > 3) return
          let entries = []
          try { entries = fs.readdirSync(dir) } catch { return }
          for (const name of entries) {
            const full = joinPath(dir, name)
            let st = null
            try { st = fs.statSync(full) } catch { continue }
            if (st.isDirectory()) { walk(full, depth + 1, sourceProfile); continue }
            if (!/\.(json|ya?ml)$/i.test(name)) continue
            let text = ''
            try { text = String(fs.readFileSync(full, 'utf8')) } catch { continue }
            // 宽松匹配 provider/model 形态的字符串（json 与 yaml 都能命中）
            // ⚠ 必须收紧：宽松匹配会把 URL（api.x.com/v1）、文件名
            // （web/cordis.patch.yml）、主机路径（token.x.cn/v1）全当成模型 id。
            // 实测宽松版在 desktop profile 上返回 200 条，其中绝大部分是误报 ——
            // 把误报当可用清单就是伪造（红线 §7）。
            //
            // 收紧规则：只认 yml/json 里**显式**的模型字段值：
            //   model: provider/id    或    model: "provider/id"
            // 并排除明显的 URL / 文件名形态。
            const re = /(?:^|[\s"'])model\s*[:=]\s*["']?([\w.-]+\/[\w.:-]+)["']?/gm
            let m
            while ((m = re.exec(text)) !== null) {
              const v = m[1]
              if (v.length < 4 || seen.has(v)) continue
              // 排除 URL / 域名 / 带扩展名的文件名
              if (/^https?:/i.test(v)) continue
              if (/\.(ya?ml|json|mjs|cjs|js|txt|md|png|jpg)$/i.test(v)) continue
              if (/^(?:www|api|token|web)\//i.test(v)) continue
              // 排除形如 a.b.c/v1 的主机路径
              if (/^[\w-]+(?:\.[\w-]+)+\/v\d/i.test(v)) continue
              seen.add(v)
              ids.push(v)
              labels[v] = sourceProfile ? v + '  [' + sourceProfile + ']' : v
            }
          }
        }

        for (const p of candidates) {
          const pdir = joinPath(home, 'profiles', p)
          try {
            if (!fs.existsSync(pdir)) continue
            scanned++
            walk(pdir, 0, p)
          } catch { /* 继续下一个 profile */ }
          // 已经拿到足够多就不必继续扫（避免把无关 profile 的配置也混进来）
          if (ids.length >= 50) break
        }

        if (scanned === 0) {
          return {
            ok: false, ids: [], source: 'dsh-profile',
            error: '在 ' + joinPath(home, 'profiles') + ' 下找不到任何 profile 目录。'
          }
        }
        if (!ids.length) {
          return {
            ok: false, ids: [], source: 'dsh-profile',
            error: '扫过的 ' + scanned + ' 个 profile 里没有识别出模型 id。' +
              '可直接在「默认模型」里手输，或检查该 profile 是否配置了 agent-default-model。'
          }
        }
        return { ok: true, ids: ids.slice(0, 200), labels, source: 'dsh-profile' }
      }
    },

    mcp: { kind: 'spawn', sessionFile: 'cli-bridge-mcp-dsh.json' }
  }, d)

  descriptor.attach = function (hostOpts) {
    host = hostOpts || {}
    this.engine = createStatusEngine({ providerId: descriptor.id, publish: host && host.publish })
    this.runner = createRunner({
      provider: descriptor,
      engine: this.engine,
      ctx: host && host.ctx,
      subprocess: host && host.subprocess,
      resolveExe: host && host.resolveExe,
      getCwdFallback: host && host.getCwdFallback,
      getSettings: host && host.getSettings
    })
    return descriptor
  }
  descriptor.runToolLogic = function (args, exec) { return this.runner.coreExecute(args || {}, exec) }
  descriptor.continueToolLogic = function (args, exec) {
    const a = args || {}
    const mapped = Object.assign({}, a)
    if (a.sessionId) { mapped.sessionId = a.sessionId; delete mapped.latest }
    delete mapped.latest
    return this.runner.coreExecute(mapped, exec)
  }
  descriptor.statusToolLogic = function (args) {
    const a = args || {}
    const snap = this.engine.statusSnapshot()
    if (a.cwd) {
      const want = String(a.cwd)
      return Object.assign({}, snap, { projects: (snap.projects || []).filter((p) => String(p.cwd) === want) })
    }
    return snap
  }
  descriptor.hostOptions = () => host

  return descriptor
}
