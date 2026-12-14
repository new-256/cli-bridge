// scripts/preview-panel.mjs — 面板视觉验收台生成器（开发期工具，不进 npm 包）。
//
// 为什么需要：改 client.js 后要看效果，正常路径是「发布 npm → 改 profile 版本 → 删快照
// 重装 → 重启 DSH」，一轮十几分钟。本脚本把**真实的** client.js 与本地 react 内联成
// 单个自包含 HTML，用 file:// 直接打开即可看到真 CSS/真 React 渲染，用于快速视觉验收。
//
// 用法：
//   node scripts/preview-panel.mjs            # 生成 docs/design/preview-panel.gen.html
//   node scripts/preview-panel.mjs --open     # 生成后用默认浏览器打开
//
// 它不是测试，也不保证与真实 DSH 宿主 100% 一致：宿主主题变量由本脚本的 mock 提供，
// 面板内部数据是固定样本。**结论性验收仍以真实 DSH 为准。**
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

function findPkg(name, file) {
  // 先找仓库内，再找上层 node_modules（本机 react 装在用户目录）。
  const roots = [join(ROOT, 'node_modules'), join(process.env.USERPROFILE || process.env.HOME || '', 'node_modules')]
  for (const r of roots) {
    const p = join(r, name, file)
    if (existsSync(p)) return p
  }
  return null
}

const reactPath = findPkg('react', join('cjs', 'react.production.js'))
// react-dom 有两个 CJS 入口且互相依赖：
//   react-dom.production.js        → 基础对象（含 __DOM_INTERNALS_…），被下面那个 require("react-dom")
//   react-dom-client.production.js → createRoot 等客户端 API
// 少任何一个都会在运行时炸「reading '__DOM_INTERNALS_…' of undefined」。
const reactDomBasePath = findPkg('react-dom', join('cjs', 'react-dom.production.js'))
const reactDomPath = findPkg('react-dom', join('cjs', 'react-dom-client.production.js'))
const schedulerPath = findPkg('scheduler', join('cjs', 'scheduler.production.js'))
if (!reactPath || !reactDomPath) {
  console.error('[preview] react / react-dom not found.')
  console.error('  需要本地安装（仅开发期）：npm i --no-save react react-dom')
  process.exit(1)
}

const clientSrc = readFileSync(join(ROOT, 'home-plugin', 'cli-bridge-indicator', 'lib', 'client.js'), 'utf8')
const reactSrc = readFileSync(reactPath, 'utf8')
const reactDomBaseSrc = reactDomBasePath ? readFileSync(reactDomBasePath, 'utf8') : ''
const reactDomSrc = readFileSync(reactDomPath, 'utf8')
const schedulerSrc = schedulerPath ? readFileSync(schedulerPath, 'utf8') : ''

// React / react-dom 的 cjs/*.production.js 是 CommonJS：直接内联进 <script> 会撞
// 「exports is not defined / require is not defined」。给每个文件套一层最小 CJS 闭包，
// 再用 __CJS_REQUIRE__ 按 CJS 的互相依赖接线（react-dom 需要 scheduler）。
function cjsWrap(src) {
  return '(function(){var module={exports:{}};var exports=module.exports;var require=window.__CJS_REQUIRE__;\n'
    + src
    + '\n;window.__CJS__[window.__CJS_KEY__]=module.exports;})();'
}

// 固定样本：覆盖「已启用/已停用/有模型/无模型」四种行形态，便于目视检查。
const VIEW = {
  fileName: 'cli-bridge-settings.json',
  updatedAt: 1,
  providers: {
    agy: {
      present: true, persisted: true,
      values: { backupModels: 'gemini-3.8-flash, gemini-2.5-pro' },
      secrets: {},
      meta: { titleSuffix: 'AGY', fields: [{ key: 'backupModels', label: '备用模型', type: 'text', placeholder: '例如 gemini-3.8-flash, gemini-2.5-pro', note: '仅作手动备选清单：失败后由你或智能体显式改 model 再重试；本桥不自动切换、不自动重试。' }] },
      diagnosis: 'backup models: 2 个（手动可选，不自动切换）'
    },
    opencode: {
      present: true, persisted: true,
      values: { defaultModel: 'opencode-go/beam-contributor', defaultAgent: '', backupModels: '' },
      secrets: {},
      meta: { fields: [
        { key: 'defaultModel', label: '默认模型', type: 'text', refresh: { label: '拉取可用模型' }, note: '以「拉取可用模型」的实时结果为准。' },
        { key: 'defaultAgent', label: '默认 agent', type: 'select', allowCustom: true, options: [{ value: 'build', label: 'build（默认，全权限）' }, { value: 'plan', label: 'plan（只读）' }] },
        { key: 'backupModels', label: '备用模型', type: 'text', note: '手动备选，不自动切换。' }
      ] },
      diagnosis: ''
    },
    claude: {
      present: true, persisted: true,
      values: { defaultModel: 'deepseek-v4-pro[1M]', backupModels: '' },
      secrets: {},
      meta: { fields: [{ key: 'defaultModel', label: '默认模型', type: 'text', refresh: { label: '拉取可用模型' } }, { key: 'backupModels', label: '备用模型', type: 'text' }] },
      diagnosis: ''
    }
  },
  scheduling: {
    enabled: ['agy', 'opencode', 'claude'],
    priority: ['agy', 'opencode', 'claude', 'codex'],
    order: ['agy', 'opencode', 'claude'],
    all: ['agy', 'opencode', 'claude', 'codex'],
    labels: { agy: 'AGY', opencode: 'OpenCode', claude: 'Claude Code', codex: 'Codex' }
  }
}

const THEME = `
:root{
  --dsw-alias-bg-layer-1:#16211d; --dsw-alias-bg-layer-2:#1c2a24; --dsw-alias-bg-input:#0d1512;
  --dsw-alias-border-l1:#25372f; --dsw-alias-border-l2:#31483d;
  --dsw-alias-label-primary:#e6f0ea; --dsw-alias-label-secondary:#93a89e; --dsw-alias-label-tertiary:#6b8279;
  --dsw-alias-state-error-primary:#ff7d6b; --dsw-alias-state-warn-primary:#ffc76b;
  --dsw-static-blue-500:#5aa9f5; --dsw-static-green-500:#8fd94f; --dsw-alias-border-brand:#8fd94f;
  color-scheme:dark;
}
body.light{
  --dsw-alias-bg-layer-1:#ffffff; --dsw-alias-bg-layer-2:#f4f7f5; --dsw-alias-bg-input:#ffffff;
  --dsw-alias-border-l1:#e2e8e4; --dsw-alias-border-l2:#cbd6cf;
  --dsw-alias-label-primary:#12211b; --dsw-alias-label-secondary:#5b6f66; --dsw-alias-label-tertiary:#8a9c93;
  --dsw-alias-state-error-primary:#d94a35; --dsw-alias-state-warn-primary:#b8791a;
  --dsw-static-blue-500:#2b7fd4; --dsw-static-green-500:#2f9e44; --dsw-alias-border-brand:#2f9e44;
  color-scheme:light;
}`

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>CLI Bridge 面板 v2 · 视觉验收</title>
<style>
${THEME}
html,body{margin:0;min-height:100%}
body{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);
  font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;padding:22px}
.bar{display:flex;align-items:center;gap:9px;margin:0 auto 14px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.bar b{color:var(--dsw-alias-label-primary)}
.bar button{height:26px;padding:0 11px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);
  background:transparent;color:var(--dsw-alias-label-secondary);font:12px/1 inherit;cursor:pointer}
.bar button:hover{color:var(--dsw-alias-border-brand);border-color:var(--dsw-alias-border-brand)}
#mount{margin:0 auto;background:var(--dsw-alias-bg-layer-1);
  border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:18px}
</style></head>
<body>
<div class="bar"><b>CLI Bridge 面板 v2 · 视觉验收</b><span id="status">…</span>
<span style="flex:1"></span>
<button id="w-narrow">590px（DSH 设置弹窗）</button>
<button id="w-wide">900px</button>
<button id="t-dark">暗色</button><button id="t-light">亮色</button>
<button id="t-agy">AGY</button><button id="t-opencode">OpenCode</button><button id="t-global">总设置</button></div>
<div id="mount"></div>

<script>
// 最小 CJS 运行时：让 react / react-dom 的 cjs 构建在浏览器里跑起来。
window.__CJS__ = {};
window.__CJS_KEY__ = '';
window.__CJS_REQUIRE__ = function (id) {
  if (id === 'react') return window.__CJS__.react;
  if (id === 'react-dom') return window.__CJS__.reactdom;
  if (id === 'react-dom/client') return window.__CJS__.reactdomclient;
  if (id === 'scheduler') return window.__CJS__.scheduler;
  throw new Error('cannot require ' + id);
};
</script>
<script>window.__CJS_KEY__='scheduler';${cjsWrap(schedulerSrc)}</script>
<script>window.__CJS_KEY__='react';${cjsWrap(reactSrc)}</script>
<script>window.__CJS_KEY__='reactdom';${cjsWrap(reactDomBaseSrc)}</script>
<script>window.__CJS_KEY__='reactdomclient';${cjsWrap(reactDomSrc)}</script>
<script>
window.React = window.__CJS__.react;
window.ReactDOM = Object.assign({}, window.__CJS__.reactdom, window.__CJS__.reactdomclient);
</script>
<script>
// ⚠ 顺序关键：client.js 顶层就调用 window.__ModuleLoader__.load(...)，
// 所以 loader 必须在它**之前**存在，否则整段 client.js 直接抛 TypeError。
window.__CJS_CLIENT__ = null;
window.__ModuleLoader__ = { load: function (m) { window.__CJS_CLIENT__ = m; } };
</script>
<script>${clientSrc}</script>
<script>
(function () {
  var VIEW = ${JSON.stringify(VIEW)};
  var React = window.React;
  var createRoot = window.ReactDOM.createRoot;
  var status = document.getElementById('status');

  var origFetch = window.fetch;
  window.fetch = function (url, opts) {
    if (String(url).indexOf('/cli-bridge/settings') >= 0 && (!opts || !opts.method || opts.method === 'GET')) {
      return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve(VIEW); } });
    }
    if (origFetch) return origFetch.apply(window, arguments);
    return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve({ ok: true }); } });
  };

  var reg = window.__CJS_CLIENT__;
  if (!reg) { status.textContent = '✗ client.js 未调用 __ModuleLoader__.load'; return; }
  var api = reg.factory(function (id) { if (id === 'react') return React; throw new Error('require ' + id); });

  var Comp = null;
  var slots = {
    register: function (cfg, comp) { if (cfg.name === 'settings.section') Comp = comp; return function () {}; },
    inject: function (_n, fn) { fn(); }
  };
  var scope = { get: function (k) { return k === 'slots' ? slots : undefined; }, slots: { inject: function (_n, fn) { fn(); } } };
  api.apply({ inject: function (_d, fn) { fn(scope); } });

  if (!Comp) { status.textContent = '✗ 未注册 settings.section'; return; }
  var root = createRoot(document.getElementById('mount'));
  root.render(React.createElement(Comp));
  status.textContent = '✓ 真实 client.js 已渲染（v2 两栏）';

  document.getElementById('t-dark').onclick = function () { document.body.classList.remove('light'); };
  document.getElementById('t-light').onclick = function () { document.body.classList.add('light'); };
  // 宽度档位：590px 是 DSH 设置弹窗的真实可用宽度（--device-scale-factor=1.5 下量得）。
  // 验收必须先在真实宽度下看，再谈宽屏 —— 上一版就是因为只按 1000px 设计才挤坏的。
  var mount = document.getElementById('mount');
  document.getElementById('w-narrow').onclick = function () { mount.style.maxWidth = '590px'; };
  document.getElementById('w-wide').onclick = function () { mount.style.maxWidth = '900px'; };
  mount.style.maxWidth = '590px';
  function pick(i) { var rows = document.querySelectorAll('.clbv-item'); if (rows[i]) rows[i].click(); }
  document.getElementById('t-agy').onclick = function () { pick(1); };
  document.getElementById('t-opencode').onclick = function () { pick(2); };
  document.getElementById('t-global').onclick = function () { pick(0); };
})();
</script>
</body></html>
`

const outDir = join(ROOT, 'docs', 'design')
mkdirSync(outDir, { recursive: true })
const out = join(outDir, 'preview-panel.gen.html')
writeFileSync(out, html, 'utf8')
console.log('[preview] wrote ' + out + '  (' + html.length + ' bytes)')

if (process.argv.includes('--open')) {
  const { exec } = await import('node:child_process')
  exec('start "" "' + out + '"', { shell: 'cmd.exe' })
  console.log('[preview] opening in default browser')
}
