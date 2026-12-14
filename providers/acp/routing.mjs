// providers/acp/routing.mjs — §3.2 选路：把 adapter 声明喂给 core 的唯一决策原语。
//
// 决策规则只有一份（core/acp-transport.mjs 的 resolveTransport），这里负责：
//   - 把 adapter 声明（五家实测能力表）转成 descriptor.transports 形状；
//   - 把本层的 opts（disableAcp / cfg / availability）映射成决策原语的参数；
//   - 补上 adapter / spec 字段供调用方直接起子进程。
// 任何非 acp 结果都自带 reason / diagnostic / transportFallback —— 禁止静默降级。

import { ACP_PROTOCOL, acpLaunchSpec, getAcpAdapter } from './adapter.mjs'
import { resolveTransport, EXEC_PROTOCOL } from '../../core/acp-transport.mjs'

export { EXEC_PROTOCOL }

function configDisablesAcp(opts) {
  if (opts.disableAcp === true) return true
  const cfg = opts.cfg
  if (!cfg || typeof cfg !== 'object') return false
  if (cfg.disableAcp === true) return true
  const transports = cfg.transports
  return !!(transports && typeof transports === 'object' && transports.acp === false)
}

/**
 * 选路。
 *
 * @param {string} id provider id
 * @param {object} [opts]
 *   - disableAcp / cfg.disableAcp / cfg.transports.acp=false : 配置显式禁用
 *   - availability: { acp:false, reason } 运行时探测结果
 *   - fallbackReason: 兼容性命名，等价于 availability.acp=false 的原因
 *   - env: 传给 acpLaunchSpec 的 env（OPENCODE_BIN 等）
 * @returns {{transport:'acp'|'exec', protocol:string, diagnostic:string, reason:string|null,
 *            transportFallback:object|null, adapter:object|null, spec:object|null, acpArgv:string[]|null}}
 */
export function selectTransport(id, opts) {
  const o = opts || {}
  const adapter = getAcpAdapter(id)
  const descriptor = { id, transports: { exec: { protocol: EXEC_PROTOCOL } } }
  if (adapter) {
    descriptor.transports.acp = { argv: adapter.argv.slice(), protocol: ACP_PROTOCOL }
  }

  const coreOpts = {}
  if (configDisablesAcp(o)) {
    coreOpts.acpEnabled = false
    coreOpts.acpDisabledReason = '配置显式禁用 ACP（' + id + '）'
  }
  if (o.availability && o.availability.acp === false) {
    coreOpts.acpAvailable = false
    coreOpts.acpUnavailableReason = 'ACP 启动探测失败：' +
      (o.availability.reason || o.fallbackReason || '未给出原因')
  } else if (o.fallbackReason) {
    coreOpts.acpAvailable = false
    coreOpts.acpUnavailableReason = 'ACP 不可用：' + o.fallbackReason
  }

  const decision = resolveTransport(descriptor, coreOpts)
  return Object.assign({}, decision, {
    adapter,
    spec: decision.transport === 'acp' ? acpLaunchSpec(id, { env: o.env }) : null
  })
}

/** 诊断文本：调用方直接把它写进 result / 日志，不许自己另编一句。 */
export function describeTransport(decision) {
  return decision && decision.diagnostic ? decision.diagnostic : 'transport: unknown'
}

/**
 * 把选路结果以**可选字段**挂到描述符上 —— 旧 descriptor 的字段一个不改。
 * 已存在的 transports 键保留（迁移期双形态并存时不覆盖别人声明）。
 */
export function withTransportChoice(descriptor, id, opts) {
  const choice = selectTransport(id, opts)
  const transports = Object.assign({}, descriptor && descriptor.transports)
  if (!transports.acp && choice.transport === 'acp') {
    transports.acp = { argv: choice.spec.argv.slice(), protocol: ACP_PROTOCOL }
  }
  if (!transports.exec) transports.exec = { protocol: EXEC_PROTOCOL }
  return Object.assign({}, descriptor, {
    transports,
    transportChoice: choice,
    transportDiagnostic: choice.diagnostic
  })
}
