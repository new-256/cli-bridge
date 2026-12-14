# 面板 v2 · 设计与视觉验收

本目录是 **CLI Bridge 设置面板 v2** 的设计稿、实现对照与视觉验收证据。
设计稿由 OpenDesign 产出（见下「来源」），实现落在
`home-plugin/cli-bridge-indicator/lib/client.js`。

## 文件

| 文件 | 作用 |
| --- | --- |
| `cli-bridge-panel-v2.html` | **设计稿**（独立原型，含硬编码深色配色，仅作视觉参考） |
| `panel-v2-agy-detail.png` | 实现截图：AGY 详情页（字段 + 诊断 + 三形态矩阵） |
| `panel-v2-opencode.png` | 实现截图：OpenCode 详情页（多字段 + select + 刷新按钮） |
| `panel-v2-agy-dark.png` | 实现截图：总设置页（调度卡） |
| `panel-v2-light.png` | 实现截图：**浅色主题**（证明配色走主题变量） |

## 来源

设计稿通过 OpenDesign daemon API 写入项目 `cli-bridge-panel-v2`：

```powershell
# daemon 端口每次启动随机分配，必须先现取
$b = (Invoke-WebRequest "http://127.0.0.1:<port>/api/mcp/install-info" -UseBasicParsing).Content | ConvertFrom-Json
$b.daemonUrl

# 建项目
POST $b/api/projects   { id, name, skipDiscoveryBrief:true }

# 写文件（这条路径**不经过 agent**，因此不受 CLI 凭据/额度影响）
POST $b/api/projects/<id>/files   { name, content, encoding:"utf8" }
```

⚠️ magpie 里 `open-design` MCP 服务被固定指向 `127.0.0.1:7456`，而 daemon 端口是
**动态分配**的，因此那条 MCP 通道长期不可用。要恢复，需按 `install-info` 的
`daemonUrl` 重新注册，或直接用它的 `mcp` 子命令走 stdio。

## 视觉验收台

改完 `client.js` 后，正常生效路径是「发布 npm → 改 profile 版本 → 删快照重装 →
重启 DSH」，一轮十几分钟。视觉验收台把**真实的** `client.js` 与本地 react 内联成
单个自包含 HTML，几十秒内看到真 CSS / 真 React 渲染：

```powershell
npm i --no-save react react-dom      # 仅开发期，仓库本身零运行时依赖
node scripts/preview-panel.mjs       # 生成 docs/design/preview-panel.gen.html
node scripts/serve-design.mjs        # http://127.0.0.1:8931/ 打开即可
```

页面顶部可切换**暗色 / 亮色**主题、切换选中的 provider。

> ⚠️ 它不是测试，也不保证与真实 DSH 宿主 100% 一致（宿主主题变量由脚本 mock）。
> **结论性验收仍以真实 DSH 为准。**

## 实现与设计稿的差异（有意为之）

| 项 | 设计稿 | 实现 | 原因 |
| --- | --- | --- | --- |
| 配色 | 硬编码深色 `#0b0f0e` 等 | 全部 `var(--dsw-alias-*)` | 宿主支持明暗主题；硬编码会在浅色下变成深色孤岛 |
| rail 状态点 | 画了 ok/warn/fail 三点 | **不画**，副标题只写已配置的模型/后端 | 实时状态在标题栏；设置页画假点会与真实状态冲突（历史事故：陈旧状态把灯画错颜色） |
| 三形态矩阵 | 静态示意 | 由代码生成，随选中 provider 出现 | 全局设置页不显示矩阵（那里没有「某一家 provider 的形态」概念） |
| 画布宽度 | 1000px 舞台 | `.clbs-root` max-width 960px | 旧值 720px 会把右栏压成窄条（实测） |

## 视觉验收发现并修掉的真实缺陷

这两条**正则静态闸门抓不到**，只有真浏览器截图才暴露，已固化为
`tests/keystone/client-render.test.mjs` 的回归用例：

1. **卡头标题重复**：agy 的 `meta.titleSuffix` 就是 `"AGY"`，旧代码无条件拼
   `" · " + suffix` → 渲染成「AGY · AGY」。现改为 suffix 与 label 相同时不拼。
2. **画布过窄**：`.clbs-root{max-width:720px}` 是单栏时代的值，两栏后右栏被挤压。
   现为 960px，并加了「宽度 ≥ 800」的机器断言。

## 测试

```powershell
node --test tests/keystone/client-render.test.mjs   # 7 个用例：真渲染 + 视觉回归
node --test tests/keystone/client-ui-surface.test.mjs  # 静态红线（正则）
```

`client-render.test.mjs` 真的执行 `client.js` 的 factory、真的用
`react-dom/server` 渲染 `SettingsPanel` 的「已加载」状态（用有序 `useState`
垫片绕开异步），因此能抓住「用了没定义 → 白屏」这类静态检查漏掉的问题。
