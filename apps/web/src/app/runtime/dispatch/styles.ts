const STYLE_ID = 'naijue-dispatch-reference-styles';

const CSS = `
.dr-page { min-width: 0; }
.dr-toolbar {
  background: var(--ca-surface); border: 1px solid var(--ca-line); border-radius: var(--ca-radius-card);
  padding: 8px 12px; margin-bottom: 10px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
}
.dr-store-combo { position: relative; width: 228px; }
.dr-store-btn {
  width: 100%; height: var(--ui-control); padding: 0 26px 0 10px;
  border: 1px solid var(--ca-control-border); border-radius: var(--ca-radius-control); background: var(--ca-surface);
  display: flex; align-items: center; justify-content: space-between; text-align: left;
  font-size: var(--ui-font); color: var(--ca-ink); position: relative; white-space: nowrap; overflow: hidden;
}
.dr-store-btn.has-store {
  border-color: var(--ca-primary); background: var(--ca-primary-hover-soft); color: var(--ca-primary-ink); font-weight: 600;
}
.dr-store-arrow { position: absolute; right: 9px; font-size: 11px; color: var(--ca-ink-3); pointer-events: none; }
.dr-store-dropdown {
  position: absolute; top: 36px; left: 0; width: 280px; z-index: 40;
  background: var(--ca-surface); border: 1px solid var(--ca-line-strong); border-radius: var(--ca-radius-card);
  box-shadow: var(--ca-shadow-float); padding: 8px;
}
.dr-store-list { max-height: 260px; overflow-y: auto; margin-top: 6px; display: flex; flex-direction: column; gap: 2px; }
.dr-store-opt {
  width: 100%; text-align: left; border: 0; background: transparent; padding: 6px 8px;
  border-radius: 4px; font-size: var(--ui-font); color: var(--ca-ink);
  display: flex; justify-content: space-between; align-items: center;
}
.dr-store-opt:hover { background: var(--ca-primary-hover-soft); }
.dr-store-opt.active { background: var(--ca-primary-selected); color: var(--ca-primary-ink); font-weight: 600; }

.dr-tabs-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 0 12px; border-bottom: 1px solid var(--ca-line); background: var(--ca-surface); flex-wrap: wrap;
}
.dr-tabs { display: flex; align-items: center; gap: 6px; }
.dr-tab {
  border: 0; background: transparent; padding: 9px 12px; font-size: var(--ui-font); font-weight: 500;
  color: var(--ca-ink-2); border-bottom: 2px solid transparent; display: inline-flex; align-items: center; gap: 6px;
}
.dr-tab:hover { color: var(--ca-primary-ink); }
.dr-tab.active { color: var(--ca-primary-ink); border-bottom-color: var(--ca-primary); font-weight: 600; }
.dr-tab-cnt {
  font-size: 11px; padding: 0 5px; border-radius: 8px;
  background: var(--ca-surface-muted); color: var(--ca-ink-2); font-weight: 600;
}
.dr-tab.active .dr-tab-cnt { background: var(--ca-primary-soft); color: var(--ca-primary-ink); }
.dr-tip { font-size: 12px; color: var(--ca-ink-3); padding: 6px 0; }

.dr-th-sort {
  border: 0; background: transparent; padding: 2px 4px; margin: -2px -4px; border-radius: 3px;
  font-size: 12px; font-weight: 600; color: var(--ca-ink-2); display: inline-flex; align-items: center; gap: 3px;
}
.dr-th-sort:hover { background: var(--ca-primary-hover-soft); color: var(--ca-primary-ink); }
.dr-th-sort.active { color: var(--ca-primary-ink); }

.dr-rank {
  display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 4px;
  font-size: 12px; font-weight: 700; background: var(--ca-surface-muted); color: var(--ca-ink-2);
}
.dr-rank.top { background: var(--ca-primary-soft); color: var(--ca-primary-ink); }
.dr-rank.warn { background: var(--ca-critical-soft); color: var(--ca-critical); }

.dr-sub { font-size: 12px; color: var(--ca-ink-3); margin-top: 1px; }
.dr-danger { color: var(--ca-critical); font-weight: 600; }
.dr-success { color: var(--ca-success); font-weight: 600; }
.dr-cart-badge {
  display: inline-flex; align-items: center; justify-content: center;
  padding: 0 6px; height: 18px; border-radius: 9px;
  background: rgb(255 255 255 / 24%); color: #fff; font-size: 11px; font-weight: 700;
}
.dr-btn-added {
  background: var(--ca-success-soft) !important; color: var(--ca-success) !important;
  border-color: color-mix(in srgb, var(--ca-success) 35%, transparent) !important;
}

.dr-drawer-backdrop {
  position: fixed; inset: 0; background: var(--ca-overlay); z-index: 1200;
  display: flex; justify-content: flex-end;
}
.dr-drawer {
  width: min(620px, 96vw); height: 100dvh; background: var(--ca-surface);
  box-shadow: var(--ca-shadow-dialog); display: flex; flex-direction: column;
  border-left: 1px solid var(--ca-line);
}
.dr-drawer.wide { width: min(880px, 96vw); }
.dr-drawer-head {
  padding: 12px 16px; border-bottom: 1px solid var(--ca-line);
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
}
.dr-drawer-head h2 { margin: 0; font-size: 16px; font-weight: 600; }
.dr-drawer-body {
  padding: 14px 16px; overflow-y: auto; flex: 1; min-height: 0;
  display: flex; flex-direction: column; gap: 12px;
}
.dr-drawer-foot {
  padding: 10px 16px; border-top: 1px solid var(--ca-line);
  display: flex; justify-content: space-between; align-items: center; gap: 8px;
  background: var(--ca-surface-subtle);
}
.dr-kpi-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.dr-kpi-box {
  padding: 9px 12px; background: var(--ca-surface-subtle);
  border: 1px solid var(--ca-line); border-radius: 4px;
}
.dr-kpi-box .k { font-size: 12px; color: var(--ca-ink-3); }
.dr-kpi-box .v { font-size: 16px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }

.dr-cart-tabs {
  display: flex; align-items: center; gap: 6px; padding: 8px 16px;
  border-bottom: 1px solid var(--ca-line); background: var(--ca-surface-subtle); overflow-x: auto;
}
.dr-cart-stab {
  height: 28px; padding: 0 10px; border-radius: 4px; font-size: 12px; white-space: nowrap;
  border: 1px solid var(--ca-line-strong); background: var(--ca-surface); color: var(--ca-ink-2);
  display: inline-flex; align-items: center; gap: 6px;
}
.dr-cart-stab:hover { border-color: var(--ca-primary); color: var(--ca-primary-ink); }
.dr-cart-stab.active {
  background: var(--ca-primary-selected); border-color: var(--ca-primary);
  color: var(--ca-primary-ink); font-weight: 600;
}
.dr-cart-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.dr-tc-box { border: 1px solid var(--ca-line); background: var(--ca-surface); overflow-x: auto; }
.dr-tc-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; font-variant-numeric: tabular-nums; }
.dr-tc-table th, .dr-tc-table td {
  padding: 4px 6px; border-bottom: 1px solid var(--ca-line); border-right: 1px solid var(--ca-line);
  vertical-align: middle; white-space: nowrap; height: auto;
}
.dr-tc-table th:last-child, .dr-tc-table td:last-child { border-right: 0; }
.dr-tc-table tbody tr:last-child td { border-bottom: 0; }
.dr-tc-table th { height: 32px; background: var(--ca-table-head); color: var(--ca-ink-2); font-size: 12px; font-weight: 600; text-align: center; }
.dr-tc-table th.left, .dr-tc-table td.left { text-align: left; padding-left: 8px; }
.dr-tc-table td.sz-cell { text-align: center; width: 62px; padding: 4px; }
.dr-tc-table td.sub-cell { text-align: right; font-weight: 600; width: 52px; padding-right: 8px; background: var(--ca-surface-subtle); }
.dr-tc-table td.act-cell { text-align: center; width: 56px; }
.dr-micro { font-size: 10px; line-height: 13px; color: var(--ca-ink-3); margin-bottom: 2px; }
.dr-tc-qty {
  width: 46px !important; height: 24px !important; min-height: 24px !important;
  text-align: center; border: 1px solid var(--ca-line-strong); border-radius: 3px;
  font-size: 13px; font-weight: 600; color: var(--ca-ink); background: #fff; padding: 0 2px !important;
}
.dr-tc-qty:focus { outline: none; border-color: var(--ca-primary); box-shadow: var(--ca-focus-ring); }
.dr-tc-qty:disabled { background: var(--ca-surface-muted); border-color: var(--ca-line); color: var(--ca-disabled-ink); cursor: not-allowed; }
.dr-tc-foot {
  padding: 8px 10px; border-top: 1px solid var(--ca-line); background: var(--ca-surface-subtle);
  font-size: 12px; color: var(--ca-ink-2); display: flex; justify-content: space-between; align-items: center;
}
`;

export function ensureDispatchReferenceStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}
