import { useCallback, useEffect, useMemo, useState } from 'react';
import { Message, Table } from '@arco-design/web-react';
import type { PayrollHttpClient } from '../../../payroll/client.ts';
import { UiButton, UiSelect } from '../../ui/index.ts';
import { FinanceKpiStrip } from './finance-v2-shared.tsx';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';
import { inferWarehouseCity, inferWarehouseProvince } from '../../ui/warehouse-region.ts';
interface SplitRow {
  employeeId: string; employeeName: string; storeNamesSummary?: string; payableMinor: number; public6385Minor: number; public5733Minor: number; private4203Minor: number;
  private4861Minor?: number; private8547Minor?: number; private6877Minor?: number; otherPrivateMinor: number; payAccountLabel?: string; bankRemark?: string; isManualOverride?: boolean;
}
export interface SummaryRes {
  periodMonth: string; config?: { publicCapMinor?: number }; splits: SplitRow[]; totals: Record<string, number>; printRows?: SplitRow[];
  progress?: { verifiedMallCount: number; totalOpenMallCount: number; verifiedWhCount: number; totalActiveWhCount: number };
}
const accounts = { public6385Minor:'对公6385', public5733Minor:'对公5733', private4203Minor:'工行4203', private4861Minor:'工行4861', private8547Minor:'工行8547', otherPrivateMinor:'其余对私' };
type Account = keyof typeof accounts;
const choices = [{value:'all',label:'全部账户'}, ...Object.entries(accounts).map(([value,label])=>({value,label}))];
const other = (r: SplitRow) => (r.private4861Minor ?? 0) + (r.private8547Minor ?? 0) + (r.private6877Minor ?? 0) + r.otherPrivateMinor;
function transfers(rows: SplitRow[], account: Account | '') {
  if (!account) return rows;
  return rows.flatMap(row => {
    const rest = account === 'otherPrivateMinor', amount = (row[account] ?? 0) + (rest ? row.private6877Minor ?? 0 : 0);
    if (!amount) return [];
    const payAccountLabel = rest && row.private6877Minor ? '农行6877' : accounts[account];
    return [{ ...row, payableMinor:amount, public6385Minor:0, public5733Minor:0, private4203Minor:0, private4861Minor:0,
      private8547Minor:0, private6877Minor:0, otherPrivateMinor:0, [account]:amount, payAccountLabel }];
  });
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const moneyBlankZero = (v: unknown): string => { const n = Number(v) || 0; return n === 0 ? '' : (n / 100).toLocaleString('zh-CN'); };
const moneyYuan = (v: unknown): string => ((Number(v) || 0) / 100).toLocaleString('zh-CN');
function accountTone(label: string) {
  if (label.includes('6385')) return 'info';
  if (label.includes('5733')) return 'accent';
  if (label.includes('4203') || label.includes('4861')) return 'success';
  return 'neutral';
}
export function PayrollSummaryTabV2({ client, month, cache, invalidate }: { cache: { summaries: Map<string, SummaryRes>; revision: number }; invalidate: () => void; client: PayrollHttpClient; month: string }) {
  const [cached] = useState(() => cache.summaries.get(month)), initialCap = String(Math.floor((cached?.config?.publicCapMinor ?? 446200) / 100));
  const [summary, setSummary] = useState<SummaryRes>(cached ?? { periodMonth: month, splits: [], totals: {} }); const [limitYuan, setLimitYuan] = useState(initialCap);
  const [loadedLimitYuan, setLoadedLimitYuan] = useState(initialCap); const [drafts, setDrafts] = useState<Record<string, { p6385?: string; p5733?: string; remark?: string }>>({});
  const load = useCallback(async (clearEmpId?: string) => {
    const revision = cache.revision;
    const v = await client.post<SummaryRes>('monthly-summary/query', { periodMonth: month });
    if (revision !== cache.revision) return;
    cache.summaries.set(month, v); setSummary(v);
    if (clearEmpId) { setDrafts(d => { const next = { ...d }; delete next[clearEmpId]; return next; }); }
    if (v.config?.publicCapMinor !== undefined) { const capStr = String(Math.floor(v.config.publicCapMinor / 100)); setLimitYuan(prev => prev === initialCap ? capStr : prev); setLoadedLimitYuan(capStr); }
  }, [client, month, cache, initialCap]);
  useEffect(() => { void load().catch(e => Message.error(String(e))); }, [load]);
  const [account, setAccount] = useState<Account | ''>('');
  const scope = account ? accounts[account] : '全部账户';
  const payments = useMemo(()=>transfers(summary.printRows ?? summary.splits, account),[summary,account]);
  const totals = useMemo(() => {
    const sum = (key: Account | 'payableMinor') => payments.reduce((n,r)=>n+(r[key] ?? 0),0);
    return { payableMinor:sum('payableMinor'), public6385Minor:sum('public6385Minor'), public5733Minor:sum('public5733Minor'),
      private4203Minor:sum('private4203Minor'), private4861Minor:sum('private4861Minor'), private8547Minor:sum('private8547Minor'),
      otherPrivateCombinedMinor:payments.reduce((n,r)=>n+other(r),0) };
  }, [payments]);
  const kpiItems = [{key:'payable',label:`${account ? scope+' 转账' : '总应付'} (${payments.length}人)`,value:`¥${moneyYuan(totals.payableMinor)}`}];
  if (!account) {
    const add = (key:string,label:string,n:number) => kpiItems.push({key,label,value:`¥${moneyYuan(n)}`});
    add('pub6385','工行奈爵对公 6385',totals.public6385Minor);
    add('pub5733','工行狄兰对公 5733',totals.public5733Minor);
    add('priv4203','工行陈春祥 4203',totals.private4203Minor);
    if (totals.private4861Minor) add('priv4861','工行陈春祥 4861',totals.private4861Minor);
    const rest = totals.otherPrivateCombinedMinor - totals.private4861Minor;
    add('otherPriv',rest && rest === totals.private8547Minor ? '工行陈松桃 8547' : '其余对私',rest);
  }
  const saveGlobalCap = async () => {
    if (limitYuan === loadedLimitYuan) return;
    if (!/^\d+$/.test(limitYuan.trim())) { setLimitYuan(loadedLimitYuan); Message.warning('请输入非负整数元'); return; }
    try {
      await client.post('global-config/save', { publicCapMinor: Math.round((Number(limitYuan) || 0) * 100) });
      setLoadedLimitYuan(limitYuan);
      invalidate(); await load();
      Message.success('全局对公实发上限已更新');
    } catch (e) { Message.error(String(e)); }
  };
  const commitInline = async (row: SplitRow, field: 'p6385' | 'p5733' | 'remark') => {
    if (!UUID_RE.test(row.employeeId)) return;
    const rowDraft = drafts[row.employeeId];
    if (!rowDraft || rowDraft[field] === undefined) return;
    const next6385 = rowDraft.p6385 !== undefined ? Math.max(0, Math.round(Number(rowDraft.p6385) || 0) * 100) : row.public6385Minor;
    const next5733 = rowDraft.p5733 !== undefined ? Math.max(0, Math.round(Number(rowDraft.p5733) || 0) * 100) : row.public5733Minor;
    const nextRemark = rowDraft.remark !== undefined ? rowDraft.remark : (row.bankRemark ?? '');
    if (next6385 === row.public6385Minor && next5733 === row.public5733Minor && nextRemark === (row.bankRemark ?? '')) {
      setDrafts(d => { const next = { ...d }; delete next[row.employeeId]; return next; });
      return;
    }
    try {
      await client.post('payment-override/save', {
        periodMonth: month, employeeId: row.employeeId, employeeName: row.employeeName, public6385Minor: next6385, public5733Minor: next5733, bankRemark: rowDraft.remark,
      });
      invalidate(); await load(row.employeeId);
      Message.success('已保存');
    } catch (e) { Message.error(String(e)); }
  };
  const rows = useMemo(() => {
    const raw = payments; const storeNames = [...new Set(raw.map(r => (r.storeNamesSummary ?? '').split('/')[0]?.trim() || ''))].filter(Boolean);
    const orderedNames = orderedWarehouses({
      warehouses: storeNames.filter(n => !n.includes('仓库') && !n.includes('公司')).map(n => ({ id: n, name: n, province: inferWarehouseProvince(n), city: inferWarehouseCity(n) })),
    }).map(w => w.name);
    const rankMap = new Map<string, number>();
    orderedNames.forEach((n, idx) => rankMap.set(n, idx));
    const getRank = (r: SplitRow) => {
      const primary = (r.storeNamesSummary ?? '').split('/')[0]?.trim() || '';
      return primary.includes('仓库') || primary.includes('公司') ? 100_000 : (rankMap.get(primary) ?? 50_000);
    };
    return [...raw].sort((a, b) => getRank(a) - getRank(b));
  }, [payments]);
  const shortYm = month.length === 7 ? `${Number(month.slice(5))}月` : month; const { progress } = summary;
  const malls = progress ? progress.totalOpenMallCount - progress.verifiedMallCount : 0; const workers = progress ? progress.totalActiveWhCount - progress.verifiedWhCount : 0;
  const pending = [malls > 0 && `${malls} 家`, workers > 0 && `${workers} 项`].filter(Boolean).join('、');
  const printSummary = () => {
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] ?? c));
    const breakdown = (values:number[]) => account ? '' : values.map(v=>`<td class="n">${esc(moneyBlankZero(v))}</td>`).join('');
    const widths = account ? [17,10,8,12,14,39] : [13,7,6,8,7,7,8,8,11,25];
    const tr = rows.map(r => {
      return `<tr><td>${esc(r.storeNamesSummary)}</td><td>${esc(r.employeeName)}</td><td class="c">${esc(shortYm)}</td><td class="n">${esc(moneyYuan(r.payableMinor))}</td>${breakdown([r.public6385Minor,r.public5733Minor,r.private4203Minor,other(r)])}<td class="c">${esc(r.payAccountLabel)}</td><td class="l">${esc(r.bankRemark)}</td></tr>`;
    }).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(shortYm)}份工资表 · ${scope}</title><style>@page{size:A4 portrait;margin:8mm}body{margin:0;font:9pt/1.35 SimSun,"Songti SC",sans-serif;color:#000}h2{margin:0 0 6px;text-align:center;font-size:14pt;letter-spacing:1px}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #000;padding:2px 4px;word-break:break-all}th{text-align:center;font-weight:700;background:#fff}td.c{text-align:center}td.n{text-align:right;font-variant-numeric:tabular-nums}td.l{text-align:left;font-size:8pt}tr.tot td{font-weight:700}</style></head><body><h2>${esc(shortYm)}份工资表 · ${scope}</h2><table><colgroup>${widths.map(w=>`<col style="width:${w}%">`).join('')}</colgroup><thead><tr><th>门店</th><th>姓名</th><th>月份</th><th>${account ? '转账金额' : '应付工资'}</th>${account ? '' : '<th>对公6385</th><th>对公5733</th><th>工行4203</th><th>其余对私付款</th>'}<th>付款账户</th><th>备注（对公付款不超过${esc(limitYuan)}）</th></tr></thead><tbody>${tr}<tr class="tot"><td class="c">合计</td><td class="c">${rows.length}人</td><td class="c">${esc(shortYm)}</td><td class="n">${esc(moneyYuan(totals.payableMinor))}</td>${breakdown([totals.public6385Minor,totals.public5733Minor,totals.private4203Minor,totals.otherPrivateCombinedMinor])}<td></td><td></td></tr></tbody></table></body></html>`;
    const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; document.body.appendChild(f);
    const doc = f.contentDocument; if (!doc) { f.remove(); return; }
    doc.open(); doc.write(html); doc.close();
    f.contentWindow?.focus(); f.contentWindow?.print();
    window.setTimeout(() => f.remove(), 1000);
  };
  const inline = (x:SplitRow, field:'p6385'|'p5733'|'remark') => {
    const amount = field === 'p6385' ? x.public6385Minor : x.public5733Minor;
    const remark = field === 'remark';
    if (account || !UUID_RE.test(x.employeeId)) return remark ? x.bankRemark : moneyBlankZero(amount);
    const value = drafts[x.employeeId]?.[field] ?? (remark ? x.bankRemark ?? '' : amount ? String(amount/100) : '');
    return <input className={remark ? 'payroll-inline-inp' : 'payroll-inline-inp is-num'} value={value} title={value}
      onChange={e => setDrafts(d => ({ ...d, [x.employeeId]: { ...d[x.employeeId], [field]: e.target.value } }))}
      onBlur={() => void commitInline(x,field)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
  };
  return (
    <section className="payroll-summary">
      <FinanceKpiStrip columns={5} items={kpiItems} />
      <div className="payroll-summary-bar">
        <div className="payroll-summary-progress">
          {progress && <>
            <span>门店 {progress.verifiedMallCount}/{progress.totalOpenMallCount} · 仓库 {progress.verifiedWhCount}/{progress.totalActiveWhCount}</span>
            {pending ? <span className="is-pending">（差 {pending}）</span> : <span className="is-done">✓ 全部已核完</span>}
          </>}
        </div>
        <div className="payroll-summary-actions">
          <div style={{width:124}}><UiSelect ariaLabel="付款账户筛选" choices={choices} value={account || 'all'} placeholder="全部账户" showSearch={false} onChange={v=>setAccount(v === 'all' ? '' : v as Account)} /></div>
          <label className="payroll-cap">对公上限<input inputMode="decimal" value={limitYuan} onChange={e => setLimitYuan(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} onBlur={() => void saveGlobalCap()} />元</label>
          <UiButton type="default" onClick={printSummary}>打印工资表</UiButton>
          <UiButton type="primary" onClick={() => void client.download('finance', { periodMonth: month }).catch(e => Message.error(String(e)))}>导出整月财务工资表</UiButton>
        </div>
      </div>
      <div className="payroll-table-scroll">
      <Table
        className="payroll-summary-table" size="small" border={{ wrapper: true, cell: true }} pagination={false} scroll={{ x: 'max-content' }} data={rows} rowKey="employeeId"
        summary={() => (
          <Table.Summary.Row className="payroll-summary-total-row">
            <Table.Summary.Cell>合计</Table.Summary.Cell>
            <Table.Summary.Cell>{rows.length}人</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'center' }}>{shortYm}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyBlankZero(totals.payableMinor)}</Table.Summary.Cell>
            {(account ? [] : [totals.public6385Minor,totals.public5733Minor,totals.private4203Minor,totals.otherPrivateCombinedMinor]).map((v,i)=>
              <Table.Summary.Cell key={i} style={{textAlign:'right'}}>{moneyBlankZero(v)}</Table.Summary.Cell>)}
            <Table.Summary.Cell />
            <Table.Summary.Cell />
          </Table.Summary.Row>
        )}
        columns={[
          { title: '门店', dataIndex: 'storeNamesSummary', width: 136 },
          { title: '姓名', dataIndex: 'employeeName', width: 76 },
          { title: '月份', width: 64, align: 'center' as const, render: () => shortYm },
          { title: account ? '转账金额' : '应付工资', width: 88, align: 'right' as const, render: (_, r) => <strong>{moneyBlankZero((r as SplitRow).payableMinor)}</strong> },
          ...(account ? [] : [
          { title: '对公6385', width: 96, align: 'right' as const, render: (_:unknown,r:unknown) => inline(r as SplitRow,'p6385') },
          { title: '对公5733', width: 96, align: 'right' as const, render: (_:unknown,r:unknown) => inline(r as SplitRow,'p5733') },
          { title: '工行4203', width: 88, align: 'right' as const, render: (_:unknown,r:unknown) => moneyBlankZero((r as SplitRow).private4203Minor) },
          { title: '其余对私', width: 88, align: 'right' as const, render: (_:unknown,r:unknown) => moneyBlankZero(other(r as SplitRow)) },
          ]),
          {
            title: '付款账户', width: 156,
            render: (_, r) => {
              const parts = ((r as SplitRow).payAccountLabel ?? '').split('/').map(s => s.trim()).filter(Boolean);
              return <div className="payroll-acc-tags">{parts.map(p => <span key={p} className={`payroll-acc-chip is-${accountTone(p)}`}>{p}</span>)}</div>;
            },
          },
          { title: '备注', width: 220, render: (_:unknown,r:unknown) => inline(r as SplitRow,'remark') },
        ]}
      />
      </div>
    </section>
  );
}
