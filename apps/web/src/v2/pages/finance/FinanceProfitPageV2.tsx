import { useReactivation } from '../../app/use-reactivation.ts';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { hasAnyStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import type { FinanceReferencesResult, ProfitMissingCostItem, ProfitReport, ProfitReportDrillItem, ProfitReportRow } from '../../../../../../packages/application/src/finance-ports.ts';
import { FinanceHttpError, createFinanceHttpClient, todayIso } from '../../../finance/client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiDateRange, UiDrawer, UiEmpty, UiFilterField, UiFilterRegion, UiListPage, UiPageHeader, UiSegmented, UiStatusTag, UiSwitch, UiWarehousePicker, type UiDataColumn } from '../../ui/index.ts';
import { currentMonthKey, formatExactMoney, formatPctDisplay, formatPlainMoneyExact, formatSignedExactPlain, formatSignedYuanMinor, formatYuanExact, monthDateRange, quickDateRange, resolveCrossModuleHash, shouldHideRetiredZeroProfitRow, toMinorBig, type EmptyFinanceRouteState } from './finance-v2-core.ts';
import { FinanceKpiStrip, FinanceMonthPickerV2, buildFinanceHallPickerOptions, dispatchFinanceError, exportFinanceXlsx, navigateV2Hash, useAbortableRef, useExportGuard, type FinanceKpiCardItem } from './finance-v2-shared.tsx';

type ProfitPeriodMode = 'MONTH' | 'RANGE';
type ProfitDisplayRow =
  | { readonly kind: 'unit'; readonly key: string; readonly row: ProfitReportRow }
  | { readonly kind: 'store-subtotal'; readonly key: 'STORE_SUBTOTAL'; readonly label: string; readonly salesMinor: bigint; readonly costMinor: bigint; readonly grossMinor: bigint; readonly expMinor: bigint; readonly contribMinor: bigint; readonly hiddenRetiredCount: number };
interface IndexedDrillItem { readonly rowId: string; readonly item: ProfitReportDrillItem; }
interface IndexedMissingCostItem { readonly rowId: string; readonly item: ProfitMissingCostItem; }

export function FinanceProfitPageV2({ active, session, principal }: V2RegisteredPageProps<EmptyFinanceRouteState>) {
  const client = useMemo(() => createFinanceHttpClient(session.http), [session.http]);
  const canViewPurchase = hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE'), filterIdPrefix = useId();
  const initRange = useMemo(() => quickDateRange('YTD'), []);
  const [periodMode, setPeriodMode] = useState<ProfitPeriodMode>('RANGE');
  const [monthKey, setMonthKey] = useState<string>(() => currentMonthKey());
  const [dateFrom, setDateFrom] = useState(initRange.from), [dateTo, setDateTo] = useState(initRange.to);
  const [selectedHallIds, setSelectedHallIds] = useState<string[]>([]);
  const [draftShowRetiredZero, setDraftShowRetiredZero] = useState(false);
  const [requested, setRequested] = useState({ dateFrom: initRange.from, dateTo: initRange.to, selectedHallIds, showRetiredZero: false });
  const [drillUnitKey, setDrillUnitKey] = useState<string | null>(null);
  const [refs, setRefs] = useState<FinanceReferencesResult | null>(null);
  const [{ report, applied }, setResult] = useState({ report: null as ProfitReport | null, applied: requested }), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);
  const { selectedHallIds: appliedHallIds, showRetiredZero } = applied;
  const loadReqSeqRef = useRef(0), refsAbort = useAbortableRef(), loadAbort = useAbortableRef(), tableScrollRef = useRef<HTMLDivElement>(null);
  const openDrill = useCallback((key: string) => { setRequested(applied); setDrillUnitKey(key); }, [applied]);
  const closeDrill = useCallback(() => setDrillUnitKey(null), []);
  const { exporting, runExport } = useExportGuard();

  useEffect(() => {
    const ctrl = refsAbort.next();
    void client.readReferences(ctrl.signal).then(r => { if (!ctrl.signal.aborted) setRefs(r); }).catch(() => {});
    return () => ctrl.abort();
  }, [client, refsAbort]);

  const load = useCallback(async () => {
    const ctrl = loadAbort.next();
    const reqSeq = ++loadReqSeqRef.current; setLoading(true); setError(null);
    try {
      const res = await client.queryProfitReport({ dateFrom: requested.dateFrom || null, dateTo: requested.dateTo || null, search: '', drillUnitKey }, ctrl.signal);
      if (reqSeq === loadReqSeqRef.current && !ctrl.signal.aborted) setResult({ report: res, applied: requested });
    } catch (err) {
      if (reqSeq === loadReqSeqRef.current && !ctrl.signal.aborted) dispatchFinanceError(err, session.onAccessFailure, setError, '加载经营利润表失败');
    } finally { if (reqSeq === loadReqSeqRef.current) setLoading(false); }
  }, [client, requested, drillUnitKey, session, loadAbort]);
  useReactivation(active, () => void load());
  useEffect(() => { void load(); return () => loadAbort.abort(); }, [load, loadAbort]);

  const hallPickerOptions = useMemo(() => {
    const seen = new Set<string>();
    const merged: { id: string; name: string; enabled: boolean }[] = [];
    for (const h of refs?.halls ?? []) {
      seen.add(h.id);
      merged.push({ id: h.id, name: h.name, enabled: h.enabled });
    }
    for (const r of report?.rows ?? []) {
      if (r.scopeKind !== 'HALL' || !r.hallId || seen.has(r.hallId)) continue;
      seen.add(r.hallId);
      merged.push({ id: r.hallId, name: r.unitName, enabled: r.enabled });
    }
    return buildFinanceHallPickerOptions(merged, principal.hallId, { includeDisabled: true });
  }, [refs, report?.rows, principal.hallId]);

  const handlePeriodModeChange = (nextMode: ProfitPeriodMode) => {
    setPeriodMode(nextMode);
    if (nextMode === 'MONTH') {
      const r = monthDateRange(monthKey);
      setDateFrom(r.from); setDateTo(r.to);
    }
  };
  const handleMonthChange = (nextYm: string) => {
    setMonthKey(nextYm);
    const r = monthDateRange(nextYm);
    setDateFrom(r.from); setDateTo(r.to);
  };
  const handlePickYtd = () => {
    const r = quickDateRange('YTD');
    setPeriodMode('RANGE');
    setDateFrom(r.from); setDateTo(r.to);
  };
  const filtersChanged = dateFrom !== applied.dateFrom || dateTo !== applied.dateTo || draftShowRetiredZero !== showRetiredZero
    || selectedHallIds.length !== appliedHallIds.length || selectedHallIds.some(id => !appliedHallIds.includes(id));
  const handleQuery = () => {
    setRequested({ dateFrom, dateTo, selectedHallIds, showRetiredZero: draftShowRetiredZero });
    if (tableScrollRef.current) tableScrollRef.current.scrollTop = 0;
  };
  const handleReset = () => {
    const r = quickDateRange('YTD');
    setPeriodMode('RANGE'); setMonthKey(currentMonthKey());
    setDateFrom(r.from); setDateTo(r.to);
    setSelectedHallIds([]); setDraftShowRetiredZero(false);
    setRequested({ dateFrom: r.from, dateTo: r.to, selectedHallIds: [], showRetiredZero: false });
    if (tableScrollRef.current) tableScrollRef.current.scrollTop = 0;
  };

  const isHallSubset = appliedHallIds.length > 0 && appliedHallIds.length < hallPickerOptions.warehouses.length;

  const { hallRows, visibleHallRows, hiddenRetiredCount, hqRows, storeTotals, allStoreExpMinor, hqExpenseMinor, companySalesCount } = useMemo(() => {
    const allRows = report?.rows ?? [];
    const allHalls = allRows.filter(r => r.scopeKind === 'HALL');
    const hqs = allRows.filter(r => r.scopeKind !== 'HALL');
    const selectedSet = new Set(appliedHallIds);
    const halls = isHallSubset ? allHalls.filter(r => r.hallId && selectedSet.has(r.hallId)) : allHalls;
    const hidden = isHallSubset ? [] : halls.filter(shouldHideRetiredZeroProfitRow);
    const visible = (showRetiredZero || isHallSubset) ? halls : halls.filter(r => !shouldHideRetiredZeroProfitRow(r));
    let salesMinor = 0n, costMinor = 0n, grossMinor = 0n, expMinor = 0n, contribMinor = 0n;
    for (const r of halls) {
      salesMinor += toMinorBig(r.netSales); costMinor += toMinorBig(r.refCost);
      grossMinor += toMinorBig(r.grossProfit); expMinor += toMinorBig(r.operatingExpense);
      contribMinor += toMinorBig(r.netContribution);
    }
    let allStoreExp = 0n, companySalesCnt = 0;
    for (const r of allHalls) { allStoreExp += toMinorBig(r.operatingExpense); companySalesCnt += r.salesCount; }
    let hqExp = 0n;
    for (const r of hqs) { hqExp += toMinorBig(r.operatingExpense); companySalesCnt += r.salesCount; }
    return {
      hallRows: halls,
      visibleHallRows: visible,
      hiddenRetiredCount: hidden.length,
      hqRows: hqs,
      storeTotals: { salesMinor, costMinor, grossMinor, expMinor, contribMinor },
      allStoreExpMinor: allStoreExp,
      hqExpenseMinor: hqExp,
      companySalesCount: companySalesCnt,
    };
  }, [report?.rows, appliedHallIds, isHallSubset, showRetiredZero]);

  const exportReport = () => report ? runExport(async () => {
    const exportRows = isHallSubset ? hallRows : report.rows;
    const rows: string[][] = [['营业厅/部门', '销售净额', '货品成本', '参考毛利', '毛利率', '门店支出', '门店利润', '净利率'], ...exportRows.map(r => [r.unitName, r.netSales, r.refCost, r.grossProfit, r.grossMarginPct ?? '—', r.operatingExpense, r.netContribution, r.netMarginPct ?? '—'])];
    if (!isHallSubset) {
      if (toMinorBig(report.otherIncomeTotal) !== 0n) rows.push(['其他经营收入（日常收入单）', '—', '—', '—', '—', '—', report.otherIncomeTotal, '—']);
      if (toMinorBig(report.settlementAdjustmentTotal) !== 0n || (report.settlementAdjustmentCount ?? 0) > 0) rows.push(['往来抹零与坏账核销', '—', '—', '—', '—', '—', report.settlementAdjustmentTotal, '—']);
      rows.push(['全公司合计', report.summary.netSales, report.summary.refCost, report.summary.grossProfit, report.summary.grossMarginPct ?? '—', report.summary.operatingExpense, report.summary.netProfit, report.summary.netMarginPct ?? '—']);
    }
    await exportFinanceXlsx(rows, '经营利润表', `经营利润表_${applied.dateFrom || '期初'}_${applied.dateTo || todayIso()}.xlsx`);
  }, err => setError(err instanceof FinanceHttpError ? err.message : '导出经营利润表失败，请重试')) : undefined;
  const exportDrill = () => report?.drilldown ? runExport(
    () => exportFinanceXlsx([['日期', '单据编号', '项目', '用途说明', '金额'], ...report.drilldown!.items.map(i => [i.businessDate, i.number, i.categoryName, i.purpose ?? '', i.amount])], report.drilldown!.unitName, `${report.drilldown!.unitName}_明细_${todayIso()}.xlsx`),
    err => setError(err instanceof FinanceHttpError ? err.message : '导出下钻明细失败，请重试'),
  ) : undefined;

  const kpiItems = useMemo<readonly FinanceKpiCardItem[]>(() => {
    const s = report?.summary, expM = toMinorBig(s?.operatingExpense), otherM = toMinorBig(report?.otherIncomeTotal), netM = toMinorBig(s?.netProfit);
    const scopePrefix = isHallSubset ? '全公司 · ' : '';
    const expSub = report
      ? `${scopePrefix}门店 ¥${formatExactMoney(allStoreExpMinor)} · 总部 ¥${formatExactMoney(hqExpenseMinor)}`
      : '门店直接支出与总部公共费用';
    return [
      { key: 'sales', label: '销售净额', value: formatYuanExact(s?.netSales), sub: report ? `${scopePrefix}已审销货单 · 共 ${companySalesCount} 笔` : '已审销货单净额' },
      { key: 'gross', label: '参考毛利', value: formatYuanExact(s?.grossProfit), sub: s ? `货品成本 ${formatYuanExact(s.refCost)} · 毛利率 ${formatPctDisplay(s.grossMarginPct)}` : '按标准进价估算' },
      { key: 'expense', label: '总支出', value: formatYuanExact(s?.operatingExpense), sub: expSub, tone: expM < 0n ? 'pos' : expM > 0n ? 'neg' : 'default' },
      { key: 'other', label: '其他经营收入', value: formatYuanExact(report?.otherIncomeTotal, true), sub: '日常收入单（利息、租金等）', tone: otherM >= 0n ? 'pos' : 'neg' },
      { key: 'net', label: '参考经营净利', value: formatYuanExact(s?.netProfit, true), sub: s?.netMarginPct ? `${scopePrefix}净利率 ${formatPctDisplay(s.netMarginPct)}` : '按单据日期实时计算', tone: netM >= 0n ? 'pos' : 'neg' },
    ];
  }, [report, isHallSubset, allStoreExpMinor, hqExpenseMinor, companySalesCount]);

  const tableRows = useMemo<readonly ProfitDisplayRow[]>(() => {
    if (!report || visibleHallRows.length === 0) return [];
    const out: ProfitDisplayRow[] = visibleHallRows.map(row => ({ kind: 'unit', key: row.unitKey, row }));
    out.push({
      kind: 'store-subtotal',
      key: 'STORE_SUBTOTAL',
      label: isHallSubset ? `所选门店合计（${hallRows.length} 家）` : `各门店合计（${hallRows.length} 家）`,
      salesMinor: storeTotals.salesMinor,
      costMinor: storeTotals.costMinor,
      grossMinor: storeTotals.grossMinor,
      expMinor: storeTotals.expMinor,
      contribMinor: storeTotals.contribMinor,
      hiddenRetiredCount: showRetiredZero || isHallSubset ? 0 : hiddenRetiredCount,
    });
    return out;
  }, [report, visibleHallRows, hallRows.length, isHallSubset, storeTotals, showRetiredZero, hiddenRetiredCount]);

  const columns = useMemo<readonly UiDataColumn<ProfitDisplayRow>[]>(() => [
    { key: 'unit', header: '营业厅', render: r => r.kind === 'store-subtotal' ? <><strong className="fin-v2-strong">{r.label}</strong>{r.hiddenRetiredCount > 0 ? <span className="fin-v2-inline-meta">含 {r.hiddenRetiredCount} 家已撤柜微调</span> : null}</> : <><strong className="fin-v2-strong">{r.row.unitName}</strong>{!r.row.enabled ? <UiStatusTag tone="neutral" label="已撤柜" className="fin-v2-status-inline" /> : null}</> },
    { key: 'netSales', header: '销售净额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => r.kind === 'store-subtotal' ? formatExactMoney(r.salesMinor) : toMinorBig(r.row.netSales) !== 0n ? formatPlainMoneyExact(r.row.netSales) : <span className="fin-v2-muted">—</span> },
    { key: 'refCost', header: '货品成本', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
      if (r.kind === 'store-subtotal') return formatExactMoney(r.costMinor);
      const costM = toMinorBig(r.row.refCost), mk = r.row.scopeKind === 'HALL' && r.row.hallId ? `MISSING_COST:HALL:${r.row.hallId}` : 'MISSING_COST:HQ';
      return <>{r.row.missingCostLines > 0 ? <UiButton type="secondary" status="warning" className="fin-v2-missing-btn" title={`点击查看 ${r.row.missingCostLines} 笔缺标准进价明细`} onClick={() => openDrill(mk)}>缺价{r.row.missingCostLines}笔</UiButton> : null}{costM !== 0n || r.row.missingCostLines > 0 ? formatPlainMoneyExact(r.row.refCost) : <span className="fin-v2-muted">—</span>}</>;
    } },
    { key: 'grossProfit', header: '参考毛利', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => r.kind === 'store-subtotal' ? formatExactMoney(r.grossMinor) : (toMinorBig(r.row.netSales) !== 0n || toMinorBig(r.row.grossProfit) !== 0n) ? formatPlainMoneyExact(r.row.grossProfit) : <span className="fin-v2-muted">—</span> },
    { key: 'grossMargin', header: '毛利率', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
      if (r.kind === 'store-subtotal') return r.salesMinor > 0n ? `${((Number(r.grossMinor) / Number(r.salesMinor)) * 100).toFixed(1)}%` : <span className="fin-v2-muted">—</span>;
      return r.row.grossMarginPct ? formatPctDisplay(r.row.grossMarginPct) : <span className="fin-v2-muted">—</span>;
    } },
    { key: 'expense', header: '门店支出', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => r.kind === 'store-subtotal' ? formatExactMoney(r.expMinor) : (toMinorBig(r.row.operatingExpense) !== 0n || r.row.expenseLines > 0) ? <UiCellLink variant="number" onClick={() => openDrill(r.row.unitKey)}>{formatPlainMoneyExact(r.row.operatingExpense)}</UiCellLink> : <span className="fin-v2-muted">—</span> },
    { key: 'contribution', header: '门店利润', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
      if (r.kind === 'store-subtotal') return <span className={r.contribMinor > 0n ? 'fin-v2-pos' : r.contribMinor < 0n ? 'fin-v2-neg' : 'fin-v2-muted'}>{formatSignedExactPlain(r.contribMinor)}</span>;
      const contribM = toMinorBig(r.row.netContribution);
      return <span className={contribM > 0n ? 'fin-v2-pos' : contribM < 0n ? 'fin-v2-neg' : 'fin-v2-muted'}>{formatPlainMoneyExact(r.row.netContribution, true)}</span>;
    } },
    { key: 'netMargin', header: '净利率', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
      if (r.kind === 'store-subtotal') {
        if (r.salesMinor <= 0n) return <span className="fin-v2-muted">—</span>;
        return <span className={r.contribMinor > 0n ? 'fin-v2-pos' : r.contribMinor < 0n ? 'fin-v2-neg' : undefined}>{`${((Number(r.contribMinor) / Number(r.salesMinor)) * 100).toFixed(1)}%`}</span>;
      }
      const contribM = toMinorBig(r.row.netContribution);
      return r.row.netMarginPct ? <span className={contribM > 0n ? 'fin-v2-pos' : contribM < 0n ? 'fin-v2-neg' : undefined}>{formatPctDisplay(r.row.netMarginPct)}</span> : <span className="fin-v2-muted">—</span>;
    } },
  ], [openDrill]);

  const drillRows = useMemo<readonly IndexedDrillItem[]>(() => (report?.drilldown?.items ?? []).map((item, idx) => ({ rowId: `${item.documentId}-${idx}`, item })), [report?.drilldown?.items]);
  const missingCostRows = useMemo<readonly IndexedMissingCostItem[]>(() => (report?.missingCostDrilldown?.items ?? []).map((item, idx) => ({ rowId: `${item.salesId}-${idx}`, item })), [report?.missingCostDrilldown?.items]);

  const drillColumns = useMemo<readonly UiDataColumn<IndexedDrillItem>[]>(() => [
    { key: 'date', header: '日期', className: 'nj-tabular', render: ({ item }) => item.businessDate },
    { key: 'number', header: '单据编号', className: 'nj-tabular', render: ({ item }) => { if (item.docKind === 'PARTY_ADJUST') return <span>{item.number}</span>; const h = resolveCrossModuleHash(item.docKind, item.documentId, canViewPurchase); return h ? <UiCellLink variant="number" onClick={() => navigateV2Hash(h)}>{item.number}</UiCellLink> : <span>{item.number}</span>; } },
    { key: 'category', header: '项目', render: ({ item }) => item.categoryName },
    { key: 'purpose', header: '用途说明', className: 'fin-v2-wrap fin-v2-muted', render: ({ item }) => item.purpose ?? '—' },
    { key: 'amount', header: '金额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: ({ item }) => <span className={toMinorBig(item.amount) < 0n ? 'fin-v2-neg' : 'fin-v2-strong'}>{formatPlainMoneyExact(item.amount, report?.drilldown?.unitKey === 'SETTLEMENT_ADJUST')}</span> },
  ], [canViewPurchase, report?.drilldown?.unitKey]);

  const missingCostColumns = useMemo<readonly UiDataColumn<IndexedMissingCostItem>[]>(() => {
    const cols: UiDataColumn<IndexedMissingCostItem>[] = [
      { key: 'date', header: '日期', className: 'nj-tabular', render: ({ item }) => item.businessDate },
      { key: 'number', header: '销货单号', className: 'nj-tabular', render: ({ item }) => { const h = resolveCrossModuleHash('SALES', item.salesId, canViewPurchase); return h ? <UiCellLink variant="number" onClick={() => navigateV2Hash(h)}>{item.number}</UiCellLink> : <span>{item.number}</span>; } },
      { key: 'product', header: '款号 / 商品', className: 'fin-v2-ellipsis', cellTitle: ({ item }) => `${item.productCode} ${item.productName}`, render: ({ item }) => `${item.productCode ? `${item.productCode} ` : ''}${item.productName}` },
      { key: 'spec', header: '规格', className: 'fin-v2-muted', render: ({ item }) => [item.colorName, item.sizeName].filter(Boolean).join(' / ') || '—' },
      { key: 'qty', header: '数量', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: ({ item }) => item.quantity },
      { key: 'price', header: '成交单价', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: ({ item }) => formatPlainMoneyExact(item.dealPrice) },
    ];
    if (canViewPurchase) cols.push({ key: 'action', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: ({ item }) => { const h = resolveCrossModuleHash('PRODUCT_EDIT', item.productId, canViewPurchase); return h ? <UiCellLink onClick={() => navigateV2Hash(h)}>补录进价</UiCellLink> : <span className="fin-v2-muted">—</span>; } });
    return cols;
  }, [canViewPurchase]);

  const showDrill = Boolean(drillUnitKey && !drillUnitKey.startsWith('MISSING_COST:') && report?.drilldown?.unitKey === drillUnitKey);
  const showMissing = Boolean(drillUnitKey?.startsWith('MISSING_COST:') && report?.missingCostDrilldown?.unitKey === drillUnitKey.slice('MISSING_COST:'.length));
  const otherIncM = toMinorBig(report?.otherIncomeTotal), adjM = toMinorBig(report?.settlementAdjustmentTotal), netM = toMinorBig(report?.summary.netProfit);
  const hqKey = hqRows[0]?.unitKey ?? 'HQ';
  const activeHallCount = hallRows.filter(h => h.enabled).length;
  const allHallContribMinor = useMemo(() => {
    let total = 0n;
    for (const r of report?.rows ?? []) if (r.scopeKind === 'HALL') total += toMinorBig(r.netContribution);
    return total;
  }, [report?.rows]);

  return (
    <UiListPage className="fin-v2-page">
      <UiPageHeader title="经营利润表" actions={<UiButton disabled={!report || loading || exporting} loading={exporting} onClick={() => void exportReport()}>{exporting ? '导出中…' : '导出 Excel'}</UiButton>} />
      <UiFilterRegion className="fin-v2-filter-region" aria-label="经营利润表筛选">
        <div className="fin-v2-filter-row">
          <UiFilterField label="统计周期">
            <UiSegmented ariaLabel="统计周期模式" value={periodMode} onChange={handlePeriodModeChange} items={[{ value: 'MONTH', label: '按月' }, { value: 'RANGE', label: '自定义区间' }]} />
          </UiFilterField>
          {periodMode === 'MONTH' ? (
            <UiFilterField label="统计月份" htmlFor={`${filterIdPrefix}-month`}>
              <FinanceMonthPickerV2 id={`${filterIdPrefix}-month`} value={monthKey} onChange={handleMonthChange} onPickYtd={handlePickYtd} />
            </UiFilterField>
          ) : (
            <UiFilterField label="统计日期" htmlFor={`${filterIdPrefix}-date`} className="fin-v2-filter-date">
              <UiDateRange id={`${filterIdPrefix}-date`} label="统计日期" start={dateFrom} end={dateTo} onChange={(s, e) => { setDateFrom(s); setDateTo(e); }} />
            </UiFilterField>
          )}
          <UiFilterField label="营业厅" htmlFor={`${filterIdPrefix}-unit`} className="fin-v2-filter-select-lg">
            <UiWarehousePicker
              {...hallPickerOptions}
              id={`${filterIdPrefix}-unit`}
              label="营业厅"
              valueKey="id"
              value={selectedHallIds}
              placeholder="全部营业厅"
              onChange={setSelectedHallIds}
            />
          </UiFilterField>
          {hiddenRetiredCount > 0 && !isHallSubset ? (
            <div className="fin-v2-filter-switch">
              <UiSwitch size="small" checked={draftShowRetiredZero} onChange={setDraftShowRetiredZero} label={`显示无经营撤柜店（${hiddenRetiredCount}）`} />
            </div>
          ) : null}
          {filtersChanged ? <span role="status" className="fin-v2-muted">筛选条件已修改，点击「查询」更新列表</span> : null}
          <div className="fin-v2-filter-actions"><UiButton type="primary" onClick={handleQuery}>查询</UiButton><UiButton onClick={handleReset}>重置</UiButton></div>
        </div>
        {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>{error}</UiAlertBar> : null}
      </UiFilterRegion>
      <FinanceKpiStrip items={kpiItems} columns={5} loading={loading && !report} />
      <UiDataTable<ProfitDisplayRow> className="fin-v2-table" scrollRef={tableScrollRef} ariaLabel="经营利润表门店明细" rows={tableRows} columns={columns} rowKey={item => item.key} loading={loading && !report} rowClassName={item => item.kind === 'store-subtotal' ? 'fin-v2-row-total' : drillUnitKey === item.key ? 'fin-v2-row-selected' : undefined} empty={<UiEmpty message={error ? '经营利润表尚未读取' : '本期暂无符合条件的门店销售与费用数据'} />} />
      {report ? (
        <section className="fin-v2-profit-bridge" aria-label="公司级收支调节与全公司合计">
          <div className="fin-v2-profit-bridge-items">
            <span className="fin-v2-profit-bridge-item">
              <span>全公司门店利润</span>
              <strong className={allHallContribMinor >= 0n ? 'fin-v2-pos' : 'fin-v2-neg'}>{formatSignedYuanMinor(allHallContribMinor)}</strong>
            </span>
            {hqExpenseMinor !== 0n || hqRows.some(r => r.expenseLines > 0) ? (
              <>
                <span className="fin-v2-profit-bridge-op">−</span>
                <span className="fin-v2-profit-bridge-item">
                  <span>总部公共费用</span>
                  <UiCellLink variant="number" className="fin-v2-profit-bridge-link" onClick={() => openDrill(hqKey)}>¥{formatExactMoney(hqExpenseMinor)}</UiCellLink>
                </span>
              </>
            ) : null}
            {otherIncM !== 0n ? (
              <>
                <span className="fin-v2-profit-bridge-op">+</span>
                <span className="fin-v2-profit-bridge-item">
                  <span>其他经营收入</span>
                  <UiCellLink variant="number" className="fin-v2-profit-bridge-link" onClick={() => openDrill('OTHER_INCOME')}>{formatYuanExact(report.otherIncomeTotal, true)}</UiCellLink>
                </span>
              </>
            ) : null}
            {(adjM !== 0n || (report.settlementAdjustmentCount ?? 0) > 0) ? (
              <>
                <span className="fin-v2-profit-bridge-op">+</span>
                <span className="fin-v2-profit-bridge-item">
                  <span>抹零与坏账</span>
                  <UiCellLink variant="number" className="fin-v2-profit-bridge-link" onClick={() => openDrill('SETTLEMENT_ADJUST')}>{formatYuanExact(report.settlementAdjustmentTotal, true)}</UiCellLink>
                </span>
              </>
            ) : null}
          </div>
          <div className="fin-v2-profit-bridge-net">
            <span>全公司参考经营净利</span>
            <strong className={netM >= 0n ? 'fin-v2-pos' : 'fin-v2-neg'}>
              {formatYuanExact(report.summary.netProfit, true)}
              {report.summary.netMarginPct ? `（${formatPctDisplay(report.summary.netMarginPct)}）` : ''}
            </strong>
          </div>
        </section>
      ) : null}
      <footer className="nj-theme nj-pagination-footer fin-v2-footer">
        <div className="nj-pagination-left">
          {report ? (
            <span className="fin-v2-muted">共 {hallRows.length} 家门店（在营 {activeHallCount} 家）· 点击门店支出或下方总部公共金额可查底层单据</span>
          ) : <span className="fin-v2-muted">正在汇总全公司经营利润…</span>}
        </div>
        <div className="nj-pagination-right"><span className="fin-v2-muted">按单据日期实时计算</span></div>
      </footer>
      {showDrill && report?.drilldown ? (
        <UiDrawer visible width={760} className="fin-v2-drawer--drill" closeLabel="关闭明细抽屉" bodyClassName="fin-v2-drawer-body" onClose={closeDrill} title={<div className="td-head-left"><span className="td-doc-no">{report.drilldown.unitName} · 明细</span><UiStatusTag tone="info" label={formatYuanExact(report.drilldown.totalAmount, report.drilldown.unitKey === 'SETTLEMENT_ADJUST')} /></div>} footer={<div className="fin-v2-drawer-foot"><span className="fin-v2-muted">共 {report.drilldown.items.length} 笔底层单据</span><UiButton disabled={loading || exporting} loading={exporting} onClick={() => void exportDrill()}>{exporting ? '导出中…' : '导出明细 Excel'}</UiButton></div>}>
          {report.drilldown.unitKey !== 'OTHER_INCOME' && report.drilldown.unitKey !== 'SETTLEMENT_ADJUST' ? <div className="fin-v2-info-strip"><span>人工工资社保 <strong>{formatYuanExact(report.drilldown.groupSummary.staffPayroll)}</strong></span><span>房租扣点物业水电 <strong>{formatYuanExact(report.drilldown.groupSummary.rentUtility)}</strong></span><span>其他经营费用 <strong>{formatYuanExact(report.drilldown.groupSummary.otherExpense)}</strong></span></div> : null}
          <UiDataTable<IndexedDrillItem> className="fin-v2-table fin-v2-drill-table" ariaLabel="经营利润下钻明细" rows={drillRows} columns={drillColumns} rowKey={r => r.rowId} empty={<UiEmpty message="暂无底层单据明细" />} />
          {report.drilldown.truncated ? <UiAlertBar tone="warning" label="数据截断">仅展示最近 500 条明细，请缩小日期区间查看全部。</UiAlertBar> : null}
        </UiDrawer>
      ) : null}
      {showMissing && report?.missingCostDrilldown ? (
        <UiDrawer visible width={820} className="fin-v2-drawer--drill" closeLabel="关闭缺价明细抽屉" bodyClassName="fin-v2-drawer-body" onClose={closeDrill} title={<div className="td-head-left"><span className="td-doc-no">{report.missingCostDrilldown.unitName} · 缺标准进价明细</span><UiStatusTag tone="warning" label={`${report.missingCostDrilldown.totalCount} 笔`} /></div>} footer={<div className="fin-v2-drawer-foot"><span className="fin-v2-muted">{canViewPurchase ? '点击右侧「补录进价」可前往商品信息补录标准进价' : '请联系管理员或仓库人员在商品信息中补录标准进价'}</span></div>}>
          <UiDataTable<IndexedMissingCostItem> className="fin-v2-table fin-v2-drill-table" ariaLabel="缺标准进价明细" rows={missingCostRows} columns={missingCostColumns} rowKey={r => r.rowId} empty={<UiEmpty message="暂无缺价销售明细" />} />
          {report.missingCostDrilldown.truncated ? <UiAlertBar tone="warning" label="数据截断">仅展示最近 500 条缺价记录，请缩小日期区间查看全部。</UiAlertBar> : null}
        </UiDrawer>
      ) : null}
    </UiListPage>
  );
}
