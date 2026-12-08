import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type {
  FinanceDocumentListItem,
  FinanceReferencesResult,
  FundAccountLedgerReport,
  FundAccountSalesDayItem,
  FundAccountSummaryReport,
  PartyReconciliationReport,
  PartyReconciliationRow,
  PartyStatementEntry,
  PartyStatementReport,
  ProfitReport,
} from '../../../../../../packages/application/src/finance-ports.ts';
import type {
  FinanceAdjustDirection,
  FinancePartyKind,
  FundAccountGroup,
} from '../../../../../../packages/domain/src/finance.ts';
import {
  ACCOUNT_GROUP_LABELS,
  ADJUST_DIRECTION_LABELS,
  FinanceHttpError,
  PARTY_KIND_LABELS,
  downloadFinanceWorkbook,
  formatMoney,
  formatSignedBalance,
  todayIso,
  type FinanceHttpClient,
} from '../../../finance/client.ts';

type CreateWorkbookFn = (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;

interface FinanceReportCommonProps {
  readonly client: FinanceHttpClient;
  readonly createWorkbook: CreateWorkbookFn;
  readonly newRequestKey: () => string;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly onNavigate: (route: string) => void;
  readonly notify: (message: string) => void;
}

function quickDateRange(preset: 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_QUARTER' | 'YTD'): { from: string; to: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const pad = (n: number) => String(n).padStart(2, '0');
  const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (preset === 'THIS_MONTH') return { from: `${y}-${pad(m + 1)}-01`, to: fmt(now) };
  if (preset === 'LAST_MONTH') {
    const start = new Date(y, m - 1, 1);
    const end = new Date(y, m, 0);
    return { from: fmt(start), to: fmt(end) };
  }
  if (preset === 'THIS_QUARTER') {
    const qm = Math.floor(m / 3) * 3;
    return { from: `${y}-${pad(qm + 1)}-01`, to: fmt(now) };
  }
  return { from: `${y}-01-01`, to: fmt(now) };
}

function statementSourceLabel(kind: PartyStatementEntry['sourceKind']): string {
  switch (kind) {
    case 'OPENING': return '期初结转';
    case 'PURCHASE': return '进货单';
    case 'SALES': return '销货单';
    case 'PAYMENT': return '支出单';
    case 'RECEIPT': return '收款单';
    case 'EXPENSE': return '挂账费用';
    case 'PARTY_ADJUST': return '登记欠账';
  }
}

function formatPartyChange(entry: PartyStatementEntry, partyKind: FinancePartyKind): { text: string; cls: string; discountPrefix?: '另折让' | '含折让' } {
  const delta = Number(entry.netDelta);
  const absDelta = formatMoney(Math.abs(delta));
  const absCash = formatMoney(Math.abs(Number(entry.amount)));
  if (entry.sourceKind === 'OPENING') return { text: delta >= 0 ? `对方欠 ${absDelta}` : `我欠 ${absDelta}`, cls: '' };
  if (delta === 0) return { text: `现结 ${absCash}`, cls: 'fin-pos' };
  if (partyKind === 'CUSTOMER') {
    if (entry.sourceKind === 'RECEIPT' && delta < 0) return { text: `已收 ${absCash}`, cls: 'fin-pos', discountPrefix: '另折让' };
    if (delta > 0) return { text: `对方欠 +${absDelta}`, cls: '', discountPrefix: '含折让' };
    return { text: `冲减 -${absDelta}`, cls: 'fin-pos', discountPrefix: '含折让' };
  }
  if (entry.sourceKind === 'PAYMENT' && delta > 0) return { text: `已付 ${absCash}`, cls: 'fin-pos', discountPrefix: '另折让' };
  if (delta < 0) return { text: `我欠 +${absDelta}`, cls: '', discountPrefix: '含折让' };
  return { text: `冲减 -${absDelta}`, cls: 'fin-pos', discountPrefix: '含折让' };
}

function fundSourceLabel(kind: FundAccountLedgerReport['entries'][number]['sourceKind']): string {
  switch (kind) {
    case 'OPENING': return '期初结转';
    case 'SALES': return '销货单';
    case 'SALES_DAILY': return '销货日合计';
    case 'PURCHASE': return '进货现付';
    case 'PAYMENT': return '往来付款';
    case 'RECEIPT': return '往来回款';
    case 'EXPENSE': return '日常费用';
    case 'OTHER_INCOME': return '其他收入';
    case 'ACCOUNT_TRANSFER': return '账户转账';
  }
}

/* ============================================================================
 * 1. 经营利润表 (7 列极简表 + 740px 右侧费用/其他收入穿透抽屉)
 * ============================================================================ */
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
    setLoading(true);
    setError(null);
    try {
      const res = await client.queryProfitReport({
        dateFrom: applied.dateFrom || null,
        dateTo: applied.dateTo || null,
        search: applied.search,
        drillUnitKey,
      });
      if (reqSeq !== loadReqSeqRef.current) return;
      setReport(res);
    } catch (err) {
      if (reqSeq !== loadReqSeqRef.current) return;
      if (err instanceof FinanceHttpError) {
        if (err.kind === 'aborted') return;
        if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; }
        setError(err.message);
      } else {
        setError('加载经营利润表失败');
      }
    } finally {
      if (reqSeq === loadReqSeqRef.current) setLoading(false);
    }
  }, [client, applied, drillUnitKey, onAccessFailure]);

  useEffect(() => { void load(); }, [load]);

  const applyPreset = (next: 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_QUARTER' | 'YTD') => {
    const r = quickDateRange(next);
    setPreset(next);
    setDateFrom(r.from);
    setDateTo(r.to);
    setApplied(prev => ({ ...prev, dateFrom: r.from, dateTo: r.to }));
  };

  const exportReport = async () => {
    if (!report) return;
    const rows: string[][] = [
      ['营业厅/部门', '销售净额', '货品成本', '参考毛利', '毛利率', '门店支出', '门店利润', '净利率'],
      ...report.rows.map(r => [r.unitName, r.netSales, r.refCost, r.grossProfit, r.grossMarginPct ?? '—', r.operatingExpense, r.netContribution, r.netMarginPct ?? '—']),
    ];
    if (Number(report.otherIncomeTotal) !== 0) {
      rows.push(['其他经营收入（利息 / 租金）', '—', '—', '—', '—', '—', report.otherIncomeTotal, '—']);
    }
    rows.push(['全公司合计', report.summary.netSales, report.summary.refCost, report.summary.grossProfit, report.summary.grossMarginPct ?? '—', report.summary.operatingExpense, report.summary.netProfit, report.summary.netMarginPct ?? '—']);
    await downloadFinanceWorkbook(createWorkbook, rows, '经营利润表', `经营利润表_${applied.dateFrom || '期初'}_${applied.dateTo || todayIso()}.xlsx`);
  };

  const exportDrill = async () => {
    if (!report?.drilldown) return;
    const rows: string[][] = [
      ['日期', '单据编号', '项目', '用途说明', '金额'],
      ...report.drilldown.items.map(i => [i.businessDate, i.number, i.categoryName, i.purpose ?? '', i.amount]),
    ];
    await downloadFinanceWorkbook(createWorkbook, rows, report.drilldown.unitName, `${report.drilldown.unitName}_明细_${todayIso()}.xlsx`);
  };

  const coveragePct = report && report.summary.totalSalesLines > 0
    ? ((report.summary.pricedSalesLines / report.summary.totalSalesLines) * 100).toFixed(2)
    : null;

  return (
    <section className="fin-workbench">
      <div className="fin-head">
        <h1>经营利润表</h1>
        <div className="fin-actions">
          <button type="button" className="btn" disabled={!report} onClick={() => void exportReport()}>导出 Excel</button>
        </div>
      </div>

      <div className="fin-filters">
        <div className="fin-field">
          <label>开始日期</label>
          <input type="date" className="fin-input" value={dateFrom} onChange={e => { setDateFrom(e.target.value); setPreset(''); }} />
        </div>
        <div className="fin-field">
          <label>结束日期</label>
          <input type="date" className="fin-input" value={dateTo} onChange={e => { setDateTo(e.target.value); setPreset(''); }} />
        </div>
        <div className="fin-field" style={{ minWidth: 'auto' }}>
          <label>快捷区间</label>
          <div className="fin-seg">
            {([['THIS_MONTH', '本月'], ['LAST_MONTH', '上月'], ['THIS_QUARTER', '本季'], ['YTD', '今年以来']] as const).map(([k, label]) => (
              <button key={k} type="button" className={`fin-seg-btn ${preset === k ? 'active' : ''}`} onClick={() => applyPreset(k)}>{label}</button>
            ))}
          </div>
        </div>
        <div className="fin-field grow">
          <label>营业厅 / 部门搜索</label>
          <input className="fin-input" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') setApplied({ dateFrom, dateTo, search }); }} placeholder="搜索营业厅、总仓或总部公摊" />
        </div>
        <div className="fin-filter-actions">
          <button type="button" className="btn primary" onClick={() => setApplied({ dateFrom, dateTo, search })}>查询</button>
          <button type="button" className="btn" onClick={() => { const r = quickDateRange('YTD'); setDateFrom(r.from); setDateTo(r.to); setPreset('YTD'); setSearch(''); setApplied({ dateFrom: r.from, dateTo: r.to, search: '' }); }}>重置</button>
        </div>
      </div>

      {report && (
        <div className="fin-kpi-strip">
          <div className="fin-kpi-cell">
            <span className="fin-kpi-label">销售净额</span>
            <span className="fin-kpi-val">¥{formatMoney(report.summary.netSales)}</span>
            <span className="fin-kpi-sub">已审销货单净额</span>
          </div>
          <div className="fin-kpi-cell">
            <span className="fin-kpi-label">参考毛利</span>
            <span className="fin-kpi-val">¥{formatMoney(report.summary.grossProfit)}</span>
            <span className="fin-kpi-sub">毛利率 {report.summary.grossMarginPct ?? '—'}（标准进价）</span>
          </div>
          <div className="fin-kpi-cell">
            <span className="fin-kpi-label">总支出</span>
            {(() => {
              const expVal = Number(report.summary.operatingExpense);
              const expCls = expVal > 0 ? 'fin-neg' : expVal < 0 ? 'fin-pos' : '';
              const expText = expVal > 0
                ? `-¥${formatMoney(expVal)}`
                : expVal < 0
                  ? `+¥${formatMoney(Math.abs(expVal))}`
                  : `¥${formatMoney(0)}`;
              return <span className={`fin-kpi-val ${expCls}`}>{expText}</span>;
            })()}
            <span className="fin-kpi-sub">已排除设为不计利润的费用项</span>
          </div>
          <div className="fin-kpi-cell">
            <span className="fin-kpi-label">其他经营收入</span>
            <span className={`fin-kpi-val ${Number(report.summary.otherIncomeTotal) >= 0 ? 'fin-pos' : 'fin-neg'}`}>
              {Number(report.summary.otherIncomeTotal) >= 0 ? `+¥${formatMoney(report.summary.otherIncomeTotal)}` : `-¥${formatMoney(Math.abs(Number(report.summary.otherIncomeTotal)))}`}
            </span>
            <span className="fin-kpi-sub">公司级利息、租金收入</span>
          </div>
          <div className="fin-kpi-cell">
            <span className="fin-kpi-label">参考经营净利</span>
            <span className={`fin-kpi-val ${Number(report.summary.netProfit) >= 0 ? 'fin-pos' : 'fin-neg'}`}>
              {Number(report.summary.netProfit) >= 0 ? `+¥${formatMoney(report.summary.netProfit)}` : `-¥${formatMoney(Math.abs(Number(report.summary.netProfit)))}`}
            </span>
            <span className="fin-kpi-sub">净利率 {report.summary.netMarginPct ?? '—'}</span>
          </div>
        </div>
      )}

      <div className="fin-query-note">
        <span>
          货品成本按商品标准进价估算{coveragePct ? <>（覆盖 <strong>{coveragePct}%</strong>）</> : ''}，已排除贷款与存单本金及设为「不计利润」的费用项；点击蓝色「门店支出」可右侧穿透明细。
        </span>
      </div>

      {error && <div className="fin-impact-bar error" style={{ margin: '10px 16px 0' }}>{error}</div>}

      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead>
            <tr>
              <th>营业厅 / 部门</th>
              <th className="fin-num">销售净额</th>
              <th className="fin-num">货品成本</th>
              <th className="fin-num">参考毛利</th>
              <th className="fin-num">毛利率</th>
              <th className="fin-num">门店支出</th>
              <th className="fin-num">门店利润</th>
              <th className="fin-num">净利率</th>
            </tr>
          </thead>
          <tbody>
            {loading && !report ? (
              <tr><td colSpan={8} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>正在计算经营利润…</td></tr>
            ) : !report || (report.rows.length === 0 && Number(report.otherIncomeTotal) === 0) ? (
              <tr><td colSpan={8} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>本期暂无销售与费用数据</td></tr>
            ) : (
              <>
                {report.rows.map(row => {
                  const contrib = Number(row.netContribution);
                  const exp = Number(row.operatingExpense);
                  const hasSalesNoExpense = row.scopeKind === 'HALL' && row.salesCount > 0 && row.totalExpenseLines === 0;
                  return (
                    <tr key={row.unitKey} className={drillUnitKey === row.unitKey ? 'fin-selected-row' : ''}>
                      <td>
                        <strong>{row.unitName}</strong>
                        {!row.enabled && <span className="fin-tag gray" style={{ marginLeft: 6 }}>已撤柜</span>}
                      </td>
                      <td className="fin-num">{Number(row.netSales) !== 0 ? `¥${formatMoney(row.netSales)}` : <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">
                        {row.missingCostLines > 0 && (
                          <span className="fin-cell-badge warn" title={`本期有 ${row.missingCostLines} 笔销售商品未设置标准进价，货品成本偏低`}>
                            缺价{row.missingCostLines}笔
                          </span>
                        )}
                        {Number(row.refCost) !== 0 || row.missingCostLines > 0 ? `¥${formatMoney(row.refCost)}` : <span className="fin-muted">—</span>}
                      </td>
                      <td className="fin-num">{Number(row.netSales) !== 0 || Number(row.grossProfit) !== 0 ? `¥${formatMoney(row.grossProfit)}` : <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">{row.grossMarginPct ?? <span className="fin-muted">—</span>}</td>
                      <td className="fin-num">
                        {exp !== 0 || row.expenseLines > 0 ? (
                          <button type="button" className="fin-link-btn" onClick={() => setDrillUnitKey(row.unitKey)}>¥{formatMoney(row.operatingExpense)}</button>
                        ) : <span className="fin-muted">—</span>}
                      </td>
                      <td className={`fin-num ${hasSalesNoExpense ? 'fin-muted' : contrib >= 0 ? 'fin-pos' : 'fin-neg'}`}>
                        {hasSalesNoExpense && <span className="fin-cell-badge gray" title="本期暂无该门店支出记录，利润暂等于毛利">未录支出</span>}
                        {contrib >= 0 ? `+¥${formatMoney(contrib)}` : `-¥${formatMoney(Math.abs(contrib))}`}
                      </td>
                      <td className={`fin-num ${!row.netMarginPct ? 'fin-muted' : hasSalesNoExpense ? 'fin-muted' : contrib >= 0 ? 'fin-pos' : 'fin-neg'}`}>
                        {row.netMarginPct ?? '—'}
                      </td>
                    </tr>
                  );
                })}
                {Number(report.otherIncomeTotal) !== 0 && (
                  <tr className={drillUnitKey === 'OTHER_INCOME' ? 'fin-selected-row' : ''}>
                    <td><strong>其他经营收入（利息 / 租金）</strong></td>
                    <td className="fin-num fin-muted">—</td>
                    <td className="fin-num fin-muted">—</td>
                    <td className="fin-num fin-muted">—</td>
                    <td className="fin-num fin-muted">—</td>
                    <td className="fin-num fin-muted">—</td>
                    <td className="fin-num">
                      <button type="button" className="fin-link-btn" style={{ color: 'var(--ca-success)' }} onClick={() => setDrillUnitKey('OTHER_INCOME')}>
                        {Number(report.otherIncomeTotal) >= 0 ? `+¥${formatMoney(report.otherIncomeTotal)}` : `-¥${formatMoney(Math.abs(Number(report.otherIncomeTotal)))}`}
                      </button>
                    </td>
                    <td className="fin-num fin-muted">—</td>
                  </tr>
                )}
                <tr className="fin-total-row">
                  <td>全公司合计</td>
                  <td className="fin-num">¥{formatMoney(report.summary.netSales)}</td>
                  <td className="fin-num">¥{formatMoney(report.summary.refCost)}</td>
                  <td className="fin-num">¥{formatMoney(report.summary.grossProfit)}</td>
                  <td className="fin-num">{report.summary.grossMarginPct ?? '—'}</td>
                  <td className="fin-num">¥{formatMoney(report.summary.operatingExpense)}</td>
                  <td className={`fin-num ${Number(report.summary.netProfit) >= 0 ? 'fin-pos' : 'fin-neg'}`}>
                    {Number(report.summary.netProfit) >= 0 ? `+¥${formatMoney(report.summary.netProfit)}` : `-¥${formatMoney(Math.abs(Number(report.summary.netProfit)))}`}
                  </td>
                  <td className={`fin-num ${!report.summary.netMarginPct ? 'fin-muted' : Number(report.summary.netProfit) >= 0 ? 'fin-pos' : 'fin-neg'}`}>
                    {report.summary.netMarginPct ?? '—'}
                  </td>
                </tr>
              </>
            )}
          </tbody>
        </table>
      </div>

      {report && (
        <div className="fin-foot">
          <div className="fin-totals">
            <span>销售净额 <strong>¥{formatMoney(report.summary.netSales)}</strong></span>
            <span>货品成本 <strong>¥{formatMoney(report.summary.refCost)}</strong></span>
            <span>参考毛利 <strong>¥{formatMoney(report.summary.grossProfit)}</strong>{report.summary.grossMarginPct ? `（${report.summary.grossMarginPct}）` : ''}</span>
            <span>总支出 <strong>¥{formatMoney(report.summary.operatingExpense)}</strong></span>
            <span>参考经营净利 <strong className={Number(report.summary.netProfit) >= 0 ? 'fin-pos' : 'fin-neg'}>{Number(report.summary.netProfit) >= 0 ? `+¥${formatMoney(report.summary.netProfit)}` : `-¥${formatMoney(Math.abs(Number(report.summary.netProfit)))}`}</strong>{report.summary.netMarginPct ? `（${report.summary.netMarginPct}）` : ''}</span>
          </div>
          <span className="fin-muted">按单据日期实时计算</span>
        </div>
      )}

      {drillUnitKey && report?.drilldown && (
        <div className="fin-drawer-backdrop" onClick={() => setDrillUnitKey(null)}>
          <div className="fin-drawer" onClick={e => e.stopPropagation()}>
            <div className="fin-drawer-head">
              <h2>
                {report.drilldown.unitName} · 明细
                <span className="fin-tag blue">¥{formatMoney(report.drilldown.totalAmount)}</span>
              </h2>
              <div className="fin-actions">
                <button type="button" className="btn" onClick={() => void exportDrill()}>导出明细</button>
                <button type="button" className="btn" onClick={() => setDrillUnitKey(null)}>✕</button>
              </div>
            </div>
            <div className="fin-drawer-body">
              {report.drilldown.unitKey !== 'OTHER_INCOME' && (
                <div className="fin-info-strip">
                  <span>人工工资社保 <strong>¥{formatMoney(report.drilldown.groupSummary.staffPayroll)}</strong></span>
                  <span>房租扣点物业水电 <strong>¥{formatMoney(report.drilldown.groupSummary.rentUtility)}</strong></span>
                  <span>其他经营费用 <strong>¥{formatMoney(report.drilldown.groupSummary.otherExpense)}</strong></span>
                </div>
              )}
              <div className="fin-table-wrap" style={{ border: '1px solid var(--ca-line)', borderRadius: 4 }}>
                <table className="fin-table">
                  <thead>
                    <tr><th>日期</th><th>单据编号</th><th>项目</th><th>用途说明</th><th className="fin-num">金额</th></tr>
                  </thead>
                  <tbody>
                    {report.drilldown.items.map((item, idx) => (
                      <tr key={`${item.documentId}-${idx}`}>
                        <td>{item.businessDate}</td>
                        <td><button type="button" className="fin-link-btn" onClick={() => onNavigate(`finance/bookkeeping/doc/${encodeURIComponent(item.documentId)}`)}>{item.number}</button></td>
                        <td>{item.categoryName}</td>
                        <td className="fin-wrap fin-muted">{item.purpose ?? '—'}</td>
                        <td className={`fin-num ${Number(item.amount) < 0 ? 'fin-neg' : ''}`}>
                          {Number(item.amount) < 0 ? `-¥${formatMoney(Math.abs(Number(item.amount)))}` : `¥${formatMoney(item.amount)}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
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
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string') {
            map.set(item[0], item[1]);
            pendingDebtKeysMemory.set(item[0], item[1]);
          }
        }
      }
    }
  } catch { /* ignore storage errors in restricted environments */ }
  return map;
}

function writePendingDebtKeys(map: Map<string, string>): void {
  pendingDebtKeysMemory.clear();
  const entries = Array.from(map.entries()).slice(-50);
  for (const [k, v] of entries) pendingDebtKeysMemory.set(k, v);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(PENDING_DEBT_KEYS_STORAGE, JSON.stringify(entries));
    }
  } catch { /* ignore storage errors */ }
}

function getOrCreatePendingDebtKey(sig: string, newRequestKey: () => string): string {
  const map = readPendingDebtKeys();
  const existing = map.get(sig);
  if (existing) return existing;
  const created = newRequestKey();
  map.set(sig, created);
  writePendingDebtKeys(map);
  return created;
}

function clearPendingDebtKey(sig: string): void {
  const map = readPendingDebtKeys();
  if (map.delete(sig)) writePendingDebtKeys(map);
}

/* ============================================================================
 * 2. 往来对账表 (全部 / 供应商 / 客户 + 740px 微信账单式 6 列明细抽屉 + 登记欠账弹窗)
 * ============================================================================ */
export function FinanceReconciliationPage(props: FinanceReportCommonProps) {
  const { client, createWorkbook, newRequestKey, onAccessFailure, onNavigate, notify } = props;
  const [partyKind, setPartyKind] = useState<FinancePartyKind | 'ALL'>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');
  const [onlyNonZero, setOnlyNonZero] = useState(true);
  const [applied, setApplied] = useState({ dateFrom: '', dateTo: '', search: '' });

  const [report, setReport] = useState<PartyReconciliationReport | null>(null);
  const [refs, setRefs] = useState<FinanceReferencesResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Selected party detail drawer
  const [selectedParty, setSelectedParty] = useState<PartyReconciliationRow | null>(null);
  const [statement, setStatement] = useState<PartyStatementReport | null>(null);
  const [stmtLoading, setStmtLoading] = useState(false);
  const stmtReqSeqRef = useRef(0);
  const loadReqSeqRef = useRef(0);

  // Debt records drawer (欠账记录)
  const [debtListOpen, setDebtListOpen] = useState(false);
  const [debtRecords, setDebtRecords] = useState<readonly FinanceDocumentListItem[]>([]);

  // Debt adjustment modal (登记欠账)
  const [debtModalOpen, setDebtModalOpen] = useState(false);
  const [debtEditing, setDebtEditing] = useState<{
    id: string;
    version: number;
    number: string;
    origPartyKey: string;
    origSignedDelta: number;
  } | null>(null);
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
    } else {
      setError('加载往来对账失败');
    }
  }, [onAccessFailure]);

  const load = useCallback(async () => {
    const reqSeq = ++loadReqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [rep, rf] = await Promise.all([
        client.queryPartyReconciliation({
          partyKind,
          search: applied.search,
          dateFrom: applied.dateFrom || null,
          dateTo: applied.dateTo || null,
          onlyNonZero,
        }),
        client.readReferences(),
      ]);
      if (reqSeq !== loadReqSeqRef.current) return;
      setReport(rep);
      setRefs(rf);
    } catch (err) {
      if (reqSeq !== loadReqSeqRef.current) return;
      handleErr(err);
    } finally {
      if (reqSeq === loadReqSeqRef.current) setLoading(false);
    }
  }, [client, partyKind, applied, onlyNonZero, handleErr]);

  useEffect(() => { void load(); }, [load]);

  const loadStatement = useCallback(async (row: PartyReconciliationRow) => {
    const reqSeq = ++stmtReqSeqRef.current;
    setSelectedParty(row);
    setStatement(null);
    setStmtLoading(true);
    try {
      const res = await client.queryPartyStatement({
        partyKind: row.partyKind,
        partyId: row.partyId,
        dateFrom: applied.dateFrom || null,
        dateTo: applied.dateTo || null,
      });
      if (reqSeq !== stmtReqSeqRef.current) return;
      setStatement(res);
    } catch (err) {
      if (reqSeq !== stmtReqSeqRef.current) return;
      handleErr(err);
    } finally {
      if (reqSeq === stmtReqSeqRef.current) setStmtLoading(false);
    }
  }, [client, applied, handleErr]);

  const loadDebtList = useCallback(async () => {
    try {
      const res = await client.listDocuments({ docKind: 'PARTY_ADJUST', status: 'ALL', page: 1, pageSize: 100 });
      setDebtRecords(res.items);
    } catch (err) {
      handleErr(err);
    }
  }, [client, handleErr]);

  const openDebtModal = (presetParty?: { kind: FinancePartyKind; id: string } | null) => {
    setDebtEditing(null);
    const pk = presetParty ? `${presetParty.kind}:${presetParty.id}` : '';
    setDebtPartyKey(pk);
    setDebtDirection(presetParty?.kind === 'SUPPLIER' ? 'PAYABLE_UP' : 'RECEIVABLE_UP');
    setDebtDate(todayIso());
    setDebtAmount('');
    setDebtNote('');
    setDebtModalOpen(true);
  };

  const openEditDebt = async (docId: string) => {
    try {
      const detail = await client.getDocumentDetail(docId);
      const origPartyKey = detail.partyKind && detail.partyId ? `${detail.partyKind}:${detail.partyId}` : '';
      const origDir = detail.adjustDirection ?? 'RECEIVABLE_UP';
      const origAmt = Number(detail.totalAmount);
      const origSignedDelta = detail.status === 'APPROVED' && Number.isFinite(origAmt)
        ? ((origDir === 'RECEIVABLE_UP' || origDir === 'PAYABLE_DOWN') ? origAmt : -origAmt)
        : 0;
      setDebtEditing({ id: detail.id, version: detail.version, number: detail.number, origPartyKey, origSignedDelta });
      setDebtPartyKey(origPartyKey);
      setDebtDirection(origDir);
      setDebtDate(detail.businessDate);
      setDebtAmount(detail.totalAmount);
      setDebtNote(detail.note ?? '');
      setDebtModalOpen(true);
    } catch (err) {
      handleErr(err);
    }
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
    setDebtBusy(true);
    setError(null);
    try {
      const res = await client.executeDocumentCommand({
        action: 'SAVE_AND_APPROVE',
        requestKey,
        id: debtEditing?.id ?? null,
        expectedVersion: debtEditing?.version ?? null,
        values: {
          docKind: 'PARTY_ADJUST',
          businessDate: debtDate,
          partyKind: pk as FinancePartyKind,
          partyId: pid!,
          adjustDirection: debtDirection,
          scopeKind: null,
          hallId: null,
          fromAccountId: null,
          toAccountId: null,
          totalAmount: formattedAmt,
          discountAmount: '0.00',
          note: debtNote.trim() || null,
          lines: [],
          settlements: [],
        },
      });
      clearPendingDebtKey(debtSlot);
      activeDebtSlotRef.current = null;
      setUncertainDebt(false);
      notify(`已保存欠账单 ${res.number}`);
      setDebtModalOpen(false);
      await load();
      if (selectedParty) await loadStatement(selectedParty);
      if (debtListOpen) await loadDebtList();
    } catch (err) {
      // Only discard idempotency key on deterministic non-idempotency client rejections; keep on network, aborted, 5xx/502/504, or IDEMPOTENCY_CONFLICT
      const isClientReject =
        err instanceof FinanceHttpError &&
        err.code !== 'IDEMPOTENCY_CONFLICT' &&
        (err.kind === 'invalid' || err.kind === 'conflict' || err.kind === 'not-found' || err.kind === 'unauthenticated' || err.kind === 'forbidden');
      if (isClientReject) {
        clearPendingDebtKey(debtSlot);
        activeDebtSlotRef.current = null;
        setUncertainDebt(false);
      } else {
        setUncertainDebt(true);
      }
      handleErr(err);
    } finally {
      setDebtBusy(false);
    }
  };

  const deleteDebt = async () => {
    if (!debtEditing || debtBusy) return;
    setDebtBusy(true);
    try {
      await client.executeDocumentCommand({
        action: 'VOID',
        requestKey: newRequestKey(),
        id: debtEditing.id,
        expectedVersion: debtEditing.version,
      });
      notify(`已删除欠账单 ${debtEditing.number}`);
      setDebtModalOpen(false);
      await load();
      if (selectedParty) await loadStatement(selectedParty);
      if (debtListOpen) await loadDebtList();
    } catch (err) {
      handleErr(err);
    } finally {
      setDebtBusy(false);
    }
  };

  const exportSummary = async () => {
    if (!report) return;
    const rows: string[][] = [
      ['类型', '编码', '往来单位', '期初结余', '本期变动', '当前结余'],
      ...report.rows.map(r => [PARTY_KIND_LABELS[r.partyKind], r.code, r.name, formatSignedBalance(r.openingNetReceivable).text, r.periodNetDelta, formatSignedBalance(r.closingNetReceivable).text]),
    ];
    await downloadFinanceWorkbook(createWorkbook, rows, '往来对账汇总', `往来对账汇总_${todayIso()}.xlsx`);
  };

  const exportStatement = async () => {
    if (!statement) return;
    const rows: string[][] = [
      ['日期', '单据类型', '单据编号', '备注', '变动', '折让', '结余'],
      ...statement.entries.map(e => [e.businessDate, statementSourceLabel(e.sourceKind), e.number, e.summary, formatPartyChange(e, statement.partyKind).text, e.discountAmount, formatSignedBalance(e.runningNetReceivable).text]),
    ];
    await downloadFinanceWorkbook(createWorkbook, rows, `${statement.partyName}对账单`, `${statement.partyName}_往来对账单_${todayIso()}.xlsx`);
  };

  const debtPartyObj = refs?.parties.find(p => `${p.kind}:${p.id}` === debtPartyKey);
  const debtAmtNum = Number(debtAmount.trim());
  const debtPreviewAfter = (() => {
    if (!debtPartyObj || !Number.isFinite(debtAmtNum) || debtAmtNum <= 0) return null;
    const cur = Number(debtPartyObj.netReceivable);
    const prevContribution = debtEditing && debtEditing.origPartyKey === debtPartyKey ? debtEditing.origSignedDelta : 0;
    const delta = (debtDirection === 'RECEIVABLE_UP' || debtDirection === 'PAYABLE_DOWN') ? debtAmtNum : -debtAmtNum;
    return formatSignedBalance((cur - prevContribution + delta).toFixed(2)).text;
  })();

  return (
    <section className="fin-workbench">
      <div className="fin-head">
        <h1>往来对账表</h1>
        <div className="fin-actions">
          <button type="button" className="btn" onClick={() => { setDebtListOpen(true); void loadDebtList(); }}>
            欠账记录（{report?.summary.debtAdjustCount ?? 0}）
          </button>
          <button type="button" className="btn primary" onClick={() => openDebtModal(null)}>+ 登记欠账</button>
          <button type="button" className="btn" disabled={!report} onClick={() => void exportSummary()}>导出汇总</button>
        </div>
      </div>

      <div className="fin-filters">
        <div className="fin-field" style={{ minWidth: 'auto' }}>
          <label>往来类型</label>
          <div className="fin-seg">
            {([['ALL', '全部'], ['SUPPLIER', '供应商'], ['CUSTOMER', '客户']] as const).map(([k, label]) => (
              <button key={k} type="button" className={`fin-seg-btn ${partyKind === k ? 'active' : ''}`} onClick={() => setPartyKind(k)}>{label}</button>
            ))}
          </div>
        </div>
        <div className="fin-field">
          <label>开始日期</label>
          <input type="date" className="fin-input" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
        </div>
        <div className="fin-field">
          <label>结束日期</label>
          <input type="date" className="fin-input" value={dateTo} onChange={e => setDateTo(e.target.value)} />
        </div>
        <div className="fin-field grow">
          <label>搜索往来单位</label>
          <input className="fin-input" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') setApplied({ dateFrom, dateTo, search }); }} placeholder="输入编码或名称" />
        </div>
        <label className="fin-check-label">
          <input type="checkbox" checked={onlyNonZero} onChange={e => setOnlyNonZero(e.target.checked)} />
          仅看有余额或变动
        </label>
        <div className="fin-filter-actions">
          <button type="button" className="btn primary" onClick={() => setApplied({ dateFrom, dateTo, search })}>查询</button>
          <button type="button" className="btn" onClick={() => { setDateFrom(''); setDateTo(''); setSearch(''); setApplied({ dateFrom: '', dateTo: '', search: '' }); }}>重置</button>
        </div>
      </div>

      {error && <div className="fin-impact-bar error" style={{ margin: '10px 16px 0' }}>{error}</div>}

      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead>
            <tr>
              <th>类型</th><th>编码</th><th>往来单位</th><th className="fin-num">期初结余</th><th className="fin-num">本期变动</th><th>当前结余</th><th>操作</th>
            </tr>
          </thead>
          <tbody>
            {loading && !report ? (
              <tr><td colSpan={7} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>正在计算往来余额…</td></tr>
            ) : !report || report.rows.length === 0 ? (
              <tr><td colSpan={7} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>暂无符合条件的往来单位</td></tr>
            ) : report.rows.map(row => {
              const openBal = formatSignedBalance(row.openingNetReceivable);
              const closeBal = formatSignedBalance(row.closingNetReceivable);
              const periodNum = Number(row.periodNetDelta);
              return (
                <tr key={`${row.partyKind}:${row.partyId}`} className={selectedParty?.partyId === row.partyId && selectedParty?.partyKind === row.partyKind ? 'fin-selected-row' : ''}>
                  <td><span className={`fin-tag ${row.partyKind === 'SUPPLIER' ? 'amber' : 'gray'}`}>{PARTY_KIND_LABELS[row.partyKind]}</span></td>
                  <td className="fin-muted">{row.code}</td>
                  <td><strong>{row.name}</strong></td>
                  <td className="fin-num">{openBal.shortText}</td>
                  <td className={`fin-num ${periodNum > 0 ? 'fin-pos' : periodNum < 0 ? 'fin-neg' : 'fin-muted'}`}>
                    {periodNum === 0 ? '—' : `${periodNum > 0 ? '+' : '-'}¥${formatMoney(Math.abs(periodNum))}`}
                  </td>
                  <td>
                    <span className={`fin-tag ${closeBal.tone === 'payable' ? 'red' : closeBal.tone === 'receivable' ? 'blue' : 'gray'}`}>
                      {closeBal.text}
                    </span>
                  </td>
                  <td><button type="button" className="fin-link-btn" onClick={() => void loadStatement(row)}>对账明细</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {report && (
        <div className="fin-foot">
          <div className="fin-totals">
            <span>共 <strong>{report.summary.activePartyCount}</strong> 户有余额</span>
            <span>我欠供应商 <strong className="fin-neg">¥{formatMoney(report.summary.totalSupplierPayable)}</strong></span>
            <span>客户欠我 <strong className="fin-blue">¥{formatMoney(report.summary.totalCustomerReceivable)}</strong></span>
          </div>
        </div>
      )}

      {/* 740px 微信账单式 6 列往来对账明细抽屉 */}
      {selectedParty && (
        <div className="fin-drawer-backdrop" onClick={() => { ++stmtReqSeqRef.current; setSelectedParty(null); setStatement(null); }}>
          <div className="fin-drawer" onClick={e => e.stopPropagation()}>
            <div className="fin-drawer-head">
              <h2>
                {selectedParty.name} · 往来对账明细
                {statement && (
                  <span className={`fin-tag ${formatSignedBalance(statement.closingNetReceivable).tone === 'payable' ? 'red' : formatSignedBalance(statement.closingNetReceivable).tone === 'receivable' ? 'blue' : 'gray'}`}>
                    当前：{formatSignedBalance(statement.closingNetReceivable).text}
                  </span>
                )}
              </h2>
              <div className="fin-actions">
                <button type="button" className="btn primary" onClick={() => openDebtModal({ kind: selectedParty.partyKind, id: selectedParty.partyId })}>+ 登记欠账</button>
                <button type="button" className="btn" disabled={!statement} onClick={() => void exportStatement()}>导出对账单</button>
                <button type="button" className="btn" onClick={() => { ++stmtReqSeqRef.current; setSelectedParty(null); setStatement(null); }}>✕</button>
              </div>
            </div>
            <div className="fin-drawer-body">
              {stmtLoading ? (
                <div className="fin-muted" style={{ padding: 24, textAlign: 'center' }}>正在加载对账明细…</div>
              ) : !statement ? (
                <div className="fin-muted" style={{ padding: 24, textAlign: 'center' }}>对账明细加载失败，请重试</div>
              ) : (
                <>
                  <div className="fin-info-strip">
                    <span>编码 <strong>{statement.partyCode}</strong></span>
                    <span>类型 <strong>{PARTY_KIND_LABELS[statement.partyKind]}</strong></span>
                    <span>期初 <strong>{formatSignedBalance(statement.openingNetReceivable).shortText}</strong></span>
                    <span>本期新增欠款 <strong>¥{formatMoney(statement.periodIncreaseDebt)}</strong></span>
                    <span>本期{statement.partyKind === 'CUSTOMER' ? '已收' : '已付'} <strong className="fin-pos">¥{formatMoney(statement.periodSettled)}</strong></span>
                  </div>
                  <div className="fin-table-wrap" style={{ border: '1px solid var(--ca-line)', borderRadius: 4 }}>
                    <table className="fin-table">
                      <thead>
                        <tr><th>日期</th><th>单据类型</th><th>单据编号</th><th>备注</th><th className="fin-num">变动</th><th className="fin-num">结余</th></tr>
                      </thead>
                      <tbody>
                        {statement.entries.length === 0 ? (
                          <tr><td colSpan={6} className="fin-muted" style={{ textAlign: 'center', padding: 24 }}>本期暂无往来变动</td></tr>
                        ) : statement.entries.map((entry, idx) => {
                          const chg = formatPartyChange(entry, statement.partyKind);
                          const bal = formatSignedBalance(entry.runningNetReceivable);
                          const hasDisc = Number(entry.discountAmount) > 0;
                          return (
                            <tr key={`${entry.number}-${idx}`}>
                              <td>{entry.businessDate}</td>
                              <td>{statementSourceLabel(entry.sourceKind)}</td>
                              <td>
                                {entry.documentId && entry.sourceKind === 'PARTY_ADJUST' ? (
                                  <button type="button" className="fin-link-btn" onClick={() => void openEditDebt(entry.documentId!)}>{entry.number}</button>
                                ) : entry.documentId && (entry.sourceKind === 'PAYMENT' || entry.sourceKind === 'RECEIPT' || entry.sourceKind === 'EXPENSE') ? (
                                  <button type="button" className="fin-link-btn" onClick={() => onNavigate(`finance/bookkeeping/doc/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button>
                                ) : entry.documentId && entry.sourceKind === 'SALES' ? (
                                  <button type="button" className="fin-link-btn" onClick={() => onNavigate(`sales/view/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button>
                                ) : (
                                  <span>{entry.number}</span>
                                )}
                              </td>
                              <td className="fin-wrap fin-muted">{entry.summary}</td>
                              <td className={`fin-num ${chg.cls}`}>
                                {chg.text}
                                {hasDisc && <span className="fin-sub-note">{chg.discountPrefix ?? '含折让'}{formatMoney(entry.discountAmount)}</span>}
                              </td>
                              <td className={`fin-num ${bal.tone === 'payable' ? 'fin-neg' : bal.tone === 'receivable' ? 'fin-blue' : 'fin-muted'}`}>
                                {bal.shortText}
                              </td>
                            </tr>
                          );
                        })}
                        {statement.entries.length > 0 && (
                          <tr className="fin-total-row">
                            <td colSpan={4}>期间合计（共 {statement.entries.length} 笔）</td>
                            <td className="fin-num">净变动 {Number(statement.periodNetDelta) >= 0 ? '+' : ''}{formatMoney(statement.periodNetDelta)}</td>
                            <td className={`fin-num ${formatSignedBalance(statement.closingNetReceivable).tone === 'payable' ? 'fin-neg' : 'fin-blue'}`}>
                              {formatSignedBalance(statement.closingNetReceivable).shortText}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 欠账记录抽屉 */}
      {debtListOpen && (
        <div className="fin-drawer-backdrop" onClick={() => setDebtListOpen(false)}>
          <div className="fin-drawer" onClick={e => e.stopPropagation()}>
            <div className="fin-drawer-head">
              <h2>欠账记录 <span className="fin-tag gray">{debtRecords.length} 笔</span></h2>
              <div className="fin-actions">
                <button type="button" className="btn primary" onClick={() => openDebtModal(null)}>+ 登记欠账</button>
                <button type="button" className="btn" onClick={() => setDebtListOpen(false)}>✕</button>
              </div>
            </div>
            <div className="fin-drawer-body">
              <div className="fin-table-wrap" style={{ border: '1px solid var(--ca-line)', borderRadius: 4 }}>
                <table className="fin-table">
                  <thead><tr><th>日期</th><th>单据编号</th><th>往来单位</th><th>方向</th><th className="fin-num">金额</th><th>备注</th><th>操作</th></tr></thead>
                  <tbody>
                    {debtRecords.length === 0 ? (
                      <tr><td colSpan={7} className="fin-muted" style={{ textAlign: 'center', padding: 24 }}>暂无欠账记录</td></tr>
                    ) : debtRecords.map(d => (
                      <tr key={d.id}>
                        <td>{d.businessDate}</td>
                        <td><button type="button" className="fin-link-btn" onClick={() => void openEditDebt(d.id)}>{d.number}</button></td>
                        <td>{d.partyName ?? '—'}</td>
                        <td>{d.adjustDirection ? ADJUST_DIRECTION_LABELS[d.adjustDirection].split('（')[0] : '—'}</td>
                        <td className="fin-num">¥{formatMoney(d.totalAmount)}</td>
                        <td className="fin-wrap fin-muted">{d.note ?? '—'}</td>
                        <td><button type="button" className="fin-link-btn" onClick={() => void openEditDebt(d.id)}>编辑</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 独立居中「登记欠账」弹窗 */}
      {debtModalOpen && (
        <div className="fin-modal-backdrop" onClick={() => !debtBusy && !uncertainDebt && setDebtModalOpen(false)}>
          <div className="fin-modal" onClick={e => e.stopPropagation()}>
            <div className="fin-modal-head">
              <h3>{debtEditing ? `编辑欠账单 ${debtEditing.number}` : '登记欠账'} <span className="fin-tag gray">不动银行账户</span></h3>
              <button type="button" className="btn" disabled={debtBusy || uncertainDebt} onClick={() => setDebtModalOpen(false)}>✕</button>
            </div>
            <div className="fin-modal-body">
              {uncertainDebt && (
                <div className="fin-impact-bar error" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span>上次提交结果待确认：表单已锁定为原内容，请点击「重试保存」取回结果；若确认已入账可放弃关闭。</span>
                  <button
                    type="button"
                    className="btn"
                    disabled={debtBusy}
                    onClick={() => {
                      if (activeDebtSlotRef.current) {
                        clearPendingDebtKey(activeDebtSlotRef.current);
                        activeDebtSlotRef.current = null;
                      }
                      setUncertainDebt(false);
                      setError(null);
                      setDebtModalOpen(false);
                      void load();
                    }}
                  >
                    放弃并刷新
                  </button>
                </div>
              )}
              <fieldset disabled={debtBusy || uncertainDebt} style={{ border: 0, padding: 0, margin: 0, minWidth: 0, display: 'contents' }}>
              <div className="fin-grid-2">
                <div className="fin-field">
                  <label>* 往来单位</label>
                  <select className="fin-select" value={debtPartyKey} onChange={e => {
                    const next = e.target.value;
                    setDebtPartyKey(next);
                    if (!debtEditing) setDebtDirection(next.startsWith('SUPPLIER:') ? 'PAYABLE_UP' : 'RECEIVABLE_UP');
                  }}>
                    <option value="">请选择往来单位</option>
                    {refs?.parties.map(p => (
                      <option key={`${p.kind}:${p.id}`} value={`${p.kind}:${p.id}`}>
                        [{PARTY_KIND_LABELS[p.kind]}] {p.code} · {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="fin-field">
                  <label>* 单据日期</label>
                  <input type="date" className="fin-input" value={debtDate} onChange={e => setDebtDate(e.target.value)} />
                </div>
              </div>
              <div className="fin-grid-2">
                <div className="fin-field">
                  <label>* 欠款方向</label>
                  <select className="fin-select" value={debtDirection} onChange={e => setDebtDirection(e.target.value as FinanceAdjustDirection)}>
                    {(Object.entries(ADJUST_DIRECTION_LABELS) as [FinanceAdjustDirection, string][]).map(([k, label]) => (
                      <option key={k} value={k}>{label}</option>
                    ))}
                  </select>
                </div>
                <div className="fin-field">
                  <label>* 金额</label>
                  <input className="fin-input fin-num" value={debtAmount} onChange={e => setDebtAmount(e.target.value)} placeholder="0.00" />
                </div>
              </div>
              <div className="fin-field">
                <label>备注说明</label>
                <input className="fin-input" value={debtNote} onChange={e => setDebtNote(e.target.value)} placeholder="如 代缴社保、坏账免除、质量扣款" />
              </div>
              </fieldset>
              <div className="fin-impact-bar">
                <span>
                  {debtPreviewAfter
                    ? <>保存后：不动任何银行账户 ｜「{debtPartyObj?.name}」变更后为 <strong>{debtPreviewAfter}</strong></>
                    : '仅调整往来欠款余额，永远不改银行账户余额'}
                </span>
              </div>
            </div>
            <div className="fin-modal-foot">
              {debtEditing && (
                <button type="button" className="btn" style={{ color: 'var(--ca-critical)', marginRight: 'auto' }} disabled={debtBusy || uncertainDebt} onClick={() => void deleteDebt()}>删除</button>
              )}
              <button type="button" className="btn" disabled={debtBusy || uncertainDebt} onClick={() => setDebtModalOpen(false)}>取消</button>
              <button type="button" className="btn primary" disabled={debtBusy} onClick={() => void submitDebt()}>{debtBusy ? '保存中…' : uncertainDebt ? '重试保存' : '保存'}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/* ============================================================================
 * 3. 资金余额与流水 (默认隐藏无动账零余额 + 740px 微信账单式 6 列流水 + 商场按日汇总销货)
 * ============================================================================ */
export function FinanceAccountsPage(props: FinanceReportCommonProps) {
  const { client, createWorkbook, onAccessFailure, onNavigate } = props;
  const [group, setGroup] = useState<FundAccountGroup | 'ALL'>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');
  const [onlyNonZero, setOnlyNonZero] = useState(true);
  const [applied, setApplied] = useState({ dateFrom: '', dateTo: '', search: '' });

  const [report, setReport] = useState<FundAccountSummaryReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [collapseDailySales, setCollapseDailySales] = useState(true);
  const [ledger, setLedger] = useState<FundAccountLedgerReport | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [expandedDays, setExpandedDays] = useState<Record<string, readonly FundAccountSalesDayItem[] | 'loading'>>({});
  const ledgerReqSeqRef = useRef(0);
  const loadReqSeqRef = useRef(0);

  const handleErr = useCallback((err: unknown) => {
    if (err instanceof FinanceHttpError) {
      if (err.kind === 'aborted') return;
      if (err.kind === 'unauthenticated' || err.kind === 'forbidden') { onAccessFailure(err.kind); return; }
      setError(err.message);
    } else {
      setError('加载资金余额失败');
    }
  }, [onAccessFailure]);

  const load = useCallback(async () => {
    const reqSeq = ++loadReqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await client.queryFundAccountSummary({
        group,
        search: applied.search,
        dateFrom: applied.dateFrom || null,
        dateTo: applied.dateTo || null,
        onlyNonZero,
      });
      if (reqSeq !== loadReqSeqRef.current) return;
      setReport(res);
    } catch (err) {
      if (reqSeq !== loadReqSeqRef.current) return;
      handleErr(err);
    } finally {
      if (reqSeq === loadReqSeqRef.current) setLoading(false);
    }
  }, [client, group, applied, onlyNonZero, handleErr]);

  useEffect(() => { void load(); }, [load]);

  const loadLedger = useCallback(async (accId: string, collapse: boolean) => {
    const reqSeq = ++ledgerReqSeqRef.current;
    setSelectedAccountId(accId);
    setLedger(null);
    setLedgerLoading(true);
    setExpandedDays({});
    try {
      const res = await client.queryFundAccountLedger({
        accountId: accId,
        dateFrom: applied.dateFrom || null,
        dateTo: applied.dateTo || null,
        collapseDailySales: collapse,
      });
      if (reqSeq !== ledgerReqSeqRef.current) return;
      setLedger(res);
    } catch (err) {
      if (reqSeq !== ledgerReqSeqRef.current) return;
      handleErr(err);
    } finally {
      if (reqSeq === ledgerReqSeqRef.current) setLedgerLoading(false);
    }
  }, [client, applied, handleErr]);

  const toggleDay = async (day: string) => {
    if (!selectedAccountId) return;
    const reqSeq = ledgerReqSeqRef.current;
    if (expandedDays[day]) {
      setExpandedDays(prev => { const next = { ...prev }; delete next[day]; return next; });
      return;
    }
    setExpandedDays(prev => ({ ...prev, [day]: 'loading' }));
    try {
      const items = await client.queryFundAccountSalesDay({ accountId: selectedAccountId, businessDate: day });
      if (reqSeq !== ledgerReqSeqRef.current) return;
      setExpandedDays(prev => ({ ...prev, [day]: items }));
    } catch (err) {
      if (reqSeq !== ledgerReqSeqRef.current) return;
      setExpandedDays(prev => { const next = { ...prev }; delete next[day]; return next; });
      handleErr(err);
    }
  };

  const exportSummary = async () => {
    if (!report) return;
    const rows: string[][] = [
      ['分组', '账号名称', '期初余额', '本期流入', '本期流出', '期末余额'],
      ...report.rows.map(r => [ACCOUNT_GROUP_LABELS[r.group], r.accountName, r.openingBalance, r.periodInflow, r.periodOutflow, r.closingBalance]),
    ];
    await downloadFinanceWorkbook(createWorkbook, rows, '资金余额汇总', `资金余额汇总_${todayIso()}.xlsx`);
  };

  const exportLedger = async () => {
    if (!ledger) return;
    const rows: string[][] = [
      ['日期', '类型', '单据编号', '对方/摘要', '变动', '余额'],
      ...ledger.entries.map(e => [e.businessDate, fundSourceLabel(e.sourceKind), e.number, e.counterpartyOrSummary, e.delta, e.runningBalance]),
    ];
    await downloadFinanceWorkbook(createWorkbook, rows, `${ledger.accountName}流水`, `${ledger.accountName}_流水_${todayIso()}.xlsx`);
  };

  return (
    <section className="fin-workbench">
      <div className="fin-head">
        <h1>资金余额与流水</h1>
        <div className="fin-actions">
          <button type="button" className="btn" disabled={!report} onClick={() => void exportSummary()}>导出汇总</button>
        </div>
      </div>

      <div className="fin-filters">
        <div className="fin-field" style={{ minWidth: 'auto' }}>
          <label>账户分组</label>
          <div className="fin-seg">
            {([['ALL', '全部账户'], ['BANK_PUBLIC', '对公与银行卡'], ['WECHAT_ALIPAY_CASH', '微信支付宝现金'], ['MALL_COUNTER', '商场收银台(9xxxx)']] as const).map(([k, label]) => (
              <button key={k} type="button" className={`fin-seg-btn ${group === k ? 'active' : ''}`} onClick={() => setGroup(k)}>{label}</button>
            ))}
          </div>
        </div>
        <div className="fin-field">
          <label>开始日期</label>
          <input type="date" className="fin-input" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
        </div>
        <div className="fin-field">
          <label>结束日期</label>
          <input type="date" className="fin-input" value={dateTo} onChange={e => setDateTo(e.target.value)} />
        </div>
        <div className="fin-field grow">
          <label>账户搜索</label>
          <input className="fin-input" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') setApplied({ dateFrom, dateTo, search }); }} placeholder="输入账号编码或名称" />
        </div>
        <label className="fin-check-label">
          <input type="checkbox" checked={onlyNonZero} onChange={e => setOnlyNonZero(e.target.checked)} />
          隐藏无动账零余额
        </label>
        <div className="fin-filter-actions">
          <button type="button" className="btn primary" onClick={() => setApplied({ dateFrom, dateTo, search })}>查询</button>
          <button type="button" className="btn" onClick={() => { setDateFrom(''); setDateTo(''); setSearch(''); setApplied({ dateFrom: '', dateTo: '', search: '' }); }}>重置</button>
        </div>
      </div>

      {error && <div className="fin-impact-bar error" style={{ margin: '10px 16px 0' }}>{error}</div>}

      <div className="fin-table-wrap">
        <table className="fin-table">
          <thead>
            <tr><th>分组</th><th>账号名称</th><th className="fin-num">期初余额</th><th className="fin-num">本期流入</th><th className="fin-num">本期流出</th><th className="fin-num">期末余额</th><th>操作</th></tr>
          </thead>
          <tbody>
            {loading && !report ? (
              <tr><td colSpan={7} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>正在计算账户余额…</td></tr>
            ) : !report || report.rows.length === 0 ? (
              <tr><td colSpan={7} className="fin-muted" style={{ textAlign: 'center', padding: 28 }}>暂无符合条件的资金账户</td></tr>
            ) : report.rows.map(row => (
              <tr key={row.accountId} className={selectedAccountId === row.accountId ? 'fin-selected-row' : ''}>
                <td>
                  <span className={`fin-tag ${row.group === 'BANK_PUBLIC' ? 'blue' : row.group === 'WECHAT_ALIPAY_CASH' ? 'green' : 'amber'}`}>
                    {ACCOUNT_GROUP_LABELS[row.group]}
                  </span>
                </td>
                <td>
                  <strong>{row.accountName}</strong>
                  {!row.enabled && <span className="fin-tag gray" style={{ marginLeft: 6 }}>已停用</span>}
                </td>
                <td className="fin-num">¥{formatMoney(row.openingBalance)}</td>
                <td className="fin-num fin-pos">{Number(row.periodInflow) > 0 ? `¥${formatMoney(row.periodInflow)}` : <span className="fin-muted">—</span>}</td>
                <td className="fin-num fin-neg">{Number(row.periodOutflow) > 0 ? `¥${formatMoney(row.periodOutflow)}` : <span className="fin-muted">—</span>}</td>
                <td className="fin-num"><strong>¥{formatMoney(row.closingBalance)}</strong></td>
                <td><button type="button" className="fin-link-btn" onClick={() => void loadLedger(row.accountId, collapseDailySales)}>查看流水</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {report && (
        <div className="fin-foot">
          <div className="fin-totals">
            <span>当前展示 <strong>{report.rows.length}</strong> / {report.summary.totalAccountCount} 个账户</span>
            <span>全部资金总余额 <strong className="fin-blue">¥{formatMoney(report.summary.totalBalance)}</strong></span>
            <span>银行 <strong>¥{formatMoney(report.summary.bankPublicBalance)}</strong></span>
            <span>微信支付宝现金 <strong>¥{formatMoney(report.summary.wechatAlipayCashBalance)}</strong></span>
            <span>商场收银台(9xxxx) <strong>¥{formatMoney(report.summary.mallCounterBalance)}</strong></span>
          </div>
        </div>
      )}

      {/* 740px 微信账单式 6 列账户流水抽屉 */}
      {selectedAccountId && (
        <div className="fin-drawer-backdrop" onClick={() => { ++ledgerReqSeqRef.current; setSelectedAccountId(null); setLedger(null); setExpandedDays({}); }}>
          <div className="fin-drawer" onClick={e => e.stopPropagation()}>
            <div className="fin-drawer-head">
              <h2>
                {ledger?.accountName ?? '账户'} · 账户流水
                {ledger && <span className="fin-tag blue">余额 ¥{formatMoney(ledger.closingBalance)}</span>}
              </h2>
              <div className="fin-actions">
                <button type="button" className="btn" disabled={!ledger} onClick={() => void exportLedger()}>导出流水</button>
                <button type="button" className="btn" onClick={() => { ++ledgerReqSeqRef.current; setSelectedAccountId(null); setLedger(null); setExpandedDays({}); }}>✕</button>
              </div>
            </div>
            <div className="fin-drawer-body">
              {ledger && (
                <div className="fin-info-strip">
                  <span>期初 <strong>¥{formatMoney(ledger.openingBalance)}</strong></span>
                  <span>本期流入 <strong className="fin-pos">+¥{formatMoney(ledger.periodInflow)}</strong></span>
                  <span>本期流出 <strong className="fin-neg">-¥{formatMoney(ledger.periodOutflow)}</strong></span>
                  <span>期末 <strong className="fin-blue">¥{formatMoney(ledger.closingBalance)}</strong></span>
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div className="fin-seg">
                  <button type="button" className={`fin-seg-btn ${collapseDailySales ? 'active' : ''}`} onClick={() => { setCollapseDailySales(true); void loadLedger(selectedAccountId, true); }}>按日汇总销货</button>
                  <button type="button" className={`fin-seg-btn ${!collapseDailySales ? 'active' : ''}`} onClick={() => { setCollapseDailySales(false); void loadLedger(selectedAccountId, false); }}>逐笔明细</button>
                </div>
                <span className="fin-muted" style={{ fontSize: 12 }}>零售销货按日折叠方便对商场账，点开可穿透单笔销货单</span>
              </div>

              <div className="fin-table-wrap" style={{ border: '1px solid var(--ca-line)', borderRadius: 4 }}>
                <table className="fin-table">
                  <thead>
                    <tr><th>日期</th><th>类型</th><th>单据编号</th><th>对方 / 摘要</th><th className="fin-num">变动</th><th className="fin-num">余额</th></tr>
                  </thead>
                  <tbody>
                    {ledgerLoading || !ledger ? (
                      <tr><td colSpan={6} className="fin-muted" style={{ textAlign: 'center', padding: 24 }}>正在加载流水…</td></tr>
                    ) : ledger.entries.length === 0 ? (
                      <tr><td colSpan={6} className="fin-muted" style={{ textAlign: 'center', padding: 24 }}>本期暂无账户流水</td></tr>
                    ) : ledger.entries.map((entry, idx) => {
                      const d = Number(entry.delta);
                      const dayExpanded = entry.sourceKind === 'SALES_DAILY' ? expandedDays[entry.businessDate] : undefined;
                      return (
                        <Fragment key={`${entry.businessDate}-${entry.number}-${idx}`}>
                          <tr>
                            <td>{entry.businessDate}</td>
                            <td>
                              {entry.sourceKind === 'SALES_DAILY'
                                ? <span className="fin-tag green">销货日合计</span>
                                : fundSourceLabel(entry.sourceKind)}
                            </td>
                            <td>
                              {entry.sourceKind === 'SALES_DAILY' ? (
                                <button type="button" className="fin-link-btn" onClick={() => void toggleDay(entry.businessDate)}>
                                  {dayExpanded ? `▾ 收起 ${entry.salesCount ?? 0} 笔` : `▸ 展开 ${entry.salesCount ?? 0} 笔`}
                                </button>
                              ) : entry.documentId && entry.sourceKind === 'SALES' ? (
                                <button type="button" className="fin-link-btn" onClick={() => onNavigate(`sales/view/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button>
                              ) : entry.documentId && ['PAYMENT', 'RECEIPT', 'EXPENSE', 'OTHER_INCOME', 'ACCOUNT_TRANSFER'].includes(entry.sourceKind) ? (
                                <button type="button" className="fin-link-btn" onClick={() => onNavigate(`finance/bookkeeping/doc/${encodeURIComponent(entry.documentId!)}`)}>{entry.number}</button>
                              ) : (
                                <span>{entry.number}</span>
                              )}
                            </td>
                            <td className="fin-wrap fin-muted">{entry.counterpartyOrSummary}</td>
                            <td className={`fin-num ${d >= 0 ? 'fin-pos' : 'fin-neg'}`}>
                              {d >= 0 ? `+${formatMoney(d)}` : `-${formatMoney(Math.abs(d))}`}
                            </td>
                            <td className="fin-num">{formatMoney(entry.runningBalance)}</td>
                          </tr>
                          {dayExpanded === 'loading' && (
                            <tr className="fin-sub-row"><td colSpan={6} style={{ paddingLeft: 24 }}>正在展开 {entry.businessDate} 销货明细…</td></tr>
                          )}
                          {Array.isArray(dayExpanded) && dayExpanded.map(item => {
                            const sd = Number(item.delta);
                            return (
                              <tr key={item.salesId} className="fin-sub-row">
                                <td style={{ paddingLeft: 20 }}>↳ {item.businessTime || '当日'}</td>
                                <td>销货单</td>
                                <td><button type="button" className="fin-link-btn" onClick={() => onNavigate(`sales/view/${encodeURIComponent(item.salesId)}`)}>{item.number}</button></td>
                                <td className="fin-wrap">{item.customerName}{item.splitSummary ? `（${item.splitSummary}）` : ''}</td>
                                <td className={`fin-num ${sd >= 0 ? 'fin-pos' : 'fin-neg'}`}>{sd >= 0 ? `+${formatMoney(sd)}` : `-${formatMoney(Math.abs(sd))}`}</td>
                                <td className="fin-num fin-muted">—</td>
                              </tr>
                            );
                          })}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
