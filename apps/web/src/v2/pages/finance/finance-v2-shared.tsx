import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Tabs } from '@arco-design/web-react';
import type { FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinancePartyKind } from '../../../../../../packages/domain/src/finance.ts';
import { ACCOUNT_GROUP_SHORT_LABELS, PARTY_KIND_LABELS, downloadFinanceWorkbook, formatMoney, formatSignedBalance, formatSignedYuan } from '../../../finance/client.ts';
import { createOriginalWorkbook } from '../../../app/runtime/common/original-workbook.ts';
import type { UiSelectChoice } from '../../ui/index.ts';
import { absBigInt, toMinorBig } from './finance-v2-core.ts';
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

export interface FinanceKpiCardItem { readonly key: string; readonly label: string; readonly value: ReactNode; readonly sub?: ReactNode; readonly tone?: 'default' | 'pos' | 'neg' | 'primary'; }
export function FinanceKpiStrip(p: { readonly items: readonly FinanceKpiCardItem[]; readonly columns?: 4 | 5; readonly loading?: boolean }) {
  return (
    <div className={`fin-v2-kpi-strip${p.columns === 5 ? ' fin-v2-kpi-strip--5' : ''}`}>
      {p.items.map(item => (
        <div key={item.key} className="fin-v2-kpi-card">
          <span className="fin-v2-kpi-label">{item.label}</span>
          {p.loading ? <><span className="nj-skel-bar fin-v2-kpi-skel-val" aria-hidden="true" /><span className="nj-skel-bar fin-v2-kpi-skel-sub" aria-hidden="true" /></> : (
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
    const balMinor = toMinorBig(a.currentBalance);
    return {
      value: a.id,
      label: a.enabled ? a.name : `${a.name}（已停用）`,
      badge: grpLabel,
      badgeTone: a.group === 'BANK_PUBLIC' ? 'primary' : a.group === 'WECHAT_ALIPAY_CASH' ? 'success' : 'warning',
      ...(showBalance ? { meta: `¥${formatMoney(a.currentBalance)}`, metaTone: balMinor < 0n ? 'danger' : 'muted' } : {}),
      muted: !a.enabled,
      search: `${a.name} ${a.paymentMethodName} ${grpLabel}`,
    };
  });
}

export function buildPartyChoices(
  refs: FinanceReferencesResult | null,
  opts?: {
    readonly kindFilter?: FinancePartyKind | 'ALL';
    readonly preferKind?: FinancePartyKind;
    readonly includeDisabled?: boolean;
    readonly alwaysIncludeKey?: string | undefined;
    readonly includeCodeInLabel?: boolean;
    readonly sortByBalanceDesc?: boolean;
  },
): readonly UiSelectChoice[] {
  if (!refs) return [];
  const kindFilter = opts?.kindFilter ?? 'ALL', includeDisabled = opts?.includeDisabled ?? false, keep = opts?.alwaysIncludeKey ?? '';
  const includeCode = opts?.includeCodeInLabel ?? true;
  const list = refs.parties
    .filter(pt => (kindFilter === 'ALL' || pt.kind === kindFilter) && (includeDisabled || pt.enabled || `${pt.kind}:${pt.id}` === keep))
    .sort((a, b) => {
      if (Boolean(a.isRetail) !== Boolean(b.isRetail)) return a.isRetail ? 1 : -1;
      if (opts?.preferKind) {
        const rank = (k: FinancePartyKind) => (k === opts.preferKind ? 0 : 1);
        if (rank(a.kind) !== rank(b.kind)) return rank(a.kind) - rank(b.kind);
      }
      const absA = absBigInt(toMinorBig(a.netReceivable)), absB = absBigInt(toMinorBig(b.netReceivable));
      if (opts?.sortByBalanceDesc) {
        if (absA !== absB) return absB > absA ? 1 : -1;
      } else if ((absA > 0n) !== (absB > 0n)) {
        return absA > 0n ? -1 : 1;
      }
      return a.name.localeCompare(b.name, 'zh-CN');
    });
  return list.map(pt => {
    const bal = formatSignedBalance(pt.netReceivable);
    const baseLabel = includeCode ? `${pt.code} ${pt.name}` : pt.name;
    return {
      value: `${pt.kind}:${pt.id}`,
      label: pt.enabled ? baseLabel : `${baseLabel}（已停用）`,
      badge: pt.isRetail ? '零售' : PARTY_KIND_LABELS[pt.kind],
      badgeTone: pt.isRetail ? 'neutral' : pt.kind === 'SUPPLIER' ? 'warning' : 'primary',
      meta: formatSignedYuan(pt.netReceivable, { showPlus: true, zeroText: '已结清' }),
      metaTone: bal.tone === 'payable' ? 'danger' : bal.tone === 'receivable' ? 'primary' : 'muted',
      ...(pt.isRetail ? { group: '零售客户' } : {}),
      muted: Boolean(pt.isRetail) || !pt.enabled,
      search: `${pt.code} ${pt.name} ${PARTY_KIND_LABELS[pt.kind]}`,
    };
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
