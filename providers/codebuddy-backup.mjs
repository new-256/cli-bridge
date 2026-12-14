// providers/codebuddy-backup.mjs — codebuddy 备用模型清单纯函数（片文件）。
//
// 为什么单独成片：providers/codebuddy.mjs 已贴近 600 物理行红线（规则 §26），而 build 会把
// providers/codebuddy-*.mjs 全部内联进同一 dynamic 沙箱作用域，故这里导出的符号主文件直接可用。
//
// 语义（用户明确要求）：备用模型只是**手动备选**清单 —— 失败后由人或智能体显式改 model
// 参数再重试；本桥绝不自动切换模型、绝不自动重试。
// 命名纪律：同一沙箱作用域内不得与其它片/kit 撞名，故统一 codebuddy 前缀。

/** 逗号/分号/换行分隔 → trim → 丢空 → 去重（保序）→ 逗号重连。空串表示未设置。 */
export function codebuddyNormalizeBackupModels(raw) {
  if (Array.isArray(raw)) raw = raw.join(',')
  const text = typeof raw === 'string' ? raw : ''
  const out = []
  for (const piece of String(text).split(/[,;\r\n]+/)) {
    const v = piece.trim()
    if (!v) continue
    if (out.indexOf(v) < 0) out.push(v)
  }
  return out.join(',')
}

/** 备用模型数（诊断行用）。 */
export function codebuddyBackupModelCount(raw) {
  const norm = codebuddyNormalizeBackupModels(raw)
  return norm ? norm.split(',').filter(Boolean).length : 0
}

/** 诊断行：备用模型条数（手动可选，不自动切换）；未设置时返回 null，调用方跳过该行。 */
export function codebuddyBackupDiagnoseLine(raw) {
  const n = codebuddyBackupModelCount(raw)
  return n ? 'backup models: ' + n + ' 个（手动可选，不自动切换）' : null
}
