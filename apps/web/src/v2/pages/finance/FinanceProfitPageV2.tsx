import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { hasAnyStaffRole } from '../../../../../../packages/domain/src/roles.ts';
import type { FinanceReferencesResult, ProfitMissingCostItem, ProfitReport, ProfitReportDrillItem, ProfitReportRow } from '../../../../../../packages/application/src/finance-ports.ts';
import { FinanceHttpError, createFinanceHttpClient, todayIso } from '../../../finance/client.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { UiAlertBar, UiButton, UiCellLink, UiDataTable, UiDateRange, UiDrawer, UiEmpty, UiFilterField, UiFilterRegion, UiListPage, UiPageHeader, UiSegmented, UiSelect, UiStatusTag, type UiDataColumn, type UiSelectChoice } from '../../ui/index.ts';
import { formatPctDisplay, formatYuanExact, quickDateRange, resolveCrossModuleHash, toMinorBig, type EmptyFinanceRouteState, type ProfitDatePreset } from './finance-v2-core.ts';
import { FinanceKpiStrip, exportFinanceXlsx, navigateV2Hash, type FinanceKpiCardItem } from './finance-v2-shared.tsx';

type ProfitDisplayRow =
  | { readonly kind: 'unit'; readonly key: string; readonly row: ProfitReportRow }
  | { readonly kind: 'other-income'; readonly key: 'OTHER_INCOME'; readonly amount: string }
  | { readonly kind: 'settlement-adjust'; readonly key: 'SETTLEMENT_ADJUST'; readonly amount: string }
  | { readonly kind: 'total'; readonly key: 'TOTAL'; readonly summary: ProfitReport['summary'] };
interface IndexedDrillItem { readonly rowId: string; readonly item: ProfitReportDrillItem; }
interface IndexedMissingCostItem { readonly rowId: string; readonly item: ProfitMissingCostItem; }

export function FinanceProfitPageV2({ session, principal }: V2RegisteredPageProps<EmptyFinanceRouteState>) {
  const client = useMemo(() => createFinanceHttpClient(session.http), [session.http]);
  const canViewPurchase = hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE'), filterIdPrefix = useId();
  const initRange = useMemo(() => quickDateRange('YTD'), []);
  const [dateFrom, setDateFrom] = useState(initRange.from), [dateTo, setDateTo] = useState(initRange.to);
  const [preset, setPreset] = useState<ProfitDatePreset | null>('YTD'), [selectedUnit, setSelectedUnit] = useState('');
  const [applied, setApplied] = useState({ dateFrom: initRange.from, dateTo: initRange.to, search: '' });
  const [drillUnitKey, setDrillUnitKey] = useState<string | null>(null);
  const [refs, setRefs] = useState<FinanceReferencesResult | null>(null);
  const [report, setReport] = useState<ProfitReport | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);
  const loadReqSeqRef = useRef(0);

  useEffect(() => {
    let active = true;
    void client.readReferences().then(r => { if (active) setRefs(r); }).catch(() => { /* fallback to report rows */ });
    return () => { active = false; };
  }, [client]);

  const load = useCallback(async () => {
    const reqSeq = ++loadReqSeqRef.current; setLoading(true); setError(null);
    try {
      const res = await client.queryProfitReport({ dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, search: applied.search, drillUnitKey });
      if (reqSeq === loadReqSeqRef.current) setReport(res);
    } catch (err) {
      if (reqSeq !== loadReqSeqRef.current) return;
      if (err instanceof FinanceHttpError) { if (err.kind === 'aborted') return; if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { session.onAccessFailure({ kind: err.kind }); return; } setError(err.message); }
      else setError('加载经营利润表失败');
    } finally { if (reqSeq === loadReqSeqRef.current) setLoading(false); }
  }, [client, applied, drillUnitKey, session]);
  useEffect(() => { void load(); }, [load]);

  const unitChoices = useMemo<readonly UiSelectChoice[]>(() => {
    const seen = new Set<string>(['总部公共']);
    const list: UiSelectChoice[] = [{ value: '总部公共', label: '总部公共', badge: '公共', badgeTone: 'neutral', search: '总部公共 HQ' }];
    for (const h of refs?.halls ?? []) {
      if (seen.has(h.name)) continue;
      seen.add(h.name);
      list.push({ value: h.name, label: h.enabled ? h.name : `${h.name}（已撤柜）`, badge: h.enabled ? '门店' : '已撤柜', badgeTone: h.enabled ? 'primary' : 'neutral', muted: !h.enabled, search: h.name });
    }
    for (const r of report?.rows ?? []) {
      if (seen.has(r.unitName)) continue;
      seen.add(r.unitName);
      list.push({ value: r.unitName, label: r.enabled ? r.unitName : `${r.unitName}（已撤柜）`, badge: r.scopeKind === 'HALL' ? (r.enabled ? '门店' : '已撤柜') : '部门', badgeTone: r.enabled ? 'primary' : 'neutral', muted: !r.enabled, search: r.unitName });
    }
    return list;
  }, [refs, report?.rows]);

  const applyPreset = (next: ProfitDatePreset) => { const r = quickDateRange(next); setPreset(next); setDateFrom(r.from); setDateTo(r.to); setApplied(prev => ({ ...prev, dateFrom: r.from, dateTo: r.to })); };
  const handleQuery = () => setApplied({ dateFrom, dateTo, search: selectedUnit.trim() });
  const handleReset = () => { const r = quickDateRange('YTD'); setDateFrom(r.from); setDateTo(r.to); setPreset('YTD'); setSelectedUnit(''); setApplied({ dateFrom: r.from, dateTo: r.to, search: '' }); };

  const exportReport = async () => {
    if (!report) return;
    const rows: string[][] = [['营业厅/部门', '销售净额', '货品成本', '参考毛利', '毛利率', '门店支出', '门店利润', '净利率'], ...report.rows.map(r => [r.unitName, r.netSales, r.refCost, r.grossProfit, r.grossMarginPct ?? '—', r.operatingExpense, r.netContribution, r.netMarginPct ?? '—'])];
    if (toMinorBig(report.otherIncomeTotal) !== 0n) rows.push(['其他经营收入（日常收入单）', '—', '—', '—', '—', '—', report.otherIncomeTotal, '—']);
    if (toMinorBig(report.settlementAdjustmentTotal) !== 0n || (report.settlementAdjustmentCount ?? 0) > 0) rows.push(['往来抹零与坏账核销', '—', '—', '—', '—', '—', report.settlementAdjustmentTotal, '—']);
    rows.push(['全公司合计', report.summary.netSales, report.summary.refCost, report.summary.grossProfit, report.summary.grossMarginPct ?? '—', report.summary.operatingExpense, report.summary.netProfit, report.summary.netMarginPct ?? '—']);
    await exportFinanceXlsx(rows, '经营利润表', `经营利润表_${applied.dateFrom || '期初'}_${applied.dateTo || todayIso()}.xlsx`);
  };
  const exportDrill = async () => {
    if (!report?.drilldown) return;
    await exportFinanceXlsx([['日期', '单据编号', '项目', '用途说明', '金额'], ...report.drilldown.items.map(i => [i.businessDate, i.number, i.categoryName, i.purpose ?? '', i.amount])], report.drilldown.unitName, `${report.drilldown.unitName}_明细_${todayIso()}.xlsx`);
  };

  const kpiItems = useMemo<readonly FinanceKpiCardItem[]>(() => {
    const s = report?.summary, expM = toMinorBig(s?.operatingExpense), otherM = toMinorBig(report?.otherIncomeTotal), netM = toMinorBig(s?.netProfit);
    return [
      { key: 'sales', label: '销售净额', value: formatYuanExact(s?.netSales), sub: '已审销货单净额' },
      { key: 'gross', label: '参考毛利', value: formatYuanExact(s?.grossProfit), sub: s?.grossMarginPct ? `毛利率 ${formatPctDisplay(s.grossMarginPct)}` : '按标准进价估算' },
      { key: 'expense', label: '总支出', value: formatYuanExact(s?.operatingExpense), sub: '已排除设为不计利润的费用项', tone: expM < 0n ? 'pos' : expM > 0n ? 'neg' : 'default' },
      { key: 'other', label: '其他经营收入', value: formatYuanExact(report?.otherIncomeTotal, true), sub: '公司级利息、租金收入', tone: otherM >= 0n ? 'pos' : 'neg' },
      { key: 'net', label: '参考经营净利', value: formatYuanExact(s?.netProfit, true), sub: s?.netMarginPct ? `净利率 ${formatPctDisplay(s.netMarginPct)}` : '按单据日期实时计算', tone: netM >= 0n ? 'pos' : 'neg' },
    ];
  }, [report]);

  const tableRows = useMemo<readonly ProfitDisplayRow[]>(() => {
    if (!report) return [];
    const hasOther = toMinorBig(report.otherIncomeTotal) !== 0n, hasAdj = toMinorBig(report.settlementAdjustmentTotal) !== 0n || (report.settlementAdjustmentCount ?? 0) > 0;
    if (report.rows.length === 0 && !hasOther && !hasAdj) return [];
    const out: ProfitDisplayRow[] = report.rows.map(row => ({ kind: 'unit', key: row.unitKey, row }));
    if (hasOther) out.push({ kind: 'other-income', key: 'OTHER_INCOME', amount: report.otherIncomeTotal });
    if (hasAdj) out.push({ kind: 'settlement-adjust', key: 'SETTLEMENT_ADJUST', amount: report.settlementAdjustmentTotal });
    out.push({ kind: 'total', key: 'TOTAL', summary: report.summary });
    return out;
  }, [report]);

  const columns = useMemo<readonly UiDataColumn<ProfitDisplayRow>[]>(() => [
    { key: 'unit', header: '营业厅 / 部门', render: r => r.kind === 'other-income' ? <strong className="fin-v2-strong">其他经营收入（日常收入单）</strong> : r.kind === 'settlement-adjust' ? <strong className="fin-v2-strong">往来抹零与坏账核销</strong> : r.kind === 'total' ? <strong className="fin-v2-strong">全公司合计</strong> : <><strong className="fin-v2-strong">{r.row.unitName}</strong>{!r.row.enabled ? <span className="fin-v2-sub-pill">已撤柜</span> : null}</> },
    { key: 'netSales', header: '销售净额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => r.kind === 'other-income' || r.kind === 'settlement-adjust' ? <span className="fin-v2-muted">—</span> : r.kind === 'total' ? formatYuanExact(r.summary.netSales) : toMinorBig(r.row.netSales) !== 0n ? formatYuanExact(r.row.netSales) : <span className="fin-v2-muted">—</span> },
    { key: 'refCost', header: '货品成本', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
      if (r.kind === 'other-income' || r.kind === 'settlement-adjust') return <span className="fin-v2-muted">—</span>;
      if (r.kind === 'total') return formatYuanExact(r.summary.refCost);
      const costM = toMinorBig(r.row.refCost), mk = r.row.scopeKind === 'HALL' && r.row.hallId ? `MISSING_COST:HALL:${r.row.hallId}` : 'MISSING_COST:HQ';
      return <>{r.row.missingCostLines > 0 ? <UiButton type="secondary" status="warning" className="fin-v2-missing-btn" title={`点击查看 ${r.row.missingCostLines} 笔缺标准进价明细`} onClick={() => setDrillUnitKey(mk)}>缺价{r.row.missingCostLines}笔</UiButton> : null}{costM !== 0n || r.row.missingCostLines > 0 ? formatYuanExact(r.row.refCost) : <span className="fin-v2-muted">—</span>}</>;
    } },
    { key: 'grossProfit', header: '参考毛利', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => r.kind === 'other-income' || r.kind === 'settlement-adjust' ? <span className="fin-v2-muted">—</span> : r.kind === 'total' ? formatYuanExact(r.summary.grossProfit) : (toMinorBig(r.row.netSales) !== 0n || toMinorBig(r.row.grossProfit) !== 0n) ? formatYuanExact(r.row.grossProfit) : <span className="fin-v2-muted">—</span> },
    { key: 'grossMargin', header: '毛利率', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => r.kind === 'other-income' || r.kind === 'settlement-adjust' ? <span className="fin-v2-muted">—</span> : r.kind === 'total' ? formatPctDisplay(r.summary.grossMarginPct) : r.row.grossMarginPct ? formatPctDisplay(r.row.grossMarginPct) : <span className="fin-v2-muted">—</span> },
    { key: 'expense', header: '门店支出', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => r.kind === 'other-income' || r.kind === 'settlement-adjust' ? <span className="fin-v2-muted">—</span> : r.kind === 'total' ? formatYuanExact(r.summary.operatingExpense) : (toMinorBig(r.row.operatingExpense) !== 0n || r.row.expenseLines > 0) ? <UiCellLink variant="number" onClick={() => setDrillUnitKey(r.row.unitKey)}>{formatYuanExact(r.row.operatingExpense)}</UiCellLink> : <span className="fin-v2-muted">—</span> },
    { key: 'contribution', header: '门店利润', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
      if (r.kind === 'other-income') return <UiCellLink variant="number" className="fin-v2-pos" onClick={() => setDrillUnitKey('OTHER_INCOME')}>{formatYuanExact(r.amount, true)}</UiCellLink>;
      if (r.kind === 'settlement-adjust') return <UiCellLink variant="number" className={toMinorBig(r.amount) >= 0n ? 'fin-v2-pos' : 'fin-v2-neg'} onClick={() => setDrillUnitKey('SETTLEMENT_ADJUST')}>{formatYuanExact(r.amount, true)}</UiCellLink>;
      if (r.kind === 'total') return <span className={toMinorBig(r.summary.netProfit) >= 0n ? 'fin-v2-pos' : 'fin-v2-neg'}>{formatYuanExact(r.summary.netProfit, true)}</span>;
      const contribM = toMinorBig(r.row.netContribution);
      return <span className={contribM < 0n && r.row.scopeKind === 'HALL' ? 'fin-v2-neg' : 'fin-v2-strong'}>{formatYuanExact(r.row.netContribution, true)}</span>;
    } },
    { key: 'netMargin', header: '净利率', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: r => {
      if (r.kind === 'other-income' || r.kind === 'settlement-adjust') return <span className="fin-v2-muted">—</span>;
      if (r.kind === 'total') return r.summary.netMarginPct ? <span className={toMinorBig(r.summary.netProfit) >= 0n ? 'fin-v2-pos' : 'fin-v2-neg'}>{formatPctDisplay(r.summary.netMarginPct)}</span> : <span className="fin-v2-muted">—</span>;
      return r.row.netMarginPct ? <span className={toMinorBig(r.row.netContribution) < 0n ? 'fin-v2-neg' : undefined}>{formatPctDisplay(r.row.netMarginPct)}</span> : <span className="fin-v2-muted">—</span>;
    } },
  ], []);

  const drillRows = useMemo<readonly IndexedDrillItem[]>(() => (report?.drilldown?.items ?? []).map((item, idx) => ({ rowId: `${item.documentId}-${idx}`, item })), [report?.drilldown?.items]);
  const missingCostRows = useMemo<readonly IndexedMissingCostItem[]>(() => (report?.missingCostDrilldown?.items ?? []).map((item, idx) => ({ rowId: `${item.salesId}-${idx}`, item })), [report?.missingCostDrilldown?.items]);

  const drillColumns = useMemo<readonly UiDataColumn<IndexedDrillItem>[]>(() => [
    { key: 'date', header: '日期', className: 'nj-tabular', render: ({ item }) => item.businessDate },
    { key: 'number', header: '单据编号', className: 'nj-tabular', render: ({ item }) => { if (item.docKind === 'PARTY_ADJUST') return <span>{item.number}</span>; const h = resolveCrossModuleHash(item.docKind, item.documentId, canViewPurchase); return h ? <UiCellLink variant="number" onClick={() => navigateV2Hash(h)}>{item.number}</UiCellLink> : <span>{item.number}</span>; } },
    { key: 'category', header: '项目', render: ({ item }) => item.categoryName },
    { key: 'purpose', header: '用途说明', className: 'fin-v2-wrap fin-v2-muted', render: ({ item }) => item.purpose ?? '—' },
    { key: 'amount', header: '金额', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: ({ item }) => <span className={toMinorBig(item.amount) < 0n ? 'fin-v2-neg' : 'fin-v2-strong'}>{formatYuanExact(item.amount, report?.drilldown?.unitKey === 'SETTLEMENT_ADJUST')}</span> },
  ], [canViewPurchase, report?.drilldown?.unitKey]);

  const missingCostColumns = useMemo<readonly UiDataColumn<IndexedMissingCostItem>[]>(() => {
    const cols: UiDataColumn<IndexedMissingCostItem>[] = [
      { key: 'date', header: '日期', className: 'nj-tabular', render: ({ item }) => item.businessDate },
      { key: 'number', header: '销货单号', className: 'nj-tabular', render: ({ item }) => { const h = resolveCrossModuleHash('SALES', item.salesId, canViewPurchase); return h ? <UiCellLink variant="number" onClick={() => navigateV2Hash(h)}>{item.number}</UiCellLink> : <span>{item.number}</span>; } },
      { key: 'product', header: '款号 / 商品', className: 'fin-v2-ellipsis', cellTitle: ({ item }) => `${item.productCode} ${item.productName}`, render: ({ item }) => `${item.productCode ? `${item.productCode} ` : ''}${item.productName}` },
      { key: 'spec', header: '规格', className: 'fin-v2-muted', render: ({ item }) => [item.colorName, item.sizeName].filter(Boolean).join(' / ') || '—' },
      { key: 'qty', header: '数量', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: ({ item }) => item.quantity },
      { key: 'price', header: '成交单价', headerClassName: 'fin-v2-num', className: 'fin-v2-num', render: ({ item }) => formatYuanExact(item.dealPrice) },
    ];
    if (canViewPurchase) cols.push({ key: 'action', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td', render: ({ item }) => { const h = resolveCrossModuleHash('PRODUCT_EDIT', item.productId, canViewPurchase); return h ? <UiCellLink onClick={() => navigateV2Hash(h)}>补录进价</UiCellLink> : <span className="fin-v2-muted">—</span>; } });
    return cols;
  }, [canViewPurchase]);

  const showDrill = Boolean(drillUnitKey && !drillUnitKey.startsWith('MISSING_COST:') && report?.drilldown?.unitKey === drillUnitKey);
  const showMissing = Boolean(drillUnitKey?.startsWith('MISSING_COST:') && report?.missingCostDrilldown?.unitKey === drillUnitKey.slice('MISSING_COST:'.length));

  return (
    <UiListPage className="fin-v2-page">
      <UiPageHeader title="经营利润表" actions={<UiButton disabled={!report} onClick={() => void exportReport()}>导出 Excel</UiButton>} />
      <UiFilterRegion className="fin-v2-filter-region" aria-label="经营利润表筛选">
        <div className="fin-v2-filter-row">
          <UiFilterField label="统计日期" htmlFor={`${filterIdPrefix}-date`} className="fin-v2-filter-date"><UiDateRange id={`${filterIdPrefix}-date`} label="统计日期" start={dateFrom} end={dateTo} onChange={(s, e) => { setDateFrom(s); setDateTo(e); setPreset(null); }} /></UiFilterField>
          <UiFilterField label="快捷周期"><UiSegmented ariaLabel="快捷时间段" value={preset} onChange={applyPreset} items={[{ value: 'THIS_MONTH', label: '本月' }, { value: 'LAST_MONTH', label: '上月' }, { value: 'THIS_QUARTER', label: '本季' }, { value: 'YTD', label: '今年以来' }]} /></UiFilterField>
          <UiFilterField label="营业厅 / 部门" htmlFor={`${filterIdPrefix}-unit`} className="fin-v2-filter-select-lg"><UiSelect id={`${filterIdPrefix}-unit`} choices={unitChoices} value={selectedUnit} allowClear popupMatchWidth={false} popupMinWidth={260} highlightMatch placeholder="全部营业厅 / 部门" ariaLabel="选择营业厅或总部公共" onChange={v => { setSelectedUnit(v); setApplied(prev => ({ ...prev, search: v })); }} /></UiFilterField>
          <div className="fin-v2-filter-actions"><UiButton type="primary" onClick={handleQuery}>查询</UiButton><UiButton onClick={handleReset}>重置</UiButton></div>
        </div>
        {error ? <UiAlertBar tone="danger" label="读取失败" actions={<UiButton type="text" onClick={() => void load()}>重试</UiButton>}>{error}</UiAlertBar> : null}
      </UiFilterRegion>
      <FinanceKpiStrip items={kpiItems} columns={5} loading={loading && !report} />
      <UiDataTable<ProfitDisplayRow> className="fin-v2-table" ariaLabel="经营利润表数据" rows={tableRows} columns={columns} rowKey={item => item.key} loading={loading && !report} rowClassName={item => item.kind === 'total' ? 'fin-v2-row-total' : (item.kind === 'other-income' || item.kind === 'settlement-adjust') ? (drillUnitKey === item.key ? 'fin-v2-row-selected' : 'fin-v2-row-opening') : drillUnitKey === item.key ? 'fin-v2-row-selected' : undefined} empty={<UiEmpty message={error ? '经营利润表尚未读取' : '本期暂无销售与费用数据'} />} />
      <footer className="nj-theme nj-pagination-footer fin-v2-footer">
        <div className="nj-pagination-left">
          {report ? (
            <span className="fin-v2-totals">
              <span>销售净额 <strong>{formatYuanExact(report.summary.netSales)}</strong></span>
              <span>货品成本 <strong>{formatYuanExact(report.summary.refCost)}</strong></span>
              <span>参考毛利 <strong>{formatYuanExact(report.summary.grossProfit)}</strong>{report.summary.grossMarginPct ? ` (${formatPctDisplay(report.summary.grossMarginPct)})` : ''}</span>
              <span>总支出 <strong>{formatYuanExact(report.summary.operatingExpense)}</strong></span>
              {toMinorBig(report.otherIncomeTotal) !== 0n ? <span>其他经营收入 <strong className={toMinorBig(report.otherIncomeTotal) >= 0n ? 'fin-v2-pos' : 'fin-v2-neg'}>{formatYuanExact(report.otherIncomeTotal, true)}</strong></span> : null}
              {(toMinorBig(report.settlementAdjustmentTotal) !== 0n || (report.settlementAdjustmentCount ?? 0) > 0) ? <span>抹零与坏账 <strong className={toMinorBig(report.settlementAdjustmentTotal) >= 0n ? 'fin-v2-pos' : 'fin-v2-neg'}>{formatYuanExact(report.settlementAdjustmentTotal, true)}</strong></span> : null}
              <span>参考经营净利 <strong className={toMinorBig(report.summary.netProfit) >= 0n ? 'fin-v2-pos' : 'fin-v2-neg'}>{formatYuanExact(report.summary.netProfit, true)}{report.summary.netMarginPct ? ` (${formatPctDisplay(report.summary.netMarginPct)})` : ''}</strong></span>
            </span>
          ) : <span className="fin-v2-muted">正在汇总全公司经营利润…</span>}
        </div>
        <div className="nj-pagination-right"><span className="fin-v2-muted">按单据日期实时计算</span></div>
      </footer>
      {showDrill && report?.drilldown ? (
        <UiDrawer visible width={760} className="fin-v2-drawer--drill" closeLabel="关闭明细抽屉" bodyClassName="fin-v2-drawer-body" onClose={() => setDrillUnitKey(null)} title={<div className="td-head-left"><span className="td-doc-no">{report.drilldown.unitName} · 明细</span><UiStatusTag tone="info" label={formatYuanExact(report.drilldown.totalAmount, report.drilldown.unitKey === 'SETTLEMENT_ADJUST')} /></div>} extra={<UiButton onClick={() => void exportDrill()}>导出明细</UiButton>} footer={<div className="fin-v2-drawer-foot"><span className="fin-v2-muted">共 {report.drilldown.items.length} 笔底层单据</span><UiButton type="primary" onClick={() => setDrillUnitKey(null)}>关闭</UiButton></div>}>
          {report.drilldown.unitKey !== 'OTHER_INCOME' && report.drilldown.unitKey !== 'SETTLEMENT_ADJUST' ? <div className="fin-v2-info-strip"><span>人工工资社保 <strong>{formatYuanExact(report.drilldown.groupSummary.staffPayroll)}</strong></span><span>房租扣点物业水电 <strong>{formatYuanExact(report.drilldown.groupSummary.rentUtility)}</strong></span><span>其他经营费用 <strong>{formatYuanExact(report.drilldown.groupSummary.otherExpense)}</strong></span></div> : null}
          <UiDataTable<IndexedDrillItem> className="fin-v2-table fin-v2-drill-table" ariaLabel="经营利润下钻明细" rows={drillRows} columns={drillColumns} rowKey={r => r.rowId} empty={<UiEmpty message="暂无底层单据明细" />} />
          {report.drilldown.truncated ? <UiAlertBar tone="warning" label="数据截断">仅展示最近 500 条明细，请缩小日期区间查看全部。</UiAlertBar> : null}
        </UiDrawer>
      ) : null}
      {showMissing && report?.missingCostDrilldown ? (
        <UiDrawer visible width={820} className="fin-v2-drawer--drill" closeLabel="关闭缺价明细抽屉" bodyClassName="fin-v2-drawer-body" onClose={() => setDrillUnitKey(null)} title={<div className="td-head-left"><span className="td-doc-no">{report.missingCostDrilldown.unitName} · 缺标准进价明细</span><UiStatusTag tone="warning" label={`${report.missingCostDrilldown.totalCount} 笔`} /></div>} footer={<div className="fin-v2-drawer-foot"><span className="fin-v2-muted">{canViewPurchase ? '点击右侧「补录进价」可前往商品信息补录标准进价' : '请联系管理员或仓库人员在商品信息中补录标准进价'}</span><UiButton type="primary" onClick={() => setDrillUnitKey(null)}>关闭</UiButton></div>}>
          <UiDataTable<IndexedMissingCostItem> className="fin-v2-table fin-v2-drill-table" ariaLabel="缺标准进价明细" rows={missingCostRows} columns={missingCostColumns} rowKey={r => r.rowId} empty={<UiEmpty message="暂无缺价销售明细" />} />
          {report.missingCostDrilldown.truncated ? <UiAlertBar tone="warning" label="数据截断">仅展示最近 500 条缺价记录，请缩小日期区间查看全部。</UiAlertBar> : null}
        </UiDrawer>
      ) : null}
    </UiListPage>
  );
}
