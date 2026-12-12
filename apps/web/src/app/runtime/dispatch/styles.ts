const STYLE_ID = 'naijue-dispatch-reference-styles';
const CSS = `
/* 只在分析页挂载期间锁定 ERP 内容区，侧栏仍可独立滚动。 */
.app:has(#page>.ma), .app:has(#page>.ma)>.sidebar { height:100dvh; min-height:0 }
.main:has(#page>.ma) { display:flex; flex-direction:column; min-height:0; overflow:hidden }
.main:has(#page>.ma)>.topbar { flex:none }
body .main #page:has(>.ma) { flex:1; min-height:0; margin:0; overflow:hidden; padding:10px var(--ui-page-space) 8px }
.ma { height:100%; display:flex; flex-direction:column; font:13px/1.45 'Plus Jakarta Sans',var(--ca-font-sans); font-variant-numeric:tabular-nums }
.ma>*:not(.ma-scroll,.ma-notice) { flex:none }
.ma small,.ma-notice { font-size:12px; color:var(--ca-ink-3) }
.ma-notice { padding:24px 10px; text-align:center; flex:1 }
.ma-title,.ma-line,.ma-dates,.ma-tabs,.ma-summary,.ma-cats,.ma-pills,.ma-dhead,.ma-bar,.ma-dfoot,.ma-lines {
  display:flex; align-items:center; gap:8px;
}
.ma-title { min-height:28px; margin-bottom:7px; gap:10px }
.ma-title h1 { font-size:19px; line-height:26px }
.ma-hall,.ma-pills button,.ma-cats button,.ma-presets button {
  height:24px; padding:0 9px; border-radius:4px; font-size:12px; font-weight:500; white-space:nowrap;
  color:var(--ca-ink-2); background:var(--ca-surface); border:1px solid var(--ca-line-strong);
}
.ma-hall,.ma :is(.ma-cats,.ma-pills,.ma-presets) button[aria-pressed=true] {
  background:var(--ca-primary-soft); color:var(--ca-primary-ink); border-color:rgb(var(--ca-primary-rgb) / 30%); font-weight:600;
}
.ma-filters { display:grid; grid-template-columns:minmax(0,1.05fr) minmax(185px,.92fr) minmax(168px,.95fr) minmax(216px,1.35fr) auto; align-items:end; gap:8px; margin-bottom:8px }
.ma-field { position:relative; min-width:0; display:grid; grid-template-columns:minmax(0,1fr); gap:3px }
.ma-field>span,.ma-field>label { font-size:12px; color:var(--ca-ink-2) }
.ma-field label span { float:right; font-size:11px; color:var(--ca-primary-ink) }
.ma-control,.ma #ma-code {
  width:100%; height:32px; background:var(--ca-surface-muted); border:1px solid transparent; border-radius:4px;
  padding:0 24px 0 9px; white-space:nowrap; text-align:left; overflow:hidden; text-overflow:ellipsis;
}
.ma-control { position:relative }
.ma-control:after { top:7px; content:'▾'; position:absolute; right:8px; color:var(--ca-ink-3) }
.ma-control:hover,.ma #ma-code:hover { border-color:var(--ca-control-hover-border) }
.ma-control[aria-expanded=true],.ma #ma-code:is([data-pending=true],:focus) { border-color:var(--ca-primary); background:var(--ca-surface) }
.ma-seasons { position:relative; display:flex }
.ma-chips { display:flex; gap:3px; position:absolute; left:5px; right:36px; top:5px; overflow:auto; scrollbar-width:none; pointer-events:none }
.ma-chips button,.ma-clear,.ma-options button,.ma-tabs button,.ma-main th button { background:none; padding:0; border:0 }
.ma-chips button { white-space:nowrap; pointer-events:auto; background:var(--ca-surface); height:22px; border-radius:3px; font-size:12px; padding:0 4px }
.ma-clear { position:absolute; bottom:6px; right:5px; width:18px; height:20px; color:var(--ca-ink-3); font-size:15px }
.ma-seasons .ma-clear { right:17px }
.ma-clear:hover,.ma-chips button:hover { color:var(--ca-critical) }
.ma-pop {
  position:absolute; z-index:10; top:calc(100% + 3px); left:0; min-width:100%; width:max-content; max-width:320px;
  background:var(--ca-surface); border:1px solid var(--ca-line); padding:6px; box-shadow:var(--ca-shadow-float); border-radius:6px;
  font-size:12px; max-height:calc(100dvh - 160px); overflow:auto;
}
.ma .ma-pop input { width:100%; min-width:0; height:28px; min-height:28px; padding:0 6px }
.ma-options { max-height:min(232px,calc(100dvh - 200px)); overflow:auto }
.ma-options button { display:flex; align-items:center; justify-content:space-between; width:100%; height:29px; padding:0 8px; gap:12px; border-radius:4px }
.ma-options [aria-pressed=true] { color:var(--ca-primary-ink); background:var(--ca-primary-selected); font-weight:600 }
.ma :is(.ma-options,.ma-pills,.ma-cats,.ma-presets) button:enabled:hover { color:var(--ca-primary-ink); background:var(--ca-primary-hover-soft) }
.ma-period { width:300px; padding:8px; display:grid; gap:7px }
.ma-presets { display:grid; grid-template-columns:repeat(3,1fr); gap:5px; padding-bottom:8px; border-bottom:1px solid var(--ca-line) }
.ma-presets button { height:28px; background:var(--ca-surface-subtle); border-color:var(--ca-line) }
.ma-dates { gap:4px }
.ma-tabs { gap:20px; border-bottom:1px solid var(--ca-line); white-space:nowrap; overflow:auto; scrollbar-width:thin }
.ma-tabs>button { height:35px; padding:0 2px; color:var(--ca-ink-2); font-size:13.5px; font-weight:500; border-bottom:2px solid transparent }
.ma-tabs>button>span { display:inline-block; margin-left:5px; font-size:11.5px; padding:0 6px; line-height:18px; border-radius:9px; background:var(--ca-surface-muted) }
.ma-tabs>button[aria-pressed=true] { color:var(--ca-primary-ink); border-color:var(--ca-primary); font-weight:600 }
.ma-tabs>button[aria-pressed=true] span,.ma-rank[data-top=true],.ma-tag.blue { color:var(--ca-primary-ink); background:var(--ca-primary-soft) }
.ma-summary { margin-left:auto; font-size:12px; color:var(--ca-ink-2); white-space:nowrap }
.ma-summary b { color:var(--ca-ink); margin-right:6px }
.ma-summary span { max-width:18vw; overflow:hidden; text-overflow:ellipsis }
.ma-link,.ma-tabs>button:hover,.ma-arrow,.ma-main th[aria-sort] { color:var(--ca-primary-ink) }
.ma-cats,.ma-scroll { border:1px solid var(--ca-line); border-top:0; overflow:auto }
.ma-cats { padding:6px 10px; gap:6px; scrollbar-width:thin }
.ma-cats button { border-color:transparent; font-size:12.5px }
.ma-cats button[aria-pressed=true] small { color:inherit }
.ma-cats small { font-size:11.5px; margin-left:3px }
.ma-scroll { flex:1; min-height:0; overscroll-behavior:contain }
.ma-main { min-width:980px; width:100%; border-spacing:0; border-collapse:separate }
.ma-main th { position:sticky; top:0; z-index:3; height:33px; background:var(--ca-table-head) }
.ma-main td { height:36px; border-bottom-color:var(--ca-line-subtle); cursor:pointer }
.ma-main :is(th,td):last-child { position:sticky; right:0; width:68px; text-align:center; border-left:1px solid var(--ca-line-subtle) }
.ma-main th:last-child { z-index:4 }
.ma-main td:last-child { background:var(--ca-surface); z-index:2 }
.ma-main tr:hover td { background:var(--ca-table-row-hover) }
.ma-main td .btn,.ma-foot .actions .btn { height:25px; min-height:25px; font-size:12px; padding:0 8px }
.ma-rank { display:inline-grid; place-items:center; min-width:20px; height:20px; border-radius:3px; color:var(--ca-ink-3); font-size:11.5px; font-weight:600 }
.ma-code { color:var(--ca-primary-ink); font-family:var(--ca-font-mono); font-weight:600 }
.ma-tag { display:inline-flex; align-items:center; white-space:nowrap; height:20px; font-size:11.5px; font-weight:500; padding:0 6px; border-radius:3px }
.ma-tag.gray { color:var(--ca-ink-2); background:var(--ca-surface-muted) }
.ma-tag.green { color:var(--ca-success); background:var(--ca-success-soft) }
.ma-tag.red,.ma-grid td.ma-missing { color:var(--ca-critical); background:var(--ca-critical-soft) }
.ma-tag.amber,.ma-grid td.ma-excess,.ma-extra { color:var(--ca-warning); background:var(--ca-warning-soft) }
.ma .ma-up { color:var(--ca-success); font-weight:600 }
.ma .ma-down { color:var(--ca-critical); font-weight:600 }
.ma-coverage { display:grid; grid-template-columns:148px minmax(112px,auto); gap:10px; align-items:center; font-size:12px; color:var(--ca-ink-2) }
.ma-coverage progress { width:48px; height:6px; border:0; appearance:none; accent-color:var(--ca-primary); vertical-align:middle }
.ma-coverage progress::-webkit-progress-bar { border-radius:3px; background:var(--ca-surface-muted) }
.ma-coverage progress::-webkit-progress-value { border-radius:3px; background:rgb(var(--ca-primary-rgb) / 65%) }
.ma-foot .iw-pagination { min-height:36px; gap:10px; font-size:12px; color:var(--ca-ink-2); padding-top:4px }
.ma-foot .iw-jump input { width:46px; min-height:25px; height:25px; padding:0 5px }

/* 详情抽屉 */
.ma-drawer { margin:0 0 0 auto; width:min(980px,96vw); height:100dvh; max-width:none; max-height:none; padding:0; border:0; overflow:hidden; font:inherit }
.ma-drawer[open] { display:flex; flex-direction:column }
.ma-drawer::backdrop { background:var(--ca-overlay) }
.ma-dhead,.ma-dfoot,.ma-bar { flex:none; justify-content:space-between; padding:11px 16px; border-bottom:1px solid var(--ca-line); flex-wrap:wrap }
.ma-dhead { max-height:30dvh; overflow:auto }
.ma-dhead h2 { margin-right:auto }
.ma-dhead small { font-weight:500 }
.ma-pills,.ma-lines { flex-wrap:wrap; gap:4px }
.ma-pills button { font-size:11.5px; height:23px; padding:0 8px; border-radius:3px }
.ma-body { flex:1; min-height:0; overflow:auto; padding:12px 16px; overscroll-behavior:contain }
.ma-dfoot { padding:8px 16px; border-top:1px solid var(--ca-line); border-bottom:0; background:var(--ca-surface-subtle); font-size:12px }
.ma-kpis { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:8px }
.ma-kpis>div,.ma-box { border:1px solid var(--ca-line); border-radius:5px; overflow:hidden }
.ma-kpis>div { background:var(--ca-surface-subtle); display:grid; gap:2px; padding:7px 10px; overflow-wrap:anywhere; font-size:13.5px }
.ma-box { margin-top:11px }
.ma-bar { background:var(--ca-table-head); font-size:12px; color:var(--ca-ink-2); padding:6px 12px }
.ma-grid { overflow:auto }
.ma-grid table { font-size:12.5px; border-collapse:collapse }
.ma-grid :is(th,td) { text-align:center; height:28px; padding:5px 7px; border:1px solid var(--ca-line-subtle); border-width:0 1px 1px 0 }
.ma-grid th,.ma-grid tfoot td { background:var(--ca-surface-subtle) }
.ma-grid :is(th,td):last-child { border-right:0 }
.ma-grid .ma-routes :is(th,td),.ma-grid :is(th,td):first-child { text-align:left; padding-left:10px }
.ma-grid .ma-ref td { background:var(--ca-table-row-hover); font-size:11.5px; color:var(--ca-ink-3); padding-block:3px }
.ma-grid .ma-selected td:not(.ma-missing,.ma-excess) { background:var(--ca-primary-hover-soft) }
.ma-grid :is(.ma-has,.ma-missing,.ma-excess) { font-weight:600 }
.ma-zero { color:var(--ca-line-strong) }
.ma-grid .ma-lines { min-width:140px; max-width:275px }
.ma-routes .ma-lines { min-width:240px; max-width:none; white-space:normal }
.ma-routes small { color:var(--ca-success) }
@media(max-width:1140px) {
  .ma-filters { grid-template-columns:repeat(2,minmax(0,1fr)) auto }
  .ma-field:nth-child(3) { grid-column:1 }
  .ma-field:nth-child(2) { grid-column:2/4 }
  .ma-kpis { grid-template-columns:repeat(3,minmax(0,1fr)) }
  .ma-tabs { gap:10px }
  .ma-period { max-height:calc(100dvh - 220px) }
}
@media(max-width:880px) {
  .ma-tabs { flex-wrap:wrap; gap:4px }
  .ma-summary { margin:0 0 4px; width:100% }
  .ma-filters { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .ma-field:nth-child(2) { grid-column:2 }
  .ma-kpis { grid-template-columns:repeat(2,minmax(0,1fr)) }
}
`;

export function ensureDispatchReferenceStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}
