import { payrollAccounts as accounts, isPayrollSummaryAccount, type PayrollSummaryAccount as Account } from './finance-v2-core.ts';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Message, Table } from '@arco-design/web-react';
import type { PayrollHttpClient } from '../../../payroll/client.ts';
import { UiButton, UiSelect, UiSwitch } from '../../ui/index.ts';
import { CopyIconBtn, copyText } from './PayrollStaffTabV2.tsx';
import { FinanceKpiStrip } from './finance-v2-shared.tsx';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';
import { inferWarehouseCity, inferWarehouseProvince } from '../../ui/warehouse-region.ts';
interface SplitRow { paidAccounts?: readonly string[];
  employeeId: string; employeeName: string; storeNamesSummary?: string; payableMinor: number; public6385Minor: number; public5733Minor: number; private4203Minor: number;
  private4861Minor?: number; private8547Minor?: number; private6877Minor?: number; otherPrivateMinor: number; payAccountLabel?: string; bankRemark?: string; isManualOverride?: boolean; }
export interface SummaryRes { periodMonth: string; config?: { publicCapMinor?: number }; splits: SplitRow[]; totals: Record<string, number>; printRows?: SplitRow[];
  progress?: { verifiedMallCount: number; totalOpenMallCount: number; verifiedWhCount: number; totalActiveWhCount: number }; }
export { isPayrollSummaryAccount, type PayrollSummaryAccount } from './finance-v2-core.ts';
export interface PayrollSummaryFilterState { readonly store: string; readonly account: Account | ''; readonly unpaidOnly: boolean }
const codes: Record<Account, string> = { public6385Minor: 'PUBLIC_6385', public5733Minor: 'PUBLIC_5733', private4203Minor: 'PRIVATE_4203',
  private4861Minor: 'PRIVATE_4861', private8547Minor: 'PRIVATE_8547', private6877Minor: 'PRIVATE_6877', otherPrivateMinor: 'OTHER_PRIVATE' };
const keys = Object.keys(accounts) as Account[], remaining: Account[] = ['private4861Minor', 'private8547Minor', 'private6877Minor', 'otherPrivateMinor'];
const choices = [{value:'all',label:'全部账户'}, ...Object.entries(accounts).map(([value,label])=>({value,label}))];
const other = (r: SplitRow) => remaining.reduce((n, key) => n + (r[key] ?? 0), 0);
const active = (r: SplitRow, fields = keys) => fields.filter(k => (r[k] ?? 0) > 0);
const isPaid = (r: SplitRow, k: Account) => Boolean(r.paidAccounts?.includes(codes[k]));
const allPaid = (r: SplitRow, fields: Account[]) => fields.length > 0 && fields.every(k => isPaid(r, k));
type EditField = 'public6385Minor' | 'public5733Minor' | 'bankRemark';
type Change = { employeeId: string; accounts: string[]; paid: boolean };
function storeKeys(row: SplitRow) {
  const names = row.storeNamesSummary?.split('/').map(n => n.trim()).filter(Boolean);
  return names?.length ? names.map(n => /仓库|公司/.test(n) ? '__WAREHOUSE__' : n) : ['__WAREHOUSE__'];
}
function transfers(rows: SplitRow[], account: Account | '') {
  if (!account) return rows;
  return rows.filter(row => (row[account] ?? 0) > 0).map(row => ({ ...row, payableMinor: row[account]!, payAccountLabel: accounts[account] }));
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const moneyBlankZero = (v: unknown): string => { const n = Number(v) || 0; return n === 0 ? '' : (n / 100).toLocaleString('zh-CN'); };
const moneyYuan = (v: unknown): string => ((Number(v) || 0) / 100).toLocaleString('zh-CN');
function accountTone(label: string) {
  if (label.includes('6385')) return 'info';
  if (label.includes('5733')) return 'accent';
  if (label.includes('4203') || label.includes('4861')) return 'warning';
  return 'neutral';
}
export function PayrollSummaryTabV2({ client, month, cache, invalidate, filters, onFiltersChange, publicCapMinor }: {
  cache: { summaries: Map<string, SummaryRes>; revision: number }; invalidate: () => void; client: PayrollHttpClient; month: string; publicCapMinor?: number | undefined;
  filters: PayrollSummaryFilterState; onFiltersChange: (patch: Partial<PayrollSummaryFilterState>) => void;
}) {
  const { account, unpaidOnly } = filters, scope = account ? accounts[account] : '全部账户';
  const [summary, setSummary] = useState<SummaryRes>(() => cache.summaries.get(month) ?? { periodMonth: month, splits: [], totals: {} });
  const [editing, setEditing] = useState<{ id: string; field: EditField } | null>(null), [changes, setChanges] = useState<Change[]>([]);
  const queues = useRef(new Map<string, Promise<void>>()), paidRevision = useRef(0), request = useRef(0);
  useLayoutEffect(() => {
    setEditing(null); setChanges([]);
    setSummary(cache.summaries.get(month) ?? { periodMonth: month, splits: [], totals: {} });
  }, [cache, month, publicCapMinor]);
  const load = useCallback(async (): Promise<void> => {
    const seq = ++request.current, before = paidRevision.current, revision = cache.revision;
    const v = await client.post<SummaryRes>('monthly-summary/query', { periodMonth: month });
    if (seq !== request.current || revision !== cache.revision || (v.periodMonth && v.periodMonth !== month)) return;
    if (before !== paidRevision.current) return load();
    cache.summaries.set(month, v); setSummary(v);
  }, [client, month, cache, publicCapMinor]);
  const currentLoad = useRef(load);
  useLayoutEffect(() => {
    currentLoad.current = load; void load().catch(e => Message.error(String(e)));
    return () => { request.current++; };
  }, [load]);
  const stores = useMemo(() => {
    const names = new Set(summary.splits.flatMap(storeKeys));
    const warehouse = names.delete('__WAREHOUSE__') ? [{ value: '__WAREHOUSE__', label: '仓库' }] : [];
    const sorted = orderedWarehouses({ warehouses: [...names].map(name => ({ id: name, name, province: inferWarehouseProvince(name), city: inferWarehouseCity(name) })) });
    return [...warehouse, ...sorted.map(({ name }) => ({ value: name, label: name }))];
  }, [summary.splits]);
  const effectiveStore = filters.store && stores.some(s => s.value === filters.store) ? filters.store : '';
  const scoped = useMemo(() => transfers(summary.splits.filter(row => !effectiveStore || storeKeys(row).includes(effectiveStore)).map(row => {
    const pending = changes.filter(c => c.employeeId === row.employeeId);
    if (!pending.length) return row;
    const paid = new Set(row.paidAccounts);
    for (const c of pending) for (const code of c.accounts) c.paid ? paid.add(code) : paid.delete(code);
    return { ...row, paidAccounts: [...paid] };
  }), account), [summary.splits, changes, account, effectiveStore]);
  const progressCounts = scoped.reduce((counts, row) => {
    for (const field of active(row, account ? [account] : keys)) {
      counts.total++;
      if (isPaid(row, field)) counts.paid++;
      else counts.unpaidMinor += row[field]!;
    }
    return counts;
  }, { total: 0, paid: 0, unpaidMinor: 0 });
  const payments = unpaidOnly ? scoped.filter(row => active(row, account ? [account] : keys).some(k => !isPaid(row, k))) : scoped;
  const sumRows = (payments: SplitRow[]) => {
    const sum = (key: Account | 'payableMinor') => payments.reduce((n,r)=>n+(r[key] ?? 0),0);
    return { payableMinor:sum('payableMinor'), public6385Minor:sum('public6385Minor'), public5733Minor:sum('public5733Minor'),
      private4203Minor:sum('private4203Minor'), private4861Minor:sum('private4861Minor'), private8547Minor:sum('private8547Minor'),
      otherPrivateCombinedMinor:payments.reduce((n,r)=>n+other(r),0) };
  };
  const totals = sumRows(scoped), visibleTotals = payments === scoped ? totals : sumRows(payments);
  const kpiItems = [{key:'payable',label:`${account ? scope+' 转账' : '总应付'} (${scoped.length}人)`,value:`¥${moneyYuan(totals.payableMinor)}`}];
  if (!account) {
    const add = (key:string,label:string,n:number) => kpiItems.push({key,label,value:`¥${moneyYuan(n)}`});
    add('pub6385','工行奈爵对公 6385',totals.public6385Minor);
    add('pub5733','工行狄兰对公 5733',totals.public5733Minor);
    add('priv4203','工行陈春祥 4203',totals.private4203Minor);
    if (totals.private4861Minor) add('priv4861','工行陈春祥 4861',totals.private4861Minor);
    const rest = totals.otherPrivateCombinedMinor - totals.private4861Minor;
    add('otherPriv',rest && rest === totals.private8547Minor ? '工行陈松桃 8547' : '其余对私',rest);
  }
  const toggle = (row: SplitRow, fields: Account[]) => {
    const id = row.employeeId, change = { employeeId: id, accounts: fields.map(k => codes[k]), paid: !allPaid(row, fields) };
    setChanges(prev => [...prev, change]);
    // Serialize writes per employee so a late response cannot undo a newer click.
    const next = (queues.current.get(id) ?? Promise.resolve()).then(async () => {
      try {
        const result = await client.post<{ paidAccounts: string[] }>('payment-paid/toggle', { periodMonth: month, ...change });
        paidRevision.current++; cache.summaries.delete(month);
        const update = (rows: SplitRow[]) => rows.map(r => r.employeeId === id ? { ...r, paidAccounts: result.paidAccounts } : r);
        setSummary(prev => prev.periodMonth && prev.periodMonth !== month ? prev : ({ ...prev, splits: update(prev.splits), ...(prev.printRows && { printRows: update(prev.printRows) }) }));
      } catch (e) { Message.error(String(e)); }
      finally { setChanges(prev => prev.filter(c => c !== change)); }
    });
    queues.current.set(id, next);
    void next.then(() => { if (queues.current.get(id) === next) queues.current.delete(id); });
  };
  const beginEdit = (row: SplitRow, field: EditField) => setEditing({ id: row.employeeId, field });
  const commitInline = async (row: SplitRow, field: EditField, value: string) => {
    setEditing(null);
    if (field !== 'bankRemark' && (!/^\d*$/.test(value.trim()) || !Number.isSafeInteger(Number(value) * 100))) {
      Message.warning('请输入非负整数元');
      return;
    }
    const next = field === 'bankRemark' ? value : Math.round(Number(value) * 100);
    if (next === (row[field] ?? '')) return;
    try {
      await client.post('payment-override/save', {
        periodMonth: month, employeeId: row.employeeId, employeeName: row.employeeName,
        public6385Minor: row.public6385Minor, public5733Minor: row.public5733Minor, [field]: next,
      });
      invalidate(); await currentLoad.current();
      Message.success('已保存');
    } catch (e) { Message.error(String(e)); }
  };
  const rank = new Map(stores.map((s, i) => [s.value, s.value === '__WAREHOUSE__' ? stores.length : i]));
  const order = (row: SplitRow) => rank.get(storeKeys(row)[0]!) ?? stores.length;
  const rows = [...payments].sort((a, b) => order(a) - order(b));
  const shortYm = month.length === 7 ? `${Number(month.slice(5))}月` : month; const { progress } = summary;
  const malls = progress ? progress.totalOpenMallCount - progress.verifiedMallCount : 0; const workers = progress ? progress.totalActiveWhCount - progress.verifiedWhCount : 0;
  const pending = [malls > 0 && `${malls} 家`, workers > 0 && `${workers} 项`].filter(Boolean).join('、');
  const printSummary = () => {
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] ?? c));
    const breakdown = (values:number[]) => account ? '' : values.map(v=>`<td class="n">${esc(moneyBlankZero(v))}</td>`).join('');
    const widths = account ? [8,17,10,12,14,39] : [6,13,7,8,7,7,8,8,11,25];
    const tr = rows.map(r => {
      return `<tr><td class="c">${esc(shortYm)}</td><td>${esc(r.storeNamesSummary)}</td><td>${esc(r.employeeName)}</td><td class="n">${esc(moneyYuan(r.payableMinor))}</td>${breakdown([r.public6385Minor,r.public5733Minor,r.private4203Minor,other(r)])}<td class="c">${esc(r.payAccountLabel)}</td><td class="l">${esc(r.bankRemark)}</td></tr>`;
    }).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(shortYm)}份工资表 · ${scope}</title><style>@page{size:A4 portrait;margin:8mm}body{margin:0;font:9pt/1.35 SimSun,"Songti SC",sans-serif;color:#000}h2{margin:0 0 6px;text-align:center;font-size:14pt;letter-spacing:1px}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #000;padding:2px 4px;word-break:break-all}th{text-align:center;font-weight:700;background:#fff}td.c{text-align:center}td.n{text-align:right;font-variant-numeric:tabular-nums}td.l{text-align:left;font-size:8pt}tr.tot td{font-weight:700}</style></head><body><h2>${esc(shortYm)}份工资表 · ${scope}</h2><table><colgroup>${widths.map(w=>`<col style="width:${w}%">`).join('')}</colgroup><thead><tr><th>月份</th><th>门店</th><th>姓名</th><th>${account ? '转账金额' : '应付工资'}</th>${account ? '' : '<th>对公6385</th><th>对公5733</th><th>工行4203</th><th>其余对私付款</th>'}<th>付款账户</th><th>备注（对公付款不超过${esc((summary.config?.publicCapMinor ?? 446200) / 100)}）</th></tr></thead><tbody>${tr}<tr class="tot"><td class="c">合计</td><td class="c">${esc(shortYm)}</td><td class="c">${rows.length}人</td><td class="n">${esc(moneyYuan(visibleTotals.payableMinor))}</td>${breakdown([visibleTotals.public6385Minor,visibleTotals.public5733Minor,visibleTotals.private4203Minor,visibleTotals.otherPrivateCombinedMinor])}<td></td><td></td></tr></tbody></table></body></html>`;
    const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; document.body.appendChild(f);
    const doc = f.contentDocument; if (!doc) { f.remove(); return; }
    doc.open(); doc.write(html); doc.close();
    f.contentWindow?.focus(); f.contentWindow?.print();
    window.setTimeout(() => f.remove(), 1000);
  };
  const editor = (row: SplitRow, field: EditField) => {
    const remark = field === 'bankRemark';
    return <input className={remark ? 'payroll-inline-inp' : 'payroll-inline-inp is-num'}
      aria-label={remark ? '备注' : accounts[field]} autoFocus onFocus={e => e.currentTarget.select()}
      defaultValue={remark ? row.bankRemark ?? '' : row[field] ? String(row[field] / 100) : ''}
      onBlur={e => { if (!e.currentTarget.dataset.cancel) void commitInline(row, field, e.currentTarget.value); }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') { e.currentTarget.dataset.cancel = '1'; setEditing(null); }
        if (e.key === 'Enter') e.currentTarget.blur();
      }} />;
  };
  const copyBtn = (val: string, title: string, cls: string) => val ? <div className={cls} onDoubleClick={e => e.stopPropagation()}><CopyIconBtn title={title} onClick={() => copyText(val, `已复制 ${val}`)} /></div> : null;
  const amountCell = (row: SplitRow, columns: Account[]) => {
    const fields = active(row, columns), valid = UUID_RE.test(row.employeeId), first = columns[0];
    const field = valid && (first === 'public6385Minor' || first === 'public5733Minor') ? first : undefined;
    if (field && editing?.id === row.employeeId && editing.field === field) return editor(row, field);
    const paid = allPaid(row, fields), minor = fields.reduce((n, k) => n + row[k]!, 0);
    return <div className={'payroll-cell is-amount' + (paid ? ' is-paid' : '')} onDoubleClick={field ? () => beginEdit(row, field) : undefined}>
      {valid && fields.length > 0 && <button type="button" className="payroll-paid-toggle" aria-pressed={paid}
        aria-label={row.employeeName + ' ' + fields.map(k => accounts[k]).join('、') + (paid ? ' 标为未付' : ' 标为已付')}
        onClick={() => toggle(row, fields)} onDoubleClick={e => e.stopPropagation()}>{paid && '✓'}</button>}
      <span className={'payroll-money' + (field && row.isManualOverride ? ' is-manual' : '')}>{moneyBlankZero(minor)}</span>
      {copyBtn(minor ? String(minor / 100) : '', '复制金额', 'payroll-amount-actions')}
    </div>;
  };
  const payableCell = (row: SplitRow) => <div className="payroll-cell is-amount">
    <span className="payroll-money">{moneyBlankZero(row.payableMinor)}</span>
    {copyBtn(row.payableMinor ? String(row.payableMinor / 100) : '', '复制金额', 'payroll-amount-actions')}
  </div>;
  const nameCell = (row: SplitRow) => <div className="payroll-cell payroll-name"><span>{row.employeeName ?? ''}</span>{copyBtn(row.employeeName ?? '', '复制姓名', 'payroll-remark-actions')}</div>;
  const remarkCell = (row: SplitRow) => {
    const valid = UUID_RE.test(row.employeeId), text = row.bankRemark ?? '';
    if (editing?.id === row.employeeId && editing.field === 'bankRemark') return editor(row, 'bankRemark');
    return <div className="payroll-cell payroll-remark" onDoubleClick={valid ? () => beginEdit(row, 'bankRemark') : undefined}><span>{text}</span>{text && <div className="payroll-remark-actions" onDoubleClick={e => e.stopPropagation()}><CopyIconBtn title="复制备注" onClick={() => copyText(text)} /></div>}</div>;
  };
  return (
    <section className="payroll-summary">
      <FinanceKpiStrip columns={5} items={kpiItems} />
      <div className="payroll-summary-bar">
        <div className="payroll-summary-progress">
          <div style={{width:152}}><UiSelect ariaLabel="门店筛选" allowClear popupMatchWidth={false} choices={stores} value={effectiveStore} placeholder="全部门店/仓库" onChange={store => onFiltersChange({ store: store ?? '' })} /></div>
          <div style={{width:112}}><UiSelect ariaLabel="付款账户筛选" choices={choices} value={account || 'all'} placeholder="全部账户" showSearch={false} onChange={v => onFiltersChange({ account: isPayrollSummaryAccount(v) ? v : '' })} /></div>
          <UiSwitch ariaLabel="只看未付" label="只看未付" size="small" checked={unpaidOnly} onChange={unpaidOnly => onFiltersChange({ unpaidOnly })} />
          {progressCounts.total > 0 && progressCounts.paid === progressCounts.total
            ? <span className="payroll-paid-stat is-done">✓ 全部已付</span>
            : <span className="payroll-paid-stat">已付 {progressCounts.paid}/{progressCounts.total} 笔 · 待付 ¥{moneyYuan(progressCounts.unpaidMinor)}</span>}
        </div>
        <div className="payroll-summary-actions">
          {progress && <span className="payroll-verification">
            <span>门店 {progress.verifiedMallCount}/{progress.totalOpenMallCount} · 仓库 {progress.verifiedWhCount}/{progress.totalActiveWhCount}</span>
            {pending ? <span className="is-pending">（差 {pending}）</span> : <span className="is-done">✓ 全部已核完</span>}
          </span>}
          <UiButton type="default" onClick={printSummary}>打印工资表</UiButton>
          <UiButton type="primary" onClick={() => void client.download('finance', { periodMonth: month }).catch(e => Message.error(String(e)))}>导出整月工资表</UiButton>
        </div>
      </div>
      <div className="payroll-table-scroll">
      <Table<SplitRow>
        noDataElement={unpaidOnly && progressCounts.total > 0 ? '✓ 当前范围已全部付清' : '暂无发薪记录'}
        rowClassName={row => allPaid(row, active(row)) ? 'is-all-paid' : ''}
        className="payroll-summary-table" size="small" border={{ wrapper: true, cell: true }} pagination={false} scroll={{ x: account ? 760 : 1030 }} data={rows} rowKey="employeeId"
        summary={() => (
          <Table.Summary.Row className="payroll-summary-total-row">
            <Table.Summary.Cell style={{ textAlign: 'center' }}>合计</Table.Summary.Cell>
            <Table.Summary.Cell>{shortYm}</Table.Summary.Cell>
            <Table.Summary.Cell>{rows.length}人</Table.Summary.Cell>
            <Table.Summary.Cell className="payroll-amount-col">{moneyBlankZero(visibleTotals.payableMinor)}</Table.Summary.Cell>
            {(account ? [] : [visibleTotals.public6385Minor,visibleTotals.public5733Minor,visibleTotals.private4203Minor,visibleTotals.otherPrivateCombinedMinor]).map((v,i)=>
              <Table.Summary.Cell key={i} className="payroll-amount-col">{moneyBlankZero(v)}</Table.Summary.Cell>)}
            <Table.Summary.Cell />
            <Table.Summary.Cell />
          </Table.Summary.Row>
        )}
        columns={[
          { title: '月份', width: 60, align: 'center' as const, render: () => shortYm },
          { title: '门店', dataIndex: 'storeNamesSummary', width: 120 },
          { title: '姓名', dataIndex: 'employeeName', width: 84, render: (_, r) => nameCell(r) },
          { title: account ? '转账金额' : '应付工资', width: 116, className: 'payroll-amount-col', align: 'right' as const, render: (_, r) => account
            ? amountCell(r, [account]) : payableCell(r) },
          ...(account ? [] : [
            { title: '对公6385', width: 116, className: 'payroll-amount-col', align: 'right' as const, render: (_:unknown,r:SplitRow) => amountCell(r,['public6385Minor']) },
            { title: '对公5733', width: 116, className: 'payroll-amount-col', align: 'right' as const, render: (_:unknown,r:SplitRow) => amountCell(r,['public5733Minor']) },
            { title: '工行4203', width: 116, className: 'payroll-amount-col', align: 'right' as const, render: (_:unknown,r:SplitRow) => amountCell(r,['private4203Minor']) },
            { title: '其余对私', width: 116, className: 'payroll-amount-col', align: 'right' as const, render: (_:unknown,r:SplitRow) => amountCell(r,remaining) },
          ]),
          { title: '付款账户', width: 148, render: (_, row) => {
            const parts = active(row, account ? [account] : keys);
            return <div className="payroll-acc-tags">{parts.length ? parts.map(k => {
              const paid = isPaid(row, k);
              return <button type="button" key={k} disabled={!UUID_RE.test(row.employeeId)} aria-pressed={paid}
                onClick={() => toggle(row, [k])} className={`payroll-acc-chip is-${paid ? 'paid' : accountTone(accounts[k])}`}>
                {paid && '✓ '}{accounts[k]}</button>;
            }) : row.payAccountLabel}</div>;
          } },
          { title: '备注', render: (_,r) => remarkCell(r) },
        ]}
      />
      </div>
    </section>
  );
}
