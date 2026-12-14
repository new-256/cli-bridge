// tests/keystone/version-kit.test.mjs — 版本探测与三态判定的闸门。
//
// 为什么值得专门测：版本探测的每一步都踩过坑，而且每个坑都不报错、只是**答错**：
//   - `\b(\d+\.\d+\.\d+)` 匹配不了 `opencode v2.5.1`（v 与 2 之间无 \b）
//     → 已装的 CLI 被显示成「未安装」
//   - exeName 不等于 PATH 上的命令名（opencode 的 exeName 是 opencode-cli）
//     → 同样显示成「未安装」
//   - `node bin.js --version` 里 --version 被 node 自己吃掉，返回 node 的版本
//     → 把 dsh 显示成 v24.4.0
// 这些都必须钉死。
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseVersionText, compareVersions, decideVersionState } from '../../core/version-kit.mjs'
import { PROVIDER_IDS, createProvider } from '../../providers/registry.mjs'
import { normalizeInstallSpec } from '../../core/install-kit.mjs'

test('parseVersionText：覆盖所有实测过的 --version 输出格式', () => {
  const cases = [
    ['1.5.30', '1.5.30'],                                  // agy
    ['opencode v2.5.1', '2.5.1'],                          // opencode：v 前缀，曾导致误判未装
    ['2.1.346 (Claude Code)', '2.1.346'],                  // claude：带说明文字
    ['codex-cli 0.175.0', '0.175.0'],                      // codex：带产品名前缀
    ['0.73.1', '0.73.1'],                                  // pi
    ['0.30.0', '0.30.0'],                                  // qwen
    ['v0.2.2-rc.5', '0.2.2-rc.5'],                         // dsh：v 前缀 + prerelease
    ['no version here', null],                             // 无版本
    ['', null]
  ]
  for (const [input, want] of cases) {
    assert.equal(parseVersionText(input), want, 'parseVersionText(' + JSON.stringify(input) + ')')
  }
})

test('compareVersions：主次修订 + prerelease 优先级', () => {
  assert.equal(compareVersions('0.175.0', '0.177.4'), -1, '旧 < 新')
  assert.equal(compareVersions('0.8.8', '0.1.18'), 1, '0.8.8 高于 0.1.18（逐段比，不是字符串比）')
  assert.equal(compareVersions('2.1.346', '2.1.346'), 0, '相同')
  assert.equal(compareVersions('0.3.0-rc.2', '0.3.0'), -1, 'prerelease 低于正式版')
  assert.equal(compareVersions('1.0.0', '1.0.0-beta'), 1, '正式版高于 prerelease')
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-rc.2'), -1, 'prerelease 逐段比')
})

test('decideVersionState：三态语义与实际 UI 文案一致', () => {
  // 未装 → 显示「安装」按钮
  assert.deepEqual(decideVersionState({ installed: false }), { state: 'absent', badge: '' })
  // 已装且最新 → 只显示版本号（无按钮）
  assert.deepEqual(decideVersionState({ installed: true, local: '2.1.346', latest: '2.1.346' }),
    { state: 'current', badge: '2.1.346' })
  // 已装有新版 → 显示「旧 → 新」+ 升级按钮
  assert.deepEqual(decideVersionState({ installed: true, local: '0.175.0', latest: '0.177.4' }),
    { state: 'outdated', badge: '0.175.0 → 0.177.4' })
  // 已装但无中央版本源（agy 桌面版）→ 只显示本地版本，不谎报「有更新」
  assert.deepEqual(decideVersionState({ installed: true, local: '1.5.30', latest: null }),
    { state: 'unknown', badge: '1.5.30' })
  // 本地比最新还新（预发布）→ 仍算 current，不提示降级
  assert.deepEqual(decideVersionState({ installed: true, local: '0.180.0', latest: '0.177.4' }),
    { state: 'current', badge: '0.180.0' })
})

test('每个 provider 的 install 声明要么合法要么为空', () => {
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    // normalizeInstallSpec 对残缺声明会抛错，这里就是验证它不抛
    assert.doesNotThrow(() => normalizeInstallSpec(d.install), id + ': install 声明不合法')
  }
})

test('声明了 npm 安装方式的，必须同时给出 package（否则无法查最新版）', () => {
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const spec = normalizeInstallSpec(d.install)
    if (!spec || spec.kind !== 'npm') continue
    assert.equal(typeof spec.package, 'string', id + ': npm 方式必须有 package')
    assert.ok(spec.package.length > 0, id + ': package 不能为空')
  }
})

test('无 CLI 的 provider 不得声明 install（避免给出必然失败的按钮）', () => {
  // trae 只有 GUI，没有可安装的 CLI。
  //
  // ⚠ zcode 不在这个清单里 —— 2026-12-15 实测发现它有 CLI，
  // 就在桌面安装目录：%ProgramFiles%\ZCode\resources\glm\zcode.cjs（v0.18.4）。
  // 之前判成「只有 GUI」是因为它不在常见路径（LOCALAPPDATA\Programs）下。
  for (const id of ['trae']) {
    const d = createProvider(id, { env: {} })
    assert.equal(d.install, null, id + ': 无 CLI 的 provider 不应声明 install')
    assert.ok(/NO_CLI|NO_HEADLESS/.test(String(d.unavailableStatus)),
      id + ': 状态码应表明「无命令行」，实际 ' + d.unavailableStatus)
  }
})

test('zcode 必须有可执行入口（它随桌面版分发，不是无 CLI）', () => {
  const d = createProvider('zcode', { env: {} })
  // 有 install 声明（manual，随桌面版装）
  assert.ok(d.install, 'zcode 应声明 install（manual：随桌面版分发）')
  assert.equal(d.install.kind, 'manual', 'zcode 没有独立 npm 包，应为 manual')
  // 有 exec 传输（-p 无头执行）
  assert.ok(d.transports && d.transports.exec, 'zcode 应有 exec 传输')
  assert.ok(Array.isArray(d.versionProbeNames) && d.versionProbeNames.length > 0,
    'zcode 应给出探测名（裸名 zcode 不在 PATH 上，必须给真实路径）')
})

test('self-update 方式必须声明 bin，且不能被当成 npm 包去查最新版', () => {
  // mimo 是唯一用 self-update 的：它由独立安装器分发，自带 `mimo upgrade`。
  // 真实事故：它的 install 一度被错写成 @minimax-ai/code（MiniMax 的 mcode），
  // 点「升级」装的是另一个产品，本地版本纹丝不动。
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    const spec = normalizeInstallSpec(d.install)
    if (!spec || spec.kind !== 'self-update') continue
    assert.ok(spec.bin, id + ': self-update 必须声明 bin（要跑哪个可执行文件升级）')
    assert.ok(Array.isArray(spec.updateArgs) && spec.updateArgs.length > 0,
      id + ': self-update 应声明 updateArgs（升级子命令）')
    // 不得同时挂 npm 包名 —— 那会让版本比较跑到别的产品线上
    assert.equal(spec.package, undefined,
      id + ': self-update 不应再声明 package（会造成版本比较串线）')
  }
})

test('版本比较源与产品对齐：不把别的产品的包当成本产品的版本线', () => {
  // 真实事故：mimo（小米 MiMoCode）的版本一度被拿去和 @minimax-ai/code
  // （MiniMax 的 mcode）比较，得出「0.1.18 → 0.8.8 有更新」的错误结论。
  // 两家是不同产品。
  //
  // 判据：声明了 versionSource:null 的 provider，其 install 不得是 npm 方式
  // （二者语义冲突：既说没有可比版本源，又给了一个 npm 包去比）。
  for (const id of PROVIDER_IDS) {
    const d = createProvider(id, { env: {} })
    if (d.versionSource !== null) continue
    const spec = normalizeInstallSpec(d.install)
    assert.ok(!spec || spec.kind !== 'npm',
      id + ': 声明了 versionSource:null（无可比版本源）却又用 npm 安装方式 —— 语义冲突')
  }
})

test('mimo 与 minimax 必须是两个独立产品（防止再次混淆）', () => {
  const mimo = createProvider('mimo', { env: {} })
  const minimax = createProvider('minimax', { env: {} })
  // 可执行文件不同
  assert.notEqual(mimo.exeName, minimax.exeName,
    'mimo（小米 MiMoCode）与 minimax（MiniMax Code）的可执行文件必须不同')
  // 安装方式不同
  const ms = normalizeInstallSpec(mimo.install)
  const xs = normalizeInstallSpec(minimax.install)
  assert.equal(ms.kind, 'self-update', 'mimo 用自升级')
  assert.equal(xs.kind, 'npm', 'minimax 用 npm')
  assert.notEqual(ms.bin, xs.bin, '两者的可执行文件名应不同')
})

test('agy 有官方安装渠道（不是只能手动装桌面版）', () => {
  // 事实修正（2026-12-15 查官方文档）：
  //   winget install Google.AntigravityCLI
  //   irm https://antigravity.google/cli/install.ps1 | iex
  //   brew install --cask antigravity-cli
  // 之前写成 manual 是错的 —— 官方有安装器，只是不走 npm。
  const d = createProvider('agy', { env: {} })
  const spec = normalizeInstallSpec(d.install)
  assert.ok(spec, 'agy 应有 install 声明')
  assert.equal(spec.kind, 'winget', 'agy 走 winget（官方渠道）')
  assert.equal(spec.package, 'Google.AntigravityCLI', 'winget 包 id 必须是官方的')
  // 它是编译二进制，不在 npm 上 → 没有可比的中央版本源
  assert.equal(d.versionSource, null, 'agy 不在 npm 上，应声明 versionSource:null')
})

test('agy 的探测名覆盖桌面版与官方 CLI 两种落点', () => {
  const d = createProvider('agy', { env: {} })
  assert.ok(Array.isArray(d.versionProbeNames) && d.versionProbeNames.length > 0,
    'agy 应给出探测名（裸名 agy 不一定在 PATH 上）')
  const joined = d.versionProbeNames.join('|').toLowerCase()
  // 桌面版自带落点
  assert.ok(joined.includes('localappdata') || joined.includes('agy\\bin\\agy'),
    '应包含桌面版落点 %LOCALAPPDATA%\\agy\\bin\\agy.exe')
  // 官方 CLI 安装脚本落点
  assert.ok(joined.includes('.local') || joined.includes('local\\bin'),
    '应包含官方 CLI 落点 ~/.local/bin/agy')
})
