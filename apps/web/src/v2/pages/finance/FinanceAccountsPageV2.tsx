import { useReactivation } from '../../app/use-reactivation.ts';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FinanceReferencesResult, FundAccountLedgerEntry, FundAccountLedgerReport, FundAccountSalesDayItem, FundAccountSummaryReport, FundAccountSummaryRow } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FundAccountGroup } from '../../../../../../packages/domain/src/finance.ts';
import { ACCOUNT_GROUP_LABELS, createFinanceHttpClient, todayIso } from '../../../finance/client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiDateRange, UiEmpty, UiFilterField, UiFilterRegion, UiFilterSelect, UiListPage, UiPageHeader, UiPagination, UiSegmented, UiSelect, UiStatusTag, UiSwitch, type UiDataColumn, type UiFilterChoice } from '../../ui/index.ts';
import { absDecimal, formatExactMoney, formatMinorDecimal, formatPlainMoneyExact, formatSignedExactPlain, formatYuanExact, groupLedgerEntriesByDay, isZeroDecimal, resolveCrossModuleHash, toMinorBig, type AccountsRouteState } from './finance-v2-core.ts';
import { FinanceKpiStrip, FinanceSingleFilterSelect, buildAccountChoices, buildPaymentMethodChoices, dispatchFinanceError, exportFinanceXlsx, navigateV2Hash, useAbortableRef, useExportGuard, type FinanceKpiCardItem } from './finance-v2-shared.tsx';

const FUND_LABELS: Readonly<Record<FundAccountLedgerEntry['sourceKind'], string>> = { OPENING: '期初余额', SALES: '销货单', SALES_DAILY: '销货日合计', PURCHASE: '进货现付', PAYMENT: '付款单', RECEIPT: '收款单', EXPENSE: '费用单', OTHER_INCOME: '收入单', ACCOUNT_TRANSFER: '账户转账' };
const GROUP_FILTER_CHOICES: readonly UiFilterChoice[] = [{ value: 'BANK_PUBLIC', label: '对公与银行卡' }, { value: 'WECHAT_ALIPAY_CASH', label: '微信 / 支付宝 / 现金' }, { value: 'MALL_COUNTER', label: '商场收银台 (9xxxx)' }];

function ledgerSourceTone(kind: FundAccountLedgerEntry['sourceKind']): 'success' | 'info' | 'warning' | 'neutral' {
  if (kind === 'SALES_DAILY' || kind === 'SALES' || kind === 'RECEIPT' || kind === 'OTHER_INCOME') return 'success';
  if (kind === 'EXPENSE') return 'info';
  if (kind === 'PAYMENT' || kind === 'PURCHASE') return 'warning';
  return 'neutral';
}

type FundLedgerDisplayRow =
  | { readonly kind: 'opening'; readonly key: 'OPENING'; readonly dateLabel: string; readonly openingBalance: string }
  | { readonly kind: 'entry'; readonly key: string; readonly entry: FundAccountLedgerEntry; readonly isDayEnd: boolean }
  | { readonly kind: 'sales-loading'; readonly key: string; readonly businessDate: string }
  | { readonly kind: 'sales-sub'; readonly key: string; readonly item: FundAccountSalesDayItem }
  | { readonly kind: 'daily-subtotal'; readonly key: string; readonly inflowMinor: bigint; readonly outflowMinor: bigint; readonly netMinor: bigint; readonly closingBalanceMinor: bigint };

export function FinanceAccountsPageV2({ active, session, initialRoute, onRouteChange }: V2RegisteredPageProps<AccountsRouteState>) {
  const client = useMemo(() => createFinanceHttpClient(session.http), [session.http]);
  const filterIdPrefix = useId();
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState(''), [dateTo, setDateTo] = useState('');
  const [jumpMethodId, setJumpMethodId] = useState('');
  const [resetEpoch, setResetEpoch] = useState(0);
  const [onlyNonZero, setOnlyNonZero] = useState(true), [requested, setRequested] = useState({ dateFrom: '', dateTo: '', selectedGroups, jumpMethodId, onlyNonZero });
  const [{ report, applied }, setResult] = useState({ report: null as FundAccountSummaryReport | null, applied: requested }), [refs, setRefs] = useState<FinanceReferencesResult | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);

  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(initialRoute.accountId);
  const selectedAccountIdRef = useRef<string | null>(null);
  const [ledgerMethodId, setLedgerMethodId] = useState<string | null>(null);
  const [collapseDailySales, setCollapseDailySales] = useState(true), [ledgerPage, setLedgerPage] = useState(1), [ledgerPageSize, setLedgerPageSize] = useState<50 | 100 | 200>(200);
  const [ledger, setLedger] = useState<FundAccountLedgerReport | null>(null), [ledgerLoading, setLedgerLoading] = useState(false);
  const [expandedDays, setExpandedDays] = useState<Record<string, readonly FundAccountSalesDayItem[] | 'loading'>>({});
  const ledgerReqSeqRef = useRef(0), loadReqSeqRef = useRef(0), dayToggleEpochRef = useRef(0), dayToggleGenRef = useRef(0);
  const dayToggleSeqRef = useRef<Record<string, number>>({}), lastLedgerQueryRef = useRef<{ dateFrom: string; dateTo: string; collapse: boolean } | null>(null);
  const loadAbort = useAbortableRef(), ledgerAbort = useAbortableRef(), dayAbortMapRef = useRef<Map<string, AbortController>>(new Map());
  const summaryScrollRef = useRef<HTMLDivElement>(null), ledgerScrollRef = useRef<HTMLDivElement>(null);
  const onRouteChangeRef = useRef(onRouteChange); onRouteChangeRef.current = onRouteChange;

  const abortAllDayRequests = useCallback(() => {
    for (const ctrl of dayAbortMapRef.current.values()) ctrl.abort();
    dayAbortMapRef.current.clear();
  }, []);
  useEffect(() => abortAllDayRequests, [abortAllDayRequests]);

  const [detailDates, setDetailDates] = useState<{ dateFrom: string; dateTo: string } | null>(null);
  const detail = detailDates ?? applied;
  const detailDatesChanged = dateFrom !== detail.dateFrom || dateTo !== detail.dateTo;
  const datesChanged = dateFrom !== applied.dateFrom || dateTo !== applied.dateTo;
  const filtersChanged = datesChanged || jumpMethodId !== applied.jumpMethodId || onlyNonZero !== applied.onlyNonZero
    || selectedGroups.length !== applied.selectedGroups.length || selectedGroups.some(group => !applied.selectedGroups.includes(group));
  const [draftCollapse, setDraftCollapse] = useState(true);
  const queryGroup: FundAccountGroup | 'ALL' = requested.selectedGroups.length === 1 ? (requested.selectedGroups[0] as FundAccountGroup) : 'ALL';
  const handleErr = useCallback((err: unknown) => dispatchFinanceError(err, session.onAccessFailure, setError, '加载资金余额失败'), [session]);
  const { exporting, runExport } = useExportGuard(handleErr);

  const load = useCallback(async () => {
    const ctrl = loadAbort.next();
    const reqSeq = ++loadReqSeqRef.current; setLoading(true); setError(null);
    try {
      const [res, rf] = await Promise.all([
        client.queryFundAccountSummary({ group: queryGroup, search: '', dateFrom: requested.dateFrom || null, dateTo: requested.dateTo || null, onlyNonZero: requested.onlyNonZero }, ctrl.signal),
        client.readReferences(ctrl.signal).catch(() => null),
      ]);
      if (reqSeq === loadReqSeqRef.current && !ctrl.signal.aborted) { setResult({ report: res, applied: requested }); if (rf) setRefs(rf); }
    } catch (err) { if (reqSeq === loadReqSeqRef.current && !ctrl.signal.aborted) handleErr(err); } finally { if (reqSeq === loadReqSeqRef.current) setLoading(false); }
  }, [client, queryGroup, requested, handleErr, loadAbort]);
  useReactivation(active, () => void load());
  useEffect(() => { void load(); return () => loadAbort.abort(); }, [load, loadAbort]);

  const loadLedger = useCallback(async (accId: string, opts?: { collapse?: boolean; dateFrom?: string; dateTo?: string; page?: number; pageSize?: 50 | 100 | 200 }) => {
    abortAllDayRequests();
    const ctrl = ledgerAbort.next();
    const reqSeq = ++ledgerReqSeqRef.current;
    const reqDateFrom = opts?.dateFrom ?? lastLedgerQueryRef.current?.dateFrom ?? detail.dateFrom, reqDateTo = opts?.dateTo ?? lastLedgerQueryRef.current?.dateTo ?? detail.dateTo;
    const reqCollapse = opts?.collapse ?? lastLedgerQueryRef.current?.collapse ?? collapseDailySales, reqPage = opts?.page ?? ledgerPage, reqPageSize = opts?.pageSize ?? ledgerPageSize;
    lastLedgerQueryRef.current = { dateFrom: reqDateFrom, dateTo: reqDateTo, collapse: reqCollapse };
    setLedgerLoading(true); setError(null);
    try {
      const res = await client.queryFundAccountLedger({ accountId: accId, dateFrom: reqDateFrom || null, dateTo: reqDateTo || null, collapseDailySales: reqCollapse, page: reqPage, pageSize: reqPageSize }, ctrl.signal);
      if (reqSeq === ledgerReqSeqRef.current && !ctrl.signal.aborted && selectedAccountIdRef.current === accId) {
        setLedger(res); ++dayToggleEpochRef.current; setExpandedDays({}); setLedgerPage(res.page ?? reqPage); setLedgerPageSize((res.pageSize ?? reqPageSize) as 50 | 100 | 200); setCollapseDailySales(reqCollapse);
        setDetailDates({ dateFrom: reqDateFrom, dateTo: reqDateTo });
      }
    } catch (err) {
      if (reqSeq === ledgerReqSeqRef.current && !ctrl.signal.aborted && selectedAccountIdRef.current === accId) { lastLedgerQueryRef.current = { dateFrom: detail.dateFrom, dateTo: detail.dateTo, collapse: collapseDailySales }; handleErr(err); }
    } finally { if (reqSeq === ledgerReqSeqRef.current) setLedgerLoading(false); }
  }, [client, collapseDailySales, detail.dateFrom, detail.dateTo, ledgerPage, ledgerPageSize, handleErr, abortAllDayRequests, ledgerAbort]);
  const latestLoadLedgerRef = useRef(loadLedger); latestLoadLedgerRef.current = loadLedger;

  const openAccountLedger = useCallback((accId: string, pushRoute = true) => {
    ledgerAbort.abort(); abortAllDayRequests();
    selectedAccountIdRef.current = accId; lastLedgerQueryRef.current = null; ++dayToggleEpochRef.current;
    setSelectedAccountId(accId); setLedgerMethodId(null); setLedgerPage(1); setLedger(null); setDetailDates(null); setExpandedDays({});
    if (ledgerScrollRef.current) ledgerScrollRef.current.scrollTop = 0;
    if (pushRoute) onRouteChangeRef.current({ accountId: accId });
    void latestLoadLedgerRef.current(accId, { page: 1 });
  }, [abortAllDayRequests, ledgerAbort]);
  const exitAccountLedger = useCallback((pushRoute = true) => {
    ledgerAbort.abort(); abortAllDayRequests();
    ++ledgerReqSeqRef.current; selectedAccountIdRef.current = null; lastLedgerQueryRef.current = null; ++dayToggleEpochRef.current;
    setSelectedAccountId(null); setLedgerMethodId(null); setLedger(null); setDetailDates(null); setExpandedDays({});
    if (pushRoute) onRouteChangeRef.current({ accountId: null });
  }, [abortAllDayRequests, ledgerAbort]);

  useEffect(() => {
    if (initialRoute.accountId) {
      if (selectedAccountIdRef.current === initialRoute.accountId) return;
      openAccountLedger(initialRoute.accountId, false);
    } else if (selectedAccountIdRef.current) {
      exitAccountLedger(false);
    }
  }, [initialRoute, openAccountLedger, exitAccountLedger]);

  const toggleDay = async (day: string) => {
    const accId = selectedAccountIdRef.current, epoch = dayToggleEpochRef.current;
    if (!accId) return;
    if (expandedDays[day]) {
      dayAbortMapRef.current.get(day)?.abort();
      dayAbortMapRef.current.delete(day);
      dayToggleSeqRef.current[day] = ++dayToggleGenRef.current;
      setExpandedDays(prev => { const next = { ...prev }; delete next[day]; return next; });
      return;
    }
    dayAbortMapRef.current.get(day)?.abort();
    const ctrl = new AbortController();
    dayAbortMapRef.current.set(day, ctrl);
    const daySeq = (dayToggleSeqRef.current[day] = ++dayToggleGenRef.current);
    setExpandedDays(prev => ({ ...prev, [day]: 'loading' }));
    try {
      const items = await client.queryFundAccountSalesDay({ accountId: accId, businessDate: day }, ctrl.signal);
      if (!ctrl.signal.aborted && selectedAccountIdRef.current === accId && dayToggleEpochRef.current === epoch && dayToggleSeqRef.current[day] === daySeq) setExpandedDays(prev => ({ ...prev, [day]: items }));
    } catch (err) {
      if (!ctrl.signal.aborted && selectedAccountIdRef.current === accId && dayToggleEpochRef.current === epoch && dayToggleSeqRef.current[day] === daySeq) { setExpandedDays(prev => { const next = { ...prev }; delete next[day]; return next; }); handleErr(err); }
    } finally {
      if (dayAbortMapRef.current.get(day) === ctrl) dayAbortMapRef.current.delete(day);
    }
  };

  const visibleSummaryRows = useMemo(() => {
    let rows = report?.rows ?? [];
    const { selectedGroups, jumpMethodId } = applied;
    if (selectedGroups.length > 0 && selectedGroups.length < GROUP_FILTER_CHOICES.length) {
      const set = new Set(selectedGroups);
      rows = rows.filter(r => set.has(r.group));
    }
    if (jumpMethodId) {
      const methodAccountIds = new Set(
        (refs?.accounts ?? []).filter(a => a.paymentMethodId === jumpMethodId).map(a => a.id),
      );
      const methodName = refs?.paymentMethods?.find(pm => pm.id === jumpMethodId)?.name
        ?? refs?.accounts.find(a => a.paymentMethodId === jumpMethodId)?.paymentMethodName
        ?? '';
      rows = rows.filter(r => methodAccountIds.has(r.accountId) || (Boolean(methodName) && r.paymentMethodName === methodName));
    }
    return rows;
  }, [report?.rows, applied, refs]);

  const exportSummary = () => report ? runExport(() => exportFinanceXlsx([['账户分组', '资金账户', '期初余额', '本期流入', '本期流出', '期末余额'], ...visibleSummaryRows.map(r => [ACCOUNT_GROUP_LABELS[r.group], r.accountName, r.openingBalance, r.periodInflow, r.periodOutflow, r.closingBalance])], '资金余额汇总', `资金余额汇总_${todayIso()}.xlsx`)) : undefined;
  const exportLedger = () => selectedAccountId ? runExport(async () => {
    const full = await client.queryFundAccountLedger({ accountId: selectedAccountId, dateFrom: detail.dateFrom || null, dateTo: detail.dateTo || null, collapseDailySales, page: 1, pageSize: 0 });
    const rows: string[][] = [['日期', '业务类型', '单据编号', '归属 / 对方', '备注', '收入 (+)', '支出 (-)', '本笔增减', '账户余额'], [detail.dateFrom || '期初', '期初余额', '', '期初资金结转', '', '', '', '—', full.openingBalance]];
    for (const day of groupLedgerEntriesByDay(full.entries)) {
      for (const e of day.entries) {
        const dM = toMinorBig(e.delta);
        rows.push([e.businessDate, FUND_LABELS[e.sourceKind], e.number, e.scopeLabel ?? e.counterpartyOrSummary, e.note ?? '', e.inflow !== undefined ? (isZeroDecimal(e.inflow) ? '' : e.inflow) : dM > 0n ? e.delta : '', e.outflow !== undefined ? (isZeroDecimal(e.outflow) ? '' : e.outflow) : dM < 0n ? absDecimal(e.delta) : '', formatSignedExactPlain(dM), e.runningBalance]);
      }
      rows.push(['', '日合计', '', '', '', day.inflowMinor > 0n ? formatMinorDecimal(day.inflowMinor) : '', day.outflowMinor > 0n ? formatMinorDecimal(day.outflowMinor) : '', day.netMinor === 0n ? '0.00' : formatSignedExactPlain(day.netMinor), formatMinorDecimal(day.closingBalanceMinor)]);
    }
    await exportFinanceXlsx(rows, `${full.accountName}流水`, `${full.accountName}_流水_${todayIso()}.xlsx`);
  }) : undefined;

  const methodFilterChoices = useMemo<readonly UiFilterChoice[]>(
    () => buildPaymentMethodChoices(refs, { includeDisabled: true }).map(c => ({ value: c.value, label: c.label, ...(c.search ? { search: c.search } : {}) })),
    [refs],
  );
  const jumpAccountChoices = useMemo(() => buildAccountChoices(refs, { showBalance: true, includeDisabled: true, paymentMethodId: jumpMethodId || null }), [refs, jumpMethodId]);

  const summaryKpiItems = useMemo<readonly FinanceKpiCardItem[]>(() => {
    const s = report?.summary;
    return [
      { key: 'total', label: '全部资金总余额', value: formatYuanExact(s?.totalBalance), sub: report ? `当前展示 ${visibleSummaryRows.length} / ${s?.totalAccountCount ?? 0} 个账户` : '含所有在用与历史账户', tone: toMinorBig(s?.totalBalance) < 0n ? 'neg' : 'default' },
      { key: 'bank', label: '对公与银行卡', value: formatYuanExact(s?.bankPublicBalance), sub: '工行 / 农行 / 中行 / 兴业等', tone: toMinorBig(s?.bankPublicBalance) < 0n ? 'neg' : 'default' },
      { key: 'cash', label: '微信 / 支付宝 / 现金备用金', value: formatYuanExact(s?.wechatAlipayCashBalance), sub: '含备用金及门店收款码', tone: toMinorBig(s?.wechatAlipayCashBalance) < 0n ? 'neg' : 'default' },
      { key: 'mall', label: '商场收银台 9xxxx', value: formatYuanExact(s?.mallCounterBalance), sub: '在用与历史待结专柜收银台', tone: toMinorBig(s?.mallCounterBalance) < 0n ? 'neg' : 'default' },
    ];
  }, [report, visibleSummaryRows.length]);

  const summaryColumns = useMemo<readonly UiDataColumn<FundAccountSummaryRow>[]>(() => [
    { key: 'group', header: '账户分组', render: r => <UiStatusTag className="fin-v2-status-compact" tone={r.group === 'BANK_PUBLIC' ? 'info' : r.group === 'WECHAT_ALIPAY_CASH' ? 'success' : 'warning'} label={ACCOUNT_GROUP_LABELS[r.group]} /> },
    { key: 'name', header: '资金账户', render: r => <><strong className="fin-v2-strong">{r.accountName}</strong>{!r.enabled ? <UiStatusTag tone="neutral" label="已停用" className="fin-v2-status-inline" /> : null}</> },
    { key: 'opening', header: '期初余额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => { const m = toMinorBig(r.openingBalance); return <span className={m < 0n ? 'fin-v2-neg' : m === 0n ? 'fin-v2-muted' : undefined}>{formatPlainMoneyExact(r.openingBalance)}</span>; } },
    { key: 'inflow', header: '本期流入', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => (toMinorBig(r.periodInflow) > 0n ? <span className="fin-v2-pos">{formatPlainMoneyExact(r.periodInflow)}</span> : <span className="fin-v2-muted">—</span>) },
    { key: 'outflow', header: '本期流出', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => (toMinorBig(r.periodOutflow) > 0n ? <span className="fin-v2-neg">{formatPlainMoneyExact(r.periodOutflow)}</span> : <span className="fin-v2-muted">—</span>) },
    { key: 'closing', header: '期末余额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => <strong className={toMinorBig(r.closingBalance) < 0n ? 'fin-v2-neg' : 'fin-v2-strong'}>{formatPlainMoneyExact(r.closingBalance)}</strong> },
    { key: 'actions', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: r => <UiCellLink onClick={() => openAccountLedger(r.accountId)}>查看流水</UiCellLink> },
  ], [openAccountLedger]);

  if (selectedAccountId) {
    const totalEntries = ledger?.totalEntries ?? ledger?.entries.length ?? 0, displayedPage = ledger?.page ?? 1, displayedPageSize = (ledger?.pageSize ?? ledgerPageSize) as 50 | 100 | 200;
    const accObj = refs?.accounts.find(a => a.id === selectedAccountId);
    const accGroup = ledger?.group ?? accObj?.group ?? 'BANK_PUBLIC';
    const accName = ledger?.accountName ?? accObj?.name ?? '资金账户';
    const selectedAccMethod = accObj?.paymentMethodId ?? '';
    const activeMethod = ledgerMethodId === null ? selectedAccMethod : ledgerMethodId;
    const displayAccId = ledgerMethodId !== null && ledgerMethodId !== '' && ledgerMethodId !== selectedAccMethod ? '' : selectedAccountId;
    const ledgerAccChoices = buildAccountChoices(refs, { showBalance: true, includeDisabled: true, paymentMethodId: activeMethod || null, alwaysIncludeAccountIds: displayAccId ? [displayAccId] : [] });
    const closeBalM = ledger ? toMinorBig(ledger.closingBalance) : 0n;
    const ledgerRows: FundLedgerDisplayRow[] = [];
    if (ledger) {
      if (displayedPage === 1) ledgerRows.push({ kind: 'opening', key: 'OPENING', dateLabel: detail.dateFrom || '期初', openingBalance: ledger.openingBalance });
      for (const day of groupLedgerEntriesByDay(ledger.entries)) {
        const hasExpanded = day.entries.some(e => e.sourceKind === 'SALES_DAILY' && Boolean(expandedDays[e.businessDate]));
        const showSubtotal = day.entries.length > 1 || hasExpanded;
        day.entries.forEach((entry, idx) => {
          const isLastEntry = idx === day.entries.length - 1;
          ledgerRows.push({ kind: 'entry', key: `${entry.businessDate}-${entry.number}-${idx}`, entry, isDayEnd: !showSubtotal && isLastEntry });
          if (entry.sourceKind === 'SALES_DAILY') {
            const expanded = expandedDays[entry.businessDate];
            if (expanded === 'loading') ledgerRows.push({ kind: 'sales-loading', key: `loading-${entry.businessDate}`, businessDate: entry.businessDate });
            else if (Array.isArray(expanded)) for (const item of expanded) ledgerRows.push({ kind: 'sales-sub', key: `sub-${entry.businessDate}-${item.salesId}`, item });
          }
        });
        if (showSubtotal) {
          ledgerRows.push({ kind: 'daily-subtotal', key: `daily-${day.businessDate}`, inflowMinor: day.inflowMinor, outflowMinor: day.outflowMinor, netMinor: day.netMinor, closingBalanceMinor: day.closingBalanceMinor });
        }
      }
    }
    const ledgerColumns: readonly UiDataColumn<FundLedgerDisplayRow>[] = [
      { key: 'date', header: '日期', className: 'nj-tabular', render: r => (r.kind === 'opening' ? r.dateLabel : r.kind === 'daily-subtotal' ? '' : r.kind === 'sales-loading' ? <span className="fin-v2-sub-indent fin-v2-muted">↳ 展开中…</span> : r.kind === 'sales-sub' ? <span className="fin-v2-sub-indent">↳ {r.item.businessTime || '当日'}</span> : r.entry.businessDate) },
      { key: 'type', header: '业务类型', render: r => {
        if (r.kind === 'opening') return '期初余额';
        if (r.kind === 'daily-subtotal') return '日合计';
        if (r.kind === 'sales-loading') return '';
        if (r.kind === 'sales-sub') return <span className="fin-v2-muted">销货单</span>;
        const dM = toMinorBig(r.entry.delta);
        return (
          <span className="fin-v2-ledger-type-cell">
            <UiStatusTag className="fin-v2-status-compact" tone={ledgerSourceTone(r.entry.sourceKind)} label={FUND_LABELS[r.entry.sourceKind]} />
            {r.entry.sourceKind === 'ACCOUNT_TRANSFER' && dM !== 0n ? <span className="fin-v2-xfer-dir">{dM > 0n ? '转入' : '转出'}</span> : null}
          </span>
        );
      } },
      { key: 'number', header: '单据编号', className: 'nj-tabular', render: r => {
        if (r.kind === 'opening' || r.kind === 'daily-subtotal') return '';
        if (r.kind === 'sales-loading') return <span className="nj-skel-bar fin-v2-skel-inline" aria-hidden="true" />;
        if (r.kind === 'sales-sub') { const h = resolveCrossModuleHash('SALES', r.item.salesId, false); return h ? <UiCellLink variant="number" onClick={() => navigateV2Hash(h)}>{r.item.number}</UiCellLink> : r.item.number; }
        const e = r.entry;
        if (e.sourceKind === 'SALES_DAILY') return <UiCellLink variant="number" onClick={() => void toggleDay(e.businessDate)}>{expandedDays[e.businessDate] ? `▾ 收起 ${e.salesCount ?? 0} 笔` : `▸ 展开 ${e.salesCount ?? 0} 笔`}</UiCellLink>;
        // PURCHASE rows in fund ledger reference finance_purchase_ap_bridge.id (not purchase_header.id), so stay plain text like legacy.
        if (e.documentId && e.sourceKind !== 'OPENING' && e.sourceKind !== 'PURCHASE') { const h = resolveCrossModuleHash(e.sourceKind, e.documentId, false); if (h) return <UiCellLink variant="number" onClick={() => navigateV2Hash(h)}>{e.number}</UiCellLink>; }
        return <span className="fin-v2-muted">{e.number}</span>;
      } },
      { key: 'scope', header: '归属 / 对方', className: 'fin-v2-ellipsis', cellTitle: r => (r.kind === 'entry' ? (r.entry.scopeLabel !== undefined ? r.entry.scopeLabel || '—' : r.entry.counterpartyOrSummary) : r.kind === 'sales-sub' ? ([r.item.hallName, r.item.customerName].filter(Boolean).join(' · ') || r.item.customerName) : undefined), render: r => (r.kind === 'opening' ? '期初资金结转' : r.kind === 'daily-subtotal' ? '' : r.kind === 'sales-loading' ? <span className="fin-v2-muted">正在加载 {r.businessDate} 销货明细…</span> : r.kind === 'sales-sub' ? ([r.item.hallName, r.item.customerName].filter(Boolean).join(' · ') || r.item.customerName) : (r.entry.scopeLabel !== undefined ? r.entry.scopeLabel || '—' : r.entry.counterpartyOrSummary)) },
      { key: 'note', header: '备注', className: 'fin-v2-wrap', cellTitle: r => (r.kind === 'entry' ? r.entry.note ?? undefined : r.kind === 'sales-sub' ? ([r.item.note, r.item.splitSummary].filter(Boolean).join('；') || undefined) : undefined), render: r => (r.kind === 'opening' ? <span className="fin-v2-muted">—</span> : r.kind === 'daily-subtotal' || r.kind === 'sales-loading' ? '' : r.kind === 'sales-sub' ? ([r.item.note, r.item.splitSummary].filter(Boolean).join('；') || <span className="fin-v2-muted">—</span>) : (r.entry.note || <span className="fin-v2-muted">—</span>)) },
      { key: 'inflow', header: '收入 (+)', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
        if (r.kind === 'opening' || r.kind === 'sales-loading') return '';
        if (r.kind === 'daily-subtotal') return r.inflowMinor > 0n ? <span className="fin-v2-pos">{formatExactMoney(r.inflowMinor)}</span> : '';
        const dM = toMinorBig(r.kind === 'sales-sub' ? r.item.delta : r.entry.delta), rawIn = r.kind === 'sales-sub' ? r.item.inflow : r.entry.inflow;
        const inM = rawIn !== undefined ? toMinorBig(rawIn) : dM > 0n ? dM : 0n;
        return inM > 0n ? <span className="fin-v2-pos">{formatExactMoney(inM)}</span> : '';
      } },
      { key: 'outflow', header: '支出 (-)', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
        if (r.kind === 'opening' || r.kind === 'sales-loading') return '';
        if (r.kind === 'daily-subtotal') return r.outflowMinor > 0n ? <span className="fin-v2-neg">{formatExactMoney(r.outflowMinor)}</span> : '';
        const dM = toMinorBig(r.kind === 'sales-sub' ? r.item.delta : r.entry.delta), rawOut = r.kind === 'sales-sub' ? r.item.outflow : r.entry.outflow;
        const outM = rawOut !== undefined ? toMinorBig(rawOut) : dM < 0n ? -dM : 0n;
        return outM > 0n ? <span className="fin-v2-neg">{formatExactMoney(outM)}</span> : '';
      } },
      { key: 'delta', header: '本笔增减', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
        if (r.kind === 'opening') return <span className="fin-v2-muted">—</span>;
        if (r.kind === 'sales-loading') return '';
        if (r.kind === 'daily-subtotal') return <span className={r.netMinor > 0n ? 'fin-v2-pos' : r.netMinor < 0n ? 'fin-v2-neg' : 'fin-v2-muted'}>{r.netMinor === 0n ? '0.00' : formatSignedExactPlain(r.netMinor)}</span>;
        const dM = toMinorBig(r.kind === 'sales-sub' ? r.item.delta : r.entry.delta);
        return <span className={dM > 0n ? 'fin-v2-pos' : dM < 0n ? 'fin-v2-neg' : 'fin-v2-muted'}>{dM === 0n ? '0.00' : formatSignedExactPlain(dM)}</span>;
      } },
      { key: 'balance', header: '账户余额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
        if (r.kind === 'sales-loading' || r.kind === 'sales-sub') return <span className="fin-v2-muted">—</span>;
        if (r.kind === 'daily-subtotal') return <strong className={r.closingBalanceMinor < 0n ? 'fin-v2-neg' : 'fin-v2-strong'}>{formatExactMoney(r.closingBalanceMinor)}</strong>;
        const m = toMinorBig(r.kind === 'opening' ? r.openingBalance : r.entry.runningBalance);
        return <strong className={m < 0n ? 'fin-v2-neg' : 'fin-v2-strong'}>{formatExactMoney(m)}</strong>;
      } },
    ];
    return (
      <UiListPage className="fin-v2-page">
        <UiPageHeader title={<span className="fin-v2-header-title-wrap"><span>资金流水明细</span><span className="fin-v2-header-meta"><UiStatusTag className="fin-v2-status-compact" tone={accGroup === 'BANK_PUBLIC' ? 'info' : accGroup === 'WECHAT_ALIPAY_CASH' ? 'success' : 'warning'} label={ACCOUNT_GROUP_LABELS[accGroup]} /><strong>{accName}</strong>{ledger ? <span>当前余额 <strong className={closeBalM < 0n ? 'fin-v2-neg' : 'fin-v2-strong'}>{formatYuanExact(ledger.closingBalance)}</strong></span> : null}</span></span>} actions={<><UiButton disabled={!ledger || ledgerLoading || exporting} loading={exporting} onClick={() => void exportLedger()}>{exporting ? '导出中…' : '导出流水 Excel'}</UiButton><UiButton onClick={() => exitAccountLedger()}>← 返回全部账户</UiButton></>} />
        <UiFilterRegion className="fin-v2-filter-region" aria-label="资金流水筛选">
          <div className="fin-v2-filter-row">
            <UiFilterField label="收款方式" htmlFor={`${filterIdPrefix}-ledger-method`} className="fin-v2-filter-select-xs">
              <FinanceSingleFilterSelect id={`${filterIdPrefix}-ledger-method`} label="收款方式" choices={methodFilterChoices} value={activeMethod} placeholder="全部方式" allLabel="全部方式" resetEpoch={resetEpoch} onChange={v => setLedgerMethodId(v)} />
            </UiFilterField>
            <UiFilterField label="资金账户" htmlFor={`${filterIdPrefix}-ledger-acc`} className="fin-v2-filter-select-lg">
              <UiSelect id={`${filterIdPrefix}-ledger-acc`} choices={ledgerAccChoices} value={displayAccId} allowClear popupMatchWidth={false} popupMinWidth={360} highlightMatch placeholder="直搜尾号切换账户" ariaLabel="切换资金账户" onChange={v => { if (v) openAccountLedger(v); else exitAccountLedger(); }} />
            </UiFilterField>
            <UiFilterField label="流水日期" htmlFor={`${filterIdPrefix}-ledger-date`} className="fin-v2-filter-date"><UiDateRange id={`${filterIdPrefix}-ledger-date`} label="流水日期" start={dateFrom} end={dateTo} onChange={(s, e) => { setDateFrom(s); setDateTo(e); }} /></UiFilterField>
            <UiFilterField label="销货展示">
              <UiSegmented ariaLabel="销货流水展示方式" disabled={ledgerLoading} value={draftCollapse ? 'DAILY' : 'DETAIL'} onChange={v => setDraftCollapse(v === 'DAILY')} items={[{ value: 'DAILY', label: '按日汇总' }, { value: 'DETAIL', label: '逐笔展开' }]} />
            </UiFilterField>
            {detailDatesChanged || draftCollapse !== collapseDailySales ? <span role="status" className="fin-v2-muted">筛选条件已修改，点击「查询」更新列表</span> : null}
            <div className="fin-v2-filter-actions"><UiButton type="primary" onClick={() => void loadLedger(selectedAccountId, { dateFrom, dateTo, collapse: draftCollapse, page: 1 })}>查询</UiButton><UiButton onClick={() => { setDateFrom(''); setDateTo(''); setLedgerMethodId(null); setResetEpoch(e => e + 1); setDraftCollapse(true); void loadLedger(selectedAccountId, { dateFrom: '', dateTo: '', collapse: true, page: 1 }); }}>重置</UiButton></div>
          </div>
          {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void loadLedger(selectedAccountId)}>重试</UiButton>}>{error}</UiAlertBar> : null}
        </UiFilterRegion>
        <UiDataTable<FundLedgerDisplayRow> className="fin-v2-table" scrollRef={ledgerScrollRef} ariaLabel="资金流水明细表" rows={ledgerRows} columns={ledgerColumns} rowKey={r => r.key} loading={ledgerLoading && !ledger} rowClassName={r => (r.kind === 'opening' ? 'fin-v2-row-opening' : r.kind === 'daily-subtotal' ? 'fin-v2-row-daily' : (r.kind === 'sales-sub' || r.kind === 'sales-loading') ? 'fin-v2-row-sub' : r.kind === 'entry' && r.isDayEnd ? 'fin-v2-row-day-end' : undefined)} empty={<UiEmpty message={error ? '账户流水加载失败，请重试' : '本期暂无账户流水'} />} />
        <UiPagination className="fin-v2-footer" total={totalEntries} {...(ledger?.totalPages ? { totalPages: ledger.totalPages } : {})} current={displayedPage} pageSize={displayedPageSize} pageSizes={[50, 100, 200]} unit="条" pageSizeAriaLabel="每页流水条数" summary={ledger ? <span className="fin-v2-totals-formula">期初 <strong>{formatExactMoney(toMinorBig(ledger.openingBalance))}</strong> + 本期收入 <strong className="fin-v2-pos">{formatExactMoney(toMinorBig(ledger.periodInflow))}</strong> − 本期支出 <strong className="fin-v2-neg">{formatExactMoney(toMinorBig(ledger.periodOutflow))}</strong> = 期末 <strong className={closeBalM < 0n ? 'fin-v2-neg' : ''}>{formatExactMoney(closeBalM)}</strong></span> : undefined} onPageChange={p => { if (!ledgerLoading) { if (ledgerScrollRef.current) ledgerScrollRef.current.scrollTop = 0; void loadLedger(selectedAccountId, { page: p }); } }} onPageSizeChange={s => { if (!ledgerLoading) { if (ledgerScrollRef.current) ledgerScrollRef.current.scrollTop = 0; void loadLedger(selectedAccountId, { page: 1, pageSize: s as 50 | 100 | 200 }); } }} />
      </UiListPage>
    );
  }

  return (
    <UiListPage className="fin-v2-page">
      <UiPageHeader title="资金余额与流水" actions={<UiButton disabled={!report || loading || exporting} loading={exporting} onClick={() => void exportSummary()}>{exporting ? '导出中…' : '导出余额表 Excel'}</UiButton>} />
      <UiFilterRegion className="fin-v2-filter-region" aria-label="资金余额筛选">
        <div className="fin-v2-filter-row">
          <UiFilterField label="账户分组" htmlFor={`${filterIdPrefix}-grp`} className="fin-v2-filter-select-md">
            <UiFilterSelect id={`${filterIdPrefix}-grp`} label="账户分组" choices={GROUP_FILTER_CHOICES} value={selectedGroups} placeholder="全部账户分组" allLabel="全部账户分组" onChange={setSelectedGroups} />
          </UiFilterField>
          <UiFilterField label="收款方式" htmlFor={`${filterIdPrefix}-jump-method`} className="fin-v2-filter-select-xs">
            <FinanceSingleFilterSelect id={`${filterIdPrefix}-jump-method`} label="收款方式" choices={methodFilterChoices} value={jumpMethodId} placeholder="全部方式" allLabel="全部方式" resetEpoch={resetEpoch} onChange={setJumpMethodId} />
          </UiFilterField>
          <UiFilterField label="直达账户流水" htmlFor={`${filterIdPrefix}-jump-acc`} className="fin-v2-filter-select-md">
            <UiSelect id={`${filterIdPrefix}-jump-acc`} choices={jumpAccountChoices} value="" allowClear popupMatchWidth={false} popupMinWidth={360} highlightMatch placeholder="搜索账户 / 尾号" ariaLabel="直达资金账户流水" onChange={v => { if (v) openAccountLedger(v); }} />
          </UiFilterField>
          <UiFilterField label="统计日期" htmlFor={`${filterIdPrefix}-sum-date`} className="fin-v2-filter-date"><UiDateRange id={`${filterIdPrefix}-sum-date`} label="统计日期" start={dateFrom} end={dateTo} onChange={(s, e) => { setDateFrom(s); setDateTo(e); }} /></UiFilterField>
          <div className="fin-v2-filter-switch"><UiSwitch size="small" checked={onlyNonZero} onChange={setOnlyNonZero} label="隐藏无动账零余额" /></div>
          {filtersChanged ? <span role="status" className="fin-v2-muted">筛选条件已修改，点击「查询」更新列表</span> : null}
          <div className="fin-v2-filter-actions"><UiButton type="primary" onClick={() => { if (summaryScrollRef.current) summaryScrollRef.current.scrollTop = 0; setRequested({ dateFrom, dateTo, selectedGroups, jumpMethodId, onlyNonZero }); }}>查询</UiButton><UiButton onClick={() => { setSelectedGroups([]); setJumpMethodId(''); setDateFrom(''); setDateTo(''); setOnlyNonZero(true); setResetEpoch(e => e + 1); setRequested({ dateFrom: '', dateTo: '', selectedGroups: [], jumpMethodId: '', onlyNonZero: true }); if (summaryScrollRef.current) summaryScrollRef.current.scrollTop = 0; }}>重置</UiButton></div>
        </div>
        {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>{error}</UiAlertBar> : null}
      </UiFilterRegion>
      <FinanceKpiStrip items={summaryKpiItems} columns={4} loading={loading && !report} />
      <UiDataTable<FundAccountSummaryRow> className="fin-v2-table" scrollRef={summaryScrollRef} ariaLabel="资金余额汇总表" rows={visibleSummaryRows} columns={summaryColumns} rowKey={row => row.accountId} loading={loading && !report} onRowClick={row => openAccountLedger(row.accountId)} empty={<UiEmpty message={error ? '资金余额尚未读取' : '暂无符合条件的资金账户'} />} />
      <footer className="nj-theme nj-pagination-footer fin-v2-footer">
        <div className="nj-pagination-left">{report ? <span>当前展示 <strong>{visibleSummaryRows.length} / {report.summary.totalAccountCount}</strong> 个账户</span> : <span className="fin-v2-muted">正在计算账户余额…</span>}</div>
        <div className="nj-pagination-right">{report ? <span>全部资金总余额 <strong className={toMinorBig(report.summary.totalBalance) < 0n ? 'fin-v2-neg' : 'fin-v2-strong'}>{formatYuanExact(report.summary.totalBalance)}</strong></span> : null}</div>
      </footer>
    </UiListPage>
  );
}
