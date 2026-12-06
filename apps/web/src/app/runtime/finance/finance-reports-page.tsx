import { useEffect, useState } from 'react';
import {
  ACCOUNT_GROUP_LABELS,
  DOC_KIND_LABELS,
  FinanceHttpError,
  PARTY_KIND_LABELS,
  STAT_GROUP_LABELS,
  downloadFinanceWorkbook,
  formatMoney,
  formatSignedBalance,
  type FinanceHttpClient,
} from '../../../finance/client.ts';
import type {
  ExpenseStatsReport,
  FundAccountLedgerReport,
  FundAccountSummaryReport,
  PartyReconciliationReport,
  PartyStatementReport,
} from '../../../../../../packages/application/src/finance-ports.ts';
import type {
  FinanceDocKind,
  FinancePartyKind,
  FinanceScopeKind,
  FinanceStatGroup,
  FundAccountGroup,
} from '../../../../../../packages/domain/src/finance.ts';

type CreateWorkbookFn = (rows: readonly (readonly string[])[], title: string, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;

const SOURCE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  OPENING: '期初结转',
  PURCHASE: '采购进货',
  SALES: '销货单',
  ...DOC_KIND_LABELS,
});

const DOC_ROUTE_PREFIX: Readonly<Record<FinanceDocKind, string>> = Object.freeze({
  PAYMENT: 'finance/payments',
  RECEIPT: 'finance/receipts',
  PARTY_ADJUST: 'finance/adjustments',
  EXPENSE: 'finance/expenses',
  OTHER_INCOME: 'finance/incomes',
  ACCOUNT_TRANSFER: 'finance/transfers',
});

export interface FinanceReportCommonProps {
  readonly client: FinanceHttpClient;
  readonly createWorkbook: CreateWorkbookFn;
  readonly onAccessFailure: (kind: 'unauthenticated' | 'forbidden') => void;
  readonly onNavigate: (route: string) => void;
}

export function FinanceReconciliationPage({ client, createWorkbook, onAccessFailure, onNavigate }: FinanceReportCommonProps) {
  const [draft, setDraft] = useState({ partyKind: 'ALL' as FinancePartyKind | 'ALL', dateFrom: '', dateTo: '', search: '', onlyNonZero: true });
  const [applied, setApplied] = useState(draft);
  const [report, setReport] = useState<PartyReconciliationReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [drawer, setDrawer] = useState<PartyStatementReport | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);

  const load = async (q: typeof draft) => {
    setLoading(true); setError(null);
    try {
      const data = await client.queryPartyReconciliation({
        partyKind: q.partyKind,
        dateFrom: q.dateFrom || null,
        dateTo: q.dateTo || null,
        search: q.search.trim(),
        onlyNonZero: q.onlyNonZero,
      });
      setReport(data); setApplied(q);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) onAccessFailure(err.kind);
      setError(err instanceof Error ? err.message : '往来对账表加载失败');
    } finally { setLoading(false); }
  };

  useEffect(() => { void load(draft); }, []);

  const openStatement = async (partyKind: FinancePartyKind, partyId: string) => {
    setDrawerLoading(true);
    try {
      const data = await client.queryPartyStatement({
        partyKind, partyId, dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null,
      });
      setDrawer(data);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) onAccessFailure(err.kind);
      setError(err instanceof Error ? err.message : '读取对账明细失败');
    } finally { setDrawerLoading(false); }
  };

  const exportSummary = async () => {
    if (!report) return;
    const rows: string[][] = [
      ['往来类型', '编码', '往来单位名称', '分类', '期初净应收(+)/应付(-)', '本期增加应收/减应付', '本期增加应付/减应收', '期末净余额', '方向说明', '最近业务日期'],
      ...report.rows.map(r => {
        const b = formatSignedBalance(r.closingNetReceivable);
        return [PARTY_KIND_LABELS[r.partyKind], r.code, r.name, r.category ?? '', r.openingNetReceivable, r.periodIncreaseReceivable, r.periodIncreasePayable, r.closingNetReceivable, `${b.label} ${b.amount}`, r.lastBusinessDate ?? ''];
      }),
    ];
    await downloadFinanceWorkbook(createWorkbook, rows, '往来对账汇总', `往来对账表_${applied.dateFrom || '期初'}_${applied.dateTo || '至今'}.xlsx`);
  };

  const exportDrawer = async () => {
    if (!drawer) return;
    const rows: string[][] = [
      ['日期', '业务类型', '单据编号', '摘要', '单据金额', '抹零折让', '余额变动(+应收/-应付)', '单后滚动余额'],
      ['期初', '期初结转', '-', '期初余额', '0.00', '0.00', '0.00', drawer.openingNetReceivable],
      ...drawer.entries.map(e => [e.businessDate, SOURCE_LABELS[e.sourceKind] ?? e.sourceKind, e.number, e.summary, e.amount, e.discountAmount, e.netDelta, e.runningNetReceivable]),
    ];
    await downloadFinanceWorkbook(createWorkbook, rows, '往来对账明细', `对账单_${drawer.partyName}.xlsx`);
  };

  const openSource = (sourceKind: string, documentId: string | null) => {
    if (!documentId) return;
    if (sourceKind === 'SALES') { onNavigate(`sales/view/${encodeURIComponent(documentId)}`); return; }
    if (sourceKind in DOC_ROUTE_PREFIX) onNavigate(`${DOC_ROUTE_PREFIX[sourceKind as FinanceDocKind]}/${encodeURIComponent(documentId)}`);
  };

  return (
    <div className="fin-page" data-finance-view="reconciliation">
      <div className="fin-head">
        <div>
          <h1>往来对账表</h1>
          <div className="fin-sub">按往来单位实时汇总「滚动总余额」（正数为对方欠我方，负数为我方欠对方），点击任意单位穿透看逐笔对账单</div>
        </div>
        <div className="fin-actions">
          <button className="btn" type="button" disabled={!report || loading} onClick={() => void exportSummary()}>导出 Excel</button>
        </div>
      </div>

      <div className="fin-kpi-grid">
        <div className="fin-kpi">
          <span className="fin-kpi-label">应付供应商总额（我方欠供应商）</span>
          <span className="fin-kpi-value payable">¥{formatMoney(report?.summary.totalSupplierPayable)}</span>
        </div>
        <div className="fin-kpi">
          <span className="fin-kpi-label">应收客户及其他往来总额</span>
          <span className="fin-kpi-value receivable">¥{formatMoney(report?.summary.totalReceivable)}</span>
        </div>
        <div className="fin-kpi">
          <span className="fin-kpi-label">其他往来净额（个人/借贷/押金）</span>
          <span className="fin-kpi-value">¥{formatMoney(report?.summary.totalOtherNet)}</span>
        </div>
        <div className="fin-kpi">
          <span className="fin-kpi-label">当前展示往来户数</span>
          <span className="fin-kpi-value">{report?.summary.activePartyCount ?? 0} 户</span>
        </div>
      </div>

      <div className="fin-card">
        <div className="fin-tabs">
          {(['ALL', 'SUPPLIER', 'OTHER_PARTY', 'CUSTOMER'] as const).map(tab => (
            <button key={tab} type="button" className={`fin-tab ${draft.partyKind === tab ? 'active' : ''}`} onClick={() => { const next = { ...draft, partyKind: tab }; setDraft(next); void load(next); }}>
              {tab === 'ALL' ? '全部往来' : PARTY_KIND_LABELS[tab]}
            </button>
          ))}
        </div>
        <div className="fin-toolbar">
          <div className="fin-filters">
            <div className="fin-field"><label>开始日期</label><input className="fin-input" type="date" value={draft.dateFrom} onChange={e => setDraft(v => ({ ...v, dateFrom: e.target.value }))} /></div>
            <div className="fin-field"><label>结束日期</label><input className="fin-input" type="date" value={draft.dateTo} onChange={e => setDraft(v => ({ ...v, dateTo: e.target.value }))} /></div>
            <div className="fin-field" style={{ minWidth: 200 }}><label>往来单位关键词</label><input className="fin-input" placeholder="供应商 / 个人 / 客户名称或编码" value={draft.search} onChange={e => setDraft(v => ({ ...v, search: e.target.value }))} /></div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, height: 32, fontSize: 13 }}>
              <input type="checkbox" checked={draft.onlyNonZero} onChange={e => setDraft(v => ({ ...v, onlyNonZero: e.target.checked }))} />只看有余额或本期有发生
            </label>
          </div>
          <div className="fin-actions">
            <button className="btn primary" type="button" disabled={loading} onClick={() => void load(draft)}>查询</button>
            <button className="btn" type="button" disabled={loading} onClick={() => { const blank = { partyKind: 'ALL' as const, dateFrom: '', dateTo: '', search: '', onlyNonZero: true }; setDraft(blank); void load(blank); }}>重置</button>
          </div>
        </div>
      </div>

      {error && <div className="fin-banner danger" role="alert">{error}</div>}

      <div className="fin-card">
        <div className="fin-table-wrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>往来单位</th>
                <th>类型</th>
                <th className="fin-num">期初净余额</th>
                <th className="fin-num">本期增应收 / 减应付</th>
                <th className="fin-num">本期增应付 / 减应收</th>
                <th className="fin-num">当前滚动余额</th>
                <th>最近发生日</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {loading && <tr><td colSpan={8}>正在实时汇总往来账…</td></tr>}
              {!loading && (report?.rows.length ?? 0) === 0 && <tr><td colSpan={8}>暂无符合条件的往来余额记录。</td></tr>}
              {!loading && (report?.rows ?? []).map(r => {
                const bal = formatSignedBalance(r.closingNetReceivable);
                return (
                  <tr key={`${r.partyKind}:${r.partyId}`}>
                    <td><button type="button" className="fin-link-btn" onClick={() => void openStatement(r.partyKind, r.partyId)}><strong>{r.name}</strong></button> <span className="fin-sub">{r.code}</span></td>
                    <td>{PARTY_KIND_LABELS[r.partyKind]}{r.category ? ` · ${r.category}` : ''}</td>
                    <td className="fin-num">¥{formatMoney(r.openingNetReceivable)}</td>
                    <td className="fin-num">¥{formatMoney(r.periodIncreaseReceivable)}</td>
                    <td className="fin-num">¥{formatMoney(r.periodIncreasePayable)}</td>
                    <td className="fin-num">
                      <strong style={{ color: bal.tone === 'payable' ? '#d9534f' : bal.tone === 'receivable' ? '#165dff' : '#009a29' }}>
                        {bal.tone === 'payable' ? `应付 ¥${bal.amount}` : bal.tone === 'receivable' ? `应收 ¥${bal.amount}` : '已结清 ¥0.00'}
                      </strong>
                    </td>
                    <td>{r.lastBusinessDate ?? '—'}</td>
                    <td><button type="button" className="fin-link-btn" onClick={() => void openStatement(r.partyKind, r.partyId)}>对账明细</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {(drawer || drawerLoading) && (
        <div className="fin-drawer-backdrop" onClick={() => !drawerLoading && setDrawer(null)}>
          <div className="fin-drawer" onClick={e => e.stopPropagation()}>
            <div className="fin-drawer-head">
              <div>
                <strong>{drawer ? `${drawer.partyName} · 往来对账单` : '正在加载对账明细…'}</strong>
                {drawer && <div className="fin-sub">编码：{drawer.partyCode} · 期初 ¥{formatMoney(drawer.openingNetReceivable)} → 期末 ¥{formatMoney(drawer.closingNetReceivable)}</div>}
              </div>
              <div className="fin-actions">
                {drawer && <button className="btn" type="button" onClick={() => void exportDrawer()}>导出对账单</button>}
                <button className="btn" type="button" onClick={() => setDrawer(null)}>关闭</button>
              </div>
            </div>
            <div className="fin-drawer-body">
              {drawerLoading && <div>正在读取逐笔明细…</div>}
              {drawer && (
                <div className="fin-table-wrap">
                  <table className="fin-table">
                    <thead>
                      <tr><th>日期</th><th>业务类型</th><th>单据编号</th><th>摘要</th><th className="fin-num">金额</th><th className="fin-num">抹零折让</th><th className="fin-num">余额变动</th><th className="fin-num">单后滚动余额</th></tr>
                    </thead>
                    <tbody>
                      <tr style={{ background: '#f7f8fa' }}>
                        <td colSpan={7}><strong>期初结转余额</strong></td>
                        <td className="fin-num"><strong>¥{formatMoney(drawer.openingNetReceivable)}</strong></td>
                      </tr>
                      {drawer.entries.map((e, i) => (
                        <tr key={i}>
                          <td>{e.businessDate}</td>
                          <td>{SOURCE_LABELS[e.sourceKind] ?? e.sourceKind}{e.originKind === 'TPLUS_HISTORY' && <span className="fin-badge tplus">T+</span>}</td>
                          <td>
                            {e.documentId && (e.sourceKind === 'SALES' || e.sourceKind in DOC_ROUTE_PREFIX)
                              ? <button type="button" className="fin-link-btn" onClick={() => openSource(e.sourceKind, e.documentId)}>{e.number}</button>
                              : e.number}
                          </td>
                          <td className="fin-wrap">{e.summary}</td>
                          <td className="fin-num">¥{formatMoney(e.amount)}</td>
                          <td className="fin-num">{Number(e.discountAmount) > 0 ? `¥${formatMoney(e.discountAmount)}` : '—'}</td>
                          <td className="fin-num" style={{ color: Number(e.netDelta) < 0 ? '#d9534f' : '#165dff' }}>
                            {Number(e.netDelta) > 0 ? '+' : ''}¥{formatMoney(e.netDelta)}
                          </td>
                          <td className="fin-num"><strong>¥{formatMoney(e.runningNetReceivable)}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function FinanceAccountsPage({ client, createWorkbook, onAccessFailure, onNavigate }: FinanceReportCommonProps) {
  const [draft, setDraft] = useState({ group: 'ALL' as FundAccountGroup | 'ALL', dateFrom: '', dateTo: '', search: '', onlyNonZero: false });
  const [applied, setApplied] = useState(draft);
  const [report, setReport] = useState<FundAccountSummaryReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [drawer, setDrawer] = useState<FundAccountLedgerReport | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);

  const load = async (q: typeof draft) => {
    setLoading(true); setError(null);
    try {
      const data = await client.queryFundAccountSummary({
        group: q.group, dateFrom: q.dateFrom || null, dateTo: q.dateTo || null, search: q.search.trim(), onlyNonZero: q.onlyNonZero,
      });
      setReport(data); setApplied(q);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) onAccessFailure(err.kind);
      setError(err instanceof Error ? err.message : '资金余额表加载失败');
    } finally { setLoading(false); }
  };

  useEffect(() => { void load(draft); }, []);

  const openLedger = async (accountId: string) => {
    setDrawerLoading(true);
    try {
      const data = await client.queryFundAccountLedger({
        accountId, dateFrom: applied.dateFrom || null, dateTo: applied.dateTo || null,
      });
      setDrawer(data);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) onAccessFailure(err.kind);
      setError(err instanceof Error ? err.message : '读取账户流水失败');
    } finally { setDrawerLoading(false); }
  };

  const exportSummary = async () => {
    if (!report) return;
    const rows: string[][] = [
      ['资金账户名称', '账户分组', '结算方式', '期初余额', '本期流入', '本期流出', '当前余额'],
      ...report.rows.map(r => [r.accountName, ACCOUNT_GROUP_LABELS[r.group], r.paymentMethodName, r.openingBalance, r.periodInflow, r.periodOutflow, r.closingBalance]),
    ];
    await downloadFinanceWorkbook(createWorkbook, rows, '资金余额汇总', `资金余额表_${applied.dateFrom || '期初'}_${applied.dateTo || '至今'}.xlsx`);
  };

  const exportLedger = async () => {
    if (!drawer) return;
    const rows: string[][] = [
      ['日期', '单据类型', '单据编号', '对方/摘要', '收入(流入)', '支出(流出)', '交易后余额'],
      ['期初', '期初结转', '-', '期初余额', '0.00', '0.00', drawer.openingBalance],
      ...drawer.entries.map(e => [e.businessDate, SOURCE_LABELS[e.sourceKind] ?? e.sourceKind, e.number, e.counterpartyOrSummary, e.inflow, e.outflow, e.runningBalance]),
    ];
    await downloadFinanceWorkbook(createWorkbook, rows, '账户流水明细', `资金流水_${drawer.accountName}.xlsx`);
  };

  return (
    <div className="fin-page" data-finance-view="fund-accounts">
      <div className="fin-head">
        <div>
          <h1>资金余额与流水</h1>
          <div className="fin-sub">按账户实时核对「期初 + 流入 - 流出 = 当前余额」，点击任意银行卡或 9xxxx 商场收银台查看逐笔流水</div>
        </div>
        <div className="fin-actions">
          <button className="btn" type="button" disabled={!report || loading} onClick={() => void exportSummary()}>导出 Excel</button>
        </div>
      </div>

      <div className="fin-kpi-grid">
        <div className="fin-kpi"><span className="fin-kpi-label">全部资金账户总余额</span><span className="fin-kpi-value positive">¥{formatMoney(report?.summary.totalBalance)}</span></div>
        <div className="fin-kpi"><span className="fin-kpi-label">对公与银行卡合计</span><span className="fin-kpi-value">¥{formatMoney(report?.summary.bankPublicBalance)}</span></div>
        <div className="fin-kpi"><span className="fin-kpi-label">微信支付宝与备用金</span><span className="fin-kpi-value">¥{formatMoney(report?.summary.wechatAlipayCashBalance)}</span></div>
        <div className="fin-kpi"><span className="fin-kpi-label">商场收银台 (9xxxx) 待结算余额</span><span className="fin-kpi-value receivable">¥{formatMoney(report?.summary.mallCounterBalance)}</span></div>
      </div>

      <div className="fin-card">
        <div className="fin-tabs">
          {(['ALL', 'BANK_PUBLIC', 'WECHAT_ALIPAY_CASH', 'MALL_COUNTER'] as const).map(tab => (
            <button key={tab} type="button" className={`fin-tab ${draft.group === tab ? 'active' : ''}`} onClick={() => { const next = { ...draft, group: tab }; setDraft(next); void load(next); }}>
              {tab === 'ALL' ? '全部账户' : ACCOUNT_GROUP_LABELS[tab]}
            </button>
          ))}
        </div>
        <div className="fin-toolbar">
          <div className="fin-filters">
            <div className="fin-field"><label>开始日期</label><input className="fin-input" type="date" value={draft.dateFrom} onChange={e => setDraft(v => ({ ...v, dateFrom: e.target.value }))} /></div>
            <div className="fin-field"><label>结束日期</label><input className="fin-input" type="date" value={draft.dateTo} onChange={e => setDraft(v => ({ ...v, dateTo: e.target.value }))} /></div>
            <div className="fin-field" style={{ minWidth: 200 }}><label>账户关键词</label><input className="fin-input" placeholder="如：工行、微信、90012" value={draft.search} onChange={e => setDraft(v => ({ ...v, search: e.target.value }))} /></div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, height: 32, fontSize: 13 }}>
              <input type="checkbox" checked={draft.onlyNonZero} onChange={e => setDraft(v => ({ ...v, onlyNonZero: e.target.checked }))} />隐藏零余额且无发生账户
            </label>
          </div>
          <div className="fin-actions">
            <button className="btn primary" type="button" disabled={loading} onClick={() => void load(draft)}>查询</button>
            <button className="btn" type="button" disabled={loading} onClick={() => { const blank = { group: 'ALL' as const, dateFrom: '', dateTo: '', search: '', onlyNonZero: false }; setDraft(blank); void load(blank); }}>重置</button>
          </div>
        </div>
      </div>

      {error && <div className="fin-banner danger" role="alert">{error}</div>}

      <div className="fin-card">
        <div className="fin-table-wrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>资金账户</th>
                <th>分组</th>
                <th>结算方式</th>
                <th className="fin-num">期初余额</th>
                <th className="fin-num">本期流入 (+)</th>
                <th className="fin-num">本期流出 (-)</th>
                <th className="fin-num">当前余额</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {loading && <tr><td colSpan={8}>正在实时汇总资金账户…</td></tr>}
              {!loading && (report?.rows.length ?? 0) === 0 && <tr><td colSpan={8}>暂无符合条件的资金账户。</td></tr>}
              {!loading && (report?.rows ?? []).map(r => (
                <tr key={r.accountId}>
                  <td><button type="button" className="fin-link-btn" onClick={() => void openLedger(r.accountId)}><strong>{r.accountName}</strong></button></td>
                  <td><span className={`fin-badge ${r.group === 'MALL_COUNTER' ? 'mall' : 'void'}`}>{ACCOUNT_GROUP_LABELS[r.group]}</span></td>
                  <td>{r.paymentMethodName}</td>
                  <td className="fin-num">¥{formatMoney(r.openingBalance)}</td>
                  <td className="fin-num" style={{ color: '#009a29' }}>+¥{formatMoney(r.periodInflow)}</td>
                  <td className="fin-num" style={{ color: '#d9534f' }}>-¥{formatMoney(r.periodOutflow)}</td>
                  <td className="fin-num"><strong>¥{formatMoney(r.closingBalance)}</strong></td>
                  <td><button type="button" className="fin-link-btn" onClick={() => void openLedger(r.accountId)}>流水明细</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {(drawer || drawerLoading) && (
        <div className="fin-drawer-backdrop" onClick={() => !drawerLoading && setDrawer(null)}>
          <div className="fin-drawer" onClick={e => e.stopPropagation()}>
            <div className="fin-drawer-head">
              <div>
                <strong>{drawer ? `${drawer.accountName} · 资金流水明细` : '正在加载资金流水…'}</strong>
                {drawer && <div className="fin-sub">期初 ¥{formatMoney(drawer.openingBalance)} → 当前余额 ¥{formatMoney(drawer.closingBalance)}</div>}
              </div>
              <div className="fin-actions">
                {drawer && <button className="btn" type="button" onClick={() => void exportLedger()}>导出流水</button>}
                <button className="btn" type="button" onClick={() => setDrawer(null)}>关闭</button>
              </div>
            </div>
            <div className="fin-drawer-body">
              {drawerLoading && <div>正在读取逐笔流水…</div>}
              {drawer && (
                <div className="fin-table-wrap">
                  <table className="fin-table">
                    <thead>
                      <tr><th>日期</th><th>业务类型</th><th>单据编号</th><th>对方 / 摘要</th><th className="fin-num">流入 (+)</th><th className="fin-num">流出 (-)</th><th className="fin-num">交易后余额</th></tr>
                    </thead>
                    <tbody>
                      <tr style={{ background: '#f7f8fa' }}>
                        <td colSpan={6}><strong>期初结转余额</strong></td>
                        <td className="fin-num"><strong>¥{formatMoney(drawer.openingBalance)}</strong></td>
                      </tr>
                      {drawer.entries.map((e, i) => (
                        <tr key={i}>
                          <td>{e.businessDate}</td>
                          <td>{SOURCE_LABELS[e.sourceKind] ?? e.sourceKind}{e.originKind === 'TPLUS_HISTORY' && <span className="fin-badge tplus">T+</span>}</td>
                          <td>
                            {e.documentId && (e.sourceKind === 'SALES' || e.sourceKind in DOC_ROUTE_PREFIX)
                              ? <button type="button" className="fin-link-btn" onClick={() => {
                                  if (e.sourceKind === 'SALES') onNavigate(`sales/view/${encodeURIComponent(e.documentId!)}`);
                                  else onNavigate(`${DOC_ROUTE_PREFIX[e.sourceKind as FinanceDocKind]}/${encodeURIComponent(e.documentId!)}`);
                                }}>{e.number}</button>
                              : e.number}
                          </td>
                          <td className="fin-wrap">{e.counterpartyOrSummary}</td>
                          <td className="fin-num" style={{ color: '#009a29' }}>{Number(e.inflow) > 0 ? `+¥${formatMoney(e.inflow)}` : '—'}</td>
                          <td className="fin-num" style={{ color: '#d9534f' }}>{Number(e.outflow) > 0 ? `-¥${formatMoney(e.outflow)}` : '—'}</td>
                          <td className="fin-num"><strong>¥{formatMoney(e.runningBalance)}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function FinanceExpenseStatsPage({ client, createWorkbook, onAccessFailure, onNavigate }: FinanceReportCommonProps) {
  const [draft, setDraft] = useState({ dateFrom: '', dateTo: '', scopeKind: 'ALL' as FinanceScopeKind | 'ALL' });
  const [applied, setApplied] = useState(draft);
  const [report, setReport] = useState<ExpenseStatsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ title: string; items: ExpenseStatsReport['drilldown']; total: number; truncated: boolean } | null>(null);
  const [drillLoading, setDrillLoading] = useState(false);

  const load = async (q: typeof draft) => {
    setLoading(true); setError(null);
    try {
      const data = await client.queryExpenseStats({
        dateFrom: q.dateFrom || null, dateTo: q.dateTo || null, scopeKind: q.scopeKind, hallId: null, drillStatGroup: null,
      });
      setReport(data); setApplied(q);
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) onAccessFailure(err.kind);
      setError(err instanceof Error ? err.message : '费用收支统计加载失败');
    } finally { setLoading(false); }
  };

  useEffect(() => { void load(draft); }, []);

  const openDrill = async (unitName: string, scopeKind: FinanceScopeKind, hallId: string | null, statGroup: FinanceStatGroup | null) => {
    setDrillLoading(true);
    try {
      const data = await client.queryExpenseStats({
        dateFrom: applied.dateFrom || null,
        dateTo: applied.dateTo || null,
        scopeKind,
        hallId,
        drillStatGroup: statGroup,
      });
      setDrill({
        title: `${unitName}${statGroup ? ` · ${STAT_GROUP_LABELS[statGroup]}` : ' · 全部费用与收入明细'}`,
        items: data.drilldown,
        total: data.drilldownTotal,
        truncated: data.drilldownTruncated,
      });
    } catch (err) {
      if (err instanceof FinanceHttpError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) onAccessFailure(err.kind);
      setError(err instanceof Error ? err.message : '读取穿透明细失败');
    } finally { setDrillLoading(false); }
  };

  const exportMatrix = async () => {
    if (!report) return;
    const rows: string[][] = [
      ['归属单位', '工资提成社保', '商场房租扣点', '物业水电与商场杂费', '物流运费与仓储包装', '差旅办公税费及其他', '费用合计', '其他收入'],
      ...report.rows.map(r => [r.unitName, r.staffPayroll, r.mallRentComm, r.mallUtilityMisc, r.logisticsWarehouse, r.travelOfficeTax, r.totalExpense, r.otherIncome]),
      ['全公司合计', report.summary.staffPayroll, report.summary.mallRentComm, report.summary.mallUtilityMisc, report.summary.logisticsWarehouse, report.summary.travelOfficeTax, report.summary.totalExpense, report.summary.totalOtherIncome],
    ];
    await downloadFinanceWorkbook(createWorkbook, rows, '费用收支统计', `费用收支统计_${applied.dateFrom || '期初'}_${applied.dateTo || '至今'}.xlsx`);
  };

  return (
    <div className="fin-page" data-finance-view="expense-stats">
      <div className="fin-head">
        <div>
          <h1>费用收支统计</h1>
          <div className="fin-sub">按「公司总部 / 公共费用 + 各营业厅」交叉统计 5 大经营费用与其他收入，点击任意数字穿透看底层凭证</div>
        </div>
        <div className="fin-actions">
          <button className="btn" type="button" disabled={!report || loading} onClick={() => void exportMatrix()}>导出 Excel</button>
        </div>
      </div>

      <div className="fin-kpi-grid">
        <div className="fin-kpi"><span className="fin-kpi-label">期间费用总支出</span><span className="fin-kpi-value payable">¥{formatMoney(report?.summary.totalExpense)}</span></div>
        <div className="fin-kpi"><span className="fin-kpi-label">商场房租与扣点</span><span className="fin-kpi-value">¥{formatMoney(report?.summary.mallRentComm)}</span></div>
        <div className="fin-kpi"><span className="fin-kpi-label">人工工资提成社保</span><span className="fin-kpi-value">¥{formatMoney(report?.summary.staffPayroll)}</span></div>
        <div className="fin-kpi"><span className="fin-kpi-label">其他收入合计</span><span className="fin-kpi-value positive">¥{formatMoney(report?.summary.totalOtherIncome)}</span></div>
      </div>

      <div className="fin-card">
        <div className="fin-toolbar">
          <div className="fin-filters">
            <div className="fin-field"><label>开始日期</label><input className="fin-input" type="date" value={draft.dateFrom} onChange={e => setDraft(v => ({ ...v, dateFrom: e.target.value }))} /></div>
            <div className="fin-field"><label>结束日期</label><input className="fin-input" type="date" value={draft.dateTo} onChange={e => setDraft(v => ({ ...v, dateTo: e.target.value }))} /></div>
            <div className="fin-field">
              <label>归属范围</label>
              <select className="fin-select" value={draft.scopeKind} onChange={e => setDraft(v => ({ ...v, scopeKind: e.target.value as FinanceScopeKind | 'ALL' }))}>
                <option value="ALL">总部 + 全部营业厅</option>
                <option value="HQ">仅公司总部 / 公共费用</option>
                <option value="HALL">仅各营业厅</option>
              </select>
            </div>
          </div>
          <div className="fin-actions">
            <button className="btn primary" type="button" disabled={loading} onClick={() => void load(draft)}>查询</button>
            <button className="btn" type="button" disabled={loading} onClick={() => { const blank = { dateFrom: '', dateTo: '', scopeKind: 'ALL' as const }; setDraft(blank); void load(blank); }}>重置</button>
          </div>
        </div>
      </div>

      {error && <div className="fin-banner danger" role="alert">{error}</div>}

      <div className="fin-card">
        <div className="fin-table-wrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>归属单位</th>
                <th className="fin-num">工资提成社保</th>
                <th className="fin-num">商场房租扣点</th>
                <th className="fin-num">物业水电杂费</th>
                <th className="fin-num">物流仓储包装</th>
                <th className="fin-num">差旅办公税费</th>
                <th className="fin-num">费用合计</th>
                <th className="fin-num">其他收入</th>
              </tr>
            </thead>
            <tbody>
              {loading && <tr><td colSpan={8}>正在汇总费用统计…</td></tr>}
              {!loading && (report?.rows.length ?? 0) === 0 && <tr><td colSpan={8}>当前筛选时间段内暂无已审核的费用或收入记录。</td></tr>}
              {!loading && (report?.rows ?? []).map((r, idx) => (
                <tr key={idx}>
                  <td><strong>{r.unitName}</strong></td>
                  <td className="fin-num"><button type="button" className="fin-cell-btn" onClick={() => void openDrill(r.unitName, r.scopeKind, r.hallId, 'STAFF_PAYROLL')}>¥{formatMoney(r.staffPayroll)}</button></td>
                  <td className="fin-num"><button type="button" className="fin-cell-btn" onClick={() => void openDrill(r.unitName, r.scopeKind, r.hallId, 'MALL_RENT_COMM')}>¥{formatMoney(r.mallRentComm)}</button></td>
                  <td className="fin-num"><button type="button" className="fin-cell-btn" onClick={() => void openDrill(r.unitName, r.scopeKind, r.hallId, 'MALL_UTILITY_MISC')}>¥{formatMoney(r.mallUtilityMisc)}</button></td>
                  <td className="fin-num"><button type="button" className="fin-cell-btn" onClick={() => void openDrill(r.unitName, r.scopeKind, r.hallId, 'LOGISTICS_WAREHOUSE')}>¥{formatMoney(r.logisticsWarehouse)}</button></td>
                  <td className="fin-num"><button type="button" className="fin-cell-btn" onClick={() => void openDrill(r.unitName, r.scopeKind, r.hallId, 'TRAVEL_OFFICE_TAX')}>¥{formatMoney(r.travelOfficeTax)}</button></td>
                  <td className="fin-num"><button type="button" className="fin-cell-btn" onClick={() => void openDrill(r.unitName, r.scopeKind, r.hallId, null)}><strong>¥{formatMoney(r.totalExpense)}</strong></button></td>
                  <td className="fin-num" style={{ color: '#009a29' }}><button type="button" className="fin-cell-btn" onClick={() => void openDrill(r.unitName, r.scopeKind, r.hallId, 'INCOME_OTHER')}>¥{formatMoney(r.otherIncome)}</button></td>
                </tr>
              ))}
              {!loading && report && report.rows.length > 0 && (
                <tr style={{ background: '#f7f8fa', fontWeight: 700 }}>
                  <td>全公司合计</td>
                  <td className="fin-num">¥{formatMoney(report.summary.staffPayroll)}</td>
                  <td className="fin-num">¥{formatMoney(report.summary.mallRentComm)}</td>
                  <td className="fin-num">¥{formatMoney(report.summary.mallUtilityMisc)}</td>
                  <td className="fin-num">¥{formatMoney(report.summary.logisticsWarehouse)}</td>
                  <td className="fin-num">¥{formatMoney(report.summary.travelOfficeTax)}</td>
                  <td className="fin-num">¥{formatMoney(report.summary.totalExpense)}</td>
                  <td className="fin-num" style={{ color: '#009a29' }}>¥{formatMoney(report.summary.totalOtherIncome)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {(drill || drillLoading) && (
        <div className="fin-drawer-backdrop" onClick={() => !drillLoading && setDrill(null)}>
          <div className="fin-drawer" onClick={e => e.stopPropagation()}>
            <div className="fin-drawer-head">
              <strong>{drill ? drill.title : '正在加载穿透明细…'}</strong>
              <button className="btn" type="button" onClick={() => setDrill(null)}>关闭</button>
            </div>
            <div className="fin-drawer-body">
              {drillLoading && <div>正在读取明细…</div>}
              {drill && (
                <>
                  {drill.truncated && (
                    <div className="fin-banner warn" role="status">
                      共匹配 {drill.total} 条记录，当前仅展示最新 {drill.items.length} 条；请缩小日期范围或点击单个费用大类核对全部明细。
                    </div>
                  )}
                  <div className="fin-table-wrap">
                  <table className="fin-table">
                    <thead>
                      <tr><th>日期</th><th>单据编号</th><th>项目类别</th><th>资金账户</th><th>用途说明</th><th className="fin-num">金额</th></tr>
                    </thead>
                    <tbody>
                      {drill.items.length === 0 && <tr><td colSpan={6}>该分类下暂无明细记录。</td></tr>}
                      {drill.items.map((item, idx) => (
                        <tr key={idx}>
                          <td>{item.businessDate}</td>
                          <td>
                            <button type="button" className="fin-link-btn" onClick={() => onNavigate(`${DOC_ROUTE_PREFIX[item.docKind]}/${encodeURIComponent(item.documentId)}`)}>{item.number}</button>
                            {item.originKind === 'TPLUS_HISTORY' && <span className="fin-badge tplus">T+</span>}
                          </td>
                          <td>{item.categoryCode} {item.categoryName}</td>
                          <td className="fin-wrap">{item.accountSummary || '—'}</td>
                          <td className="fin-wrap">{item.purpose || '—'}</td>
                          <td className="fin-num"><strong>¥{formatMoney(item.amount)}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
