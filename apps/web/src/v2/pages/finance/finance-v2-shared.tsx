import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Tabs, Trigger } from '@arco-design/web-react';
import type { FinanceReferencesResult } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinancePartyKind } from '../../../../../../packages/domain/src/finance.ts';
import { ACCOUNT_GROUP_SHORT_LABELS, PARTY_KIND_LABELS, downloadFinanceWorkbook, formatMoney, formatSignedBalance, formatSignedYuan } from '../../../finance/client.ts';
import { createOriginalWorkbook } from '../../../app/runtime/common/original-workbook.ts';
import { UiMoneyInput, UiSelect, type UiSelectChoice } from '../../ui/index.ts';
import { popupAlign } from '../../ui/tokens.ts';
import { absBigInt, currentMonthKey, shiftMonthKey, toMinorBig } from './finance-v2-core.ts';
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

export interface FinanceKpiCardItem { readonly key: string; readonly label: string; readonly value: ReactNode; readonly sub?: ReactNode; readonly tone?: 'default' | 'pos' | 'neg'; }
export function FinanceKpiStrip(p: { readonly items: readonly FinanceKpiCardItem[]; readonly columns?: 4 | 5; readonly loading?: boolean }) {
  return (
    <div className={`fin-v2-kpi-strip${p.columns === 5 ? ' fin-v2-kpi-strip--5' : ''}`}>
      {p.items.map(item => (
        <div key={item.key} className="fin-v2-kpi-card">
          <span className="fin-v2-kpi-label">{item.label}</span>
          {p.loading ? <><span className="nj-skel-bar fin-v2-kpi-skel-val" aria-hidden="true" /><span className="nj-skel-bar fin-v2-kpi-skel-sub" aria-hidden="true" /></> : (
            <><span className={`fin-v2-kpi-val${item.tone === 'pos' ? ' fin-v2-pos' : item.tone === 'neg' ? ' fin-v2-neg' : ''}`}>{item.value}</span>{item.sub ? <span className="fin-v2-kpi-sub">{item.sub}</span> : null}</>
          )}
        </div>
      ))}
    </div>
  );
}

export function buildPaymentMethodChoices(
  refs: FinanceReferencesResult | null,
  opts?: { readonly includeDisabled?: boolean; readonly alwaysIncludeMethodId?: string | null | undefined; readonly alwaysIncludeAccountIds?: readonly string[] },
): readonly UiSelectChoice[] {
  if (!refs) return [];
  const includeDisabled = opts?.includeDisabled ?? false;
  const alwaysMethod = opts?.alwaysIncludeMethodId || '';
  const alwaysAccSet = new Set((opts?.alwaysIncludeAccountIds ?? []).filter(Boolean));
  const counts = new Map<string, { name: string; count: number }>();
  for (const a of refs.accounts) {
    if (!includeDisabled && !a.enabled && !alwaysAccSet.has(a.id)) continue;
    const prev = counts.get(a.paymentMethodId);
    if (prev) prev.count += 1;
    else counts.set(a.paymentMethodId, { name: a.paymentMethodName, count: 1 });
  }
  const list: UiSelectChoice[] = [];
  const seen = new Set<string>();
  const sourceMethods = refs.paymentMethods && refs.paymentMethods.length > 0
    ? refs.paymentMethods
    : Array.from(counts.entries()).map(([id, info]) => ({ id, name: info.name, enabled: true }));
  for (const pm of sourceMethods) {
    const stat = counts.get(pm.id);
    if (!stat && pm.id !== alwaysMethod) continue;
    seen.add(pm.id);
    list.push({
      value: pm.id,
      label: pm.enabled ? pm.name : `${pm.name}（已停用）`,
      ...(stat ? { meta: `${stat.count}个`, metaTone: 'muted' as const } : {}),
      muted: !pm.enabled,
      search: pm.name,
    });
  }
  for (const [id, info] of counts.entries()) {
    if (seen.has(id)) continue;
    seen.add(id);
    list.push({ value: id, label: info.name, meta: `${info.count}个`, metaTone: 'muted', search: info.name });
  }
  if (alwaysMethod && !seen.has(alwaysMethod)) {
    list.unshift({ value: alwaysMethod, label: '历史方式', muted: true, search: '历史方式' });
  }
  return list;
}

export function buildAccountChoices(
  refs: FinanceReferencesResult | null,
  opts?: { readonly showBalance?: boolean; readonly includeDisabled?: boolean; readonly paymentMethodId?: string | null | undefined; readonly alwaysIncludeAccountIds?: readonly string[] },
): readonly UiSelectChoice[] {
  if (!refs) return [];
  const showBalance = opts?.showBalance ?? true, includeDisabled = opts?.includeDisabled ?? true;
  const methodFilter = opts?.paymentMethodId || '';
  const alwaysSet = new Set<string>((opts?.alwaysIncludeAccountIds ?? []).filter(Boolean));
  return refs.accounts
    .filter(a => {
      if (alwaysSet.has(a.id)) return true;
      if (!includeDisabled && !a.enabled) return false;
      if (methodFilter && a.paymentMethodId !== methodFilter) return false;
      return true;
    })
    .map(a => {
      const grpLabel = ACCOUNT_GROUP_SHORT_LABELS[a.group];
      const balMinor = toMinorBig(a.currentBalance);
      return {
        value: a.id,
        label: a.enabled ? a.name : `${a.name}（已停用）`,
        badge: methodFilter ? grpLabel : a.paymentMethodName,
        badgeTone: a.group === 'BANK_PUBLIC' ? 'primary' : a.group === 'WECHAT_ALIPAY_CASH' ? 'success' : 'warning',
        ...(showBalance ? { meta: `¥${formatMoney(a.currentBalance)}`, metaTone: balMinor < 0n ? 'danger' : 'muted' } : {}),
        muted: !a.enabled,
        search: `${a.name} ${a.paymentMethodName} ${grpLabel}`,
      };
    });
}

export interface FinanceAccountComboV2Props {
  readonly id?: string;
  readonly refs: FinanceReferencesResult | null;
  readonly methodId: string;
  readonly accountId: string;
  readonly onChange: (next: { readonly methodId: string; readonly accountId: string }) => void;
  readonly amount?: string | undefined;
  readonly onAmountChange?: ((nextAmount: string) => void) | undefined;
  readonly amountKey?: string | undefined;
  readonly autoFocusAmount?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly allowClear?: boolean | undefined;
  readonly includeDisabled?: boolean | undefined;
  readonly autoSelectSingle?: boolean | undefined;
  readonly variant?: 'filter' | 'form' | undefined;
  readonly methodPlaceholder?: string | undefined;
  readonly accountPlaceholder?: string | undefined;
  readonly ariaLabelPrefix?: string | undefined;
  readonly className?: string | undefined;
}

export function FinanceAccountComboV2(p: FinanceAccountComboV2Props) {
  const {
    id, refs, methodId, accountId, onChange, amount, onAmountChange, amountKey, autoFocusAmount,
    disabled = false, allowClear = false, includeDisabled = false, autoSelectSingle = false,
    variant = 'form', methodPlaceholder = '收款方式', accountPlaceholder = '搜索账户或尾号',
    ariaLabelPrefix = '资金账户', className = '',
  } = p;
  const hasAmount = onAmountChange !== undefined;
  const [methodCleared, setMethodCleared] = useState(false);
  useEffect(() => {
    if (methodId) setMethodCleared(false);
  }, [methodId]);
  const resolvedMethodId = methodId || (!methodCleared && accountId ? (refs?.accounts.find(a => a.id === accountId)?.paymentMethodId ?? '') : '');
  const alwaysAccIds = useMemo(() => (accountId ? [accountId] : []), [accountId]);
  const methodChoices = useMemo(
    () => buildPaymentMethodChoices(refs, { includeDisabled, alwaysIncludeMethodId: resolvedMethodId, alwaysIncludeAccountIds: alwaysAccIds }),
    [refs, includeDisabled, resolvedMethodId, alwaysAccIds],
  );
  const accountChoices = useMemo(
    () => buildAccountChoices(refs, { showBalance: true, includeDisabled, paymentMethodId: resolvedMethodId || null, alwaysIncludeAccountIds: alwaysAccIds }),
    [refs, includeDisabled, resolvedMethodId, alwaysAccIds],
  );

  const handleMethodChange = (nextMethodId: string) => {
    if (!nextMethodId) {
      setMethodCleared(true);
      if (variant === 'filter') onChange({ methodId: '', accountId: '' });
      return;
    }
    setMethodCleared(false);
    const curAcc = refs?.accounts.find(a => a.id === accountId);
    if (curAcc && curAcc.paymentMethodId === nextMethodId) {
      onChange({ methodId: nextMethodId, accountId });
      return;
    }
    if (autoSelectSingle && refs) {
      const candidates = refs.accounts.filter(a => a.paymentMethodId === nextMethodId && (includeDisabled || a.enabled));
      if (candidates.length === 1) {
        onChange({ methodId: nextMethodId, accountId: candidates[0]!.id });
        return;
      }
    }
    onChange({ methodId: nextMethodId, accountId: '' });
  };

  const handleAccountChange = (nextAccountId: string) => {
    if (!nextAccountId) {
      onChange({ methodId: resolvedMethodId, accountId: '' });
      return;
    }
    setMethodCleared(false);
    const acc = refs?.accounts.find(a => a.id === nextAccountId);
    onChange({ methodId: acc?.paymentMethodId ?? resolvedMethodId, accountId: nextAccountId });
  };

  return (
    <div className={`fin-v2-pay-group${hasAmount ? ' fin-v2-pay-group--3' : ''}${variant === 'filter' ? ' fin-v2-pay-group--filter' : ''}${disabled ? ' is-disabled' : ''}${className ? ` ${className}` : ''}`}>
      <div className="fin-v2-pay-seg fin-v2-pay-seg--method">
        <UiSelect
          {...(id ? { id: `${id}-method` } : {})}
          variant="inline"
          ariaLabel={`${ariaLabelPrefix}方式`}
          placeholder={methodPlaceholder}
          value={resolvedMethodId}
          disabled={disabled}
          allowClear={allowClear || variant === 'form'}
          showSearch={false}
          popupMatchWidth={false}
          popupMinWidth={168}
          choices={methodChoices}
          onChange={handleMethodChange}
        />
      </div>
      <span className="fin-v2-pay-sep" aria-hidden="true" />
      <div className="fin-v2-pay-seg fin-v2-pay-seg--account">
        <UiSelect
          {...(id ? { id } : {})}
          variant="inline"
          ariaLabel={ariaLabelPrefix}
          placeholder={accountPlaceholder}
          value={accountId}
          disabled={disabled}
          allowClear={allowClear}
          showSearch
          highlightMatch
          popupMatchWidth={false}
          popupMinWidth={360}
          choices={accountChoices}
          onChange={handleAccountChange}
        />
      </div>
      {hasAmount ? (
        <>
          <span className="fin-v2-pay-sep" aria-hidden="true" />
          <div className="fin-v2-pay-seg fin-v2-pay-seg--amount">
            <UiMoneyInput
              key={amountKey}
              value={amount ?? ''}
              onChange={onAmountChange}
              disabled={disabled}
              ariaLabel={`${ariaLabelPrefix}金额`}
              autoFocus={Boolean(autoFocusAmount)}
              className="fin-v2-pay-money"
            />
          </div>
        </>
      ) : null}
    </div>
  );
}

const MONTH_INDEXES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;

export interface FinanceMonthPickerV2Props {
  readonly id?: string;
  readonly value: string; // YYYY-MM
  readonly disabled?: boolean;
  readonly onChange: (nextMonthKey: string) => void;
  readonly onPickYtd?: () => void;
}

export function FinanceMonthPickerV2({ id: providedId, value, disabled = false, onChange, onPickYtd }: FinanceMonthPickerV2Props) {
  const autoId = useId();
  const id = providedId || `fin-month-${autoId}`, panelId = `${id}-panel`, triggerRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [viewYear, setViewYear] = useState<number>(() => Number(value.slice(0, 4)) || new Date().getFullYear());
  const thisMonth = currentMonthKey(), lastMonth = shiftMonthKey(thisMonth, -1), prev2Month = shiftMonthKey(thisMonth, -2);
  const displayLabel = `${value.slice(0, 4)} 年 ${Number(value.slice(5, 7))} 月`;
  const openChange = (next: boolean) => {
    if (disabled && next) return;
    setVisible(next);
    if (next) setViewYear(Number(value.slice(0, 4)) || new Date().getFullYear());
  };
  const commit = (nextYm: string) => { onChange(nextYm); setVisible(false); triggerRef.current?.focus(); };
  return (
    <div className={`nj-theme fin-v2-period-stepper${visible ? ' is-open' : ''}`}>
      <button type="button" className="fin-v2-step-btn fin-v2-step-btn--prev" aria-label="上一月" title="上一月" disabled={disabled} onClick={() => onChange(shiftMonthKey(value, -1))}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
      </button>
      <Trigger
        className="nj-popup" classNames="nj-instant" duration={0} popupAlign={popupAlign}
        autoAlignPopupWidth={false} autoAlignPopupMinWidth={false} position="bl" trigger="click"
        disabled={disabled} popupVisible={visible} onVisibleChange={openChange}
        popup={() => (
          <div id={panelId} className="nj-date-panel nj-date-panel--single fin-v2-month-panel" role="dialog" aria-label="选择统计月份" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setVisible(false); triggerRef.current?.focus(); } }}>
            <div className="nj-date-shortcuts">
              {[{ text: '本月', ym: thisMonth }, { text: '上月', ym: lastMonth }, { text: '前月', ym: prev2Month }].map(it => (
                <Button key={it.text} type="text" aria-pressed={value === it.ym} className="nj-month-shortcut" onClick={() => commit(it.ym)}>
                  <span>{it.text}</span><small aria-hidden="true">{Number(it.ym.slice(5, 7))}月</small>
                </Button>
              ))}
              {onPickYtd ? (
                <Button type="text" className="nj-month-shortcut" onClick={() => { setVisible(false); onPickYtd(); }}>
                  <span>今年以来</span><small aria-hidden="true">全年</small>
                </Button>
              ) : null}
            </div>
            <div className="nj-date-main fin-v2-month-grid-wrap">
              <div className="nj-calendar-header">
                <Button type="text" size="mini" aria-label="上一年" onClick={() => setViewYear(y => y - 1)}>‹</Button>
                <span>{viewYear} 年</span>
                <Button type="text" size="mini" aria-label="下一年" onClick={() => setViewYear(y => y + 1)}>›</Button>
              </div>
              <div className="fin-v2-month-grid" role="grid" aria-label={`${viewYear} 年月份列表`}>
                {MONTH_INDEXES.map(mIdx => {
                  const mm = String(mIdx + 1).padStart(2, '0'), key = `${viewYear}-${mm}`, selected = value === key;
                  return <button key={mm} type="button" className={`fin-v2-month-cell${selected ? ' is-selected' : ''}`} aria-pressed={selected} onClick={() => commit(key)}>{mIdx + 1}月</button>;
                })}
              </div>
            </div>
          </div>
        )}
      >
        <button id={id} ref={triggerRef} type="button" disabled={disabled} className="fin-v2-period-trigger" aria-label="统计月份" aria-controls={panelId} aria-haspopup="dialog" aria-expanded={visible}>
          <span className="fin-v2-period-value">{displayLabel}</span>
          <svg className={`nj-original-caret${visible ? ' is-open' : ''}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={visible ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} /></svg>
        </button>
      </Trigger>
      <button type="button" className="fin-v2-step-btn fin-v2-step-btn--next" aria-label="下一月" title="下一月" disabled={disabled} onClick={() => onChange(shiftMonthKey(value, 1))}>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
      </button>
    </div>
  );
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
      badgeTone: pt.isRetail ? 'neutral' : pt.kind === 'SUPPLIER' ? 'warning' : 'success',
      meta: formatSignedYuan(pt.netReceivable, { showPlus: true, zeroText: '已结清' }),
      metaTone: bal.tone === 'payable' ? 'danger' : 'muted',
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
