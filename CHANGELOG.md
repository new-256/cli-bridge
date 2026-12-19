# Changelog — @luchenglong/cli-bridge

本项目遵循 [语义化版本](https://semver.org/)；版本号同步 `package.json`、Git tag 与
GitHub Release（`scripts/verify.mjs` 在 CI 与 prepack 双重锁一致）。

> **三个旧桥接包（`agy-first-bridge` / `codebuddy-first-bridge` / `mimo-first-bridge`）
> 的全部历史已逐字并入各自 lineage 文档，本文件只记统一包自身的变更：**
> - AGY 线：[docs/history/agy/CHANGELOG.md](docs/history/agy/CHANGELOG.md)（终版 1.7.1）
> - CodeBuddy 线：[docs/history/codebuddy/CHANGELOG.md](docs/history/codebuddy/CHANGELOG.md)（终版 1.6.2）
> - MiMo 线：[docs/history/mimo/CHANGELOG.md](docs/history/mimo/CHANGELOG.md)（终版 1.2.9）

## [0.14.10] - 2026-12-19

### Fixed（`data.flush()` 是异步的，没 await → 事件仍然丢失）

用户会话 `session-ece2bc2e-cfe1-4947-9659-113d1618e5e2`：一次 `opencode_run` 仍产生
2 条子会话，`dd9c8141`（流式）只有 6 条骨架，`sink.begin()` 写的事件没有落盘。

**根因**：0.14.9 在 `event()` 里加了 `data.flush()`，但用的是
`try { data.flush() } catch (e) {}` —— `flush()` 返回 **Promise**，`try/catch`
只能捕获同步错误，异步 rejection 被静默吞掉。事件写了内存但没持久化。

**修法**：`event()` 改 **`async`**，`await data.flush()`；`begin()`、`flushText()`、
`maybeFlush()`、`close()` 也改异步并 `await` 调用链。

### 测试
824 tests / 802 pass / 0 fail / 22 skip。

## [0.14.9] - 2026-12-19

### Fixed（`session.append` 只写内存不持久化 → 流式子会话只剩骨架）

用户会话 `session-3bf482ff-940b-4345-bd27-3e133876b24c`：一次 `opencode_run` 又产生
2 条子会话：

| 子会话 | 事件 | 内容 |
| --- | --- | --- |
| `25634ad7` | 6 条骨架 | 只有 descriptor + end-seed + permission… **没有 turn/user/assistant** |
| `77fee6fc` | 14 条完整 | 有对话内容（UI 正常显示的那条） |

**根因**：0.14.8 改用 `handle.agent.session.append()` 写事件，它走
`Session.append` → `commit` → `this.data.append([event])`。但 `data.append`
**只写内存**，必须 `data.flush()` 才能持久化到文件。我们没有 flush →
事件丢失 → 流式子会话只剩 seed 骨架。

**修法**：`event()` 里 `session.append` 之后调 `data.flush()`（以及退化路径
`data.append` 之后也 flush）。这样事件既能触发 `session/event`（投影更新），
又能持久化到文件。

### 测试
824 tests / 802 pass / 0 fail / 22 skip。

## [0.14.8] - 2026-12-19

### Fixed（执行中 UI 看不到过程消息 —— data.append 不触发投影更新）

用户会话 `session-28f67789-6fb5-4c47-9e64-a138567af111`：子会话 `cf64a3c8` 数据层
完全正确（23 条事件、流式时间戳分散、`system/message` 在 turn 内、`turn/end: completed`），
但 **UI 执行中打开子会话看不到任何消息**。

**根因**：我们用 `sessionData.open().append()` 写事件，它只写存储文件，
**不触发 `session/event`** → DSH 的投影缓存（`session-projection-cache`）看不到新事件
→ UI 渲染空白。对比 `deced030`（UI 正常）：它的事件全在 **seed**（`create` 时一次写入），
`agents.createFromData` 把 Session 放入 store 时投影缓存已建立。

**修法**：改用 **`handle.agent.session.append(type, data, opts)`** 写事件。
它走 `Session.append` → `commit` → `session/event` → 投影缓存更新 → UI 可见。

`AgentHandle` 的结构是 `{ agent: Agent; dispose(): Promise<void> }`，
`Agent` 有 `readonly session: Session`。`Session.append(type, data, opts)` 自动分配
seq/time，`opts` 传 `{ surfaceOp: 'append' }`。

- 新建分支：`agents.createFromData` 后**不 dispose**，把 `handle.agent.session` 传给 sink
- `makeSink` 的 `event()` 优先用 `session.append`（无 session 时退化 `data.append`）
- `sink.close()` 时才 `handle.dispose()`

### 端到端验证
流式时间戳分散（17s 写 tool/call、80s 写 assistant/message、间隔 200-900ms），
`system/message` 在 turn 内、`session/title` 在最后 —— 与 `deced030`（UI 正常）对齐。

### 测试
824 tests / 802 pass / 0 fail / 22 skip（桩的 `agents.createFromData` 补 `.agent.session`）。

## [0.14.7] - 2026-12-19

### Fixed（子会话点开只有「一次性子智能体记录」提示、没有对话内容）

用户会话 `session-2b4317e1-d6a3-4ba6-9cc7-f7e35660d493`：`opencode_run` 执行成功，
子会话 `18e0a4f3` 数据层完全正常（25 条事件、流式写入时间戳分散、turn/end=completed），
**但 UI 点开只显示提示框，不显示对话**。

**根因**：0.14.4 改 seed 时把 `system/message` 一起删了。它是 UI surface 投影的
**第 0 号节点**（对话容器根），缺了它对话就渲染不出来。对比 UI 正常的
`deced030`（`buildCliRunSeed` 建的）：有 `system/message` + `session/title`；
`18e0a4f3`（流式 sink 建的）两条都缺。

**修法**：
- `sink.begin()` 在 **turn 1** 时补写 `system/message`（`surfaceOp: 'append'`），
  位置在 `turn/start` → `step/start` 之后、`user/message` 之前 —— 与
  `core/subagent-session.mjs` 的 `buildCliRunSeed` 结构完全一致。
- `sink.close()` 补写 `session/title`（UI 标题栏显示子会话名）。

seed 仍然只有 `subagent/descriptor`（不含 turn 事件），因此
`openWrite` 不会再补 `interrupted` closer（0.14.4 的修复保持不变）。

### 端到端验证（真实 opencode CLI）

```
0 subagent/descriptor
1 turn/start t=1
2 step/start t=1
3 system/message t=1 surfaceOp=append   ← 在 turn 内、user 前
4 user/message
5 assistant/message t=1
6 step/end t=1
7 turn/end t=1  (completed)
8 session/title
```

与 `deced030`（UI 正常）的结构完全对齐。

### 测试
824 tests / 802 pass / 0 fail / 22 skip。

## [0.14.6] - 2026-12-19

### Fixed（`*_run` 默认后台 → JOB_START_ERROR → 子会话只剩骨架、没有过程消息）

用户会话 `session-b2b9171b-b482-4d67-aede-749691a97db3`：

```
seq=29 opencode_run {…}
seq=30 opencode FAILED [status=JOB_START_ERROR mode=auto]
        failed to start background job: session "[object Object]" has no live agent
seq=34 opencode_run {…}          ← 重试
seq=35 subagent/catalog → c0177ebb（只有 6 条骨架：descriptor/end-seed/permission/sandbox/approval）
```

**根因**：`*_run` 的 `background` 默认值是 `true`。走 `jobs.start({ owner: exec.agent })`
时，preset 形态下这个 owner 不是「活着的 agent」→ 后台 job 起不来 →
`JOB_START_ERROR`，进程根本没跑，子会话自然只剩 seed 骨架；而 `background` 结果
本来也不写子会话（`if (res.background) return`），所以既无记录也无过程消息。

0.14.3 已把 `*_continue` 的默认改成 `false`，这次把 **`*_run` 也改成 `false`**
（agy / claude / codex / mimo / opencode 五家）。要后台跑就显式传
`background: true`——那时调用方确实提供了 live agent 才成立。

### 清理
移除 0.14.5 临时加的诊断字段 `__acpBind` / `__lastBind` / `__lastError`
（它们已帮助确认：`opencode::ses_d75522d6…` 那条是正常的多轮记录，
`turns=2`；失败的是后台 job 起来的另一路）。

### 测试
824 tests / 802 pass / 0 fail / 22 skip（3 条断言由「缺省 true」改为
「缺省 false，显式 true 才后台」）。

## [0.14.5] - 2026-12-19

### 诊断版（一次调用仍产生两条子会话）

用户会话 `session-f9df8474`：`opencode_run` 建了子会话 `9bab9fee`（ACP，23 事件，
事件序正确、turn/end=completed），`opencode_continue` 又建了 `deced030`（exec，14 事件）。
映射表里只有 `deced030`，`9bab9fee` 从未被登记。

本地用同样的 preset 路径 + 真实 opencode CLI 复现（run 走 ACP 带 cwd、continue 走 exec
不带 cwd）**结果是正确的**：`records=1`，映射写入正常，continue 复用同一条。
说明差异只在真实 DSH 进程内出现，靠读日志无法确定是哪一步短路。

本版**只加诊断、不改行为**：`bindSessionId` 与 ACP 绑定点在映射文件里留痕

```json
{ "__acpBind": { "at": …, "hasSink": true/false, "sid": "ses_…" },
  "__lastBind": { "at": …, "cliSessionId": "…", "hasMeta": true/false, "childId": "…" },
  "__lastError": "…" }
```

测一次 run + continue 后读 `{DSH_HOME}/cli-bridge-subagent-sessions.json` 即可定位：
`hasSink:false` → ACP 分支里 sink 已丢；`hasMeta:false` → sink._meta 被清空；
`__lastBind` 缺失 → `bindSessionId` 根本没被调用。

### 测试
824 tests / 802 pass / 0 fail / 22 skip。

## [0.14.4] - 2026-12-19

### Fixed（seed 留了「开着的 turn」→ openWrite 自动插 interrupted closer；streamBound 作用域）

用户测试会话 `session-93ca96a6-5acb-4e36-881f-8829c1d9a83e`：子会话点开显示「已停止 ——
DSH 进程在本轮完成前退出」，且子会话事件序是
`0..8 → 9 step/end turn=1 → 10 turn/end turn=1(reason:interrupted) → 11..25 …`。

**根因**：新建子会话的 seed 以 `user/message` 结尾（turn 是开着的）。
随后的 `sessionData.open(childId,{mode:'write'})` 调 `interruptedTurnClosers()`，
判定「最后还有 open turn」→ 立刻补写 `step/end` + `turn/end{kind:'interrupted'}`（seq 9-10）。
于是 turn 被提前关掉，之后所有流式事件（tool/call、assistant、最后 step/end + turn/end）
全落在关闭的 turn 之后 → 乱序 + UI 显示「已停止」。

`openTurnClosers()` 的判定很简单：扫 `turn/start` / `turn/end`，`openTurn !== null` 才补。
**修法**：seed 只放 `subagent/descriptor`（没有 turn/start → closer 为空）；
turn 头（`turn/start` → `step/start` → `user/message`）改由 `sink.begin()` 在 open 之后写
（它本来就负责这件事）。

### 另一个作用域 bug

`streamBound` 用 `let` 声明在 `coreExecute` 里，但 `if (streamBound) return` 写在
`recordCliSubagent`（`createRunner` 作用域、更外层）→ 引用时 ReferenceError，被
`try/catch` 吞掉 → **recordCliSubagent 实际一直没干活**（0.14.1 起）。
已把 `let streamBound = false` 提到 `built_env` 同层，`coreExecute` 每次开头重置；
`streamTurn.completed` 也改成 `&& streamBound`（只在实际流式成功时才让 record 跳过）。

### 端到端复验

```
run1: SUCCESS | records=1 | catalog=1
types: 0:subagent/descriptor 1:turn/start 2:step/start 3:user/message 4:assistant/message 5:step/end 6:turn/end
turn/end reason: completed
run2: SUCCESS | records=1 | events 13 | turns [1,2] | seq contiguous | map turns 2
```

### 测试
824 tests / 802 pass / 0 fail / 22 skip（新增 seed / streamBound 源码闸门 2 条）。

## [0.14.3] - 2026-12-19

### Fixed（`*_continue` 默认扔后台直接失败；并发写子会话导致 seq 交叉）

用户测试会话 `session-cae8c728-8561-44a4-8fb2-9c7878e77184` 暴露两个新缺陷。

**缺陷 A：`*_continue` 默认 `background: true` → 直接失败**

```
opencode FAILED [status=JOB_START_ERROR mode=auto]
failed to start background job: session "[object Object]" has no live agent
```

后台 job 由 `jobs.start({ owner: exec.agent })` 建立，宿主要求 owner 是「活着的 agent」。
预设形态下这个引用不成立 → 起不来。而 `background` 结果本来就不写子会话
（`recordCliSubagentSession` 开头 `if (res.background) return`），于是既没记录也没结果。

改为 **`background` 缺省 `false`**（agy / claude / codex / opencode 四家）。`*_run` 的缺省
仍保留 `true`（它的语义是「派个活出去」，调用方通常显式传 `background: false`）。

**缺陷 B：并发 `open()` 同一条子会话 → seq 交叉、事件乱序**

`a3095fd5` 的实际事件序：

```
seq 9  step/end      ← 应该是最后
seq 10 turn/end
seq 11 tool/call     ← 却排在后面
seq 14 tool/result
```

ACP 的 stream sink 与 `recordCliSubagentSession` 同时对同一 childId
`sessionData.open(id, {mode:'write'})`，各自从同一个 `data.seq` 起算写事件。

新增 `acquireChildLock(childId)`（`core/subagent-stream.mjs`）：按 childId 串行化
「open → 写 → close」，sink 在 `close()`/`abort()` 释放。`subagent-session.mjs` 的追加
路径也用同一把锁（动态 import 避免循环依赖）。

### 端到端复验（真实 opencode CLI）

```
run1 : SUCCESS | records=1 catalog=1
run2 : SUCCESS | records=1 (不新建)
types : turn/start, step/start, descriptor, system, user, assistant, step/end, turn/end,
        turn/start, step/start, user, assistant, step/end, turn/end
seq contiguous: true   |  turns: [1,2]  |  map.turns: 2
```

### 测试
822 tests / 800 pass / 0 fail / 22 skip（新增并发锁用例 2 条；修正 `background` 缺省断言）。

## [0.14.2] - 2026-12-19

### Fixed（0.14.1 之后自查补的两处）

1. **exec 主路径的 `finishStream` 丢了**：0.14.1 把 `await recordCliSubagent(...)` 那行改写成
   「带 streamTurn 的版本」时，把上一版插在它前面的 `await finishStream(!!(res && res.ok))`
   挤掉了 → 走 exec 的 `*_continue` 时 sink 一直不 close，turn 2 只有前三条
   （turn/start、step/start、user/message）没有 step/end、turn/end。
   现已补回（在 bind 之后、recordCliSubagent 之前）。
2. **`startLiveParser` 的 250ms tick 赶不上 close**：`runSync` 在 `handle.done` 一 resolve 就
   …yield 给 `finishStream`→`sink.close()`，而最后一次 tick 还没跑 → 最后一个 stdout chunk
   没进 `sink.exec` → turn 2 少 assistant/message。
   现在 `disposeLive()` 先 `tick()` 一次把剩余 stdout 吃掉，再 flush。

### 测试
820 tests / 798 pass / 0 fail / 22 skip。

## [0.14.1] - 2026-12-19

### Fixed（一次调用建了两条子会话：一条有内容、一条是空壳）

用户实测会话 `session-cae8c728-8561-44a4-8fb2-9c7878e77184` 暴露：4 次 `*_run` 产生了
**8 条** catalog 条目（每次调用两条）。

**根因链**：

1. ACP 路径在 `session/new` **拿到 sessionId 之前**就 `startStream()`，此时
   `args.sessionId` 为空 → 按「新子会话」建了 `442fb8ae`（有真实内容，26 事件）。
2. 建完后 `sink.bindSessionId(...)` 才被调用，但那时 `recordCliSubagent` 的**调用签名只有
   4 个参数**（`res, cwd, args, exec`），第 5 个 `info` 被静默丢弃 → `streamTurn`
   传不进去 → 走「跑完写一条」的分支。
3. 该分支读 map 找不到刚建的那条（`bindSessionId` 还没来得及登记、或登记顺序在后）→
   **又新建一条空壳** `48bf7905`（14 事件，只有 turn 骨架，无 tool/assistant 内容）。

**修法**：

- `recordCliSubagent(res, cwd, args, exec, info)` 补上 `info` 形参，并用
  `Object.assign({ providerId, cwd }, info)` 透传给 `tryRecordCliSubagentSession`
  —— `streamTurn.completed` 终于能到达。
- 新增 `streamBound` 标志：`bindSessionId` 成功登记后置位；`recordCliSubagent`
  见到它就**整段跳过** —— 流式路径已经写完这次调用，不该再补一条。

### 测试
820 tests / 798 pass / 0 fail / 22 skip（新增「防重复建」闸门 1 条，锁死 `info` 透传与
`streamBound` 短路）。

## [0.14.0] - 2026-12-18

### Added（子会话流式回传：CLI 调用与官方子代理一样的实时体验）

用户要求：「我想要他能有跟 dsh 官方 agent 一样的实时回传，还有 acp 能不能也做到」。

**之前**：一次 CLI 调用要等**跑完**才把整段问答写成一条子会话记录 —— 点开只能看到最终结果，
过程中子会话是空的。

**现在**：执行过程中**逐条** append 进子会话的 event log，界面订阅该 log 就能边跑边出
（与官方本地子代理的做法一致）：

| 时机 | 写入 |
| --- | --- |
| 调用开始 | `turn/start` → `step/start` → `user/message`（提示词） |
| ACP：`tool_call` | `tool/call`（工具名 + 入参） |
| ACP：`tool_call_update` completed/failed | `tool/result` |
| ACP：`agent_message_chunk` | `assistant/message`（文本，节流写入） |
| exec：`tool_use` | `tool/call` +（已完成时）`tool/result` |
| exec：`text` | `assistant/message`（节流写入） |
| 调用结束 | `step/end` → `turn/end` |

**ACP 也能做到**：ACP 的 `session/update` 是标准流式通知（`agent_message_chunk` /
`tool_call` / `tool_call_update`），本就把内容喂给了家级灯；现在同一处再喂一个
「子会话 sink」，于是 ACP 调用同样是实时回传。

**文本节流**：chunk 先累积，满 200 字符或距上次写入满 800ms 才落一条
`assistant/message` —— 既边跑边出字，又不会碎成几十条消息。

### 实现落点

| 文件 | 内容 |
| --- | --- |
| `core/subagent-stream.mjs`（新） | `startCliStreamTurn()` 建/接子会话并返回 sink；`sink.acp()` / `sink.exec()` 翻译成 session 事件；`sink.bindSessionId()` 拿到 CLI sessionId 后登记多轮映射；`sink.close()/abort()` |
| `core/bridge-kit.mjs` | ACP 的 `onUpdate` 喂 `sink.acp`；exec 的 `startLiveParser(handle, cwd, sink)` 喂 `sink.exec`；两条路径各自 `finishStream()` |
| `core/subagent-session.mjs` | `recordCliSubagentSession` 接受 `streamTurn.completed`：流式已写完时**不再重复追加 turn**，只返回既有子会话 |

### 一次调用不再写两遍

0.13 的做法是「跑完写一条 turn」；有了流式之后，如果两条都跑就会重复写。
现在 `recordCliSubagent` 收到 `streamTurn: { completed: true }` 时直接返回，
turn 计数由 sink 的 `close()` 负责 —— 不会出现 turn 3/4 这种跳号。

### 测试
819 tests / 797 pass / 0 fail / 22 skip（新增 `tests/keystone/cli-subagent-stream.test.mjs` 4 条：
ACP 逐条落盘、exec NDJSON 落盘、同 sessionId 复用子会话、两条路径接线源码闸门）。

## [0.13.1] - 2026-12-18

### Fixed（点开 CLI 子会话报「subagent descriptor is corrupt」）

用户实测截图：点开子会话 → `历史加载失败：subagent descriptor is corrupt
(subagent/catalog-diagnostic)`。

**根因**：DSH 的 `subagent` 投影（点开子会话时用来校验身份的那份数据）来自**子会话
自己的 log** 里的 `subagent/descriptor` 事件（`dsh-subagent/src/descriptor.ts` 的
`foldSubagentDescriptor`）。0.12/0.13.0 只写了父会话的 `subagent/catalog`，忘了子会话
自己那条 → `projections.values.subagent === null` → 服务端直接判 corrupt。

**修法**：

- `buildCliRunSeed` 在 `step/start` 之后插一条
  `subagent/descriptor = { version:3, mode:'one-shot', provider:'cli-bridge', label }`
  （字段与 `OneShotSubagentDescriptorData` 逐项对齐）。`validateSessionLog` 仍然通过。
- **存量修复**：多轮映射新增 `hasDescriptor` 标记。老映射（0.13.0 建的子会话）在下一次
  `*_continue` 追加 turn 时，自动**补插**这条 descriptor（seq 接 `data.seq`，其余事件
  整体后移一位）。
- 追加路径的服务守卫放宽：只要 `sessionData.open` 可用就能追加，不再要求
  `createFromData`（那是新建路径才需要的）。

### 测试
815 tests / 793 pass / 0 fail / 22 skip（新增「老映射补 descriptor」1 条）。

## [0.13.0] - 2026-12-18

### Changed（CLI 子会话 → 多轮持久会话）

0.12.0 的子会话是 one-shot（一次调用一条、只读、每次新建）。用户要求「即使是 cli
调用也应该有与 dsh 官方插件一样的体验，**至少由 agent 调用的多轮持久会话应该被支持**」。

现在的行为：

- 同一 CLI 会话（`res.sessionId`，如 `ses_xxx`）的 `*_run` → `*_continue` → … 全部
  **追加到同一条子会话**：第 1 次建 turn 1，之后每次 `sessionData.open(childId,{mode:'write'})`
  → `data.append(buildCliRunTurnEvents({turn: n, seqStart: data.seq, …}))` → `flush` → `close`。
- turn 号 +1，seq 接着原 log 的 `data.seq` 走（实测该子会话在创建后还多了
  session/end-seed、permission/preset 等 4 条 → seq 从 12 起接）。
- 父子映射存 `{DSH_HOME}/cli-bridge-subagent-sessions.json`：
  `{ "<providerId>::<cliSessionId>": { "childId": "...", "turns": 2 } }`。
  找不到映射（含 0.12 时代建的旧子会话）→ 照旧新建一条。
- 追加失败 → 吞掉并退回「新建一条」，不丢这次调用。
- 新增 `buildCliRunTurnEvents()`（6 条：turn/start → step/start → user/message →
  assistant/message → step/end → turn/end）；`validateSessionLog` 验过 2 轮 14 条 OK。

### 测试
814 tests / 792 pass / 0 fail / 22 skip。

## [0.12.0] - 2026-12-18

### Added（CLI 子 agent 也会出现在「子智能体」分栏里 · 可点开看本次会话）

用户要求：「cli 子 agent 的会话能够像官方的子 agent 一样出现在 dsh 的会话列表里」，
并且要**可点开的本地子会话**。

**机制**（照 `@deepseek-ai/dsh-deepseek-chat-import` 的写法）：

1. 一次成功的 `*_run`（preset 形态）完成后，用 `ctx.sessionData.create(header, {seed})`
   造一个新 Session：`header.origin = 'subagent'`、`parentSession = 当前会话 id`。
   seed 事件 = `turn/start → step/start → system/message(空) → user/message(提示词)
   → assistant/message(CLI 回答) → step/end → turn/end → session/title`（seq 连续、
   time 非递减；已用 DSH 的 `validateSessionLog` 验过）。
2. `ctx.agents.createFromData(data, { mode:'create' })` 入册 → `dispose()`。
3. 父会话 `session.append('subagent/catalog', { version:1, childId, childCreatedAt,
   mode:'one-shot', label })` → 父会话的 `subagentCatalog` 投影多一行。
   `label` = `opencode · 提示词前 60 字`；子会话 title 同。

于是会话面板的「子智能体」分栏出现这一条（**一次性、只读**的子会话，点开即本次
CLI 调用的对话记录——问 / 答）。选 `one-shot`（不是 continuable）：它没有活着的
DSH Agent，不能续谈（续谈还是走 `*_continue`）。

**落点**：`core/subagent-session.mjs`（新）提供 `buildCliRunSeed` /
`recordCliSubagentSession`；`core/bridge-kit.mjs` 的 `coreExecute` 在四处成功出口
（ACP / exec / background / provider.execute）调 `recordCliSubagent`（动态 import，
动态沙箱里拿不到就跳过）。记录失败被吞掉，**绝不影响调用结果**。

**限制**：只有预设形态（`cli-bridge-first` 的原生 `*_run` 工具，有 `exec.agent`）能挂；
MCP 形态（`mcp__cli__*`）是外部子进程工具，没有 DSH Agent 上下文。
普通左侧「会话列表」依旧不显示它（DSH 的 `sessionVisible` 对 origin=subagent 恒 false，
官方子代理亦然）——它出现在会话面板的「子智能体」分栏。

### 测试
812 tests / 790 pass / 0 fail / 22 skip（新增 `tests/keystone/cli-subagent-session.test.mjs` 6 条）。

## [0.11.0] - 2026-12-17

### Changed（灯只留一盏 · 显示当前调用的家名 · 点开只看本次调用）

用户定案：「灯的话只留一盏，调用什么的时候显示什么的名字，点开灯，只显示当前调用的
进度以及结果（实时反馈），历史记录不保留」。

**之前**：一家一盏（17 家各自一盏 + preset 会话的常驻「就绪」灯），扫视面散；
弹窗把所有家、所有项目、每次调用的 trail 全列出来 —— 那是历史账本，不是当前状态。

| | 之前 | 现在 |
| --- | --- | --- |
| 灯的数量 | 每家一盏 + 就绪灯 | **始终最多一盏** |
| 标签 | 家名 + 状态符号 | **当前调用的家名**（运行中再带上当前工具，如 `OPENCODE · read`） |
| 没有调用时 | 就绪灯常驻 | **不渲染任何灯**（不占位、不常亮） |
| 多个家同时在跑 | 多盏 | 只显示**最新活动**那一盏 |
| 点开 | 全部家 × 全部项目 × 历史 trail | **只讲这一次调用**：当前步骤 + 本次步骤轨迹 + 结果 |
| 结果 | 混在历史里 | 弹窗底部单独一行 `✓ 完成 / ✗ 失败 · 状态` |

顺带删掉已成死代码的 `Pill` / `ProjectRow` / `pillText` / `iAm` 三态判定
（那套是给「一家一盏 + 就绪灯」用的）。留着它们会让「不保留历史」形同虚设 ——
旧的 `ProjectRow` 里就有「最近步骤」区块。

### 测试
806 tests / 784 pass / 0 fail / 22 skip。原「pill 行只渲染新鲜项目」闸门改写为
「只留一盏灯、标签取当前调用家名、弹窗只收单个 cur、无历史区块」。

## [0.10.0] - 2026-12-16

### Fixed（DSH 0.3.0-rc.3 升级后预设全部「加载失败」→ 家级灯也失效）

DSH Desktop 今天 16:00 自动更新到 **0.3.0-rc.3**，它的 official standard 预设基线与
我们 `preset/standard-base.mjs` 里抄的 0.2.2-rc.3 基线漂了：

- `@deepseek-ai/dsh-tool-office` 这个包在 0.3.0-rc.3 已不存在 → 每一个预设的
  `tool-office` 行都解析不到模块 → **整个预设挂载失败 = 界面上的「加载失败」**。
- 新增 `@deepseek-ai/dsh-tool-cordis`、`@deepseek-ai/dsh-tool-document` 两个工具行（上游加的）。
- `tool-plugin-manager` 的 disabled 表达式上游已改成 `!ctx.get('profileContext')`。
- `tool-subagent-codex` / `tool-subagent-claude-code` 两行上游已删；`tool-fs` 的 config
  （applyPatch:false）上游已删；`dsh-tool-plugin-market` 保持 disabled true。

同步 `standard-base.mjs` 到 0.3.0-rc.3 之后，用 ELECTRON_RUN_AS_NODE 对真安装树做了
全量 schema 校验：**414 行已校验 / 0 问题 / 0 缺包**。

> 家级灯「失效」是同一个根因：预设挂载失败 → 它里面的桥接插件（`preset/*/cli-bridge.mjs`）
> 没跑 → 没有 `ctx.emit('<id>/status')` 快照 → 灯没有数据。

> 顺带：`tests/keystone/preset-config-contract.test.mjs` 之前读的是
> `%APPDATA%\DSH Desktop\backend\dsh\node_modules`（0.2.2-rc.5 的旧树，早就不在用）。
> 现在 Desktop 的 DSH 装在 app.asar 里、native fs 读不到 → 该组在没有
> `DSH_NODE_MODULES` 时整体 skip，并写明原因（不再拿旧树瞎报「缺包」）。

### Changed（agent 预设收成唯一一个：「CLI 子代理优先」）

用户定案：「agent 预设只需要一个 cli 子代理优先即可，具体使用哪些看用户启用了几个」。

- 之前 17 个 per-provider 预设（opencode-first / qoder-first / …）**不再注册**。
- 新的唯一预设：`preset/cli-bridge-first/plugin-list.mjs`
  - id `cli-bridge-first`，name **`CLI 子代理优先`**，order 40
  - 插件行 = official standard 基线 + **全部 17 家**的桥接行
  - 每个桥接行的 `apply()` 自检 `isBridgeEnabled(id)` → **未启用的家直接 return（零注册）**
  - 所以「用哪几家」= 用户在「CLI Bridge」设置里启用的几家，没有第二个开关
- `declareBridgePresets` 只注册这一个定义；**一家都没启用时不注册**（不给空壳预设占位）。
- 17 家的 `descriptor.presetId` 统一改为 `cli-bridge-first`（`providerMeta(id).presetId`）；
  client.js 的 `PROVIDERS` 兜底表同改。
- 「本会话 X 优先」的判定 = `myPreset === cli-bridge-first` **且** 该家已启用
  （`scheduling.order`）——否则启用 1 家会点亮 17 家。
  `listPresetSessions(id)` 同样按 enabled 过滤。

### 测试
806 tests / 784 pass / 0 fail / 22 skip（其中 19 条是 preset-config-contract 的
「实装树不可读 → skip」）。新增「唯一 CLI 子代理优先预设」闸门。

## [0.9.0] - 2026-12-16

### Added（ACP 真正接进运行时 + 过程回传）

**之前 ACP 只做到「initialize 握手验证」** —— `core/acp-transport.mjs` +
`providers/acp/*` 只有 `scripts/verify-acp-live.mjs` 和测试在用；
`coreExecute` 里没有任何 transport 判断，所有 `*_run` 都走 exec（spawn + JSON-lines）。

现在 `coreExecute` 在 `engine.begin(cwd)` 之后、exec 循环之前加了 ACP 分支：

```
provider.transports.acp 存在 && 非续接（无 sessionId / continueLatest）
  → runAcpTurn: initialize → session/new → session/prompt
  → session/update 通知 → engine.foldAcpUpdate → current / trail
  → 家级灯（indicator）+ *_status 都能实时看到
```

**过程回传**（用户要求）：ACP 的 `session/update` 通知逐条映射成与 exec 的
foldStreamEvent 同形的 project 状态（current / trail）：

| sessionUpdate | 折成 |
| --- | --- |
| `tool_call` | 新 step（ACTIVE）+ current = 工具名（title） |
| `tool_call_update` status=completed/failed | 该 step → DONE / ERROR，清 current |
| `agent_message_chunk` | current = typing + 文本预览 |
| `agent_thought_chunk` | current = thinking |
| `plan` | current = plan（条数 + 第一条） |

数据流向与 exec 完全同一条（engine → publish → indicator / status），不另起展示。

### 新增文件 / 方法

- `core/acp-run.mjs` — `runAcpTurn()`（回合执行）、`foldAcpUpdate()`、`pickAllowOption()`
- `core/acp-transport.mjs` 补 session 级方法：`sessionNew` / `sessionPrompt` / `sessionLoad` / `sessionCancel`
- `core/bridge-kit.mjs` — `engine.foldAcpUpdate` / `setAcpFold` + `coreExecute` ACP 分支
- `session/request_permission`（ACP 服务端→客户端请求）自动批准：取 allow_once（其次
  allow_always）的 optionId 回 `{outcome:{outcome:'selected',optionId}}`；没有 allow
  选项就回 cancelled。未知服务端请求回 -32601。

### 纪律：失败要响亮

ACP 任何失败（spawn / initialize / session/prompt）都会在结果里记
`transportFallback = { from:'acp', to:'exec', reason }`，然后**照常回落 exec**。
不静默。

**只对新会话**：续接（sessionId / continueLatest）仍走 exec 的 `--resume`
（ACP 的 session/load 各家能力不齐，暂不启用）。
**动态沙箱形态**不会走 ACP（沙箱禁 import → 动态 import 失败 → 走 exec 原路径）。

### 顺带修掉两个 scaffold 的既有缺陷（排查时发现）

1. **scaffold 家的 buildResult 缺 `ok` / `response`** —— 它们只返回
   `{status,text,sessionId}`，而 bridge-kit 的 coreExecute 读 `res.ok` /
   `renderResult` 读 `v.response` → 10 家 scaffold provider 的 `*_run` 会被
   渲染成 `FAILED` 且正文为空。在 provider-kit 的 buildResult 包装层做归一
   （`status==='ok'`→`ok:true`、`text`→`response`、补 mode/backend/exitCode/stderr）。
2. **`globalStatus` 硬编码 `lastStatus === 'SUCCESS'`** —— scaffold 的成功状态是
   `'ok'`，导致全局 state 恒为 failed。改用 `provider.isSuccessStatus`。
   ACP 的成功状态名也跟随该家：老四家认 'SUCCESS'，scaffold 家认 'ok'。

### 实测（本机）

- `opencode` 走 ACP：`transport=acp ok=true status=SUCCESS` 10s，sessionId 拿到，
  trail 出现 `[ACTIVE] read` → `[DONE] read`（读 package.json 的提示词）。
- 假 ACP agent 的 8 条闸门（fold / permission / 端到端 / fallback）全绿。

### 测试
804 tests / 801 pass / 0 fail / 3 skip（新增 `tests/acp/acp-run.test.mjs` 8 条）。

## [0.8.8] - 2026-12-15

### Fixed（升级/安装按钮遮挡卡片信息）

为了让卡片更紧凑，0.8.7 把操作按钮改成了
`position: absolute; right: 8px; bottom: 7px`，浮在卡片右下角。

问题是卡片内容一多（版本 + 向后箭头 + 协议标签 + 状态芯片），
按钮就**压在了信息上面** —— 用户实测反馈「升级/安装按钮遮挡到信息了」。

修法：按钮**回到文档流**，作为卡片最后一行右对齐。
同时去掉卡片上已无用的 `position: relative`（那是给绝对定位子元素用的），
避免将来再被误用。

**取舍说明**：这样卡片会多一行高度（约 22px）。
但**紧凑不能让位给遮挡** —— 信息被挡住比多 22px 严重得多。

### 测试
795 tests / 792 pass / 0 fail / 3 skip。新增闸门：
`.clbs-cli-ft` 不得使用 `position: absolute`，卡片不得再有 `position: relative`。

## [0.8.7] - 2026-12-15

### Fixed（拖动卡片后优先级序号不变）

**根因**：`rankNo` 是从 `props.enabled`（启用集合）的位置算的，不是从
`props.ord`（优先级顺序）算的。

`enabled` 的数组顺序与拖动无关 —— 它是「勾选时 append、取消时 filter」产生的。
所以无论怎么拖，名次都不会动。

修法：遍历 `props.ord`，数途经的已启用项即为名次。这也与后端
`order = priority ∩ enabled` 的派生规则一致（未启用的不占号）。

例：`enabled=[agy,opencode,codex]`、拖动后 `ord=[codex,agy,opencode]`
→ 名次为 codex #1、agy #2、opencode #3。

### Changed（回到紧凑小卡片，在其上细抠视觉）

0.8.5 把卡片撑大了（280px + padding 12/14 + gap 10），方向偏了 ——
你要的是「小卡片 + 更好的辨识度」，不是「更大的卡片」。

现在回到紧凑尺寸（240px、padding 9/11、gap 8），但**保留 0.8.5 做对的三件事**：

1. **形状语法分离**：版本=裸等宽文本、协议=小矩形 3px、状态=唯一胶囊
2. **删掉重复 34 次的「版本」「协议」key 标签**
3. **不用 opacity 降级**（小字会不可读）

新增的细抠（靠层级而非放大）：

| 改进 | 说明 |
| --- | --- |
| 名次挪到**最左**，等宽数字 + 细竖线轨道 | 原来挤在开关旁看不清；现在与开关分离，可纵向扫视 |
| 名称 12.5px/600 作唯一字重锚点 | 其余 10-11px，层级立刻出来 |
| 状态芯片 `可更新`/`未安装`/`已停用`/`处理中` | 原来没有，用户得自己比对版本 |
| 版本落后显示 `0.175.0 → 0.177.4` | 不用记最新版本号 |
| 拖动柄默认 `opacity: 0`，hover 才显 | 17 个常驻柄是噪声 |
| 操作按钮移到**右上角**（不再占一整行） | 卡片矮了一行，17 张更紧凑 |
| 中文明确 `letter-spacing: 0` | 原来被加了字距 |

### 测试
795 tests / 792 pass / 0 fail / 3 skip。新增「名次必须从 ord 算」闸门。

## [0.8.6] - 2026-12-15

### Fixed（provider 详情卡仍用 opacity 降级）

0.8.5 只改了 CLI 卡片网格的未启用态，**providers 详情卡**（`.clbs-card-off`）
还在用 `opacity: .62`。

同一个问题：卡片里全是 11-12px 小字，再乘 0.62 透明度，对比度会掉到 3:1 以下
——那正是用户说的「阅读有点不适」。

改为**表面与文字降级**：卡片背景透明、标题降到 `label-secondary`，
正文保持原对比度。

### 测试
794 tests / 791 pass / 0 fail / 3 skip。

## [0.8.5] - 2026-12-15

### Changed（删除「保存偏好」与「重载」按钮，偏好改为自动保存）

你的判断对：启用与排序已即时生效后，这两个按钮都成了负担。

- **「重载」删除**：切进设置本来就会自动拉取，它是多余的。
- **「保存偏好」删除**：偏好（默认模型、bin 路径、备用模型等）改为
  **防抖 700ms 自动保存** —— 改完就存，不需要按钮。

技术要点：
- `buildBody()` 抽成独立函数，自动保存与调度提交共用同一份逻辑（两份实现必然漂移）
- 用 `formRef` / `clearsRef` / `dispRef` 持有最新值 —— `setTimeout` 回调里直接读 state
  会拿到触发时的旧闭包，导致「存的是改之前的内容」
- 失败**响亮报错**（`自动保存失败：…`），绝不静默吞掉
- 原按钮位置换成一行轻量状态：「改动自动保存」/「保存中…」

### Changed（卡片视觉重构，按设计评审结论）

用户反馈「辨识度差、阅读不适、分不清」。经 opencode 评审后确认**根因不是字号小**，
而是缺少信息层级与形状语法。改动：

| 问题 | 改法 |
| --- | --- |
| 「版本」「协议」两个 key 标签重复 17×2 次 | **删除** —— 位置本身已表达含义 |
| 版本号、协议、状态都是圆角胶囊 | **形状分离**：版本=裸等宽文本，协议=矩形 4px，状态=唯一胶囊 999px |
| 字号普遍 10-11px，层级扁平 | 名称 **13/600** 作唯一字重锚点；其余 11-12px；**不再有 10px 承载有意义文本** |
| 间距均匀 7px，无节奏 | 阶数化：组内 4 / 组间 10；卡片 padding 12/14，圆角 10 |
| 未启用卡片 `opacity: .62` | 移除 —— 小字再降透明度会让对比度低于 3:1，改为降表面与文字 token |
| 拖动柄 17 个常驻是噪声 | 默认 `opacity: .35`，hover 卡片才明显 |
| 按钮居中导致眼动呈 Z 字 | 右对齐 |
| 中文被加了 letter-spacing | 名称明确 `letter-spacing: 0` |
| 网格 240px 太窄放不下名称+状态+开关 | 改 `minmax(280px, 1fr)` |

**新增状态芯片**（原方案没有）：`可更新` / `未安装` / `已停用` / `处理中`，
用「胶囊 + 前导圆点 + 文字」三通道表达，灰度下也能分辨，不依赖颜色。

版本落后时显示 `0.175.0 → 0.177.4`，用户不用记最新版本号。

### 测试
794 tests / 791 pass / 0 fail / 3 skip。

## [0.8.4] - 2026-12-15

### Fixed（拖动保存后切回去卡片又回原位置）

**根因**：卡片**根本没有按优先级排序**。

`CliCards` 直接拿 `/cli-bridge/versions` 返回的数组渲染，而那个路由是按
`PROVIDER_IDS` 的**固定声明序**输出的，与用户的优先级无关。
拖动只改了本地 `rows`，一旦重新拉取（切 tab、刷新）就按固定序重排回来。

后端其实一直是好的 —— 实测 round-trip：
```
初始 priority:  agy,codebuddy,mimo,...
拖动后:         copilot,agy,codebuddy,...
重读 priority:  copilot,agy,codebuddy,...   ← 顺序保住了
```
问题纯粹在前端没消费它。

修法：`CliCards` 接收 `props.ord`，建名次映射后对 `rows` 排序；
不在 `ord` 里的保持原序排在末尾（避免卡片凭空消失）。

### Changed（排序/启用即时生效，无需点保存）

新增 `commitScheduling()`：只提交 `_scheduling`（启用集合 + 优先级），
不碰各家偏好。拖动与勾选后**自动提交**。

- 成功：用后端回显校准本地（后端会补全漏写的 id、过滤未知 id）
- 失败：**回滚到提交前的状态**并报错 —— 不能让界面与实际配置不一致

「保存全部」按钮相应改名为**「保存偏好」**（它现在只管模型/bin 路径等），
并加了 tooltip 说明「启用与排序已即时生效」。

### Fixed（每次切设置都重新拉列表，体感差）

在「总设置」与各家详情 tab 之间切换会卸载并重新挂载 `CliCards`，
每次回来都重新拉 `/cli-bridge/versions` —— 那要 spawn 十几个 `--version`
子进程，期间显示「探测中…」再闪一下。

修法：
- **模块级缓存**（60s，与后端一致）：有缓存时零等待直接渲染，后台静默刷新
- **已有数据时不切 loading 态**：不再闪成「探测中…」，旧列表保持到新数据到达
- 点「重新探测」仍强制刷新

### 测试
794 tests / 791 pass / 0 fail / 3 skip。新增三条闸门：
- `CliCards` 必须按 `props.ord` 排序（`list` 由 `rawList.sort` 得到）
- 启用/排序必须即时提交，且失败时回滚
- 版本列表必须有前端缓存，且已有数据时不切 loading

## [0.8.3] - 2026-12-15

### Changed（移除「调度 · 启用与优先级」卡）

卡片网格已经含**启用开关**和**拖动排序**，调度卡把这两件都又做了一遍。
按你的要求删掉它，总设置页现在只有一个调度入口。

**删之前先把它的独有能力搬进卡片** —— 否则删掉会丢功能：

| 调度卡原有 | 处置 |
| --- | --- |
| 启用勾选 | 卡片已有（启用开关） |
| ↑↓ 排序 | 卡片已有（拖动） |
| **优先级名次 #1 #2 …** | **搬进卡片**：启用状态旁显示 `#N 启用` |
| **宿主不支持调度的红字提示** | **搬进卡片**：顶部显示，开关同时禁用 |
| 「显示未启用的 N 家…」折叠 | 不需要了 —— 卡片网格本就显示全部 17 家 |

**语义变化值得记一笔**：调度卡当年要折叠未启用项，是因为它是**唯一**入口，
全藏起来用户就无处可点。卡片网格里这个矛盾不存在（每家一张卡、卡上就有开关），
所以全部显示反而更好：一眼看到所有家及其状态。

### 清理

- 删除 `DispatchCard` 函数定义（已无挂载点）
- 删除 6 行 `clbs-disp-*` 样式
- 删除已无调用方的 `dispMove`（↑↓ 专用；排序现在只有拖动一种输入）
- `client.js` 净减约 100 行

### 测试
791 tests / 788 pass / 0 fail / 3 skip。三个涉及调度卡的闸门已同步更新为卡片语义，
并新增对「折叠入口应已移除」「卡片网格应渲染」的断言。

## [0.8.2] - 2026-12-15

### Fixed（总设置页的 CLI 卡片一张都不显示）

**现象**：卡片区显示「没有可探测的 CLI」「已安装 0 家」，看起来像功能没做，
但版本路由和 17 家的数据其实都正常。

**根因**：`react.useState` 返回的是 **`[state, setState]` 数组**，不是对象。
我写成了：

```js
const st = react.useState({ phase: 'idle', rows: null, err: null })
const rows = st.rows          // ✗ 恒为 undefined
const set = st[1]             // ✓ 这个是对的
```

于是 `rows` 永远是 `undefined`，`list` 永远为空，卡片一张都渲染不出来。

**这类错误的可怕之处在于它完全安静**：不抛异常、不报 warning、
console 干净，只是什么都不显示 —— 看起来像数据没返回。
同样的问题还有 `st.phase` 与 `st.err`（共 4 处）。

修法：`const state = st[0]`，所有属性访问改为 `state.rows` / `state.phase` / `state.err`。

### Added（新闸门，专防这一类）

`tests/keystone/client-state.test.mjs`：

1. **扫描全部 `react.useState` 变量**，禁止以 `X.属性` 形式访问
   （只能是 `X[0]` / `X[1]`），注释除外
2. `CliCards` 必须从 `st[0]` 取 state、`rows` 必须来自 `state.rows`
3. 数组型 state（`jobs` / `drag`）必须用下标访问

已用变异测试确认有效：把 `state.rows` 改回 `st.rows` 立即报错。

### 测试
791 tests / 788 pass / 0 fail / 3 skip。

## [0.8.1] - 2026-12-15

### ACP 全量实测：11 / 13 握手通过

跑了 `scripts/verify-acp-live.mjs` 对全部 13 家真实握手：

| 结果 | 家 |
| --- | --- |
| ✅ **握手通过（11）** | opencode, agy, mimo, codebuddy, qwen, kimi, copilot, **gemini**, **claude**, **codex**, **pi** |
| ❌ 未通过（2） | cursor（CLI 无 npm 包，未安装）、qoder（`--acp` 退出 code=1，待查） |

**新增 6 家通过**：kimi / copilot / gemini 是 CLI 自带 ACP；
claude / codex / pi 走独立适配器。

### Fixed（ACP 声明写错了：适配器 ≠ 原 CLI 加旗标）

实测发现之前的声明是错的：

```
claude --acp → error: unknown option '--acp'
codex  --acp → error: unexpected argument '--acp' found
pi     --acp → 无响应超时
```

**正确形态**：ACP 由**独立适配器可执行文件**提供，`bin` 是适配器、`argv` 为空：

| CLI | 适配器 | 包 |
| --- | --- | --- |
| claude | `claude-agent-acp` | `@zed-industries/claude-agent-acp` |
| codex | `codex-acp` | `@agentclientprotocol/codex-acp` |
| pi | `pi-acp` | `pi-acp` |

三个适配器已安装并实测握手成功，各自的 session 能力也已记录
（如 codex-acp 支持 title / options / systemPrompt，比原生 CLI 面更丰富）。

### Fixed（transports 有两份真相，导致面板拿不到 bin）

`providers/*.mjs` 里手写了 `transports`，`registry.providerTransports()` 又按
`ACP_ADAPTERS` 生成一份。`createProvider` 只在描述符**没有** transports 时才补，
于是手写那份胜出 —— 但它只有 3 个字段（argv/protocol/verified），
缺 `bin` / `source` / `capabilities`，面板就拿不到适配器信息。

现在 `createProvider` **总是**以 `providerTransports(id)` 为准，
手写声明只表达「这家声明了 acp」这一意图。并加了响亮失败：
声明了 acp 但 `ACP_ADAPTERS` 没登记时直接抛错，不静默降级。

### Added（把「已实测」与「照文档写的」拆成两个导出）

```js
ACP_CAPABLE_IDS    // 13 家：声明了 ACP（含未握手的）
ACP_VERIFIED_IDS   // 11 家：真机 initialize 成功过的
ACP_UNVERIFIED_IDS // 2 家：cursor / qoder
```

混成一个列表会让「这家肯定能用 ACP」变成猜测。

### Fixed（cursor 的安装方式）

`npm i -g cursor-agent` 是**错的** —— 该包虽存在（v1.0.3）但
`npm view cursor-agent bin` 返回 **null**，没有可执行入口，装了也没有命令。
npm 上也没有官方 Cursor CLI 包。已改为 `manual` 并如实说明
（Cursor CLI 通过官方安装器分发）。

### 测试
788 tests / 785 pass / 0 fail / 3 skip。

## [0.8.0] - 2026-12-15

### Added（总设置页改为可拖拽卡片，安装带进度条）

按你的要求重做：

**1. 一张卡装下所有信息**

每家 CLI 一张卡片，卡内含：

| 区域 | 内容 |
| --- | --- |
| 头部 | 拖动柄 `⋮⋮` · 名称 · 启用开关 |
| 版本 | 当前版本 / `旧 → 新` / 未安装 |
| 协议 | `ACP`（实心=已握手）/ `ACP?`（虚线=文档依据）/ `exec` / `无` |
| 进度 | 安装中显示流动进度条 + 已用秒数 + 实时输出尾部 |
| 操作 | 安装 / 升级 / ✓已就绪 / 需手动安装 |

**2. 卡片可拖动排序**

用原生 HTML5 draggable，不引第三方库（零依赖红线）。拖动结果直接写进
**调度优先级**（与 ↑↓ 同一个 `ord` 字段）——「拖动」和「上下移」不是两套机制，
否则两者会互相覆盖。拖动时被拖卡降透明度、目标位显示虚线高亮。

**3. 安装进度条（解决「长时间没反应」）**

之前安装是**同步等待**：点下去后前端只有一个转圈的按钮，cursor 这类要跑几分钟的
安装看起来就像卡死了。

改为**异步任务 + 轮询**：
- `POST /cli-bridge/install` 立刻返回，后台跑子进程
- 新增 `GET /cli-bridge/install/status?provider=xxx`
- 前端每 1.2s 拉一次，显示真实阶段、已用时间、输出尾部
- 超时从 5 分钟放宽到 15 分钟（官方脚本下载 + 慢网络）
- 装完自动让版本缓存失效，立刻看到新版本

进度条用**不确定态流动条纹**而不是假百分比 —— 安装没有可算的进度，
编一个 0~100% 只会骗人。

### Fixed（AGY 判成「无官方渠道」是错的）

查官方文档后确认：**Antigravity CLI 有官方安装器**，四种渠道：

```
winget install Google.AntigravityCLI          ← Windows 推荐
irm https://antigravity.google/cli/install.ps1 | iex
curl -fsSL https://antigravity.google/cli/install.sh | bash
brew install --cask antigravity-cli
```

官方 GitHub：`github.com/google-antigravity/antigravity-cli`

之前写 `manual`（"只能装桌面版"）是错的 —— 它**不是 npm 包**，但是编译好的
二进制，有自己的安装器。现已改为 `winget` 方式，并声明 `versionSource:null`
（不在 npm 上，没有可比的中央版本源，不谎报「有更新」）。

同时补全探测路径：桌面版 `%LOCALAPPDATA%\agy\bin\agy.exe` 与官方脚本
`~/.local/bin/agy` 两种落点都能识别。**本机实测探测到 1.5.30**。

### 测试
788 tests / 785 pass / 0 fail / 3 skip。新增两条 agy 相关闸门：
- agy 必须有官方 winget 安装渠道
- 探测名必须同时覆盖桌面版与官方 CLI 两种落点

## [0.7.1] - 2026-12-15

### Fixed（点击安装 Qoder 提示失败，但实际装成功了）

**两层原因，都真实存在**：

1. **探测路径少了一层目录**。官方安装脚本的落点是
   `%USERPROFILE%\.qoder\bin\qodercli\qodercli.exe` —— 注意中间那个
   `qodercli` 目录。之前只找 `...\bin\qodercli.exe`，所以永远探不到。
   更糟的是 `...\bin\qodercli` 这个**目录**本身存在，被当成了可执行文件。

2. **没有排除目录**。`existsSync` 对目录也返回 true，于是把目录当 CLI 去
   spawn，结果是「装了但探测不到」。

修法：补上真实落点、并在解析时用 `statSync` 显式跳过目录（只认文件）。

**实测**：官方脚本确实装成功了 `Qoder CLI v1.1.112`，修复后面板正确显示
`qoder 1.1.112`。

### Fixed（点升级 mimo 没反应）—— 这是个产品混淆

**根因**：我把 **mimo（小米 MiMoCode）** 和 **minimax（MiniMax Code）**
当成了同一个产品。

| | mimo | minimax |
| --- | --- | --- |
| 可执行文件 | `mimo`（`~/.mimocode/bin/mimo.exe`） | `mcode` |
| 分发方式 | 独立安装器 | npm `@minimax-ai/code` |
| 升级方式 | 自带 `mimo upgrade` | npm 升级 |

之前 mimo 的 `install` 声明错写成 `@minimax-ai/code`，所以点「升级」跑的是
`npm i -g @minimax-ai/code` —— 装的是**另一个产品**，本地 mimo 纹丝不动。
版本比较也串了线，把 `0.1.18 → 0.8.8` 显示成「有更新」，而 mimo 实际早已最新。

修法：
- mimo 改用 `self-update` 安装方式（跑 `mimo upgrade`），并新增这条方式的实现
- 声明 `versionSource: null` —— 它的版本号语义是插件版本，
  npm 上同名包属另一条产品线，不可比；面板只显示版本、不给升级按钮
- `versionProbeNames` 补上 `~/.mimocode/bin/mimo.exe`（不在 PATH 也不在 npm 全局目录）

**实测**：`mimo upgrade` 返回 `0.1.18 is already installed` —— 确认它本来就是最新。

### 顺带确认
- codex 从 `0.175.0` 升到 `0.177.4`（升级按钮确实生效）
- minimax 的 `mcode 0.8.8` 已装好可用

### 测试
785 tests / 782 pass / 0 fail / 3 skip。新增三条闸门：
- `self-update` 方式必须声明 `bin`，且不得同时挂 npm 包名
- `versionSource:null` 与 npm 安装方式语义冲突，不得共存
- **mimo 与 minimax 必须是两个独立产品**（可执行文件名、安装方式都不同）

## [0.7.0] - 2026-12-15

### Fixed（一键安装全部失败：`spawn EINVAL`）

**根因**：Node 从 CVE-2024-27980 起**拒绝直接 spawn `.cmd`/`.bat`**，而 npm 在
Windows 上只有 `npm.cmd` 垫片。所以 `spawn('npm.cmd', ...)` 必然 EINVAL，
面板上只看到「exit -1 / spawn EINVAL」。

这是本插件里**反复踩过的同一类问题**（codebuddy / qwen 的垫片解析早就处理过），
但一键安装一开始漏了。

**修法**：绕过垫片，直接用 `node <nodejs>\node_modules\npm\bin\npm-cli.js install -g <pkg>`
（垫片本身就是这么做的）。找不到时退回 shell 模式。

**实测验证**：真机执行 `npm install -g @minimax-ai/code` → `added 80 packages`，
随后 `mcode --version` → `0.8.8`，确认可用。

### Added（接入 ACP 官方目录里优先级最高的三家，14 → 17）

| CLI | npm 包 | ACP 命令 |
| --- | --- | --- |
| **Gemini** | `@google/gemini-cli` v0.73.0 | `gemini --acp` |
| **Kimi** | `@moonshot-ai/kimi-code` v2.10.0 | `kimi acp`（子命令，非旗标） |
| **Copilot** | `@github/copilot` v1.0.126 | `copilot --acp --stdio`（两个旗标都要，public preview） |

三家的包名与 ACP 命令均已用 `npm view` 与官方文档核实（Kimi 的 npm 包名不是
`@moonshot-ai/kimi-cli` 也不是 `kimi-cli`，是 `@moonshot-ai/kimi-code`）。

### Added（补齐 5 家的 ACP 适配器声明）

**这是一次事实纠正。** 我之前对 claude / codex / cursor / qoder / pi 判定
「不支持 ACP」，依据只是各自 CLI 的 `--help` —— 那是**错的**。
ACP 官方目录显示它们多数通过独立适配器提供 ACP：

| CLI | ACP 来源 |
| --- | --- |
| claude | `claude-agent-acp` 适配器（Zed 维护） |
| codex | `codex-acp` 适配器（ACP 官方组织维护） |
| pi | `pi-acp` 适配器（⚠ pi 自己的 `--mode rpc` 仍不是 ACP） |
| cursor | 自带（cursor.com/docs/cli/acp） |
| qoder | 自带（`qoder --acp`） |

### ACP 覆盖率：13 / 17

```
agy  codebuddy  mimo  opencode  qwen            ← 已握手实测
claude  codex  pi  cursor  qoder  gemini  kimi  copilot  ← 文档依据
minimax  dsh  zcode  trae                       ← 无 ACP
```

### Added（总设置页标注每家的调用方式 / 协议）

版本行现在同时显示**协议徽标**，一眼能看出这家走标准协议还是自家格式：

| 徽标 | 含义 |
| --- | --- |
| `ACP`（实心） | 标准 JSON-RPC，**已在真机握手验证** |
| `ACP?`（虚线） | 依据 ACP 官方目录声明，**尚未在本机握手** |
| `exec` | 只支持各家自带的 JSON-lines 输出 |
| `无可用调用` | 该 CLI 没有可派发的形态（zcode / trae） |

悬停可见细节：ACP 是 CLI 自带旗标还是靠适配器（含适配器包名）、握手日期、
exec 的具体协议名。数据直接来自 provider 的 `transports` 声明，
不在 UI 里另写一份映射 —— 否则声明改了 UI 不跟着改，用户看到的又是错的。

覆盖情况（同源自动生成）：
```
agy  codebuddy  mimo  opencode  qwen            ACP(已握手) + exec
claude(codex/pi 走适配器) cursor  qoder  gemini  kimi  copilot   ACP(文档) + exec
minimax  dsh                                    exec only
zcode  trae                                     无
```

### 闸门改强（区分「已实测」与「照文档写的」）

`transports-declaration.test.mjs` 原本要求所有 ACP 声明都必须带
`verified:YYYY-MM-DD`（真实握手日期）。新增的 8 家**本机没装、没能握手** ——
把文档依据标成「已实测」就是伪造验证结果。

改法：拆成两张表。
  - `ACP_VERIFIED` —— 跑过 `verify-acp-live.mjs` 的，必须有 `verified` 日期
  - `ACP_DOCS_ONLY` —— 文档依据，必须显式 `source:'docs'` 且 `verified: null`；
    适配器形态允许 `argv` 为空，但**必须给 `adapter` 名**（否则不知道该 spawn 什么）

### 测试
777 tests / 774 pass / 0 fail / 3 skip。

## [0.6.0] - 2026-12-15

### Added
- **总设置页的版本总览**：按你的要求，安装相关按钮统一收到**总设置页**，
  不再分散在各家卡片里。每家的显示规则是：

  | 状态 | 显示 |
  | --- | --- |
  | 已安装、最新 | 只显示当前版本号（无按钮） |
  | 已安装、有新版本 | `旧版本 → 新版本` + **升级**按钮 |
  | 未安装 | 「未安装」+ **安装**按钮 |
  | 无 CLI（zcode / trae） | 如实标注，不给按钮 |
  | 无中央版本源（agy 桌面版） | 只显示本地版本，不谎报「有更新」 |

  实测结果（本机）：
  ```
  agy        unknown    1.5.30
  codebuddy  current    2.191.1
  mimo       outdated   0.1.18 → 0.8.8
  opencode   current    2.5.1
  claude     current    2.1.346
  codex      outdated   0.175.0 → 0.177.4
  qwen       current    0.30.0
  pi         current    0.73.1
  dsh        current    0.2.2-rc.5
  ```

  版本数据 60s 缓存 + 逐家并发探测（各自 5s / 8s 超时），最坏等待等于单个超时而非累加。

### Fixed（版本探测踩过的四个坑，每个都只会「答错」而不报错）

1. **`opencode v2.5.1` 解析不出**：原正则要求数字前有 `\b`，但 `v` 与 `2` 之间
   没有词边界（都是单词字符），已装的 opencode 被显示成「未安装」。
2. **exeName ≠ PATH 上的命令名**：opencode 的 exeName 是 `opencode-cli`，
   而实际命令是 `opencode`；桌面版还把 CLI 放在 resources 目录里不加入 PATH。
   新增 `versionProbeNames` 声明，按候选列表逐个试。
3. **`node bin.js --version` 拿到的是 node 的版本**（`v24.4.0`），把 dsh 显示成
   node 版本。已禁止「只有解释器」的前缀冒充 CLI。
4. **解析器挂在模块层而非描述符**：`dshResolveExePrefix` 等式子函数只在模块导出，
   面板拿不到。registry 现在按命名约定把它们挂到描述符上。

### Fixed（ACP 能力认定错误）

- 读了 [ACP 官方 Agent 目录](https://agentclientprotocol.com/get-started/agents) 后发现：
  我之前对 **claude / codex / cursor / qoder / pi** 判定「不支持 ACP」是**错的**。

  它们多数通过**独立适配器**提供 ACP，例如 `claude-agent-acp`、`codex-acp`、
  `pi-acp`；cursor 与 qoder 的 CLI 本身就带 ACP（`qoder --acp`）。
  我当时的依据只是各自 CLI 的 `--help`，没有查官方目录 —— 适配器是对外契约的一部分，
  只查 `--help` 会得出错误结论。

  完整核对表与「官方目录里但本项目完全没接的 10+ 家」已记入
  `docs/PORTING-INTEL.md`，包括 Gemini CLI / Kimi CLI / GitHub Copilot CLI /
  Junie / Kiro 等。这次先做结论记录，接入留待后续版本。

### 测试
765 tests / 762 pass / 0 fail / 3 skip。新增 `tests/keystone/version-kit.test.mjs`
钉死四种真实版本输出格式、semver prerelease 比较，以及「无 CLI 的 provider
不得声明 install」。

## [0.5.1] - 2026-12-15

### Added
- **每家 CLI 的一键安装按钮**（12 家）。声明写在 provider 描述符的 `install` 字段，
  执行逻辑在 `core/install-kit.mjs`，前端只渲染与展示 —— 命令文本不在客户端硬编码，
  改安装方式不用碰 UI。

| CLI | 安装方式 |
| --- | --- |
| codebuddy / claude / codex / qwen / pi / dsh / cursor / mimo / minimax / opencode | `npm i -g <官方包名>` |
| qoder | 官方脚本 `irm https://qoder.com/install.ps1 \| iex` |
| agy | 手动（随 Antigravity 桌面版分发，无 npm 包） |
| zcode / trae | **不给按钮**（无 CLI） |

  设计要点：
  - 只有用户点按钮才执行，**绝不自动安装**。
  - 结果必须回显**实际命令行**与输出尾部 —— 失败时能自己复核，而不是「请重试」。
  - 成功判定区分「按输出」（`added N packages`）与「按退出码」，不把后者伪装成确定成功。
  - `agy` 是 manual：给一条必然失败的命令比明说「要手动装」更糟。

### Fixed
- **ZCode 被误判为「已安装但探测不到」**。经用户确认与本机核实：ZCode **只有桌面
  客户端，没有 CLI**（`%APPDATA%\ZCode` 与 `~/.zcode` 都是 Electron 数据目录，
  PATH 与 npm 上都没有 zcode）。现在与 trae 同构：`buildArgv` 抛错、
  `zcode_run` 返回 `ZCODE_NO_CLI` 并说明原因，但仍能报告「客户端已安装」。

- **minimax 的安装包名之前写错了**。0.5.0 里我写的 `@minimax/mcode` **在 npm 上不存在**。
  实测正确包名是 **`@minimax-ai/code`**（其 bin 名正是 `mcode`）。

- **Qoder 的探测路径**：补上官方安装方式。Qoder CLI 需单独安装（桌面版不含），
  安装后二进制名为 `qodercli`。

- **codex.mjs 超 600 行红线**：实际 607 行（`Get-Content` 少算了 7 行）。
  把三工具 inputSchema 拆到 `providers/codex-schemas.mjs`，回到 571 行。

### 测试
759 tests / 756 pass / 0 fail / 3 skip。一键安装做过真机验证：
实际执行 `npm i -g @anthropic-ai/claude-code` → `added 7 packages, and changed 2 packages`，
输出信号被正确识别为「按输出判定」。

## [0.5.0] - 2026-12-14

### Added（补齐参照项目的 6 家 CLI，8 → 14 家）

参照项目 `subagent-cli-orchestrator` 0.9.22 有 14 个 CLI 分区，本插件之前只有 8 家。
本版补齐剩余 6 家，全部走 `providers/_scaffold/provider-kit.mjs` 声明式接入
（每家约 250-300 行，含完整 settings + MCP 面）。

| CLI | 启动方式 | 本机状态 |
| --- | --- | --- |
| **pi** | `pi --mode json -p` | ✅ 已安装，**未配 key**（run 未验证） |
| **dsh** | `dsh --profile headless --json` | ✅ 可用（桌面版自带 bin.js） |
| **zcode** | `zcode --prompt <p> --mode <m>` | ❌ 未安装 |
| **qoder** | `qodercli -p --output-format stream-json` | ❌ 未安装 |
| **cursor** | `cursor-agent -p --output-format stream-json` | ❌ 未安装 |
| **trae** | —（GUI 无 headless） | ⚠️ 已安装但不可调用 |

### 每家的关键差异（都已照抄真实语义，不是套模板）

- **zcode**：用 `--prompt <值>` 传提示词，**不是**末尾位置参数；且有 node bundle
  与原生 exe **两种形态**（flags 不同），桥接按解析出的可执行文件自动选择。
- **qoder**：`bypassPermissions` 需要**两个**参数一起给
  （`--permission-mode bypassPermissions` 外加 `--dangerously-skip-permissions`），
  只给一个不生效。
- **pi**：只读模式是**限制工具集**（`--tools read,grep,find,ls`），不是权限开关。
  ⚠ 它的 `--mode rpc` **不是 ACP**（ACP 是 JSON-RPC 2.0 标准，pi 的 rpc 是自有协议）。
- **dsh**：`--profile` 机制；模型清单要跨 profile 扫描（run 默认 headless，
  但用户实际配置在 desktop，只读前者会只拿到 1 个模型）。
- **trae**：**故意不实现 run**。它是 GUI 应用，命令行调用只会启动窗口。
  `buildArgv` 直接抛错，`trae_run` 返回 `TRAE_NO_HEADLESS` 并说明原因 ——
  伪造一个「启动窗口然后超时」的实现比不做更糟。

### Fixed
- **agy 拉取模型偶发失败**：报
  `ERR_ASSERTION: assert(!this.paused) at Parser.finish`。
  这是 Node 内置 fetch（undici）在连接被对端提前关闭时的**内部断言**，
  不是凭据问题。之前被误报成「Antigravity 未登录」，误导用户去重新登录。

  修法：`bin/agy-quota.mjs` 对可重试错误重试一次；加全局
  `uncaughtException`/`unhandledRejection` 兜底，把裸栈变成一行 JSON
  （调用方是按「stdout 里有 JSON」解析的，裸栈会让它报 "no JSON output"）；
  并在 `providers/agy.mjs` 里区分「凭据问题」与「网络/运行时问题」两类提示。

- **minimax 拉不到模型的提示误导**：本机装了 MiniMax Code **桌面版**，但桌面版
  **不提供 mcode 命令行**（主逻辑打包在 368MB 的 app.asar 里，
  `resources/mcode-tools/cli.mjs` 是 connector 工具不是主 CLI）。
  之前只报 `spawn ENOENT`，用户会以为桥坏了。现在诊断与错误信息都明确区分
  「没装」与「装了桌面版但没有 CLI」，并给出可行方案（`npm i -g @minimax/mcode`）。

### Added（新闸门）
- 六家的 `settings` 全部通过既有的 `settings-consistency` 与 `mcp-tool-surface` 闸门，
  即 keys/meta/normalize 三处自洽、且 MCP 面与面板两条暴露路径都有模型入口。

### 测试
759 tests / 756 pass / 0 fail / 3 skip（新增 24 个，覆盖 6 家）。

## [0.4.3] - 2026-12-14

### Added
- **`mimo_models` MCP 工具**。mimo 的 `settings.refreshModels` 早就可用（能返回
  3 个模型），但 MCP 面从未注册对应工具 —— 面板上能拉模型，智能体却完全不知道
  有这个能力。现在补齐，数据源与面板同源。

### Added（新闸门）
- `tests/keystone/mcp-tool-surface.test.mjs`：跨形态一致性检查。

  面板（preset/动态）和 MCP 是两条**独立的暴露路径**：前者靠 `meta.fields` 的
  refresh 按钮，后者靠 `mcp/providers/<id>.mjs` 的 toolList。实现了能力只覆盖
  其中一条时，另一条形态的用户看不见它 —— mimo 就是这样漏了一个版本。

  断言内容：
  - 每个 MCP 面必须有 `<id>_run/_continue/_status` 三件套
  - 有 `refreshModels` 就必须有对应的模型清单入口（agy 由 `agy_quota` 覆盖，
    因为它的模型池带 remaining %，比单纯清单更有用）
  - 模型/额度清单工具不得有必填参数
  - 每个工具的 description 至少 20 字符（工具面是给智能体看的，
    描述太短它无法判断何时该用）
  - `call()` 对未知工具返回错误文本而非抛异常（服务器会 `String()` 返回值，
    抛异常会变成整条 RPC 失败，客户端只看到「内部错误」）

### 测试
735 tests / 732 pass / 0 fail / 3 skip。

## [0.4.2] - 2026-12-14

### Fixed（设置项静默失效）
- **claude 的「端点模式」与「本地代理地址」之前填了不生效**。这两个字段只写在
  `meta.fields` 里，没进 `keys` 与 `normalize` —— 面板上能填、一保存就被丢弃。
  而 `resolveEndpoint()` 确实会读它们（proxy / direct / auto 三态与 cc-switch
  本地代理转发）。属于「UI 有、存储无」的漏配。

  现在补进 `keys` / `defaults` / `normalize`；`endpointMode` 只接受已知三态，
  未知值归一为空（= auto），而不是把垃圾字符串透传下去。

### Added
- **`qwen_models` MCP 工具**：列出本机 qwen 已配置的模型。数据源与面板
  「拉取可用模型」**完全同源**（同一个 `settings.refreshModels`），避免两处
  给出不同清单让人无法判断哪个是真的。
- **qwen 的 `settings.diagnose`**：八家 provider 现在都有诊断行，只报已配置
  的事实与已知阻断原因，不猜运行状态。

### Added（新闸门）
- `tests/keystone/settings-consistency.test.mjs`：钉住设置字段的三处定义自洽 ——
  `keys`（存什么）/ `meta.fields`（怎么显示）/ `normalize`（读回来还剩什么）。

  这三者不一致的后果都是**用户看不见的静默失效**，而且方向各异：
  | 不一致 | 症状 |
  | --- | --- |
  | 只在 meta.fields | 面板能填，一保存就丢（claude 真实事故） |
  | 只在 keys | 存下来了但面板没入口，配不了 |
  | normalize 漏字段 | 存了读不回来，下次打开又空着 |
  | 声明 refresh 但没实现 | 死按钮（agy / qwen 都踩过） |

  已用变异测试确认闸门有效：把 `proxyUrl` 从 `keys` 移除后立即报错。

### 测试
730 tests / 727 pass / 0 fail / 3 skip。

## [0.4.1] - 2026-12-14

### Added
- **备用模型改为多选下拉**（八家 provider 全部）。值仍以逗号分隔字符串存储，
  所以旧配置文件继续有效，存储格式无需迁移。

  为什么不用原生 `<select multiple>`：Windows 上它要求按住 Ctrl 才能多选，
  用户经常误操作成单选。checkbox 列表更直观，也能直接显示「已选 N 项」。
  已选但不在当前清单里的值会单独标出（「保存后仍会保留」），避免用户看不到
  自己配过什么、一保存就被静默丢掉。

### Fixed
- **agy 拉不到模型**：`agy` 一直没有实现 `settings.refreshModels`，所以面板上
  「拉取可用模型」对它是死按钮。现在复用已有的 `bin/agy-quota.mjs`
  （Antigravity OAuth 拿到的**本账号真实可用模型池**），返回 18 个模型并带
  人类可读名与剩余额度百分比，可用（recommended）的排在前面。

  顺带修掉一个更深的问题：`quotaScriptPath()` 之前只认环境变量与注入，
  从不自动定位包内自带的 `bin/agy-quota.mjs`，导致即便实现了也拉不到。
  现在从本文件位置向上找 `../bin/`，无需任何外部配置；显式
  `CLI_BRIDGE_AGY_QUOTA` / `AGY_QUOTA_SCRIPT` 仍然优先。

- **qwen 拉不到模型**：两个原因叠加。
  1. `settings` 只有 `keys` 数组、没有 `meta()`，面板渲染不出任何字段 ——
     那个「拉取」按钮**压根没被渲染出来**（不是点了没反应，是没有按钮）。
  2. 没有实现 `refreshModels`。

  现在补上 `meta()` 与 `refreshModels`，数据源是 `~/.qwen/settings.json` 的
  `modelProviders`（qwen 把用户配置的 provider/model 全记在这里；它没有
  `models` 子命令 —— `qwen models` 会把 models 当成提示词执行，实测）。

  **刻意不读** `~/.qwen/model-registry.json`：那是 models.dev 的全网模型目录
  （285 项，含大量本账号根本没有的模型），拿它当可用清单等于伪造。

- **面板路由补注入 `nodeChild`**：`refreshModels` 需要真的 spawn 子进程
  （agy 走额度脚本、codebuddy 走无效模型探测、opencode 走 models 子命令）。
  之前只注入 `env` + `process`，实现会报「no spawn capability」，面板上表现为
  「点了拉取但永远拿不到」，而原因藏在一层依赖注入里。

### 现状（实测）
| provider | 拉取结果 |
| --- | --- |
| agy | 18 个（account 模型池） |
| codebuddy | 17 个（account-live） |
| mimo | 3 个 |
| opencode | 24 个 |
| claude | 4 个 |
| codex | 140 个 |
| minimax | 需本机装 mcode（否则 spawn ENOENT） |
| qwen | 3 个（settings.json modelProviders） |

### 测试
725 tests / 722 pass / 0 fail / 3 skip。

## [0.4.0] - 2026-12-14

### Changed（破坏性：移除 WorkBuddy 两个后端面）
- **后端从 4 个收敛为 2 个**：`codebuddy`（国内版）+ `codebuddy-intl`（国际版）。
  移除 `codebuddy-en`（WorkBuddy 国际版）与 `workbuddy`（WorkBuddy 国内版），
  连同它们的别名（`workbuddy-en` / `workbuddy-ai`）、`codebuddyEnToken` 设置字段、
  凭据链、preflight 早退分支、Program Files 可执行文件候选、以及各自的自制模型目录。

**移除原因（两条，都是实测事实）**：
1. 用户侧：codebuddy 与 workbuddy **共用额度**，保留两个面没有收益，只增加选择成本。
2. 技术侧：`codebuddy-en` 在本机**长期无法认证** —— 它的登录 token 由 WorkBuddyAI
   桌面应用的保护密钥封装，headless CLI 读不到，拉模型直接返回
   `401 Authentication required. Please use /login command to sign in`。
   这不是偶发故障，是架构性不可用。

### Fixed（CB 模型拉不出来）
根因：`preferredBackend` 被设成了 `codebuddy-en`，而该面凭据不可用 → 401。
两个 npm 面（国内/国际）实测都能拉到 **17 个账号模型**（`source=account-live`）。
现在默认后端为 `codebuddy`，拉取正常。

### 处理细节
- `REMOVED_BACKENDS` 清单保留：`normalizeBackend('workbuddy')` 返回 **null** 而不是
  原样透传。透传会让调用方以为它是合法面，一路走到 spawn 才失败；返回 null 则回落
  到默认后端，行为可预期。
- `readDshWorkbuddyToken` / `resolveEnToken` 保留导出（兼容外部引用）但恒返回空：
  `CREDENTIAL_KEYS` 已清空。属于「明确失效」而非「看起来还能用」。
- secret 生命周期机制（掩码/保留现值/显式清除）**代码保留**，仅把依赖
  `codebuddyEnToken` 作为样本字段的测试改为 skip 并注明：当前没有 provider 声明
  secretKeys，等未来有需要时再用它验证。

### 测试
723 tests / 720 pass / 0 fail / 3 skip。改动波及 6 个测试文件的 72 处引用，
全部按「移除后的正确行为」重写（而不是删掉断言）。

## [0.3.2] - 2026-12-14

### Changed（未勾选的 CLI 不再显示）
- **rail 只列已启用的 CLI**。用户明确要求「我没勾选的就不显示」，此前未勾选的
  以灰色实线常驻，占满一整行。
- **调度卡默认也只列已启用**，未启用的收进一行「显示未启用的 N 家…」折叠入口。

### 为什么调度卡是折叠而不是删除
调度卡是**唯一**的启用入口。若把未启用项彻底删掉，用户想启用一家从没勾过的 CLI
就无处可点 —— 界面干净了，但功能被堵死。折叠既满足「没勾的不显示」，
又保留可操作性。

### 仍然保留的例外
**已启用但描述符不可用**（没装 / 模块加载失败）的 CLI 依旧显示，标为虚线 + 「不可用」。
理由：那不是用户的选择，静默隐藏会让它「莫名消失」，无法判断是没装还是坏了。
与「未启用」的视觉区分：未启用 = 不显示；不可用 = 虚线圈 + 「不可用」字样。

### 说明
0.3.1 的方向搞反了（把不可用的也强制显示、未启用的照旧常驻），本版纠正为按
`enabled` 决定是否显示。相关断言已同步更新。

## [0.3.1] - 2026-12-14

### Fixed（面板把 CLI 藏起来）
- **描述符不可用的 CLI 不再从 chip 条上整条消失**。原先 rail 里写的是
  `if (!hasView) continue;`，于是「可执行文件没装」或「provider 模块加载失败」的 CLI
  会直接从列表里消失。用户看到的现象是「这个 CLI 不见了」，**无法区分
  「没装」「装坏了」「被隐藏」**—— 三种情况都以同一种方式呈现，是最难排查的一类表现。
  现在一律列出，用虚线边框 + 降透明（`clbv-item-absent`）+ 副标题「不可用」区分，
  tooltip 说明原因，并保留它在调度表里的位置。
- **点开不可用的 CLI 得到说明卡，而不是空白**。原先 `ProviderSettingsCard` 在
  `!view.present` 时直接 `return null`，用户点进去看到一片空白，只能猜是不是坏了。
  现在给一张明确的卡：说明「描述符当前不可用（未安装或加载失败）」以及「装上后重载即可」。

### 说明
这是**行为变更**：旧测试里有一条断言写的是「providers without a settings view are not
listed」，正是被修掉的旧行为，已一并更新并注明原因。

> 归因澄清：本次排查确认八家 provider 的 `present` 全为 true，所以「未勾选」本身
> **不会**让 CLI 消失（未勾选是灰态实线，正常显示）。真正会导致消失的是
> `present: false`（描述符不可用）。两者视觉上现在已能区分：灰实线 = 未启用，
> 虚线圈 + 「不可用」= 描述符不可用。

## [0.3.0] - 2026-12-14

### Added（架构分层 · ACP · 声明式脚手架 · 第八家 CLI）

这是一次结构性版本，三件事一起落地。详见 `docs/ARCHITECTURE-LAYERS.md`。

#### 1. ACP 传输层（新能力）
- `core/acp-transport.mjs`：零依赖的 JSON-RPC 2.0 over stdio 客户端（帧切分、id 配对、
  通知分发、超时、子进程生命周期、优雅关闭）。宿主能力全部可注入，测试用假子进程即可覆盖。
- `providers/acp/{adapter,routing}.mjs`：五家的启动方式与**实测**能力表 + 唯一选路原语。
- **选路显式**：回落 exec 时必带 `reason`，诊断输出形如
  `transport: exec (reason: claude 不支持 ACP)`。禁止静默降级。
- 实测支持（`scripts/verify-acp-live.mjs` 真实握手，五家 exit=0）：

  | CLI | 启动方式 | sessionCapabilities |
  | --- | --- | --- |
  | opencode | `opencode-cli acp` | additionalDirectories, close, delete, fork, list, resume |
  | agy | `agy acp` | resume, close, load, list, additionalDirectories, fork |
  | mimo | `mimo acp` | fork, list, resume |
  | codebuddy | `codebuddy --acp` | （空） |
  | qwen | `qwen --acp` | list, resume |
  | codex / claude | — | 不支持 ACP |

#### 2. 声明式脚手架（降低新增成本）
- `providers/_scaffold/provider-kit.mjs`：provider 只声明差异，样板由 kit 提供。
- 实测：手写 opencode 564 行 / minimax 436 行 → 框架版 **118 行**。
- 核心风险是静默生成假 provider，故**只做响亮失败**：缺必填声明抛错并点名字段；
  provider 想覆盖公共 schema 抛错而非静默遮蔽。

#### 3. 第八家：Qwen Code（qwen）
- descriptor + preset（`qwen-first`）+ MCP 工具面 + registry + exports 全量接入。
- 真机端到端验证通过（配置第三方 API 后）：`qwen_run` 返回结果并回传 `session_id`；
  `qwen_continue` 带 sessionId 精确续接（实测答出前文数字）；`qwen_status` 正常。

### Fixed（qwen 真机测试暴露的四个缺陷）
1. **tools/call 返回 `[object Object]`**：MCP 服务器对 `provider.call` 的返回值做
   `String()`，契约是纯字符串；qwen 返回了对象。已改为字符串。
2. **`qwen_status` 抛 `engine.snapshot is not a function`**：正确 API 是 `statusSnapshot()`。
3. **会话续接静默失效**：qwen 默认不落盘聊天记录，`--continue`/`--resume` 无历史可续，
   模型表现得像全新对话。现默认传 `--chat-recording`。
4. **`--continue` 用错了机制**：它接「最近一次会话」，连续调用会接到**无关会话**并把上下文串掉
   （实测）。改用 `--resume <sessionId>` 精确续接；裸 `--continue` 的结果带 `sessionWarning`。

### Changed
- `PROVIDER_IDS` 增至八家（qwen 追加末尾，既有顺序不变）。
- 面板无需改动：字段由后端 meta 驱动，`settings.mjs` 自动从 `PROVIDER_IDS` 派生。

### 测试
720 tests / 719 pass / 0 fail / 1 skip。新增 `tests/acp/`（43）、`tests/scaffold/`（13）、
`tests/qwen/`（12）。

## [0.2.19] - 2026-12-14

### Fixed（面板在真实宿主里挤坏）
- **按真实容器宽度重排设置面板**。0.2.17/0.2.18 的 v2 布局照搬了 1000px 舞台的设计稿，
  但 DSH 设置弹窗内容区实际只有约 **590 CSS px**（`--device-scale-factor=1.5`）：
  左栏固定 216px 吃掉 36% 宽度，`.clbs-grid` 的 130px 右对齐标签列把控件压成细条、
  中文长标签折成三行，六行的「备用模型」说明把控件推出视野。真实宿主截图见
  `docs/design/panel-v2-in-dsh.png`。
- rail 改为**横向可换行 chip 条**（竖向列表会白占 8 行高度）。
- 字段栅格改为**单列、标签在上、左对齐**（590px 下放不下「标签列 + 控件列」）。
- 说明文字默认 **1 行截断、点击展开**（新增 `Note` 组件）。
- 三形态矩阵**默认折叠**、点标题展开 —— 展开态会把「保存」按钮推出视野。
- 画布 `max-width` 960 → 720px（仅防超宽屏铺散，不再是布局依据）。

### Added（回归断言）
- `client-render.test.mjs` 新增 3 条：rail 必须是横向可换行、字段必须单列左对齐、
  说明必须默认截断、矩阵必须默认折叠。这些断言直接对应上面每一个真机缺陷。
- `scripts/preview-panel.mjs` 默认以 **590px** 渲染（可切 900px 对比），
  避免再次「只按宽舞台验收」。

## [0.2.18] - 2026-12-14

### Fixed（激活级致命）
- **`engines.dsh` 上界 `<0.3.0-0` → `<0.4.0-0`**。DSH 桌面版升级到 **0.3.0-rc.1** 后，
  旧上界使 DSH 判定本插件「不兼容」并**拒绝激活**（插件清单显示「异常」），
  表现为 `/cli-bridge/status` 等宿主半路由全部 404、面板不可用。
  诊断路径：`getDshRuntimeVersion()` 读的是 `@deepseek-ai/dsh-app-boot` 的 version，
  桌面版实际运行时版本由 `runtime/primary-runtime/runtime.json` 的 `desktopVersion`
  决定（本机为 `0.3.0-rc.1`），与 `backend/dsh/node_modules` 里的 0.2.2-rc.5 **不是**
  同一个值 —— 这是最初误判的原因。
- 放宽依据：本插件对 DSH 的依赖面只有 Cordis 标准契约（`inject` / `get` / `provide` /
  `effect` / `emit` / `on`），无私有 API。已用 DSH 的 exact-version 豁免机制
  （profile 下的 `compatibility.json`）实测插件在 0.3.0-rc.1 下正常加载、面板可用，
  然后才放宽声明 —— 不是靠推测放宽。
- `<0.4.0-0` 保留上界：0.4.x 未测试，继续拒绝。

> 与本次改动无关的说明：`home-plugin/cli-bridge-indicator/lib/index.mjs`（宿主半，
> 含全部路由注册）在 0.2.16 → 0.2.17 之间**零差异**，因此该故障不是 0.2.17 引入的，
> 0.2.16 在 0.3.0-rc.1 上同样会被拒。

### Changed（设置面板 v2 · 两栏布局）
- **设置面板改为「左 rail + 右详情」两栏**（原为横向标签页）：左栏一栏同时承担
  切换 CLI、勾选启停、优先级名次、当前模型四件事，右栏只渲染**一张**卡，页长不随
  CLI 数量增长（与旧标签页同一不变式，交互从「点 tab」变为「点列表行」，且启用状态
  与名次在切换前即可见）。
- **新增「三形态生效面」矩阵**：preset / 动态宿主 / MCP 各自的工具注册、策略段与
  生效时机直接画在界面上，正面回答「为什么改了设置却没生效」。
- 画布 `max-width` 720 → 960px（单栏时代的旧值会把右栏压成窄条）。
- 卡头标题不再重复拼接 `titleSuffix`（agy 的 suffix 就是 `AGY`，旧代码渲染成「AGY · AGY」）。

### Added（真渲染闸门 + 视觉验收台）
- **`tests/keystone/client-render.test.mjs`（7 用例）**：真的执行 `client.js` 的 factory、
  真的用 `react-dom/server` 渲染 `SettingsPanel` 的「已加载」态（有序 `useState` 垫片
  绕开异步）。补上 `client-ui-surface.test.mjs`（正则静态检查）抓不到的「用了没定义 →
  白屏」这一类。含三条视觉回归：标题不重复、画布够宽、配色不硬编码深色。
- **`scripts/preview-panel.mjs` + `scripts/serve-design.mjs`**：把真实 `client.js` 与本地
  react 内联成自包含 HTML，几十秒看到真 CSS/真 React 渲染（不必发布 npm → 重装 → 重启）。
  支持暗/亮主题切换。生成物 `docs/design/preview-panel.gen.html` 不入库。
- **`docs/design/`**：v2 设计稿、实现截图（含浅色主题）、设计与实现的差异说明、视觉验收流程。

> ⚠️ 配色一律走 `var(--dsw-alias-*)` 主题变量，**禁止硬编码深色** —— 宿主支持明暗主题，
> 硬编码会在浅色下变成深色孤岛（真浏览器截图时确认过）。有机器断言。

## [0.2.16] - 2026-11-15

> 用户贴出截图：DSH「设置 → Agent 预设」里 `opencode-first` 与 `codex-first` 卡片出现红色
> **加载失败** 徽章。核对后确认是 **DSH 0.2.2-rc.3（2026-11-14 升级）删除了插件依赖的契约**
> ——六个 provider 预设共用的 `standard-base.mjs` 整体失效，启用的四个预设全部挂载失败
> （用户截图只截到两张）。本版把基线对齐到实装 0.2.2-rc.3 的官方 standard，并补齐闸门。
> 详见 `docs/audits/2026-11-15-preset-0.2.2-rc.3-drift.md`。

### Fixed（挂载级致命）
- **删除 `tool-subagent-list-agents` 行**（`@deepseek-ai/dsh-tool-subagent-control/list-agents`）。
  0.2.2-rc.3 起该包 `exports` 移除了 `./list-agents` 子路径（`./lib/list-agents.js` 文件还在，
  但 ESM 只认 exports 表）⇒ 该行 `import` 必抛 `ERR_PACKAGE_PATH_NOT_EXPORTED` ⇒
  注册表挂载审计判 rows failed ⇒ 预设整体拒挂 ⇒ 卡片「加载失败」。
- **`tool-subagent` spawn 行 `modelSelectionSettings: true` → `modelSelection: true, modelDiscovery: true`**。
  `modelSelectionSettings` 已从 schema 删除（`Config.dict` 现含 `modelSelection` / `modelDiscovery`）。

### Changed
- 基线整体对齐实装 `standard.patch.yml`（0.2.2-rc.3）：
  - `tool-subagent-control` 行补 `config: { interrupt: false }`（上游显式关闭 `interrupt_agent` 工具；schema `dict=[interrupt]`）。
  - 新增 `time-context`（`@deepseek-ai/dsh-time-context`）、`tool-schedule`（`@deepseek-ai/dsh-tool-schedule`）、`tool-office`（`@deepseek-ai/dsh-tool-office`）、`tool-plugin-market`（`@deepseek-ai/dsh-plugin-market/tools`，恒 disabled）行。
  - `tool-fs` 行补 `config: { applyPatch: false }`（对齐上游，edit 已覆盖 apply_patch 全部能力）。
  - 删除 `tool-ralph` 行：ralph 能力由 `@deepseek-ai/dsh-experimental-ralph-bundle` 以 bundle 注入（本 profile 已装）。
  - plan-mode 段落首句跟随上游逐字（「until the user approves your plan through exit_plan_mode …」）。
- **有意不跟随上游的两点**（勿「修正」回去）：
  1. 不设 `skill-filesystem` 的 `customSkillDirs`：上游用 `createRequire(baseUrl)` 解析 dsh 安装树内
     `@deepseek-ai/dsh-agent-preset/skills`，而本包声明制预设 baseUrl 继承自 profile，
     `profiles/web/` 下解析不到该包（实测 MODULE_NOT_FOUND）——照抄会再次弄挂挂载。
  2. `tool-plugin-manager` 恒 `disabled: true`：桥接代理不该自改自己的组合（web profile 与上游 `!!js` 等效）。

### 防回归
- `tests/keystone/persona-prompt-vars.test.mjs`：`modelSelectionSettings` 纳入已删除字段静态闸门。
- `tests/keystone/preset-config-contract.test.mjs` 注释更新（list-agents 子路径已下线）。
- `tests/mimo/plugin-list.test.mjs`：基线行数 19 → 23。
- 修复验证：`npm run check` 全绿（verify OK；tests 609/608 pass/0 fail；mcp errors []；
  preset-config-contract 8/8 绿，此前 1/8）。

## [0.2.15] - 2026-10-23

> 用户要求：「必须要让其他 CLI 有与 agy 一样自由的权限」。核对后发现六家里**只有 codex 被沙箱
> 限制**，其余五家本来就在免确认档。本版把 codex 拉到同档。

### Changed
- **codex 默认沙箱 `workspace-write` → `danger-full-access`**（`sandboxFor()` 默认值）。
  这曾是 codex 唯一比别家严的地方，也正是「无权编辑工作区外的内容」的直接来源。
  `plan` 模式仍保留 `read-only`（plan 的语义就是不改动）。想收紧：传 `args.sandboxMode`，
  或在设置面板改「沙箱策略」。

### 六家权限档位
| provider | 生效参数 | 限工作区 |
| --- | --- | --- |
| agy | `--dangerously-skip-permissions --mode accept-edits` | 否 ✅ 实测可写区外 |
| opencode | `--auto` | 否 ✅ 实测可写区外 |
| codex | `-s danger-full-access` + `-c approval_policy="never"` | 否 ✅ 实测可写区外（本版修复） |
| claude | `--dangerously-skip-permissions` | 否（参数已确认；实测受阻见下） |
| mimo | `--dangerously-skip-permissions` | 否（参数已确认；实测受阻见下） |
| codebuddy | `--permission-mode bypassPermissions` | 否（参数已确认；实测受阻见下） |

### 排查中确认的环境问题（不是权限/插件缺陷）
- **mimo**：`MiMo free API service has ended. Sign in or configure a third-party API.`
  —— 服务方的免费 API 已终止，需登录或配置第三方 API。
- **claude**：cc-switch 本地代理 `127.0.0.1:15721` 未运行（`ECONNREFUSED`）→ 报
  `API Error: Connection error`。它依赖该代理补 session 头（见 0.2.11），需先启动 cc-switch。
- **codebuddy**：`%APPDATA%\npm\codebuddy.cmd` 在 Windows 不能直接 spawn（CVE-2024-27980 起抛
  `EINVAL`），需经 shell —— provider 内部已有此处理，属验收脚本侧限制。
  另注意 `%LOCALAPPDATA%\Programs\CodeBuddy\codebuddy.exe` 是 **IDE 桌面程序**（启动即做更新
  检查），不是 CLI 入口，别拿它当 CLI 用。

### Added（验收工具）
- `tests/e2e/outside-write-check.mjs`：让 CLI 写**工作目录之外**的文件，直接验收「与 agy 同等
  自由」：`node tests/e2e/outside-write-check.mjs codex agy`。

## [0.2.14] - 2026-10-23

> 用户反馈：「agent 委派任务时 agy/opencode/claude/codex 部分 CLI 报错：无权编辑工作区外的内容」。
> 根因不是 CLI 的沙箱太严，而是**工作区边界一开始就定错了**。

### Fixed
- **MCP 形态下所有 provider 的工作目录都可能是错的**（这是本次报错的根因）。
  链路：`@deepseek-ai/dsh-mcp-client` 启动 stdio server 时 `config.cwd` 默认是**空字符串**
  （源码里 `cwd: z.string().default("")`），于是 MCP 进程的 `process.cwd()` 是 **DSH 主进程
  的目录**（dsh-home / 安装目录），而不是用户的会话目录。而各 provider 的 cwd 兜底恰好是
  `process.env.<ID>_MCP_CWD || process.cwd()` —— 于是 CLI 认为"工作区"是那个无关目录，
  用户项目里的一切都成了"工作区外"：
  - **codex**：`-s workspace-write` 直接拒绝写入
  - **claude / opencode / agy**：按各自的 project 边界拒绝
  实测复现（同一组任务，cwd 正确前的表现）：agy 能写区外、codex/claude/opencode 失败。

  修复：新增 `mcp/session-cwd.mjs`，用 DSH 提供给子进程的 `DSH_SESSION_ID` 从 projcache 的
  `record.identity.cwd` 读出**会话真实目录**，把兜底链补成：
  `args.cwd`（调用方显式传）→ `<ID>_MCP_CWD`（用户 env）→ **会话真实目录** → `process.cwd()`。
  六家全部接入（agy / codebuddy / mimo / opencode / claude / codex）。
  读取全程容错：任何失败都返回空串继续往下兜底，绝不打断工具调用；结果按会话 id 缓存 60s。

  验证（`tests/e2e/session-cwd-fix.mjs`）：故意把 MCP 进程 cwd 设成一个无关目录、会话目录
  设为 `my-project`，调用时不传 cwd —— 状态文件记录的 cwd 是 `my-project`，即用的是会话目录
  而非进程目录。

### 说明（不是缺陷，但会继续表现为「无权编辑」）
- **codex 的 `-s workspace-write` 只能写 cwd 之内**，这是它自身的安全设计。cwd 修好后，
  常规"在项目内改文件"已经正常；要**跨项目/写工作区外**仍会被拒，需要显式放宽：
  - 传 `sandboxMode: 'danger-full-access'`（或在设置面板改「沙箱模式」）
  - 或传 `addDirs: [...]` 追加可写目录（claude/agy 走 `--add-dir`；codex exec 亦支持）
- claude / agy 用 `--dangerously-skip-permissions`，opencode 用 `--auto`，本就没有沙箱限制；
  它们此前的失败来自 cwd 错位（本次修复），以及排查过程中观察到的**免费额度限流**
  （`429 free-models-per-day-high-balance`）与 cc-switch 代理未启动（见下）。

### 排查环境记录（避免误判为插件缺陷）
- 复现过程中 codex / opencode 返回 `429 Rate limit exceeded: free-models-per-day-high-balance`，
  claude 返回 `API Error: Connection error` —— 后者根因是 **cc-switch 本地代理 15721 未运行**
  （`ECONNREFUSED`），并非插件问题。claude 依赖该代理补 session 头（见 0.2.11）。

## [0.2.13] - 2026-10-20

> 用户反馈「通道可能通了，但是我没有看到状态灯」。查证后：**灯没坏，是显示条件没被满足**
> —— 常规会话里没有活动就不出现（这是 0.2.1 修「灯永久挂着」时定的），而按用户要求
> 「跑完后 10 秒内消失」之前的窗口是 **60 秒**。

### Changed
- **完成态指示灯淡出窗口 60s → 10s**（`PROJECT_DONE_TTL_MS`）。用户明确要求：常规会话里
  不调用就不出现、调用时亮、**跑完 10 秒内消失**。运行中仍走 10 分钟防抖（短暂停顿不该让灯闪）。
  已完成项目只在 pill 行淡出，弹窗里仍保留作历史，不丢数据。
- **专用模式（preset 会话）的常驻灯不受影响**：那条路径走客户端 `readyShow`（`iAm === true`），
  与 stale 标记无关。活动期间显示活动灯，10s 后自然回落到常驻的「就绪」灯。

### 排查结论（供后来者，避免重复怀疑是 bug）
- 家级只暴露 `/cli-bridge/status` 等**只读**路由，没有可以从外部注入活动的入口；灯的数据
  必须由宿主真实执行时上报。
- 两条上报路径：preset/dynamic 形态走 `ctx.emit('<id>/status')` /
  `cliBridgeCollector.mergeSnapshot`；**MCP 形态**原子写
  `{dsh-home}/cli-bridge-mcp-<id>.json`，家级在响应 status 时读盘合并。
- 灯是否渲染：`fresh`（未 stale 的项目）**或** `readyShow`（当前会话就属于该 provider 的
  preset）二者之一非空。两者都空 → 整行不渲染。所以「普通会话 + 无近期活动」下看不到灯
  是设计而非故障。

### Added
- `tests/e2e/mcp-lamp-e2e.mjs`：跑**真实 stdio MCP 协议**（initialize → tools/list →
  tools/call），验证 `cli-bridge-mcp-<id>.json` 被写入。传 `CLB_MCP_HOME` 可指向真实
  dsh-home，实测 MCP 调用后 `status` 立即出现 `state=ok / stale=false / age=0s`，
  证明「常规会话调用 → 灯亮」这条链路成立。

## [0.2.12] - 2026-10-20

> 起因是用户问「现在所有 CLI 都是默认无需用户点确认的模式吗」。核对后发现 **codex 不是** ——
> 它此前完全依赖用户自己的 `~/.codex/config.toml`。

### Fixed
- **codex 在非交互场景可能等一个没人能点的批准，一路挂到超时**。`codex exec` 没有 TTY，
  此前 provider 的 `approvalPolicy` 默认留空 → 不传 `-c approval_policy` → 完全由用户的
  `~/.codex/config.toml` 决定。本机因为恰好写了 `approval_policy = "never"`（实测 stderr 报
  `approval: never`）才没炸；换台机器或用户改配置就会静默变成"每次都等批准"。
  现在：用户显式配了就用；没配则在 accept-edits/bypass 语义下**强制**
  `-c approval_policy="never"`（plan 态不注入，保留人工确认的语义）。
  四家免批准方式现已一致且显式：
  agy `--dangerously-skip-permissions --mode accept-edits` / claude
  `--dangerously-skip-permissions` / codex `-c approval_policy="never"` / opencode `--auto`。

### Added（验收工具，不参与 `node --test`）
- `tests/e2e/cli-connectivity.mjs`：逐家真实跑**两轮**，第一轮要求记住暗号、第二轮续聊同一
  会话问暗号。只有暗号回来才算"持续沟通正常"——**只看有没有回 sessionId 是不够的**。
  四家实测全通过（agy `--conversation` / claude `--resume` / codex `exec resume` /
  opencode `--session`）。顺带修了脚本里 `opencode` 直接写裸名导致的 ENOENT（真名
  `opencode-cli.exe`，装在 `ai.opencode.desktop\cli\<ver>\`、不在 PATH）。
- `tests/e2e/lamp-live-check.mjs`：用 preset 形态 + 模拟宿主 ctx 真跑一次任务，捕获
  `<id>/status` 事件，验证「灯会亮」。四家均实测 `running → ok`。
  过程中踩到一个**桩自身的坑**（值得记下）：模拟宿主 `subprocess.spawn` 时必须遵守
  `spec.stdio.stdin === 'ignore'`。桩里不管 stdio 时 stdin 是一直开着的 pipe，CLI 会等 stdin，
  最终被打超时杀死 → `exitCode=null` → 明明答对了却被判 `CLI_ERROR`。
  对照实验：`stdin=ignore` → exit 0/SUCCESS；`stdin=pipe 不关` → exit null/CLI_ERROR。

## [0.2.11] - 2026-10-20

> 用户反馈：「claude 我是用 cc-switch 改的配置，你现在获取的模型不对」。查证后不是列表写错，
> 而是**整条链路**有两处判断错误 —— 本版修复。

### Fixed
- **claude 直连 cc-switch 的 proxy 端点必失败**（这是根本原因）。cc-switch 的 **proxy 模式**
  把 Claude 指向第三方网关（本机实测 `https://opencode.ai/zen/go`），该网关要求自家 session 头
  （缺则 `400 MissingSessionID`），而 claude CLI 不会发这个头。同一配置实测对照：
  - 直连 → `exit=1, API Error: 400 MissingSessionID`
  - 改指 cc-switch 本地代理 `http://127.0.0.1:15721` → `exit=0, "OK"`
  现在桥接用 `--settings '{"env":{"ANTHROPIC_BASE_URL":"<proxy>"}}'` **只覆盖 base_url**，
  **绝不改写** `~/.claude/settings.json`（那是 cc-switch 的领地，改它下次切换即被打回）。
  新增设置项：`endpointMode`（`auto` 探活代理 / `proxy` 强制，探不到**明确报错** / `direct`
  强制直连）、`proxyUrl`（默认 `127.0.0.1:15721`）。面板会显示当前实际走法。
- **模型清单漏掉了用户实际在用的模型**。原先只认「无效模型触发的服务端 400 报文」，而实测：
  - 服务端只回**基础名** `deepseek-flash, deepseek-v4-pro`；
  - 用户配置的 `deepseek-v4-pro[1M]` / `deepseek-v4-flash` 逐个实测**都 200 可用**；
  - 且走本地代理时网关对任何模型名都放行（连探测用的假模型名都回显），**永远不产生 400 报文**
    —— 只靠探测时这份清单等于空。
  现在改为**配置来源 ∪ 服务端报文**，各带 `source` 标注（`configured` 在前、`account-live` 补充），
  面板标签会写明「来自哪个 ANTHROPIC_*_MODEL」或「[服务端清单]」。
  **红线不变**：来源必须如实标注，配置来源绝不冒充服务端权威。

### Changed
- `providers/claude-endpoint.mjs`（新片）：端点解析与代理探活（`node -e` 做 HTTP GET，
  结果按 URL 缓存 30s，因为 buildArgv/meta 都是同步回调，Node 无同步 HTTP）。
- 测试改为**密闭**：claude 的模型测试与 MCP 测试此前会读本机真实 `~/.claude/settings.json`
  （实测期望 2 个却出现 5 个），现统一注入 `CLAUDE_CONFIG_DIR` 指向临时目录；
  buildArgv 断言注入 `probeProxy`，与本机代理是否在跑解耦。

## [0.2.10] - 2026-10-20

> ⚠️ **0.2.9 的 dynamic 沙箱形态在 opencode / mimo 两家是坏的**，本版修复。若你在用这两家的
> dynamic 形态，请升级。

### Fixed
- **`dynamic/opencode.host.js` 与 `dynamic/mimo.host.js` 运行即 `ReferenceError`**（0.2.9 已发布）。
  根因：这两家的代码被拆进片文件（`opencode-exe.mjs` / `mimo-pure.mjs`）后，它们的 dynamic
  **模板里漏了片文件占位标记**，build 只在模板声明占位时才内联片文件 —— 于是生成物里
  `candidateExePaths` / `parseMimoJson` 只有引用、没有定义。实测证据：修前 `apply()` 直接抛
  `ReferenceError: candidateExePaths is not defined`；修后两家 `apply()` 正常。
  已补占位并重建，生成物内符号定义数 0 → 1。
- **新增永久防线**：`tests/{opencode,mimo}/dynamic-template.test.mjs` 断言生成物里片文件符号
  **"定义数 = 1"**（而不是"出现过"）—— 纯求值检查抓不到这类缺陷，因为未定义标识符只在函数
  被调用时才炸。
- **EOL 与 `.gitattributes` 不一致**：`providers/codebuddy*.mjs` 等工作区曾被写成 CRLF
  （PowerShell 默认行为），而仓库要求 `eol=lf`，导致生成物按 CRLF 源拼出、别的机器 clone 后
  `build --check` 必然 drift（`dynamic/codebuddy.host.js` 甚至被 git 当二进制）。
  已规范化全部源码为 LF 并重建；`git ls-files --eol` 复核全部 `w/lf`。

### Added
- **模型下拉改为「手动拉取」（契约 §3.2）** —— 用户反馈 codebuddy 各产品面都自动拿不到可用
  清单，希望加刷新按钮、每次手动拉取：
  - `settings.meta()` **不再自动探测**（面板同步回调，探测会拖慢首屏；且探不到时下拉空着，
    用户分不清"没模型"与"没拉到"）。现在只读缓存，字段声明 `refresh: { label }` 即渲染按钮。
  - 新增可选契约 `settings.refreshModels(settings, env) → { ok, ids, labels?, source, error? }`，
    已由 5 家实现（codebuddy / opencode / mimo / claude / codex）；agy 无模型字段故不适用。
  - 新端点 `POST /cli-bridge/settings/models`（body `{provider}`）：**业务失败恒返回 HTTP 200**
    + `{ok:false, error}`，不用 4xx/5xx —— 否则前端容易把"没拉到"当网络故障静默吞掉。
  - `client.js` 渲染「拉取可用模型」按钮 + 进行中态 + 结果/错误文本；拿到 options 只更新展示态，
    用户选中仍走原有 POST 保存。
  - 各家的 `source` 如实标注（`account-live` / `live` / `opencode-models` / `mimo-models`）。

### 说明（各团队实测发现并修掉的真缺陷）
- claude：异步探测在 spawn 失败时 `error` 与 `close` 各推进一次候选游标，会**跳过后面能跑的
  候选**（用户填错 binPath 就再也走不到有效 exe）；已加 per-attempt 守卫 + 回归钉子。
- codex：live `GET /models` 无超时，端点卡住会让面板一直转圈；已加 AbortController 上界（20s）。
- codebuddy/claude：`meta()` 与 `refreshModels` 的"产品面/缓存键"口径必须同源，否则会出现
  「刷新成功但下拉仍空」。已统一取值来源并各加用例。
- codebuddy：探测进程的环境曾硬编码 `process.env`，不尊重调用者传入的 env，导致测试无法隔离
  （会回落到本机真实 CLI 并"假装成功"）。现传入 env 可覆盖。

## [0.2.9] - 2026-10-20

### Added
- **两家新 provider：`claude`（Claude Code）与 `codex`（OpenAI Codex CLI）**，四形态全覆盖
  （描述符 / 持久 Agent Preset / dynamic 沙箱宿主 / MCP 工具面），`PROVIDER_IDS` 由 4 家扩到 6 家：
  - `claude`：工具 `claude_run` / `claude_continue` / `claude_status` + `claude_models`；
    preset `claude-first`。走 `-p --output-format stream-json --verbose`，从 `system`/`assistant`/
    `result` 事件折叠实时步骤；sessionId 取 `result.session_id`，续聊走 `--resume`。
  - `codex`：工具 `codex_run` / `codex_continue` / `codex_status` + `codex_models`；
    preset `codex-first`。走 `exec --json`，从 `thread.started`/`turn.started`/`item.completed`/
    `turn.completed` 折叠；sessionId 取 `thread_id`，续聊走 `exec resume <id>`。
  - 两者默认权限都按「非交互无 TTY」处理（claude `--dangerously-skip-permissions`；codex
    `-c approval_policy` + `sandbox_mode`），并把可选项暴露成设置项
    （claude `maxBudgetUsd`；codex `sandboxMode` / `approvalPolicy`）。
- **模型清单一律实时、绝不冒充**（延续 0.2.6/0.2.7 对 codebuddy 的整改纪律）：
  - `claude_models` 唯一权威来源 = 无效模型触发的服务端 400 报文
    （「The supported API model names are …」），实测本机为 `deepseek-flash, deepseek-v4-pro`；
    `~/.claude/settings.json` 里配置的 `ANTHROPIC_DEFAULT_*_MODEL` 只作诊断线索，不进可用清单。
  - `codex_models` 默认只走 live（`GET {base_url}/models` + Bearer，实测 OpenRouter 返回 469 项；
    过滤后可对话的 80 项）；本地 `model_catalog_json` / `models.json` 仅在**显式**
    `source=catalog|builtin` 时返回并逐项标注，绝不冒充实时。任何失败（含 200 但 0 个模型、
    畸形载荷、401）一律 `ok:false` + 可操作错误。

### Changed
- **`PRESET_DIRS`（provider id → `preset/<dir>/`）统一为单一来源**：原先在
  `scripts/build.mjs`、`home-plugin/.../preset-declarations.mjs`、`scripts/verify.mjs`
  各硬编码一份，新增 provider 漏改任一处就会出现「产物静默不生成」或误导性的
  「plugin-list missing」。现统一从 `providers/registry.mjs` 导入，加第 N 家 provider 三处零改动。
- **keystone 测试去掉同类硬编码**（否则新预设静默不被覆盖）：
  `tests/keystone/scheduling-gate.test.mjs` 的 apply 映射改为按 `PRESET_DIRS` 动态 import；
  `tests/keystone/preset-config-contract.test.mjs` 与 `persona-prompt-vars.test.mjs`
  的目录清单改为从 registry 派生 —— 现在自动覆盖全部 7 个 preset（含 `claude-first` /
  `codex-first` / 成员预设 `mimo-member`）。
- `package.json` description 更新为六家；`.snapshot-backup*/` 加入 `.gitignore` 并移出 git 索引。

### Fixed
- `home-plugin/cli-bridge-indicator/lib/client.js` 由 606 行压到 600 行（红线内）。压缩只用
  无损手段（合并重复的头部叙述、删一处多余空行）；**保留红线 4**：`__ModuleLoader__.load({ id })`
  逐字等于包名，`tests/keystone/client-ui-surface.test.mjs` 的「声明必须存在」守卫未被削弱
  （曾尝试把两张查表合并成一条声明，会破坏该守卫的正则，已回退）。

### 说明（实测更正，防回归）
codex 团队用真实 CLI 更正了三处易错事实，已在描述符里加防线并有单测钉死：
1. `codex exec` **不接受** `-a/--ask-for-approval`（那是根命令的旗）→ 审批只能
   `-c approval_policy="…"`；
2. `codex exec resume` **没有** `-C/-s/-o/--add-dir` → cwd 交 spawn、沙箱走 `-c sandbox_mode="…"`；
3. `item.completed` 里 `item.type==="error"` 是**告警**（续聊会带一条「原模型与当前模型不同」），
   不是致命错；成功判据 = 退出码 0 + 收到 `turn.completed` + 无顶层错误。

## [0.2.8] - 2026-10-18

> 用户使用 agy 优先模式时整轮失败：
> `unknown prompt variable "{{cwd}}" in section "deployment:persona-suffix"; registered variables: provider, model`。
> 根因是**预设从旧版上游模板转录**，继承了上游在实装 `0.2.1-alpha.5` 已删除的三类写法。
> 完整方案与逐项取证：[docs/audits/2026-10-18-preset-0.2.1-contract-fix.md](docs/audits/2026-10-18-preset-0.2.1-contract-fix.md)。

### Fixed

- **预设整体不可用：persona `suffix` 里的 `{{cwd}}` 不是注册变量**。`dsh-system-prompt` 的
  `interpolate()` 对 `{{name}}` 严格解析（须匹配 `/^[a-z][a-z0-9_]*$/` 且**已注册**），
  未注册引用会在**任何模型请求之前**抛错 ⇒ 该预设完全不可用。当前循环只注册 `provider` 与
  `model`（`dsh-agent-loop`），工作目录已改由 working-directory 服务以「不插值的用户上下文」
  提供 —— 官方预设的 persona 因此**只有 `prefix`**。已在 `standard-base.mjs` 与
  agy/mimo/opencode 三个单源里删除 `suffix`，并重新生成四个 `agent.cordis.yml`。
- **`cordis-mimo` 整个预设挂载失败：`tool-subagent.config.persona`**。`dsh-tool-subagent`
  0.2.1 起在 `apply()` 里对 `persona`/`toolFilter` **显式 throw**
  （"…no longer supported; configure persona and tool plugins in an Agent Preset and select it
  with agentPreset (spawn only)"）。原委派人格已**迁移**为成员预设（见 Added），能力未丢失。
- **死配置 `backgroundMode`**（四行委派行都有）。该字段已从 DSH 全部包移除，且实装 schema
  **会放行并保留**它（`Config['~standard'].validate` 无 issues；schemastery 没有 strict 开关），
  只是**无人读取** ⇒ 静默**忽略**而非丢弃：表面声明 `continuable`/`one-shot` 却毫无效果，
  且**运行时不报错**。已删除。

### Added

- **成员预设 `cordis-mimo-member`**（`preset/mimo-member/plugin-list.mjs`）：人格 = 旧委派指令
  verbatim；工具面 = mimo 桥接行（子 agent 必须能调 `mimo_run` 才能"派活"）+ 只读文件面
  （旧 `toolFilter` 白名单的新表达：`write`/`edit` 直接不存在）。`cordis-mimo` 的 **spawn**
  行以 `agentPreset` 引用它；**fork 行不设**（`agentPreset` 仅 in-process spawn 支持，
  fork/外部后端会 reject）。成员预设**先于**主预设注册（委派行 `validate()` 会经
  `presets.readDocument(id)` 校验引用存在）。
- **防回归闸门 `tests/keystone/persona-prompt-vars.test.mjs`**：persona 的 `{{var}}` 必须在注册
  白名单内且不设 `suffix`；`tool-subagent` 行不得带已删字段；委派行的 `agentPreset` 必须等于
  成员预设 `meta.id` 且只出现在 `spawn` 行。内存单源 + 磁盘生成物双层。三道闸门均已实测
  **按正确原因变红**后再保留。

### Changed

- `tests/keystone/scheduling-gate.test.mjs` 的注册顺序期望改为从成员表派生
  （`[...memberPresetIds(ids), ...provider presets]`），不硬编码。

### 未跟进（能力面差异，非缺陷）

- 相对实装 `dsh-web-app@0.2.1-alpha.5` 的官方 standard 预设（35 行），本包基线（对齐官方
  `0.1.7-rc.1`，33 行）缺 `time-context`、`tool-schedule`、`tool-plugin-market`。属能力面差异，
  是否跟进待定。

## [0.2.7] - 2026-10-18

> 0.2.6 发布后立即发现两件事必须纠正，故 0.2.7 紧随其后。

### Fixed
- **`--help` 名册本身也是过时的，不能作为兜底**（0.2.6 的错误）：
  实测本机 CLI 2.167.0 的 `--help` 只列 **18** 项，且含**已不存在**的 `minimax-m3` /
  `kimi-k3-1`，缺真实的 `glm-5.3-flashx` / `minimax-m3-pay` / `kimi-k3-2`（账号探测给的是
  19 项且全部有效）。0.2.6 把它当 `cli-help` 兜底展示，等于「把一个已知错误的清单交付给
  用户」。现移除该兜底：**只有账号探测这一条权威来源**；探测失败则明确报错并说明
  「CLI 声明了 N 项但不可信，故不展示」，绝不冒充结果。
- **设置面板同样改为账号探测**（0.2.6 面板仍用 `--help`，因此显示 18 项错误 id）：
  面板是同步回调，新增 `probeAccountModelsSync()`（spawnSync + 12s 超时 + 5 分钟缓存），
  与工具走同一权威源、同一 `faceEnv` 端点/凭据注入。

### Changed
- **行数统计口径修正**：此前用 `Measure-Object -Line` 统计（它会跳过空行），导致多个文件
  被误判为「已在 600 行内」。按物理行（`ReadAllLines`）实测，0.2.6 时有 4 个文件超线
  （codebuddy 645 / catalog 637 / mimo 618 / opencode 629）。本轮全部拆到红线内：
  codebuddy 578 + catalog 599 + consts 72 + schemas 46 + models-tool 106；
  mimo 517 + mimo-pure 111；opencode 587 + opencode-exe 63。**最大 599**。
- `scripts/build.mjs` 的多片内联现在覆盖 `providers/<id>-*.mjs` 全集（0.2.6 起支持），
  本轮新增 consts / schemas / pure / exe 四个片文件，全部按字典序内联进沙箱同一作用域。

## [0.2.6] - 2026-10-18

### Fixed
- **`codebuddy_models` / 设置面板的模型清单「不是实时、也是错的」**（用户报告）。根因：清单
  读的是随包冻结的 `product.ioa.json` 静态表，实测已落后于本机 CLI ——
  **静态 16 项 vs CLI 19 项**，其中 `minimax-m3` 实为 `minimax-m3-pay`、`kimi-k3-1` 实为
  `kimi-k3-2`（两个 id 已失效），另缺 `step-5-preview` / `space-bunny` / `glm-5.3-flashx` / `kimi-k3-2`。
  改为**以 CLI 为实时权威源**（对齐 `workbuddy-auth` 的「`agents[cli].models` 权威白名单」思路）：
  - **A. `account-live`**（首选）：起 CLI 用无效模型触发服务端 400，「Currently supported models
    for your account」即该账号的授权清单 —— 与 workbuddy-auth 从 `/v3/config` 取白名单同义。
  - **B. `cli-help`**（兜底，如实标注）：解析 `--help` 的 `Currently supported: (...)`，
    零网络、随 CLI 版本自动更新。回落时 `source` 明确写 `cli-help` 并附 note，
    **绝不把静态表冒充成账号可用清单**。
  - 静态表降级为**仅倍率元数据**，不再参与「是否可用」判定。
- **面板 `defaultModel` 无视 `preferredBackend`**：旧实现硬编码 `DEFAULT_BACKEND`（codebuddy 面），
  无论用户选哪个后端都只列 codebuddy 面的模型。现跟随设置里的默认后端，且账号探测走与
  `buildArgv` 完全同一套端点/凭据注入（`faceEnv`）—— 否则会出现「标着 codebuddy-en、
  实际问的是 codebuddy 面」的错配。
- **`--help` 名册折行导致清单抖动**：yargs 在长名册上任意列折行，实测把 `minimax-m3-pay`
  从中间断成 `minimax-` + `m3-pay`，同一命令两次运行给出 18/19 两种结果。解析改为
  「去掉括号内所有空白再按逗号切」，三次连跑稳定 19 项。
- **探测失败文案误导**：该面未登录时曾报「codebuddy CLI not found」，实际是「CLI 跑了但没吐
  账号名册」。现记录每个候选的真实结局（spawn 失败 / exit code + 输出首段），错误可指导处置。

### Changed
- **`scripts/build.mjs` 支持内联多个片文件**：`providers/<id>-*.mjs` 全部按字典序内联进
  dynamic 沙箱的同一作用域（此前只认写死的 `<id>-catalog.mjs`）。每撞一次 600 行红线就改一次
  构建器的做法不可持续。
- **`codebuddy` provider 再拆一层**：`codebuddy.mjs` 864 → 593 行，拆出 `codebuddy-catalog.mjs`
  （564）与 `codebuddy-models-tool.mjs`（101），三者均在红线内。
- **`.mjs` 入口支持**：`CODEBUDDY_BIN` 指向 `.js/.mjs/.cjs` 时经 node 包装（也让测试夹具能
  完全脱离真实 CLI、可在任意机器复现）。
- 修的 `DEP0190` 告警：Windows `.cmd` 经 shell 时把命令拼成单字符串，不再传 args 数组。

## [0.2.5] - 2026-10-18

### Added
- **`codebuddy_models` 工具**：列出某个产品面可用的模型，三层合并（内置静态表 ∪ 磁盘描述
  文件 ∪ 上次运行收割的账号清单），已授权 id 优先，每项带积分倍率（`x0.00` = 免费）。支持
  `backend` / `freeOnly` / `authorizedOnly` 过滤。设计参考 `workbuddy-auth` 的模型目录机制
  （source 标注、解析失败大声报错），但**刻意不照抄它的静态降级**：拿不到目录时返回
  `ok:false` + 可操作错误，绝不静默返回空列表或伪造模型。

- **预设只注册启用面**（行为变更，用户定案）：`declareBridgePresets` 不再「恒常注册」全部
  preset，而是只注册 `_scheduling.enabled` 里的 provider。停用的 CLI 不再在预设列表占位
  （选中它等于立刻撞上一个零注册的桥）。代价：停用后旧会话头若指向该 preset 会找不到；
  重新启用即恢复（注册表在宿主启动时重建）。调度不可得时仍全量注册，绝不因读不到配置清空预设。

### Changed
- **mimo 去 desktop 化**（用户定案）：MiMo 免费 API 服务已被官方终止（CLI 报
  `MiMo free API service has ended`）+ 本机 0 凭据，故取消 `mimo-desktop` 后端，只走
  `mimo run`（MiMoCode CLI）。单后端化：`backends()` / `normalizeBackend()` /
  `resolveBackend()` 恒 null，`defaultBackend: null`。**登录沿用 `mimo auth login`，用户自理。**
- **mimo 模型由用户在设置里指定**：新增 `defaultModel` 设置键（默认空串 = 不传 `--model`，
  交给 CLI 自身默认）。设置面板给 `type:'select'` + `allowCustom:true` 下拉，选项实时来自
  `mimo models`。`mimo_settings` 入参由 `backend`/`desktopModel` 改为 `model`。
- **`providers/codebuddy.mjs` 拆分**（规则 §26，600 行红线）：主文件 864 → 598 行，模型目录/
  积分/凭据解析等纯逻辑移入新的 `providers/codebuddy-catalog.mjs`（402 行）。`scripts/build.mjs`
  新增 `/*__EXTRA__*/` 占位符支持，允许 dynamic 模板内联第二个文件 —— 沙箱里仍是单脚本，
  行为零变化。`stripModuleSyntax` 同时支持**多行 import** 与**缩进 export**（搬出的函数保留
  原缩进，只匹配行首会残留 `export` 导致生成物语法崩）。
- **三形态 `defaultModel` 一致性修复**：此前 `currentSettings()` 只认 `host.getSettings`
  （需 attach），而 MCP 形态不 attach（自建 engine）→ 设置面板的默认模型在 MCP 面对 `run`
  **完全失效**，只有显式传 `model` 才落地。现统一把 `deps.readSettings()` 纳入合并链
  （mimo 与 opencode 同步修复），三形态行为一致。

### Fixed
- **mimo/opencode 在 MCP 形态读不到设置分区**：新增 `readSettings` 注入（真 Node 进程，
  每次现读设置文件）。
- **build 注释陷阱**：源码注释里写出占位标记字面量会被全局替换劈开，注释后半段变裸代码 →
  生成物语法崩。`providers/mimo.mjs`、`providers/codebuddy.mjs`、`codebuddy-catalog.mjs`
  均已加 ⚠️ 提醒。

## [0.2.4] - 2026-10-16

### Fixed
- **任务完成后状态灯长时间不灭**：原先用单一 `PROJECT_TTL_MS`（10 分钟）判定项目
  陈旧，导致跑完的任务要让灯挂满 10 分钟才消失，用户感知是「灯不灭」。改为区分两态：
  **已收口**（`running=0` 且已有 `lastStatus`）走 `PROJECT_DONE_TTL_MS`（60 秒）快速
  淡出；**未收口**（运行中/长时间无终态）仍走 10 分钟防抖，避免运行中闪灯。
  淡出只影响 pill 渲染与顶层聚合 —— stale 项目仍保留在列表里作弹窗历史，不丢数据。
- **MCP 工具面版本号与统一 server 不一致**：四个 provider 的 `meta.version` 与描述符
  `mcp.version` 硬编码版本字面量（8 处），0.2.3 出现「server 报 0.2.3、provider 面报
  0.2.2」。新增 `mcp/version.mjs` 从 package.json 读一次作为单一来源（读不到抛错，
  绝不静默回落）；测试改为断言 semver 形态而非钉字面量，发布不再需要改测试。

### Changed
- `doneTtlMs` 缺省跟随显式传入的 `projectTtlMs`（仅生产默认值取更短的
  `PROJECT_DONE_TTL_MS`）—— 否则「传了短 TTL 却不生效」会静默坑调用方。

## [0.2.3] - 2026-10-15

### Added
- **第四个 provider：OpenCode**（`opencode`）。四形态全量交付：描述符
  `providers/opencode.mjs`、preset `opencode-first`、`dynamic/opencode.host.js`、
  MCP 面 `mcp/providers/opencode.mjs`。工具面 = `opencode_run` /
  `opencode_continue` / `opencode_status` + **opencode_models**（列出本机可用模型）。
- **opencode_models**：执行 `opencode models` 取模型列表，支持 `freeOnly` /
  `provider` 过滤；**免费模型优先排序**（`-free` 后缀）。CLI 缺失/未登录时明确
  返回 `ok:false` 与可操作错误，**绝不凭空伪造模型列表**。
- **设置面板可选「用哪个 opencode」与「默认模型」**：三个字段均为可自定义下拉 ——
  `binPath`（下拉列出实测探测到的候选路径）、`defaultModel`（实时调
  `opencode models` 填充）、`defaultAgent`（build / plan）。

### Changed
- **exe 解析优先级统一**：env `OPENCODE_BIN`/`OPENCODE_CLI` > 桌面版 V2 已知路径
  （`ai.opencode.desktop/cli/<ver>-<arch>/`，版本按 semver 降序）> PATH 查找
  `opencode-cli`。二进制名是 **`opencode-cli`**（V2 桌面版），不做 `opencode.exe`
  兜底 —— V1/V2 不能并存安装，兜底会误命中另一个版本。
- 单一 id 轴（契约 §3.1）落到测试：keystone 四个测试文件原先硬编码三家 id 列表，
  改为全部从 `PROVIDER_IDS` / `providerMeta()` 派生 —— 以后新增 provider 零改动。

### Fixed
- **opencode 事件解析的两个真实缺陷**（端到端测试捕获，单元测试当时全绿）：
  ① 文本在 `part.text` 而非顶层，原实现取 `parsed.text` 恒为 undefined → 响应体为空；
  ② 正文（`text` 事件）与统计（`step_finish` 事件的 `cost`/`tokens`）在**不同**事件里，
  且原实现倒序遍历会在读到 `text` 前先命中末尾的 `step_finish` 并返回 → 回填恒空，
  表现为「成功但正文为空」。改为**正向**扫完全流再决策，命中终态事件时回填末段文本。
- 更正 opencode CLI 事实（按本机实测 v2.0.29 而非文档推断）：**不存在 `result` 事件**
  （终止判据是退出码 0/1/130）、`run` 子命令**无 `--prompt`**（`-p` 是 `--password`）、
  V2 **无 `--variant`**（并入 `--model provider/model#variant`）、V2 **无 `--dir`**
  （cwd 靠 spawn 工作目录）。

## [0.2.2] - 2026-10-10

### Changed
- **设置面板改横向标签页**（替代 0.2.1 的纵向网格堆叠 —— 页面长度随 provider 数增长的
  问题）：一排名字点击切换，同屏只渲染一张卡；「总设置」= 调度卡，其余 = 各 CLI 偏好卡
  （卡头 chip 保留）。tab 上带 启用绿点/灰点 + 优先级 `#n`，顺序跟随优先级；
  `flex-wrap` 使第 4、5 个 CLI 只是多一个 tab，布局零改动。
- **id 轴后端驱动**：`providerMetas()` 以视图 `scheduling.all` ∪ `providers` 键为权威轴，
  本地 `PROVIDERS` 表降级为 fallback（只补 presetId/label 展示）——新 provider 接入时
  灯 pill、弹窗分区、标签页、调度卡、保存循环全部自动出现，client.js 零改动。
### Fixed
- React hook 顺序红线：tab 状态声明置于 `if (!view)` 早期 return 之前（否则 view 加载
  瞬间 hook 数量变化 → 面板崩溃），`client-ui-surface` 静态锁。
- **首发 npm 的 scoped 包可见性**：`package.json` 补 `publishConfig.access = "public"`。
  此前只有 RELEASE-SOP 要求命令行 `npm publish --access public`；走 GUI/插件通道发布时不带该
  参数，npm 按私有包处理 → `E402 Payment Required`。写入 package.json 后任何发布通道都正确。

### 发布（2026-10-14）
- **首发 npm**：`@luchenglong/cli-bridge@0.2.2`（统一包首次发布；registry 上 `latest=0.2.2`，
  shasum `362d506e`，58 files / 320.1 kB）。npm 首次创建 scoped 包返回 `PUT 202 Accepted`
  （"may take a few minutes to become available"）—— 属正常，勿重复发布。
- **旧包已 deprecated**（三条均已在 registry 生效，显示迁移提示）：`agy-first-bridge`（终版 1.7.1）、
  `codebuddy-first-bridge`（终版 1.6.2）、`mimo-first-bridge`（终版 1.2.9）。

## [0.2.1] - 2026-10-10

### Fixed
- **指示灯长期存在**：超过 `PROJECT_TTL_MS`（10 分钟）无活动的项目（`stale:true`）不再
  渲染为常亮 pill（弹窗历史列表保留）；服务端半边 —— 顶层聚合 `state/lastStatus/
  fallbackActive` 只认新鲜项目，全陈旧时回落 `idle`（此前一次失败的 ✗AGY 会永久挂灯，
  `indicator-state` 新增 3 条红线锁）。
### Changed
- **设置面板卡片模式**：「总设置」区（调度卡：启用数量 + 优先级）与每个 CLI 独立成卡、
  响应式网格排布；CLI 卡头带 启用/未启用 与优先级 `#n` chip（与调度视图同源派生，两处
  永远一致），未启用卡半透明并明确提示「三形态不注册工具、偏好仍保存」。
- **单一 id 轴贯通 `scripts/build.mjs` 与 `preset-declarations`**（改从 `providers/registry.mjs`
  派生 `PROVIDER_IDS`）：新增 provider 只改 registry，调度卡/构建派生物自动跟上
  （PROVIDER-CONTRACT.md §3.1）。版本锁三处 + provider `mcp.version` 同步 0.2.1。

## [0.2.0] - 2026-10-10


新增「CLI 调度」：让用户选择由智能体调用 CLI 时**启用哪些 CLI（数量）**以及**调用优先级**。

### Added
- **调度单源 `core/scheduling.mjs`**（纯逻辑、无 import，可同时被宿主 ESM 与动态沙箱文本内联消费）：
  `normalizeScheduling` / `resolveScheduling` / `isBridgeEnabled`（门禁 helper）/ `defaultPriority` /
  `describeScheduling`。语义：`enabled` = 勾选启用集合（未启用一面不注册任何工具/政策段/心跳），
  `priority` = 数组顺序即调用建议顺序（首位最高）；文件缺失/坏值/无 fs → 全部启用 + 注册表顺序
  （**fail-open**：读不到配置永远不等于关掉所有桥）。
- **落盘**：统一设置文件新增顶层 `_scheduling` 区（下划线前缀 = 非 provider 区，旧代码逐分区读取
  整区忽略 → 纯增量向后兼容）。`normalizeAll` / `settingsView` / `parseSettingsBody` 三区同步：
  GET 返回 `scheduling:{enabled,priority,order,all,labels}`；POST 整区替换、类型严格（非对象 /
  未知 id → 400）、**缺省 = 保持现值**（provider-only 提交绝不悄悄重置调度）。
- **四形态贯穿**：① 6 个桥接宿主（3 preset + 3 dynamic 模板）`apply()` 首行门禁 —— 禁用面零注册；
  ② 声明制 preset 注册顺序按 priority 排（三个 preset 恒常注册：禁用 ≠ 从目录消失，用户仍可切入排查）；
  ③ MCP `selectedProviders()` 无钉住时按 `enabled` 过滤、按 `order` 排序（子进程启动读一次，重启刷新）；
     本机实际注册的是 `dsh-home\bin\` 下三个自包含旧服务器（不依赖本包），故另附最小只读副本
     `bin\cli-bridge-scheduling.mjs`（物料源 `deploy/legacy-mcp/`），三服务器 `tools/list`/`tools/call`
     现读过滤 —— 面板关掉某面后 MCP 子进程重启即空工具面；语义单源仍是 `core/scheduling.mjs`。
  ④ `GET /cli-bridge/status` 每次轮询现读并附 `scheduling` 快照（灯侧即时可见）。
  env `CLI_BRIDGE_PROVIDER`（薄封装钉住单面）优先级最高；宿主形态传 `ignorePin` 不受全局 env 反噬。
- **构建**：`scripts/build.mjs` 新增 `/*__SCHED__*/` 占位，内联 `core/scheduling.mjs` + 注入
  `SCHED_ALL_IDS` 常量（沙箱禁 import，拿不到 registry）；旧模板无该占位则不注入（向后兼容）。
- **UI**：设置面板顶部「调度 · 启用与优先级」卡 —— 每 CLI 一行（勾选 + 序号徽标 + ↑↓）；
  provider 卡片顺序跟随优先级，禁用面仍渲染（不改开关也能修好它的 token/预选）；全禁用时红字警告。
  过渡窗口护栏：新 client.js 先于宿主热加载时（旧宿主视图无 `scheduling`），卡片自动禁用交互、
  POST 跳过 `_scheduling`、保存后红字提示「重启 DSH 后重新保存」，绝不假成功。
- `mcp/cli-bridge-mcp.mjs --check` 报告新增 `scheduling:{source,enabled,order}`，部署后一眼确认生效面。

### Notes
- 提示词连续性红线不受影响：政策段全文仍逐字来自 provider，门禁只做「注册 / 不注册」；
  优先级以**注册与装配顺序**表达（preset 目录序 / MCP tools/list 序 / 提示段落序），不新增文案。
- 生效时机：preset / 动态形态下次会话装配即读；MCP 子进程需重启才刷新工具面（面板保存提示已说明）。

## [0.1.0] - 2026-10-10

首个统一版本：`agy-first-bridge`、`codebuddy-first-bridge`、`Xiaomi MiMo-bridge`
三个插件整合为一个包、一个指示灯、一个 MCP server、一个设置面板。

### Added
- **统一内核 `core/bridge-kit.mjs`**：状态引擎（项目分桶 / 会话租约 / 累计 runs+tokens）、
  行流解析、NDJSON 半行安全、限流判定（`isLimited` 可被 provider 收窄覆盖）、回退三选一
  编排（`createRunner`：preflight → resolveExe → buildArgv → 瞬时错误静默重试一次 →
  限流弹窗 → fallback/retry/cancel）、MCP 快照载荷（`buildMcpBridgePayload`/
  `normalizeMcpBridge`，文件 `{DSH_HOME}/cli-bridge-mcp-<id>.json`，90s stale）。
- **Provider 注册表 `providers/registry.mjs` + 冻结契约 `PROVIDER-CONTRACT.md`**：
  agy / codebuddy / mimo 各以一个描述符（buildArgv / parseJson / buildResult /
  foldStreamEvent / resolveBackend / settings / tools / execute / attach …）接入，
  三形态（preset / dynamic 沙箱 / MCP stdio）共享同一 provider 模块，零重复逻辑。
- **单一状态灯（家级插件 `home-plugin/cli-bridge-indicator/`）**：一个 pill 聚合三家
  （AGY · CB · MIMO 分区弹出面板），每项目实时步骤折叠、悬停当前步骤、点击展开活动面板；
  preset 租约（75s TTL/30s 心跳）+ 宿主枚举（agents.list × composedPreset）双通道判定
  「本会话是否运行在桥接预设下」；旧路由 `/agy-indicator/status`、
  `/codebuddy-indicator/status`、`/mimo-indicator/status` 保持兼容别名。
- **统一设置面板**：`GET/POST /cli-bridge/settings` + 浏览器内三卡片表单（meta 驱动，
  provider 各自声明 fields/secretKeys）；单一文件 `{DSH_HOME}/cli-bridge-settings.json`
  按 provider 分区；token 永不明文回传（掩码 set+尾4位）；POST 空=保持、
  `<key>Clear:true`=清除；**旧包设置文件一次性字段级迁移**：codebuddy 扁平
  `codebuddy-bridge-settings.json` 与 mimo `{APPDATA}/mimo-first-bridge/settings.json`
  （backend→preferredBackend、desktopModel）在统一键未写过时自动回退，写过即失效，
  永不写旧文件。
- **单一 MCP server `mcp/cli-bridge-mcp.mjs`**（bin `cli-bridge-mcp`）：一次接入暴露
  全部 provider 工具（agy_run/continue/status/quota、codebuddy_run/continue/status、
  mimo_run/continue/status/settings）；`--provider=<id>` 过滤单面；
  `mcp/<id>-mcp-server.mjs`（bin 同名兼容入口）= 带 `--provider=<id>` 的薄封装，
  旧包 MCP 配置只需换路径。
- **preset 声明制交付（Form-A 自注册）**：`preset-declarations.mjs` 在 indicator 内
  `ctx.inject(['agentPresets'])` 直接 `register(definition)`，任何 DSH 版本可用；
  bundle patch 只含一行 indicator；桥接插件行走裸子路径
  `@luchenglong/cli-bridge/preset-<id>`（历史事故教训：相对路径在 preset baseUrl
  下误解析）。preset id 保持旧值不可变：`cordis-agy` / `codebuddy-first` / `cordis-mimo`。
- **构建单一源 `scripts/build.mjs`**：`preset/<dir>/plugin-list.mjs` 一份源同时生成
  legacy `agent.cordis.yml` + `preset.yml` 与运行时声明；`dynamic/<id>.host.js` 由
  模板（双占位符 KIT+PROVIDER）内联生成（`stripModuleSyntax`，遇到不支持的模块形态
  大声失败）；`--check` 漂移即 CI 红；`--only=<id>` 支持并行开发。
- **发布红线闸门 `scripts/verify.mjs`**（prepack + CI，9 项）：client 注册 id ≡ 包名
  （历史事故 agy 1.6.1 / codebuddy 1.1.8：不一致 = 客户端组合加载失败 = 启动致命屏）、
  bundle 行名、exports 目标存在性、preset 桥接说明符、描述符完整度、
  `dsh.client.platform=web`、plugin-list 单源存在性、版本双锁
  （`package.json` ≡ MCP `SERVER_VERSION` ≡ CHANGELOG 顶部条目）、
  凭据泄漏扫描（fixtures 文件名形态 + 源码内 ≥24 位随机凭据字面量，`fake-*` 白名单）。
- **CI（`.github/workflows/ci.yml`）**：node 18/20/22 矩阵跑 build → verify → build
  --check → dynamic 宿主 `node --check` → `node --test` → 统一与分 provider MCP
  `--check`。
- **AGY 额度面板保留**：`GET /agy-indicator/quota`（5 分钟缓存）→ `bin/agy-quota.mjs`
  （脚本定位 = env `CLI_BRIDGE_AGY_QUOTA` > 包内 bin，绝无硬编码用户路径）。

### Changed（相对三个旧包）
- 三包合一：一个 npm 包名（`@luchenglong/cli-bridge`）、一个 git 仓库、一套文档；
  旧包 `deprecated` 后不再维护。
- 状态灯从三盏 pill 变一盏聚合 pill（悬停/点击面板内按 provider 分区），旧「各自一盏」
  的视觉由分区色标代替；每个项目的活动细节、runs/tokens 统计语义不变。
- 设置从三个面板/文件统一为一个分区式面板；字段与语义逐字段映射（见上迁移条目）。
- MCP 从三个 server 变一个（工具名、入参、返回文本语义逐字不变）。

### Known limitations（0.1.0，有意省略）
- codebuddy 设置面板的**促销角标**未随迁（旧 v1.6.1 的 `modelPromotions` 面板装饰）；
  模型目录保留「倍率 + 授权」两标与账号实时清单，选模型行为不受影响。
- 除此之外，三家全部工具语义、状态机、回退弹窗、额度面板（AGY quota）、旧路由/
  旧设置文件/旧 MCP 快照路径兼容均按逐字兼容移植，无已知功能缺口。

### Compatibility
- DSH：`>=0.1.1-rc.2 <0.3.0-0`（本机 0.2.1-alpha.1 验证）；无 dsh peer 依赖，
  兼容闸门天然通过。
- Node ≥ 18（MCP/dynamic/preset 全形态）；零运行时依赖。
- 红线 4：升级包名必须同步改 `client.js` 注册 id（verify + 测试双保险）。
