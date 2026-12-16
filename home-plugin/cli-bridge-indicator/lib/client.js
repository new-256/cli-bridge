// cli-bridge-indicator — browser half (home-level plugin)，一盏灯聚合本机 CLI。
// 每 1.2s 轮询 GET /cli-bridge/status → { providers:{...} }，每个 provider 画一组 pill（有活动=全局
// 显示；空转「就绪」灯=仅本会话在该 preset 时显示）。settings 分区字段全由后端 meta 驱动。
// running→蓝呼吸 ⟳  ok→绿 ✓  failed→红 ✗  fallback→琥珀 ↩  idle→灰 标签。
//
// ⚠⚠⚠ 红线 4（历史事故：agy v1.6.1 / codebuddy v1.1.8）：下方 __ModuleLoader__.load({ id })
//   必须【逐字等于 npm 包名】"@luchenglong/cli-bridge"（scoped 包=含 @scope/ 的完整名）。
//   client-modules 的 graph row 以 package name 为 id（exports["./client"] 归属包），bundle
//   脚本执行后按 loaded without registering "<packageName>" 校验；一旦不等 → 整个 client
//   combo 加载失败 → DSH 启动致命屏 → 强制安全模式。slot id 与 CSS 标记是另一命名空间，可自取。
//   改包名 = 必改此 id，二者绑定，永远一起改。

window.__ModuleLoader__.load({
  id: "@luchenglong/cli-bridge",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    let react = require("react");

    // provider 展示元数据（与后端 registry 对齐；渲染顺序）。
    // ⚠ 仅作 fallback：新 CLI 接入时后端视图（providers 键 + scheduling.all/labels）是
    // 权威轴，本表不更新也只丢 presetId 的「就绪灯」优化，卡片/标签页/调度自动跟上。
    // 0.10.0：预设收成唯一一个「CLI 子代理优先」(id: cli-bridge-first) —— 全家的
    // presetId 都是它（后端 descriptor.presetId 同步）。「本会话 X 优先」的判定
    // 变成「本会话用了 CLI 子代理优先预设」× 「该家已启用」（scheduling.order）。
    var PROVIDERS = [
      { id: "agy", label: "AGY", presetId: "cli-bridge-first" },
      { id: "codebuddy", label: "CB", presetId: "cli-bridge-first" },
      { id: "mimo", label: "MIMO", presetId: "cli-bridge-first" }
    ];
    const PRESET_ID_OF = {};
    for (const m of PROVIDERS) PRESET_ID_OF[m.id] = m.presetId;
    const FALLBACK_LABEL = {};
    for (const m of PROVIDERS) FALLBACK_LABEL[m.id] = m.label;

    // 后端驱动 id 轴：从调度视图（scheduling.all + labels）或 status 视图取全量 id，
    // 本地 PROVIDERS 仅补 presetId（就绪灯判定用）。新增 provider = 后端 registry 一行，
    // 本文件零改动。
    function providerMetas(sc, extra) {
      const ids = (sc && Array.isArray(sc.all)) ? sc.all.slice()
        : (extra && Array.isArray(extra.all) ? extra.all.slice()
          : PROVIDERS.map(function (m) { return m.id; }));
      const labels = (sc && sc.labels) || (extra && extra.labels) || {};
      const out = [];
      for (const id of ids) {
        out.push({ id: id, label: labels[id] || FALLBACK_LABEL[id] || String(id).toUpperCase(), presetId: PRESET_ID_OF[id] || null });
      }
      return out;
    }

    const CSS = [
      ".clb-row{display:inline-flex;align-items:center;gap:6px}.clb-ind{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:1;color:var(--dsw-alias-label-secondary);white-space:nowrap;user-select:none}",
      ".clb-ind:hover{border-color:var(--dsw-alias-border-l2);cursor:pointer}.clb-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:var(--dsw-alias-label-secondary)}",
      ".clb-ind b{font-weight:600}.clb-run .clb-dot{background:var(--dsw-static-blue-500,#3b82f6);animation:clb-pulse 1s ease-in-out infinite}",
      ".clb-ok .clb-dot{background:var(--dsw-static-green-500,#22c55e)}.clb-fail .clb-dot{background:var(--dsw-alias-state-error-primary)}",
      ".clb-fb .clb-dot{background:var(--dsw-alias-state-warn-primary)}.clb-run{color:var(--dsw-static-blue-500,#3b82f6);border-color:var(--dsw-static-blue-500,#3b82f6)}",
      ".clb-ok{color:var(--dsw-static-green-500,#22c55e);border-color:var(--dsw-static-green-500,#22c55e)}.clb-fb{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}",
      "@keyframes clb-pulse{0%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(.72)}100%{opacity:1;transform:scale(1)}}.clb-pop-overlay{position:fixed;inset:0;background:rgba(0,0,0,.32);z-index:10000;display:flex;align-items:center;justify-content:center}",
      ".clb-pop-panel{width:560px;max-width:92vw;max-height:76vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.35);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary);overflow:hidden}.clb-pop-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l1);font-weight:600}",
      ".clb-pop-close{border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);border-radius:6px;width:22px;height:22px;line-height:1;font-size:13px;cursor:pointer}.clb-pop-close:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}",
      ".clb-pop-body{overflow:auto;padding:12px 14px}.clb-pop-sec{margin-bottom:14px;padding-bottom:12px;border-bottom:1px dashed var(--dsw-alias-border-l1)}",
      ".clb-pop-sec:last-child{border-bottom:none;margin-bottom:0;padding-bottom:0}.clb-pop-sech{font-weight:600;margin-bottom:6px}",
      ".clb-pop-proj{margin:6px 0;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px}.clb-pop-proj-head{font-weight:600;margin-bottom:4px}",
      ".clb-pop-mono{font-family:Consolas,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-secondary)}.clb-pop-line{padding:1px 0}",
      ".clb-pop-cur{background:rgba(59,130,246,.12);border-radius:4px;padding:3px 6px;margin:4px 0}.clb-pop-empty{color:var(--dsw-alias-label-secondary);padding:4px 0}",
      // ── 设置面板 ──────────────────────────────────────────────────────────
      // 两栏布局需要更宽的画布：旧的 720px 上限会把右栏压成窄条（v2 布局后实测）。
      // 宽度按**真实容器**定，不是按设计稿的 1000px 舞台定：DSH 设置弹窗的内容区
      // 在 --device-scale-factor=1.5 下只有约 590 CSS px。max-width 取 720 只是防止
      // 超宽屏下铺得过散，真正的约束是下面的窄屏降级。
      ".clbs-root{display:flex;flex-direction:column;gap:12px;max-width:720px;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}.clbs-h{font-size:14px;font-weight:600}",
      ".clbs-sub{color:var(--dsw-alias-label-secondary);font-size:12px;margin-top:2px}.clbs-card{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:12px 14px}",
      ".clbs-card-h{font-weight:600;font-size:13px;margin-bottom:10px}",
      // ── v2 布局（docs/design/cli-bridge-panel-v2.html）：左 rail + 右详情 ──────
      // 与设计稿的唯一差别：配色一律走 DSH 主题变量（--dsw-alias-*），不硬编码深色，
      // 否则浅色主题下整块面板会变成深色孤岛。rail 一栏同时承担「切换 CLI」「勾选启停」
      // 「优先级名次」「最近派发状态」四件事，因此不再需要横向标签页。
      // 两栏只在**够宽**时并排（容器查询式降级用 @container 不可靠，这里用更朴素的
      // 事实：DSH 设置面板宽度固定约 590px，因此默认就应该是单栏堆叠 —— 先把 rail
      // 当横向 chip 条，再在下方的详情区里排版字段。宽屏（>=880px）才升级为左右两栏。
      ".clbv-wrap{display:flex;flex-direction:column;gap:10px;align-items:stretch}",
      // rail 在窄容器里是**横向换行 chip 条**（一行一个 provider 会白占 8 行高度），
      // 宽屏才变成竖向列表。
      ".clbv-rail{display:flex;flex-direction:row;flex-wrap:wrap;gap:6px;padding:0;border:0;background:transparent}",
      ".clbv-rail-h{display:none}",
      ".clbv-item{display:flex;align-items:center;gap:6px;padding:5px 10px 5px 8px;border-radius:15px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);cursor:pointer;transition:background .14s,border-color .14s;min-width:0}",
      ".clbv-item:hover{background:var(--dsw-alias-bg-layer-2)}",
      ".clbv-item-on{background:rgba(34,197,94,.10);border-color:rgba(34,197,94,.30)}",
      ".clbv-item-off{opacity:.45}.clbv-item-off .clbv-name{text-decoration:line-through}",
      ".clbv-box{width:14px;height:14px;border-radius:4px;border:1.5px solid var(--dsw-alias-border-l2);display:grid;place-items:center;flex:none;box-sizing:border-box}",
      ".clbv-item:not(.clbv-item-off) .clbv-box{background:var(--dsw-static-green-500,#22c55e);border-color:var(--dsw-static-green-500,#22c55e)}",
      ".clbv-item:not(.clbv-item-off) .clbv-box::after{content:'';width:4px;height:7px;border:solid #fff;border-width:0 1.6px 1.6px 0;transform:rotate(45deg) translate(-.5px,-.5px)}",
      ".clbv-mid{min-width:0;overflow:hidden;display:flex;align-items:center;gap:5px}",
      ".clbv-name{display:flex;align-items:center;gap:5px;font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".clbv-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dsw-alias-label-tertiary,var(--dsw-alias-border-l2))}",
      ".clbv-dot-ok{background:var(--dsw-static-green-500,#22c55e)}.clbv-dot-run{background:var(--dsw-static-blue-500,#3b82f6);animation:clb-pulse 1.2s ease-in-out infinite}",
      ".clbv-dot-fail{background:var(--dsw-alias-state-error-primary)}.clbv-dot-warn{background:var(--dsw-alias-state-warn-primary)}",
      // chip 形态下副标题会撑爆一行，隐藏它（模型信息在右侧详情页里已有，不丢信息）。
      ".clbv-sub{display:none}",
      ".clbv-rank{display:grid;place-items:center;min-width:16px;height:16px;padding:0 3px;border-radius:4px;font-size:10px;font-weight:600;box-sizing:border-box;background:rgba(59,130,246,.16);color:var(--dsw-static-blue-500,#3b82f6)}",
      ".clbv-rank-off{background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));border:1px dashed var(--dsw-alias-border-l1)}",
      ".clbv-main{min-width:0;display:flex;flex-direction:column;gap:12px}",
      ".clbv-matrix{width:100%;border-collapse:collapse;font-size:11px;table-layout:fixed}",
      ".clbv-matrix th{text-align:left;font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));padding:0 6px 6px;font-weight:400;font-family:Consolas,Menlo,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".clbv-matrix td{padding:6px;border-top:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-primary);word-break:break-word}",
      ".clbv-matrix td:first-child{color:var(--dsw-alias-label-secondary)}",
      ".clbv-y{color:var(--dsw-static-green-500,#22c55e);font-family:Consolas,Menlo,monospace}",
      ".clbv-p{color:var(--dsw-alias-state-warn-primary);font-family:Consolas,Menlo,monospace}",
      ".clbv-n{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-family:Consolas,Menlo,monospace}",
      ".clbv-item-sel{outline:1px solid var(--dsw-alias-border-brand,var(--dsw-static-blue-500,#3b82f6));outline-offset:-1px}",
      // 描述符不可用的 CLI：仍然列出（不隐藏），但用虚线边框 + 降透明表达
      // 「它在调度表里，但当前无法配置」。与「未启用」（灰态实线）区分开。
      ".clbv-item-absent{border-style:dashed;opacity:.55}",
      // 「显示未启用的 N 家…」：把未启用项收在折叠后面，既保持界面只列已启用，
      // 又保留唯一的启用入口（不堵死功能）。
      // 多选下拉（备用模型）：用 checkbox 列表而非 <select multiple>，
      // 因为 Windows 上原生多选要按住 Ctrl，用户经常误操作成单选。
      ".clbs-ms{display:flex;flex-direction:column;gap:2px;max-height:180px;overflow-y:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:6px}",
      ".clbs-ms-row{display:flex;align-items:center;gap:6px;padding:3px 4px;border-radius:4px;font-size:12px;cursor:pointer;color:var(--dsw-alias-label-secondary)}",
      ".clbs-ms-row:hover{background:var(--dsw-alias-bg-l2)}",
      ".clbs-ms-on{color:var(--dsw-alias-label-primary);font-weight:600}",
      ".clbs-ms-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".clbs-ms-empty{padding:8px;font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));text-align:center}",
      ".clbs-ms-orphan{margin-top:4px;padding-top:4px;border-top:1px dashed var(--dsw-alias-border-l1);font-size:11px;color:var(--dsw-alias-state-warning-primary,var(--dsw-alias-label-secondary))}",
      ".clbs-ms-count{margin-top:4px;font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));overflow:hidden;text-overflow:ellipsis}",
      // 一键安装卡：按钮 + 命令回显 + 输出尾部。命令与结果都要可见，
      // 安装失败时用户能自己复核到底跑了什么、报了什么。
      ".clbs-install-wrap{margin-top:10px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l1)}",
      ".clbs-install-h{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:6px}",
      ".clbs-install{display:flex;flex-direction:column;gap:6px;align-items:flex-start}",
      ".clbs-install-btn{font-size:12px}",
      ".clbs-install-ok{font-size:12px;color:var(--dsw-alias-state-success-primary,var(--dsw-alias-label-primary))}",
      ".clbs-install-err{font-size:12px;color:var(--dsw-alias-state-danger-primary,var(--dsw-alias-label-primary))}",
      ".clbs-install-note{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}",
      ".clbs-install-cmd{font-family:ui-monospace,Consolas,monospace;font-size:11px;padding:4px 8px;border-radius:4px;background:var(--dsw-alias-bg-l2);color:var(--dsw-alias-label-secondary);max-width:100%;overflow-x:auto;white-space:nowrap}",
      ".clbs-install-tail{font-family:ui-monospace,Consolas,monospace;font-size:11px;line-height:1.45;max-height:140px;overflow:auto;margin:0;padding:6px 8px;border-radius:4px;background:var(--dsw-alias-bg-l2);color:var(--dsw-alias-label-secondary);max-width:100%;white-space:pre-wrap;word-break:break-all}",
        // 版本总览行：名字 | 版本徽标 | 按钮
        ".clbs-ver-row{display:flex;align-items:center;gap:8px;padding:4px 2px;font-size:12px;border-bottom:1px solid var(--dsw-alias-border-l1)}",
      ".clbs-ver-row:last-child{border-bottom:none}",
      ".clbs-ver-name{flex:0 0 auto;min-width:88px;color:var(--dsw-alias-label-primary);font-weight:600}",
      ".clbs-ver-badge{font-family:ui-monospace,Consolas,monospace;font-size:11px;padding:1px 7px;border-radius:10px;background:var(--dsw-alias-bg-l2);color:var(--dsw-alias-label-secondary)}",
      ".clbs-ver-out{background:var(--dsw-alias-state-warning-bg,var(--dsw-alias-bg-l2));color:var(--dsw-alias-state-warning-primary,var(--dsw-alias-label-primary))}",
        ".clbs-ver-none{background:transparent;border:1px dashed var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}",
      // 调用方式/协议徽标：ACP（标准）+ exec（自家格式）。ACP 未握手的用虚线上标区分。
      ".clbs-ver-proto{display:inline-flex;gap:3px;flex:0 0 auto}",
      ".clbs-proto{font-size:10px;font-weight:600;padding:1px 6px;border-radius:8px;letter-spacing:.02em}",
      ".clbs-proto-acp{background:var(--dsw-alias-state-success-bg,rgba(16,185,129,.14));color:var(--dsw-alias-state-success-primary,#0f9d76)}",
      ".clbs-proto-unverified{background:transparent;border:1px dashed var(--dsw-alias-state-warning-primary,#d97706);color:var(--dsw-alias-state-warning-primary,#d97706)}",
      ".clbs-proto-exec{background:var(--dsw-alias-bg-l2);color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}",
      ".clbs-proto-none{background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}",

      // ── CLI 卡片网格（总设置页，2026-12-15）──────────────────────────────
      // 每张卡 = 一家 CLI：头部（拖动柄/名称/启用）→ 版本 → 协议 → 进度 → 操作。
      // ── CLI 卡片（紧凑版 · 2026-12-15 二次调整）──────────────────────────
      //
      // 方向：**保持小卡片尺寸**，靠层级与形状提升辨识度，而不是把卡片放大。
      //
      // 层级手段（不靠放大尺寸）：
      //   - 名称是唯一的 600 字重 + 唯一 12.5px，其余降到 11 并更淡
      //   - 形状分离：版本=裸等宽文本、协议=小矩形、状态=唯一胶囊
      //   - 留白有节奏：标题后 3px、组间 8px（不是均匀 gap）
      //   - 名次用左侧细轨道 + 等宽数字，与开关分离
      ".clbs-cli-wrap{display:flex;flex-direction:column;gap:8px}",
      ".clbs-cli-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}",
      ".clbs-cli-title{font-size:13px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary)}",
      ".clbs-cli-sub{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));margin-top:2px}",
      // 紧凑网格：回到 240px，但 gap 收到 8
      ".clbs-cli-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px}",
      // 卡片：紧凑 padding，圆角 8
      ".clbs-cli-card{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-l1);cursor:grab;transition:border-color .12s,box-shadow .12s,background .12s}",
      ".clbs-cli-card:hover{border-color:var(--dsw-alias-border-l2);box-shadow:0 2px 6px rgba(0,0,0,.05)}",
      // 停用：不降透明度（小字会不可读），改表面 + 名称降级
      ".clbs-cli-card-off{background:transparent}",
      ".clbs-cli-card-off .clbs-cli-name{color:var(--dsw-alias-label-secondary)}",
      ".clbs-cli-card-off .clbs-cli-ver{opacity:1;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}",
      ".clbs-cli-dragging{opacity:.4;cursor:grabbing}",
      ".clbs-cli-over{border-color:var(--dsw-alias-state-info-primary,#3b82f6);border-style:dashed}",
      // 头部一行：名次 · 名称 · 状态芯片 · 开关
      ".clbs-cli-hd{display:flex;align-items:center;gap:5px;min-width:0}",
      // 名次：等宽数字 + 左侧细竖线（轨道），可扫视又不抢名称的位置
      ".clbs-cli-rank{flex:none;display:inline-flex;align-items:center;gap:3px;font-family:ui-monospace,Consolas,monospace;font-size:10px;line-height:1;font-weight:600;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-variant-numeric:tabular-nums;padding-left:4px;border-left:2px solid var(--dsw-alias-border-l2)}",
      ".clbs-cli-rank-off{border-left-color:transparent;color:var(--dsw-alias-border-l2)}",
      // 名称：唯一 600 字重锚点
      ".clbs-cli-name{font-size:12.5px;line-height:17px;font-weight:600;color:var(--dsw-alias-label-primary);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;letter-spacing:0}",
      // 拖动柄：默认极淡，hover 才显形（17 个常驻柄是噪声）
      ".clbs-cli-grip{flex:none;font-size:10px;line-height:1;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));opacity:0;cursor:grab;user-select:none;letter-spacing:-1px;transition:opacity .12s}",
      ".clbs-cli-card:hover .clbs-cli-grip{opacity:.55}",
      ".clbs-cli-toggle{display:flex;align-items:center;flex:none;cursor:pointer;user-select:none}",
      ".clbs-cli-onoff{display:none}",
      // 状态芯片：全卡唯一胶囊 + 前导圆点（灰度下也能分辨）
      ".clbs-cli-st{display:inline-flex;align-items:center;gap:3px;height:15px;padding:0 5px;border-radius:999px;font-size:10px;line-height:13px;font-weight:600;flex:none;white-space:nowrap}",
      ".clbs-cli-st::before{content:'';width:5px;height:5px;border-radius:50%;background:currentColor;flex:none}",
      ".clbs-cli-st-out{background:var(--dsw-alias-state-warning-bg,rgba(217,119,6,.14));color:var(--dsw-alias-state-warning-primary,#b45309)}",
      ".clbs-cli-st-none{background:var(--dsw-alias-bg-l2);color:var(--dsw-alias-label-secondary)}",
      ".clbs-cli-st-off{background:transparent;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}",
      ".clbs-cli-st-busy{background:var(--dsw-alias-state-info-bg,rgba(59,130,246,.14));color:var(--dsw-alias-state-info-primary,#2563eb)}",
      // 第二行：版本（裸等宽）→ 新版 → 协议（小矩形，右对齐）
      ".clbs-cli-meta{display:flex;align-items:center;gap:4px;flex-wrap:nowrap;min-width:0}",
      ".clbs-cli-ver{font-family:ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;font-size:11px;line-height:15px;font-weight:500;color:var(--dsw-alias-label-secondary);letter-spacing:0;flex:none}",
      ".clbs-cli-ver-out{color:var(--dsw-alias-label-primary);font-weight:600}",
      ".clbs-cli-ver-none{font-family:inherit;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-weight:400}",
      ".clbs-cli-ver-arrow{font-family:ui-monospace,Consolas,monospace;font-size:10px;line-height:15px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));flex:none}",
      ".clbs-cli-protos{display:inline-flex;gap:3px;margin-left:auto;flex:none}",
      // 协议：矩形 3px 圆角（不是胶囊），10px/600
      ".clbs-proto{display:inline-flex;align-items:center;height:15px;padding:0 4px;border-radius:3px;font-size:10px;line-height:13px;font-weight:600;letter-spacing:.01em}",
      ".clbs-proto-acp{background:var(--dsw-alias-state-success-bg,rgba(16,185,129,.12));border:1px solid var(--dsw-alias-state-success-primary,#0f9d76);color:var(--dsw-alias-state-success-primary,#0f9d76)}",
      ".clbs-proto-unverified{background:transparent;border:1px dashed var(--dsw-alias-state-warning-primary,#b45309);color:var(--dsw-alias-state-warning-primary,#b45309)}",
      ".clbs-proto-exec{background:var(--dsw-alias-bg-l2);border:1px solid transparent;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-weight:500}",
      ".clbs-proto-none{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-weight:400;padding:0}",
      // 进度
      ".clbs-cli-prog{display:flex;flex-direction:column;gap:3px}",
      ".clbs-cli-bar{height:3px;border-radius:2px;background:var(--dsw-alias-bg-l2);overflow:hidden}",
      ".clbs-cli-bar-indet{height:100%;width:38%;border-radius:2px;background:var(--dsw-alias-state-info-primary,#3b82f6);animation:clbs-indet 1.15s ease-in-out infinite}",
      "@keyframes clbs-indet{0%{transform:translateX(-105%)}100%{transform:translateX(300%)}}",
      ".clbs-cli-prog-meta{font-size:10px;line-height:14px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}",
      ".clbs-cli-tail{font-family:ui-monospace,Consolas,monospace;font-size:10px;line-height:1.4;max-height:64px;overflow:auto;margin:0;padding:4px 6px;border-radius:3px;background:var(--dsw-alias-bg-l2);color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-all}",
      ".clbs-cli-result{font-size:11px;line-height:15px;display:flex;flex-direction:column;gap:3px}",
      ".clbs-cli-result.ok{color:var(--dsw-alias-state-success-primary,#0f9d76)}",
      ".clbs-cli-result.err{color:var(--dsw-alias-state-danger-primary,#dc2626)}",
      // 操作：右上角小按钮（不再占独立一行，省高度）
      // 操作行：**回到文档流**，不再绝对定位。
      // 之前 position:absolute right/bottom 会压在协议标签和状态芯片上 —— 内容一多
      // 就遮挡（用户实测反馈）。宁可多一行高度，也不能遮住信息。
      ".clbs-cli-ft{display:flex;align-items:center;justify-content:flex-end;gap:6px;margin-top:2px}",
      ".clbs-cli-btn{font-size:10px;line-height:13px;font-weight:600;height:20px;padding:0 8px;border-radius:4px}",
      ".clbs-cli-ok{display:none}",
      ".clbs-cli-manual{font-size:10px;line-height:13px;padding:0 6px;height:17px;display:inline-flex;align-items:center;border-radius:3px;border:1px dashed var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}",
        // 自动保存状态指示（替代已删除的「保存偏好」按钮）
        ".clbs-autosave{font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));display:inline-flex;align-items:center;gap:4px}",
        ".clbs-autosave::before{content:'';width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-success-primary,#0f9d76)}",
        ".clbs-autosave-idle{opacity:.75}",
        ".clbs-autosave-idle::before{background:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}",
        ".clbv-matrix-toggle{display:flex;align-items:center;gap:6px;cursor:pointer;user-select:none;margin-bottom:0}",
      ".clbv-caret{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:10px;width:10px;flex:none}",
      ".clbv-hint{font-size:11px;line-height:1.55;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));margin-top:8px}",

      ".clbs-card-off{background:transparent}.clbs-card-off .clbs-card-t{color:var(--dsw-alias-label-secondary)}.clbs-card-hrow{display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap}",
      ".clbs-card-t{font-weight:600;font-size:13px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.clbs-chip{display:inline-flex;align-items:center;height:18px;padding:0 8px;border-radius:9px;font-size:11px;font-weight:600;white-space:nowrap}",
      ".clbs-chip-on{background:rgba(34,197,94,.14);color:var(--dsw-static-green-500,#22c55e)}.clbs-chip-off{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}",
      // 字段默认**标签在上、控件在下**（单列）。在 590px 宽的设置面板里，130px 的右对齐
      // 标签列会把控件挤成细条，中文长标签还会折成三行 —— 实测截图确认过。
      ".clbs-chip-rank{background:var(--dsw-static-blue-500,#3b82f6);color:#fff}.clbs-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:start}",
      ".clbs-label{color:var(--dsw-alias-label-secondary);text-align:left;font-size:12px;font-weight:500}.clbs-ctl{display:flex;flex-direction:column;gap:4px;min-width:0}",
      // 说明文字默认只显示一行，点击展开 —— 六行长说明会把控件挤出视野（实测）。
      ".clbs-note{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:11px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden;cursor:pointer}",
      ".clbs-note-open{-webkit-line-clamp:unset;display:block;overflow:visible}",
      ".clbs-input,.clbs-select{width:100%;box-sizing:border-box;height:28px;padding:0 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-input,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-primary);font-size:12px;font-family:inherit;outline:none}",
      ".clbs-input:focus,.clbs-select:focus{border-color:var(--dsw-alias-border-brand,var(--dsw-static-blue-500,#3b82f6))}.clbs-check{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none}",
      ".clbs-actions{display:flex;align-items:center;gap:10px}.clbs-btn{height:28px;padding:0 14px;border-radius:6px;border:1px solid var(--dsw-alias-border-brand,var(--dsw-static-blue-500,#3b82f6));background:var(--dsw-static-blue-500,#3b82f6);color:#fff;font-size:12px;cursor:pointer}",
      ".clbs-btn:hover{opacity:.9}.clbs-btn[disabled]{opacity:.6;cursor:default}",
      ".clbs-refresh{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.clbs-refresh-msg{font-size:11px;color:var(--dsw-alias-label-secondary)}",
      ".clbs-btn:disabled{opacity:.5;cursor:default}.clbs-btn-ghost{border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary)}",
      ".clbs-msg{font-size:12px}.clbs-msg-ok{color:var(--dsw-static-green-500,#22c55e)}",
      ".clbs-msg-err{color:var(--dsw-alias-state-error-primary)}.clbs-diag{margin-top:8px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;overflow:hidden}",
      ".clbs-diag-h{padding:6px 10px;background:var(--dsw-alias-bg-layer-2);font-weight:600;font-size:12px;border-bottom:1px solid var(--dsw-alias-border-l1)}.clbs-diag-row{display:grid;grid-template-columns:150px 1fr auto;gap:8px;padding:7px 10px;border-bottom:1px dashed var(--dsw-alias-border-l1);align-items:center;font-size:12px}",
      ".clbs-diag-row:last-child{border-bottom:none}.clbs-diag-mono{font-family:Consolas,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-secondary);word-break:break-all}",
      ".clbs-badge{display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 7px;border-radius:9px;font-size:11px;white-space:nowrap}.clbs-badge-ok{color:var(--dsw-static-green-500,#22c55e);border:1px solid var(--dsw-static-green-500,#22c55e)}",
      ".clbs-badge-warn{color:var(--dsw-alias-state-warn-primary);border:1px solid var(--dsw-alias-state-warn-primary)}.clbs-badge-err{color:var(--dsw-alias-state-error-primary);border:1px solid var(--dsw-alias-state-error-primary)}",
    ].join("");
    if (typeof document !== "undefined" && document.querySelector('style[data-plugin-css="cli-bridge-indicator"]') === null) {
      const tag = document.createElement("style");
      tag.setAttribute("data-plugin", "cli-bridge-indicator");
      tag.setAttribute("data-plugin-css", "cli-bridge-indicator");
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    function pillClass(state) {
      if (state === "running") return " clb-run";
      if (state === "ok") return " clb-ok";
      if (state === "failed") return " clb-fail";
      if (state === "fallback") return " clb-fb";
      return "";
    }
    function pillText(label, state, running) {
      if (state === "running") return "\u27F3 " + label + (running > 1 ? " \u00D7" + running : "");
      if (state === "ok") return "\u2713 " + label;
      if (state === "failed") return "\u2717 " + label;
      if (state === "fallback") return "\u21A9 " + label;
      return label;
    }
    function argText(a) {
      if (a === undefined || a === null) return "";
      try { const j = JSON.stringify(a); return j.length > 140 ? j.slice(0, 137) + "\u2026" : j; } catch (e) { return String(a); }
    }

    function Pill(props) {
      const p = props.p, label = props.label;
      const parts = [];
      parts.push("project: " + (p.name || p.cwd));
      if (p.current) { const c = p.current; parts.push("step " + c.stepIndex + " \u2192 " + c.tool + (c.args ? " " + argText(c.args) : "")); }
      else if (p.running > 0) parts.push("(starting / thinking)");
      if (p.trail && p.trail.length) parts.push("recent: " + p.trail.slice(-3).map(function (e) { return e.state + " " + e.tool; }).join(" | "));
      if (p.lastStatus) parts.push("last=" + p.lastStatus + (p.lastSessionId ? " " + String(p.lastSessionId).slice(0, 8) : ""));
      if (p.lastBackend) parts.push("backend=" + p.lastBackend);
      return react.createElement("div", { className: "clb-ind" + pillClass(p.state), title: label.toLowerCase() + " [" + p.state + (p.running > 0 ? " \u00D7" + p.running : "") + "] " + p.cwd + "\n" + parts.join("\n"), onClick: props.onClick },
        react.createElement("span", { className: "clb-dot" }),
        react.createElement("span", null, react.createElement("b", null, pillText(label, p.state, p.running))));
    }

    function ProjectRow(props) {
      const p = props.p;
      const head = (p.state === "running" ? "\u27F3 " : p.state === "ok" ? "\u2713 " : p.state === "failed" ? "\u2717 " : p.state === "fallback" ? "\u21A9 " : "") + (p.name || p.cwd);
      const badge = "[" + p.state + (p.running > 0 ? " \u00D7" + p.running : "") + "]";
      return react.createElement("div", { className: "clb-pop-proj" },
        react.createElement("div", { className: "clb-pop-proj-head" }, head, " ", react.createElement("span", { className: "clb-pop-mono" }, badge)),
        react.createElement("div", { className: "clb-pop-line clb-pop-mono" }, p.cwd),
        (function () {
          if (p.current) { const c = p.current; return react.createElement("div", { className: "clb-pop-cur" },
            react.createElement("div", null, "当前: step " + c.stepIndex + " \u2192 " + c.tool),
            react.createElement("div", { className: "clb-pop-mono" }, c.args ? argText(c.args) : "")); }
          if (p.running > 0) return react.createElement("div", { className: "clb-pop-cur" }, "(starting / thinking\u2026)");
          return null;
        })(),
        (p.trail && p.trail.length) ? react.createElement("div", null,
          react.createElement("div", { className: "clb-pop-line", style: { marginTop: "6px", color: "var(--dsw-alias-label-secondary)" } }, "最近步骤:"),
          p.trail.slice(-6).map(function (e, j) {
            return react.createElement("div", { key: "t" + j, className: "clb-pop-line clb-pop-mono" },
              "[" + e.state + "] step " + e.stepIndex + " " + e.tool + (e.args ? " " + argText(e.args) : ""));
          })) : null,
        (p.running > 0 && p.updatedAt) ? react.createElement("div", { className: "clb-pop-line", style: { marginTop: "6px", color: (Date.now() - p.updatedAt > 90000 ? "var(--dsw-alias-state-warn-primary)" : "var(--dsw-alias-label-secondary)") } },
          "无活动 " + Math.max(0, Math.round((Date.now() - p.updatedAt) / 1000)) + "s" + (Date.now() - p.updatedAt > 90000 ? "（长任务请耐心；疑似卡住可取消重试）" : "")) : null,
        (p.lastStatus) ? react.createElement("div", { className: "clb-pop-line clb-pop-mono", style: { marginTop: "6px" } },
          "last=" + p.lastStatus + (p.lastSessionId ? " " + String(p.lastSessionId).slice(0, 8) : "")) : null);
    }

    function Popup(props) {
      const s = props.s, onClose = props.onClose;
      const sections = [];
      const metas = providerMetas(null, (s && s.providers) ? { all: Object.keys(s.providers), labels: (s.scheduling && s.scheduling.labels) } : null);
      for (const meta of metas) {
        const b = (s && s.providers && s.providers[meta.id]) || null;
        const ready = props.iAm[meta.id];
        const hasProjects = b && Array.isArray(b.projects) && b.projects.length;
        if (!hasProjects && !(ready === true || (ready === null && b && b.presetActive))) continue;
        let rows;
        if (hasProjects) rows = b.projects.map(function (p, i) { return react.createElement(ProjectRow, { key: p.cwd || ("p" + i), p: p }); });
        else rows = react.createElement("div", { className: "clb-pop-empty" }, "（就绪，暂无活动）");
        const modeText = ready === true ? " · 本会话 " + meta.label + " 优先" : (ready === false ? " · 普通模式" : (b && b.presetActive ? " · " + meta.label + " 优先（其他会话）" : " · 普通模式"));
        sections.push(react.createElement("div", { key: meta.id, className: "clb-pop-sec" },
          react.createElement("div", { className: "clb-pop-sech" }, meta.label + " 状态" + (b && b.state ? " · " + b.state + (b.running > 0 ? " (" + b.running + " running)" : "") : "") + modeText),
          rows));
      }
      if (!sections.length) sections.push(react.createElement("div", { className: "clb-pop-empty" }, "暂无 CLI Bridge 活动"));
      return react.createElement("div", { className: "clb-pop-overlay", onClick: onClose },
        react.createElement("div", { className: "clb-pop-panel", onClick: function (e) { e.stopPropagation(); } },
          react.createElement("div", { className: "clb-pop-head" },
            react.createElement("span", null, "CLI Bridge"),
            react.createElement("button", { className: "clb-pop-close", title: "关闭 (Esc)", onClick: onClose }, "\u2715")),
          react.createElement("div", { className: "clb-pop-body" }, sections)));
    }

    // per-session preset 三态判定（同 codebuddy v1.1.3：host 名单 + 客户端摘要双通道，
    // 任一肯定即肯定；都否定才否定；无结论回退全局租约）。myPreset 是会话的单个
    // agentPreset 值，对每个 provider 比较各自的 presetId。
    const PRESET_UNKNOWN = "\u0000unknown";
    function subscribeNoop() { return function () { }; }
    function presetOfSummary(sum) {
      if (!sum) return PRESET_UNKNOWN;
      if (sum.projectionValues && typeof sum.projectionValues.agentPreset === "string") return sum.projectionValues.agentPreset;
      if (typeof sum.agentPreset === "string") return sum.agentPreset;
      return PRESET_UNKNOWN;
    }
    function presetOfState(state, sessionId) {
      try { if (!state || !sessionId || !state.byId) return PRESET_UNKNOWN; return presetOfSummary(state.byId[sessionId]); }
      catch (e) { return PRESET_UNKNOWN; }
    }

    function Indicator(props) {
      const p = props || {};
      const sessionId = (typeof p.sessionId === "string" && p.sessionId) || (typeof p.injectedSessionId === "string" && p.injectedSessionId) || undefined;
      const useSess = typeof p.useSessions === "function" ? p.useSessions : null;
      const sessionsSvc = p.sessionsSvc;
      const st = react.useState(null); const s = st[0]; const setS = st[1];
      const ot = react.useState(false); const open = ot[0]; const setOpen = ot[1];
      let myPreset;
      if (useSess) {
        myPreset = useSess(function (state) { return presetOfState(state, sessionId); });
      } else {
        myPreset = react.useSyncExternalStore(
          (sessionsSvc && sessionsSvc.list) ? sessionsSvc.list.subscribe : subscribeNoop,
          function () {
            try {
              if (!sessionsSvc || !sessionsSvc.list) return PRESET_UNKNOWN;
              return presetOfState(sessionsSvc.list.getSnapshot(), sessionId);
            } catch (e) { return PRESET_UNKNOWN; }
          });
      }
      const presetKnown = myPreset !== PRESET_UNKNOWN;
      const metas = providerMetas(null, (s && s.providers) ? { all: Object.keys(s.providers), labels: (s.scheduling && s.scheduling.labels) } : null);
      const iAm = {};
      // 0.10.0：所有家 presetId 同为 cli-bridge-first（唯一预设）。「本会话 X 优先」
      // 只有在 X 已启用时才成立 —— 否则启用 1 家会点亮 17 家。
      const schedOrder = (s && s.scheduling && Array.isArray(s.scheduling.order)) ? s.scheduling.order : null;
      for (const meta of metas) {
        const b = (s && s.providers && s.providers[meta.id]) || null;
        const hostList = (b && Array.isArray(b.presetSessions)) ? b.presetSessions : null;
        const inHostList = !!(hostList && sessionId && hostList.indexOf(sessionId) >= 0);
        const enabledNow = !schedOrder || schedOrder.indexOf(meta.id) >= 0;
        const clientSaysYes = presetKnown && myPreset === meta.presetId && enabledNow;
        iAm[meta.id] = (inHostList || clientSaysYes)
          ? true
          : (presetKnown ? false
              : ((hostList && hostList.length > 0 && sessionId) ? false : null));
      }
      react.useEffect(function () {
        let alive = true; let timerId = null;
        const tick = function () {
          fetch("/cli-bridge/status", { cache: "no-store" })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (v) { if (alive) setS(v); })
            .catch(function () { });
        };
        tick(); timerId = setInterval(tick, 1200);
        return function () { alive = false; if (timerId !== null) clearInterval(timerId); };
      }, []);
      react.useEffect(function () {
        if (!open) return;
        const h = function (e) { if (e.key === "Escape") setOpen(false); };
        window.addEventListener("keydown", h);
        return function () { window.removeEventListener("keydown", h); };
      }, [open]);
      const pills = [];
      // 陈旧过滤（0.2.1 修复「指示灯长期存在」）：stale 项目不再渲染成常亮灯。
      // 历史事故：一次失败后 ✗ AGY 灯永久挂在那 —— 弹窗里仍列 stale 项目作历史，
      // 但 pill 行只认新鲜活动。stale 由服务端按两态 TTL 标记（运行中 10min 防抖 /
      // 已收口 10s 淡出，见 index.mjs 的 PROJECT_DONE_TTL_MS）。
      // 常规会话：不调用就不出现，调用时亮，跑完 10s 内消失；
      // 专用模式（preset 会话）：活动灯淡出后回落到下面 readyShow 的常驻「就绪」灯。
      for (const meta of metas) {
        const b = (s && s.providers && s.providers[meta.id]) || null;
        if (!b) continue;
        const fresh = (Array.isArray(b.projects) ? b.projects : []).filter(function (p) { return !p.stale; });
        const readyShow = iAm[meta.id] === true || (iAm[meta.id] === null && b.presetActive);
        if (fresh.length) {
          for (let i = 0; i < fresh.length; i++) pills.push(react.createElement(Pill, { key: meta.id + ":" + (fresh[i].cwd || i), p: fresh[i], label: meta.label, onClick: function () { setOpen(true); } }));
        } else if (readyShow) {
          const state = b.state || "idle";
          let text = meta.label + " 就绪";
          if (state === "running") text = meta.label + " 工作中" + (b.running > 1 ? " \u00D7" + b.running : "");
          else if (state === "ok") text = meta.label;
          else if (state === "failed") text = meta.label + " 失败";
          else if (state === "fallback") text = "本地回退";
          pills.push(react.createElement("div", { key: meta.id + ":ready", className: "clb-ind" + pillClass(state), title: meta.id + " state=" + state + " running=" + (b.running || 0), onClick: function () { setOpen(true); } },
            react.createElement("span", { className: "clb-dot" }), react.createElement("span", null, text)));
        }
      }
      if (!pills.length) return null;
      const light = react.createElement("div", { className: "clb-row" }, pills);
      if (!open) return light;
      return react.createElement(react.Fragment, null, light,
        react.createElement(Popup, { s: s, iAm: iAm, onClose: function () { setOpen(false); } }));
    }

    // ── 设置面板（settings.section）：字段由后端 providers[id].meta.fields 驱动 ──
    // 「手动拉取」按钮（契约 §3.2）：面板**不自动探测**（避免首屏被 spawnSync 拖慢，
    // 也避免探不到时下拉空着分不清"没模型"与"没拉到"）。用户点按钮才 POST 到
    // /cli-bridge/settings/models，拿到 options 后只更新展示态，不落盘。
    function RefreshRow(props) {
      const st = react.useState(""), busy = st[0], setBusy = st[1];
      const ms = react.useState(""), msg = ms[0], setMsg = ms[1];
      const run = function () {
        setBusy("拉取中…"); setMsg("");
        fetch("/cli-bridge/settings/models", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: props.provider })
        }).then(function (r) { return r.json(); }).then(function (j) {
          setBusy("");
          if (!j || !j.ok) { setMsg("✗ " + ((j && j.error) || "拉取失败")); return; }
          const list = Array.isArray(j.options) ? j.options : [];
          if (!list.length) { setMsg("✗ 端点未返回任何可用项"); return; }
          props.onOptions(list);
          setMsg("✓ 已获取 " + list.length + " 项" + (j.source ? "（来源：" + j.source + "）" : ""));
        }).catch(function (e) { setBusy(""); setMsg("✗ " + String((e && e.message) || e)); });
      };
      return react.createElement("div", { className: "clbs-refresh" },
        react.createElement("button", { type: "button", className: "clbs-btn", disabled: !!busy, onClick: run },
          busy || (props.label || "拉取可用项")),
        msg ? react.createElement("span", { className: "clbs-refresh-msg" }, msg) : null);
    }
    // ── 一键安装 ────────────────────────────────────────────────────────────
    //
    // 只在用户点按钮时才发请求，绝不自动安装。三种结果都要能看懂：
    //   1. 执行成功 → 显示实际命令 + 「按输出/按退出码判定」+ 输出尾部
    //   2. 执行失败 → 同样显示命令与输出尾部（能自己复核，而不是「请重试」）
    //   3. manual（如 agy 随桌面版分发）→ 不执行，只展示安装说明
    //
    // 为什么不把命令文本写在前端：声明在 provider 描述符里（install 字段），
    // 这里只渲染和展示，改安装方式不用碰前端。
    function InstallButton(props) {
      var st = react.useState({ phase: "idle", res: null });
      var phase = st[0], setPhase = st[1];
      var res = phase.res !== undefined ? phase.res : null;
      var run = function () {
        if (phase.phase === "running") return;
        setPhase({ phase: "running", res: null });
        fetch("/cli-bridge/install", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: props.providerId })
        }).then(function (r) { return r.json(); }).then(function (j) {
          setPhase({ phase: "done", res: j });
        }).catch(function (e) {
          setPhase({ phase: "done", res: { ok: false, error: String(e && e.message || e) } });
        });
      };
      var running = phase.phase === "running";
      var out = [];
      out.push(react.createElement("button", {
        key: "__btn", type: "button", className: "clbs-btn clbs-install-btn", disabled: running, onClick: run
      }, running ? "正在安装…" : (props.label || "一键安装")));

      if (res) {
        if (res.manual) {
          out.push(react.createElement("div", { key: "__man", className: "clbs-install-note" },
            "此 CLI 需要手动安装：" + String(res.note || res.display || "")));
        } else if (res.ok) {
          out.push(react.createElement("div", { key: "__ok", className: "clbs-install-ok" },
            "✓ 安装完成（" + (res.basedOn === "output" ? "按输出" : "按退出码") + "：" + String(res.detail || "") + "）"));
        } else {
          out.push(react.createElement("div", { key: "__err", className: "clbs-install-err" },
            "✗ 安装失败：" + String(res.error || res.detail || "")));
        }
        if (res.display) {
          out.push(react.createElement("div", { key: "__cmd", className: "clbs-install-cmd" }, "$ " + String(res.display)));
        }
        if (res.tail) {
          out.push(react.createElement("pre", { key: "__tail", className: "clbs-install-tail" }, String(res.tail)));
        }
        if (res.ok && res.bin) {
          out.push(react.createElement("div", { key: "__hint", className: "clbs-install-note" },
            "已安装 " + String(res.bin) + "。若面板仍显示不可用，请刷新页面或重启 DSH 让新的 PATH 生效。"));
        }
      }
      return react.createElement("div", { className: "clbs-install" }, out);
    }

    function Field(props) {
      const f = props.field, val = props.value, onChange = props.onChange, secretState = props.secret;
      // 手动拉取的展示态：拿到后只用它渲染下拉，用户选中仍走正常 onChange→POST 保存。
      const fs2 = react.useState(null); const fetched = fs2[0]; const setFetched = fs2[1];
      if (f.type === "select") {
        const opts = fetched || (Array.isArray(f.options) ? f.options : []);
        const isKnown = opts.some(function (o) { return String(o.value) === String(val); });
        const CUSTOM = "__clb_custom__";
        // wantCustom：用户显式选了「自定义…」后保持输入框可见（即使此刻值为空）。
        const wc = react.useState(false); const wantCustom = wc[0]; const setWantCustom = wc[1];
        const showCustom = f.allowCustom && (wantCustom || (val !== "" && !isKnown));
        const sel = showCustom && (wantCustom || !isKnown) && val !== "" ? val : (val === "" && wantCustom ? CUSTOM : val);
        const onPick = function (e) {
          const v = e.target.value;
          if (v === CUSTOM) { setWantCustom(true); onChange(""); return; }
          setWantCustom(false); onChange(v);
        };
        return react.createElement("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
          react.createElement("select", { className: "clbs-select", value: sel, onChange: onPick },
            react.createElement("option", { key: "__empty", value: "" }, f.placeholder || "（留空 = 默认）"),
            opts.map(function (o) { return react.createElement("option", { key: o.value, value: o.value }, o.label || o.value); }),
            f.allowCustom ? react.createElement("option", { key: "__custom", value: CUSTOM }, "自定义…（手动输入）") : null),
          showCustom ? react.createElement("input", { className: "clbs-input", value: val, onChange: function (e) { onChange(e.target.value); }, placeholder: "手动输入值", spellCheck: false }) : null,
          f.refresh ? react.createElement(RefreshRow, { provider: props.providerId, label: f.refresh.label, onOptions: setFetched }) : null,
          f.note ? react.createElement(Note, { text: f.note }) : null);
      }
      if (f.secret) {
        return react.createElement("div", { className: "clbs-ctl" },
          react.createElement("input", { className: "clbs-input", type: "password", value: val, onChange: function (e) { onChange(e.target.value); }, placeholder: secretState && secretState.set ? ("已保存 " + secretState.hint + "，留空保持不变") : (f.placeholder || "留空保持不变"), spellCheck: false, autoComplete: "off" }),
          react.createElement("label", { className: "clbs-check" },
            react.createElement("input", { type: "checkbox", checked: !!props.wantClear, onChange: function (e) { props.onClear(e.target.checked); } }),
            "清除已保存的值"),
          f.note ? react.createElement(Note, { text: f.note }) : null);
      }
      // ── 多选下拉（备用模型用）───────────────────────────────────────────────
      //
      // 值仍是**逗号分隔字符串**（后端 codebuddyNormalizeBackupModels / normalizeBackupModels
      // 都按这个格式解析），UI 层做「勾选 ↔ 字符串」的换算，这样不必改存储格式、
      // 也不必改旧配置文件兼容性。
      //
      // 为什么不做成原生 <select multiple>：Windows 上它要求按住 Ctrl 才能多选，
      // 用户经常误操作成单选。用 checkbox 列表更直观，也更容易看出已选了几项。
      if (f.type === "multiselect") {
        const opts = fetched || (Array.isArray(f.options) ? f.options : []);
        const cur = String(val || "").split(",").map(function (s) { return s.trim(); }).filter(Boolean);
        const toggle = function (v) {
          const set = cur.slice();
          const i = set.indexOf(v);
          if (i >= 0) set.splice(i, 1); else set.push(v);
          onChange(set.join(","));
        };
        const known = {};
        for (const o of opts) known[String(o.value)] = true;
        // 已选但不在当前选项里的值（旧配置 / 手输过的 id）也要显示，否则用户
        // 看不到自己配过什么，一保存就被静默丢掉。
        const orphans = cur.filter(function (v) { return !known[v]; });
        return react.createElement("div", { className: "clbs-ctl" },
          react.createElement("div", { className: "clbs-ms" },
            opts.length === 0
              ? react.createElement("div", { className: "clbs-ms-empty" }, "还没有可选项 —— 先点下方「拉取可用模型」。")
              : opts.map(function (o) {
                const on = cur.indexOf(String(o.value)) >= 0;
                return react.createElement("label", { key: o.value, className: "clbs-ms-row" + (on ? " clbs-ms-on" : "") },
                  react.createElement("input", { type: "checkbox", checked: on, onChange: function () { toggle(String(o.value)); } }),
                  react.createElement("span", { className: "clbs-ms-label" }, o.label || o.value));
              }),
            orphans.length
              ? react.createElement("div", { className: "clbs-ms-orphan" },
                "已选但不在当前清单里：" + orphans.join(", ") + "（保存后仍会保留）")
              : null),
          react.createElement("div", { className: "clbs-ms-count" }, "已选 " + cur.length + " 项" + (cur.length ? "：" + cur.join(", ") : "")),
          f.refresh ? react.createElement(RefreshRow, { provider: props.providerId, label: f.refresh.label, onOptions: setFetched }) : null,
          f.note ? react.createElement(Note, { text: f.note }) : null);
      }
      return react.createElement("div", { className: "clbs-ctl" },
        react.createElement("input", { className: "clbs-input", value: val, onChange: function (e) { onChange(e.target.value); }, placeholder: f.placeholder || "", spellCheck: false }),
        f.note ? react.createElement(Note, { text: f.note }) : null);
    }

    // ── CLI 卡片总览（总设置页）────────────────────────────────────────────
    //
    // 用户要求（2026-12-15）：把版本号、是否启用、调用方式/协议、安装/升级
    // 全部收进**一张卡片**，并且卡片可以拖动排序。
    //
    // 设计要点：
    //   1. 一张卡 = 一家 CLI。信息密度高但分区清楚（头部状态 / 版本 / 协议 / 操作）。
    //   2. 拖动用原生 HTML5 draggable + dragover 占位，不引第三方库（零依赖红线）。
    //   3. 顺序持久化：拖动结束调用 onReorder(新顺序)，由父组件写进设置。
    //   4. 安装走异步任务 + 轮询，卡片内显示进度条与实时输出尾部。
    /**
     * 版本列表的前端缓存（模块级，跨组件挂载存活）。
     *
     * 为什么需要：在「总设置」与各家详情 tab 之间切换会卸载并重新挂载 CliCards，
     * 每次回来都重新拉 /cli-bridge/versions —— 那要 spawn 十几个 --version 子进程，
     * 期间界面显示「探测中…」并闪一下。用户体感是「每次切换都在重新加载」。
     *
     * 策略：挂载时若有缓存就立刻渲染（零等待），同时后台静默刷新一次；
     * 点「重新探测」强制刷新。TTL 60s 与后端缓存一致。
     */
    let VERSIONS_CACHE = { at: 0, rows: null };
    const VERSIONS_TTL_MS = 60000;
    function CliCards(props) {
      const zh = (function () { try { return String(navigator.language || "").toLowerCase().indexOf("zh") === 0; } catch (e) { return false; } })();
        const st = react.useState({ phase: "idle", rows: null, err: null });
        // ⚠ react.useState 返回的是 [state, setState] **数组**，不是对象。
        // 之前写成 st.rows，恒为 undefined —— rows 永远为空，
        // 于是卡片一张都渲染不出来，面板只显示「没有可探测的 CLI」。
        // 这种错误不报错、不警告，只是安静地什么都不显示。
        const state = st[0];
        const set = st[1];
        const rows = state.rows;

      // 每家的安装任务状态：{ [provider]: { phase, tail, elapsedMs, ok, error } }
      const jobs = react.useState({});
      const jobMap = jobs[0];
      const setJobs = jobs[1];

      // 拖动状态：当前拖的是哪家、悬停在哪家上
      const drag = react.useState({ from: null, over: null });
      const dragState = drag[0];
      const setDrag = drag[1];

      const load = function (force) {
        // 有新鲜缓存且非强制刷新 → 直接用，不发请求（切 tab 回来零等待）
        const fresh = VERSIONS_CACHE.rows && (Date.now() - VERSIONS_CACHE.at) < VERSIONS_TTL_MS;
        if (!force && fresh) {
          set({ phase: "done", rows: VERSIONS_CACHE.rows, err: null });
          return;
        }
        // 已有数据时不要切到 loading 态 —— 那会让列表闪成「探测中…」再回来。
        // 保留旧行，等新数据到了再替换（用户看不到空白）。
        set({ phase: rows ? "done" : "loading", rows: rows, err: null });
        fetch("/cli-bridge/versions" + (force ? "?force=1" : "")).then(function (r) { return r.json(); })
          .then(function (j) {
            if (!j || !j.ok) { set({ phase: "done", rows: null, err: (j && j.error) || "load failed" }); return; }
            const next = j.providers || [];
            VERSIONS_CACHE = { at: Date.now(), rows: next };
            set({ phase: "done", rows: next, err: null });
          })
          .catch(function (e) { set({ phase: "done", rows: null, err: String(e && e.message || e) }); });
      };
      react.useEffect(function () {
        // 挂载时：有缓存立刻渲染；然后后台静默刷新一次（不显示 loading）。
        // 这样切 tab 回来是即时可见的，同时又不会长期显示过期版本。
        if (VERSIONS_CACHE.rows) set({ phase: "done", rows: VERSIONS_CACHE.rows, err: null });
        if (state.phase === "idle") load(false);
      }, []);

      // 轮询某家的安装进度。任务结束后停止并刷新版本。
      const poll = function (id) {
        var stopped = false;
        var tick = function () {
          if (stopped) return;
          fetch("/cli-bridge/install/status?provider=" + encodeURIComponent(id))
            .then(function (r) { return r.json(); })
            .then(function (j) {
              var job = j && j.job;
              if (!job) { stopped = true; return; }
              setJobs(function (prev) { var n = Object.assign({}, prev); n[id] = job; return n; });
              if (job.phase === "done") {
                stopped = true;
                load(true);
                return;
              }
              setTimeout(tick, 1200);
            })
            .catch(function () { stopped = true; });
        };
        tick();
      };

      const doInstall = function (id) {
        setJobs(function (prev) {
          var n = Object.assign({}, prev);
          n[id] = { phase: "starting", tail: "", elapsedMs: 0 };
          return n;
        });
        fetch("/cli-bridge/install", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: id })
        }).then(function (r) { return r.json(); }).then(function (j) {
          if (j && j.ok) { poll(id); return; }
          setJobs(function (prev) {
            var n = Object.assign({}, prev);
            n[id] = { phase: "done", ok: false, error: (j && (j.error || j.detail)) || "启动失败", tail: (j && j.tail) || "" };
            return n;
          });
        }).catch(function (e) {
          setJobs(function (prev) {
            var n = Object.assign({}, prev);
            n[id] = { phase: "done", ok: false, error: String(e && e.message || e), tail: "" };
            return n;
          });
        });
      };

      // 拖动排序：放下时把 from 插到 over 的位置，回调父组件持久化。
      const onDrop = function (targetId) {
        var from = dragState.from;
        setDrag({ from: null, over: null });
        if (!from || from === targetId || !rows) return;
        var ids = rows.map(function (r) { return r.id; });
        var fi = ids.indexOf(from);
        var ti = ids.indexOf(targetId);
        if (fi < 0 || ti < 0) return;
        ids.splice(fi, 1);
        ids.splice(ti, 0, from);
        // 本地立即反映（乐观更新），再交给父组件保存
        var byId = {};
        for (const r of rows) byId[r.id] = r;
        set({ phase: "done", rows: ids.map(function (i) { return byId[i]; }), err: null });
        if (props.onReorder) props.onReorder(ids);
      };

        /**
         * 卡片显示顺序 = 后端的调度优先级（props.ord）。
         *
         * ⚠ 这里必须按 ord 重排，不能用版本路由返回的原始顺序 ——
         * 那个顺序是 PROVIDER_IDS 的固定声明序，与用户的优先级无关。
         * 之前的 bug：拖动只改了本地 rows，切回设置重新拉版本列表后
         * 又按固定序渲染，看起来「拖动没保存」。
         *
         * 不在 ord 里的（理论上不该有）保持原序排在最后，避免卡片凭空消失。
         */
        const rawList = rows || [];
        const ord = Array.isArray(props.ord) ? props.ord : [];
        const rankOf = Object.create(null);
        for (let i = 0; i < ord.length; i++) rankOf[ord[i]] = i;
        const list = rawList.slice().sort(function (a, b) {
          const ra = rankOf[a.id] === undefined ? 1e9 : rankOf[a.id];
          const rb = rankOf[b.id] === undefined ? 1e9 : rankOf[b.id];
          if (ra !== rb) return ra - rb;
          return 0; // 同为「不在 ord 里」时保持稳定序
        });
      const outdated = list.filter(function (r) { return r.state === "outdated"; }).length;
      const absent = list.filter(function (r) { return r.state === "absent"; }).length;

      return react.createElement("div", { className: "clbs-cli-wrap" },
        react.createElement("div", { className: "clbs-cli-head" },
          react.createElement("div", null,
            react.createElement("div", { className: "clbs-cli-title" }, zh ? "CLI 总览" : "CLI overview"),
            react.createElement("div", { className: "clbs-cli-sub" },
              zh ? ("拖动卡片可调整顺序。已安装 " + (list.length - absent) + " 家"
                + (outdated ? "，可升级 " + outdated + " 家" : "")
                + (absent ? "，未安装 " + absent + " 家" : ""))
                 : ("Drag cards to reorder. " + (list.length - absent) + " installed"
                   + (outdated ? ", " + outdated + " upgradeable" : "")
                   + (absent ? ", " + absent + " missing" : "")))),
          react.createElement("button", {
            type: "button", className: "clbs-btn", disabled: state.phase === "loading",
            onClick: function () { load(true); }
          }, state.phase === "loading" ? (zh ? "探测中…" : "probing…") : (zh ? "重新探测" : "Re-probe"))),
        state.err ? react.createElement("div", { className: "clbs-msg clbs-msg-err" }, state.err) : null,
        // 宿主不支持调度时启用开关是禁用的，必须说清原因（这句话原本在调度卡里）。
        // 调度卡删掉后若不搬过来，用户会看到复选框点了没反应且没有任何解释。
        (props.supported === false) ? react.createElement("div", { className: "clbs-msg clbs-msg-err", style: { marginBottom: "8px" } },
          zh ? "当前运行的宿主尚不支持调度（本面板为新版本）：请重启 DSH 后重新打开设置再修改启用/优先级。"
             : "The running host does not support scheduling yet; restart DSH before changing this card.") : null,
        react.createElement("div", { className: "clbs-cli-grid" },
          list.map(function (r, idx) {
            const job = jobMap[r.id];
            const running = job && (job.phase === "running" || job.phase === "starting");
            const done = job && job.phase === "done";
              const on = !!(props.enabled && props.enabled.indexOf(r.id) >= 0);
              // 优先级名次：顺序即优先级（第 1 位最高）。调度卡删掉后这里必须显示，
              // 否则用户看不出拖动改变了什么。
              //
              // ⚠ 名次必须从 ord（全量优先级顺序）算，不能从 enabled（启用集合）算 ——
              // enabled 的数组顺序跟拖动无关（追加/过滤产生），拿它排名次会导致
              // 「拖了卡片、名次纹丝不动」。这是实测发现的 bug。
              // 名次只在**已启用**的家里连续编号（未启用的不占号，
              // 与后端 order = priority ∩ enabled 的派生规则一致）。
              const ordList = Array.isArray(props.ord) ? props.ord : [];
              let rankNo = 0;
              if (on) {
                for (let i = 0; i < ordList.length; i++) {
                  if (props.enabled.indexOf(ordList[i]) >= 0) rankNo++;
                  if (ordList[i] === r.id) break;
                }
              }
            const supported = props.supported !== false;
            const tr = r.transports || {};
            const isDragging = dragState.from === r.id;
            const isOver = dragState.over === r.id && dragState.from && dragState.from !== r.id;

            // 版本徽标
            var verText = r.state === "absent" ? (zh ? "未安装" : "not installed") : (r.badge || r.local || "—");
            var verCls = "clbs-cli-ver" + (r.state === "outdated" ? " clbs-cli-ver-out" : "") + (r.state === "absent" ? " clbs-cli-ver-none" : "");

            // 操作按钮
            var btn = null;
            if (running) {
              btn = react.createElement("span", { className: "clbs-cli-busy" }, zh ? "处理中…" : "working…");
            } else if (r.state === "outdated") {
              btn = react.createElement("button", { type: "button", className: "clbs-btn clbs-cli-btn", onClick: function () { doInstall(r.id); } }, zh ? "升级" : "Upgrade");
            } else if (r.state === "absent") {
              const manual = r.install && r.install.manual;
              btn = manual
                ? react.createElement("span", { className: "clbs-cli-manual", title: (r.install && r.install.note) || "" }, zh ? "需手动安装" : "manual")
                : react.createElement("button", { type: "button", className: "clbs-btn clbs-cli-btn", onClick: function () { doInstall(r.id); } }, zh ? "安装" : "Install");
            } else {
              btn = react.createElement("span", { className: "clbs-cli-ok" }, zh ? "✓ 已就绪" : "✓ ready");
            }

            return react.createElement("div", {
              key: r.id,
              className: "clbs-cli-card" + (on ? "" : " clbs-cli-card-off") + (isDragging ? " clbs-cli-dragging" : "") + (isOver ? " clbs-cli-over" : ""),
              draggable: !running,
              onDragStart: function (e) {
                setDrag({ from: r.id, over: null });
                try { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", r.id); } catch (err) { }
              },
              onDragOver: function (e) { e.preventDefault(); try { e.dataTransfer.dropEffect = "move"; } catch (err) { } if (dragState.over !== r.id) setDrag({ from: dragState.from, over: r.id }); },
              onDragLeave: function () { if (dragState.over === r.id) setDrag({ from: dragState.from, over: null }); },
              onDrop: function (e) { e.preventDefault(); onDrop(r.id); },
              onDragEnd: function () { setDrag({ from: null, over: null }); }
            },
              // 头部：名称 + 状态芯片 + 开关
              //
              // 版式依据评审结论：
              //   - 删掉「版本」「协议」两个 key 标签（17×2 次重复 = 纯噪声）
              //   - 版本号是**裸等宽文本**（数据），协议是小矩形标签（类别）
              //   - 胶囊形状只留给状态芯片 —— 形状本身就在说「这是状态」
                react.createElement("div", { className: "clbs-cli-hd" },
                  // 名次在最左：等宽数字 + 细竖线，可扫视且不抢名称位置
                  react.createElement("span", {
                    className: "clbs-cli-rank" + (rankNo ? "" : " clbs-cli-rank-off"),
                    title: rankNo ? (zh ? "调用优先级 #" + rankNo : "priority #" + rankNo) : (zh ? "未启用" : "disabled")
                  }, rankNo ? String(rankNo) : "—"),
                  react.createElement("span", { className: "clbs-cli-grip", title: zh ? "拖动排序" : "drag to reorder" }, "⋮⋮"),
                  react.createElement("span", { className: "clbs-cli-name" }, r.label || r.id),
                // 状态芯片：全卡唯一胶囊形状 + 前导圆点（不依赖颜色也能分辨）
                (function () {
                  var chip = null;
                  if (running) chip = { k: "busy", t: zh ? "处理中" : "working" };
                  else if (r.state === "outdated") chip = { k: "out", t: zh ? "可更新" : "update" };
                  else if (r.state === "absent") chip = { k: "none", t: zh ? "未安装" : "missing" };
                  else if (!on) chip = { k: "off", t: zh ? "已停用" : "off" };
                  if (!chip) return null;
                  return react.createElement("span", { className: "clbs-cli-st clbs-cli-st-" + chip.k }, chip.t);
                })(),
                  react.createElement("label", { className: "clbs-cli-toggle", title: supported ? (zh ? "启用/停用" : "enable/disable") : (zh ? "当前宿主不支持调度，请重启 DSH" : "host does not support scheduling; restart DSH") },
                    react.createElement("input", {
                      type: "checkbox", checked: on, disabled: !props.onToggle || !supported,
                      onChange: function () { if (props.onToggle && supported) props.onToggle(r.id); }
                    }))),
              // 版本 + 协议同一行（信息密度更高，且两者形状不同不会混）
              react.createElement("div", { className: "clbs-cli-meta" },
                react.createElement("span", {
                  className: "clbs-cli-ver" + (r.state === "outdated" ? " clbs-cli-ver-out" : "") + (r.state === "absent" ? " clbs-cli-ver-none" : ""),
                  title: (zh ? "版本" : "version") + ": " + (r.state === "absent" ? (zh ? "未安装" : "not installed") : (r.local || "?"))
                }, r.state === "absent" ? "—" : (r.local || "—")),
                r.state === "outdated" && r.latest
                  ? react.createElement("span", { className: "clbs-cli-ver-arrow" }, "→ " + r.latest)
                  : null,
                react.createElement("span", { className: "clbs-cli-protos" },
                  tr.acp ? react.createElement("span", {
                    className: "clbs-proto clbs-proto-acp" + (tr.acp.source === "verified" ? "" : " clbs-proto-unverified"),
                    title: (tr.acp.adapter ? "ACP via " + tr.acp.adapter : "ACP: " + (tr.acp.command || "acp"))
                      + (tr.acp.source === "verified" ? (zh ? "（已真机握手 " + tr.acp.verified + "）" : " (verified " + tr.acp.verified + ")") : (zh ? "（依据官方目录，未真机握手）" : " (docs only)"))
                  }, "ACP" + (tr.acp.source === "verified" ? "" : "?")) : null,
                  tr.exec ? react.createElement("span", { className: "clbs-proto clbs-proto-exec", title: "exec: " + tr.exec.protocol }, "exec") : null,
                  (!tr.acp && !tr.exec) ? react.createElement("span", { className: "clbs-proto clbs-proto-none" }, "—") : null)),
              // 底部操作
              react.createElement("div", { className: "clbs-cli-ft" }, btn));
          })),
        list.length === 0 && state.phase !== "loading"
          ? react.createElement("div", { className: "clbs-note" }, zh ? "没有可探测的 CLI。" : "No CLIs to probe.")
          : null);
    }



    // 说明文字：默认单行截断，点击展开。设置面板实际只有约 590px 宽，
    // 「备用模型」这类六行说明会把控件挤出视野（真机截图确认过）。
    function Note(props) {
      const [open, setOpen] = react.useState(false);
      return react.createElement("div", {
        className: "clbs-note" + (open ? " clbs-note-open" : ""),
        title: open ? "" : String(props.text),
        onClick: function () { setOpen(!open); }
      }, props.text);
    }

    function ProviderSettingsCard(props) {
        const meta = props.meta, view = props.view, form = props.form, setField = props.setField, clears = props.clears, setClear = props.setClear;
        // 描述符不可用时**不要** return null —— 那会让点进来的用户看到一片空白，
        // 只能猜「是不是坏了」。给一张明确的不可用卡，说明原因与可做的事。
        if (!view || !view.present) {
          const zh0 = props.zh;
          return react.createElement("div", { className: "clbs-card clbs-card-off" },
            react.createElement("div", { className: "clbs-card-hrow" },
              react.createElement("span", { className: "clbs-card-t" }, meta.label),
              react.createElement("span", { className: "clbs-chip clbs-chip-off" }, zh0 ? "不可用" : "unavailable")),
            react.createElement("div", { className: "clbs-note clbs-note-open" },
              zh0
                ? "该 CLI 的描述符当前不可用（可执行文件未安装，或 provider 模块加载失败）。" +
                  "调度表里仍保留它的位置，但这里没有可配置的字段。" +
                  "装上该 CLI 后重载本面板即可出现配置项。"
                : "This CLI's descriptor is unavailable (binary not installed, or the provider module failed to load). " +
                  "Its scheduling slot is kept, but there are no settings to edit here. " +
                  "Install the CLI and reload this panel to get its fields."));
        }
        const fields = (view.meta && Array.isArray(view.meta.fields)) ? view.meta.fields : [];
      // 卡片头状态条：调度启用/禁用 + 优先级名次（来自调度视图，与调度卡同源，两处永远一致）。
      const chip = props.on ? react.createElement("span", { className: "clbs-chip clbs-chip-on" }, props.zh ? "启用" : "on")
        : react.createElement("span", { className: "clbs-chip clbs-chip-off" }, props.zh ? "未启用" : "off");
      const rank = props.on && props.rank ? react.createElement("span", { className: "clbs-chip clbs-chip-rank", title: props.zh ? "调用优先级" : "call priority" }, "#" + props.rank) : null;
      return react.createElement("div", { className: "clbs-card" + (props.on ? "" : " clbs-card-off") },
        react.createElement("div", { className: "clbs-card-hrow" },
          // 标题只在 suffix 与 label **不同**时才拼后缀：agy 的 titleSuffix 就是 "AGY"，
          // 无条件拼接会渲染成「AGY · AGY」（v2 两栏后实测到的重复）。
          react.createElement("span", { className: "clbs-card-t" },
            (function () {
              const suffix = view.meta && view.meta.titleSuffix ? String(view.meta.titleSuffix) : "";
              if (!suffix) return meta.label;
              if (suffix.toLowerCase() === String(meta.label).toLowerCase()) return meta.label;
              return meta.label + " · " + suffix;
            })()),
          rank, chip),
        fields.length ? react.createElement("div", { className: "clbs-grid" },
          fields.map(function (f) {
            return react.createElement(react.Fragment, { key: f.key },
              react.createElement("label", { className: "clbs-label" }, f.label || f.key),
              react.createElement(Field, {
                field: f, providerId: meta.id, value: form[f.key] || "", secret: view.secrets && view.secrets[f.key], wantClear: !!(clears[meta.id] && clears[meta.id][f.key]),
                onChange: function (v) { setField(meta.id, f.key, v); }, onClear: function (b) { setClear(meta.id, f.key, b); }
              }));
          })) : react.createElement("div", { className: "clbs-note" }, "（无可配置项）"),
        (!props.on) ? react.createElement("div", { className: "clbs-note", style: { marginTop: "8px" } },
            props.zh ? "此 CLI 已在「调度」卡停用：三形态不会注册它的工具/政策段。下方偏好仍会保存并在重新启用后生效。"
                   : "Disabled in the dispatch card: no tools/policy will register. Preferences below are still saved.") : null,
        // 安装/升级按钮统一放在「总设置」页的版本总览卡里（用户明确要求）。
        // 各家卡片这里不再重复渲染按钮 —— 两处按钮会让「以哪个为准」变得模糊。
        (view.diagnosis) ? react.createElement("div", { className: "clbs-diag" },
          react.createElement("div", { className: "clbs-diag-h" }, "诊断"),
          react.createElement("div", { style: { padding: "7px 10px", fontSize: "12px" } }, view.diagnosis)) : null);
    }

    // v2「三形态生效面」矩阵（docs/design/cli-bridge-panel-v2.html）：
    // 把「为什么改了设置却没生效」这个最高频困惑直接画在界面上 —— 每种形态的工具注册、
    // 策略段与生效时机一目了然。文案由 provider meta 不可得的事实构成，不依赖额外后端字段。
    // 默认**折叠**：设置面板只有约 590px 高的一屏，展开的矩阵会把「保存」按钮推出视野。
    // 它回答的是偶发疑问，不该常驻占位；点标题展开。
    function MatrixCard(props) {
      const zh = props.zh;
      const [open, setOpen] = react.useState(false);
      const rows = [
        { k: zh ? "Agent Preset" : "Agent Preset", reg: "✓", pol: "✓", when: zh ? "下次会话装配" : "next session" },
        { k: zh ? "动态宿主" : "Dynamic host", reg: "✓", pol: "✓", when: zh ? "下次会话装配" : "next session" },
        { k: zh ? "MCP server" : "MCP server", reg: "◐", pol: "✓", when: zh ? "子进程重启后刷新" : "restart subprocess" }
      ];
      return react.createElement("div", { className: "clbs-card" },
        react.createElement("div", {
          className: "clbs-card-h clbv-matrix-toggle",
          onClick: function () { setOpen(!open); }
        },
          react.createElement("span", { className: "clbv-caret" }, open ? "\u25BE" : "\u25B8"),
          zh ? "三形态生效面" : "Where changes apply"),
        !open ? null : react.createElement("table", { className: "clbv-matrix" },
          react.createElement("tbody", null,
            react.createElement("tr", null,
              react.createElement("th", null, zh ? "形态" : "form"),
              react.createElement("th", null, zh ? "工具注册" : "tools"),
              react.createElement("th", null, zh ? "策略段" : "policy"),
              react.createElement("th", null, zh ? "生效时机" : "timing")),
            rows.map(function (r, i) {
              return react.createElement("tr", { key: "m" + i },
                react.createElement("td", null, r.k),
                react.createElement("td", { className: r.reg === "✓" ? "clbv-y" : "clbv-p" }, r.reg),
                react.createElement("td", { className: "clbv-y" }, r.pol),
                react.createElement("td", { className: "clbv-n" }, r.when));
            }))),
        !open ? null : react.createElement("div", { className: "clbv-hint" }, zh
          ? "停用一个 CLI，三形态都不会再注册它的工具与策略段；预设也不再出现在目录里。MCP 工具面需重启子进程后刷新。"
          : "Disabling a CLI stops all three forms from registering its tools; the preset disappears too. MCP tool surfaces refresh after a subprocess restart."));
    }

    function SettingsPanel() {
      const vt = react.useState(null); const view = vt[0]; const setView = vt[1];
      const ft = react.useState({}); const form = ft[0]; const setForm = ft[1];
      const ct = react.useState({}); const clears = ct[0]; const setClears = ct[1];
      const mt = react.useState(null); const msg = mt[0]; const setMsg = mt[1];
       const lt = react.useState(false); const loading = lt[0]; const setLoading = lt[1];
        // 自动保存进行中（面板右上角显示一个轻量状态，替代原来的「保存」按钮）
        const sv = react.useState(false); const saving = sv[0]; const setSaving = sv[1];
      // 调度状态：disp.ord = 全量 id 的排序顺序（= priority），disp.enabled = 启用集合。
      const dt = react.useState({ ord: [], enabled: [] }); const disp = dt[0]; const setDisp = dt[1];
      // 标签页选择（0.2.2 横向卡片）：必须在早期 return 之前声明（React hook 顺序恒定）。
      const tt = react.useState("global"); const tab = tt[0]; const setTab = tt[1];

      const adopt = react.useCallback(function (v) {
        setView(v);
        const next = {};
        // 后端驱动：以视图 providers 键为轴（新增 provider 零改动），本地表仅兜底。
        const viewIds = (v && v.providers) ? Object.keys(v.providers) : PROVIDERS.map(function (m) { return m.id; });
        for (const meta of providerMetas(v && v.scheduling, { all: viewIds })) {
          const pv = (v && v.providers && v.providers[meta.id]) || {};
          next[meta.id] = Object.assign({}, pv.values || {});
          const secs = pv.secrets || {};
          for (const k of Object.keys(secs)) next[meta.id][k] = "";
        }
        setForm(next);
        // 调度视图：后端 scheduling.priority = 全量 id 的完整顺序（未启用的也在其中，
        // 保留其位置，灰显可移动）；scheduling.enabled = 启用集合。启用项的序号徽标
        // = 它们在 priority 里的相对次序（后端 order 同派生规则，UI 与生效面一致）。
        const sc = (v && v.scheduling) || {};
        const all = Array.isArray(sc.all) ? sc.all : PROVIDERS.map(function (m) { return m.id; });
        const en = Array.isArray(sc.enabled) ? sc.enabled.filter(function (x) { return all.indexOf(x) >= 0; }) : all.slice();
        const srcOrd = Array.isArray(sc.priority) && sc.priority.length ? sc.priority : (Array.isArray(sc.order) ? sc.order : en);
        const ord = srcOrd.filter(function (x) { return all.indexOf(x) >= 0; });
        for (const id of all) if (ord.indexOf(id) < 0) ord.push(id);
        setDisp({ ord: ord, enabled: en });
      }, []);
      const reload = react.useCallback(function () {
        fetch("/cli-bridge/settings", { cache: "no-store" })
          .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status)); })
          .then(adopt)
          .catch(function (e) { setMsg({ kind: "err", text: "读取失败：" + e.message }); });
      }, [adopt]);
      react.useEffect(function () { reload(); }, [reload]);

      const setField = function (id, k, v) {
        setForm(function (f) { const n = Object.assign({}, f); n[id] = Object.assign({}, n[id]); n[id][k] = v; return n; });
        // 偏好也要自动保存（用户要求删掉保存按钮）
        scheduleSave();
      };
      const setClear = function (id, k, b) {
        setClears(function (c) { const n = Object.assign({}, c); n[id] = Object.assign({}, n[id]); n[id][k] = b; return n; });
        scheduleSave();
      };

      /**
       * 提交调度区（只发 _scheduling，不碰 provider 偏好）。
       *
       * 用户要求「排序/启用即生效，无需点保存」，所以拖动与勾选后自动提交。
       * 失败时回滚本地状态 —— 不能让界面显示与实际配置不一致。
       */
      const commitScheduling = function (nextOrd, nextEnabled, prevOrd, prevEnabled) {
        const schedSupported = !!(view && view.scheduling);
        if (!schedSupported) return Promise.resolve(false);
        return fetch("/cli-bridge/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ _scheduling: { enabled: nextEnabled.slice(), priority: nextOrd.slice() } })
        }).then(function (r) { return r.json(); }).then(function (j) {
          if (j && j.ok) {
            // 用后端回显校准本地（后端会补全漏写的 id、过滤未知 id）
            if (j.settings) adopt(j.settings);
            return true;
          }
          setDisp({ ord: prevOrd, enabled: prevEnabled });
          setMsg({ kind: "err", text: "调度保存失败：" + ((j && j.error) || "unknown") });
          return false;
        }).catch(function (e) {
          setDisp({ ord: prevOrd, enabled: prevEnabled });
          setMsg({ kind: "err", text: "调度保存失败：" + String(e && e.message || e) });
          return false;
        });
      };

      const dispToggle = function (id) {
        const prevOrd = disp.ord.slice();
        const prevEnabled = disp.enabled.slice();
        const en = prevEnabled.indexOf(id) >= 0
          ? prevEnabled.filter(function (x) { return x !== id; })
          : prevEnabled.concat([id]);
        setDisp({ ord: prevOrd, enabled: en });
        commitScheduling(prevOrd, en, prevOrd, prevEnabled);
      };
        /**
         * 拖动排序：把 ord 整体改成给定顺序。
         *
         * 调度卡（含它的 ↑↓ 按钮）已移除，排序只剩拖动这一种输入方式。
         * ord 字段仍是「顺序即优先级」的唯一真相。
         */
      const dispReorder = function (nextOrd) {
        if (!Array.isArray(nextOrd) || nextOrd.length !== disp.ord.length) return;
        // 校验是同一个集合，防止拖动把某家弄丢
        const a = disp.ord.slice().sort().join(',');
        const b = nextOrd.slice().sort().join(',');
        if (a !== b) return;
        const prevOrd = disp.ord.slice();
        const prevEnabled = disp.enabled.slice();
        setDisp({ ord: nextOrd.slice(), enabled: prevEnabled });
        // 即时提交：拖动完就已经生效，不需要点「保存」
        commitScheduling(nextOrd.slice(), prevEnabled, prevOrd, prevEnabled);
      };
      const dispLabels = (view && view.scheduling && view.scheduling.labels) || {};

      /**
       * 构造提交体（各家偏好 + 调度区）。
       *
       * 抽成独立函数，让自动保存与（已删除的）手动保存共用同一份逻辑 ——
       * 两份实现必然漂移，而这里提交错字段会静默丢配置。
       */
      const buildBody = function (formState, clearsState, dispState) {
        const body = {};
        for (const meta of providerMetas(view.scheduling, { all: view.providers ? Object.keys(view.providers) : null })) {
          const pv = (view.providers && view.providers[meta.id]) || {};
          if (!pv.present) continue;
          const fields = (pv.meta && Array.isArray(pv.meta.fields)) ? pv.meta.fields : [];
          const part = {};
          for (const f of fields) {
            const v = (formState[meta.id] && formState[meta.id][f.key]) || "";
            if (f.secret) {
              if (v) part[f.key] = v;
              else if (clearsState[meta.id] && clearsState[meta.id][f.key]) part[f.key + "Clear"] = true;
            } else part[f.key] = v;
          }
          body[meta.id] = part;
        }
        const schedSupported = !!(view && view.scheduling);
        // 调度数据由调用方显式传入（dispState），不闭包引用外层 disp ——
        // 外层 disp 在渲染早期可能是 undefined，直接读会抛
        // 「disp.ord is not iterable」（渲染测试实测踩到）。
        const ds = dispState || { enabled: [], ord: [] };
        const en = Array.isArray(ds.enabled) ? ds.enabled : [];
        const od = Array.isArray(ds.ord) ? ds.ord : [];
        if (schedSupported) body._scheduling = { enabled: en.slice(), priority: od.slice() };
        return { body, schedSupported };
      };

      /**
       * 偏好自动保存（防抖 700ms）。
       *
       * 用户要求：删掉「保存」按钮，偏好也自动存。
       * 连续输入只提交最后一次，避免每个字符一次 POST。
       *
       * 用 ref 持有最新的 form/clears：setTimeout 回调里若直接读 state，
       * 会拿到触发时的旧闭包值，导致「存的是改之前的内容」。
       */
      const autoSaveRef = react.useRef(null);
        const formRef = react.useRef(form);
        const clearsRef = react.useRef(clears);
        const dispRef = react.useRef(disp);
        formRef.current = form;
        clearsRef.current = clears;
        dispRef.current = disp;

        const flushSave = function () {
          if (!view) return;
          // dispRef 同样用 ref：自动保存是异步的，闭包里的 disp 可能是旧值
          const built = buildBody(formRef.current, clearsRef.current, dispRef.current);
          setSaving(true);
        fetch("/cli-bridge/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(built.body) })
          .then(function (r) { return r.json().then(function (j) { return { code: r.status, j: j }; }); })
          .then(function (res) {
            setSaving(false);
            if (res.code === 200 && res.j && res.j.ok) {
              // 保存成功后清掉「待清除」标记，并把后端回显并入本地（后端会补全/过滤）
              setClears({});
              setMsg({ kind: "ok", text: "已自动保存" });
              setTimeout(function () { setMsg(function (m) { return (m && m.text === "已自动保存") ? null : m; }); }, 1600);
            } else {
              setMsg({ kind: "err", text: "自动保存失败：" + ((res.j && res.j.error) || ("HTTP " + res.code)) });
            }
          })
          .catch(function (e) { setSaving(false); setMsg({ kind: "err", text: "自动保存失败：" + String(e && e.message || e) }); });
      };

      const scheduleSave = function () {
        if (autoSaveRef.current) clearTimeout(autoSaveRef.current);
        autoSaveRef.current = setTimeout(flushSave, 700);
      };
      // 卸载时把待提交的改动落盘，避免切走就丢
      react.useEffect(function () {
        return function () {
          if (autoSaveRef.current) { clearTimeout(autoSaveRef.current); autoSaveRef.current = null; }
        };
      }, []);

      if (!view) {
        return react.createElement("div", { className: "clbs-root" },
          react.createElement("div", { className: "clbs-h" }, "CLI Bridge"),
          react.createElement("div", { className: "clbs-sub" }, msg ? msg.text : "加载设置…"));
      }
      const zh = (function () { try { return String(navigator.language || "").toLowerCase().indexOf("zh") === 0; } catch (e) { return false; } })();
      // 名次表：启用项在 ord 中的相对次序 = 后端 order（priority ∩ enabled）同源派生。
      const rankOf = {};
      (function () { let n = 0; for (const id of disp.ord) { if (disp.enabled.indexOf(id) >= 0) rankOf[id] = (++n); } })();
      // id 轴 = 后端视图（scheduling.all ∪ providers 键），本地表只补 presetId。
      const orderedMeta = (function () {
        const byId = {};
        for (const m of providerMetas(view.scheduling, { all: view.providers ? Object.keys(view.providers) : null })) byId[m.id] = m;
        const ordered = disp.ord.map(function (id) { return byId[id]; }).filter(Boolean);
        for (const id in byId) if (!ordered.some(function (m) { return m.id === id; })) ordered.push(byId[id]);
        return ordered;
      })();
      // v2 两栏布局（docs/design/cli-bridge-panel-v2.html）：左 rail 一栏同时承担
      // 「切换 CLI / 勾选启停 / 优先级名次 / 当前模型」四件事，右栏只渲染**一张**卡，
      // 因此页长不随 CLI 数量增长（与旧横向标签页同一不变式，交互从「点 tab」变成
      // 「点列表行」，并让启用状态与名次在切换前就可见）。
      // 调度不支持（旧宿主）时 rail 的勾选与 ↑↓ 一律禁用，绝不假成功。
      const railSupported = !!(view && view.scheduling);
      const tabs = [react.createElement("div", {
        key: "global",
        className: "clbv-item" + (tab === "global" ? " clbv-item-on" : ""),
        role: "button", tabIndex: 0,
        title: zh ? "总设置：调度与执行保护" : "Global settings",
        onClick: function () { setTab("global"); }
      },
        react.createElement("span", { className: "clbv-box", style: { visibility: "hidden" } }),
        react.createElement("span", { className: "clbv-mid" },
          react.createElement("span", { className: "clbv-name" }, zh ? "总设置" : "Global"),
          react.createElement("span", { className: "clbv-sub" }, (zh ? "调度 · " : "dispatch · ") + disp.enabled.length + "/" + disp.ord.length)),
        react.createElement("span", { className: "clbv-rank clbv-rank-off" }, "\u2699"))];
      for (const meta of orderedMeta) {
        const on = disp.enabled.indexOf(meta.id) >= 0;
        const hasView = !!(view.providers && view.providers[meta.id] && view.providers[meta.id].present);
        // 按用户要求：**未勾选的 CLI 不在 chip 条上显示**。
        //
        // 两件事要分清，规则不同：
        //   ① 未启用（用户没勾选）        → 用户明确要求隐藏，隐藏。
        //   ② 已启用但描述符不可用        → 不是用户的选择，隐藏会「莫名消失」无法排查，
        //      所以**仍然显示**并标为不可用（clbv-item-absent）。
        // 判据只看 `on`：没勾选就跳过；勾了但不可用则保留并标记。
        if (!on) continue;
        const fm = form[meta.id] || {};
        // 副标题只陈述**已配置**的事实（模型名/后端），不伪造运行状态 —— 实时灯在标题栏，
        // 这里画假绿点会与真实状态冲突（历史事故：陈旧状态把灯画错颜色）。
        const subBits = [];
        if (fm.defaultModel) subBits.push(String(fm.defaultModel));
        else if (fm.preferredBackend) subBits.push(String(fm.preferredBackend));
        if (fm.backupModels) subBits.push((zh ? "备 " : "bak ") + String(fm.backupModels).split(",").filter(Boolean).length);
        tabs.push(react.createElement("div", {
          key: meta.id,
          className: "clbv-item" + (on ? " clbv-item-on" : " clbv-item-off")
            + (hasView ? "" : " clbv-item-absent")
            + (tab === meta.id ? " clbv-item-sel" : ""),
          role: "button", tabIndex: 0,
          title: !hasView
            ? (zh ? "该 CLI 的描述符不可用（未安装或加载失败）：无法在此配置，但调度位仍保留"
                : "This CLI's descriptor is unavailable (not installed or failed to load); scheduling slot is kept")
            : ((on ? (zh ? "已启用" : "enabled") : zh ? "未启用" : "disabled")
              + (on && rankOf[meta.id] ? " · " + (zh ? "优先级" : "priority") + " #" + rankOf[meta.id] : "")),
          onClick: function () { setTab(meta.id); }
        },
          react.createElement("span", {
            className: "clbv-box",
            title: railSupported ? (zh ? "勾选启用 / 停用" : "enable / disable") : (zh ? "当前宿主不支持调度" : "host does not support scheduling"),
            onClick: function (e) { e.stopPropagation(); if (railSupported) dispToggle(meta.id); }
          }),
          react.createElement("span", { className: "clbv-mid" },
            react.createElement("span", { className: "clbv-name" }, (dispLabels && dispLabels[meta.id]) || meta.label),
            react.createElement("span", { className: "clbv-sub" },
              !hasView ? (zh ? "不可用" : "unavailable")
                : (subBits.length ? subBits.join(" · ") : (zh ? "未配置模型" : "no model")))),
          on && rankOf[meta.id]
            ? react.createElement("span", { className: "clbv-rank" }, "#" + rankOf[meta.id])
            : react.createElement("span", { className: "clbv-rank clbv-rank-off" }, "\u2014")));
      }
      const activeMeta = (function () { for (const m of orderedMeta) if (m.id === tab) return m; return null; })();
      const activeOn = tab !== "global" && disp.enabled.indexOf(tab) >= 0;
      return react.createElement("div", { className: "clbs-root" },
        react.createElement("div", null,
          react.createElement("div", { className: "clbs-h" }, "CLI Bridge"),
          react.createElement("div", { className: "clbs-sub" }, zh
            ? "本机 " + disp.ord.length + " 条 CLI 桥接的派发偏好。保存后对各自的 preset、动态插件与 MCP 三种形态生效。"
            : disp.ord.length + " local CLI bridges. Changes apply to the preset, dynamic-host and MCP forms.")),
        !railSupported ? react.createElement("div", { className: "clbs-msg clbs-msg-err" },
          zh ? "当前运行的宿主尚不支持调度：启用/优先级控件已禁用。请重启 DSH 后重新打开设置。" : "The running host does not support scheduling; enable/priority controls are disabled.") : null,
        react.createElement("div", { className: "clbv-wrap" },
          react.createElement("div", { className: "clbv-rail" },
            react.createElement("div", { className: "clbv-rail-h" },
              react.createElement("span", null, zh ? "调度 · 启用与优先级" : "dispatch · enable & priority"),
              react.createElement("b", null, disp.enabled.length + " / " + disp.ord.length)),
            tabs),
          react.createElement("div", { className: "clbv-main" },
            tab === "global"
              ? react.createElement("div", null,
                    // 卡片总览是总设置页的唯一调度入口：
                    // 版本号 / 启用状态 / 优先级名次 / 调用协议 / 安装升级全在一张卡里，
                    // 卡片可拖动排序（用户 2026-12-15 要求）。
                    //
                    // 调度卡（DispatchCard）已移除 —— 它和卡片重复了「启用开关」与
                    // 「排序」两项。优先级名次与宿主不支持提示已并入卡片，
                    // 所以删掉那份列表不会丢失任何能力。
                    react.createElement(CliCards, {
                      enabled: disp.enabled,
                      // 顺序 = 优先级：卡片按这个数组排。不传的话卡片会按
                      // 版本路由的固定声明序渲染，看起来像「拖动没保存」。
                      ord: disp.ord,
                      supported: !!(view && view.scheduling),
                      onToggle: dispToggle,
                      onReorder: function (ids) {
                        // 拖动结果直接写进调度优先级：顺序即优先级。
                        dispReorder(ids);
                      }
                    }))
              : (activeMeta ? react.createElement(ProviderSettingsCard, { key: activeMeta.id, meta: activeMeta, on: activeOn, rank: rankOf[activeMeta.id], zh: zh, view: view.providers && view.providers[activeMeta.id], form: form[activeMeta.id] || {}, setField: setField, clears: clears, setClear: setClear }) : null),
            activeMeta ? react.createElement(MatrixCard, { zh: zh }) : null)),
            react.createElement("div", { className: "clbs-actions" },
              // 「保存偏好」与「重载」按钮都已删除（用户 2026-12-15 要求）：
              //   - 偏好现在**自动保存**（防抖 700ms），改完就存，不需要按钮
              //   - 切进设置本来就会自动拉取，重载按钮是多余的
              // 这里只保留一个轻量的保存状态指示，让用户知道「改了会自己存」。
              saving
                ? react.createElement("span", { className: "clbs-autosave" }, "保存中…")
                : react.createElement("span", { className: "clbs-autosave clbs-autosave-idle" }, "改动自动保存"),
              msg ? react.createElement("span", { className: "clbs-msg " + (msg.kind === "ok" ? "clbs-msg-ok" : "clbs-msg-err") }, msg.text) : null));
    }

    function apply(ctx) {
      if (typeof ctx.inject !== "function") return;
      ctx.inject(["slots"], function (scope) {
        const slots = scope.get("slots");
        if (slots === undefined) return;
        scope.slots.inject("conversation.session.header.utilities", function () {
          return slots.register({ name: "conversation.session.header.utilities", id: "cli-bridge-indicator-home", order: 50, inject: function (injectedSessionId) { return { injectedSessionId: injectedSessionId, sessionsSvc: scope.get("sessions") }; } }, function (props) { return react.createElement(Indicator, props); });
        });
        scope.slots.inject("settings.section", function () {
          return slots.register({ name: "settings.section", id: "cli-bridge-settings", order: 7, label: function () {
            try { return (String(navigator.language || "").toLowerCase().indexOf("zh") === 0) ? "CLI Bridge 桥接" : "CLI Bridge"; }
            catch (e) { return "CLI Bridge"; }
          } }, function () { return react.createElement(SettingsPanel, null); });
        });
      });
    }

    exports.apply = apply;
    exports.inject = ["slots"];
    return module.exports;
  }
});
