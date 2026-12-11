import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FinanceDocumentListItem, FinanceDocumentListPage, FinanceReferencesResult, FundAccountLedgerReport, FundAccountSalesDayItem, FundAccountSummaryReport, PartyReconciliationReport, PartyStatementEntry, PartyStatementReport, ProfitReport } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceAdjustDirection, FinancePartyKind, FundAccountGroup } from '../../../../../../packages/domain/src/finance.ts';
import { ACCOUNT_GROUP_LABELS, ADJUST_DIRECTION_LABELS, FinanceHttpError, PARTY_KIND_LABELS, downloadFinanceWorkbook, formatMoney, formatSignedBalance, formatSignedYuan, isDefiniteFinanceWriteFailure, todayIso, type FinanceHttpClient } from '../../../finance/client.ts';
import { Pagination } from '../common/ui/pagination.tsx';
import { FinanceAmountInput, FinanceDateInput, FinanceDrawer, FinancePillTabs, FinanceSearchSelect, buildAccountOptions, type FinanceSelectOption } from './finance-pickers.tsx';

type CreateWorkbookFn = (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;
interface FinanceReportCommonProps {
  readonly client: FinanceHttpClient; readonly createWorkbook: CreateWorkbookFn; readonly newRequestKey: () => string;
  readonly canViewPurchase?: boolean; readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly onNavigate: (route: string) => void; readonly notify: (message: string) => void;
}

function quickDateRange(preset: 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_QUARTER' | 'YTD'): { from: string; to: string } {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth(), pad = (n: number) => String(n).padStart(2, '0');
  const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (preset === 'THIS_MONTH') return { from: `${y}-${pad(m + 1)}-01`, to: fmt(now) };
  if (preset === 'LAST_MONTH') return { from: fmt(new Date(y, m - 1, 1)), to: fmt(new Date(y, m, 0)) };
  if (preset === 'THIS_QUARTER') return { from: `${y}-${pad(Math.floor(m / 3) * 3 + 1)}-01`, to: fmt(now) };
  return { from: `${y}-01-01`, to: fmt(now) };
}

const STATEMENT_LABELS: Readonly<Record<PartyStatementEntry['sourceKind'], string>> = { OPENING: '期初余额', PURCHASE: '进货单', SALES: '销货单', PAYMENT: '付款单', RECEIPT: '收款单', EXPENSE: '挂账费用', PARTY_ADJUST: '登记欠账' };
const FUND_LABELS: Readonly<Record<FundAccountLedgerReport['entries'][number]['sourceKind'], string>> = { OPENING: '期初余额', SALES: '销货单', SALES_DAILY: '销货日合计', PURCHASE: '进货现付', PAYMENT: '付款单', RECEIPT: '收款单', EXPENSE: '费用单', OTHER_INCOME: '收入单', ACCOUNT_TRANSFER: '账户转账' };
const isZeroDecimal = (s: string | undefined | null) => !s || /^-?0+(?:\.0+)?$/.test(s.trim());
const absDecimal = (s: string) => { const t = s.trim(); return t.startsWith('-') ? t.slice(1) : t; };
const negateDecimal = (s: string) => { const t = s.trim(); return isZeroDecimal(t) ? '0.00' : t.startsWith('-') ? t.slice(1) : `-${t}`; };
const toMinorBig = (s: string | undefined | null): bigint => {
  const m = /^\s*(-)?(\d+)(?:\.(\d{1,2}))?\s*$/.exec(s ?? '0');
  if (!m) return 0n;
  const v = BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0'));
  return m[1] ? -v : v;
};
const formatExactMoney = (minor: bigint): string => {
  const neg = minor < 0n, abs = neg ? -minor : minor;
  const intPart = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${intPart}.${String(abs % 100n).padStart(2, '0')}`;
};
const formatSignedExactPlain = (minor: bigint): string => (minor === 0n ? '0.00' : minor > 0n ? `+${formatExactMoney(minor)}` : formatExactMoney(minor));
const formatPlainMinor = (m: bigint): string => `${m < 0n ? '-' : ''}${(m < 0n ? -m : m) / 100n}.${String((m < 0n ? -m : m) % 100n).padStart(2, '0')}`;
const formatSignedYuanMinor = (m: bigint): string => (m === 0n ? '¥0.00' : m > 0n ? `+¥${formatExactMoney(m)}` : `-¥${formatExactMoney(-m)}`);
function groupLedgerEntriesByDay(entries: readonly FundAccountLedgerReport['entries'][number][]) {
  const groups: { businessDate: string; entries: FundAccountLedgerReport['entries'][number][]; inflowMinor: bigint; outflowMinor: bigint; netMinor: bigint; closingBalanceMinor: bigint }[] = [];
  for (let i = 0; i < entries.length; ) {
    const businessDate = entries[i]!.businessDate, dayEntries: FundAccountLedgerReport['entries'][number][] = [];
    let inflowMinor = 0n, outflowMinor = 0n, closingBalanceMinor = 0n;
    while (i < entries.length && entries[i]!.businessDate === businessDate) {
      const e = entries[i++]!, d = toMinorBig(e.delta);
      inflowMinor += e.inflow !== undefined ? toMinorBig(e.inflow) : (d > 0n ? d : 0n);
      outflowMinor += e.outflow !== undefined ? toMinorBig(e.outflow) : (d < 0n ? -d : 0n);
      closingBalanceMinor = toMinorBig(e.runningBalance);
      dayEntries.push(e);
    }
    groups.push({ businessDate, entries: dayEntries, inflowMinor, outflowMinor, netMinor: inflowMinor - outflowMinor, closingBalanceMinor });
  }
  return groups;
}
const formatYuanExact = (val: string | undefined | null, plusPos = false): string => {
  const m = toMinorBig(val);
  if (m < 0n) return `-¥${formatExactMoney(-m)}`;
  if (m === 0n) return '¥0.00';
  return plusPos ? `+¥${formatExactMoney(m)}` : `¥${formatExactMoney(m)}`;
};

/* 1. 经营利润表 */
export function FinanceProfitPage(props: FinanceReportCommonProps) {
  const { client, createWorkbook, canViewPurchase = false, onAccessFailure, onNavigate } = props;
  const initRange = quickDateRange('YTD');
  const [dateFrom, setDateFrom] = useState(initRange.from), [dateTo, setDateTo] = useState(initRange.to);
  const [preset, setPreset] = useState<'THIS_MONTH' | 'LAST_MONTH' | 'THIS_QUARTER' | 'YTD' | ''>('YTD');
  const [search, setSearch] = useState(''), [applied, setApplied] = useState({ dateFrom: initRange.from, dateTo: initRange.to, search: '' });
  const [drillUnitKey, setDrillUnitKey] = useState<string | null>(null);
  const [report, setReport] = useState<ProfitReport | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);
  const loadReqSeqRef = useRef(0);

  const load = useCallback(async () => {
    const reqSeq = ++loadReqSeqRef.current;
    setLoading(true); setError(null);
    try {
      const res = await client.queryProfitReport({ dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, search: applied.search, drillUnitKey });
      if (reqSeq === loadReqSeqRef.current) setReport(res);
    } catch (err) {
      if (reqSeq !== loadReqSeqRef.current) return;
      if (err instanceof FinanceHttpError) { if (err.kind === 'aborted') return; if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; } setError(err.message); }
      else setError('加载经营利润表失败');
    } finally { if (reqSeq === loadReqSeqRef.current) setLoading(false); }
  }, [client, applied, drillUnitKey, onAccessFailure]);
  useEffect(() => { void load(); }, [load]);

  const applyPreset = (next: 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_QUARTER' | 'YTD') => {
    const r = quickDateRange(next); setPreset(next); setDateFrom(r.from); setDateTo(r.to); setApplied(prev => ({ ...prev, dateFrom: r.from, dateTo: r.to }));
  };
  const exportReport = async () => {
    if (!report) return;
    const rows: string[][] = [['营业厅/部门', '销售净额', '货品成本', '参考毛利', '毛利率', '门店支出', '门店利润', '净利率'], ...report.rows.map(r => [r.unitName, r.netSales, r.refCost, r.grossProfit, r.grossMarginPct ?? '—', r.operatingExpense, r.netContribution, r.netMarginPct ?? '—'])];
    if (toMinorBig(report.otherIncomeTotal) !== 0n) rows.push(['其他经营收入（日常收入单）', '—', '—', '—', '—', '—', report.otherIncomeTotal, '—']);
    if (toMinorBig(report.settlementAdjustmentTotal) !== 0n || (report.settlementAdjustmentCount ?? 0) > 0) rows.push(['往来抹零与坏账核销', '—', '—', '—', '—', '—', report.settlementAdjustmentTotal, '—']);
    rows.push(['全公司合计', report.summary.netSales, report.summary.refCost, report.summary.grossProfit, report.summary.grossMarginPct ?? '—', report.summary.operatingExpense, report.summary.netProfit, report.summary.netMarginPct ?? '—']);
    await downloadFinanceWorkbook(createWorkbook, rows, '经营利润表', `经营利润表_${applied.dateFrom || '期初'}_${applied.dateTo || todayIso()}.xlsx`);
  };
  const exportDrill = async () => {
    if (!report?.drilldown) return;
    await downloadFinanceWorkbook(createWorkbook, [['日期', '单据编号', '项目', '用途说明', '金额'], ...report.drilldown.items.map(i => [i.businessDate, i.number, i.categoryName, i.purpose ?? '', i.amount])], report.drilldown.unitName, `${report.drilldown.unitName}_明细_${todayIso()}.xlsx`);
  };
  const netMarginPct = report?.summary.netMarginPct ?? null;

  return (
    <section className="tc-list fin-page">
      <div className="fin-head"><h1>经营利润表</h1><div className="fin-actions"><button type="button" className="btn" disabled={!report} onClick={() => void exportReport()}>导出 Excel</button></div></div>
      <div className="fin-filters">
        <FinanceDateInput label="开始日期" value={dateFrom} onChange={v => { setDateFrom(v); setPreset(''); }} width={118} />
        <FinanceDateInput label="结束日期" value={dateTo} onChange={v => { setDateTo(v); setPreset(''); }} width={118} />
        <FinancePillTabs ariaLabel="快捷时间段" value={preset} onChange={v => { if (v) applyPreset(v); }} items={[{ value: 'THIS_MONTH', label: '本月' }, { value: 'LAST_MONTH', label: '上月' }, { value: 'THIS_QUARTER', label: '本季' }, { value: 'YTD', label: '今年以来' }]} />
        <input className="fin-input fin-search-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索营业厅或总部公共…" aria-label="搜索营业厅或总部公共" />
        <div className="fin-filter-actions">
          <button type="button" className="btn primary" onClick={() => setApplied({ dateFrom, dateTo, search })}>查询</button>
          <button type="button" className="btn" onClick={() => { const r = quickDateRange('YTD'); setDateFrom(r.from); setDateTo(r.to); setPreset('YTD'); setSearch(''); setApplied({ dateFrom: r.from, dateTo: r.to, search: '' }); }}>重置</button>
        </div>
      </div>
      {error && <div className="fin-impact-bar error">{error}</div>}
      {report && (
        <div className="fin-kpi-strip cols-5">
          <div className="fin-kpi-cell"><span className="fin-kpi-label">销售净额</span><span className="fin-kpi-val">{formatYuanExact(report.summary.netSales)}</span><span className="fin-kpi-sub">已审销货单净额</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">参考毛利</span><span className="fin-kpi-val">{formatYuanExact(report.summary.grossProfit)}</span><span className="fin-kpi-sub">{report.summary.grossMarginPct ? `毛利率 ${report.summary.grossMarginPct.endsWith('%') ? report.summary.grossMarginPct : `${report.summary.grossMarginPct}%`}` : '按标准进价估算'}</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">总支出</span><span className={`fin-kpi-val ${toMinorBig(report.summary.operatingExpense) < 0n ? 'pos' : toMinorBig(report.summary.operatingExpense) > 0n ? 'neg' : ''}`}>{formatYuanExact(report.summary.operatingExpense)}</span><span className="fin-kpi-sub">已排除设为不计利润的费用项</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">其他经营收入</span><span className={`fin-kpi-val ${toMinorBig(report.otherIncomeTotal) >= 0n ? 'pos' : 'neg'}`}>{formatYuanExact(report.otherIncomeTotal, true)}</span><span className="fin-kpi-sub">公司级利息、租金收入</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">参考经营净利</span><span className={`fin-kpi-val ${toMinorBig(report.summary.netProfit) >= 0n ? 'pos' : 'neg'}`}>{formatYuanExact(report.summary.netProfit, true)}</span><span className="fin-kpi-sub">{netMarginPct ? `净利率 ${netMarginPct.endsWith('%') ? netMarginPct : `${netMarginPct}%`}` : '按单据日期实时计算'}</span></div>
        </div>
      )}
      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead><tr><th style={{ width: 224 }}>营业厅 / 部门</th><th className="fin-num">销售净额</th><th className="fin-num">货品成本</th><th className="fin-num">参考毛利</th><th className="fin-num" style={{ width: 84 }}>毛利率</th><th className="fin-num">门店支出</th><th className="fin-num">门店利润</th><th className="fin-num" style={{ width: 84 }}>净利率</th></tr></thead>
          <tbody>
            {loading && !report ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>正在计算经营利润…</td></tr>
              : !report || (report.rows.length === 0 && toMinorBig(report.otherIncomeTotal) === 0n && toMinorBig(report.settlementAdjustmentTotal) === 0n && (report.settlementAdjustmentCount ?? 0) === 0) ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>本期暂无销售与费用数据</td></tr>
              : <>
                {report.rows.map(row => {
                  const salesM = toMinorBig(row.netSales), costM = toMinorBig(row.refCost), grossM = toMinorBig(row.grossProfit), expM = toMinorBig(row.operatingExpense), contribM = toMinorBig(row.netContribution);
                  const missingKey = row.scopeKind === 'HALL' && row.hallId ? `MISSING_COST:HALL:${row.hallId}` : 'MISSING_COST:HQ';
                  return (
                    <tr key={row.unitKey} className={drillUnitKey === row.unitKey ? 'fin-selected-row' : ''}>
                      <td><strong>{row.unitName}</strong>{!row.enabled && <span className="fin-tag sm gray" style={{ marginLeft: 6 }}>已撤柜</span>}</td>
                      <td className="fin-num">{salesM !== 0n ? formatYuanExact(row.netSales) : <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">{row.missingCostLines > 0 && <button type="button" className="fin-badge-btn" title={`点击查看 ${row.missingCostLines} 笔缺标准进价明细`} onClick={() => setDrillUnitKey(missingKey)}>缺价{row.missingCostLines}笔</button>}{costM !== 0n || row.missingCostLines > 0 ? formatYuanExact(row.refCost) : <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">{salesM !== 0n || grossM !== 0n ? formatYuanExact(row.grossProfit) : <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">{row.grossMarginPct ? (row.grossMarginPct.endsWith('%') ? row.grossMarginPct : `${row.grossMarginPct}%`) : <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">{expM !== 0n || row.expenseLines > 0 ? <button type="button" className="fin-link-btn" onClick={() => setDrillUnitKey(row.unitKey)}>{formatYuanExact(row.operatingExpense)}</button> : <span className="fin-muted">—</span>}</td>
                      <td className={`fin-num ${contribM < 0n && row.scopeKind === 'HALL' ? 'fin-neg' : ''}`} style={{ fontWeight: 500 }}>{formatYuanExact(row.netContribution, true)}</td>
                      <td className={`fin-num ${!row.netMarginPct ? 'fin-muted' : contribM < 0n ? 'fin-neg' : ''}`}>{row.netMarginPct ? (row.netMarginPct.endsWith('%') ? row.netMarginPct : `${row.netMarginPct}%`) : '—'}</td>
                    </tr>
                  );
                })}
                {toMinorBig(report.otherIncomeTotal) !== 0n && (
                  <tr className={drillUnitKey === 'OTHER_INCOME' ? 'fin-selected-row' : 'fin-opening-row'}>
                    <td><strong>其他经营收入（日常收入单）</strong></td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td>
                    <td className="fin-num"><button type="button" className="fin-link-btn" style={{ color: '#009a29', fontWeight: 600 }} onClick={() => setDrillUnitKey('OTHER_INCOME')}>{formatYuanExact(report.otherIncomeTotal, true)}</button></td>
                    <td className="fin-num fin-muted">—</td>
                  </tr>
                )}
                {(toMinorBig(report.settlementAdjustmentTotal) !== 0n || (report.settlementAdjustmentCount ?? 0) > 0) && (
                  <tr className={drillUnitKey === 'SETTLEMENT_ADJUST' ? 'fin-selected-row' : 'fin-opening-row'}>
                    <td><strong>往来抹零与坏账核销</strong></td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td>
                    <td className="fin-num"><button type="button" className="fin-link-btn" style={{ color: toMinorBig(report.settlementAdjustmentTotal) >= 0n ? '#009a29' : '#f53f3f', fontWeight: 600 }} onClick={() => setDrillUnitKey('SETTLEMENT_ADJUST')}>{formatYuanExact(report.settlementAdjustmentTotal, true)}</button></td>
                    <td className="fin-num fin-muted">—</td>
                  </tr>
                )}
                <tr className="fin-total-row">
                  <td>全公司合计</td><td className="fin-num">{formatYuanExact(report.summary.netSales)}</td><td className="fin-num">{formatYuanExact(report.summary.refCost)}</td><td className="fin-num">{formatYuanExact(report.summary.grossProfit)}</td><td className="fin-num">{report.summary.grossMarginPct ? (report.summary.grossMarginPct.endsWith('%') ? report.summary.grossMarginPct : `${report.summary.grossMarginPct}%`) : '—'}</td><td className="fin-num">{formatYuanExact(report.summary.operatingExpense)}</td>
                  <td className={`fin-num ${toMinorBig(report.summary.netProfit) >= 0n ? 'fin-pos' : 'fin-neg'}`}>{formatYuanExact(report.summary.netProfit, true)}</td>
                  <td className={`fin-num ${!netMarginPct ? 'fin-muted' : toMinorBig(report.summary.netProfit) >= 0n ? 'fin-pos' : 'fin-neg'}`}>{netMarginPct ? (netMarginPct.endsWith('%') ? netMarginPct : `${netMarginPct}%`) : '—'}</td>
                </tr>
              </>}
          </tbody>
        </table>
      </div>
      {report && (
        <div className="fin-foot">
          <div className="fin-totals"><span>销售净额 <strong>{formatYuanExact(report.summary.netSales)}</strong></span><span>货品成本 <strong>{formatYuanExact(report.summary.refCost)}</strong></span><span>参考毛利 <strong>{formatYuanExact(report.summary.grossProfit)}</strong>{report.summary.grossMarginPct ? ` (${report.summary.grossMarginPct.endsWith('%') ? report.summary.grossMarginPct : `${report.summary.grossMarginPct}%`})` : ''}</span><span>总支出 <strong>{formatYuanExact(report.summary.operatingExpense)}</strong></span>{toMinorBig(report.otherIncomeTotal) !== 0n && <span>其他经营收入 <strong className={toMinorBig(report.otherIncomeTotal) >= 0n ? 'fin-pos' : 'fin-neg'}>{formatYuanExact(report.otherIncomeTotal, true)}</strong></span>}{(toMinorBig(report.settlementAdjustmentTotal) !== 0n || (report.settlementAdjustmentCount ?? 0) > 0) && <span>抹零与坏账 <strong className={toMinorBig(report.settlementAdjustmentTotal) >= 0n ? 'fin-pos' : 'fin-neg'}>{formatYuanExact(report.settlementAdjustmentTotal, true)}</strong></span>}<span>参考经营净利 <strong className={toMinorBig(report.summary.netProfit) >= 0n ? 'fin-pos' : 'fin-neg'}>{formatYuanExact(report.summary.netProfit, true)}{netMarginPct ? ` (${netMarginPct.endsWith('%') ? netMarginPct : `${netMarginPct}%`})` : ''}</strong></span></div>
          <span className="fin-muted">按单据日期实时计算</span>
        </div>
      )}
      {drillUnitKey && !drillUnitKey.startsWith('MISSING_COST:') && report?.drilldown?.unitKey === drillUnitKey && (
        <FinanceDrawer wide title={`${report.drilldown.unitName} · 明细`} badge={<span className="fin-tag blue">{formatYuanExact(report.drilldown.totalAmount, report.drilldown.unitKey === 'SETTLEMENT_ADJUST')}</span>} headerActions={<button type="button" className="btn" onClick={() => void exportDrill()}>导出明细</button>} footerLeft={<span className="fin-muted">共 {report.drilldown.items.length} 笔底层单据</span>} footerRight={<button type="button" className="btn primary" onClick={() => setDrillUnitKey(null)}>关闭</button>} onClose={() => setDrillUnitKey(null)}>
          {report.drilldown.unitKey !== 'OTHER_INCOME' && report.drilldown.unitKey !== 'SETTLEMENT_ADJUST' && <div className="fin-info-strip"><span>人工工资社保 <strong>{formatYuanExact(report.drilldown.groupSummary.staffPayroll)}</strong></span><span>房租扣点物业水电 <strong>{formatYuanExact(report.drilldown.groupSummary.rentUtility)}</strong></span><span>其他经营费用 <strong>{formatYuanExact(report.drilldown.groupSummary.otherExpense)}</strong></span></div>}
          <div className="fin-table-wrap" style={{ border: '1px solid var(--ca-line, #e5e6eb)', borderRadius: 4 }}>
            <table className="fin-table">
              <thead><tr><th>日期</th><th>单据编号</th><th>项目</th><th>用途说明</th><th className="fin-num">金额</th></tr></thead>
              <tbody>{report.drilldown.items.map((item, idx) => <tr key={`${item.documentId}-${idx}`}><td>{item.businessDate}</td><td>{item.docKind === 'PARTY_ADJUST' ? <span>{item.number}</span> : <button type="button" className="fin-link-btn" onClick={() => onNavigate(`finance/bookkeeping/doc/${encodeURIComponent(item.documentId)}`)}>{item.number}</button>}</td><td>{item.categoryName}</td><td className="fin-wrap fin-muted">{item.purpose ?? '—'}</td><td className={`fin-num ${toMinorBig(item.amount) < 0n ? 'fin-neg' : ''}`}>{formatYuanExact(item.amount, report.drilldown?.unitKey === 'SETTLEMENT_ADJUST')}</td></tr>)}</tbody>
            </table>
          </div>
          {report.drilldown.truncated && <div className="fin-muted" style={{ fontSize: 12 }}>仅展示最近 500 条明细，请缩小日期区间查看全部。</div>}
        </FinanceDrawer>
      )}
      {drillUnitKey?.startsWith('MISSING_COST:') && report?.missingCostDrilldown?.unitKey === drillUnitKey.slice('MISSING_COST:'.length) && (
        <FinanceDrawer wide title={`${report.missingCostDrilldown.unitName} · 缺标准进价明细`} badge={<span className="fin-tag amber">{report.missingCostDrilldown.totalCount} 笔</span>} footerLeft={<span className="fin-muted">{canViewPurchase ? '点击右侧「补录进价」可前往商品信息补录标准进价' : '请联系管理员或仓库人员在商品信息中补录标准进价'}</span>} footerRight={<button type="button" className="btn primary" onClick={() => setDrillUnitKey(null)}>关闭</button>} onClose={() => setDrillUnitKey(null)}>
          <div className="fin-table-wrap" style={{ border: '1px solid var(--ca-line, #e5e6eb)', borderRadius: 4 }}>
            <table className="fin-table">
              <thead><tr><th>日期</th><th>销货单号</th><th>款号 / 商品</th><th>规格</th><th className="fin-num">数量</th><th className="fin-num">成交单价</th>{canViewPurchase && <th className="fin-center">操作</th>}</tr></thead>
              <tbody>
                {report.missingCostDrilldown.items.length === 0 ? <tr><td colSpan={canViewPurchase ? 7 : 6} className="fin-muted fin-center" style={{ padding: 24 }}>暂无缺价销售明细</td></tr>
                  : report.missingCostDrilldown.items.map((item, idx) => (
                    <tr key={`${item.salesId}-${idx}`}>
                      <td>{item.businessDate}</td>
                      <td><button type="button" className="fin-link-btn" onClick={() => onNavigate(`sales/view/${encodeURIComponent(item.salesId)}`)}>{item.number}</button></td>
                      <td className="fin-ellipsis" title={`${item.productCode} ${item.productName}`}>{item.productCode ? `${item.productCode} ` : ''}{item.productName}</td>
                      <td className="fin-muted">{[item.colorName, item.sizeName].filter(Boolean).join(' / ') || '—'}</td>
                      <td className="fin-num">{item.quantity}</td>
                      <td className="fin-num">{formatYuanExact(item.dealPrice)}</td>
                      {canViewPurchase && (
                        <td className="fin-center">{item.productId ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`products/edit/${encodeURIComponent(item.productId!)}`)}>补录进价</button> : <span className="fin-muted">—</span>}</td>
                      )}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {report.missingCostDrilldown.truncated && <div className="fin-muted" style={{ fontSize: 12 }}>仅展示最近 500 条缺价记录，请缩小日期区间查看全部。</div>}
        </FinanceDrawer>
      )}
    </section>
  );
}

/* 2. 往来对账表 */
const PENDING_DEBT_KEYS_STORAGE = 'naijue.finance.pendingDebtKeys.v1';
const pendingDebtKeysMemory = new Map<string, string>();
function readPendingDebtKeys(): Map<string, string> {
  const map = new Map<string, string>(pendingDebtKeysMemory);
  try {
    const raw = typeof window !== 'undefined' ? window.sessionStorage?.getItem(PENDING_DEBT_KEYS_STORAGE) : null;
    if (raw) { const parsed = JSON.parse(raw); if (Array.isArray(parsed)) for (const item of parsed) if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string') { map.set(item[0], item[1]); pendingDebtKeysMemory.set(item[0], item[1]); } }
  } catch { /* ignore */ }
  return map;
}
function writePendingDebtKeys(map: Map<string, string>): void {
  pendingDebtKeysMemory.clear();
  const entries = Array.from(map.entries()).slice(-50);
  for (const [k, v] of entries) pendingDebtKeysMemory.set(k, v);
  try { if (typeof window !== 'undefined' && window.sessionStorage) window.sessionStorage.setItem(PENDING_DEBT_KEYS_STORAGE, JSON.stringify(entries)); } catch { /* ignore */ }
}
function getOrCreatePendingDebtKey(sig: string, newRequestKey: () => string): string {
  const map = readPendingDebtKeys(), existing = map.get(sig);
  if (existing) return existing;
  const created = newRequestKey(); map.set(sig, created); writePendingDebtKeys(map); return created;
}
function clearPendingDebtKey(sig: string): void { const map = readPendingDebtKeys(); if (map.delete(sig)) writePendingDebtKeys(map); }
interface SelectedPartyTarget { readonly partyKind: FinancePartyKind; readonly partyId: string; readonly code: string; readonly name: string; readonly isRetail?: boolean | undefined; }
const isDebtPayableDirection = (dir: FinanceAdjustDirection | null | undefined) => dir === 'PAYABLE_UP' || dir === 'RECEIVABLE_DOWN';
function classifyDebtDisplay(dir: FinanceAdjustDirection | null | undefined): { readonly label: string; readonly isReceivable: boolean; readonly tone: 'blue' | 'amber' } {
  const isPay = isDebtPayableDirection(dir);
  return { label: ADJUST_DIRECTION_LABELS[dir ?? (isPay ? 'PAYABLE_UP' : 'RECEIVABLE_UP')], isReceivable: !isPay, tone: isPay ? 'amber' : 'blue' };
}

export function FinanceReconciliationPage(props: FinanceReportCommonProps) {
  const { client, createWorkbook, newRequestKey, canViewPurchase = false, onAccessFailure, onNavigate, notify } = props;
  const [rcTab, setRcTab] = useState<'summary' | 'debts'>('summary');
  const [partyKind, setPartyKind] = useState<FinancePartyKind | 'ALL'>('ALL');
  const [dateFrom, setDateFrom] = useState(''), [dateTo, setDateTo] = useState(''), [summarySearch, setSummarySearch] = useState('');
  const [onlyNonZero, setOnlyNonZero] = useState(true), [applied, setApplied] = useState({ dateFrom: '', dateTo: '', search: '' });
  const [summaryPage, setSummaryPage] = useState(1), [summaryPageSize, setSummaryPageSize] = useState<50 | 100 | 200>(50);
  const [report, setReport] = useState<PartyReconciliationReport | null>(null), [refs, setRefs] = useState<FinanceReferencesResult | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);

  const [selectedParty, setSelectedParty] = useState<SelectedPartyTarget | null>(null);
  const selectedPartyRef = useRef<SelectedPartyTarget | null>(null);
  const [hideCashSettled, setHideCashSettled] = useState(false), [stmtPage, setStmtPage] = useState(1), [stmtPageSize, setStmtPageSize] = useState<50 | 100 | 200>(200);
  const [statement, setStatement] = useState<PartyStatementReport | null>(null), [stmtLoading, setStmtLoading] = useState(false);
  const stmtReqSeqRef = useRef(0), loadReqSeqRef = useRef(0);
  const lastStmtQueryRef = useRef<{ dateFrom: string; dateTo: string; hideCashSettled: boolean; page: number; pageSize: 50 | 100 | 200 } | null>(null);

  const [debtSideFilter, setDebtSideFilter] = useState<'ALL' | 'RECEIVABLE' | 'PAYABLE'>('ALL');
  const [debtFilterPartyKey, setDebtFilterPartyKey] = useState(''), [debtDateFrom, setDebtDateFrom] = useState(''), [debtDateTo, setDebtDateTo] = useState(''), [debtSearch, setDebtSearch] = useState('');
  const [debtApplied, setDebtApplied] = useState({ partyKey: '', dateFrom: '', dateTo: '', search: '' });
  const [debtPage, setDebtPage] = useState(1), [debtPageSize, setDebtPageSize] = useState<20 | 50 | 100>(50);
  const [debtPageData, setDebtPageData] = useState<FinanceDocumentListPage | null>(null), [debtListLoading, setDebtListLoading] = useState(false);
  const debtListReqSeqRef = useRef(0);

  const [debtDrawerOpen, setDebtDrawerOpen] = useState(false), [debtDrawerErr, setDebtDrawerErr] = useState<string | null>(null);
  const [debtViewOnly, setDebtViewOnly] = useState(false), [debtCopiedFrom, setDebtCopiedFrom] = useState<string | null>(null), [debtCopyWarning, setDebtCopyWarning] = useState<string | null>(null), [debtCopySeq, setDebtCopySeq] = useState(0);
  const [debtEditing, setDebtEditing] = useState<{ id: string; version: number; number: string; status: 'DRAFT' | 'APPROVED' | 'VOID'; origPartyKey: string; origDirection: FinanceAdjustDirection; origSignedMinor: bigint; origDate: string; origAmount: string; origNote: string; origIncludeInProfit: boolean } | null>(null);
  const [debtPartyKey, setDebtPartyKey] = useState(''), [debtDate, setDebtDate] = useState(todayIso), [debtSide, setDebtSide] = useState<'RECEIVABLE' | 'PAYABLE' | null>(null);
  const [debtAmount, setDebtAmount] = useState(''), [debtNote, setDebtNote] = useState(''), [debtIncludeInProfit, setDebtIncludeInProfit] = useState(false), [debtBusy, setDebtBusy] = useState(false);
  const [uncertainDebt, setUncertainDebt] = useState(false), [confirmVoidDebt, setConfirmVoidDebt] = useState<{ id: string; version: number; number: string } | null>(null);
  const activeDebtSlotRef = useRef<string | null>(null), debtOpenReqSeqRef = useRef(0), debtWriteLockRef = useRef(false);

  const handleErr = useCallback((err: unknown, target: 'page' | 'drawer' = 'page') => {
    if (err instanceof FinanceHttpError) {
      if (err.kind === 'aborted') return;
      if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; }
      if (target === 'drawer') setDebtDrawerErr(err.message); else setError(err.message);
    } else if (target === 'drawer') setDebtDrawerErr('保存欠账单失败，请稍后重试');
    else setError('加载往来对账失败');
  }, [onAccessFailure]);

  const load = useCallback(async () => {
    const reqSeq = ++loadReqSeqRef.current;
    setLoading(true); setError(null);
    try {
      const [rep, rf] = await Promise.all([client.queryPartyReconciliation({ partyKind, search: applied.search, dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, onlyNonZero }), client.readReferences()]);
      if (reqSeq !== loadReqSeqRef.current) return;
      setReport(rep); setRefs(rf); setSummaryPage(1);
    } catch (err) { if (reqSeq === loadReqSeqRef.current) handleErr(err); } finally { if (reqSeq === loadReqSeqRef.current) setLoading(false); }
  }, [client, partyKind, applied, onlyNonZero, handleErr]);
  const latestLoadRef = useRef(load); latestLoadRef.current = load;
  useEffect(() => { void load(); }, [load]);

  const loadDebtList = useCallback(async () => {
    const reqSeq = ++debtListReqSeqRef.current;
    setDebtListLoading(true); setError(null);
    try {
      let pk: FinancePartyKind | null = null, pid: string | null = null;
      if (debtApplied.partyKey.includes(':')) { const parts = debtApplied.partyKey.split(':'); pk = parts[0] as FinancePartyKind; pid = parts[1] ?? null; }
      const res = await client.listDocuments({ docKind: 'PARTY_ADJUST', status: 'APPROVED', adjustSign: debtSideFilter, partyKind: pk, partyId: pid, dateFrom: debtApplied.dateFrom || null, dateTo: debtApplied.dateTo || null, search: debtApplied.search, page: debtPage, pageSize: debtPageSize });
      if (reqSeq !== debtListReqSeqRef.current) return;
      setDebtPageData(res);
    } catch (err) { if (reqSeq === debtListReqSeqRef.current) handleErr(err); } finally { if (reqSeq === debtListReqSeqRef.current) setDebtListLoading(false); }
  }, [client, debtSideFilter, debtApplied, debtPage, debtPageSize, handleErr]);
  const latestLoadDebtListRef = useRef(loadDebtList); latestLoadDebtListRef.current = loadDebtList;
  useEffect(() => { if (rcTab === 'debts' && !selectedParty) void loadDebtList(); }, [rcTab, selectedParty, loadDebtList]);

  const loadStatement = useCallback(async (target: SelectedPartyTarget, opts?: { dateFrom?: string; dateTo?: string; hideCashSettled?: boolean; page?: number; pageSize?: 50 | 100 | 200 }) => {
    const reqSeq = ++stmtReqSeqRef.current;
    const reqDateFrom = opts?.dateFrom ?? lastStmtQueryRef.current?.dateFrom ?? applied.dateFrom, reqDateTo = opts?.dateTo ?? lastStmtQueryRef.current?.dateTo ?? applied.dateTo;
    const reqHide = opts?.hideCashSettled ?? lastStmtQueryRef.current?.hideCashSettled ?? hideCashSettled, reqPage = opts?.page ?? stmtPage, reqPageSize = opts?.pageSize ?? stmtPageSize;
    lastStmtQueryRef.current = { dateFrom: reqDateFrom, dateTo: reqDateTo, hideCashSettled: reqHide, page: reqPage, pageSize: reqPageSize };
    const isCurrent = () => selectedPartyRef.current?.partyKind === target.partyKind && selectedPartyRef.current?.partyId === target.partyId;
    setStmtLoading(true); setError(null);
    try {
      const res = await client.queryPartyStatement({ partyKind: target.partyKind, partyId: target.partyId, dateFrom: reqDateFrom || null, dateTo: reqDateTo || null, hideCashSettled: reqHide, page: reqPage, pageSize: reqPageSize });
      if (reqSeq === stmtReqSeqRef.current && isCurrent()) {
        setStatement(res); setStmtPage(res.page ?? reqPage); setStmtPageSize((res.pageSize ?? reqPageSize) as 50 | 100 | 200); setHideCashSettled(reqHide);
        setApplied(prev => (prev.dateFrom === reqDateFrom && prev.dateTo === reqDateTo ? prev : { ...prev, dateFrom: reqDateFrom, dateTo: reqDateTo }));
      }
    } catch (err) {
      if (reqSeq === stmtReqSeqRef.current && isCurrent()) { lastStmtQueryRef.current = { dateFrom: applied.dateFrom, dateTo: applied.dateTo, hideCashSettled, page: stmtPage, pageSize: stmtPageSize }; handleErr(err); }
    } finally { if (reqSeq === stmtReqSeqRef.current) setStmtLoading(false); }
  }, [client, applied.dateFrom, applied.dateTo, hideCashSettled, stmtPage, stmtPageSize, handleErr]);
  const latestLoadStatementRef = useRef(loadStatement); latestLoadStatementRef.current = loadStatement;

  const openPartyLedger = (target: SelectedPartyTarget) => {
    const defaultHide = Boolean(target.isRetail);
    selectedPartyRef.current = target; lastStmtQueryRef.current = null;
    setSelectedParty(target); setHideCashSettled(defaultHide); setStmtPage(1); setStatement(null);
    void loadStatement(target, { hideCashSettled: defaultHide, page: 1 });
  };
  const exitPartyLedger = () => { ++stmtReqSeqRef.current; selectedPartyRef.current = null; lastStmtQueryRef.current = null; setSelectedParty(null); setStatement(null); };

  const partyOptions = useMemo<readonly FinanceSelectOption[]>(() => {
    const sorted = [...(refs?.parties ?? []).filter(p => partyKind === 'ALL' || p.kind === partyKind)].sort((a, b) => {
      if (Boolean(a.isRetail) !== Boolean(b.isRetail)) return a.isRetail ? 1 : -1;
      const diff = Math.abs(Number(b.netReceivable)) - Math.abs(Number(a.netReceivable));
      return diff !== 0 ? diff : a.name.localeCompare(b.name, 'zh-CN');
    });
    return sorted.map(p => {
      const bal = formatSignedBalance(p.netReceivable);
      return { value: `${p.kind}:${p.id}`, label: p.name, searchText: `${p.code} ${p.name}`, badge: p.isRetail ? '零售' : PARTY_KIND_LABELS[p.kind], badgeTone: p.isRetail ? 'neutral' : p.kind === 'SUPPLIER' ? 'warn' : 'info', meta: formatSignedYuan(p.netReceivable, { showPlus: true, zeroText: '已结清' }), metaTone: bal.tone === 'payable' ? 'ap' : bal.tone === 'receivable' ? 'ar' : 'muted', group: p.isRetail ? '零售客户' : undefined, muted: Boolean(p.isRetail) };
    });
  }, [refs, partyKind]);

  const allPartyOptions = useMemo<readonly FinanceSelectOption[]>(() => (refs?.parties ?? []).filter(p => p.enabled || `${p.kind}:${p.id}` === debtEditing?.origPartyKey).map(p => {
    const bal = formatSignedBalance(p.netReceivable);
    return { value: `${p.kind}:${p.id}`, label: `${p.code} ${p.name}${p.enabled ? '' : '（已停用）'}`, searchText: `${p.code} ${p.name}`, badge: PARTY_KIND_LABELS[p.kind], badgeTone: p.kind === 'SUPPLIER' ? 'warn' : 'info', meta: formatSignedYuan(p.netReceivable, { showPlus: true, zeroText: '已结清' }), metaTone: bal.tone === 'payable' ? 'ap' : bal.tone === 'receivable' ? 'ar' : 'muted', muted: !p.enabled };
  }), [refs, debtEditing?.origPartyKey]);

  const handleSelectPartyKey = (key: string) => {
    if (!key) { if (selectedPartyRef.current) exitPartyLedger(); else { setSummarySearch(''); setApplied(prev => (prev.search ? { ...prev, search: '' } : prev)); } return; }
    const [pk, pid] = key.split(':'), found = refs?.parties.find(p => p.kind === pk && p.id === pid);
    if (found) openPartyLedger({ partyKind: found.kind, partyId: found.id, code: found.code, name: found.name, isRetail: found.isRetail });
  };

  const handleDebtPartyChange = (nextKey: string) => {
    const prevKind = debtPartyKey.split(':')[0] || '', nextKind = nextKey.split(':')[0] || '';
    setDebtPartyKey(nextKey);
    if (!debtPartyKey && !debtEditing && !debtCopiedFrom && !debtSide && nextKind) setDebtSide(debtIncludeInProfit ? (nextKind === 'CUSTOMER' ? 'PAYABLE' : 'RECEIVABLE') : (nextKind === 'SUPPLIER' ? 'PAYABLE' : 'RECEIVABLE'));
    else if (nextKind && prevKind !== nextKind && (debtIncludeInProfit || !debtSide || (debtEditing && nextKind === debtEditing.origPartyKey.split(':')[0]))) {
      setDebtSide(debtEditing && debtIncludeInProfit === debtEditing.origIncludeInProfit && nextKind === debtEditing.origPartyKey.split(':')[0]
        ? (isDebtPayableDirection(debtEditing.origDirection) ? 'PAYABLE' : 'RECEIVABLE')
        : (debtIncludeInProfit ? (nextKind === 'CUSTOMER' ? 'PAYABLE' : 'RECEIVABLE') : (nextKind === 'SUPPLIER' ? 'PAYABLE' : 'RECEIVABLE')));
    }
  };

  const closeDebtDrawer = () => { ++debtOpenReqSeqRef.current; setConfirmVoidDebt(null); setDebtViewOnly(false); setDebtCopiedFrom(null); setDebtCopyWarning(null); setDebtSide(null); setDebtDrawerOpen(false); };
  const openDebtDrawer = (preset?: { kind: FinancePartyKind; id: string } | null) => {
    if (debtWriteLockRef.current || debtBusy || uncertainDebt) return;
    ++debtOpenReqSeqRef.current;
    setDebtEditing(null); setDebtViewOnly(false); setDebtCopiedFrom(null); setDebtCopyWarning(null); setDebtDrawerErr(null); setConfirmVoidDebt(null);
    setDebtPartyKey(preset ? `${preset.kind}:${preset.id}` : ''); setDebtSide(preset ? (preset.kind === 'CUSTOMER' ? 'RECEIVABLE' : 'PAYABLE') : null);
    setDebtDate(todayIso()); setDebtAmount(''); setDebtNote(''); setDebtIncludeInProfit(false); setDebtCopySeq(s => s + 1); setDebtDrawerOpen(true);
  };
  const openEditDebt = async (docId: string) => {
    if (debtWriteLockRef.current || debtBusy || uncertainDebt) return;
    const reqSeq = ++debtOpenReqSeqRef.current;
    setDebtDrawerErr(null); setConfirmVoidDebt(null);
    try {
      const d = await client.getDocumentDetail(docId);
      if (reqSeq !== debtOpenReqSeqRef.current || debtWriteLockRef.current) return;
      const origPartyKey = d.partyKind && d.partyId ? `${d.partyKind}:${d.partyId}` : '', origDir = d.adjustDirection ?? 'PAYABLE_UP', amtMinor = toMinorBig(d.totalAmount);
      const origSignedMinor = d.status === 'APPROVED' ? (isDebtPayableDirection(origDir) ? -amtMinor : amtMinor) : 0n;
      setDebtEditing({ id: d.id, version: d.version, number: d.number, status: d.status, origPartyKey, origDirection: origDir, origSignedMinor, origDate: d.businessDate, origAmount: d.totalAmount, origNote: d.note ?? '', origIncludeInProfit: Boolean(d.includeInProfit) });
      setDebtPartyKey(origPartyKey); setDebtSide(isDebtPayableDirection(origDir) ? 'PAYABLE' : 'RECEIVABLE');
      setDebtDate(d.businessDate); setDebtAmount(d.totalAmount); setDebtNote(d.note ?? ''); setDebtIncludeInProfit(Boolean(d.includeInProfit)); setDebtCopiedFrom(null); setDebtCopyWarning(null); setDebtViewOnly(true); setDebtDrawerOpen(true);
    } catch (err) { if (reqSeq === debtOpenReqSeqRef.current) handleErr(err); }
  };
  const cancelDebtEdit = () => {
    if (!debtEditing || debtLocked) return;
    setDebtDrawerErr(null);
    setDebtPartyKey(debtEditing.origPartyKey); setDebtSide(isDebtPayableDirection(debtEditing.origDirection) ? 'PAYABLE' : 'RECEIVABLE');
    setDebtDate(debtEditing.origDate); setDebtAmount(debtEditing.origAmount); setDebtNote(debtEditing.origNote); setDebtIncludeInProfit(debtEditing.origIncludeInProfit);
    setDebtCopiedFrom(null); setDebtCopyWarning(null); setDebtViewOnly(true);
  };
  const copyDebtAsNew = () => {
    if (debtLocked || !debtEditing) return;
    ++debtOpenReqSeqRef.current;
    const enabled = Boolean(refs?.parties.some(p => `${p.kind}:${p.id}` === debtPartyKey && p.enabled));
    setDebtCopiedFrom(debtEditing.number);
    setDebtCopyWarning(enabled ? null : (!refs ? '复制提示：往来单位列表尚未加载，请刷新后重新选择往来单位' : '复制提示：原单往来单位已停用，已自动清空，请重新选择'));
    if (!enabled) { setDebtPartyKey(''); setDebtSide(null); }
    setDebtEditing(null); setDebtViewOnly(false); setDebtDrawerErr(null); setConfirmVoidDebt(null); setDebtIncludeInProfit(false);
    setDebtDate(todayIso()); setDebtAmount(''); setDebtCopySeq(s => s + 1);
  };

  const submitDebt = async (keepNext = false) => {
    if (debtBusy || debtViewOnly) return;
    setDebtDrawerErr(null);
    if (!debtPartyKey.includes(':')) { setDebtDrawerErr('请选择往来单位'); return; }
    if (!debtSide) { setDebtDrawerErr('请选择欠账类型（应收或应付）'); return; }
    const matchedParty = refs?.parties.find(p => `${p.kind}:${p.id}` === debtPartyKey) ?? null;
    if (!matchedParty) { setDebtDrawerErr('往来单位尚未加载完成，请刷新后重试'); return; }
    if (!debtEditing && !matchedParty.enabled) { setDebtDrawerErr('所选往来单位已停用，请重新选择'); return; }
    const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(debtAmount.trim());
    if (!m) { setDebtDrawerErr('欠款金额格式无效（最多保留两位小数）'); return; }
    const amtMinor = (m[1] ? -1n : 1n) * (BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0')));
    if (amtMinor <= 0n) { setDebtDrawerErr('欠款金额必须大于 0'); return; }
    const formattedAmt = `${amtMinor / 100n}.${String(amtMinor % 100n).padStart(2, '0')}`;
    const [pk, pid] = debtPartyKey.split(':');
    const finalDir: FinanceAdjustDirection = debtEditing && debtIncludeInProfit === debtEditing.origIncludeInProfit && debtEditing.origPartyKey.split(':')[0] === pk && (isDebtPayableDirection(debtEditing.origDirection) ? 'PAYABLE' : 'RECEIVABLE') === debtSide
      ? debtEditing.origDirection
      : debtIncludeInProfit
        ? (debtSide === 'RECEIVABLE' ? 'PAYABLE_DOWN' : 'RECEIVABLE_DOWN')
        : (debtSide === 'RECEIVABLE' ? 'RECEIVABLE_UP' : 'PAYABLE_UP');
    const debtSlot = `${debtIncludeInProfit ? 'p1:' : ''}${debtEditing ? `edit:${debtEditing.id}:${debtEditing.version}` : 'create'}|${pk}:${pid}|${finalDir}|${debtDate}|${formattedAmt}|${debtNote.trim()}`;
    activeDebtSlotRef.current = debtSlot;
    const requestKey = getOrCreatePendingDebtKey(debtSlot, newRequestKey);
    ++debtOpenReqSeqRef.current; debtWriteLockRef.current = true;
    setDebtBusy(true);
    let settled = false;
    try {
      const res = await client.executeDocumentCommand({ action: 'SAVE_AND_APPROVE', requestKey, id: debtEditing?.id ?? null, expectedVersion: debtEditing?.version ?? null, values: { docKind: 'PARTY_ADJUST', businessDate: debtDate, partyKind: pk as FinancePartyKind, partyId: pid!, adjustDirection: finalDir, scopeKind: null, hallId: null, fromAccountId: null, toAccountId: null, totalAmount: formattedAmt, discountAmount: '0.00', includeInProfit: debtIncludeInProfit, note: debtNote.trim() || null, lines: [], settlements: [] } });
      clearPendingDebtKey(debtSlot); activeDebtSlotRef.current = null; setUncertainDebt(false); settled = true;
      notify(`已保存欠账单 ${res.number}`);
      const stmtSeqAtCommit = stmtReqSeqRef.current, partyAtCommit = selectedPartyRef.current;
      const docSide: 'RECEIVABLE' | 'PAYABLE' = debtSide;
      const sideMismatch = rcTab === 'debts' && debtSideFilter !== 'ALL' && debtSideFilter !== docSide;
      const partyMismatch = rcTab === 'debts' && Boolean(debtApplied.partyKey) && debtApplied.partyKey !== debtPartyKey;
      const resetDebtPage = rcTab === 'debts' && !debtEditing && debtPage !== 1;
      if (keepNext && !debtEditing) {
        setDebtAmount(''); setDebtNote(''); setDebtIncludeInProfit(false);
        if (debtPartyKey.includes(':')) setDebtSide(debtPartyKey.split(':')[0] === 'CUSTOMER' ? 'RECEIVABLE' : 'PAYABLE');
        setDebtCopiedFrom(null); setDebtCopyWarning(null); setDebtCopySeq(s => s + 1);
      } else {
        setDebtCopiedFrom(null); setDebtCopyWarning(null); setDebtDrawerOpen(false);
      }
      if (sideMismatch || partyMismatch || resetDebtPage) {
        if (sideMismatch) setDebtSideFilter('ALL');
        if (partyMismatch) { setDebtFilterPartyKey(''); setDebtApplied(prev => ({ ...prev, partyKey: '' })); }
        setDebtPage(1);
      }
      await latestLoadRef.current();
      if (partyAtCommit && stmtReqSeqRef.current === stmtSeqAtCommit && selectedPartyRef.current?.partyKind === partyAtCommit.partyKind && selectedPartyRef.current?.partyId === partyAtCommit.partyId) await latestLoadStatementRef.current(partyAtCommit, lastStmtQueryRef.current ?? undefined);
      if (rcTab === 'debts' && !sideMismatch && !partyMismatch && !resetDebtPage) await latestLoadDebtListRef.current();
    } catch (err) {
      if (isDefiniteFinanceWriteFailure(err)) { clearPendingDebtKey(debtSlot); activeDebtSlotRef.current = null; setUncertainDebt(false); settled = true; } else setUncertainDebt(true);
      handleErr(err, 'drawer');
    } finally { if (settled) debtWriteLockRef.current = false; setDebtBusy(false); }
  };

  const deleteDebt = async () => {
    const target = confirmVoidDebt;
    if (!target || debtBusy) return;
    ++debtOpenReqSeqRef.current; debtWriteLockRef.current = true;
    setDebtBusy(true); setDebtDrawerErr(null);
    try {
      await client.executeDocumentCommand({ action: 'VOID', requestKey: newRequestKey(), id: target.id, expectedVersion: target.version });
      notify(`已作废欠账单 ${target.number}`);
      const stmtSeqAtCommit = stmtReqSeqRef.current, partyAtCommit = selectedPartyRef.current;
      setConfirmVoidDebt(null); setDebtDrawerOpen(false);
      await latestLoadRef.current();
      if (partyAtCommit && stmtReqSeqRef.current === stmtSeqAtCommit && selectedPartyRef.current?.partyKind === partyAtCommit.partyKind && selectedPartyRef.current?.partyId === partyAtCommit.partyId) await latestLoadStatementRef.current(partyAtCommit, lastStmtQueryRef.current ?? undefined);
      if (rcTab === 'debts') await latestLoadDebtListRef.current();
    } catch (err) { handleErr(err, 'drawer'); } finally { debtWriteLockRef.current = false; setDebtBusy(false); }
  };

  const exportSummary = async () => {
    if (!report) return;
    await downloadFinanceWorkbook(createWorkbook, [['类型', '单位编号', '往来单位', '期初余额', '本期净变动', '期末余额（-应付/+应收）'], ...report.rows.map(r => [PARTY_KIND_LABELS[r.partyKind], r.code, r.name, r.openingNetReceivable, r.periodNetDelta, r.closingNetReceivable])], '往来对账汇总', `往来对账汇总_${todayIso()}.xlsx`);
  };
  const exportDebts = async () => {
    try {
      let pk: FinancePartyKind | null = null, pid: string | null = null;
      if (debtApplied.partyKey.includes(':')) { const parts = debtApplied.partyKey.split(':'); pk = parts[0] as FinancePartyKind; pid = parts[1] ?? null; }
      const res = await client.listDocuments({ docKind: 'PARTY_ADJUST', status: 'APPROVED', adjustSign: debtSideFilter, partyKind: pk, partyId: pid, dateFrom: debtApplied.dateFrom || null, dateTo: debtApplied.dateTo || null, search: debtApplied.search, page: 1, pageSize: 0 });
      if (res.total > res.items.length) notify(`当前筛选共 ${res.total} 笔，已导出前 ${res.items.length} 笔；建议缩小日期范围分批导出`);
      const rows: string[][] = [['日期', '单据编号', '类型', '往来单位', '备注', '金额'], ...res.items.map(d => { const info = classifyDebtDisplay(d.adjustDirection); const pName = d.partyName ? (d.partyKind === 'SUPPLIER' ? `${d.partyName}（供应商）` : d.partyName) : ''; return [d.businessDate, d.number, info.label, pName, d.note ?? '', info.isReceivable ? d.totalAmount : `-${d.totalAmount}`]; })];
      await downloadFinanceWorkbook(createWorkbook, rows, '欠账记录', `欠账记录_${todayIso()}.xlsx`);
    } catch (err) { handleErr(err); }
  };
  const exportStatement = async () => {
    if (!selectedParty) return;
    try {
      const full = await client.queryPartyStatement({ partyKind: selectedParty.partyKind, partyId: selectedParty.partyId, dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, hideCashSettled, page: 1, pageSize: 0 });
      const isSup = full.partyKind === 'SUPPLIER', openStr = isSup ? negateDecimal(full.openingNetReceivable) : full.openingNetReceivable;
      const rows: string[][] = [
        ['序号', '日期', '单据类型', '单据编号', '归属', '备注', isSup ? '应付' : '应收', isSup ? '已付' : '已收', '抹零', '本笔增减', '余额'],
        ['—', applied.dateFrom || '期初', '期初余额', '', '期初结转', '', '', '', '', '—', openStr],
        ...full.entries.map((e, i) => [String(i + 1), e.businessDate, STATEMENT_LABELS[e.sourceKind], e.number, e.scopeLabel ?? e.summary, e.note ?? '', isZeroDecimal(e.dueDelta) ? '' : (e.dueDelta ?? ''), isZeroDecimal(e.paidDelta) ? '' : (e.paidDelta ?? ''), isZeroDecimal(e.discountAmount) ? '' : e.discountAmount, formatSignedExactPlain(isSup ? -toMinorBig(e.netDelta) : toMinorBig(e.netDelta)), isSup ? negateDecimal(e.runningNetReceivable) : e.runningNetReceivable]),
      ];
      await downloadFinanceWorkbook(createWorkbook, rows, `${full.partyName}${isSup ? '应付明细账' : '应收明细账'}`, `${full.partyName}_${isSup ? '应付明细账' : '应收明细账'}_${todayIso()}.xlsx`);
    } catch (err) { handleErr(err); }
  };

  const debtPartyObj = refs?.parties.find(p => `${p.kind}:${p.id}` === debtPartyKey), debtAmtMinor = toMinorBig(debtAmount);
  const debtPreviewAfter = (() => {
    if (!debtPartyObj || !debtSide || debtAmtMinor <= 0n) return null;
    const prevContribution = debtEditing && debtEditing.origPartyKey === debtPartyKey ? debtEditing.origSignedMinor : 0n;
    const baseMinor = toMinorBig(debtPartyObj.netReceivable) - prevContribution;
    const deltaSigned = debtSide === 'PAYABLE' ? -debtAmtMinor : debtAmtMinor;
    const nextMinor = baseMinor + deltaSigned;
    const sideText = nextMinor === 0n ? '已结清' : nextMinor < 0n ? '应付' : '应收';
    return `${formatSignedYuanMinor(baseMinor)} ${deltaSigned >= 0n ? '+' : '-'} ¥${formatExactMoney(debtAmtMinor)} = ${formatSignedYuanMinor(nextMinor)}（${sideText}）`;
  })();

  const totalPayableAllMinor = report ? (toMinorBig(report.summary.totalSupplierPayable) + toMinorBig(report.summary.totalCustomerPayable)) : 0n;
  const totalReceivableAllMinor = report ? (toMinorBig(report.summary.totalCustomerReceivable) + toMinorBig(report.summary.totalSupplierReceivable)) : 0n;
  const totalSummaryRows = report?.rows.length ?? 0, clampedSummaryPage = Math.min(summaryPage, Math.max(1, Math.ceil(totalSummaryRows / summaryPageSize)));
  const pagedSummaryRows = useMemo(() => (report?.rows ?? []).slice((clampedSummaryPage - 1) * summaryPageSize, clampedSummaryPage * summaryPageSize), [report?.rows, clampedSummaryPage, summaryPageSize]);

  const renderLedgerView = () => {
    if (!selectedParty) return null;
    const isSup = selectedParty.partyKind === 'SUPPLIER';
    const openMinor = statement ? (isSup ? -toMinorBig(statement.openingNetReceivable) : toMinorBig(statement.openingNetReceivable)) : 0n;
    const closeMinor = statement ? (isSup ? -toMinorBig(statement.closingNetReceivable) : toMinorBig(statement.closingNetReceivable)) : 0n;
    const dueTotal = toMinorBig(statement?.periodDueTotal), paidTotal = toMinorBig(statement?.periodPaidTotal), discTotal = toMinorBig(statement?.periodDiscountTotal);
    const totalChangeMinor = closeMinor - openMinor, totalEntries = statement?.totalEntries ?? statement?.entries.length ?? 0;
    const closeTag = statement ? formatSignedBalance(statement.closingNetReceivable) : null;
    const displayedPage = statement?.page ?? 1, displayedPageSize = (statement?.pageSize ?? stmtPageSize) as 50 | 100 | 200, rowOffset = (displayedPage - 1) * displayedPageSize;
    const renderBalCell = (val: bigint) => <td className={`fin-num ${val < 0n ? 'fin-neg' : ''}`} style={{ fontWeight: 600 }}>{val < 0n && <span className={`fin-dir-pill ${isSup ? 'recv' : 'owe'}`}>{isSup ? '应收' : '应付'}</span>}{formatExactMoney(val)}</td>;

    return (
      <>
        <div className="fin-head">
          <div className="fin-head-left">
            <h1>{isSup ? '应付明细账' : '应收明细账'}</h1>
            <div className="fin-party-meta"><span className={`fin-tag ${isSup ? 'amber' : 'blue'}`}>{PARTY_KIND_LABELS[selectedParty.partyKind]}</span><strong>{selectedParty.name}（{selectedParty.code}）</strong>{closeTag && <span>期末 <strong className={closeTag.tone === 'payable' ? 'fin-neg' : closeTag.tone === 'receivable' ? 'fin-blue' : 'fin-muted'}>{closeTag.text}</strong></span>}</div>
          </div>
          <div className="fin-actions">
            <button type="button" className="btn" disabled={!statement} onClick={() => void exportStatement()}>导出明细</button>
            <button type="button" className="btn" onClick={exitPartyLedger}>← 返回全部汇总</button>
            <button type="button" className="btn primary" onClick={() => openDebtDrawer({ kind: selectedParty.partyKind, id: selectedParty.partyId })}>+ 登记欠账</button>
          </div>
        </div>
        <div className="fin-filters">
          <FinanceSearchSelect options={partyOptions} value={`${selectedParty.partyKind}:${selectedParty.partyId}`} onChange={handleSelectPartyKey} allLabel="全部往来单位" allRowLabel="全部往来单位（返回汇总）" searchPlaceholder="切换其他往来单位…" variant="white" clearable width={280} popupMinWidth={400} ariaLabel="切换往来单位" />
          <FinanceDateInput label="开始日期" value={dateFrom} onChange={setDateFrom} width={118} />
          <FinanceDateInput label="结束日期" value={dateTo} onChange={setDateTo} width={118} />
          <label className="fin-check-label"><input type="checkbox" disabled={stmtLoading} checked={hideCashSettled} onChange={e => { void loadStatement(selectedParty, { hideCashSettled: e.target.checked, page: 1 }); }} />隐藏当场现结单</label>
          <div className="fin-filter-actions">
            <button type="button" className="btn primary" onClick={() => { void loadStatement(selectedParty, { dateFrom, dateTo, page: 1 }); }}>查询</button>
            <button type="button" className="btn" onClick={() => { setDateFrom(''); setDateTo(''); void loadStatement(selectedParty, { dateFrom: '', dateTo: '', page: 1 }); }}>重置</button>
          </div>
        </div>
        {error && <div className="fin-impact-bar error">{error}</div>}
        <div className="fin-table-wrap">
          <table className="fin-table tplus-grid">
            <thead><tr><th className="fin-center" style={{ width: 44 }}>序号</th><th style={{ width: 92 }}>日期</th><th style={{ width: 74 }}>单据类型</th><th style={{ width: 134 }}>单据编号</th><th style={{ width: 176 }}>归属</th><th>备注</th><th className="fin-num" style={{ width: 94 }}>{isSup ? '应付' : '应收'}</th><th className="fin-num" style={{ width: 126 }}>{isSup ? '已付' : '已收'}</th><th className="fin-num fin-th-primary" style={{ width: 98 }}>本笔增减</th><th className="fin-num" style={{ width: 126 }}>余额</th></tr></thead>
            <tbody>
              {stmtLoading && !statement ? <tr><td colSpan={10} className="fin-muted fin-center" style={{ padding: 28 }}>正在加载对账明细…</td></tr>
                : !statement ? <tr><td colSpan={10} className="fin-muted fin-center" style={{ padding: 28 }}>对账明细加载失败，请重试</td></tr>
                : <>
                  {displayedPage === 1 && <tr className="fin-opening-row"><td className="fin-center fin-muted">—</td><td>{applied.dateFrom || '期初'}</td><td>期初余额</td><td /><td>期初结转</td><td className="fin-muted">—</td><td className="fin-num" /><td className="fin-num" /><td className="fin-num fin-muted">—</td>{renderBalCell(openMinor)}</tr>}
                  {statement.entries.length === 0 ? <tr><td colSpan={10} className="fin-muted fin-center" style={{ padding: 28 }}>本期暂无符合条件的往来明细</td></tr>
                    : statement.entries.map((entry, idx) => {
                      const dueMinor = toMinorBig(entry.dueDelta), paidMinor = toMinorBig(entry.paidDelta), discMinor = toMinorBig(entry.discountAmount);
                      const changeMinor = isSup ? -toMinorBig(entry.netDelta) : toMinorBig(entry.netDelta);
                      const balMinor = isSup ? -toMinorBig(entry.runningNetReceivable) : toMinorBig(entry.runningNetReceivable);
                      const canOpen = Boolean(entry.documentId && entry.hasDetailPage !== false);
                      const scopeText = entry.scopeLabel !== undefined ? (entry.scopeLabel || '—') : entry.summary;
                      const noteText = entry.note ?? '';
                      return (
                        <tr key={`${entry.businessDate}-${entry.number}-${idx}`}>
                          <td className="fin-center fin-muted">{rowOffset + idx + 1}</td>
                          <td>{entry.businessDate}</td><td>{STATEMENT_LABELS[entry.sourceKind]}</td>
                          <td>{canOpen && entry.sourceKind === 'PARTY_ADJUST' ? <button type="button" className="fin-link-btn" onClick={() => void openEditDebt(entry.documentId!)}>{entry.number}</button> : canOpen && ['PAYMENT', 'RECEIPT', 'EXPENSE'].includes(entry.sourceKind) ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`finance/bookkeeping/doc/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button> : canOpen && entry.sourceKind === 'SALES' ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`sales/view/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button> : canViewPurchase && canOpen && entry.sourceKind === 'PURCHASE' ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`purchase/view/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button> : <span className="fin-muted">{entry.number}</span>}</td>
                          <td className="fin-ellipsis-sm" title={scopeText}>{scopeText}</td>
                          <td className={`fin-wrap ${noteText ? '' : 'fin-muted'}`} title={noteText}>{noteText || '—'}</td>
                          <td className={`fin-num ${dueMinor < 0n ? 'fin-neg' : ''}`}>{dueMinor !== 0n ? formatExactMoney(dueMinor) : ''}</td>
                          <td className={`fin-num ${paidMinor < 0n ? 'fin-neg' : ''}`}>{paidMinor !== 0n ? formatExactMoney(paidMinor) : ''}{discMinor !== 0n && <span className="fin-sub-note">另抹零 {formatExactMoney(discMinor)}</span>}</td>
                          <td className={`fin-num ${changeMinor > 0n ? 'fin-neg' : changeMinor < 0n ? 'fin-pos' : 'fin-muted'}`}>{changeMinor === 0n ? '0.00' : formatSignedExactPlain(changeMinor)}</td>
                          {renderBalCell(balMinor)}
                        </tr>
                      );
                    })}
                  <tr className="fin-total-row"><td className="fin-center">合计</td><td /><td /><td /><td colSpan={2}>期间共 {totalEntries} 笔业务</td><td className="fin-num">{formatExactMoney(dueTotal)}</td><td className="fin-num">{formatExactMoney(paidTotal)}{discTotal !== 0n && <span className="fin-sub-note">抹零 {formatExactMoney(discTotal)}</span>}</td><td className={`fin-num ${totalChangeMinor > 0n ? 'fin-neg' : totalChangeMinor < 0n ? 'fin-pos' : ''}`}>{formatSignedExactPlain(totalChangeMinor)}</td><td className="fin-num">{formatExactMoney(closeMinor)}</td></tr>
                </>}
            </tbody>
          </table>
        </div>
        {statement && (
          <div className="fin-foot">
            <div className="fin-totals"><span>共 <strong>{totalEntries}</strong> 条</span><span>期初 <strong>{formatExactMoney(openMinor)}</strong> + {isSup ? '应付' : '应收'} <strong>{formatExactMoney(dueTotal)}</strong> − {isSup ? '已付' : '已收'} <strong>{formatExactMoney(paidTotal)}</strong>{discTotal !== 0n ? <> − 抹零 <strong>{formatExactMoney(discTotal)}</strong></> : null} = 期末 <strong>{formatExactMoney(closeMinor)}</strong></span></div>
            <Pagination page={displayedPage} size={displayedPageSize} total={totalEntries} busy={stmtLoading} unit="条" pageSizes={[50, 100, 200]} selectLabel="每页明细条数" change={p => { void loadStatement(selectedParty, { page: p }); }} sizeChange={s => { void loadStatement(selectedParty, { page: 1, pageSize: s as 50 | 100 | 200 }); }} />
          </div>
        )}
      </>
    );
  };

  const debtLocked = debtBusy || uncertainDebt;

  return (
    <section className="tc-list fin-page">
      {selectedParty ? renderLedgerView() : (
        <>
          <div className="fin-head">
            <h1>往来对账表</h1>
            <div className="fin-actions">
              {rcTab === 'summary' ? <button type="button" className="btn" disabled={!report} onClick={() => void exportSummary()}>导出汇总</button> : <button type="button" className="btn" disabled={!debtPageData} onClick={() => void exportDebts()}>导出记录</button>}
              <button type="button" className="btn primary" onClick={() => openDebtDrawer(null)}>+ 登记欠账</button>
            </div>
          </div>
          <div className="fin-tabs-nav">
            <div className="fin-tabs">
              <button type="button" className={`fin-tab ${rcTab === 'summary' ? 'active' : ''}`} onClick={() => setRcTab('summary')}>往来汇总 <span className="fin-tab-cnt">{report?.summary.activePartyCount ?? report?.rows.length ?? 0}</span></button>
              <button type="button" className={`fin-tab ${rcTab === 'debts' ? 'active' : ''}`} onClick={() => setRcTab('debts')}>欠账记录 <span className="fin-tab-cnt">{debtPageData?.tabCounts.debtAdjust ?? report?.summary.debtAdjustCount ?? 0}</span></button>
            </div>
          </div>
          {error && <div className="fin-impact-bar error">{error}</div>}
          {rcTab === 'summary' ? (
            <>
              <div className="fin-filters">
                <FinancePillTabs ariaLabel="往来单位类型" value={partyKind} onChange={v => { setPartyKind(v); setSummaryPage(1); }} items={[{ value: 'ALL', label: '全部' }, { value: 'SUPPLIER', label: '供应商' }, { value: 'CUSTOMER', label: '客户' }]} />
                <FinanceSearchSelect options={partyOptions} value="" onChange={handleSelectPartyKey} allLabel={summarySearch ? `筛选：${summarySearch}` : '全部往来单位'} allRowLabel="全部往来单位（汇总视图）" allMeta={`${partyOptions.length} 户`} searchPlaceholder="搜编码/名称，点选进明细…" toolbarHint={`全部 ${partyOptions.length} 户`} toolbarActionLabel="按输入词筛汇总" onToolbarAction={kw => { setSummarySearch(kw); setApplied({ dateFrom, dateTo, search: kw }); }} onSubmitSearch={kw => { setSummarySearch(kw); setApplied({ dateFrom, dateTo, search: kw }); }} width={220} popupMinWidth={380} ariaLabel="选择往来单位" />
                <FinanceDateInput label="开始日期" value={dateFrom} onChange={setDateFrom} width={116} />
                <FinanceDateInput label="结束日期" value={dateTo} onChange={setDateTo} width={116} />
                <label className="fin-check-label"><input type="checkbox" checked={onlyNonZero} onChange={e => setOnlyNonZero(e.target.checked)} />隐藏已结清</label>
                <div className="fin-filter-actions">
                  <button type="button" className="btn primary" onClick={() => setApplied({ dateFrom, dateTo, search: summarySearch })}>查询</button>
                  <button type="button" className="btn" onClick={() => { setPartyKind('ALL'); setDateFrom(''); setDateTo(''); setSummarySearch(''); setOnlyNonZero(true); setApplied({ dateFrom: '', dateTo: '', search: '' }); }}>重置</button>
                </div>
              </div>
              {report && (
                <div className="fin-kpi-strip">
                  <div className="fin-kpi-cell"><span className="fin-kpi-label">应付供应商</span><span className={`fin-kpi-val ${toMinorBig(report.summary.totalSupplierPayable) > 0n ? 'neg' : ''}`}>{toMinorBig(report.summary.totalSupplierPayable) > 0n ? `-¥${formatMoney(report.summary.totalSupplierPayable)}` : '¥0.00'}</span><span className="fin-kpi-sub">采购货款欠款 · 含上期结存</span></div>
                  <div className="fin-kpi-cell"><span className="fin-kpi-label">其他应付（客户 / 往来）</span><span className={`fin-kpi-val ${toMinorBig(report.summary.totalCustomerPayable) > 0n ? 'neg' : ''}`}>{toMinorBig(report.summary.totalCustomerPayable) > 0n ? `-¥${formatMoney(report.summary.totalCustomerPayable)}` : '¥0.00'}</span><span className="fin-kpi-sub">含理财 / 个人往来及客户预收</span></div>
                  <div className="fin-kpi-cell"><span className="fin-kpi-label">应收客户 / 往来</span><span className={`fin-kpi-val ${toMinorBig(report.summary.totalCustomerReceivable) > 0n ? 'primary' : ''}`}>{toMinorBig(report.summary.totalCustomerReceivable) > 0n ? `+¥${formatMoney(report.summary.totalCustomerReceivable)}` : '¥0.00'}</span><span className="fin-kpi-sub">销货挂账、押金及员工代缴</span></div>
                  <div className="fin-kpi-cell"><span className="fin-kpi-label">应收供应商</span><span className={`fin-kpi-val ${toMinorBig(report.summary.totalSupplierReceivable) > 0n ? 'primary' : ''}`}>{toMinorBig(report.summary.totalSupplierReceivable) > 0n ? `+¥${formatMoney(report.summary.totalSupplierReceivable)}` : '¥0.00'}</span><span className="fin-kpi-sub">供应商预付、退货或扣款形成</span></div>
                </div>
              )}
              <div className="fin-table-wrap">
                <table className="fin-table">
                  <thead><tr><th style={{ width: 76 }}>类型</th><th style={{ width: 112 }}>单位编号</th><th>往来单位</th><th className="fin-num" style={{ width: 146 }}>期初余额</th><th className="fin-num" style={{ width: 146 }}>本期净变动</th><th className="fin-num" style={{ width: 204 }}>期末余额（-应付 / +应收）</th><th className="fin-center" style={{ width: 86 }}>操作</th></tr></thead>
                  <tbody>
                    {loading && !report ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>正在计算往来余额…</td></tr>
                      : !report || pagedSummaryRows.length === 0 ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>暂无符合条件的往来单位</td></tr>
                      : pagedSummaryRows.map(row => {
                        const openM = toMinorBig(row.openingNetReceivable), deltaM = toMinorBig(row.periodNetDelta), closeM = toMinorBig(row.closingNetReceivable);
                        const refParty = refs?.parties.find(p => p.kind === row.partyKind && p.id === row.partyId);
                        const closeText = closeM === 0n ? '¥0.00' : formatYuanExact(row.closingNetReceivable, true);
                        const revTag = row.partyKind === 'CUSTOMER' && closeM < 0n ? <span className="fin-dir-pill owe">应付</span> : row.partyKind === 'SUPPLIER' && closeM > 0n ? <span className="fin-dir-pill recv">应收</span> : null;
                        return (
                          <tr key={`${row.partyKind}:${row.partyId}`}>
                            <td><span className={`fin-tag ${row.partyKind === 'SUPPLIER' ? 'amber' : 'blue'}`}>{PARTY_KIND_LABELS[row.partyKind]}</span></td>
                            <td className="fin-muted">{row.code}</td><td className="fin-ellipsis" title={row.name}><strong>{row.name}</strong></td>
                            <td className={`fin-num ${openM < 0n ? 'fin-neg' : openM > 0n ? 'fin-blue' : 'fin-muted'}`}>{formatYuanExact(row.openingNetReceivable, true)}</td>
                            <td className={`fin-num ${deltaM < 0n ? 'fin-neg' : deltaM > 0n ? 'fin-blue' : 'fin-muted'}`}>{deltaM === 0n ? '—' : formatYuanExact(row.periodNetDelta, true)}</td>
                            <td className={`fin-num ${closeM < 0n ? 'fin-neg' : closeM > 0n ? 'fin-blue' : 'fin-muted'}`} style={{ fontWeight: 600 }}>{revTag}{closeText}</td>
                            <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => openPartyLedger({ partyKind: row.partyKind, partyId: row.partyId, code: row.code, name: row.name, isRetail: refParty?.isRetail })}>对账明细</button></td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
              {report && (
                <div className="fin-foot">
                  <div className="fin-totals">
                    <span>共 <strong>{report.summary.totalPartyCount ?? report.rows.length}</strong> 户 <strong>({report.summary.activePartyCount} 户未结清)</strong></span>
                    <span>应付合计 <strong className="fin-neg">{totalPayableAllMinor > 0n ? `-¥${formatExactMoney(totalPayableAllMinor)}` : '¥0.00'}</strong></span>
                    <span>应收合计 <strong className="fin-blue">{totalReceivableAllMinor > 0n ? `+¥${formatExactMoney(totalReceivableAllMinor)}` : '¥0.00'}</strong></span>
                  </div>
                  <Pagination page={clampedSummaryPage} size={summaryPageSize} total={totalSummaryRows} busy={loading} unit="户" pageSizes={[50, 100, 200]} selectLabel="每页单位数" change={setSummaryPage} sizeChange={next => { setSummaryPageSize(next as 50 | 100 | 200); setSummaryPage(1); }} />
                </div>
              )}
            </>
          ) : (
            <>
              <div className="fin-filters">
                <FinancePillTabs ariaLabel="欠账归属筛选" value={debtSideFilter} onChange={v => { setDebtSideFilter(v); setDebtPage(1); }} items={[{ value: 'ALL', label: '全部' }, { value: 'RECEIVABLE', label: '应收' }, { value: 'PAYABLE', label: '应付' }]} />
                <FinanceSearchSelect options={allPartyOptions} value={debtFilterPartyKey} onChange={v => { setDebtFilterPartyKey(v); setDebtApplied(prev => ({ ...prev, partyKey: v })); setDebtPage(1); }} allLabel="全部往来单位" searchPlaceholder="搜索单位名称或编码…" clearable width={200} popupMinWidth={360} ariaLabel="筛选欠账往来单位" />
                <FinanceDateInput label="开始日期" value={debtDateFrom} onChange={setDebtDateFrom} width={116} />
                <FinanceDateInput label="结束日期" value={debtDateTo} onChange={setDebtDateTo} width={116} />
                <input className="fin-input fin-search-input" value={debtSearch} onChange={e => setDebtSearch(e.target.value)} placeholder="单号 / 往来单位 / 备注" aria-label="搜索欠账记录" />
                <div className="fin-filter-actions">
                  <button type="button" className="btn primary" onClick={() => { setDebtApplied({ partyKey: debtFilterPartyKey, dateFrom: debtDateFrom, dateTo: debtDateTo, search: debtSearch.trim() }); setDebtPage(1); }}>查询</button>
                  <button type="button" className="btn" onClick={() => { setDebtSideFilter('ALL'); setDebtFilterPartyKey(''); setDebtDateFrom(''); setDebtDateTo(''); setDebtSearch(''); setDebtApplied({ partyKey: '', dateFrom: '', dateTo: '', search: '' }); setDebtPage(1); }}>重置</button>
                </div>
              </div>
              <div className="fin-table-wrap">
                <table className="fin-table">
                  <thead><tr><th style={{ width: 96 }}>日期</th><th style={{ width: 146 }}>单据编号</th><th style={{ width: 84 }}>类型</th><th style={{ width: 256 }}>往来单位</th><th>备注</th><th className="fin-num" style={{ width: 126 }}>金额</th><th className="fin-center" style={{ width: 64 }}>操作</th></tr></thead>
                  <tbody>
                    {debtListLoading && !debtPageData ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>正在读取欠账记录…</td></tr>
                      : !debtPageData || debtPageData.items.length === 0 ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>暂无符合条件的欠账记录</td></tr>
                      : debtPageData.items.map(d => {
                        const info = classifyDebtDisplay(d.adjustDirection);
                        const partyLabel = d.partyName ? (d.partyKind === 'SUPPLIER' ? `${d.partyName}（供应商）` : d.partyName) : '—';
                        return (
                          <tr key={d.id}>
                            <td>{d.businessDate}</td>
                            <td><button type="button" className="fin-link-btn" onClick={() => void openEditDebt(d.id)}>{d.number}</button></td>
                            <td><span className={`fin-tag ${info.tone}`}>{info.label}</span></td>
                            <td className="fin-ellipsis-md" title={partyLabel}><strong>{partyLabel}</strong></td>
                            <td className="fin-ellipsis fin-muted" title={d.note ?? ''}>{d.note || '—'}</td>
                            <td className={`fin-num ${info.isReceivable ? 'fin-blue' : 'fin-neg'}`}><strong>{info.isReceivable ? `+¥${formatMoney(d.totalAmount)}` : `-¥${formatMoney(d.totalAmount)}`}</strong></td>
                            <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => void openEditDebt(d.id)}>查看</button></td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
              {debtPageData && (() => {
                const arM = toMinorBig(debtPageData.summary.primaryAmount), apM = toMinorBig(debtPageData.summary.secondaryAmount);
                return (
                  <div className="fin-foot">
                    <div className="fin-totals">
                      <span>共 <strong>{debtPageData.total}</strong> 笔</span>
                      <span>应收 <strong className={arM > 0n ? 'fin-blue' : ''}>{arM > 0n ? `+¥${formatExactMoney(arM)}` : '¥0.00'}</strong></span>
                      <span>应付 <strong className={apM > 0n ? 'fin-neg' : ''}>{apM > 0n ? `-¥${formatExactMoney(apM)}` : '¥0.00'}</strong></span>
                    </div>
                    <Pagination page={debtPageData.page} size={debtPageData.pageSize} total={debtPageData.total} busy={debtListLoading} unit="笔" pageSizes={[20, 50, 100]} selectLabel="每页欠账笔数" change={setDebtPage} sizeChange={next => { setDebtPageSize(next as 20 | 50 | 100); setDebtPage(1); }} />
                  </div>
                );
              })()}
            </>
          )}
        </>
      )}

      {debtDrawerOpen && (
        <FinanceDrawer
          title={debtEditing ? `${debtViewOnly ? '查看' : '编辑'}欠账单 · ${debtEditing.number}` : '登记欠账'}
          badge={debtEditing ? (debtEditing.status === 'VOID' ? <span className="fin-tag gray">已作废</span> : debtViewOnly ? <span className="fin-tag green">已入账</span> : <span className="fin-tag amber">编辑中</span>) : <span className="fin-tag gray">不动资金账户</span>}
          readOnly={debtViewOnly}
          closeDisabled={debtLocked}
          onClose={closeDebtDrawer}
          footerLeft={debtEditing && debtEditing.status !== 'VOID' ? <button type="button" className="btn fin-btn-danger" disabled={debtLocked} onClick={() => { ++debtOpenReqSeqRef.current; setConfirmVoidDebt({ id: debtEditing.id, version: debtEditing.version, number: debtEditing.number }); }}>作废单据</button> : !debtEditing ? <button type="button" className="btn" disabled={debtLocked} onClick={closeDebtDrawer}>取消</button> : undefined}
          footerRight={debtEditing && debtViewOnly ? (
            <>
              <button type="button" className="btn fin-btn-soft" disabled={debtLocked} onClick={copyDebtAsNew}>复制为新单</button>
              <button type="button" className="btn" disabled={debtLocked} onClick={closeDebtDrawer}>关闭</button>
              {debtEditing.status !== 'VOID' && <button type="button" className="btn primary" disabled={debtLocked} onClick={() => { setDebtDrawerErr(null); setDebtViewOnly(false); }}>编辑</button>}
            </>
          ) : debtEditing ? (
            <>
              <button type="button" className="btn fin-btn-soft" disabled={debtLocked} onClick={copyDebtAsNew}>复制为新单</button>
              <button type="button" className="btn" disabled={debtLocked} onClick={cancelDebtEdit}>取消</button>
              <button type="button" className="btn primary" disabled={debtBusy} onClick={() => void submitDebt(false)}>{debtBusy ? '保存中…' : uncertainDebt ? '重试保存' : '保存'}</button>
            </>
          ) : (
            <>
              <button type="button" className="btn fin-btn-soft" disabled={debtLocked} onClick={() => void submitDebt(true)}>保存并再记一笔</button>
              <button type="button" className="btn primary" disabled={debtBusy} onClick={() => void submitDebt(false)}>{debtBusy ? '保存中…' : uncertainDebt ? '重试保存' : '保存'}</button>
            </>
          )}
        >
          {debtDrawerErr && <div className="fin-impact-bar error">{debtDrawerErr}</div>}
          {debtEditing && debtViewOnly && <div className="fin-readonly-bar">当前为只读查看状态，不可修改；如需调整请点右下角「编辑」。</div>}
          {!debtEditing && debtCopiedFrom && <div className="fin-copy-bar">已复制自 <strong>{debtCopiedFrom}</strong>：日期已设为今天，金额已清空</div>}
          {!debtEditing && debtCopyWarning && <div className="fin-copy-warn">{debtCopyWarning}</div>}
          {uncertainDebt && (
            <div className="fin-impact-bar error" data-finance-uncertain="true">
              <span>上次提交结果待确认：表单已锁定原内容，请点「重试保存」取回结果；若确认已入账可放弃关闭。</span>
              <button type="button" className="btn" disabled={debtBusy} onClick={() => { if (activeDebtSlotRef.current) { clearPendingDebtKey(activeDebtSlotRef.current); activeDebtSlotRef.current = null; } debtWriteLockRef.current = false; setUncertainDebt(false); setDebtDrawerErr(null); closeDebtDrawer(); void latestLoadRef.current(); if (rcTab === 'debts') void latestLoadDebtListRef.current(); if (selectedPartyRef.current) void latestLoadStatementRef.current(selectedPartyRef.current, lastStmtQueryRef.current ?? undefined); }}>放弃并刷新</button>
            </div>
          )}
          <fieldset disabled={debtLocked || debtViewOnly} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'contents' }}>
            <div className="fin-grid-main">
              <div className="fin-field"><div className="fin-field-head"><label>往来单位（供应商 / 客户）<span className="fin-req">*</span></label></div><FinanceSearchSelect options={allPartyOptions} value={debtPartyKey} onChange={handleDebtPartyChange} placeholder="搜索往来单位名称或编码…" size="lg" variant="white" width="100%" popupMinWidth={380} disabled={debtLocked || debtViewOnly} ariaLabel="欠账往来单位" /></div>
              <div className="fin-field"><div className="fin-field-head"><label>业务日期<span className="fin-req">*</span></label></div><FinanceDateInput label="业务日期" required size="lg" variant="white" value={debtDate} onChange={setDebtDate} disabled={debtLocked || debtViewOnly} width="100%" /></div>
            </div>
          </fieldset>
          {debtPartyObj && (() => {
            const pNetM = toMinorBig(debtPartyObj.netReceivable);
            const balSide = pNetM === 0n ? '已结清' : pNetM < 0n ? '应付' : '应收';
            return (
              <div className="fin-bal-callout">
                <span>当前往来余额：<strong className={pNetM < 0n ? 'fin-neg' : pNetM > 0n ? 'fin-blue' : ''}>{formatSignedYuanMinor(pNetM)}</strong>（{balSide}）</span>
                {debtEditing && debtViewOnly && !selectedParty && <button type="button" className="fin-link-btn" disabled={debtLocked} onClick={() => { closeDebtDrawer(); openPartyLedger({ partyKind: debtPartyObj.kind, partyId: debtPartyObj.id, code: debtPartyObj.code, name: debtPartyObj.name, isRetail: debtPartyObj.isRetail }); }}>查看对账明细 →</button>}
              </div>
            );
          })()}
          <fieldset disabled={debtLocked || debtViewOnly} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'contents' }}>
            <div className="fin-field">
              <div className="fin-field-head"><label>类型<span className="fin-req">*</span></label></div>
              <FinancePillTabs size="block" ariaLabel="欠账类型" disabled={debtLocked || debtViewOnly} value={debtSide} onChange={setDebtSide} items={[{ value: 'RECEIVABLE', label: '+ 应收', tone: 'primary' }, { value: 'PAYABLE', label: '- 应付', tone: 'danger' }]} />
            </div>
            <div className="fin-field"><div className="fin-field-head"><label>金额<span className="fin-req">*</span></label></div><FinanceAmountInput key={`debt-amt-${debtCopySeq}`} value={debtAmount} onChange={setDebtAmount} disabled={debtLocked || debtViewOnly} ariaLabel="登记欠款金额" autoFocus={!debtEditing} /></div>
            <div className="fin-field"><div className="fin-field-head"><label>备注说明</label></div><input className="fin-input is-lg" value={debtNote} disabled={debtLocked || debtViewOnly} onChange={e => setDebtNote(e.target.value)} placeholder="选填，如 员工工资/社保挂账、坏账核销、质量扣款" /></div>
            <label className="fin-check-label" style={{ marginTop: 4 }}><input type="checkbox" checked={debtIncludeInProfit} disabled={debtLocked || debtViewOnly} onChange={e => { const checked = e.target.checked; setDebtIncludeInProfit(checked); if (checked) { if (debtEditing && debtEditing.origIncludeInProfit && debtPartyKey.split(':')[0] === debtEditing.origPartyKey.split(':')[0]) setDebtSide(isDebtPayableDirection(debtEditing.origDirection) ? 'PAYABLE' : 'RECEIVABLE'); else if (debtPartyKey.includes(':')) setDebtSide(debtPartyKey.split(':')[0] === 'CUSTOMER' ? 'PAYABLE' : 'RECEIVABLE'); } else if (debtEditing && !debtEditing.origIncludeInProfit && debtPartyKey.split(':')[0] === debtEditing.origPartyKey.split(':')[0]) { setDebtSide(isDebtPayableDirection(debtEditing.origDirection) ? 'PAYABLE' : 'RECEIVABLE'); } else if ((!debtEditing || debtPartyKey.split(':')[0] !== debtEditing.origPartyKey.split(':')[0]) && debtPartyKey.includes(':')) { setDebtSide(debtPartyKey.split(':')[0] === 'CUSTOMER' ? 'RECEIVABLE' : 'PAYABLE'); } }} />计入经营利润表（坏账核销 / 结账抹零）</label>
            {debtIncludeInProfit && debtSide && <div className="fin-muted" style={{ fontSize: 12, marginTop: 2 }}>{debtSide === 'PAYABLE' ? '将按负损益（减少利润、核销应收）计入经营利润表' : '将按正损益（增加利润、减免应付）计入经营利润表'}</div>}
          </fieldset>
          {!debtViewOnly && debtPreviewAfter && <div className="fin-impact-bar"><span>保存后：「{debtPartyObj?.name}」期末余额：<strong>{debtPreviewAfter}</strong></span></div>}
        </FinanceDrawer>
      )}
      {confirmVoidDebt && (
        <div className="fin-modal-backdrop" onClick={() => !debtBusy && setConfirmVoidDebt(null)}>
          <div className="fin-modal" onClick={e => e.stopPropagation()}>
            <div className="fin-modal-head"><h3>确认作废这张欠账单吗？</h3></div>
            <div className="fin-modal-body"><p>作废后将立即撤回欠账单 <strong>{confirmVoidDebt.number}</strong> 对往来余额的影响（后台保留操作留痕）。</p></div>
            <div className="fin-modal-foot"><button type="button" className="btn" disabled={debtBusy} onClick={() => setConfirmVoidDebt(null)}>取消</button><button type="button" className="btn primary" style={{ background: 'var(--ca-critical, #f53f3f)', borderColor: 'var(--ca-critical, #f53f3f)' }} disabled={debtBusy} onClick={() => void deleteDebt()}>{debtBusy ? '处理中…' : '确认作废'}</button></div>
          </div>
        </div>
      )}
    </section>
  );
}

/* 3. 资金余额与流水 */
export function FinanceAccountsPage(props: FinanceReportCommonProps) {
  const { client, createWorkbook, onAccessFailure, onNavigate } = props;
  const [group, setGroup] = useState<FundAccountGroup | 'ALL'>('ALL');
  const [dateFrom, setDateFrom] = useState(''), [dateTo, setDateTo] = useState(''), [onlyNonZero, setOnlyNonZero] = useState(true), [applied, setApplied] = useState({ dateFrom: '', dateTo: '' });
  const [report, setReport] = useState<FundAccountSummaryReport | null>(null), [refs, setRefs] = useState<FinanceReferencesResult | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null);

  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const selectedAccountIdRef = useRef<string | null>(null);
  const [collapseDailySales, setCollapseDailySales] = useState(true), [ledgerPage, setLedgerPage] = useState(1), [ledgerPageSize, setLedgerPageSize] = useState<50 | 100 | 200>(200);
  const [ledger, setLedger] = useState<FundAccountLedgerReport | null>(null), [ledgerLoading, setLedgerLoading] = useState(false);
  const [expandedDays, setExpandedDays] = useState<Record<string, readonly FundAccountSalesDayItem[] | 'loading'>>({});
  const ledgerReqSeqRef = useRef(0), loadReqSeqRef = useRef(0), dayToggleEpochRef = useRef(0), dayToggleGenRef = useRef(0);
  const dayToggleSeqRef = useRef<Record<string, number>>({}), lastLedgerQueryRef = useRef<{ dateFrom: string; dateTo: string; collapse: boolean } | null>(null);

  const handleErr = useCallback((err: unknown) => {
    if (err instanceof FinanceHttpError) { if (err.kind === 'aborted') return; if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; } setError(err.message); }
    else setError('加载资金余额失败');
  }, [onAccessFailure]);

  const load = useCallback(async () => {
    const reqSeq = ++loadReqSeqRef.current;
    setLoading(true); setError(null);
    try {
      const [res, rf] = await Promise.all([client.queryFundAccountSummary({ group, search: '', dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, onlyNonZero }), client.readReferences().catch(() => null)]);
      if (reqSeq !== loadReqSeqRef.current) return;
      setReport(res); if (rf) setRefs(rf);
    } catch (err) { if (reqSeq === loadReqSeqRef.current) handleErr(err); } finally { if (reqSeq === loadReqSeqRef.current) setLoading(false); }
  }, [client, group, applied, onlyNonZero, handleErr]);
  useEffect(() => { void load(); }, [load]);

  const loadLedger = useCallback(async (accId: string, opts?: { collapse?: boolean; dateFrom?: string; dateTo?: string; page?: number; pageSize?: 50 | 100 | 200 }) => {
    const reqSeq = ++ledgerReqSeqRef.current;
    const reqDateFrom = opts?.dateFrom ?? lastLedgerQueryRef.current?.dateFrom ?? applied.dateFrom, reqDateTo = opts?.dateTo ?? lastLedgerQueryRef.current?.dateTo ?? applied.dateTo;
    const reqCollapse = opts?.collapse ?? lastLedgerQueryRef.current?.collapse ?? collapseDailySales, reqPage = opts?.page ?? ledgerPage, reqPageSize = opts?.pageSize ?? ledgerPageSize;
    lastLedgerQueryRef.current = { dateFrom: reqDateFrom, dateTo: reqDateTo, collapse: reqCollapse };
    setLedgerLoading(true); setError(null);
    try {
      const res = await client.queryFundAccountLedger({ accountId: accId, dateFrom: reqDateFrom || null, dateTo: reqDateTo || null, collapseDailySales: reqCollapse, page: reqPage, pageSize: reqPageSize });
      if (reqSeq === ledgerReqSeqRef.current && selectedAccountIdRef.current === accId) {
        setLedger(res); ++dayToggleEpochRef.current; setExpandedDays({}); setLedgerPage(res.page ?? reqPage); setLedgerPageSize((res.pageSize ?? reqPageSize) as 50 | 100 | 200); setCollapseDailySales(reqCollapse);
        setApplied(prev => (prev.dateFrom === reqDateFrom && prev.dateTo === reqDateTo ? prev : { dateFrom: reqDateFrom, dateTo: reqDateTo }));
      }
    } catch (err) {
      if (reqSeq === ledgerReqSeqRef.current && selectedAccountIdRef.current === accId) { lastLedgerQueryRef.current = { dateFrom: applied.dateFrom, dateTo: applied.dateTo, collapse: collapseDailySales }; handleErr(err); }
    } finally { if (reqSeq === ledgerReqSeqRef.current) setLedgerLoading(false); }
  }, [client, collapseDailySales, applied.dateFrom, applied.dateTo, ledgerPage, ledgerPageSize, handleErr]);

  const openAccountLedger = (accId: string) => { selectedAccountIdRef.current = accId; lastLedgerQueryRef.current = null; ++dayToggleEpochRef.current; setSelectedAccountId(accId); setLedgerPage(1); setLedger(null); setExpandedDays({}); void loadLedger(accId, { page: 1 }); };
  const exitAccountLedger = () => { ++ledgerReqSeqRef.current; selectedAccountIdRef.current = null; lastLedgerQueryRef.current = null; ++dayToggleEpochRef.current; setSelectedAccountId(null); setLedger(null); setExpandedDays({}); };

  const toggleDay = async (day: string) => {
    const accId = selectedAccountIdRef.current, epoch = dayToggleEpochRef.current;
    if (!accId) return;
    if (expandedDays[day]) { dayToggleSeqRef.current[day] = ++dayToggleGenRef.current; setExpandedDays(prev => { const next = { ...prev }; delete next[day]; return next; }); return; }
    const daySeq = (dayToggleSeqRef.current[day] = ++dayToggleGenRef.current);
    setExpandedDays(prev => ({ ...prev, [day]: 'loading' }));
    try {
      const items = await client.queryFundAccountSalesDay({ accountId: accId, businessDate: day });
      if (selectedAccountIdRef.current === accId && dayToggleEpochRef.current === epoch && dayToggleSeqRef.current[day] === daySeq) setExpandedDays(prev => ({ ...prev, [day]: items }));
    } catch (err) {
      if (selectedAccountIdRef.current === accId && dayToggleEpochRef.current === epoch && dayToggleSeqRef.current[day] === daySeq) { setExpandedDays(prev => { const next = { ...prev }; delete next[day]; return next; }); handleErr(err); }
    }
  };

  const exportSummary = async () => {
    if (!report) return;
    await downloadFinanceWorkbook(createWorkbook, [['账户分组', '资金账户', '期初余额', '本期流入', '本期流出', '期末余额'], ...report.rows.map(r => [ACCOUNT_GROUP_LABELS[r.group], r.accountName, r.openingBalance, r.periodInflow, r.periodOutflow, r.closingBalance])], '资金余额汇总', `资金余额汇总_${todayIso()}.xlsx`);
  };
  const exportLedger = async () => {
    if (!selectedAccountId) return;
    try {
      const full = await client.queryFundAccountLedger({ accountId: selectedAccountId, dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, collapseDailySales, page: 1, pageSize: 0 });
      const rows: string[][] = [
        ['日期', '业务类型', '单据编号', '归属 / 对方', '备注', '收入 (+)', '支出 (-)', '本笔增减', '账户余额'],
        [applied.dateFrom || '期初', '期初余额', '', '期初资金结转', '', '', '', '—', full.openingBalance],
      ];
      for (const day of groupLedgerEntriesByDay(full.entries)) {
        for (const e of day.entries) {
          const dMinor = toMinorBig(e.delta);
          const inStr = e.inflow !== undefined ? (isZeroDecimal(e.inflow) ? '' : e.inflow) : (dMinor > 0n ? e.delta : '');
          const outStr = e.outflow !== undefined ? (isZeroDecimal(e.outflow) ? '' : e.outflow) : (dMinor < 0n ? absDecimal(e.delta) : '');
          rows.push([e.businessDate, FUND_LABELS[e.sourceKind], e.number, e.scopeLabel ?? e.counterpartyOrSummary, e.note ?? '', inStr, outStr, formatSignedExactPlain(dMinor), e.runningBalance]);
        }
        rows.push(['', '日合计', '', '', '', day.inflowMinor > 0n ? formatPlainMinor(day.inflowMinor) : '', day.outflowMinor > 0n ? formatPlainMinor(day.outflowMinor) : '', day.netMinor === 0n ? '0.00' : formatSignedExactPlain(day.netMinor), formatPlainMinor(day.closingBalanceMinor)]);
      }
      await downloadFinanceWorkbook(createWorkbook, rows, `${full.accountName}流水`, `${full.accountName}_流水_${todayIso()}.xlsx`);
    } catch (err) { handleErr(err); }
  };

  const groupOptions: readonly FinanceSelectOption[] = [{ value: 'BANK_PUBLIC', label: '对公与银行卡' }, { value: 'WECHAT_ALIPAY_CASH', label: '微信 / 支付宝 / 现金' }, { value: 'MALL_COUNTER', label: '商场收银台 (9xxxx)' }];
  const accountPickerOptions = useMemo(() => buildAccountOptions(refs, { showBalance: true, includeDisabled: true }), [refs]);

  if (selectedAccountId) {
    const totalEntries = ledger?.totalEntries ?? ledger?.entries.length ?? 0;
    const displayedPage = ledger?.page ?? 1, displayedPageSize = (ledger?.pageSize ?? ledgerPageSize) as 50 | 100 | 200;
    const accGroup = ledger?.group ?? refs?.accounts.find(a => a.id === selectedAccountId)?.group ?? 'BANK_PUBLIC';
    const accName = ledger?.accountName ?? refs?.accounts.find(a => a.id === selectedAccountId)?.name ?? '资金账户';
    const closeBalM = ledger ? toMinorBig(ledger.closingBalance) : 0n;

    return (
      <section className="tc-list fin-page">
        <div className="fin-head">
          <div className="fin-head-left">
            <h1>资金流水明细</h1>
            <div className="fin-party-meta"><span className={`fin-tag ${accGroup === 'BANK_PUBLIC' ? 'blue' : accGroup === 'WECHAT_ALIPAY_CASH' ? 'green' : 'amber'}`}>{ACCOUNT_GROUP_LABELS[accGroup]}</span><strong>{accName}</strong>{ledger && <span>当前余额 <strong className={closeBalM < 0n ? 'fin-neg' : 'fin-blue'}>{formatYuanExact(ledger.closingBalance)}</strong></span>}</div>
          </div>
          <div className="fin-actions"><button type="button" className="btn" disabled={!ledger} onClick={() => void exportLedger()}>导出流水</button><button type="button" className="btn" onClick={exitAccountLedger}>← 返回全部账户</button></div>
        </div>
        <div className="fin-filters">
          <FinanceSearchSelect options={accountPickerOptions} value={selectedAccountId} onChange={v => { if (!v) exitAccountLedger(); else openAccountLedger(v); }} allLabel="全部资金账户" allRowLabel="全部资金账户（返回汇总）" searchPlaceholder="直搜尾号切换账户…" variant="white" clearable width={270} popupMinWidth={380} ariaLabel="切换资金账户" />
          <FinanceDateInput label="开始日期" value={dateFrom} onChange={setDateFrom} width={118} />
          <FinanceDateInput label="结束日期" value={dateTo} onChange={setDateTo} width={118} />
          <FinancePillTabs ariaLabel="销货流水展示方式" disabled={ledgerLoading} value={collapseDailySales ? 'DAILY' : 'DETAIL'} onChange={v => { void loadLedger(selectedAccountId, { collapse: v === 'DAILY', page: 1 }); }} items={[{ value: 'DAILY', label: '按日汇总销货' }, { value: 'DETAIL', label: '逐笔明细' }]} />
          <div className="fin-filter-actions">
            <button type="button" className="btn primary" onClick={() => { void loadLedger(selectedAccountId, { dateFrom, dateTo, page: 1 }); }}>查询</button>
            <button type="button" className="btn" onClick={() => { setDateFrom(''); setDateTo(''); void loadLedger(selectedAccountId, { dateFrom: '', dateTo: '', page: 1 }); }}>重置</button>
          </div>
        </div>
        {error && <div className="fin-impact-bar error">{error}</div>}
        <div className="fin-table-wrap">
          <table className="fin-table tplus-grid">
            <thead><tr><th style={{ width: 96 }}>日期</th><th style={{ width: 90 }}>业务类型</th><th style={{ width: 138 }}>单据编号</th><th style={{ width: 210 }}>归属 / 对方</th><th>备注</th><th className="fin-num" style={{ width: 108 }}>收入 (+)</th><th className="fin-num" style={{ width: 108 }}>支出 (-)</th><th className="fin-num fin-th-primary" style={{ width: 110 }}>本笔增减</th><th className="fin-num" style={{ width: 122 }}>账户余额</th></tr></thead>
            <tbody>
              {ledgerLoading && !ledger ? <tr><td colSpan={9} className="fin-muted fin-center" style={{ padding: 28 }}>正在加载账户流水…</td></tr>
                : !ledger ? <tr><td colSpan={9} className="fin-muted fin-center" style={{ padding: 28 }}>账户流水加载失败，请重试</td></tr>
                : <>
                  {displayedPage === 1 && <tr className="fin-opening-row"><td>{applied.dateFrom || '期初'}</td><td>期初余额</td><td /><td>期初资金结转</td><td className="fin-muted">—</td><td className="fin-num" /><td className="fin-num" /><td className="fin-num fin-muted">—</td><td className={`fin-num ${toMinorBig(ledger.openingBalance) < 0n ? 'fin-neg' : ''}`} style={{ fontWeight: 600 }}>{formatExactMoney(toMinorBig(ledger.openingBalance))}</td></tr>}
                  {ledger.entries.length === 0 ? <tr><td colSpan={9} className="fin-muted fin-center" style={{ padding: 28 }}>本期暂无账户流水</td></tr>
                    : groupLedgerEntriesByDay(ledger.entries).map(day => (
                      <Fragment key={`day-${day.businessDate}`}>
                        {day.entries.map((entry, idx) => {
                          const dMinor = toMinorBig(entry.delta), inMinor = entry.inflow !== undefined ? toMinorBig(entry.inflow) : (dMinor > 0n ? dMinor : 0n), outMinor = entry.outflow !== undefined ? toMinorBig(entry.outflow) : (dMinor < 0n ? -dMinor : 0n), runMinor = toMinorBig(entry.runningBalance);
                          const dayExpanded = entry.sourceKind === 'SALES_DAILY' ? expandedDays[entry.businessDate] : undefined;
                          const scopeText = entry.scopeLabel !== undefined ? (entry.scopeLabel || '—') : entry.counterpartyOrSummary;
                          const noteText = entry.note ?? '';
                          return (
                            <Fragment key={`${entry.businessDate}-${entry.number}-${idx}`}>
                              <tr>
                                <td>{entry.businessDate}</td>
                                <td>{entry.sourceKind === 'SALES_DAILY' ? <span className="fin-tag sm green">销货日合计</span> : <span className={`fin-tag sm ${entry.sourceKind === 'ACCOUNT_TRANSFER' ? 'gray' : entry.sourceKind === 'EXPENSE' ? 'blue' : 'neutral'}`}>{FUND_LABELS[entry.sourceKind]}</span>}</td>
                                <td>{entry.sourceKind === 'SALES_DAILY' ? <button type="button" className="fin-link-btn" onClick={() => void toggleDay(entry.businessDate)}>{dayExpanded ? `▾ 收起 ${entry.salesCount ?? 0} 笔` : `▸ 展开 ${entry.salesCount ?? 0} 笔`}</button> : entry.documentId && entry.sourceKind === 'SALES' ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`sales/view/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button> : entry.documentId && ['PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME', 'ACCOUNT_TRANSFER'].includes(entry.sourceKind) ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`finance/bookkeeping/doc/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button> : <span className="fin-muted">{entry.number}</span>}</td>
                                <td className="fin-ellipsis" title={scopeText}>{scopeText}</td>
                                <td className={`fin-wrap ${noteText ? '' : 'fin-muted'}`} title={noteText}>{noteText || '—'}</td>
                                <td className="fin-num fin-pos">{inMinor > 0n ? formatExactMoney(inMinor) : ''}</td>
                                <td className="fin-num fin-neg">{outMinor > 0n ? formatExactMoney(outMinor) : ''}</td>
                                <td className={`fin-num ${dMinor > 0n ? 'fin-pos' : dMinor < 0n ? 'fin-neg' : 'fin-muted'}`}>{dMinor === 0n ? '0.00' : formatSignedExactPlain(dMinor)}</td>
                                <td className={`fin-num ${runMinor < 0n ? 'fin-neg' : ''}`} style={{ fontWeight: 600 }}>{formatExactMoney(runMinor)}</td>
                              </tr>
                              {dayExpanded === 'loading' && <tr className="fin-sub-row"><td colSpan={9} style={{ paddingLeft: 24 }}>正在展开 {entry.businessDate} 销货明细…</td></tr>}
                              {Array.isArray(dayExpanded) && dayExpanded.map(item => {
                                const sdMinor = toMinorBig(item.delta), sInMinor = item.inflow !== undefined ? toMinorBig(item.inflow) : (sdMinor > 0n ? sdMinor : 0n), sOutMinor = item.outflow !== undefined ? toMinorBig(item.outflow) : (sdMinor < 0n ? -sdMinor : 0n);
                                const subScope = [item.hallName, item.customerName].filter(Boolean).join(' · ') || item.customerName;
                                const subNote = [item.note, item.splitSummary].filter(Boolean).join('；');
                                return <tr key={item.salesId} className="fin-sub-row"><td style={{ paddingLeft: 22 }}>↳ {item.businessTime || '当日'}</td><td>销货单</td><td><button type="button" className="fin-link-btn" onClick={() => onNavigate(`sales/view/${encodeURIComponent(item.salesId)}`)}>{item.number}</button></td><td className="fin-ellipsis" title={subScope}>{subScope}</td><td className={`fin-wrap ${subNote ? '' : 'fin-muted'}`} title={subNote}>{subNote || '—'}</td><td className="fin-num fin-pos">{sInMinor > 0n ? formatExactMoney(sInMinor) : ''}</td><td className="fin-num fin-neg">{sOutMinor > 0n ? formatExactMoney(sOutMinor) : ''}</td><td className={`fin-num ${sdMinor > 0n ? 'fin-pos' : sdMinor < 0n ? 'fin-neg' : 'fin-muted'}`}>{sdMinor === 0n ? '0.00' : formatSignedExactPlain(sdMinor)}</td><td className="fin-num fin-muted">—</td></tr>;
                              })}
                            </Fragment>
                          );
                        })}
                        <tr className="fin-daily-subtotal-row"><td /><td className="fin-daily-label">日合计</td><td /><td /><td /><td className="fin-num fin-daily-num">{day.inflowMinor > 0n ? formatExactMoney(day.inflowMinor) : ''}</td><td className="fin-num fin-daily-num">{day.outflowMinor > 0n ? formatExactMoney(day.outflowMinor) : ''}</td><td className="fin-num fin-daily-num">{day.netMinor === 0n ? '0.00' : formatSignedExactPlain(day.netMinor)}</td><td className="fin-num fin-daily-bal">{formatExactMoney(day.closingBalanceMinor)}</td></tr>
                      </Fragment>
                    ))}
                </>}
            </tbody>
          </table>
        </div>
        {ledger && (
          <div className="fin-foot">
            <div className="fin-totals"><span>期初 <strong>{formatExactMoney(toMinorBig(ledger.openingBalance))}</strong> + 本期收入 <strong>{formatExactMoney(toMinorBig(ledger.periodInflow))}</strong> − 本期支出 <strong>{formatExactMoney(toMinorBig(ledger.periodOutflow))}</strong> = 期末 <strong className={closeBalM < 0n ? 'fin-neg' : ''}>{formatExactMoney(closeBalM)}</strong></span></div>
            <Pagination page={displayedPage} size={displayedPageSize} total={totalEntries} totalPages={ledger.totalPages} busy={ledgerLoading} unit="条" pageSizes={[50, 100, 200]} selectLabel="每页流水条数" change={p => { void loadLedger(selectedAccountId, { page: p }); }} sizeChange={s => { void loadLedger(selectedAccountId, { page: 1, pageSize: s as 50 | 100 | 200 }); }} />
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="tc-list fin-page">
      <div className="fin-head"><h1>资金余额与流水</h1><div className="fin-actions"><button type="button" className="btn" disabled={!report} onClick={() => void exportSummary()}>导出余额表</button></div></div>
      <div className="fin-filters">
        <FinanceSearchSelect options={groupOptions} value={group === 'ALL' ? '' : group} onChange={v => setGroup((v || 'ALL') as FundAccountGroup | 'ALL')} allLabel="全部账户分组" searchable={false} width={142} popupMinWidth={200} ariaLabel="账户分组" />
        <FinanceSearchSelect options={accountPickerOptions} value="" onChange={v => { if (v) openAccountLedger(v); }} allLabel="全部资金账户" allRowLabel="全部资金账户（汇总视图）" searchPlaceholder="搜账户名或尾号直接看流水…" width={200} popupMinWidth={380} ariaLabel="选择资金账户看流水" />
        <FinanceDateInput label="开始日期" value={dateFrom} onChange={setDateFrom} width={116} />
        <FinanceDateInput label="结束日期" value={dateTo} onChange={setDateTo} width={116} />
        <label className="fin-check-label"><input type="checkbox" checked={onlyNonZero} onChange={e => setOnlyNonZero(e.target.checked)} />隐藏无动账零余额</label>
        <div className="fin-filter-actions">
          <button type="button" className="btn primary" onClick={() => setApplied({ dateFrom, dateTo })}>查询</button>
          <button type="button" className="btn" onClick={() => { setGroup('ALL'); setDateFrom(''); setDateTo(''); setOnlyNonZero(true); setApplied({ dateFrom: '', dateTo: '' }); }}>重置</button>
        </div>
      </div>
      {error && <div className="fin-impact-bar error">{error}</div>}
      {report && (
        <div className="fin-kpi-strip">
          <div className="fin-kpi-cell"><span className="fin-kpi-label">全部资金总余额</span><span className={`fin-kpi-val ${toMinorBig(report.summary.totalBalance) < 0n ? 'neg' : 'primary'}`}>{formatYuanExact(report.summary.totalBalance)}</span><span className="fin-kpi-sub">当前展示 {report.rows.length} / {report.summary.totalAccountCount} 个账户</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">对公与银行卡</span><span className={`fin-kpi-val ${toMinorBig(report.summary.bankPublicBalance) < 0n ? 'neg' : ''}`}>{formatYuanExact(report.summary.bankPublicBalance)}</span><span className="fin-kpi-sub">工行 / 农行 / 中行 / 兴业等</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">微信 / 支付宝 / 现金备用金</span><span className={`fin-kpi-val ${toMinorBig(report.summary.wechatAlipayCashBalance) < 0n ? 'neg' : ''}`}>{formatYuanExact(report.summary.wechatAlipayCashBalance)}</span><span className="fin-kpi-sub">含备用金及门店收款码</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">商场收银台 9xxxx</span><span className={`fin-kpi-val ${toMinorBig(report.summary.mallCounterBalance) < 0n ? 'neg' : ''}`}>{formatYuanExact(report.summary.mallCounterBalance)}</span><span className="fin-kpi-sub">在用与历史待结专柜收银台</span></div>
        </div>
      )}
      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead><tr><th style={{ width: 108 }}>账户分组</th><th>资金账户</th><th className="fin-num" style={{ width: 138 }}>期初余额</th><th className="fin-num" style={{ width: 146 }}>本期流入</th><th className="fin-num" style={{ width: 146 }}>本期流出</th><th className="fin-num" style={{ width: 148 }}>期末余额</th><th className="fin-center" style={{ width: 86 }}>操作</th></tr></thead>
          <tbody>
            {loading && !report ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>正在计算账户余额…</td></tr>
              : !report || report.rows.length === 0 ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>暂无符合条件的资金账户</td></tr>
              : report.rows.map(row => {
                const openM = toMinorBig(row.openingBalance), inM = toMinorBig(row.periodInflow), outM = toMinorBig(row.periodOutflow), closeM = toMinorBig(row.closingBalance);
                return (
                  <tr key={row.accountId}>
                    <td><span className={`fin-tag ${row.group === 'BANK_PUBLIC' ? 'blue' : row.group === 'WECHAT_ALIPAY_CASH' ? 'green' : 'amber'}`}>{ACCOUNT_GROUP_LABELS[row.group]}</span></td>
                    <td><strong>{row.accountName}</strong>{!row.enabled && <span className="fin-tag sm gray" style={{ marginLeft: 6 }}>已停用</span>}</td>
                    <td className={`fin-num ${openM < 0n ? 'fin-neg' : openM === 0n ? 'fin-muted' : ''}`}>{formatYuanExact(row.openingBalance)}</td>
                    <td className="fin-num">{inM > 0n ? formatYuanExact(row.periodInflow) : <span className="fin-muted">—</span>}</td>
                    <td className="fin-num">{outM > 0n ? formatYuanExact(row.periodOutflow) : <span className="fin-muted">—</span>}</td>
                    <td className={`fin-num ${closeM < 0n ? 'fin-neg' : ''}`} style={{ fontWeight: 600 }}>{formatYuanExact(row.closingBalance)}</td>
                    <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => openAccountLedger(row.accountId)}>查看流水</button></td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
      {report && (
        <div className="fin-foot">
          <div className="fin-totals">
            <span>当前展示 <strong>{report.rows.length} / {report.summary.totalAccountCount} 个账户</strong></span>
            <span>全部资金总余额 <strong className={toMinorBig(report.summary.totalBalance) < 0n ? 'fin-neg' : 'fin-blue'}>{formatYuanExact(report.summary.totalBalance)}</strong></span>
          </div>
        </div>
      )}
    </section>
  );
}
