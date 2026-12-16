// preset/cli-bridge-first/plugin-list.mjs — 唯一的「CLI 子代理优先」预设（0.10.0）。
//
// 用户定案（2026-12-16）：「agent 预设只需要一个 cli 子代理优先即可，具体使用哪些
// 看用户启用了几个」。
//
// 之前是 17 个 per-provider 预设（opencode-first / qoder-first / …）—— 每个都要占
// 预设列表一格，用户开了几家就看到几个「xx 执行代理」。现在收成一个：
//
//   · 插件行 = official standard 基线 + **全部** provider 的桥接行（bridgeRow）。
//   · 每个桥接模块的 apply() 会自检 isBridgeEnabled(id) → 未启用的直接 return（零注册）。
//   · 所以「具体用哪几家」= 用户在「CLI Bridge」设置里启用了哪几家，无需另设开关。
//
// preset id 用 'cli-bridge-first'（不是任何 provider 的 id）：它不是「某家优先」，
// 而是「CLI 子代理优先」。
import { standardPluginRows, bridgeRow } from '../standard-base.mjs'
import { PROVIDER_IDS } from '../../providers/registry.mjs'

export const meta = {
  id: 'cli-bridge-first',
  name: 'CLI 子代理优先',
  description: '完整编码 Agent（standard 全部能力），把实现、编辑、调试、构建、跨文件排查派给已启用的 CLI 子代理（*_run / *_continue 工具）。用哪几家由「CLI Bridge」设置里启用的家决定。',
  order: 40
}

export function buildPlugins() {
  const rows = standardPluginRows()
  const persona = rows.find((r) => r.id === 'persona')
  if (persona && persona.config) {
    persona.config.prefix = 'You are a coding agent powered by the {{model}} model.'
    delete persona.config.suffix
  }
  for (const id of PROVIDER_IDS) rows.push(bridgeRow(id))
  return rows
}
