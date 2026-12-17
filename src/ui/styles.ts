/** Isolated Shadow DOM stylesheet (Dark + [data-theme="light"], Desktop split-pane + Mobile bottom sheet). */
export const TOOLBOX_CSS = `
:host{all:initial;font-family:"Plus Jakarta Sans",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:.875rem;line-height:1.45;color-scheme:dark;
  --gptb-bg:#0c0e14;--gptb-surface:#111520;--gptb-surface-2:#161c2b;--gptb-surface-3:#1e2639;
  --gptb-border:rgba(255,255,255,.09);--gptb-border-strong:rgba(255,255,255,.16);
  --gptb-text:#f5f7fb;--gptb-text-muted:#9aa6bc;--gptb-text-soft:#9aa6bc;
  --gptb-accent:#2563eb;--gptb-accent-hover:#1d4ed8;--gptb-accent-text:#7cb3ff;--gptb-accent-soft:rgba(37,99,235,.16);
  --gptb-success:#34d399;--gptb-success-soft:rgba(16,185,129,.14);
  --gptb-warn:#fbbf24;--gptb-warn-soft:rgba(245,158,11,.14);
  --gptb-danger:#be123c;--gptb-danger-text:#fb7185;--gptb-danger-soft:rgba(225,29,72,.14);
  --gptb-shadow:0 28px 80px rgba(0,0,0,.72);--gptb-radius:12px;--gptb-radius-sm:8px;--gptb-radius-pill:999px;
  --gptb-backdrop:rgba(6,8,14,.80);--gptb-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}
.gptb-root[data-theme="light"]{color-scheme:light;
  --gptb-bg:#f6f8fc;--gptb-surface:#fff;--gptb-surface-2:#eef3fa;--gptb-surface-3:#e2e9f4;
  --gptb-border:rgba(15,23,42,.1);--gptb-border-strong:rgba(15,23,42,.2);
  --gptb-text:#0f172a;--gptb-text-muted:#334155;--gptb-text-soft:#475569;
  --gptb-accent:#2563eb;--gptb-accent-hover:#1d4ed8;--gptb-accent-text:#1d4ed8;--gptb-accent-soft:rgba(37,99,235,.12);
  --gptb-success:#065f46;--gptb-success-soft:rgba(5,150,105,.12);
  --gptb-warn:#92400e;--gptb-warn-soft:rgba(217,119,6,.12);
  --gptb-danger:#be123c;--gptb-danger-text:#9f1239;--gptb-danger-soft:rgba(225,29,72,.12);
  --gptb-shadow:0 24px 64px rgba(15,23,42,.22);--gptb-backdrop:rgba(15,23,42,.45)}
*,*::before,*::after{box-sizing:border-box}
[hidden],.gptb-backdrop[hidden],.gptb-tab-panel[hidden]{display:none!important}
.gptb-root{color:var(--gptb-text);font-family:inherit;font-size:inherit;line-height:1.45}

/* Shared layout & surface primitives */
.gptb-drawer,.gptb-sidebar,.gptb-workspace,.gptb-tab-panel,.gptb-progress-wrap,.gptb-card,.gptb-metric,.gptb-field,.gptb-album-picker,.gptb-album-list,.gptb-list,.gptb-media-card,.gptb-cluster-card,.gptb-recipe-card,.gptb-action-btn,.gptb-log-console,.gptb-chart-wrap,.gptb-health-list{display:flex;flex-direction:column}
.gptb-header,.gptb-footer-bar,.gptb-card-header,.gptb-list-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.gptb-brand,.gptb-header-right,.gptb-row,.gptb-album-item,.gptb-nav-btn{display:flex;align-items:center;gap:10px}
.gptb-brand-meta,.gptb-status-pill,.gptb-metric-label,.gptb-album-title,.gptb-media-title,.gptb-truncate,.gptb-health-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gptb-status-pill,.gptb-card,.gptb-metric,.gptb-banner,.gptb-album-picker,.gptb-album-item,.gptb-list-row,.gptb-media-card,.gptb-recipe-card,.gptb-action-btn,.gptb-log-console,.gptb-chart-wrap,.gptb-badge{border:1px solid var(--gptb-border)}
.gptb-status-pill,.gptb-btn,.gptb-metric,.gptb-pill-btn,.gptb-banner,.gptb-album-picker,.gptb-media-card,.gptb-cluster-card,.gptb-recipe-card,.gptb-action-btn,.gptb-list-row,.gptb-chart-wrap{background:var(--gptb-surface-2)}
.gptb-nav-btn,.gptb-btn,.gptb-metric,.gptb-input,.gptb-select,.gptb-banner,.gptb-album-picker,.gptb-media-card,.gptb-recipe-card,.gptb-action-btn,.gptb-log-console,.gptb-chart-wrap{border-radius:var(--gptb-radius-sm)}
.gptb-btn,.gptb-pill-btn,.gptb-nav-btn,.gptb-album-item,.gptb-media-card,.gptb-recipe-card,.gptb-action-btn,.gptb-checkbox-row,#gptb-fab{cursor:pointer}
.gptb-grid-2,.gptb-grid-3,.gptb-grid-4,.gptb-grid-5,.gptb-preview-grid,.gptb-cluster-items,.gptb-action-grid{display:grid;gap:10px}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--gptb-accent);outline-offset:2px}

/* FAB */
#gptb-fab{position:fixed;right:max(16px,env(safe-area-inset-right));bottom:max(16px,env(safe-area-inset-bottom));z-index:2147483640;display:inline-flex;align-items:center;gap:8px;min-height:44px;min-width:44px;padding:0 14px 0 10px;border-radius:999px;border:1px solid var(--gptb-border-strong);background:var(--gptb-surface);color:var(--gptb-text);font-weight:600;font-size:.8125rem;letter-spacing:-.01em;box-shadow:0 10px 28px rgba(0,0,0,.45);user-select:none;touch-action:none;transition:background .14s ease,border-color .14s ease,transform .12s ease}
#gptb-fab:hover{background:var(--gptb-surface-2);border-color:var(--gptb-accent-text)}
#gptb-fab:active{transform:scale(.97)}
#gptb-fab .gptb-fab-dot{width:7px;height:7px;border-radius:50%;background:var(--gptb-accent)}
#gptb-fab.is-busy .gptb-fab-dot{background:var(--gptb-warn)}

/* Shell, Header & Navigation */
.gptb-backdrop{position:fixed;inset:0;z-index:2147483645;display:flex;align-items:center;justify-content:center;background:var(--gptb-backdrop);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);padding:16px}
.gptb-drawer{position:relative;width:94vw;max-width:1240px;height:88vh;max-height:920px;background:var(--gptb-bg);color:var(--gptb-text);border:1px solid var(--gptb-border-strong);border-radius:16px;box-shadow:var(--gptb-shadow);overflow:hidden}
.gptb-drawer::before{content:"";position:absolute;inset:0 0 auto 0;height:2px;background:linear-gradient(90deg,#60a5fa,#34d399 35%,#fbbf24 70%,#fb7185);z-index:2}
.gptb-header,.gptb-footer-bar,.gptb-sidebar,.gptb-card,.gptb-album-item{background:var(--gptb-surface)}
.gptb-header,.gptb-footer-bar{gap:12px;flex-shrink:0}
.gptb-header{padding:14px 20px;border-bottom:1px solid var(--gptb-border)}
.gptb-footer-bar{padding:10px 18px;border-top:1px solid var(--gptb-border)}
.gptb-brand,.gptb-workspace,.gptb-progress-wrap,.gptb-metric,.gptb-field,.gptb-truncate{min-width:0}
.gptb-brand-icon{width:34px;height:34px;border-radius:9px;display:grid;place-items:center;background:transparent;border:none;overflow:hidden;flex-shrink:0}
.gptb-brand-title{font-size:.9375rem;font-weight:700;letter-spacing:-.01em}
.gptb-brand-meta{font-size:.6875rem;color:var(--gptb-text-muted)}
.gptb-header-right{gap:8px;flex-shrink:0}
.gptb-status-pill{display:inline-flex;align-items:center;gap:7px;padding:5px 12px;border-radius:var(--gptb-radius-pill);font-size:.75rem;font-weight:500;color:var(--gptb-text-muted);max-width:280px}
.gptb-status-pill[data-state="busy"]{border-color:var(--gptb-warn);color:var(--gptb-warn);background:var(--gptb-warn-soft)}
.gptb-status-pill[data-state="ready"]{border-color:rgba(52,211,153,.35);color:var(--gptb-success)}
.gptb-status-dot{width:7px;height:7px;border-radius:50%;background:currentColor;flex-shrink:0}

.gptb-body{display:flex;flex:1;min-height:0;overflow:hidden}
.gptb-sidebar{width:clamp(220px,13.75rem,300px);flex-shrink:0;background:var(--gptb-bg);border-inline-end:1px solid var(--gptb-border);padding:14px 10px;gap:6px;overflow-y:auto}
.gptb-nav-btn{width:100%;min-height:44px;padding:10px 12px;border:1px solid transparent;background:transparent;color:var(--gptb-text-muted);font-size:.84375rem;font-weight:500;text-align:start;transition:background .14s ease,color .14s ease,border-color .14s ease;white-space:normal}
.gptb-nav-btn:hover{background:var(--gptb-surface-2);color:var(--gptb-text)}
.gptb-nav-btn[aria-selected="true"]{background:var(--gptb-surface-2);color:var(--gptb-accent-text);border-color:rgba(124,179,255,.32);font-weight:600}
.gptb-root[data-theme="light"] .gptb-nav-btn[aria-selected="true"]{border-color:rgba(37,99,235,.28)}
.gptb-nav-badge{margin-inline-start:auto;padding:1px 7px;border-radius:var(--gptb-radius-pill);font-size:.6875rem;font-weight:700;background:var(--gptb-accent);color:#fff}
.gptb-workspace{flex:1;overflow:hidden}
.gptb-scroll-area{flex:1;min-height:0;overflow-y:auto;padding:18px 20px 28px}
.gptb-tab-panel{gap:16px}

/* Badges, Progress & Buttons */
.gptb-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:var(--gptb-radius-pill);font-size:.6875rem;font-weight:600;background:var(--gptb-surface-3);color:var(--gptb-text-muted);white-space:normal;flex-shrink:0}
.gptb-badge-accent{background:var(--gptb-accent-soft);color:var(--gptb-accent-text);border-color:rgba(79,140,255,.3)}
.gptb-badge-success{background:var(--gptb-success-soft);color:var(--gptb-success);border-color:rgba(52,211,153,.35)}
.gptb-badge-warn{background:var(--gptb-warn-soft);color:var(--gptb-warn);border-color:rgba(251,191,36,.35)}
.gptb-badge-danger{background:var(--gptb-danger-soft);color:var(--gptb-danger-text);border-color:rgba(251,113,133,.35)}
.gptb-progress-wrap{gap:5px;flex:1}
.gptb-progress-meta{display:flex;justify-content:space-between;gap:10px;font-size:.75rem;color:var(--gptb-text-muted)}
.gptb-progress-track,.gptb-health-bar{width:100%;height:8px;border-radius:var(--gptb-radius-pill);background:var(--gptb-surface-3);overflow:hidden}
.gptb-health-bar{height:8px}
.gptb-progress-fill,.gptb-health-bar-fill{height:100%;border-radius:var(--gptb-radius-pill);transition:width .2s ease}
.gptb-progress-fill{width:0%;background:var(--gptb-accent)}

.gptb-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;min-width:40px;padding:8px 14px;border:1px solid var(--gptb-border-strong);color:var(--gptb-text);font-family:inherit;font-size:.8125rem;font-weight:600;transition:background .14s ease,border-color .14s ease,transform .1s ease;white-space:normal;text-align:center}
.gptb-btn:hover:not(:disabled){background:var(--gptb-surface-3)}
.gptb-btn:active:not(:disabled){transform:scale(.98)}
.gptb-btn:disabled{opacity:.55;cursor:not-allowed}
.gptb-btn-sm{min-height:36px;padding:6px 10px;font-size:.75rem}
.gptb-btn-icon{padding:0;width:40px;height:40px}
.gptb-btn-primary{background:var(--gptb-accent);border-color:var(--gptb-accent);color:#fff}
.gptb-btn-primary:hover:not(:disabled){background:var(--gptb-accent-hover);border-color:var(--gptb-accent-hover)}
.gptb-btn-warn{background:var(--gptb-warn-soft);border-color:rgba(251,191,36,.45);color:var(--gptb-warn)}
.gptb-btn-danger{background:var(--gptb-danger);border-color:var(--gptb-danger);color:#fff}
.gptb-btn-ghost{background:transparent;border-color:transparent;color:var(--gptb-text-muted)}
.gptb-btn-ghost:hover:not(:disabled){background:var(--gptb-surface-2);color:var(--gptb-text)}

/* Cards, Grids, Metrics & Forms */
.gptb-card{border-radius:var(--gptb-radius);padding:18px;gap:14px;box-shadow:inset 0 1px 0 rgba(255,255,255,.04)}
.gptb-root[data-theme="light"] .gptb-card{box-shadow:0 1px 2px rgba(15,23,42,.05)}
.gptb-card-header,.gptb-row{flex-wrap:wrap}
.gptb-card-title{font-size:.90625rem;font-weight:700;margin:0}
.gptb-card-sub{font-size:.78125rem;color:var(--gptb-text-muted);margin:0}
.gptb-grid-2{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.gptb-grid-3{grid-template-columns:repeat(3,minmax(0,1fr))}
.gptb-grid-4{grid-template-columns:repeat(4,minmax(0,1fr))}
.gptb-grid-5{grid-template-columns:repeat(5,minmax(0,1fr))}
.gptb-metric{padding:14px;border-radius:10px;gap:4px}
.gptb-metric-label{font-size:.71875rem;color:var(--gptb-text-muted);text-transform:uppercase;letter-spacing:.04em}
.gptb-metric-value{font-size:1.3rem;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.gptb-metric-sub{font-size:.75rem;color:var(--gptb-text-soft)}
.gptb-field{gap:5px}
.gptb-label{font-size:.75rem;font-weight:600;color:var(--gptb-text-muted)}
.gptb-input,.gptb-select{width:100%;min-height:40px;padding:9px 12px;border:1px solid var(--gptb-border-strong);background:var(--gptb-bg);color:var(--gptb-text);font-family:inherit;font-size:.84375rem}
.gptb-input:focus,.gptb-select:focus{border-color:var(--gptb-accent-text)}
.gptb-input::placeholder{color:var(--gptb-text-soft)}
.gptb-checkbox-row{display:inline-flex;align-items:center;gap:10px;min-height:40px;user-select:none;font-size:.84375rem}
.gptb-checkbox-row input[type="checkbox"],.gptb-album-item input[type="checkbox"]{width:20px;height:20px;accent-color:var(--gptb-accent);cursor:pointer;flex-shrink:0}
.gptb-pro-textarea{min-height:110px;resize:vertical;font-family:var(--gptb-mono);font-size:.75rem;line-height:1.45}

/* Pills, Banners, Lists & Album Picker */
.gptb-pill-group{display:flex;flex-wrap:wrap;gap:8px}
.gptb-pill-btn{display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:7px 13px;border-radius:var(--gptb-radius-pill);border:1px solid var(--gptb-border-strong);color:var(--gptb-text-muted);font-size:.8125rem;font-weight:600;transition:background .14s ease,color .14s ease,border-color .14s ease}
.gptb-pill-btn[aria-pressed="true"]{background:var(--gptb-accent-soft);color:var(--gptb-accent-text);border-color:var(--gptb-accent)}
.gptb-pill-btn:disabled{opacity:.42;cursor:not-allowed}
.gptb-banner{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:12px 14px;font-size:.8125rem}
.gptb-banner-info{border-color:rgba(79,140,255,.35);background:var(--gptb-accent-soft)}
.gptb-banner-warn{border-color:rgba(251,191,36,.45);background:var(--gptb-warn-soft)}
.gptb-banner-danger{border-color:rgba(251,113,133,.5);background:var(--gptb-danger-soft)}
.gptb-banner-success{border-color:rgba(52,211,153,.4);background:var(--gptb-success-soft)}
.gptb-banner>.gptb-row{flex-shrink:0;flex-wrap:nowrap}
[data-role="preview-summary"] .gptb-card-header{margin-top:10px}
.gptb-album-picker{gap:10px;padding:12px}
.gptb-album-list,.gptb-list{gap:6px}
.gptb-album-list{max-height:220px;overflow-y:auto;padding-right:4px}
.gptb-album-item{min-height:44px;padding:8px 10px;border-radius:8px;transition:border-color .14s ease,background .14s ease}
.gptb-album-item.is-selected{border-color:var(--gptb-accent);background:var(--gptb-accent-soft)}
.gptb-album-title{font-size:.8125rem;font-weight:600;flex:1;min-width:0}
.gptb-album-meta{font-size:.71875rem;color:var(--gptb-text-muted);white-space:nowrap}
.gptb-list-row{padding:8px 10px;border-radius:8px;font-size:.78125rem}

/* Preview Grid, Clusters, Recipes, Actions, Logs & Forecast */
.gptb-preview-grid{grid-template-columns:repeat(auto-fill,minmax(170px,1fr))}
.gptb-media-card{position:relative;gap:6px;padding:10px;transition:border-color .14s ease}
.gptb-media-card.is-selected{border-color:var(--gptb-accent);box-shadow:inset 0 0 0 1px var(--gptb-accent)}
.gptb-media-thumb{width:100%;aspect-ratio:4/3;border-radius:7px;background:var(--gptb-surface-3);overflow:hidden;display:flex;align-items:center;justify-content:center;position:relative}
.gptb-media-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.gptb-media-title{font-size:.78125rem;font-weight:600}
.gptb-media-meta{font-size:.6875rem;color:var(--gptb-text-muted);display:flex;justify-content:space-between;gap:6px}
.gptb-cluster-card{border:1px solid var(--gptb-border-strong);border-radius:var(--gptb-radius);padding:12px;gap:10px}
.gptb-cluster-items{grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px}

.gptb-recipe-card,.gptb-action-btn{border-radius:10px;align-items:flex-start;color:var(--gptb-text);text-align:left;transition:border-color .14s ease,background .14s ease,transform .14s ease}
.gptb-recipe-card{gap:6px;padding:14px}
.gptb-recipe-card:hover{border-color:var(--gptb-accent);background:var(--gptb-surface-3);transform:translateY(-1px)}
.gptb-recipe-title{font-size:.84375rem;font-weight:700}
.gptb-recipe-desc{font-size:.75rem;color:var(--gptb-text-muted)}
.gptb-action-grid{grid-template-columns:repeat(auto-fill,minmax(175px,1fr));gap:8px}
.gptb-action-btn{gap:3px;min-height:48px;padding:8px 11px}
.gptb-action-btn:hover{background:var(--gptb-surface-3)}
.gptb-action-btn[aria-pressed="true"]{border-color:var(--gptb-accent);background:var(--gptb-accent-soft)}
.gptb-action-btn[data-destructive="true"][aria-pressed="true"]{border-color:var(--gptb-danger);background:var(--gptb-danger-soft)}
.gptb-action-name{font-size:.8125rem;font-weight:600}
.gptb-action-cat{font-size:.6875rem;color:var(--gptb-text-muted)}

.gptb-log-console{font-family:var(--gptb-mono);font-size:.75rem;line-height:1.5;background:#080a0f;color:#dbe4f3;padding:10px 12px;height:280px;overflow-y:auto;gap:3px}
.gptb-root[data-theme="light"] .gptb-log-console{background:#0f172a;color:#e2e8f0}
.gptb-log-line{display:flex;gap:8px;word-break:break-word}
.gptb-log-ts{color:#64748b;flex-shrink:0}
.gptb-log-lvl{font-weight:700;text-transform:uppercase;min-width:58px;flex-shrink:0}
.gptb-log-line[data-level="info"] .gptb-log-lvl{color:#60a5fa}
.gptb-log-line[data-level="success"] .gptb-log-lvl{color:#34d399}
.gptb-log-line[data-level="warn"] .gptb-log-lvl{color:#fbbf24}
.gptb-log-line[data-level="error"] .gptb-log-lvl{color:#fb7185}
.gptb-log-line[data-level="debug"] .gptb-log-lvl{color:#94a3b8}

.gptb-chart-wrap{padding:10px 12px;gap:6px;overflow-x:auto}
.gptb-chart-svg{width:100%;height:auto;min-height:84px;max-height:112px;display:block}
.gptb-chart-bar{fill:var(--gptb-accent-text);transition:opacity .14s ease}
.gptb-chart-bar:hover{opacity:.82}
.gptb-chart-axis{stroke:var(--gptb-border-strong);stroke-width:1}
.gptb-chart-label{fill:var(--gptb-text-muted);font-size:.625rem;font-family:inherit}
.gptb-health-list{gap:8px}
.gptb-health-row{display:grid;grid-template-columns:minmax(115px,175px) 1fr auto;align-items:center;gap:10px;font-size:.75rem}
.gptb-health-label{color:var(--gptb-text-muted);font-weight:600}
.gptb-health-bar-fill{background:var(--gptb-accent)}
.gptb-health-bar-fill[data-status="good"]{background:var(--gptb-success)}
.gptb-health-bar-fill[data-status="warn"]{background:var(--gptb-warn)}
.gptb-health-bar-fill[data-status="critical"]{background:var(--gptb-danger)}
.gptb-health-val{font-family:var(--gptb-mono);font-size:.71875rem;color:var(--gptb-text-muted);min-width:42px;text-align:right}

/* Mobile & Coarse Pointer Responsive Layout */
@media (max-width:767px),(pointer:coarse){
  .gptb-backdrop{align-items:flex-end;padding:0}
  .gptb-drawer{width:100vw;max-width:100vw;height:94vh;height:94dvh;max-height:none;border-radius:18px 18px 0 0;border-left:none;border-right:none;border-bottom:none;padding-top:env(safe-area-inset-top)}
  .gptb-header{padding:10px 14px}
  .gptb-status-pill{display:none}
  .gptb-body{flex-direction:column}
  .gptb-sidebar{width:100%;flex-direction:row;overflow-x:auto;overflow-y:hidden;border-inline-end:none;border-bottom:1px solid var(--gptb-border);padding:8px 10px;gap:6px;scrollbar-width:none;-webkit-overflow-scrolling:touch}
  .gptb-sidebar::-webkit-scrollbar{display:none}
  .gptb-nav-btn{width:auto;flex-shrink:0;min-height:44px;padding:8px 12px}
  .gptb-scroll-area{padding:14px 14px 24px}
  .gptb-grid-2{grid-template-columns:1fr}
  .gptb-grid-3,.gptb-grid-4,.gptb-grid-5,.gptb-preview-grid,.gptb-action-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  :is(.gptb-grid-3,.gptb-grid-4,.gptb-grid-5,.gptb-action-grid)>:nth-child(odd):last-child{grid-column:1/-1}
  .gptb-metric-label{white-space:normal;overflow:visible;text-overflow:clip;line-height:1.25}
  .gptb-preview-grid{gap:8px}
  .gptb-media-card{padding:7px;gap:5px}
  .gptb-media-thumb{aspect-ratio:16/10}
  .gptb-banner>.gptb-row{flex-wrap:wrap}
  .gptb-footer-bar{position:sticky;bottom:0;padding:10px 14px calc(10px + env(safe-area-inset-bottom))}
  .gptb-btn,.gptb-btn-sm,.gptb-btn-icon,.gptb-pill-btn,.gptb-checkbox-row,.gptb-album-item,.gptb-input,.gptb-select{min-height:44px;min-width:44px}
  .gptb-checkbox-row input[type="checkbox"],.gptb-album-item input[type="checkbox"],.gptb-media-card input[type="checkbox"]{width:24px;height:24px}
  .gptb-health-row{grid-template-columns:1fr auto;gap:6px}
  .gptb-health-bar{grid-column:1/-1;order:3}
  .gptb-pro-textarea{min-height:120px;font-size:.8125rem}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
`;
