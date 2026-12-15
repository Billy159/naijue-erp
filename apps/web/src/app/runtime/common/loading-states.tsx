import type { ReactNode } from 'react';

export type PageSkeletonVariant = 'form' | 'table';

const FORM_ROW_WIDTHS = [62, 74, 82, 66, 78, 70] as const;
const TABLE_ROW_WIDTHS = [60, 72, 65, 80, 68, 76, 62, 74] as const;

export function TopProgressBar() {
  return (
    <div className="nj-top-progress" aria-hidden="true">
      <div className="nj-top-progress-bar" />
    </div>
  );
}

export function PageLoadingSkeleton(p: {
  variant?: PageSkeletonVariant;
  title?: string;
  label?: string;
  backAction?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  delayed?: boolean;
}) {
  const variant = p.variant ?? 'table';
  const label = p.label ?? '正在加载页面…';
  const cls = p.delayed ? 'nj-page-skeleton nj-delayed' : 'nj-page-skeleton';
  const backButton = p.backAction ?? (p.onBack ? (
    <button type="button" className="btn" onClick={p.onBack}>{p.backLabel ?? '返回列表'}</button>
  ) : null);

  return (
    <section className={cls} aria-busy="true">
      <TopProgressBar />
      <div className="nj-page-skeleton-head">
        <div className="nj-page-skeleton-left">
          {backButton}
          {p.title ? <h1 className="nj-page-skeleton-title">{p.title}</h1> : <span className="nj-sk" style={{ width: 120, height: 24 }} aria-hidden="true" />}
          <span className="nj-status-pill" role="status">
            <span className="nj-spinner" aria-hidden="true" />
            {label}
          </span>
        </div>
        <div className="nj-page-skeleton-actions" aria-hidden="true">
          <span className="nj-sk" style={{ width: 68, height: 32 }} />
          <span className="nj-sk" style={{ width: 80, height: 32 }} />
        </div>
      </div>

      {variant === 'form' ? (
        <>
          <div className="nj-sk-card" aria-hidden="true">
            <div className="nj-sk-form-grid">
              {[52, 64, 58, 48, 60, 54].map((w, i) => (
                <div className="nj-sk-field" key={i}>
                  <span className="nj-sk" style={{ width: w, height: 12 }} />
                  <span className="nj-sk" style={{ width: '100%', height: 32 }} />
                </div>
              ))}
              <div className="nj-sk-field nj-sk-field-wide">
                <span className="nj-sk" style={{ width: 42, height: 12 }} />
                <span className="nj-sk" style={{ width: '100%', height: 32 }} />
              </div>
            </div>
          </div>
          <div className="nj-sk-card nj-sk-card-flush" aria-hidden="true">
            <div className="nj-sk-section-head">
              <span className="nj-sk" style={{ width: 84, height: 16 }} />
              <div className="nj-page-skeleton-actions">
                <span className="nj-sk" style={{ width: 88, height: 28 }} />
                <span className="nj-sk" style={{ width: 76, height: 28 }} />
              </div>
            </div>
            <div className="nj-sk-table-head">
              {[76, 48, 52, 36, 40, 48, 44].map((w, i) => (
                <span className="nj-sk" key={i} style={{ width: w, height: 12 }} />
              ))}
            </div>
            {FORM_ROW_WIDTHS.map((w, i) => (
              <div className="nj-sk-table-row" key={i}>
                <div className="nj-sk-item-cell">
                  <span className="nj-sk" style={{ width: 32, height: 32, flex: 'none' }} />
                  <div className="nj-sk-item-lines">
                    <span className="nj-sk" style={{ width: `${w}%`, height: 13 }} />
                    <span className="nj-sk" style={{ width: '42%', height: 11 }} />
                  </div>
                </div>
                <span className="nj-sk" style={{ width: '72%', height: 14 }} />
                <span className="nj-sk" style={{ width: '64%', height: 14 }} />
                <span className="nj-sk" style={{ width: '48%', height: 14 }} />
                <span className="nj-sk" style={{ width: '54%', height: 14 }} />
                <span className="nj-sk" style={{ width: '68%', height: 14 }} />
                <span className="nj-sk" style={{ width: '58%', height: 14 }} />
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="nj-sk-card nj-sk-toolbar" aria-hidden="true">
            <span className="nj-sk" style={{ width: 220, height: 32 }} />
            <span className="nj-sk" style={{ width: 132, height: 32 }} />
            <span className="nj-sk" style={{ width: 132, height: 32 }} />
            <span className="nj-sk" style={{ width: 116, height: 32 }} />
            <div className="nj-sk-toolbar-right">
              <span className="nj-sk" style={{ width: 60, height: 32 }} />
              <span className="nj-sk" style={{ width: 54, height: 32 }} />
            </div>
          </div>
          <div className="nj-sk-card nj-sk-card-flush" aria-hidden="true">
            <div className="nj-sk-table-head">
              {[84, 52, 56, 38, 38, 38, 44].map((w, i) => (
                <span className="nj-sk" key={i} style={{ width: w, height: 12 }} />
              ))}
            </div>
            {TABLE_ROW_WIDTHS.map((w, i) => (
              <div className="nj-sk-table-row" key={i}>
                <span className="nj-sk" style={{ width: `${w}%`, height: 14 }} />
                <span className="nj-sk" style={{ width: '68%', height: 14 }} />
                <span className="nj-sk" style={{ width: '60%', height: 14 }} />
                <span className="nj-sk" style={{ width: '44%', height: 14 }} />
                <span className="nj-sk" style={{ width: '50%', height: 14 }} />
                <span className="nj-sk" style={{ width: '44%', height: 14 }} />
                <span className="nj-sk" style={{ width: '56%', height: 14 }} />
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

export function TableAreaSkeleton(p: { label?: string; rows?: number }) {
  const rows = p.rows ?? 7;
  return (
    <div className="nj-sk-card nj-sk-card-flush nj-delayed" aria-busy="true">
      <div className="nj-sk-section-head">
        <span className="nj-status-pill" role="status">
          <span className="nj-spinner" aria-hidden="true" />
          {p.label ?? '正在整理数据…'}
        </span>
      </div>
      <div className="nj-sk-table-head" aria-hidden="true">
        {[84, 52, 56, 38, 38, 38, 44].map((w, i) => (
          <span className="nj-sk" key={i} style={{ width: w, height: 12 }} />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, i) => (
        <div className="nj-sk-table-row" key={i} aria-hidden="true">
          <span className="nj-sk" style={{ width: `${TABLE_ROW_WIDTHS[i % TABLE_ROW_WIDTHS.length]}%`, height: 14 }} />
          <span className="nj-sk" style={{ width: '68%', height: 14 }} />
          <span className="nj-sk" style={{ width: '60%', height: 14 }} />
          <span className="nj-sk" style={{ width: '44%', height: 14 }} />
          <span className="nj-sk" style={{ width: '50%', height: 14 }} />
          <span className="nj-sk" style={{ width: '44%', height: 14 }} />
          <span className="nj-sk" style={{ width: '56%', height: 14 }} />
        </div>
      ))}
    </div>
  );
}

export function BootLoadingCard(p: { label?: string }) {
  return (
    <section className="nj-boot-overlay iw-arco-controls">
      <div className="nj-boot-card">
        <div className="nj-boot-logo" aria-hidden="true">杰</div>
        <div className="nj-boot-name">杰威亚服饰</div>
        <div className="nj-boot-sub">业务管理系统</div>
        <div className="nj-boot-progress" aria-hidden="true">
          <div className="nj-boot-progress-fill" />
        </div>
        <div className="nj-boot-status" role="status">
          <span className="nj-spinner" aria-hidden="true" />
          <span>{p.label ?? '正在核对登录状态…'}</span>
        </div>
      </div>
    </section>
  );
}

export function ModalLoadingSkeleton(p: { variant?: 'form' | 'list'; label?: string; rows?: number }) {
  const variant = p.variant ?? 'form';
  const rows = p.rows ?? 4;
  return (
    <div className="nj-modal-skeleton" aria-busy="true">
      <div className="nj-modal-skeleton-status" role="status">
        <span className="nj-spinner nj-spinner-sm" aria-hidden="true" />
        <span>{p.label ?? '正在加载…'}</span>
      </div>
      {variant === 'list' ? (
        <div aria-hidden="true">
          {Array.from({ length: rows }).map((_, i) => (
            <div className="nj-modal-list-row" key={i}>
              <span className="nj-sk" style={{ width: `${55 + (i % 3) * 12}%`, height: 14 }} />
              <span className="nj-sk" style={{ width: 92, height: 13 }} />
            </div>
          ))}
        </div>
      ) : (
        <div className="nj-modal-skeleton" style={{ padding: 0 }} aria-hidden="true">
          <div className="nj-sk-field">
            <span className="nj-sk" style={{ width: 64, height: 12 }} />
            <span className="nj-sk" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="nj-modal-skeleton-row2">
            <div className="nj-sk-field">
              <span className="nj-sk" style={{ width: 52, height: 12 }} />
              <span className="nj-sk" style={{ width: '100%', height: 32 }} />
            </div>
            <div className="nj-sk-field">
              <span className="nj-sk" style={{ width: 58, height: 12 }} />
              <span className="nj-sk" style={{ width: '100%', height: 32 }} />
            </div>
          </div>
          <div className="nj-sk-field">
            <span className="nj-sk" style={{ width: 48, height: 12 }} />
            <span className="nj-sk" style={{ width: '100%', height: 56 }} />
          </div>
        </div>
      )}
    </div>
  );
}

export function AccountMenuSkeleton(p: { label?: string }) {
  return (
    <div className="nj-account-skeleton" role="status" aria-label={p.label ?? '正在加载账号菜单…'}>
      <span className="nj-sk nj-sk-pill" style={{ width: 24, height: 24 }} aria-hidden="true" />
      <span className="nj-sk" style={{ width: 88, height: 14 }} aria-hidden="true" />
    </div>
  );
}

export function InlineLoadingNotice(p: { label?: string; onCancel?: () => void; cancelLabel?: string }) {
  return (
    <div className="nj-inline-loading" role="status">
      <span className="nj-spinner nj-spinner-sm" aria-hidden="true" />
      <span>{p.label ?? '正在读取资料…'}</span>
      {p.onCancel && (
        <button type="button" className="btn ghost" onClick={p.onCancel}>
          {p.cancelLabel ?? '取消'}
        </button>
      )}
    </div>
  );
}

export function isDocumentFormRoute(route: string): boolean {
  return route === 'sales/new'
    || route.startsWith('sales/edit/')
    || route.startsWith('sales/view/')
    || route === 'transfer/new'
    || route.startsWith('transfer/view/')
    || route === 'purchase/new'
    || route.startsWith('purchase/edit/')
    || route.startsWith('purchase/view/')
    || route === 'replenish/new'
    || route.startsWith('replenish/view/');
}

function el(tag: string, className?: string, style?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (style) node.setAttribute('style', style);
  return node;
}

/** Imperative skeleton renderer for runtime-host route transitions (matches PageLoadingSkeleton 1:1). */
export function renderRouteLoadingSkeleton(host: HTMLElement, route: string, caption: string, message = '正在加载页面…'): void {
  const variant: PageSkeletonVariant = isDocumentFormRoute(route) ? 'form' : 'table';
  const safeCaption = typeof caption === 'string' && caption ? caption : '业务页面';
  const titleText = safeCaption.includes(' / ') ? safeCaption.split(' / ').slice(-1)[0]! : safeCaption;
  const section = el('section', 'nj-page-skeleton nj-delayed');
  section.setAttribute('aria-busy', 'true');

  const progress = el('div', 'nj-top-progress');
  progress.setAttribute('aria-hidden', 'true');
  progress.append(el('div', 'nj-top-progress-bar'));
  section.append(progress);

  const head = el('div', 'nj-page-skeleton-head');
  const left = el('div', 'nj-page-skeleton-left');
  const title = el('h1', 'nj-page-skeleton-title');
  title.textContent = titleText;
  const pill = el('span', 'nj-status-pill');
  pill.setAttribute('role', 'status');
  const spinner = el('span', 'nj-spinner');
  spinner.setAttribute('aria-hidden', 'true');
  pill.append(spinner, document.createTextNode(message));
  left.append(title, pill);

  const actions = el('div', 'nj-page-skeleton-actions');
  actions.setAttribute('aria-hidden', 'true');
  actions.append(el('span', 'nj-sk', 'width:68px;height:32px'), el('span', 'nj-sk', 'width:80px;height:32px'));
  head.append(left, actions);
  section.append(head);

  if (variant === 'form') {
    const formCard = el('div', 'nj-sk-card');
    formCard.setAttribute('aria-hidden', 'true');
    const grid = el('div', 'nj-sk-form-grid');
    for (const w of [52, 64, 58, 48, 60, 54]) {
      const f = el('div', 'nj-sk-field');
      f.append(el('span', 'nj-sk', `width:${w}px;height:12px`), el('span', 'nj-sk', 'width:100%;height:32px'));
      grid.append(f);
    }
    const wide = el('div', 'nj-sk-field nj-sk-field-wide');
    wide.append(el('span', 'nj-sk', 'width:42px;height:12px'), el('span', 'nj-sk', 'width:100%;height:32px'));
    grid.append(wide);
    formCard.append(grid);
    section.append(formCard);

    const tableCard = el('div', 'nj-sk-card nj-sk-card-flush');
    tableCard.setAttribute('aria-hidden', 'true');
    const secHead = el('div', 'nj-sk-section-head');
    secHead.append(el('span', 'nj-sk', 'width:84px;height:16px'));
    const secActs = el('div', 'nj-page-skeleton-actions');
    secActs.append(el('span', 'nj-sk', 'width:88px;height:28px'), el('span', 'nj-sk', 'width:76px;height:28px'));
    secHead.append(secActs);
    tableCard.append(secHead);

    const thead = el('div', 'nj-sk-table-head');
    for (const w of [76, 48, 52, 36, 40, 48, 44]) thead.append(el('span', 'nj-sk', `width:${w}px;height:12px`));
    tableCard.append(thead);

    for (const w of FORM_ROW_WIDTHS) {
      const row = el('div', 'nj-sk-table-row');
      const item = el('div', 'nj-sk-item-cell');
      item.append(el('span', 'nj-sk', 'width:32px;height:32px;flex:none'));
      const lines = el('div', 'nj-sk-item-lines');
      lines.append(el('span', 'nj-sk', `width:${w}%;height:13px`), el('span', 'nj-sk', 'width:42%;height:11px'));
      item.append(lines);
      row.append(item);
      for (const cw of ['72%', '64%', '48%', '54%', '68%', '58%']) row.append(el('span', 'nj-sk', `width:${cw};height:14px`));
      tableCard.append(row);
    }
    section.append(tableCard);
  } else {
    const toolbar = el('div', 'nj-sk-card nj-sk-toolbar');
    toolbar.setAttribute('aria-hidden', 'true');
    for (const w of [220, 132, 132, 116]) toolbar.append(el('span', 'nj-sk', `width:${w}px;height:32px`));
    const right = el('div', 'nj-sk-toolbar-right');
    right.append(el('span', 'nj-sk', 'width:60px;height:32px'), el('span', 'nj-sk', 'width:54px;height:32px'));
    toolbar.append(right);
    section.append(toolbar);

    const tableCard = el('div', 'nj-sk-card nj-sk-card-flush');
    tableCard.setAttribute('aria-hidden', 'true');
    const thead = el('div', 'nj-sk-table-head');
    for (const w of [84, 52, 56, 38, 38, 38, 44]) thead.append(el('span', 'nj-sk', `width:${w}px;height:12px`));
    tableCard.append(thead);

    for (const w of TABLE_ROW_WIDTHS) {
      const row = el('div', 'nj-sk-table-row');
      row.append(el('span', 'nj-sk', `width:${w}%;height:14px`));
      for (const cw of ['68%', '60%', '44%', '50%', '44%', '56%']) row.append(el('span', 'nj-sk', `width:${cw};height:14px`));
      tableCard.append(row);
    }
    section.append(tableCard);
  }

  host.replaceChildren(section);
}
