import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import { ACCOUNT_GROUP_SHORT_LABELS, formatMoney } from '../../../finance/client.ts';
import { SourceDate } from '../documents/source-controls.tsx';

export interface FinanceSelectOption {
  readonly value: string; readonly label: string; readonly searchText?: string | undefined;
  readonly badge?: string | undefined; readonly badgeTone?: 'info' | 'warn' | 'ok' | 'crit' | 'neutral' | undefined;
  readonly meta?: string | undefined; readonly metaTone?: 'ap' | 'ar' | 'muted' | undefined;
  readonly group?: string | undefined; readonly muted?: boolean | undefined; readonly disabled?: boolean | undefined;
}
export interface FinancePillItem<T extends string> { readonly value: T; readonly label: string; readonly tone?: 'primary' | 'danger' | undefined; }
type PopupBox = { readonly left: number; readonly width: number; readonly top?: number; readonly bottom?: number };

function computeBox(host: HTMLElement, minWidth: number): PopupBox {
  const r = host.getBoundingClientRect(), vw = window.innerWidth || 1280, vh = window.innerHeight || 800;
  const width = Math.min(Math.max(r.width, minWidth), Math.max(220, vw - 16));
  const left = Math.max(8, Math.min(r.left, vw - width - 8));
  return vh - r.bottom - 8 < 260 && r.top - 8 > vh - r.bottom - 8
    ? { left, width, bottom: Math.max(8, vh - r.top + 4) }
    : { left, width, top: Math.max(8, r.bottom + 4) };
}

function highlightText(text: string, term: string): ReactNode {
  if (!term) return text;
  const lt = text.toLocaleLowerCase(), lq = term.toLocaleLowerCase();
  let start = 0, idx = lt.indexOf(lq, start);
  if (idx === -1) return text;
  const parts: ReactNode[] = [];
  while (idx !== -1) {
    if (idx > start) parts.push(text.slice(start, idx));
    parts.push(<mark key={idx} className="fin-hit">{text.slice(idx, idx + term.length)}</mark>);
    start = idx + term.length; idx = lt.indexOf(lq, start);
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

export function FinanceDateInput(p: {
  readonly label: string; readonly value: string; readonly onChange: (value: string) => void;
  readonly required?: boolean | undefined; readonly disabled?: boolean | undefined;
  readonly width?: number | string | undefined; readonly size?: 'sm' | 'lg' | undefined; readonly variant?: 'muted' | 'white' | undefined;
}) {
  const cls = ['fin-date-host', p.size === 'lg' ? 'is-lg' : '', p.variant === 'white' ? 'is-white' : ''].filter(Boolean).join(' ');
  return (
    <span className={cls} style={p.width !== undefined ? { width: p.width } : undefined}>
      <SourceDate label={p.label} value={p.value} change={p.onChange} {...(p.required !== undefined ? { required: p.required } : {})} {...(p.disabled !== undefined ? { disabled: p.disabled } : {})} />
    </span>
  );
}

export function FinancePillTabs<T extends string>(p: {
  readonly items: readonly FinancePillItem<T>[]; readonly value: T | null; readonly onChange: (value: T) => void;
  readonly size?: 'sm' | 'inline' | 'block' | undefined; readonly disabled?: boolean | undefined; readonly ariaLabel?: string | undefined;
}) {
  const mode = p.size ?? 'sm';
  const cls = mode === 'inline' ? 'fin-pills is-inline' : mode === 'block' ? 'fin-pills is-block' : 'fin-pills';
  return (
    <div className={cls} role="tablist" aria-label={p.ariaLabel}>
      {p.items.map(item => {
        const active = item.value === p.value;
        const btnCls = ['fin-pill-btn', active ? 'active' : '', active && item.tone === 'danger' ? 'is-danger' : ''].filter(Boolean).join(' ');
        return <button key={item.value} type="button" role="tab" aria-selected={active} className={btnCls} disabled={p.disabled} onClick={() => { if (!p.disabled && item.value !== p.value) p.onChange(item.value); }}>{item.label}</button>;
      })}
    </div>
  );
}

export function FinanceAmountInput(p: {
  readonly value: string; readonly onChange: (value: string) => void; readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined; readonly ariaLabel?: string | undefined; readonly autoFocus?: boolean | undefined;
}) {
  const trimmed = p.value.trim(), isNeg = trimmed.startsWith('-') && trimmed !== '-';
  return (
    <div className={`fin-amt-wrap${isNeg ? ' is-neg' : ''}${p.disabled ? ' is-disabled' : ''}`}>
      <span className="fin-amt-prefix" aria-hidden="true">¥</span>
      <input type="text" inputMode="decimal" className="fin-amt-input" value={p.value} disabled={p.disabled} autoFocus={p.autoFocus} placeholder={p.placeholder ?? '0.00'} aria-label={p.ariaLabel ?? '金额'} onChange={e => p.onChange(e.target.value)} />
    </div>
  );
}

export function FinanceDrawer(p: {
  readonly title: string; readonly badge?: ReactNode; readonly headerExtra?: ReactNode; readonly headerActions?: ReactNode;
  readonly footerLeft?: ReactNode; readonly footerRight?: ReactNode; readonly wide?: boolean | undefined; readonly readOnly?: boolean | undefined;
  readonly closeDisabled?: boolean | undefined; readonly onClose: () => void; readonly children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !p.closeDisabled) p.onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [p.closeDisabled, p.onClose]);

  return (
    <div className="fin-drawer-backdrop" onClick={() => { if (!p.closeDisabled) p.onClose(); }}>
      <div className={`fin-drawer${p.wide ? ' is-wide' : ''}${p.readOnly ? ' is-readonly' : ''}`} role="dialog" aria-modal="true" aria-label={p.title} onClick={e => e.stopPropagation()}>
        <div className="fin-drawer-head">
          <div className="fin-drawer-head-top">
            <h2>{p.title}{p.badge}</h2>
            <div className="fin-actions">{p.headerActions}<button type="button" className="fin-drawer-close" aria-label="关闭抽屉" disabled={p.closeDisabled} onClick={p.onClose}>✕</button></div>
          </div>
          {p.headerExtra && <div className="fin-drawer-head-extra">{p.headerExtra}</div>}
        </div>
        <div className="fin-drawer-body">{p.children}</div>
        {(p.footerLeft || p.footerRight) && (
          <div className="fin-drawer-foot">
            <div className="fin-drawer-foot-left">{p.footerLeft}</div>
            <div className="fin-drawer-foot-right">{p.footerRight}</div>
          </div>
        )}
      </div>
    </div>
  );
}

export function FinanceSearchSelect(p: {
  readonly options: readonly FinanceSelectOption[]; readonly value: string; readonly onChange: (value: string) => void;
  readonly allLabel?: string | undefined; readonly allRowLabel?: string | undefined; readonly allMeta?: string | undefined;
  readonly placeholder?: string | undefined; readonly searchPlaceholder?: string | undefined; readonly searchable?: boolean | undefined;
  readonly clearable?: boolean | undefined; readonly showSelectedBadge?: boolean | undefined; readonly toolbarHint?: string | undefined;
  readonly toolbarActionLabel?: string | undefined; readonly onToolbarAction?: ((searchText: string) => void) | undefined;
  readonly onSubmitSearch?: ((searchText: string) => void) | undefined; readonly emptyMessage?: string | undefined;
  readonly popupMinWidth?: number | undefined; readonly width?: number | string | undefined; readonly size?: 'sm' | 'lg' | undefined;
  readonly disabled?: boolean | undefined; readonly variant?: 'muted' | 'white' | undefined; readonly ariaLabel?: string | undefined;
}) {
  const {
    options, value, onChange, allLabel, allRowLabel, allMeta, placeholder = '请选择', searchPlaceholder = '输入名称、编码或尾号搜索…',
    searchable = true, clearable = false, showSelectedBadge = false, toolbarHint, toolbarActionLabel, onToolbarAction, onSubmitSearch,
    emptyMessage = '无匹配项', popupMinWidth = 280, width, size = 'sm', disabled = false, variant = 'muted', ariaLabel,
  } = p;
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [activeIdx, setActiveIdx] = useState(-1);
  const [box, setBox] = useState<PopupBox>({ left: 0, width: popupMinWidth, top: 0 });
  const hostRef = useRef<HTMLDivElement | null>(null), popupRef = useRef<HTMLDivElement | null>(null), searchInputRef = useRef<HTMLInputElement | null>(null);
  const selectedOption = useMemo(() => (value ? options.find(o => o.value === value) ?? null : null), [options, value]);
  const trimmed = query.trim();
  const filtered = useMemo(() => {
    if (!trimmed) return options;
    const needle = trimmed.toLocaleLowerCase();
    return options.filter(o => (o.searchText ?? `${o.label} ${o.badge ?? ''} ${o.meta ?? ''}`).toLocaleLowerCase().includes(needle));
  }, [options, trimmed]);

  const close = () => { setOpen(false); setQuery(''); setActiveIdx(-1); };
  const openPopup = () => {
    if (disabled) return;
    if (hostRef.current) setBox(computeBox(hostRef.current, popupMinWidth));
    setOpen(true); setActiveIdx(-1);
    if (searchable) requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }));
  };

  useEffect(() => { if (disabled && open) close(); }, [disabled, open]);
  useLayoutEffect(() => {
    if (!open || !hostRef.current) return;
    const sync = () => { if (hostRef.current) setBox(computeBox(hostRef.current, popupMinWidth)); };
    sync();
    const onPointer = (e: PointerEvent) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if ((hostRef.current && path.includes(hostRef.current)) || (popupRef.current && path.includes(popupRef.current))) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    const onScroll = (e: Event) => { if (popupRef.current && e.target instanceof Node && popupRef.current.contains(e.target)) return; sync(); };
    document.addEventListener('pointerdown', onPointer, true); document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', sync); window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true); document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', sync); window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, popupMinWidth]);

  const commit = (nextVal: string) => { onChange(nextVal); close(); };
  const moveHighlight = (delta: 1 | -1) => {
    const n = filtered.length; if (n === 0) return;
    for (let step = 1; step <= n; step++) {
      const next = activeIdx < 0 ? (delta > 0 ? step - 1 : n - step) : (activeIdx + delta * step + n * step) % n;
      if (!filtered[next]?.disabled) { setActiveIdx(next); return; }
    }
  };
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveHighlight(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveHighlight(-1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIdx >= 0 && filtered[activeIdx] && !filtered[activeIdx]!.disabled) commit(filtered[activeIdx]!.value);
      else if (onSubmitSearch) { const kw = query.trim(); close(); onSubmitSearch(kw); }
      else if (filtered.length === 1 && !filtered[0]!.disabled) commit(filtered[0]!.value);
    } else if (e.key === 'Tab') close();
  };

  const displayText = selectedOption ? selectedOption.label : (allLabel ?? placeholder);
  const isPlaceholder = !selectedOption && !allLabel, canClear = clearable && !disabled && selectedOption !== null;
  const triggerCls = ['fin-picker-trigger', variant === 'white' ? 'is-white' : '', size === 'lg' ? 'is-lg' : '', open ? 'is-open' : '', disabled ? 'is-disabled' : ''].filter(Boolean).join(' ');
  let lastGroup: string | undefined;

  return (
    <div ref={hostRef} className="fin-picker" style={width !== undefined ? { width } : undefined}>
      <button type="button" role="combobox" aria-label={ariaLabel ?? allLabel ?? placeholder} aria-expanded={open} aria-haspopup="listbox" disabled={disabled} className={triggerCls} title={displayText} onClick={() => { if (open) close(); else openPopup(); }}>
        <span className={`fin-picker-val${isPlaceholder ? ' is-ph' : ''}`}>{displayText}</span>
        {showSelectedBadge && selectedOption?.badge && <span className={`fin-tag sm ${selectedOption.badgeTone ?? 'neutral'}`}>{selectedOption.badge}</span>}
        {canClear && <span role="button" tabIndex={-1} className="fin-picker-clear" aria-label={`清除${displayText}`} onMouseDown={e => e.preventDefault()} onClick={e => { e.stopPropagation(); onChange(''); }}>×</span>}
        <span className="fin-picker-caret" aria-hidden="true"><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">{open ? <path d="M2.5 7.5L6 4l3.5 3.5" /> : <path d="M2.5 4.5L6 8l3.5-3.5" />}</svg></span>
      </button>
      {open && typeof document !== 'undefined' && createPortal(
        <div ref={popupRef} className="fin-picker-menu" role="dialog" aria-label={ariaLabel ?? placeholder} style={{ left: `${box.left}px`, width: `${box.width}px`, ...(box.top !== undefined ? { top: `${box.top}px` } : {}), ...(box.bottom !== undefined ? { bottom: `${box.bottom}px` } : {}) }}>
          {searchable && <div className="fin-picker-search-wrap"><input ref={searchInputRef} type="text" className="fin-picker-search" value={query} autoComplete="off" placeholder={searchPlaceholder} aria-label={`搜索${ariaLabel ?? placeholder}`} onKeyDown={handleSearchKeyDown} onChange={e => { setQuery(e.target.value); setActiveIdx(-1); }} /></div>}
          {(toolbarHint || toolbarActionLabel) && (
            <div className="fin-picker-toolbar">
              <span>{trimmed ? `匹配 ${filtered.length} 项` : (toolbarHint ?? `共 ${options.length} 项`)}</span>
              {toolbarActionLabel && onToolbarAction && <button type="button" className="fin-picker-link" onMouseDown={e => e.preventDefault()} onClick={() => { const kw = query.trim(); close(); onToolbarAction(kw); }}>{toolbarActionLabel}</button>}
            </div>
          )}
          <div className="fin-picker-list" role="listbox">
            {allLabel && !trimmed && (
              <button type="button" role="option" aria-selected={value === ''} className={`fin-picker-opt${value === '' ? ' is-selected' : ''}`} onMouseDown={e => e.preventDefault()} onClick={() => commit('')}>
                <span className="fin-picker-opt-left"><span className="fin-picker-check">{value === '' ? '✓' : ''}</span><span className="fin-picker-opt-label">{allRowLabel ?? allLabel}</span></span>
                {allMeta && <span className="fin-picker-opt-meta">{allMeta}</span>}
              </button>
            )}
            {filtered.map((opt, idx) => {
              const showSep = !trimmed && opt.group && opt.group !== lastGroup;
              if (opt.group) lastGroup = opt.group;
              const isSel = opt.value === value;
              return (
                <div key={opt.value}>
                  {showSep && <div className="fin-picker-group">{opt.group}</div>}
                  <button type="button" role="option" aria-selected={isSel} disabled={opt.disabled === true} className={`fin-picker-opt${isSel ? ' is-selected' : ''}${idx === activeIdx ? ' is-active' : ''}`} onMouseEnter={() => setActiveIdx(idx)} onMouseDown={e => e.preventDefault()} onClick={() => !opt.disabled && commit(opt.value)}>
                    <span className="fin-picker-opt-left"><span className="fin-picker-check">{isSel ? '✓' : ''}</span><span className={`fin-picker-opt-label${opt.muted ? ' fin-muted' : ''}`} title={opt.label}>{highlightText(opt.label, trimmed)}</span></span>
                    <span className="fin-picker-opt-right">{opt.badge && <span className={`fin-tag sm ${opt.badgeTone ?? 'neutral'}`}>{opt.badge}</span>}{opt.meta && <span className={`fin-picker-opt-meta ${opt.metaTone ?? ''}`}>{opt.meta}</span>}</span>
                  </button>
                </div>
              );
            })}
            {filtered.length === 0 && <div className="fin-picker-empty">{emptyMessage}</div>}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

export function buildAccountOptions(refs: FinanceReferencesResult | null, opts?: { readonly showBalance?: boolean; readonly includeDisabled?: boolean; readonly alwaysIncludeAccountId?: string; readonly alwaysIncludeAccountIds?: readonly string[] }): readonly FinanceSelectOption[] {
  if (!refs) return [];
  const showBalance = opts?.showBalance ?? false, includeDisabled = opts?.includeDisabled ?? true;
  const alwaysSet = new Set<string>([...(opts?.alwaysIncludeAccountId ? [opts.alwaysIncludeAccountId] : []), ...(opts?.alwaysIncludeAccountIds ?? []).filter(Boolean)]);
  return refs.accounts.filter(a => alwaysSet.has(a.id) || includeDisabled || a.enabled).map(a => {
    const grpLabel = ACCOUNT_GROUP_SHORT_LABELS[a.group];
    return { value: a.id, label: a.enabled ? a.name : `${a.name}（已停用）`, searchText: `${a.name} ${a.paymentMethodName} ${grpLabel}`, badge: grpLabel, badgeTone: 'neutral' as const, meta: showBalance ? `¥${formatMoney(a.currentBalance)}` : undefined, muted: !a.enabled };
  });
}
