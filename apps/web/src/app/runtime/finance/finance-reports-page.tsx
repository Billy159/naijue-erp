import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FinanceDocumentListItem, FinanceReferencesResult, FundAccountLedgerReport, FundAccountSalesDayItem, FundAccountSummaryReport, PartyReconciliationReport, PartyStatementEntry, PartyStatementReport, ProfitReport } from '../../../../../../packages/application/src/finance-ports.ts';
import type { FinanceAdjustDirection, FinancePartyKind, FundAccountGroup } from '../../../../../../packages/domain/src/finance.ts';
import { ACCOUNT_GROUP_LABELS, ADJUST_DIRECTION_LABELS, FinanceHttpError, PARTY_KIND_LABELS, downloadFinanceWorkbook, formatMoney, formatSignedBalance, todayIso, type FinanceHttpClient } from '../../../finance/client.ts';
import { Pagination } from '../common/ui/pagination.tsx';
import { FinanceDateInput, FinanceSingleSelect, buildAccountOptions, type FinanceSelectOption } from './finance-pickers.tsx';

type CreateWorkbookFn = (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;
interface FinanceReportCommonProps {
  readonly client: FinanceHttpClient; readonly createWorkbook: CreateWorkbookFn; readonly newRequestKey: () => string;
  readonly canViewPurchase?: boolean;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void; readonly onNavigate: (route: string) => void;
  readonly notify: (message: string) => void;
}

function quickDateRange(preset: 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_QUARTER' | 'YTD'): { from: string; to: string } {
  const now = new Date(), y = now.getFullYear(), m = now.getMonth();
  const pad = (n: number) => String(n).padStart(2, '0');
  const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (preset === 'THIS_MONTH') return { from: `${y}-${pad(m + 1)}-01`, to: fmt(now) };
  if (preset === 'LAST_MONTH') return { from: fmt(new Date(y, m - 1, 1)), to: fmt(new Date(y, m, 0)) };
  if (preset === 'THIS_QUARTER') return { from: `${y}-${pad(Math.floor(m / 3) * 3 + 1)}-01`, to: fmt(now) };
  return { from: `${y}-01-01`, to: fmt(now) };
}

const STATEMENT_LABELS: Readonly<Record<PartyStatementEntry['sourceKind'], string>> = {
  OPENING: '期初余额', PURCHASE: '进货单', SALES: '销货单', PAYMENT: '付款单', RECEIPT: '收款单', EXPENSE: '挂账费用', PARTY_ADJUST: '登记欠账',
};
const FUND_LABELS: Readonly<Record<FundAccountLedgerReport['entries'][number]['sourceKind'], string>> = {
  OPENING: '期初余额', SALES: '销货单', SALES_DAILY: '销货日合计', PURCHASE: '进货现付', PAYMENT: '往来付款', RECEIPT: '往来回款', EXPENSE: '日常费用', OTHER_INCOME: '其他收入', ACCOUNT_TRANSFER: '账户转账',
};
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
const formatYuanExact = (val: string | undefined | null, plusZero = false): string => {
  const m = toMinorBig(val);
  if (m < 0n) return `-¥${formatExactMoney(-m)}`;
  return plusZero ? `+¥${formatExactMoney(m)}` : `¥${formatExactMoney(m)}`;
};

/* 1. 经营利润表 */
export function FinanceProfitPage(props: FinanceReportCommonProps) {
  const { client, createWorkbook, onAccessFailure, onNavigate } = props;
  const initRange = quickDateRange('YTD');
  const [dateFrom, setDateFrom] = useState(initRange.from);
  const [dateTo, setDateTo] = useState(initRange.to);
  const [preset, setPreset] = useState<'THIS_MONTH' | 'LAST_MONTH' | 'THIS_QUARTER' | 'YTD' | ''>('YTD');
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState({ dateFrom: initRange.from, dateTo: initRange.to, search: '' });
  const [drillUnitKey, setDrillUnitKey] = useState<string | null>(null);
  const [report, setReport] = useState<ProfitReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadReqSeqRef = useRef(0);

  const load = useCallback(async () => {
    const reqSeq = ++loadReqSeqRef.current;
    setLoading(true); setError(null);
    try {
      const res = await client.queryProfitReport({ dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, search: applied.search, drillUnitKey });
      if (reqSeq === loadReqSeqRef.current) setReport(res);
    } catch (err) {
      if (reqSeq !== loadReqSeqRef.current) return;
      if (err instanceof FinanceHttpError) {
        if (err.kind === 'aborted') return;
        if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; }
        setError(err.message);
      } else setError('加载经营利润表失败');
    } finally { if (reqSeq === loadReqSeqRef.current) setLoading(false); }
  }, [client, applied, drillUnitKey, onAccessFailure]);
  useEffect(() => { void load(); }, [load]);

  const applyPreset = (next: 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_QUARTER' | 'YTD') => {
    const r = quickDateRange(next);
    setPreset(next); setDateFrom(r.from); setDateTo(r.to); setApplied(prev => ({ ...prev, dateFrom: r.from, dateTo: r.to }));
  };
  const exportReport = async () => {
    if (!report) return;
    const rows: string[][] = [['营业厅/部门', '销售净额', '货品成本', '参考毛利', '毛利率', '门店支出', '门店利润', '净利率'], ...report.rows.map(r => [r.unitName, r.netSales, r.refCost, r.grossProfit, r.grossMarginPct ?? '—', r.operatingExpense, r.netContribution, r.netMarginPct ?? '—'])];
    if (Number(report.otherIncomeTotal) !== 0) rows.push(['其他经营收入（利息 / 租金）', '—', '—', '—', '—', '—', report.otherIncomeTotal, '—']);
    rows.push(['全公司合计', report.summary.netSales, report.summary.refCost, report.summary.grossProfit, report.summary.grossMarginPct ?? '—', report.summary.operatingExpense, report.summary.netProfit, report.summary.netMarginPct ?? '—']);
    await downloadFinanceWorkbook(createWorkbook, rows, '经营利润表', `经营利润表_${applied.dateFrom || '期初'}_${applied.dateTo || todayIso()}.xlsx`);
  };
  const exportDrill = async () => {
    if (!report?.drilldown) return;
    await downloadFinanceWorkbook(createWorkbook, [['日期', '单据编号', '项目', '用途说明', '金额'], ...report.drilldown.items.map(i => [i.businessDate, i.number, i.categoryName, i.purpose ?? '', i.amount])], report.drilldown.unitName, `${report.drilldown.unitName}_明细_${todayIso()}.xlsx`);
  };

  const coveragePct = report && report.summary.totalSalesLines > 0 ? ((report.summary.pricedSalesLines / report.summary.totalSalesLines) * 100).toFixed(1) : null;
  const netProfitNum = Number(report?.summary.netProfit ?? 0);
  const netMarginPct = report?.summary.netMarginPct ?? null;

  return (
    <section className="tc-list fin-page">
      <div className="fin-head"><h1>经营利润表</h1><div className="fin-actions"><button type="button" className="btn fin-ghost-btn" disabled={!report} onClick={() => void exportReport()}>导出 Excel</button></div></div>
      <div className="fin-filters">
        <FinanceDateInput label="开始日期" value={dateFrom} onChange={v => { setDateFrom(v); setPreset(''); }} width={130} />
        <FinanceDateInput label="结束日期" value={dateTo} onChange={v => { setDateTo(v); setPreset(''); }} width={130} />
        <div className="fin-seg">{([['THIS_MONTH', '本月'], ['LAST_MONTH', '上月'], ['THIS_QUARTER', '本季'], ['YTD', '今年以来']] as const).map(([k, label]) => <button key={k} type="button" className={`fin-seg-btn ${preset === k ? 'active' : ''}`} onClick={() => applyPreset(k)}>{label}</button>)}</div>
        <input className="fin-input fin-search-input" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') setApplied({ dateFrom, dateTo, search }); }} placeholder="搜索营业厅、总仓或总部公摊…" aria-label="搜索营业厅或部门" />
        <div className="fin-filter-actions">
          <button type="button" className="btn primary" onClick={() => setApplied({ dateFrom, dateTo, search })}>查询</button>
          <button type="button" className="btn" onClick={() => { const r = quickDateRange('YTD'); setDateFrom(r.from); setDateTo(r.to); setPreset('YTD'); setSearch(''); setApplied({ dateFrom: r.from, dateTo: r.to, search: '' }); }}>重置</button>
        </div>
      </div>
      {report && (
        <div className="fin-kpi-strip cols-5">
          <div className="fin-kpi-cell"><span className="fin-kpi-label">销售净额</span><span className="fin-kpi-val">¥{formatMoney(report.summary.netSales)}</span><span className="fin-kpi-sub">已审销货单净额</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">参考毛利</span><span className="fin-kpi-val">¥{formatMoney(report.summary.grossProfit)}</span><span className="fin-kpi-sub">{report.summary.grossMarginPct ? `毛利率 ${report.summary.grossMarginPct}` : '按标准进价估算'}</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">总支出</span><span className={`fin-kpi-val ${toMinorBig(report.summary.operatingExpense) < 0n ? 'pos' : toMinorBig(report.summary.operatingExpense) > 0n ? 'neg' : ''}`}>{toMinorBig(report.summary.operatingExpense) === 0n ? '¥0.00' : formatYuanExact(negateDecimal(report.summary.operatingExpense), true)}</span><span className="fin-kpi-sub">已排除设为不计利润的费用项</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">其他经营收入</span><span className={`fin-kpi-val ${toMinorBig(report.otherIncomeTotal) >= 0n ? 'pos' : 'neg'}`}>{formatYuanExact(report.otherIncomeTotal, true)}</span><span className="fin-kpi-sub">公司级利息、租金收入</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">参考经营净利</span><span className={`fin-kpi-val ${toMinorBig(report.summary.netProfit) >= 0n ? 'pos' : 'neg'}`}>{formatYuanExact(report.summary.netProfit, true)}</span><span className="fin-kpi-sub">{netMarginPct ? `净利率 ${netMarginPct}` : '按单据日期实时计算'}</span></div>
        </div>
      )}
      <div className="fin-query-note"><span>货品成本按商品标准进价估算{coveragePct ? <>（覆盖 <strong>{coveragePct}%</strong>）</> : ''}，已排除贷款与存单本金及设为「不计利润」的费用项；点击蓝色「门店支出」或绿色「其他经营收入」可穿透查看底层单据明细。</span></div>
      {error && <div className="fin-impact-bar error">{error}</div>}
      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead><tr><th style={{ width: 220 }}>营业厅 / 部门</th><th className="fin-num">销售净额</th><th className="fin-num">货品成本</th><th className="fin-num">参考毛利</th><th className="fin-num" style={{ width: 86 }}>毛利率</th><th className="fin-num">门店支出</th><th className="fin-num">门店利润</th><th className="fin-num" style={{ width: 86 }}>净利率</th></tr></thead>
          <tbody>
            {loading && !report ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>正在计算经营利润…</td></tr>
              : !report || (report.rows.length === 0 && Number(report.otherIncomeTotal) === 0) ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>本期暂无销售与费用数据</td></tr>
              : <>
                {report.rows.map(row => {
                  const contrib = Number(row.netContribution), exp = Number(row.operatingExpense);
                  const hasSalesNoExpense = row.scopeKind === 'HALL' && row.salesCount > 0 && row.totalExpenseLines === 0;
                  return (
                    <tr key={row.unitKey} className={drillUnitKey === row.unitKey ? 'fin-selected-row' : ''}>
                      <td><strong>{row.unitName}</strong>{!row.enabled && <span className="fin-tag sm gray" style={{ marginLeft: 6 }}>已撤柜</span>}</td>
                      <td className="fin-num">{Number(row.netSales) !== 0 ? `¥${formatMoney(row.netSales)}` : <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">{row.missingCostLines > 0 && <span className="fin-cell-badge warn" title={`本期有 ${row.missingCostLines} 笔销售商品未设置标准进价，货品成本偏低`}>缺价{row.missingCostLines}笔</span>}{Number(row.refCost) !== 0 || row.missingCostLines > 0 ? `¥${formatMoney(row.refCost)}` : <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">{Number(row.netSales) !== 0 || Number(row.grossProfit) !== 0 ? `¥${formatMoney(row.grossProfit)}` : <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">{row.grossMarginPct ?? <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">{exp !== 0 || row.expenseLines > 0 ? <button type="button" className="fin-link-btn" onClick={() => setDrillUnitKey(row.unitKey)}>¥{formatMoney(row.operatingExpense)}</button> : <span className="fin-muted">—</span>}</td>
                      <td className={`fin-num ${hasSalesNoExpense ? 'fin-muted' : toMinorBig(row.netContribution) >= 0n ? 'fin-pos' : 'fin-neg'}`}>{hasSalesNoExpense && <span className="fin-cell-badge gray" title="本期暂无该门店支出记录，利润暂等于毛利">未录支出</span>}{formatYuanExact(row.netContribution, true)}</td>
                      <td className={`fin-num ${!row.netMarginPct ? 'fin-muted' : hasSalesNoExpense ? 'fin-muted' : toMinorBig(row.netContribution) >= 0n ? 'fin-pos' : 'fin-neg'}`}>{row.netMarginPct ?? '—'}</td>
                    </tr>
                  );
                })}
                {toMinorBig(report.otherIncomeTotal) !== 0n && (
                  <tr className={drillUnitKey === 'OTHER_INCOME' ? 'fin-selected-row' : 'fin-opening-row'}>
                    <td><strong>其他经营收入（利息 / 租金）</strong></td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td><td className="fin-num fin-muted">—</td>
                    <td className="fin-num"><button type="button" className="fin-link-btn" style={{ color: 'var(--ca-success)', fontWeight: 600 }} onClick={() => setDrillUnitKey('OTHER_INCOME')}>{formatYuanExact(report.otherIncomeTotal, true)}</button></td>
                    <td className="fin-num fin-muted">—</td>
                  </tr>
                )}
                <tr className="fin-total-row">
                  <td>全公司合计</td><td className="fin-num">¥{formatMoney(report.summary.netSales)}</td><td className="fin-num">¥{formatMoney(report.summary.refCost)}</td><td className="fin-num">¥{formatMoney(report.summary.grossProfit)}</td><td className="fin-num">{report.summary.grossMarginPct ?? '—'}</td><td className="fin-num">¥{formatMoney(report.summary.operatingExpense)}</td>
                  <td className={`fin-num ${toMinorBig(report.summary.netProfit) >= 0n ? 'fin-pos' : 'fin-neg'}`}>{formatYuanExact(report.summary.netProfit, true)}</td>
                  <td className={`fin-num ${!netMarginPct ? 'fin-muted' : toMinorBig(report.summary.netProfit) >= 0n ? 'fin-pos' : 'fin-neg'}`}>{netMarginPct ?? '—'}</td>
                </tr>
              </>}
          </tbody>
        </table>
      </div>
      {report && (
        <div className="fin-foot">
          <div className="fin-totals"><span>销售净额 <strong>¥{formatMoney(report.summary.netSales)}</strong></span><span>货品成本 <strong>¥{formatMoney(report.summary.refCost)}</strong></span><span>参考毛利 <strong>¥{formatMoney(report.summary.grossProfit)}</strong>{report.summary.grossMarginPct ? `（${report.summary.grossMarginPct}）` : ''}</span><span>总支出 <strong>¥{formatMoney(report.summary.operatingExpense)}</strong></span><span>参考经营净利 <strong className={toMinorBig(report.summary.netProfit) >= 0n ? 'fin-pos' : 'fin-neg'}>{formatYuanExact(report.summary.netProfit, true)}</strong>{netMarginPct ? `（${netMarginPct}）` : ''}</span></div>
          <span className="fin-muted">按单据日期实时计算</span>
        </div>
      )}
      {drillUnitKey && report?.drilldown && (
        <div className="fin-drawer-backdrop" onClick={() => setDrillUnitKey(null)}>
          <div className="fin-drawer" onClick={e => e.stopPropagation()}>
            <div className="fin-drawer-head"><h2>{report.drilldown.unitName} · 明细 <span className="fin-tag blue">¥{formatMoney(report.drilldown.totalAmount)}</span></h2><div className="fin-actions"><button type="button" className="btn" onClick={() => void exportDrill()}>导出明细</button><button type="button" className="btn" onClick={() => setDrillUnitKey(null)}>✕</button></div></div>
            <div className="fin-drawer-body">
              {report.drilldown.unitKey !== 'OTHER_INCOME' && <div className="fin-info-strip"><span>人工工资社保 <strong>¥{formatMoney(report.drilldown.groupSummary.staffPayroll)}</strong></span><span>房租扣点物业水电 <strong>¥{formatMoney(report.drilldown.groupSummary.rentUtility)}</strong></span><span>其他经营费用 <strong>¥{formatMoney(report.drilldown.groupSummary.otherExpense)}</strong></span></div>}
              <div className="fin-table-wrap" style={{ border: '1px solid var(--ca-line)', borderRadius: 4 }}>
                <table className="fin-table">
                  <thead><tr><th>日期</th><th>单据编号</th><th>项目</th><th>用途说明</th><th className="fin-num">金额</th></tr></thead>
                  <tbody>{report.drilldown.items.map((item, idx) => <tr key={`${item.documentId}-${idx}`}><td>{item.businessDate}</td><td><button type="button" className="fin-link-btn" onClick={() => onNavigate(`finance/bookkeeping/doc/${encodeURIComponent(item.documentId)}`)}>{item.number}</button></td><td>{item.categoryName}</td><td className="fin-wrap fin-muted">{item.purpose ?? '—'}</td><td className={`fin-num ${toMinorBig(item.amount) < 0n ? 'fin-neg' : ''}`}>{formatYuanExact(item.amount)}</td></tr>)}</tbody>
                </table>
              </div>
              {report.drilldown.truncated && <div className="fin-muted" style={{ fontSize: 12 }}>仅展示最近 500 条明细，请缩小日期区间查看全部。</div>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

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
  const map = readPendingDebtKeys();
  const existing = map.get(sig);
  if (existing) return existing;
  const created = newRequestKey(); map.set(sig, created); writePendingDebtKeys(map); return created;
}
function clearPendingDebtKey(sig: string): void { const map = readPendingDebtKeys(); if (map.delete(sig)) writePendingDebtKeys(map); }

interface SelectedPartyTarget { readonly partyKind: FinancePartyKind; readonly partyId: string; readonly code: string; readonly name: string; readonly isRetail?: boolean | undefined; }

/* 2. 往来对账表（汇总 + 单选搜索直达 8 列务实 T+ 全屏明细账 + 后端分页 + 隐藏现结） */
export function FinanceReconciliationPage(props: FinanceReportCommonProps) {
  const { client, createWorkbook, newRequestKey, canViewPurchase = false, onAccessFailure, onNavigate, notify } = props;
  const [partyKind, setPartyKind] = useState<FinancePartyKind | 'ALL'>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [summarySearch, setSummarySearch] = useState('');
  const [onlyNonZero, setOnlyNonZero] = useState(true);
  const [applied, setApplied] = useState({ dateFrom: '', dateTo: '', search: '' });

  const [report, setReport] = useState<PartyReconciliationReport | null>(null);
  const [refs, setRefs] = useState<FinanceReferencesResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedParty, setSelectedParty] = useState<SelectedPartyTarget | null>(null);
  const selectedPartyRef = useRef<SelectedPartyTarget | null>(null);
  const [hideCashSettled, setHideCashSettled] = useState(false);
  const [stmtPage, setStmtPage] = useState(1);
  const [stmtPageSize, setStmtPageSize] = useState<50 | 100 | 200>(200);
  const [statement, setStatement] = useState<PartyStatementReport | null>(null);
  const [stmtLoading, setStmtLoading] = useState(false);
  const stmtReqSeqRef = useRef(0), loadReqSeqRef = useRef(0);
  const lastStmtQueryRef = useRef<{ dateFrom: string; dateTo: string; hideCashSettled: boolean; page: number; pageSize: 50 | 100 | 200 } | null>(null);

  const [debtListOpen, setDebtListOpen] = useState(false);
  const [debtRecords, setDebtRecords] = useState<readonly FinanceDocumentListItem[]>([]);
  const [debtPage, setDebtPage] = useState(1);
  const [debtTotal, setDebtTotal] = useState(0);
  const [debtSearch, setDebtSearch] = useState('');
  const [debtAppliedSearch, setDebtAppliedSearch] = useState('');
  const [debtListLoading, setDebtListLoading] = useState(false);
  const debtListReqSeqRef = useRef(0);
  const [debtModalOpen, setDebtModalOpen] = useState(false);
  const [debtEditing, setDebtEditing] = useState<{ id: string; version: number; number: string; origPartyKey: string; origSignedDelta: number } | null>(null);
  const [debtPartyKey, setDebtPartyKey] = useState('');
  const [debtDate, setDebtDate] = useState(todayIso);
  const [debtDirection, setDebtDirection] = useState<FinanceAdjustDirection>('RECEIVABLE_UP');
  const [debtAmount, setDebtAmount] = useState('');
  const [debtNote, setDebtNote] = useState('');
  const [debtBusy, setDebtBusy] = useState(false);
  const [uncertainDebt, setUncertainDebt] = useState(false);
  const activeDebtSlotRef = useRef<string | null>(null);

  const handleErr = useCallback((err: unknown) => {
    if (err instanceof FinanceHttpError) {
      if (err.kind === 'aborted') return;
      if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; }
      setError(err.message);
    } else setError('加载往来对账失败');
  }, [onAccessFailure]);

  const load = useCallback(async () => {
    const reqSeq = ++loadReqSeqRef.current;
    setLoading(true); setError(null);
    try {
      const [rep, rf] = await Promise.all([
        client.queryPartyReconciliation({ partyKind, search: applied.search, dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, onlyNonZero }),
        client.readReferences(),
      ]);
      if (reqSeq !== loadReqSeqRef.current) return;
      setReport(rep); setRefs(rf);
    } catch (err) { if (reqSeq === loadReqSeqRef.current) handleErr(err); }
    finally { if (reqSeq === loadReqSeqRef.current) setLoading(false); }
  }, [client, partyKind, applied, onlyNonZero, handleErr]);
  const latestLoadRef = useRef(load);
  latestLoadRef.current = load;
  useEffect(() => { void load(); }, [load]);

  const loadStatement = useCallback(async (target: SelectedPartyTarget, opts?: { dateFrom?: string; dateTo?: string; hideCashSettled?: boolean; page?: number; pageSize?: 50 | 100 | 200 }) => {
    const reqSeq = ++stmtReqSeqRef.current;
    const reqDateFrom = opts?.dateFrom ?? lastStmtQueryRef.current?.dateFrom ?? applied.dateFrom;
    const reqDateTo = opts?.dateTo ?? lastStmtQueryRef.current?.dateTo ?? applied.dateTo;
    const reqHide = opts?.hideCashSettled ?? lastStmtQueryRef.current?.hideCashSettled ?? hideCashSettled;
    const reqPage = opts?.page ?? stmtPage, reqPageSize = opts?.pageSize ?? stmtPageSize;
    lastStmtQueryRef.current = { dateFrom: reqDateFrom, dateTo: reqDateTo, hideCashSettled: reqHide, page: reqPage, pageSize: reqPageSize };
    const isCurrent = () => selectedPartyRef.current?.partyKind === target.partyKind && selectedPartyRef.current?.partyId === target.partyId;
    setStmtLoading(true); setError(null);
    try {
      const res = await client.queryPartyStatement({
        partyKind: target.partyKind, partyId: target.partyId,
        dateFrom: reqDateFrom || null, dateTo: reqDateTo || null,
        hideCashSettled: reqHide, page: reqPage, pageSize: reqPageSize,
      });
      if (reqSeq === stmtReqSeqRef.current && isCurrent()) {
        setStatement(res);
        setStmtPage(res.page ?? reqPage);
        setStmtPageSize((res.pageSize ?? reqPageSize) as 50 | 100 | 200);
        setHideCashSettled(reqHide);
        setApplied(prev => (prev.dateFrom === reqDateFrom && prev.dateTo === reqDateTo ? prev : { ...prev, dateFrom: reqDateFrom, dateTo: reqDateTo }));
      }
    } catch (err) {
      if (reqSeq === stmtReqSeqRef.current && isCurrent()) {
        lastStmtQueryRef.current = { dateFrom: applied.dateFrom, dateTo: applied.dateTo, hideCashSettled, page: stmtPage, pageSize: stmtPageSize };
        handleErr(err);
      }
    }
    finally { if (reqSeq === stmtReqSeqRef.current) setStmtLoading(false); }
  }, [client, applied.dateFrom, applied.dateTo, hideCashSettled, stmtPage, stmtPageSize, handleErr]);
  const latestLoadStatementRef = useRef(loadStatement);
  latestLoadStatementRef.current = loadStatement;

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
      return { value: `${p.kind}:${p.id}`, label: p.name, searchText: `${p.code} ${p.name}`, badge: p.isRetail ? '零售' : PARTY_KIND_LABELS[p.kind], badgeTone: p.isRetail ? 'neutral' : p.kind === 'SUPPLIER' ? 'warn' : 'info', meta: p.isRetail && (p.txCount ?? 0) > 0 ? `${p.txCount} 笔 · ${bal.shortText}` : bal.shortText, metaTone: bal.tone === 'payable' ? 'ap' : bal.tone === 'receivable' ? 'ar' : 'muted', group: p.isRetail ? '零售客户（单量较大，默认隐藏当场现结单）' : undefined, muted: Boolean(p.isRetail) };
    });
  }, [refs, partyKind]);

  const allPartyModalOptions = useMemo<readonly FinanceSelectOption[]>(() => (refs?.parties ?? []).filter(p => p.enabled || `${p.kind}:${p.id}` === debtEditing?.origPartyKey).map(p => {
    const bal = formatSignedBalance(p.netReceivable);
    return { value: `${p.kind}:${p.id}`, label: `${p.code} · ${p.name}${p.enabled ? '' : '（已停用）'}`, searchText: `${p.code} ${p.name}`, badge: PARTY_KIND_LABELS[p.kind], badgeTone: p.kind === 'SUPPLIER' ? 'warn' : 'info', meta: bal.shortText, metaTone: bal.tone === 'payable' ? 'ap' : bal.tone === 'receivable' ? 'ar' : 'muted', muted: !p.enabled };
  }), [refs, debtEditing?.origPartyKey]);

  const handleSelectPartyKey = (key: string) => {
    if (!key) {
      if (selectedPartyRef.current) exitPartyLedger();
      else { setSummarySearch(''); setApplied(prev => (prev.search ? { ...prev, search: '' } : prev)); }
      return;
    }
    const [pk, pid] = key.split(':'), found = refs?.parties.find(p => p.kind === pk && p.id === pid);
    if (found) openPartyLedger({ partyKind: found.kind, partyId: found.id, code: found.code, name: found.name, isRetail: found.isRetail });
  };

  const loadDebtList = useCallback(async (opts?: { page?: number; search?: string }) => {
    const reqSeq = ++debtListReqSeqRef.current;
    const reqPage = opts?.page ?? debtPage;
    const reqSearch = opts?.search ?? debtAppliedSearch;
    setDebtListLoading(true);
    try {
      const res = await client.listDocuments({ docKind: 'PARTY_ADJUST', status: 'ALL', search: reqSearch, page: reqPage, pageSize: 50 });
      if (reqSeq !== debtListReqSeqRef.current) return;
      setDebtRecords(res.items);
      setDebtTotal(res.total);
      setDebtPage(res.page);
      setDebtAppliedSearch(reqSearch);
    } catch (err) {
      if (reqSeq === debtListReqSeqRef.current) handleErr(err);
    } finally {
      if (reqSeq === debtListReqSeqRef.current) setDebtListLoading(false);
    }
  }, [client, debtPage, debtAppliedSearch, handleErr]);

  const openDebtModal = (preset?: { kind: FinancePartyKind; id: string } | null) => {
    setDebtEditing(null); setDebtPartyKey(preset ? `${preset.kind}:${preset.id}` : '');
    setDebtDirection(preset?.kind === 'SUPPLIER' ? 'PAYABLE_UP' : 'RECEIVABLE_UP');
    setDebtDate(todayIso()); setDebtAmount(''); setDebtNote(''); setDebtModalOpen(true);
  };
  const openEditDebt = async (docId: string) => {
    try {
      const d = await client.getDocumentDetail(docId);
      const origPartyKey = d.partyKind && d.partyId ? `${d.partyKind}:${d.partyId}` : '', origDir = d.adjustDirection ?? 'RECEIVABLE_UP', origAmt = Number(d.totalAmount);
      const origSignedDelta = d.status === 'APPROVED' && Number.isFinite(origAmt) ? ((origDir === 'RECEIVABLE_UP' || origDir === 'PAYABLE_DOWN') ? origAmt : -origAmt) : 0;
      setDebtEditing({ id: d.id, version: d.version, number: d.number, origPartyKey, origSignedDelta });
      setDebtPartyKey(origPartyKey); setDebtDirection(origDir); setDebtDate(d.businessDate); setDebtAmount(d.totalAmount); setDebtNote(d.note ?? ''); setDebtModalOpen(true);
    } catch (err) { handleErr(err); }
  };

  const submitDebt = async () => {
    if (debtBusy) return;
    if (!debtPartyKey.includes(':')) { setError('请选择往来单位'); return; }
    const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(debtAmount.trim());
    if (!m) { setError('欠款金额格式无效（最多保留两位小数）'); return; }
    const amtMinor = (m[1] ? -1n : 1n) * (BigInt(m[2]!) * 100n + BigInt((m[3] ?? '').padEnd(2, '0')));
    if (amtMinor <= 0n) { setError('欠款金额必须大于 0'); return; }
    const formattedAmt = `${amtMinor / 100n}.${String(amtMinor % 100n).padStart(2, '0')}`;
    const [pk, pid] = debtPartyKey.split(':');
    const debtSlot = `${debtEditing ? `edit:${debtEditing.id}:${debtEditing.version}` : 'create'}|${pk}:${pid}|${debtDirection}|${debtDate}|${formattedAmt}|${debtNote.trim()}`;
    activeDebtSlotRef.current = debtSlot;
    const requestKey = getOrCreatePendingDebtKey(debtSlot, newRequestKey);
    setDebtBusy(true); setError(null);
    try {
      const res = await client.executeDocumentCommand({
        action: 'SAVE_AND_APPROVE', requestKey, id: debtEditing?.id ?? null, expectedVersion: debtEditing?.version ?? null,
        values: { docKind: 'PARTY_ADJUST', businessDate: debtDate, partyKind: pk as FinancePartyKind, partyId: pid!, adjustDirection: debtDirection, scopeKind: null, hallId: null, fromAccountId: null, toAccountId: null, totalAmount: formattedAmt, discountAmount: '0.00', note: debtNote.trim() || null, lines: [], settlements: [] },
      });
      clearPendingDebtKey(debtSlot); activeDebtSlotRef.current = null; setUncertainDebt(false);
      notify(`已保存欠账单 ${res.number}`);
      const stmtSeqAtCommit = stmtReqSeqRef.current, partyAtCommit = selectedPartyRef.current;
      setDebtModalOpen(false);
      await latestLoadRef.current();
      if (partyAtCommit && stmtReqSeqRef.current === stmtSeqAtCommit && selectedPartyRef.current?.partyKind === partyAtCommit.partyKind && selectedPartyRef.current?.partyId === partyAtCommit.partyId) {
        await latestLoadStatementRef.current(partyAtCommit, lastStmtQueryRef.current ?? undefined);
      }
      if (debtListOpen) await loadDebtList();
    } catch (err) {
      const isClientReject = err instanceof FinanceHttpError && err.code !== 'IDEMPOTENCY_CONFLICT' && ['invalid', 'conflict', 'not-found', 'unauthenticated', 'forbidden'].includes(err.kind);
      if (isClientReject) { clearPendingDebtKey(debtSlot); activeDebtSlotRef.current = null; setUncertainDebt(false); } else setUncertainDebt(true);
      handleErr(err);
    } finally { setDebtBusy(false); }
  };

  const deleteDebt = async () => {
    if (!debtEditing || debtBusy) return;
    setDebtBusy(true);
    try {
      await client.executeDocumentCommand({ action: 'VOID', requestKey: newRequestKey(), id: debtEditing.id, expectedVersion: debtEditing.version });
      notify(`已删除欠账单 ${debtEditing.number}`);
      const stmtSeqAtCommit = stmtReqSeqRef.current, partyAtCommit = selectedPartyRef.current;
      setDebtModalOpen(false);
      await latestLoadRef.current();
      if (partyAtCommit && stmtReqSeqRef.current === stmtSeqAtCommit && selectedPartyRef.current?.partyKind === partyAtCommit.partyKind && selectedPartyRef.current?.partyId === partyAtCommit.partyId) {
        await latestLoadStatementRef.current(partyAtCommit, lastStmtQueryRef.current ?? undefined);
      }
      if (debtListOpen) await loadDebtList();
    } catch (err) { handleErr(err); }
    finally { setDebtBusy(false); }
  };

  const exportSummary = async () => {
    if (!report) return;
    await downloadFinanceWorkbook(createWorkbook, [['类型', '编码', '往来单位', '期初结余', '本期变动', '当前结余'], ...report.rows.map(r => [PARTY_KIND_LABELS[r.partyKind], r.code, r.name, formatSignedBalance(r.openingNetReceivable).text, r.periodNetDelta, formatSignedBalance(r.closingNetReceivable).text])], '往来对账汇总', `往来对账汇总_${todayIso()}.xlsx`);
  };
  const exportStatement = async () => {
    if (!selectedParty) return;
    try {
      const full = await client.queryPartyStatement({ partyKind: selectedParty.partyKind, partyId: selectedParty.partyId, dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, hideCashSettled, page: 1, pageSize: 0 });
      const isSup = full.partyKind === 'SUPPLIER', openStr = isSup ? negateDecimal(full.openingNetReceivable) : full.openingNetReceivable;
      const rows: string[][] = [
        ['序号', '日期', '单据类型', '单据编号', '备注/归属', isSup ? '应付' : '应收', isSup ? '已付' : '已收', '抹零', '余额'],
        ['—', applied.dateFrom || '期初', '期初余额', '', '期初余额结转', '', '', '', openStr],
        ...full.entries.map((e, i) => [String(i + 1), e.businessDate, STATEMENT_LABELS[e.sourceKind], e.number, e.summary, isZeroDecimal(e.dueDelta) ? '' : (e.dueDelta ?? ''), isZeroDecimal(e.paidDelta) ? '' : (e.paidDelta ?? ''), isZeroDecimal(e.discountAmount) ? '' : e.discountAmount, isSup ? negateDecimal(e.runningNetReceivable) : e.runningNetReceivable]),
      ];
      await downloadFinanceWorkbook(createWorkbook, rows, `${full.partyName}${isSup ? '应付明细账' : '应收明细账'}`, `${full.partyName}_${isSup ? '应付明细账' : '应收明细账'}_${todayIso()}.xlsx`);
    } catch (err) { handleErr(err); }
  };

  const debtPartyObj = refs?.parties.find(p => `${p.kind}:${p.id}` === debtPartyKey), debtAmtNum = Number(debtAmount.trim());
  const debtPreviewAfter = (() => {
    if (!debtPartyObj || !Number.isFinite(debtAmtNum) || debtAmtNum <= 0) return null;
    const prevContribution = debtEditing && debtEditing.origPartyKey === debtPartyKey ? debtEditing.origSignedDelta : 0;
    const delta = (debtDirection === 'RECEIVABLE_UP' || debtDirection === 'PAYABLE_DOWN') ? debtAmtNum : -debtAmtNum;
    return formatSignedBalance((Number(debtPartyObj.netReceivable) - prevContribution + delta).toFixed(2)).text;
  })();

  const partyKindOptions: readonly FinanceSelectOption[] = [{ value: 'SUPPLIER', label: '供应商' }, { value: 'CUSTOMER', label: '客户' }];
  const totalReceivableAllText = report ? formatExactMoney(toMinorBig(report.summary.totalCustomerReceivable) + toMinorBig(report.summary.totalSupplierReceivable)) : '0.00';

  const renderLedgerView = () => {
    if (!selectedParty) return null;
    const isSup = selectedParty.partyKind === 'SUPPLIER';
    const openMinor = statement ? (isSup ? -toMinorBig(statement.openingNetReceivable) : toMinorBig(statement.openingNetReceivable)) : 0n;
    const closeMinor = statement ? (isSup ? -toMinorBig(statement.closingNetReceivable) : toMinorBig(statement.closingNetReceivable)) : 0n;
    const dueTotal = toMinorBig(statement?.periodDueTotal), paidTotal = toMinorBig(statement?.periodPaidTotal), discTotal = toMinorBig(statement?.periodDiscountTotal);
    const totalEntries = statement?.totalEntries ?? statement?.entries.length ?? 0;
    const closeTag = statement ? formatSignedBalance(statement.closingNetReceivable) : null;
    const displayedPage = statement?.page ?? 1, displayedPageSize = (statement?.pageSize ?? stmtPageSize) as 50 | 100 | 200;
    const rowOffset = (displayedPage - 1) * displayedPageSize;
    const renderBalCell = (val: bigint) => (
      <td className={`fin-num ${val < 0n ? 'fin-neg' : ''}`}>
        {val < 0n && <span className={`fin-dir-pill ${isSup ? 'recv' : 'owe'}`}>{isSup ? '对方欠我' : '我欠对方'}</span>}
        {formatExactMoney(val)}
      </td>
    );

    return (
      <>
        <div className="fin-head">
          <div className="fin-head-left">
            <h1>{isSup ? '应付明细账' : '应收明细账'}</h1>
            <div className="fin-party-meta">
              <span className={`fin-tag ${isSup ? 'amber' : 'blue'}`}>{PARTY_KIND_LABELS[selectedParty.partyKind]}</span>
              <strong>{selectedParty.name}（{selectedParty.code}）</strong>
              {closeTag && <span>期末 <strong className={closeTag.tone === 'payable' ? 'fin-neg' : closeTag.tone === 'receivable' ? 'fin-blue' : 'fin-muted'}>{closeTag.text}</strong></span>}
            </div>
          </div>
          <div className="fin-actions">
            <button type="button" className="btn fin-ghost-btn" disabled={!statement} onClick={() => void exportStatement()}>导出明细</button>
            <button type="button" className="btn" onClick={exitPartyLedger}>← 返回全部汇总</button>
            <button type="button" className="btn primary" onClick={() => openDebtModal({ kind: selectedParty.partyKind, id: selectedParty.partyId })}>+ 登记欠账</button>
          </div>
        </div>
        <div className="fin-filters">
          <FinanceSingleSelect options={partyOptions} value={`${selectedParty.partyKind}:${selectedParty.partyId}`} onChange={handleSelectPartyKey} allLabel="全部往来单位" allRowLabel="全部往来单位（返回汇总）" searchPlaceholder="切换其他往来单位…" toolbarHint={`共 ${partyOptions.length} 户（点选切换明细，点 × 返回汇总）`} width={360} popupMinWidth={440} ariaLabel="切换往来单位" />
          <FinanceDateInput label="开始日期" value={dateFrom} onChange={setDateFrom} width={130} />
          <FinanceDateInput label="结束日期" value={dateTo} onChange={setDateTo} width={130} />
          <label className="fin-check-label"><input type="checkbox" disabled={stmtLoading} checked={hideCashSettled} onChange={e => { void loadStatement(selectedParty, { hideCashSettled: e.target.checked, page: 1 }); }} />隐藏当场现结单</label>
          <div className="fin-filter-actions">
            <button type="button" className="btn primary" onClick={() => { void loadStatement(selectedParty, { dateFrom, dateTo, page: 1 }); }}>查询</button>
            <button type="button" className="btn" onClick={() => { setDateFrom(''); setDateTo(''); void loadStatement(selectedParty, { dateFrom: '', dateTo: '', page: 1 }); }}>重置</button>
          </div>
        </div>
        <div className="fin-query-note"><span>{isSup ? '红字表示退货或退款；有抹零的付款同行注明「另抹零」确保每行算式严丝合缝；蓝色单号可穿透查看原单。' : '正数余额为对方欠我，负数自动标「我欠对方」防看反；勾选「隐藏当场现结单」可过滤零售大户现结流水。'}</span></div>
        {error && <div className="fin-impact-bar error">{error}</div>}
        <div className="fin-table-wrap">
          <table className="fin-table tplus-grid">
            <thead><tr><th className="fin-center" style={{ width: 54 }}>序号</th><th style={{ width: 104 }}>日期</th><th style={{ width: 92 }}>单据类型</th><th style={{ width: 162 }}>单据编号</th><th>备注 / 归属</th><th className="fin-num" style={{ width: 128 }}>{isSup ? '应付' : '应收'}</th><th className="fin-num" style={{ width: 184 }}>{isSup ? '已付' : '已收'}</th><th className="fin-num" style={{ width: 172 }}>余额</th></tr></thead>
            <tbody>
              {stmtLoading && !statement ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>正在加载对账明细…</td></tr>
                : !statement ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>对账明细加载失败，请重试</td></tr>
                : <>
                  {displayedPage === 1 && <tr className="fin-opening-row"><td className="fin-center fin-muted">—</td><td>{applied.dateFrom || '期初'}</td><td>期初余额</td><td /><td>期初余额结转</td><td className="fin-num" /><td className="fin-num" />{renderBalCell(openMinor)}</tr>}
                  {statement.entries.length === 0 ? <tr><td colSpan={8} className="fin-muted fin-center" style={{ padding: 28 }}>本期暂无符合条件的往来明细</td></tr>
                    : statement.entries.map((entry, idx) => {
                      const dueMinor = toMinorBig(entry.dueDelta), paidMinor = toMinorBig(entry.paidDelta), discMinor = toMinorBig(entry.discountAmount);
                      const balMinor = isSup ? -toMinorBig(entry.runningNetReceivable) : toMinorBig(entry.runningNetReceivable);
                      const canOpen = Boolean(entry.documentId && entry.hasDetailPage !== false);
                      return (
                        <tr key={`${entry.businessDate}-${entry.number}-${idx}`}>
                          <td className="fin-center fin-muted">{rowOffset + idx + 1}</td>
                          <td>{entry.businessDate}</td>
                          <td>{STATEMENT_LABELS[entry.sourceKind]}</td>
                          <td>
                            {canOpen && entry.sourceKind === 'PARTY_ADJUST' ? <button type="button" className="fin-link-btn" onClick={() => void openEditDebt(entry.documentId!)}>{entry.number}</button>
                              : canOpen && ['PAYMENT', 'RECEIPT', 'EXPENSE'].includes(entry.sourceKind) ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`finance/bookkeeping/doc/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button>
                              : canOpen && entry.sourceKind === 'SALES' ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`sales/view/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button>
                              : canViewPurchase && canOpen && entry.sourceKind === 'PURCHASE' ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`purchase/view/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button>
                              : <span className="fin-muted">{entry.number}</span>}
                          </td>
                          <td className="fin-wrap fin-muted">{entry.summary}</td>
                          <td className={`fin-num ${dueMinor < 0n ? 'fin-neg' : ''}`}>{dueMinor !== 0n ? formatExactMoney(dueMinor) : ''}</td>
                          <td className={`fin-num ${paidMinor > 0n ? 'fin-pos' : paidMinor < 0n ? 'fin-neg' : ''}`}>
                            {paidMinor !== 0n ? formatExactMoney(paidMinor) : ''}
                            {discMinor !== 0n && <span className="fin-sub-note">另抹零 {formatExactMoney(discMinor)}</span>}
                          </td>
                          {renderBalCell(balMinor)}
                        </tr>
                      );
                    })}
                  <tr className="fin-total-row">
                    <td className="fin-center">合计</td><td /><td /><td /><td>期间共 {totalEntries} 笔业务</td>
                    <td className="fin-num">{formatExactMoney(dueTotal)}</td>
                    <td className="fin-num">{formatExactMoney(paidTotal)}{discTotal !== 0n && <span className="fin-sub-note">抹零 {formatExactMoney(discTotal)}</span>}</td>
                    <td className="fin-num">{formatExactMoney(closeMinor)}</td>
                  </tr>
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

  return (
    <section className="tc-list fin-page">
      {selectedParty ? renderLedgerView() : (
        <>
          <div className="fin-head">
            <h1>往来对账表</h1>
            <div className="fin-actions">
              <button type="button" className="btn fin-ghost-btn" disabled={!report} onClick={() => void exportSummary()}>导出汇总</button>
              <button type="button" className="btn" onClick={() => { setDebtListOpen(true); setDebtSearch(''); void loadDebtList({ page: 1, search: '' }); }}>欠账记录（{report?.summary.debtAdjustCount ?? 0}）</button>
              <button type="button" className="btn primary" onClick={() => openDebtModal(null)}>+ 登记欠账</button>
            </div>
          </div>
          <div className="fin-filters">
            <FinanceSingleSelect options={partyKindOptions} value={partyKind === 'ALL' ? '' : partyKind} onChange={v => setPartyKind((v || 'ALL') as FinancePartyKind | 'ALL')} allLabel="全部类型" searchable={false} width={116} popupMinWidth={150} ariaLabel="往来类型" />
            <FinanceSingleSelect options={partyOptions} value="" onChange={handleSelectPartyKey} allLabel={summarySearch ? `筛选：${summarySearch}` : '全部往来单位'} allRowLabel="全部往来单位（汇总视图）" allMeta={`${partyOptions.length} 户`} searchPlaceholder="搜编码/名称，点选进明细，回车筛汇总…" toolbarHint={`全部 ${partyOptions.length} 户（有余额优先，已结清也能搜）`} toolbarActionLabel="按输入词筛汇总" onToolbarAction={kw => { setSummarySearch(kw); setApplied({ dateFrom, dateTo, search: kw }); }} onSubmitSearch={kw => { setSummarySearch(kw); setApplied({ dateFrom, dateTo, search: kw }); }} width={360} popupMinWidth={440} ariaLabel="选择往来单位" />
            <FinanceDateInput label="开始日期" value={dateFrom} onChange={setDateFrom} width={126} />
            <FinanceDateInput label="结束日期" value={dateTo} onChange={setDateTo} width={126} />
            <label className="fin-check-label"><input type="checkbox" checked={onlyNonZero} onChange={e => setOnlyNonZero(e.target.checked)} />仅看有余额或变动</label>
            <div className="fin-filter-actions">
              <button type="button" className="btn primary" onClick={() => setApplied({ dateFrom, dateTo, search: summarySearch })}>查询</button>
              <button type="button" className="btn" onClick={() => { setPartyKind('ALL'); setDateFrom(''); setDateTo(''); setSummarySearch(''); setApplied({ dateFrom: '', dateTo: '', search: '' }); }}>重置</button>
            </div>
          </div>
          <div className="fin-query-note"><span>点选某一家往来单位直接切换为全屏 T+ 对账明细账；输入关键词按回车可在下方汇总表中批量筛选对比。{summarySearch && <>（当前汇总筛选词：<strong>{summarySearch}</strong>）</>}</span></div>
          {error && <div className="fin-impact-bar error">{error}</div>}
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead><tr><th style={{ width: 82 }}>类型</th><th style={{ width: 112 }}>编码</th><th>往来单位</th><th className="fin-num" style={{ width: 150 }}>期初结余</th><th className="fin-num" style={{ width: 150 }}>本期变动</th><th className="fin-num" style={{ width: 185 }}>当前结余</th><th className="fin-center" style={{ width: 84 }}>操作</th></tr></thead>
              <tbody>
                {loading && !report ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>正在计算往来余额…</td></tr>
                  : !report || report.rows.length === 0 ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>暂无符合条件的往来单位</td></tr>
                  : report.rows.map(row => {
                    const openBal = formatSignedBalance(row.openingNetReceivable), closeBal = formatSignedBalance(row.closingNetReceivable), periodMinor = toMinorBig(row.periodNetDelta);
                    const refParty = refs?.parties.find(p => p.kind === row.partyKind && p.id === row.partyId);
                    return (
                      <tr key={`${row.partyKind}:${row.partyId}`}>
                        <td><span className={`fin-tag ${row.partyKind === 'SUPPLIER' ? 'amber' : 'blue'}`}>{PARTY_KIND_LABELS[row.partyKind]}</span></td>
                        <td className="fin-muted">{row.code}</td><td><strong>{row.name}</strong></td>
                        <td className="fin-num">{openBal.shortText}</td>
                        <td className={`fin-num ${periodMinor > 0n ? 'fin-pos' : periodMinor < 0n ? 'fin-neg' : 'fin-muted'}`}>{periodMinor === 0n ? '—' : formatYuanExact(row.periodNetDelta, true)}</td>
                        <td className="fin-num"><span className={`fin-tag ${closeBal.tone === 'payable' ? 'red' : closeBal.tone === 'receivable' ? 'blue' : 'gray'}`}>{closeBal.text}</span></td>
                        <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => openPartyLedger({ partyKind: row.partyKind, partyId: row.partyId, code: row.code, name: row.name, isRetail: refParty?.isRetail })}>对账明细</button></td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
          {report && (
            <div className="fin-foot"><div className="fin-totals">
              <span>共 <strong>{report.rows.length}</strong> 户（<strong>{report.summary.activePartyCount}</strong> 户有余额）</span>
              <span>我欠供应商 <strong className="fin-neg">¥{formatMoney(report.summary.totalSupplierPayable)}</strong></span>
              {Number(report.summary.totalCustomerPayable ?? 0) > 0 && <span>我欠客户/往来 <strong className="fin-neg">¥{formatMoney(report.summary.totalCustomerPayable)}</strong></span>}
              <span>对方欠我 <strong className="fin-blue">¥{totalReceivableAllText}</strong></span>
            </div></div>
          )}
        </>
      )}

      {debtListOpen && (
        <div className="fin-drawer-backdrop" onClick={() => setDebtListOpen(false)}>
          <div className="fin-drawer" onClick={e => e.stopPropagation()}>
            <div className="fin-drawer-head"><h2>欠账记录 <span className="fin-tag gray">{debtTotal} 笔</span></h2><div className="fin-actions"><button type="button" className="btn primary" onClick={() => openDebtModal(null)}>+ 登记欠账</button><button type="button" className="btn" onClick={() => setDebtListOpen(false)}>✕</button></div></div>
            <div className="fin-drawer-body">
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <input className="fin-input is-white" value={debtSearch} onChange={e => setDebtSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void loadDebtList({ page: 1, search: debtSearch.trim() }); } }} placeholder="搜索单据编号 / 往来单位 / 备注…" style={{ flex: 1 }} />
                <button type="button" className="btn primary" disabled={debtListLoading} onClick={() => void loadDebtList({ page: 1, search: debtSearch.trim() })}>查询</button>
                {debtAppliedSearch && <button type="button" className="btn" disabled={debtListLoading} onClick={() => { setDebtSearch(''); void loadDebtList({ page: 1, search: '' }); }}>重置</button>}
              </div>
              <div className="fin-table-wrap" style={{ border: '1px solid var(--ca-line)', borderRadius: 4 }}>
                <table className="fin-table">
                  <thead><tr><th>日期</th><th>单据编号</th><th>往来单位</th><th>方向</th><th className="fin-num">金额</th><th>备注</th><th className="fin-center">操作</th></tr></thead>
                  <tbody>{debtListLoading && debtRecords.length === 0 ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 24 }}>正在读取欠账记录…</td></tr> : debtRecords.length === 0 ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 24 }}>暂无欠账记录</td></tr> : debtRecords.map(d => <tr key={d.id}><td>{d.businessDate}</td><td><button type="button" className="fin-link-btn" onClick={() => void openEditDebt(d.id)}>{d.number}</button></td><td>{d.partyName ?? '—'}</td><td>{d.adjustDirection ? ADJUST_DIRECTION_LABELS[d.adjustDirection].split('（')[0] : '—'}</td><td className="fin-num">¥{formatMoney(d.totalAmount)}</td><td className="fin-wrap fin-muted">{d.note ?? '—'}</td><td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => void openEditDebt(d.id)}>编辑</button></td></tr>)}</tbody>
                </table>
              </div>
              {debtTotal > 0 && (
                <div className="fin-foot" style={{ marginTop: 10 }}>
                  <div className="fin-totals"><span>共 <strong>{debtTotal}</strong> 笔欠账记录</span></div>
                  <Pagination page={debtPage} size={50} total={debtTotal} busy={debtListLoading} unit="条" pageSizes={[50]} selectLabel="每页欠账笔数" change={next => { void loadDebtList({ page: next }); }} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {debtModalOpen && (
        <div className="fin-modal-backdrop" onClick={() => !debtBusy && !uncertainDebt && setDebtModalOpen(false)}>
          <div className="fin-modal" onClick={e => e.stopPropagation()}>
            <div className="fin-modal-head"><h3>{debtEditing ? `编辑欠账单 ${debtEditing.number}` : '登记欠账'} <span className="fin-tag gray">不动银行账户</span></h3><button type="button" className="btn" disabled={debtBusy || uncertainDebt} onClick={() => setDebtModalOpen(false)}>✕</button></div>
            <div className="fin-modal-body">
              {uncertainDebt && <div className="fin-impact-bar error"><span>上次提交结果待确认：表单已锁定为原内容，请点击「重试保存」取回结果；若确认已入账可放弃关闭。</span><button type="button" className="btn" disabled={debtBusy} onClick={() => { if (activeDebtSlotRef.current) { clearPendingDebtKey(activeDebtSlotRef.current); activeDebtSlotRef.current = null; } setUncertainDebt(false); setError(null); setDebtModalOpen(false); void latestLoadRef.current(); }}>放弃并刷新</button></div>}
              <fieldset disabled={debtBusy || uncertainDebt} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'contents' }}>
                <div className="fin-grid-2">
                  <div className="fin-field"><label>往来单位<span className="fin-req">*</span></label><FinanceSingleSelect options={allPartyModalOptions} value={debtPartyKey} onChange={next => { setDebtPartyKey(next); if (!debtEditing && next) setDebtDirection(next.startsWith('SUPPLIER:') ? 'PAYABLE_UP' : 'RECEIVABLE_UP'); }} placeholder="搜索往来单位…" variant="white" width="100%" popupMinWidth={360} disabled={debtBusy || uncertainDebt} ariaLabel="欠账往来单位" /></div>
                  <div className="fin-field"><label>单据日期<span className="fin-req">*</span></label><FinanceDateInput label="单据日期" required value={debtDate} onChange={setDebtDate} disabled={debtBusy || uncertainDebt} width="100%" /></div>
                </div>
                <div className="fin-grid-2">
                  <div className="fin-field"><label>欠款方向<span className="fin-req">*</span></label><select className="fin-select is-white" value={debtDirection} onChange={e => setDebtDirection(e.target.value as FinanceAdjustDirection)}>{(Object.entries(ADJUST_DIRECTION_LABELS) as [FinanceAdjustDirection, string][]).map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></div>
                  <div className="fin-field"><label>金额<span className="fin-req">*</span></label><input className="fin-input is-white fin-num" value={debtAmount} onChange={e => setDebtAmount(e.target.value)} placeholder="0.00" /></div>
                </div>
                <div className="fin-field"><label>备注说明</label><input className="fin-input is-white" value={debtNote} onChange={e => setDebtNote(e.target.value)} placeholder="如 代缴社保、坏账免除、质量扣款" /></div>
              </fieldset>
              <div className="fin-impact-bar"><span>{debtPreviewAfter ? <>保存后：不动任何银行账户 ｜「{debtPartyObj?.name}」变更后为 <strong>{debtPreviewAfter}</strong></> : '仅调整往来欠款余额，永远不改银行账户余额'}</span></div>
            </div>
            <div className="fin-modal-foot">
              {debtEditing && <button type="button" className="btn" style={{ color: 'var(--ca-critical)', marginRight: 'auto' }} disabled={debtBusy || uncertainDebt} onClick={() => void deleteDebt()}>删除</button>}
              <button type="button" className="btn" disabled={debtBusy || uncertainDebt} onClick={() => setDebtModalOpen(false)}>取消</button>
              <button type="button" className="btn primary" disabled={debtBusy} onClick={() => void submitDebt()}>{debtBusy ? '保存中…' : uncertainDebt ? '重试保存' : '保存'}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/* 3. 资金余额与流水（保留 3 大业务分组 + 单选直达全屏账户流水明细账 + 按日折叠销货） */
export function FinanceAccountsPage(props: FinanceReportCommonProps) {
  const { client, createWorkbook, onAccessFailure, onNavigate } = props;
  const [group, setGroup] = useState<FundAccountGroup | 'ALL'>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [onlyNonZero, setOnlyNonZero] = useState(true);
  const [applied, setApplied] = useState({ dateFrom: '', dateTo: '' });
  const [report, setReport] = useState<FundAccountSummaryReport | null>(null);
  const [refs, setRefs] = useState<FinanceReferencesResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const selectedAccountIdRef = useRef<string | null>(null);
  const [collapseDailySales, setCollapseDailySales] = useState(true);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerPageSize, setLedgerPageSize] = useState<50 | 100 | 200>(200);
  const [ledger, setLedger] = useState<FundAccountLedgerReport | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [expandedDays, setExpandedDays] = useState<Record<string, readonly FundAccountSalesDayItem[] | 'loading'>>({});
  const ledgerReqSeqRef = useRef(0), loadReqSeqRef = useRef(0), dayToggleEpochRef = useRef(0), dayToggleGenRef = useRef(0);
  const dayToggleSeqRef = useRef<Record<string, number>>({});
  const lastLedgerQueryRef = useRef<{ dateFrom: string; dateTo: string; collapse: boolean } | null>(null);

  const handleErr = useCallback((err: unknown) => {
    if (err instanceof FinanceHttpError) {
      if (err.kind === 'aborted') return;
      if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; }
      setError(err.message);
    } else setError('加载资金余额失败');
  }, [onAccessFailure]);

  const load = useCallback(async () => {
    const reqSeq = ++loadReqSeqRef.current;
    setLoading(true); setError(null);
    try {
      const [res, rf] = await Promise.all([
        client.queryFundAccountSummary({ group, search: '', dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null, onlyNonZero }),
        client.readReferences().catch(() => null),
      ]);
      if (reqSeq !== loadReqSeqRef.current) return;
      setReport(res); if (rf) setRefs(rf);
    } catch (err) { if (reqSeq === loadReqSeqRef.current) handleErr(err); }
    finally { if (reqSeq === loadReqSeqRef.current) setLoading(false); }
  }, [client, group, applied, onlyNonZero, handleErr]);
  useEffect(() => { void load(); }, [load]);

  const loadLedger = useCallback(async (accId: string, opts?: { collapse?: boolean; dateFrom?: string; dateTo?: string; page?: number; pageSize?: 50 | 100 | 200 }) => {
    const reqSeq = ++ledgerReqSeqRef.current;
    const reqDateFrom = opts?.dateFrom ?? lastLedgerQueryRef.current?.dateFrom ?? applied.dateFrom;
    const reqDateTo = opts?.dateTo ?? lastLedgerQueryRef.current?.dateTo ?? applied.dateTo;
    const reqCollapse = opts?.collapse ?? lastLedgerQueryRef.current?.collapse ?? collapseDailySales;
    const reqPage = opts?.page ?? ledgerPage, reqPageSize = opts?.pageSize ?? ledgerPageSize;
    lastLedgerQueryRef.current = { dateFrom: reqDateFrom, dateTo: reqDateTo, collapse: reqCollapse };
    setLedgerLoading(true); setError(null);
    try {
      const res = await client.queryFundAccountLedger({
        accountId: accId, dateFrom: reqDateFrom || null, dateTo: reqDateTo || null,
        collapseDailySales: reqCollapse, page: reqPage, pageSize: reqPageSize,
      });
      if (reqSeq === ledgerReqSeqRef.current && selectedAccountIdRef.current === accId) {
        setLedger(res);
        ++dayToggleEpochRef.current;
        setExpandedDays({});
        setLedgerPage(res.page ?? reqPage);
        setLedgerPageSize((res.pageSize ?? reqPageSize) as 50 | 100 | 200);
        setCollapseDailySales(reqCollapse);
        setApplied(prev => (prev.dateFrom === reqDateFrom && prev.dateTo === reqDateTo ? prev : { dateFrom: reqDateFrom, dateTo: reqDateTo }));
      }
    } catch (err) {
      if (reqSeq === ledgerReqSeqRef.current && selectedAccountIdRef.current === accId) {
        lastLedgerQueryRef.current = { dateFrom: applied.dateFrom, dateTo: applied.dateTo, collapse: collapseDailySales };
        handleErr(err);
      }
    }
    finally { if (reqSeq === ledgerReqSeqRef.current) setLedgerLoading(false); }
  }, [client, collapseDailySales, applied.dateFrom, applied.dateTo, ledgerPage, ledgerPageSize, handleErr]);

  const openAccountLedger = (accId: string) => { selectedAccountIdRef.current = accId; lastLedgerQueryRef.current = null; ++dayToggleEpochRef.current; setSelectedAccountId(accId); setLedgerPage(1); setLedger(null); setExpandedDays({}); void loadLedger(accId, { page: 1 }); };
  const exitAccountLedger = () => { ++ledgerReqSeqRef.current; selectedAccountIdRef.current = null; lastLedgerQueryRef.current = null; ++dayToggleEpochRef.current; setSelectedAccountId(null); setLedger(null); setExpandedDays({}); };

  const toggleDay = async (day: string) => {
    const accId = selectedAccountIdRef.current, epoch = dayToggleEpochRef.current;
    if (!accId) return;
    if (expandedDays[day]) {
      dayToggleSeqRef.current[day] = ++dayToggleGenRef.current;
      setExpandedDays(prev => { const next = { ...prev }; delete next[day]; return next; });
      return;
    }
    const daySeq = (dayToggleSeqRef.current[day] = ++dayToggleGenRef.current);
    setExpandedDays(prev => ({ ...prev, [day]: 'loading' }));
    try {
      const items = await client.queryFundAccountSalesDay({ accountId: accId, businessDate: day });
      if (selectedAccountIdRef.current === accId && dayToggleEpochRef.current === epoch && dayToggleSeqRef.current[day] === daySeq) setExpandedDays(prev => ({ ...prev, [day]: items }));
    } catch (err) {
      if (selectedAccountIdRef.current === accId && dayToggleEpochRef.current === epoch && dayToggleSeqRef.current[day] === daySeq) {
        setExpandedDays(prev => { const next = { ...prev }; delete next[day]; return next; });
        handleErr(err);
      }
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
        ['日期', '业务类型', '单据编号', '对方/摘要', '收入(+)', '支出(-)', '账户余额'],
        [applied.dateFrom || '期初', '期初余额', '', '期初资金结转', '', '', full.openingBalance],
        ...full.entries.map(e => {
          const inStr = e.inflow !== undefined ? (isZeroDecimal(e.inflow) ? '' : e.inflow) : (!e.delta.trim().startsWith('-') && !isZeroDecimal(e.delta) ? e.delta : '');
          const outStr = e.outflow !== undefined ? (isZeroDecimal(e.outflow) ? '' : e.outflow) : (e.delta.trim().startsWith('-') && !isZeroDecimal(e.delta) ? absDecimal(e.delta) : '');
          return [e.businessDate, FUND_LABELS[e.sourceKind], e.number, e.counterpartyOrSummary, inStr, outStr, e.runningBalance];
        }),
      ];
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

    return (
      <section className="tc-list fin-page">
        <div className="fin-head">
          <div className="fin-head-left">
            <h1>账户流水明细</h1>
            <div className="fin-party-meta">
              <span className={`fin-tag ${accGroup === 'BANK_PUBLIC' ? 'blue' : accGroup === 'WECHAT_ALIPAY_CASH' ? 'green' : 'amber'}`}>{ACCOUNT_GROUP_LABELS[accGroup]}</span>
              <strong>{accName}</strong>
              {ledger && <span>当前余额 <strong className="fin-blue">¥{formatMoney(ledger.closingBalance)}</strong></span>}
            </div>
          </div>
          <div className="fin-actions"><button type="button" className="btn fin-ghost-btn" disabled={!ledger} onClick={() => void exportLedger()}>导出流水</button><button type="button" className="btn" onClick={exitAccountLedger}>← 返回全部账户</button></div>
        </div>
        <div className="fin-filters">
          <FinanceSingleSelect options={accountPickerOptions} value={selectedAccountId} onChange={v => { if (!v) exitAccountLedger(); else openAccountLedger(v); }} allLabel="全部资金账户" allRowLabel="全部资金账户（返回汇总）" searchPlaceholder="直搜尾号切换账户…" width={296} popupMinWidth={350} ariaLabel="切换资金账户" />
          <FinanceDateInput label="开始日期" value={dateFrom} onChange={setDateFrom} width={130} />
          <FinanceDateInput label="结束日期" value={dateTo} onChange={setDateTo} width={130} />
          <div className="fin-seg">
            <button type="button" disabled={ledgerLoading} className={`fin-seg-btn ${collapseDailySales ? 'active' : ''}`} onClick={() => { void loadLedger(selectedAccountId, { collapse: true, page: 1 }); }}>按日汇总销货</button>
            <button type="button" disabled={ledgerLoading} className={`fin-seg-btn ${!collapseDailySales ? 'active' : ''}`} onClick={() => { void loadLedger(selectedAccountId, { collapse: false, page: 1 }); }}>逐笔明细</button>
          </div>
          <div className="fin-filter-actions">
            <button type="button" className="btn primary" onClick={() => { void loadLedger(selectedAccountId, { dateFrom, dateTo, page: 1 }); }}>查询</button>
            <button type="button" className="btn" onClick={() => { setDateFrom(''); setDateTo(''); void loadLedger(selectedAccountId, { dateFrom: '', dateTo: '', page: 1 }); }}>重置</button>
          </div>
        </div>
        <div className="fin-query-note"><span>零售销货默认按日折叠方便对商场结算单，点击「▸ 展开」可直接穿透当日每笔销货单。</span></div>
        {error && <div className="fin-impact-bar error">{error}</div>}
        <div className="fin-table-wrap">
          <table className="fin-table tplus-grid">
            <thead><tr><th style={{ width: 112 }}>日期</th><th style={{ width: 108 }}>业务类型</th><th style={{ width: 162 }}>单据编号</th><th>对方 / 摘要</th><th className="fin-num" style={{ width: 136 }}>收入 (+)</th><th className="fin-num" style={{ width: 136 }}>支出 (-)</th><th className="fin-num" style={{ width: 146 }}>账户余额</th></tr></thead>
            <tbody>
              {ledgerLoading && !ledger ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>正在加载账户流水…</td></tr>
                : !ledger ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>账户流水加载失败，请重试</td></tr>
                : <>
                  {displayedPage === 1 && <tr className="fin-opening-row"><td>{applied.dateFrom || '期初'}</td><td>期初余额</td><td /><td>期初资金结转</td><td className="fin-num" /><td className="fin-num" /><td className="fin-num" style={{ fontWeight: 600 }}>{formatExactMoney(toMinorBig(ledger.openingBalance))}</td></tr>}
                  {ledger.entries.length === 0 ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>本期暂无账户流水</td></tr>
                    : ledger.entries.map((entry, idx) => {
                      const dMinor = toMinorBig(entry.delta);
                      const inMinor = entry.inflow !== undefined ? toMinorBig(entry.inflow) : (dMinor > 0n ? dMinor : 0n);
                      const outMinor = entry.outflow !== undefined ? toMinorBig(entry.outflow) : (dMinor < 0n ? -dMinor : 0n);
                      const dayExpanded = entry.sourceKind === 'SALES_DAILY' ? expandedDays[entry.businessDate] : undefined;
                      return (
                        <Fragment key={`${entry.businessDate}-${entry.number}-${idx}`}>
                          <tr>
                            <td>{entry.businessDate}</td>
                            <td>{entry.sourceKind === 'SALES_DAILY' ? <span className="fin-tag sm green">销货日合计</span> : <span className={`fin-tag sm ${entry.sourceKind === 'ACCOUNT_TRANSFER' ? 'gray' : entry.sourceKind === 'EXPENSE' ? 'blue' : 'neutral'}`}>{FUND_LABELS[entry.sourceKind]}</span>}</td>
                            <td>
                              {entry.sourceKind === 'SALES_DAILY' ? <button type="button" className="fin-link-btn" onClick={() => void toggleDay(entry.businessDate)}>{dayExpanded ? `▾ 收起 ${entry.salesCount ?? 0} 笔` : `▸ 展开 ${entry.salesCount ?? 0} 笔`}</button>
                                : entry.documentId && entry.sourceKind === 'SALES' ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`sales/view/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button>
                                : entry.documentId && ['PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME', 'ACCOUNT_TRANSFER'].includes(entry.sourceKind) ? <button type="button" className="fin-link-btn" onClick={() => onNavigate(`finance/bookkeeping/doc/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button>
                                : <span className="fin-muted">{entry.number}</span>}
                            </td>
                            <td className="fin-wrap fin-muted">{entry.counterpartyOrSummary}</td>
                            <td className="fin-num fin-pos">{inMinor > 0n ? formatExactMoney(inMinor) : ''}</td>
                            <td className="fin-num fin-neg">{outMinor > 0n ? formatExactMoney(outMinor) : ''}</td>
                            <td className="fin-num">{formatExactMoney(toMinorBig(entry.runningBalance))}</td>
                          </tr>
                          {dayExpanded === 'loading' && <tr className="fin-sub-row"><td colSpan={7} style={{ paddingLeft: 24 }}>正在展开 {entry.businessDate} 销货明细…</td></tr>}
                          {Array.isArray(dayExpanded) && dayExpanded.map(item => {
                            const sdMinor = toMinorBig(item.delta);
                            const sInMinor = item.inflow !== undefined ? toMinorBig(item.inflow) : (sdMinor > 0n ? sdMinor : 0n);
                            const sOutMinor = item.outflow !== undefined ? toMinorBig(item.outflow) : (sdMinor < 0n ? -sdMinor : 0n);
                            return <tr key={item.salesId} className="fin-sub-row"><td style={{ paddingLeft: 22 }}>↳ {item.businessTime || '当日'}</td><td>销货单</td><td><button type="button" className="fin-link-btn" onClick={() => onNavigate(`sales/view/${encodeURIComponent(item.salesId)}`)}>{item.number}</button></td><td className="fin-wrap">{item.customerName}{item.splitSummary ? `（${item.splitSummary}）` : ''}</td><td className="fin-num fin-pos">{sInMinor > 0n ? formatExactMoney(sInMinor) : ''}</td><td className="fin-num fin-neg">{sOutMinor > 0n ? formatExactMoney(sOutMinor) : ''}</td><td className="fin-num fin-muted">—</td></tr>;
                          })}
                        </Fragment>
                      );
                    })}
                  <tr className="fin-total-row"><td>合计</td><td /><td /><td>期间共 {totalEntries} 条主流水</td><td className="fin-num fin-pos">{formatExactMoney(toMinorBig(ledger.periodInflow))}</td><td className="fin-num fin-neg">{formatExactMoney(toMinorBig(ledger.periodOutflow))}</td><td className="fin-num">{formatExactMoney(toMinorBig(ledger.closingBalance))}</td></tr>
                </>}
            </tbody>
          </table>
        </div>
        {ledger && (
          <div className="fin-foot">
            <div className="fin-totals"><span>期初 <strong>{formatExactMoney(toMinorBig(ledger.openingBalance))}</strong> + 本期收入 <strong>{formatExactMoney(toMinorBig(ledger.periodInflow))}</strong> − 本期支出 <strong>{formatExactMoney(toMinorBig(ledger.periodOutflow))}</strong> = 期末 <strong>{formatExactMoney(toMinorBig(ledger.closingBalance))}</strong></span></div>
            <Pagination page={displayedPage} size={displayedPageSize} total={totalEntries} busy={ledgerLoading} unit="条" pageSizes={[50, 100, 200]} selectLabel="每页流水条数" change={p => { void loadLedger(selectedAccountId, { page: p }); }} sizeChange={s => { void loadLedger(selectedAccountId, { page: 1, pageSize: s as 50 | 100 | 200 }); }} />
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="tc-list fin-page">
      <div className="fin-head"><h1>资金余额与流水</h1><div className="fin-actions"><button type="button" className="btn fin-ghost-btn" disabled={!report} onClick={() => void exportSummary()}>导出余额表</button></div></div>
      <div className="fin-filters">
        <FinanceSingleSelect options={groupOptions} value={group === 'ALL' ? '' : group} onChange={v => setGroup((v || 'ALL') as FundAccountGroup | 'ALL')} allLabel="全部账户分组" searchable={false} width={156} popupMinWidth={200} ariaLabel="账户分组" />
        <FinanceSingleSelect options={accountPickerOptions} value="" onChange={v => { if (v) openAccountLedger(v); }} allLabel="全部资金账户" allRowLabel="全部资金账户（汇总视图）" searchPlaceholder="直搜尾号点选看流水…" toolbarHint={`共 ${accountPickerOptions.length} 个账户（点选直接看该账户全屏流水）`} width={280} popupMinWidth={350} ariaLabel="选择资金账户看流水" />
        <FinanceDateInput label="开始日期" value={dateFrom} onChange={setDateFrom} width={128} />
        <FinanceDateInput label="结束日期" value={dateTo} onChange={setDateTo} width={128} />
        <label className="fin-check-label"><input type="checkbox" checked={onlyNonZero} onChange={e => setOnlyNonZero(e.target.checked)} />隐藏无动账零余额</label>
        <div className="fin-filter-actions">
          <button type="button" className="btn primary" onClick={() => setApplied({ dateFrom, dateTo })}>查询</button>
          <button type="button" className="btn" onClick={() => { setGroup('ALL'); setDateFrom(''); setDateTo(''); setApplied({ dateFrom: '', dateTo: '' }); }}>重置</button>
        </div>
      </div>
      {report && (
        <div className="fin-kpi-strip">
          <div className="fin-kpi-cell"><span className="fin-kpi-label">全部资金总余额</span><span className="fin-kpi-val primary">¥{formatMoney(report.summary.totalBalance)}</span><span className="fin-kpi-sub">当前展示 {report.rows.length} / {report.summary.totalAccountCount} 个账户</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">对公与银行卡</span><span className="fin-kpi-val">¥{formatMoney(report.summary.bankPublicBalance)}</span><span className="fin-kpi-sub">工行 / 农行 / 中行 / 兴业等</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">微信 / 支付宝 / 现金备用金</span><span className="fin-kpi-val">¥{formatMoney(report.summary.wechatAlipayCashBalance)}</span><span className="fin-kpi-sub">含备用金及门店收款码</span></div>
          <div className="fin-kpi-cell"><span className="fin-kpi-label">商场收银台 9xxxx</span><span className="fin-kpi-val">¥{formatMoney(report.summary.mallCounterBalance)}</span><span className="fin-kpi-sub">在用与历史待结专柜收银台</span></div>
        </div>
      )}
      <div className="fin-query-note"><span>按业务分组查看全公司资金总账；单选某个资金账户或点击右侧「查看流水」直接切换全屏流水明细账。</span></div>
      {error && <div className="fin-impact-bar error">{error}</div>}
      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead><tr><th style={{ width: 128 }}>账户分组</th><th>资金账户</th><th className="fin-num" style={{ width: 140 }}>期初余额</th><th className="fin-num" style={{ width: 150 }}>本期流入 (+)</th><th className="fin-num" style={{ width: 150 }}>本期流出 (-)</th><th className="fin-num" style={{ width: 150 }}>期末余额</th><th className="fin-center" style={{ width: 86 }}>操作</th></tr></thead>
          <tbody>
            {loading && !report ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>正在计算账户余额…</td></tr>
              : !report || report.rows.length === 0 ? <tr><td colSpan={7} className="fin-muted fin-center" style={{ padding: 28 }}>暂无符合条件的资金账户</td></tr>
              : report.rows.map(row => (
                <tr key={row.accountId}>
                  <td><span className={`fin-tag ${row.group === 'BANK_PUBLIC' ? 'blue' : row.group === 'WECHAT_ALIPAY_CASH' ? 'green' : 'amber'}`}>{ACCOUNT_GROUP_LABELS[row.group]}</span></td>
                  <td><strong>{row.accountName}</strong>{!row.enabled && <span className="fin-tag sm gray" style={{ marginLeft: 6 }}>已停用</span>}</td>
                  <td className="fin-num">¥{formatMoney(row.openingBalance)}</td>
                  <td className="fin-num fin-pos">{Number(row.periodInflow) > 0 ? `¥${formatMoney(row.periodInflow)}` : <span className="fin-muted">—</span>}</td>
                  <td className="fin-num fin-neg">{Number(row.periodOutflow) > 0 ? `¥${formatMoney(row.periodOutflow)}` : <span className="fin-muted">—</span>}</td>
                  <td className={`fin-num ${toMinorBig(row.closingBalance) < 0n ? 'fin-neg' : ''}`}><strong>{formatYuanExact(row.closingBalance)}</strong></td>
                  <td className="fin-center"><button type="button" className="fin-link-btn" onClick={() => openAccountLedger(row.accountId)}>查看流水</button></td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {report && <div className="fin-foot"><div className="fin-totals"><span>当前展示 <strong>{report.rows.length}</strong> / {report.summary.totalAccountCount} 个账户</span><span>全部资金总余额 <strong className="fin-blue">¥{formatMoney(report.summary.totalBalance)}</strong></span></div></div>}
    </section>
  );
}
