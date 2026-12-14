# 待移植 CLI 的调用情报

> 来源：参照项目 `subagent-cli-orchestrator` 0.9.22 的 `Invoke-AdditionalProvider.ps1` /
> `Invoke-Qoder.ps1` / `Invoke-ZCode.ps1` 实际代码（2026-12-14 逐行读取，非推测）。
> 用途：`task-2` 移植六家 CLI 的事实依据。

## 通用结构

参照项目把 5 家（cursor / qwen / pi / trae / dsh）收敛到
`Invoke-AdditionalProvider.ps1`，各自的 `Invoke-<Name>.ps1` 只有约 1KB，
纯转发并带 `-Provider <name>`。

各家差异只在两处：**可执行文件搜索路径** 与 **argv 构造**。

## 1. qwen

**可执行文件搜索顺序**
```
%APPDATA%\npm\node_modules\@qwen-code\qwen-code\cli-entry.js
%LOCALAPPDATA%\Programs\Qwen\qwen.exe
$HOME\.qwen\bin\qwen.exe
Get-Command qwen  （若解析到 .ps1，改用同名 .cmd）
```

**argv**
```
--output-format stream-json --approval-mode <mode>
[--auth-type <type>]  [--model <m>]  [--resume <sessionId>]
<prompt>
```

**注意**：`--auth-type` 是 qwen 独有的。本机实测 `qwen` 报
`No auth type is selected`，所以这个参数必须暴露成可配置项，不能写死。

**默认 permissionMode**：`plan`

## 2. pi

**可执行文件搜索顺序**
```
$HOME\.pi\bin\pi.exe
%APPDATA%\npm\node_modules\@mariozechner\pi-coding-agent\dist\cli.js
%LOCALAPPDATA%\Programs\Pi Shell\pi.exe
Get-Command pi
```

**argv**
```
--mode json -p
[--tools read,grep,find,ls]   仅在 permissionMode == 'plan' 时
[--model <m>]  [--session <id>]  [--thinking <effort>]
<prompt>
```

**注意**：pi 的只读模式不是权限开关，而是**显式限制工具集**为
`read,grep,find,ls`。这与其它 CLI 的语义不同，实现时必须照此建模，
不能简单映射成 `--mode plan`。

**默认 permissionMode**：`plan`

## 3. cursor

**可执行文件搜索顺序**
```
Get-Command cursor-agent
$HOME\.local\bin\cursor-agent.exe
%LOCALAPPDATA%\Programs\cursor\resources\app\bin\cursor-agent.cmd
%APPDATA%\npm\cursor-agent.cmd
```

**argv**
```
-p --output-format stream-json
[--mode <mode>]  [--model <m>]  [--resume <id>]
<prompt>
```

**默认 permissionMode**：`plan`

## 4. trae

**可执行文件搜索顺序**
```
%LOCALAPPDATA%\Programs\Trae CN\Trae CN.exe
%LOCALAPPDATA%\Programs\Trae\Trae.exe
%LOCALAPPDATA%\Programs\Trae CN\bin\trae.cmd
Get-Command trae-cn
```

**默认 permissionMode**：`ask`

**注意**：trae 是 GUI 应用（`Trae CN.exe`），**不是**无头 CLI。
参照项目也没有找到它的 headless 调用方式。移植时必须显式标注
「无 headless 模式，仅能探测安装状态」，不得伪造一个 run 实现。

## 5. qoder

**调用方式**：`qodercli -p --output-format stream-json`

**argv**
```
-p --output-format stream-json --permission-mode <mode>
[--dangerously-skip-permissions]   仅在 permissionMode == 'bypassPermissions'
[--model <m>]  [--reasoning-effort <effort>]  [--resume <id>]
<prompt>
```

**注意**：`bypassPermissions` 需要**额外**追加 `--dangerously-skip-permissions`，
两个参数要一起给。这是 qoder 独有的双开关。

## 6. zcode

**argv**
```
<prompt>? --output-format stream-json
[--resume <id>]
```
（参照项目里 argv 在 496 与 506 两处分支构造，需读完整段确认）

**注意**：参照项目 `Invoke-ZCode.ps1` 要求 **PowerShell 7+**
（依赖 `System.Diagnostics.ProcessStartInfo.ArgumentList`）。
我们用 Node spawn，不受此限制，但说明它的参数里可能含需要精确转义的内容。

## 本机可用性实测（2026-12-14）

| CLI | 可执行文件 | 凭据 | 结论 |
| --- | --- | --- | --- |
| qwen | ✅ `%APPDATA%\npm\qwen.ps1` | ❌ `No auth type is selected` | 可移植，需暴露 `--auth-type` |
| pi | ❌ 未安装 | — | 移植后标注「未验证」 |
| cursor | ❌ 未安装 | — | 移植后标注「未验证」 |
| trae | ❌ 未安装 | — | 无 headless 模式，只能探测 |
| qoder | ❌ 未安装 | — | 移植后标注「未验证」 |
| zcode | ❌ 未安装 | — | 移植后标注「未验证」 |

**硬性要求**：除 qwen 外全部无法在本机验证。移植产物的 `diagnose` 与
`unavailableStatus` 必须如实反映这一点 —— 这是仓库红线「失败要响亮」的要求，
不允许出现「看起来可用、实际跑不起来」的 provider。
