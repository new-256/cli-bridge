# 待移植 CLI 的调用事实（实测/逐行核对）

> 来源：参照项目 `subagent-cli-orchestrator` 0.9.22 的 `Invoke-*.ps1` 实际代码。
> 用途：`providers/<id>.mjs` 的实现依据。**每条都标注了它是读代码还是实测得来**。

## 当前状态

本项目已有 8 家：agy / codebuddy / mimo / opencode / claude / codex / minimax / qwen。
参照项目有 14 家，**缺 6 家**：zcode / qoder / cursor / pi / trae / dsh。

## 1. zcode

**可执行文件解析**（读代码，`Invoke-ZCode.ps1` L175-181）
```
Get-Command zcode
$HOME\.zcode\bin\zcode.cmd
$HOME\.zcode\bin\zcode.ps1
```

**两种形态**（关键，不能只实现一种）：

- **node bundle 形态**：直接 `node <bundle.js>`
  ```
  <bundle.js> --prompt <p> --json --no-color --cwd <dir> --mode <mode>
  ```
- **原生 exe 形态**：
  ```
  --prompt <p> --output-format stream-json --cwd <dir> --mode <mode>
  ```

**共同**：续接追加 `--resume <sessionId>`

**注意**：zcode 用 `--prompt <值>`（带值选项），而不是把 prompt 当末尾位置参数。
这与本项目其它 8 家不同，实现时必须照此，否则 prompt 会被当成子命令。

## 2. qoder

**调用**：`qodercli -p --output-format stream-json`

**argv**（读代码 `Invoke-Qoder.ps1` L403-408）
```
-p --output-format stream-json --permission-mode <mode>
[--dangerously-skip-permissions]   仅当 permissionMode == 'bypassPermissions'
[--model <m>] [--reasoning-effort <effort>] [--resume <id>]
<prompt>                            末尾位置参数
```

**注意**：`bypassPermissions` 需要**两个**参数一起给（`--permission-mode bypassPermissions`
外加 `--dangerously-skip-permissions`）。只给一个不生效。

## 3. cursor

**可执行文件**（读代码 `Invoke-AdditionalProvider.ps1` L169-183）
```
Get-Command cursor-agent
$HOME\.local\bin\cursor-agent.exe
%LOCALAPPDATA%\Programs\cursor\resources\app\bin\cursor-agent.cmd
%APPDATA%\npm\cursor-agent.cmd
```

**argv**（L474-479）
```
-p --output-format stream-json
[--mode <mode>] [--model <m>] [--resume <id>]
<prompt>                            末尾位置参数
```

**默认 permissionMode**：`plan`

## 4. pi

**可执行文件**（L195-205）
```
$HOME\.pi\bin\pi.exe
%APPDATA%\npm\node_modules\@mariozechner\pi-coding-agent\dist\cli.js
%LOCALAPPDATA%\Programs\Pi Shell\pi.exe
Get-Command pi
```

**argv**（L488-496）
```
--mode json -p
[--tools read,grep,find,ls]        仅当 permissionMode == 'plan'
[--model <m>] [--session <id>] [--thinking <effort>]
<prompt>
```

**注意**：pi 的只读模式不是权限开关，而是**显式限制工具集**为 `read,grep,find,ls`。
这与其它 CLI 语义不同，必须照此建模。

**本机实测**（2026-12-14）：`pi --help` 确认支持 `--mode text|json|rpc`、`-p/--print`、
`--session`、`--resume`、`--continue`、`--fork`。**`--mode rpc` 不是 ACP**
（ACP 是 JSON-RPC 2.0 标准；pi 的 rpc 是它自己的协议），不要混淆。

**默认 permissionMode**：`plan`

## 5. trae

**可执行文件**（L216-227）
```
%LOCALAPPDATA%\Programs\Trae CN\Trae CN.exe
%LOCALAPPDATA%\Programs\Trae\Trae.exe
%LOCALAPPDATA%\Programs\Trae CN\bin\trae.cmd
Get-Command trae-cn
```

**默认 permissionMode**：`ask`

**⚠ 重要限制**：trae 是 **GUI 应用**（`Trae CN.exe`），参照项目**也没有**它的 headless
调用方式。本机实测 `Trae CN.exe` 存在但是 GUI。

因此 trae 只能实现「探测安装状态 + 明确说明无 headless」，**不得伪造一个 run 实现**。
这是仓库红线「失败要响亮」的直接要求。

## 6. dsh

**可执行文件**（L207-213）
```
Get-Command dsh
%APPDATA%\DSH Desktop\backend\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js
```

**argv**（L497+）
```
--profile headless --json
[--model <provider>/<model>]       经临时 yml patch 注入
<prompt>
```

**注意**：dsh 用 `--profile headless`，且模型选择要写一个临时 yml patch 文件
（`- id: agent-default-model`）。这是它独有的机制。

**本机实测**：DSH 桌面版存在，`backend\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js`
路径需确认。

## 实现纪律

1. **不得伪造**：本机没装或无法验证的，`diagnose` / `unavailableStatus` 必须如实说明。
2. **模型清单**：探测不到就返回 `ok:false` + 可操作原因，禁止返回空数组冒充成功，
   也禁止用静态表冒充账号可用清单。
3. **prompt 位置**：只有 qoder/cursor/pi 是末尾位置参数；zcode/qoder 用 `--prompt` 或 `-p`。
   写错会导致 prompt 被当成子命令。
4. **零依赖**：只用 node: 内建。
