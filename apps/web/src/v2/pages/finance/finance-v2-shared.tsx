import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Tabs } from '@arco-design/web-react';
import type { FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import { ACCOUNT_GROUP_SHORT_LABELS, downloadFinanceWorkbook, formatMoney } from '../../../finance/client.ts';
import { createOriginalWorkbook } from '../../../app/runtime/common/original-workbook.ts';
import { UiSelect, type UiSelectChoice } from '../../ui/index.ts';
import './finance-v2.css';

export interface FinanceTabSpec { readonly key: string; readonly label: string; readonly count?: number | undefined; }
export function FinanceTabs(p: { readonly activeKey: string; readonly items: readonly FinanceTabSpec[]; readonly disabled?: boolean; readonly onChange: (key: string) => void }) {
  return (
    <Tabs className="nj-theme fin-v2-tabs" type="line" headerPadding={false} activeTab={p.activeKey} onChange={k => { if (!p.disabled && k !== p.activeKey) p.onChange(k); }}>
      {p.items.map(it => (
        <Tabs.TabPane key={it.key} disabled={Boolean(p.disabled)} title={<span className="fin-v2-tab-label"><span>{it.label}</span>{it.count !== undefined ? <span className="fin-v2-tab-cnt">{it.count}</span> : null}</span>} />
      ))}
    </Tabs>
  );
}

export interface FinanceSegOption<T extends string> { readonly value: T; readonly label: string; readonly tone?: 'primary' | 'danger' | undefined; }
export function FinanceSegmented<T extends string>(p: { readonly items: readonly FinanceSegOption<T>[]; readonly value: T | null; readonly onChange: (value: T) => void; readonly block?: boolean; readonly disabled?: boolean; readonly ariaLabel?: string }) {
  return (
    <div className={`fin-v2-seg${p.block ? ' fin-v2-seg--block' : ''}`} role="tablist" aria-label={p.ariaLabel}>
      {p.items.map(item => {
        const active = item.value === p.value;
        const cls = ['fin-v2-seg-btn', active ? 'is-active' : '', active && item.tone === 'danger' ? 'is-danger' : ''].filter(Boolean).join(' ');
        return <button key={item.value} type="button" role="tab" aria-selected={active} className={cls} disabled={p.disabled} onClick={() => { if (!p.disabled && item.value !== p.value) p.onChange(item.value); }}>{item.label}</button>;
      })}
    </div>
  );
}

export function FinanceAmountInput(p: { readonly id?: string; readonly value: string; readonly onChange: (value: string) => void; readonly placeholder?: string; readonly disabled?: boolean; readonly ariaLabel?: string; readonly autoFocus?: boolean }) {
  const trimmed = p.value.trim(), isNeg = trimmed.startsWith('-') && trimmed !== '-';
  return (
    <div className={`fin-v2-amt${isNeg ? ' is-neg' : ''}${p.disabled ? ' is-disabled' : ''}`}>
      <span className="fin-v2-amt-prefix" aria-hidden="true">¥</span>
      <input {...(p.id ? { id: p.id } : {})} type="text" inputMode="decimal" className="fin-v2-amt-input" value={p.value} disabled={p.disabled} autoFocus={p.autoFocus} placeholder={p.placeholder ?? '0.00'} aria-label={p.ariaLabel ?? '金额'} onChange={e => p.onChange(e.target.value)} />
    </div>
  );
}

export function FinanceWideSelect(p: { readonly id?: string; readonly value: string; readonly onChange: (value: string) => void; readonly choices: readonly UiSelectChoice[]; readonly placeholder?: string; readonly disabled?: boolean; readonly allowClear?: boolean; readonly showSearch?: boolean; readonly ariaLabel?: string; readonly className?: string }) {
  return <UiSelect {...(p.id ? { id: p.id } : {})} value={p.value} onChange={p.onChange} choices={p.choices} placeholder={p.placeholder ?? '请选择'} disabled={Boolean(p.disabled)} allowClear={Boolean(p.allowClear)} showSearch={p.showSearch ?? true} variant="inline" {...(p.ariaLabel ? { ariaLabel: p.ariaLabel } : {})} className={`fin-v2-select-wide${p.className ? ` ${p.className}` : ''}`} />;
}

export interface FinanceKpiCardItem { readonly key: string; readonly label: string; readonly value: ReactNode; readonly sub?: ReactNode; readonly tone?: 'default' | 'pos' | 'neg' | 'primary'; }
export function FinanceKpiStrip(p: { readonly items: readonly FinanceKpiCardItem[]; readonly columns?: 4 | 5; readonly loading?: boolean }) {
  return (
    <div className={`fin-v2-kpi-strip${p.columns === 5 ? ' fin-v2-kpi-strip--5' : ''}`}>
      {p.items.map(item => (
        <div key={item.key} className="fin-v2-kpi-card">
          <span className="fin-v2-kpi-label">{item.label}</span>
          {p.loading ? <><span className="nj-skeleton fin-v2-kpi-skel-val" aria-hidden="true" /><span className="nj-skeleton fin-v2-kpi-skel-sub" aria-hidden="true" /></> : (
            <><span className={`fin-v2-kpi-val${item.tone === 'pos' ? ' fin-v2-pos' : item.tone === 'neg' ? ' fin-v2-neg' : item.tone === 'primary' ? ' fin-v2-primary' : ''}`}>{item.value}</span>{item.sub ? <span className="fin-v2-kpi-sub">{item.sub}</span> : null}</>
          )}
        </div>
      ))}
    </div>
  );
}

export function buildAccountChoices(refs: FinanceReferencesResult | null, opts?: { readonly showBalance?: boolean; readonly includeDisabled?: boolean; readonly alwaysIncludeAccountIds?: readonly string[] }): readonly UiSelectChoice[] {
  if (!refs) return [];
  const showBalance = opts?.showBalance ?? true, includeDisabled = opts?.includeDisabled ?? true;
  const alwaysSet = new Set<string>((opts?.alwaysIncludeAccountIds ?? []).filter(Boolean));
  return refs.accounts.filter(a => alwaysSet.has(a.id) || includeDisabled || a.enabled).map(a => {
    const grpLabel = ACCOUNT_GROUP_SHORT_LABELS[a.group];
    return { value: a.id, label: a.enabled ? a.name : `${a.name}（已停用）`, badge: grpLabel, ...(showBalance ? { meta: `¥${formatMoney(a.currentBalance)}` } : {}), search: `${a.name} ${a.paymentMethodName} ${grpLabel}` };
  });
}

export async function exportFinanceXlsx(rows: readonly (readonly string[])[], sheetTitle: string, fileName: string): Promise<void> {
  const createWorkbook = (inputRows: readonly (readonly string[])[], title: string, signal?: AbortSignal) =>
    createOriginalWorkbook((async function* () { for (const row of inputRows) yield row; })(), title, signal ?? new AbortController().signal);
  await downloadFinanceWorkbook(createWorkbook, rows, sheetTitle, fileName);
}

export function navigateV2Hash(hash: string): void {
  const normalized = hash.startsWith('#') ? hash : `#${hash}`;
  if (typeof window !== 'undefined' && window.location.hash !== normalized) window.location.hash = normalized;
}

export function useFinanceNotice(autoHideMs = 4000) {
  const [notice, setNotice] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearNotice = useCallback(() => { if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; } setNotice(null); }, []);
  const showNotice = useCallback((message: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setNotice(message);
    timerRef.current = setTimeout(() => { timerRef.current = null; setNotice(null); }, autoHideMs);
  }, [autoHideMs]);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  return { notice, showNotice, clearNotice };
}

export const makeFinanceRequestKey = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `fin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
