import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import { formatMoney } from '../../../finance/client.ts';
import { SourceDate } from '../documents/source-controls.tsx';

export interface FinanceSelectOption {
  readonly value: string;
  readonly label: string;
  readonly searchText?: string | undefined;
  readonly badge?: string | undefined;
  readonly badgeTone?: 'info' | 'warn' | 'ok' | 'crit' | 'neutral' | undefined;
  readonly meta?: string | undefined;
  readonly metaTone?: 'ap' | 'ar' | 'muted' | undefined;
  readonly group?: string | undefined;
  readonly muted?: boolean | undefined;
  readonly disabled?: boolean | undefined;
}

type PopupBox = { readonly left: number; readonly width: number; readonly top?: number; readonly bottom?: number };

function computeBox(host: HTMLElement, minWidth: number): PopupBox {
  const r = host.getBoundingClientRect(), vw = window.innerWidth || 1280, vh = window.innerHeight || 800;
  const width = Math.min(Math.max(r.width, minWidth), Math.max(200, vw - 16));
  const left = Math.max(8, Math.min(r.left, vw - width - 8));
  return vh - r.bottom - 8 < 240 && r.top - 8 > vh - r.bottom - 8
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
    parts.push(<mark key={idx} className="fin-fms-hit">{text.slice(idx, idx + term.length)}</mark>);
    start = idx + term.length;
    idx = lt.indexOf(lq, start);
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

export function FinanceDateInput(p: {
  readonly label: string; readonly value: string; readonly onChange: (value: string) => void;
  readonly required?: boolean | undefined; readonly disabled?: boolean | undefined; readonly width?: number | string | undefined;
}) {
  return (
    <span className="fin-date-host" style={p.width !== undefined ? { width: p.width } : undefined}>
      <SourceDate label={p.label} value={p.value} change={p.onChange} {...(p.required !== undefined ? { required: p.required } : {})} {...(p.disabled !== undefined ? { disabled: p.disabled } : {})} />
    </span>
  );
}

export function FinanceSingleSelect(p: {
  readonly options: readonly FinanceSelectOption[]; readonly value: string; readonly onChange: (value: string) => void;
  readonly allLabel?: string | undefined; readonly allRowLabel?: string | undefined; readonly allMeta?: string | undefined;
  readonly placeholder?: string | undefined; readonly searchPlaceholder?: string | undefined;
  readonly searchable?: boolean | undefined; readonly clearable?: boolean | undefined;
  readonly toolbarHint?: string | undefined; readonly toolbarActionLabel?: string | undefined;
  readonly onToolbarAction?: ((searchText: string) => void) | undefined; readonly onSubmitSearch?: ((searchText: string) => void) | undefined;
  readonly emptyMessage?: string | undefined; readonly popupMinWidth?: number | undefined;
  readonly width?: number | string | undefined; readonly disabled?: boolean | undefined;
  readonly variant?: 'muted' | 'white' | undefined; readonly ariaLabel?: string | undefined;
  readonly inputRef?: React.RefObject<HTMLInputElement | null> | undefined;
}) {
  const {
    options, value, onChange, allLabel, allRowLabel, allMeta,
    placeholder = '请选择', searchPlaceholder = '搜索…', searchable = true, clearable = true,
    toolbarHint, toolbarActionLabel, onToolbarAction, onSubmitSearch, emptyMessage = '无匹配项',
    popupMinWidth = 280, width, disabled = false, variant = 'muted', ariaLabel, inputRef: extRef,
  } = p;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(-1);
  const [box, setBox] = useState<PopupBox>({ left: 0, width: popupMinWidth, top: 0 });
  const hostRef = useRef<HTMLDivElement | null>(null), popupRef = useRef<HTMLDivElement | null>(null), localInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = extRef ?? localInputRef;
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
    if (searchable) requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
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
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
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
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) openPopup(); else moveHighlight(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (!open) openPopup(); else moveHighlight(-1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && activeIdx >= 0 && filtered[activeIdx] && !filtered[activeIdx]!.disabled) commit(filtered[activeIdx]!.value);
      else if (onSubmitSearch) { const kw = query.trim(); close(); onSubmitSearch(kw); }
      else if (open && filtered.length === 1 && !filtered[0]!.disabled) commit(filtered[0]!.value);
    } else if (e.key === 'Tab' && open) close();
  };

  const showTag = selectedOption !== null || (!open && !!allLabel);
  const tagText = selectedOption ? selectedOption.label : (allLabel ?? '');
  const canClearSelected = clearable && !disabled && selectedOption !== null;
  const triggerCls = ['fin-fms-trigger', variant === 'white' ? 'is-white' : '', showTag ? 'has-tag' : '', open ? 'is-open' : '', disabled ? 'is-disabled' : ''].filter(Boolean).join(' ');
  let lastGroup: string | undefined;

  return (
    <div ref={hostRef} className="fin-fms-host" style={width !== undefined ? { width } : undefined}>
      <div className={triggerCls} title={selectedOption?.label ?? allLabel ?? placeholder} onClick={() => { if (disabled) return; if (!open) openPopup(); else if (searchable) inputRef.current?.focus({ preventScroll: true }); else close(); }}>
        <div className="fin-fms-field">
          {showTag && !trimmed && (
            <span className={`fin-fms-tag ${selectedOption ? '' : 'is-all'}`}>
              <span className="fin-fms-tag-label">{tagText}</span>
              {canClearSelected && <button type="button" className="fin-fms-tag-close" aria-label={`清除${tagText}`} onMouseDown={e => e.preventDefault()} onClick={e => { e.stopPropagation(); onChange(''); }}>×</button>}
            </span>
          )}
          {searchable ? (
            <input ref={inputRef} type="text" role="combobox" aria-label={ariaLabel ?? placeholder} aria-expanded={open} aria-haspopup="listbox" className="fin-fms-input" disabled={disabled} autoComplete="off" value={query} placeholder={showTag ? (open ? searchPlaceholder : '') : (open ? searchPlaceholder : placeholder)} onFocus={() => { if (!open && !disabled) openPopup(); }} onKeyDown={handleKeyDown} onChange={e => { if (!open && !disabled) openPopup(); setQuery(e.target.value); setActiveIdx(-1); }} />
          ) : (!showTag && <span className="fin-fms-ph">{placeholder}</span>)}
        </div>
        <span className="fin-fms-caret" aria-hidden="true">
          <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            {open ? <path d="M2.5 7.5L6 4l3.5 3.5" /> : <path d="M2.5 4.5L6 8l3.5-3.5" />}
          </svg>
        </span>
      </div>
      {open && typeof document !== 'undefined' && createPortal(
        <div ref={popupRef} className="fin-fms-popup" role="dialog" aria-label={ariaLabel ?? placeholder} style={{ left: `${box.left}px`, width: `${box.width}px`, ...(box.top !== undefined ? { top: `${box.top}px` } : {}), ...(box.bottom !== undefined ? { bottom: `${box.bottom}px` } : {}) }}>
          {(toolbarHint || toolbarActionLabel) && (
            <div className="fin-fms-toolbar">
              <span>{trimmed ? `匹配 ${filtered.length} 项` : (toolbarHint ?? `共 ${options.length} 项`)}</span>
              {toolbarActionLabel && onToolbarAction && <button type="button" className="fin-fms-link" onMouseDown={e => e.preventDefault()} onClick={() => { const kw = query.trim(); close(); onToolbarAction(kw); }}>{toolbarActionLabel}</button>}
            </div>
          )}
          <div className="fin-fms-list" role="listbox">
            {allLabel && !trimmed && (
              <button type="button" role="option" aria-selected={value === ''} className={`fin-fms-row ${value === '' ? 'is-selected' : ''}`} onMouseDown={e => e.preventDefault()} onClick={() => commit('')}>
                <span className="fin-fms-row-left"><span className="fin-fms-check">{value === '' ? '✓' : ''}</span><span className="fin-fms-row-label">{allRowLabel ?? allLabel}</span></span>
                {allMeta && <span className="fin-fms-row-meta">{allMeta}</span>}
              </button>
            )}
            {filtered.map((opt, idx) => {
              const showSep = !trimmed && opt.group && opt.group !== lastGroup;
              if (opt.group) lastGroup = opt.group;
              const isSel = opt.value === value;
              return (
                <div key={opt.value}>
                  {showSep && <div className="fin-fms-group-sep">{opt.group}</div>}
                  <button type="button" role="option" aria-selected={isSel} disabled={opt.disabled === true} className={`fin-fms-row ${isSel ? 'is-selected' : ''} ${idx === activeIdx ? 'is-active' : ''}`} onMouseEnter={() => setActiveIdx(idx)} onMouseDown={e => e.preventDefault()} onClick={() => !opt.disabled && commit(opt.value)}>
                    <span className="fin-fms-row-left">
                      <span className="fin-fms-check">{isSel ? '✓' : ''}</span>
                      {opt.badge && <span className={`fin-tag sm ${opt.badgeTone ?? 'neutral'}`}>{opt.badge}</span>}
                      <span className={`fin-fms-row-label ${opt.muted ? 'fin-muted' : ''}`} title={opt.label}>{highlightText(opt.label, trimmed)}</span>
                    </span>
                    {opt.meta && <span className={`fin-fms-row-meta ${opt.metaTone ?? ''}`}>{opt.meta}</span>}
                  </button>
                </div>
              );
            })}
            {filtered.length === 0 && <div className="fin-fms-empty">{emptyMessage}</div>}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

const METHOD_BADGE_TONE: Readonly<Record<string, 'info' | 'warn' | 'ok' | 'neutral'>> = { 转账: 'info', 微信: 'ok', 支付宝: 'info', 商场收银台: 'warn', 现金: 'neutral', 其它: 'neutral' };

export function buildAccountOptions(refs: FinanceReferencesResult | null, opts?: { readonly paymentMethodId?: string; readonly showBalance?: boolean; readonly includeDisabled?: boolean; readonly alwaysIncludeAccountId?: string; readonly alwaysIncludeAccountIds?: readonly string[] }): readonly FinanceSelectOption[] {
  if (!refs) return [];
  const methodId = opts?.paymentMethodId ?? '', showBalance = opts?.showBalance ?? false, includeDisabled = opts?.includeDisabled ?? true;
  const alwaysSet = new Set<string>([...(opts?.alwaysIncludeAccountId ? [opts.alwaysIncludeAccountId] : []), ...(opts?.alwaysIncludeAccountIds ?? []).filter(Boolean)]);
  return refs.accounts
    .filter(a => alwaysSet.has(a.id) || ((includeDisabled || a.enabled) && (!methodId || a.paymentMethodId === methodId)))
    .map(a => ({
      value: a.id,
      label: a.enabled ? a.name : `${a.name}（已停用）`,
      searchText: `${a.name} ${a.paymentMethodName}`,
      badge: methodId ? undefined : a.paymentMethodName,
      badgeTone: METHOD_BADGE_TONE[a.paymentMethodName] ?? 'neutral',
      meta: showBalance ? `¥${formatMoney(a.currentBalance)}` : undefined,
      muted: !a.enabled,
    }));
}

export function buildPaymentMethodOptions(refs: FinanceReferencesResult | null): readonly FinanceSelectOption[] {
  if (!refs) return [];
  const rawMethods = refs.paymentMethods?.length
    ? refs.paymentMethods
    : Array.from(new Map(refs.accounts.map(a => [a.paymentMethodId, { id: a.paymentMethodId, name: a.paymentMethodName, enabled: true }])).values());
  const counts = new Map<string, number>();
  for (const a of refs.accounts) counts.set(a.paymentMethodId, (counts.get(a.paymentMethodId) ?? 0) + 1);
  return rawMethods.map(m => ({ value: m.id, label: m.name, meta: `${counts.get(m.id) ?? 0} 户` }));
}

export function FinanceAccountPair(p: {
  readonly refs: FinanceReferencesResult | null; readonly paymentMethodId: string; readonly accountId: string;
  readonly onChange: (next: { paymentMethodId: string; accountId: string }) => void; readonly mode: 'filter' | 'editor';
  readonly disabled?: boolean | undefined; readonly methodWidth?: number | string | undefined; readonly accountWidth?: number | string | undefined;
}) {
  const { refs, paymentMethodId, accountId, onChange, mode, disabled = false } = p;
  const methodOptions = useMemo(() => buildPaymentMethodOptions(refs), [refs]);
  const accountOptions = useMemo(() => buildAccountOptions(refs, { paymentMethodId, showBalance: mode === 'editor', includeDisabled: mode === 'filter', alwaysIncludeAccountId: accountId }), [refs, paymentMethodId, mode, accountId]);
  const selectedMethodName = methodOptions.find(m => m.value === paymentMethodId)?.label;

  const handleMethodChange = (nextMethodId: string) => {
    if (!nextMethodId) { onChange({ paymentMethodId: '', accountId: '' }); return; }
    const matching = (refs?.accounts ?? []).filter(a => a.paymentMethodId === nextMethodId && (mode === 'filter' || a.enabled));
    if (matching.some(a => a.id === accountId)) onChange({ paymentMethodId: nextMethodId, accountId });
    else if (mode === 'editor' && matching.length === 1) onChange({ paymentMethodId: nextMethodId, accountId: matching[0]!.id });
    else onChange({ paymentMethodId: nextMethodId, accountId: '' });
  };
  const handleAccountChange = (nextAccountId: string) => {
    if (!nextAccountId) { onChange({ paymentMethodId, accountId: '' }); return; }
    const acc = refs?.accounts.find(a => a.id === nextAccountId);
    onChange({ paymentMethodId: acc ? acc.paymentMethodId : paymentMethodId, accountId: nextAccountId });
  };

  return (
    <div className="fin-pay-pair">
      <FinanceSingleSelect options={methodOptions} value={paymentMethodId} onChange={handleMethodChange} allLabel={mode === 'filter' ? '全部支付方式' : undefined} placeholder="支付方式" searchable={false} width={p.methodWidth ?? (mode === 'filter' ? 126 : 148)} popupMinWidth={200} disabled={disabled} ariaLabel="支付方式" />
      <FinanceSingleSelect options={accountOptions} value={accountId} onChange={handleAccountChange} allLabel={mode === 'filter' ? '全部资金账户' : undefined} placeholder="资金账户（直搜尾号/名称）" searchPlaceholder="直搜尾号/名称…" toolbarHint={paymentMethodId && selectedMethodName ? `已按「${selectedMethodName}」缩小 · 共 ${accountOptions.length} 户` : `不选方式也能直搜全部 ${accountOptions.length} 户（选中自动反填方式）`} width={p.accountWidth ?? (mode === 'filter' ? 228 : 290)} popupMinWidth={330} disabled={disabled} ariaLabel="资金账户" />
    </div>
  );
}
