// preset/copilot-first/plugin-list.mjs — copilot-first 预设的单源插件清单（PROVIDER-CONTRACT §5）。
//
// = 官方 standard 基线（standard-base.mjs）+ copilot 桥接行 + persona 差异。
import { standardPluginRows, bridgeRow } from '../standard-base.mjs'

export const meta = {
  id: 'copilot-first',
  name: 'Copilot 执行代理',
  description: '完整编码 Agent（standard 全部能力），额外提供 copilot_run/copilot_continue 工具并注入「Copilot 优先」策略：各种模式下先把实现、编辑、调试、构建、跨文件排查派给本机 Copilot CLI（copilot --acp --stdio 支持 ACP；exec 走 headless），原生工具仅用于只读查询与最终验证。',
  order: 93
}

export function buildPlugins(deps) {
  const rows = standardPluginRows()
  // persona 段：prefix 与其它 preset 同构（dsh-persona 要求 prefix 必填）。
  // 不设置 suffix —— DSH 只注册 provider/model 两个模板变量。
  const persona = rows.find((r) => r.id === 'persona')
  if (persona && persona.config) {
    persona.config.prefix = 'You are a coding agent powered by the {{model}} model.'
    delete persona.config.suffix
  }
  rows.push(bridgeRow('copilot', deps && deps.bridgeName))
  return rows
}
