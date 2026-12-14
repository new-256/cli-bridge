// preset/trae-first/plugin-list.mjs — trae-first 预设的单源插件清单（PROVIDER-CONTRACT §5）。
//
// = 官方 standard 基线（standard-base.mjs）+ trae 桥接行 + persona 差异。
import { standardPluginRows, bridgeRow } from '../standard-base.mjs'

export const meta = {
  id: 'trae-first',
  name: 'Trae 执行代理',
  description: 'Trae 是 GUI 应用，没有 headless 模式，因此本 preset 不提供可执行的任务派发；仅保留调度位以便在面板中查看安装状态。若需要 Trae 的模型能力请改用其 API。',
  order: 85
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
  rows.push(bridgeRow('trae', deps && deps.bridgeName))
  return rows
}