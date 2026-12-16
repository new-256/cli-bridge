# CLI Bridge 架构分层契约

> 状态：**设计定稿，实施中**
> 目标：把「怎么调一个 CLI」与「怎么把它接进某个 harness」解耦，使两者成为正交维度。

## 1. 为什么需要分层

当前 `providers/<id>.mjs` 返回一个 28 字段的大对象，混了三件不同的事：

| 类别 | 字段 | 数量 |
| --- | --- | --- |
| **CLI 调用**（可移植） | `buildArgv` `parseJson` `buildResult` `foldStreamEvent` `isSuccessStatus` `isTransientCliError` `failureHint` `listModels` `backends` `normalizeBackend` `resolveBackend` `exeName` `binEnvVars` `defaultMode` | 14 |
| **harness 特化**（DSH 专属） | `tools` `extraTools` `settings` `mcp` `runToolLogic` `continueToolLogic` `statusToolLogic` `attach` | 8 |
| **元信息** | `id` `label` `presetId` `defaultBackend` `unavailableStatus` | 5 |

混在一起的实际代价，已在代码里可见：

- **`buildArgv` 里调 `currentSettings()`** —— DSH 设置面板的读取渗进了 CLI 参数构造。
  想换一个 harness，这段逻辑得重写；想复用 CLI 适配，得先假装有一个 DSH 设置文件。
- **加一家 CLI ≈ 400 行**，其中真正属于「这个 CLI 怎么调」的不足 1/3，其余是 DSH 的
  tool 定义、preset 声明、settings schema。加第 N 家时要重复写 N 次同样的 DSH 样板。
- **ACP 无法插入**：ACP 是「怎么和 CLI 通信」的问题，属于 CLI 调用层；但当前没有那一层，
  所以只能在 7 个 provider 里各改一遍。

## 2. 三层结构

```
providers/<id>/
  adapter.mjs      ← 第 1 层：CLI 调用。零 harness 知识，零 DSH import。
  dsh.mjs          ← 第 2 层：DSH 特化。消费 adapter，产出 descriptor。
harness/
  dsh/contract.mjs ← 第 3 层：harness 公共契约（tool 形状、settings schema 助手等）。
```

### 第 1 层：adapter（CLI 调用，可移植）

**职责**：给定 prompt 与选项，把某个 CLI 跑起来并解析结果。**不认识 harness。**

```js
// providers/opencode/adapter.mjs
export default function createAdapter(deps) {
  return {
    id: 'opencode',
    label: 'OpenCode',
    defaultMode: 'auto',
    exeName: 'opencode',
    binEnvVars: ['OPENCODE_BIN'],

    // 传输能力声明 —— ACP 层据此决定走哪条路
    transports: {
      acp: { argv: ['acp'], protocol: 'acp-json-rpc' },   // 支持则声明，不支持则省略
      exec: { protocol: 'json-lines' }
    },

    backends(cfg) { /* ... */ },
    normalizeBackend(raw) { /* ... */ },
    resolveBackend(cfg) { /* ... */ },

    /**
     * 构造 argv。
     * @param {string[]} exePrefix
     * @param {object} args   调用参数（prompt/model/agent/sessionId/...）
     * @param {object} opts   { cfg } —— cfg 是**已解析好的配置**，不是读取器
     */
    buildArgv(exePrefix, args, opts) { /* ... */ },

    parseJson(raw) { /* ... */ },
    buildResult(parsed, ctx) { /* ... */ },
    foldStreamEvent(ev, state) { /* ... */ },
    isSuccessStatus(s) { /* ... */ },
    isTransientCliError(e) { /* ... */ },
    failureHint(e) { /* ... */ },
    listModels(deps) { /* ... */ }
  }
}
```

**硬性约束**

1. **禁止 import 任何 DSH 模块**，禁止 `currentSettings()` 这类全局读取。
   配置一律通过 `opts.cfg` 传入 —— 这是本次分层要修掉的头号问题。
2. **禁止出现 tool 定义、preset 声明、settings schema**。那些属于第 2 层。
3. `transports` 必须如实声明。**ACP 不可用就不写 `acp` 键**，不允许写一个假声明再回落 ——
   回落决策由第 3 层显式做并记录原因。

### 第 2 层：DSH 特化（`providers/<id>/dsh.mjs`）

**职责**：把 adapter 包装成 DSH 认识的 descriptor（28 字段形态不变）。

```js
// providers/opencode/dsh.mjs
import createAdapter from './adapter.mjs'
import { defineProviderTools, defineProviderSettings } from '../../harness/dsh/contract.mjs'

export default function defineOpencode(deps) {
  const a = createAdapter(deps)
  return {
    // 元信息（转发）
    id: a.id, label: a.label, presetId: 'opencode-first',
    // CLI 调用（转发，保持旧字段名，调用方零改动）
    ...pickCliFields(a),
    // DSH 特化（这一层才允许出现）
    tools: defineProviderTools(a, deps),
    settings: defineProviderSettings(a, deps),
    mcp: { /* ... */ },
    attach(ctx) { /* ... */ }
  }
}
```

**硬性约束**

1. **对外形态与现在逐字一致**。`createProvider(id, deps)` 签名不变，
   8 个既有调用点（settings.mjs / verify.mjs / index.mjs / 4 个测试）零改动。
2. 这一层是**唯一**允许出现 DSH 概念的地方。

### 第 3 层：harness 公共契约（`harness/dsh/`）

**职责**：把「每个 provider 都要重复写一遍的 DSH 样板」抽成助手，避免加第 N 家时复制 400 行。

```js
// harness/dsh/contract.mjs
export function defineProviderTools(adapter, deps) { /* <id>_run/_continue/_status */ }
export function defineProviderSettings(adapter, deps) { /* 字段由 adapter 声明的 schema 驱动 */ }
export function defineProviderPreset(adapter, deps) { /* preset 声明 */ }
```

## 3. ACP 传输层

ACP（Agent Client Protocol）是 JSON-RPC over stdio，属于**第 1 层的传输方式之一**。

### 3.1 本机实测支持情况（2026-12-14）

先用 `--help` 筛出候选，再用 `scripts/probe-acp.mjs` 发真实 `initialize` 请求确认 ——
**不是靠文档推断，是握手成功拿到 capabilities 才算数**。

| CLI | 启动方式 | 握手 | loadSession | sessionCapabilities | promptCapabilities |
| --- | --- | --- | --- | --- | --- |
| opencode | `opencode-cli acp` | ✅ | true | list, resume, fork, delete, close, additionalDirectories | embeddedContext, image |
| agy | `agy acp` | ✅ | true | resume, close, load, list, additionalDirectories, fork | image, audio, embeddedContext |
| mimo | `mimo acp` | ✅ | true | fork, list, resume | embeddedContext, image |
| codebuddy | `codebuddy --acp` | ✅ | true | （空） | image, embeddedContext |
| qwen | `qwen --acp` | ✅ | true | （空） | image, audio |
| codex | — | ❌ | 只有 `server websocket` / `mcp` |
| claude | — | ❌ | 只有 stream-json |
| minimax(mcode) | 待确认 | — | 需再查 |

验证方式：`node scripts/verify-acp-live.mjs`（真起子进程握手，不是只看 `--help`）。

> ⚠ **Windows 上的一个坑**：codebuddy / qwen 在 PATH 上可能是 `.cmd` 包装，裸 spawn
> 会因 Node 的 CVE-2024-27980 限制抛 EINVAL。`core/acp-transport.mjs` 的
> `resolveAcpSpawn()` 按「读垫片内容 → 改写成 node + 入口 JS；解析不出才走 shell
> 并在结果里留 reason」处理，不静默换路。
>
> ⚠ **qwen 能力待 Lead 裁决**：本表采用任务书给定的实测值（sessionCapabilities 为空、
> promptCapabilities = image/audio）；后续一次加 shell 包装的复测曾上报
> `list, resume` + `embeddedContext`（见 `scripts/verify-acp-live.mjs` 输出）。
> `providers/acp/adapter.mjs` 暂按本表声明，确认后同步改一处即可。

**关键点：能力不是齐平的。** codebuddy / qwen 没有任何 sessionCapabilities
（意味着不能用 ACP 恢复会话）；agy 独有 `load` 与 `audio`；mimo / codebuddy
支持 MCP over sse 而 opencode 只支持 http。adapter 必须如实声明自己的能力，
上层不得假定五家一致。

> 注：参照项目 `subagent-cli-orchestrator` 0.9.22 **完全未使用 ACP**
> （全目录 grep `acp` 零命中，只有一个 xterm.js 里的无关匹配）。
> 因此这不是移植，是新增层 —— 两仓合并时不冲突。

### 3.2 选路规则（必须显式，禁止静默降级）

```
1. adapter.transports.acp 存在 且 配置未禁用 ACP  → 走 ACP
2. 否则                                        → 走 exec
3. 无论走哪条，诊断输出必须标明：
     "transport: acp"           或
     "transport: exec (reason: codex 不支持 ACP)"
```

**禁止**：ACP 失败后静默回落 exec 而不记录。这违反红线「失败要响亮」。
允许「ACP 启动探测失败 → 回落并记录原因」，但必须在结果里留下 `transportFallback` 字段。

### 3.3 ACP 带来的能力

- 结构化事件流（而非解析 stdout 文本）
- 会话可恢复、可中断（`session/cancel`）
- 工具调用权限可协商
- 与 harness 解耦（同一 adapter 可服务多个 harness）

### 3.4 传输层实现落点（已实现）

| 文件 | 职责 |
| --- | --- |
| `core/acp-transport.mjs` | JSON-RPC over stdio 全实现（零 npm 依赖）：逐行帧切分、id 配对、通知/服务端请求分发、超时、`initialize()`、子进程生命周期、`resolveAcpSpawn()` 的 Windows `.cmd` 垫片处理，以及唯一选路原语 `resolveTransport()` |
| `providers/acp/adapter.mjs` | adapter 层 transports 声明：五家启动 argv + 实测能力表（能力不齐平，空数组就是空） |
| `providers/acp/routing.mjs` | 把 adapter 声明 + 配置/探测结果喂给 `resolveTransport()`，产出 `transport`、`diagnostic`、`transportFallback` 与可直接用于起进程的 `spec` |
| `providers/registry.mjs` | 迁移期双形态：`providerShape()` 只查 `providers/<id>/dsh.mjs` 存在性；`createProviderAsync()` dual 走动态 import、single 沿用同步 defs；可选 `transports` 以附加字段挂载，旧 28 字段不动 |

关键设计决策：

1. **JSON-RPC 手写**，不引依赖；`deps` 注入 `spawn / fs / path / timers / env`，
   单测用假子进程即可覆盖配对、超时、异常退出，不需要真实 CLI 凭据。
2. **Windows 垫片照抄 `providers/minimax-cli.mjs`**：先按 PATH/PATHEXT 找真实垫片，
   再从垫片内容解析入口 JS 改成 `[node, entry, ...argv]`；解析不出才 `shell:true`
   并在 `resolved.reason` 里说清楚（ACP argv 都是固定标志，不含用户 prompt）。
3. **选路只有一份规则**：`resolveTransport(descriptor, opts)` 是唯一决策原语；
   非 ACP 结果必带 `reason` + `transportFallback` + `diagnostic`，杜绝静默降级。
4. **零行为改动**：现有 provider 描述符仍在旧单文件形态；新能力全是可选字段，
   旧调用点、工具名、preset id、client load id 一个不动。

### 3.5 ACP 执行路径（0.9.0 起真正接线）

以前 ACP 层只做到「initialize 握手验证」（`scripts/verify-acp-live.mjs` + 测试）——
运行时的 `coreExecute` 里没有任何 transport 判断，所有 `*_run` 走 exec。
0.9.0 起 `coreExecute` 在 `engine.begin(cwd)` 之后、exec 循环之前插了 ACP 分支：

```
provider.transports.acp 存在 && 非续接（无 sessionId / continueLatest）
   → await import('./acp-run.mjs') → runAcpTurn(...)
   → initialize → session/new → session/prompt
   → session/update 通知 → engine.foldAcpUpdate → current / trail
   → 家级灯（indicator）+ *_status 都能实时看到
```

| 文件 | 职责 |
| --- | --- |
| `core/acp-run.mjs` | ACP 回合执行：initialize → session/new → session/prompt；`session/update` → `foldAcpUpdate`（与 exec 的 foldStreamEvent 同形）；`session/request_permission` 自动批准（pickAllowOption） |
| `core/acp-transport.mjs` | 加 session 级方法：`sessionNew` / `sessionPrompt` / `sessionLoad` / `sessionCancel` |
| `core/bridge-kit.mjs` | `createStatusEngine().foldAcpUpdate` + `setAcpFold`；`coreExecute` 的 ACP 分支 |

**失败要响亮**：ACP 任何失败（spawn / initialize / session）都会把
`res.transportFallback = { from:'acp', to:'exec', reason }` 写进结果，再回落 exec。
**不静默**。

**只对新会话**：续接（sessionId / continueLatest）仍走 exec 的 `--resume`
（ACP 的 session/load 各家能力不齐，暂不启用）。
**动态沙箱形态**不会走 ACP（沙箱禁 import → 动态 import 失败 → 静默走 exec 原路径）。

## 4. 新增一家 CLI 的成本（目标）

分层前：**≈400 行**（含大量 DSH 样板重复）。

分层后目标：**≈120 行 adapter + 20 行 dsh 包装**，DSH 样板由第 3 层统一提供。

## 5. 迁移策略（不一次性切换）

1. **先做 opencode 垂直切片**：它是 5 家 ACP 支持者之一，且是当前默认 provider，
   风险最高但收益最大。切片完成后四闸门必须全绿。
2. 切片验证通过后再推广到其余 6 家。
3. 迁移期间 `providers/registry.mjs` 同时支持两种形态（旧单文件 / 新双文件），
   由文件存在性自动判定 —— 避免出现「一半迁移完」的不可用中间态。

## 6. 待办与已知缺口

- [ ] opencode 垂直切片
- [ ] 其余 6 家推广
- [x] ACP 传输实现（JSON-RPC over stdio）—— `core/acp-transport.mjs` + `providers/acp/*` + `tests/acp/*`
- [ ] minimax(mcode) 的 ACP 支持确认
- [ ] 移植参照项目的 qwen / pi / trae / cursor / qoder / zcode（本机无凭据者需显式标注「未验证」）
