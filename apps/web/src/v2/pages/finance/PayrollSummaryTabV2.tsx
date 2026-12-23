import { useCallback, useEffect, useMemo, useState } from 'react';
import { Message, Table } from '@arco-design/web-react';
import type { PayrollHttpClient } from '../../../payroll/client.ts';
import { UiButton } from '../../ui/index.ts';
import { FinanceKpiStrip } from './finance-v2-shared.tsx';
import { orderedWarehouses } from '../../ui/warehouse-order.ts';
import { inferWarehouseCity, inferWarehouseProvince } from '../../ui/warehouse-region.ts';
interface SplitRow {
  employeeId: string; employeeName: string; storeNamesSummary?: string; payableMinor: number; public6385Minor: number; public5733Minor: number; private4203Minor: number;
  private4861Minor?: number; private8547Minor?: number; private6877Minor?: number; otherPrivateMinor: number; payAccountLabel?: string; bankRemark?: string; isManualOverride?: boolean;
}
interface SummaryRes {
  periodMonth: string; config?: { publicCapMinor?: number }; splits: SplitRow[]; totals: Record<string, number>; printRows?: SplitRow[];
  progress?: { verifiedMallCount: number; totalOpenMallCount: number; verifiedWhCount: number; totalActiveWhCount: number };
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
export function PayrollSummaryTabV2({ client, month }: { client: PayrollHttpClient; month: string }) {
  const [summary, setSummary] = useState<SummaryRes>({ periodMonth: month, splits: [], totals: {} }); const [limitYuan, setLimitYuan] = useState('4462');
  const [loadedLimitYuan, setLoadedLimitYuan] = useState('4462'); const [drafts, setDrafts] = useState<Record<string, { p6385?: string; p5733?: string; remark?: string }>>({});
  const load = useCallback(async (clearEmpId?: string) => {
    const v = await client.post<SummaryRes>('monthly-summary/query', { periodMonth: month }); setSummary(v);
    if (clearEmpId) { setDrafts(d => { const next = { ...d }; delete next[clearEmpId]; return next; }); } else { setDrafts({}); }
    if (v.config?.publicCapMinor !== undefined) { const capStr = String(v.config.publicCapMinor / 100); setLimitYuan(capStr); setLoadedLimitYuan(capStr); }
  }, [client, month]);
  useEffect(() => { void load().catch(e => Message.error(String(e))); }, [load]);
  const totals = useMemo(() => {
    const t = summary.totals ?? {}; const p4861 = Number(t.private4861Minor) || 0;
    const p8547 = Number(t.private8547Minor) || 0; const p6877 = Number(t.private6877Minor) || 0;
    const pOther = Number(t.otherPrivateMinor) || 0;
    return {
      payableMinor: Number(t.payableMinor) || 0, public6385Minor: Number(t.public6385Minor) || 0, public5733Minor: Number(t.public5733Minor) || 0,
      private4203Minor: Number(t.private4203Minor) || 0, private4861Minor: p4861, private8547Minor: p8547, otherPrivateCombinedMinor: p4861 + p8547 + p6877 + pOther,
    };
  }, [summary]);
  const kpiItems = useMemo(() => {
    const rawCount = (summary.printRows ?? summary.splits).length; const list = [
      { key: 'payable', label: `总应付 (${rawCount}人)`, value: `¥${moneyYuan(totals.payableMinor)}` },
      { key: 'pub6385', label: '工行奈爵对公 6385', value: `¥${moneyYuan(totals.public6385Minor)}` },
      { key: 'pub5733', label: '工行狄兰对公 5733', value: `¥${moneyYuan(totals.public5733Minor)}` },
      { key: 'priv4203', label: '工行陈春祥 4203', value: `¥${moneyYuan(totals.private4203Minor)}` },
    ];
    if (totals.private4861Minor > 0) list.push({ key: 'priv4861', label: '工行陈春祥 4861', value: `¥${moneyYuan(totals.private4861Minor)}` });
    const rest = totals.otherPrivateCombinedMinor - totals.private4861Minor;
    list.push({ key: 'otherPriv', label: rest > 0 && rest === totals.private8547Minor ? '工行陈松桃 8547' : '其余对私', value: `¥${moneyYuan(rest)}` });
    return list;
  }, [summary, totals]);
  const saveGlobalCap = async () => {
    if (limitYuan === loadedLimitYuan) return;
    if (!/^\d+(\.\d{1,2})?$/.test(limitYuan.trim())) { setLimitYuan(loadedLimitYuan); Message.warning('请输入非负金额，最多两位小数'); return; }
    try {
      await client.post('global-config/save', { publicCapMinor: Math.round((Number(limitYuan) || 0) * 100) });
      setLoadedLimitYuan(limitYuan);
      await load();
      Message.success('全局对公实发上限已更新');
    } catch (e) { Message.error(String(e)); }
  };
  const commitInline = async (row: SplitRow, field: 'p6385' | 'p5733' | 'remark') => {
    if (!UUID_RE.test(row.employeeId)) return;
    const rowDraft = drafts[row.employeeId];
    if (!rowDraft || rowDraft[field] === undefined) return;
    const next6385 = rowDraft.p6385 !== undefined ? Math.max(0, Math.round((Number(rowDraft.p6385) || 0) * 100)) : row.public6385Minor;
    const next5733 = rowDraft.p5733 !== undefined ? Math.max(0, Math.round((Number(rowDraft.p5733) || 0) * 100)) : row.public5733Minor;
    const nextRemark = rowDraft.remark !== undefined ? rowDraft.remark : (row.bankRemark ?? '');
    if (next6385 === row.public6385Minor && next5733 === row.public5733Minor && nextRemark === (row.bankRemark ?? '')) {
      setDrafts(d => { const next = { ...d }; delete next[row.employeeId]; return next; });
      return;
    }
    try {
      await client.post('payment-override/save', {
        periodMonth: month, employeeId: row.employeeId, employeeName: row.employeeName, public6385Minor: next6385, public5733Minor: next5733, bankRemark: nextRemark,
      });
      await load(row.employeeId);
      Message.success('已保存');
    } catch (e) { Message.error(String(e)); }
  };
  const rows = useMemo(() => {
    const raw = summary.printRows ?? summary.splits; const storeNames = [...new Set(raw.map(r => (r.storeNamesSummary ?? '').split('/')[0]?.trim() || ''))].filter(Boolean);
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
  }, [summary]);
  const shortYm = month.length === 7 ? `${Number(month.slice(5))}月` : month; const { progress } = summary;
  const malls = progress ? progress.totalOpenMallCount - progress.verifiedMallCount : 0; const workers = progress ? progress.totalActiveWhCount - progress.verifiedWhCount : 0;
  const pending = [malls > 0 && `${malls} 家`, workers > 0 && `${workers} 项`].filter(Boolean).join('、');
  const printSummary = () => {
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] ?? c));
    const tr = rows.map(r => {
      const other = (r.private4861Minor ?? 0) + (r.private8547Minor ?? 0) + (r.private6877Minor ?? 0) + r.otherPrivateMinor;
      return `<tr><td>${esc(r.storeNamesSummary)}</td><td>${esc(r.employeeName)}</td><td class="c">${esc(shortYm)}</td><td class="n">${esc(moneyYuan(r.payableMinor))}</td><td class="n">${esc(moneyBlankZero(r.public6385Minor))}</td><td class="n">${esc(moneyBlankZero(r.public5733Minor))}</td><td class="n">${esc(moneyBlankZero(r.private4203Minor))}</td><td class="n">${esc(moneyBlankZero(other))}</td><td class="c">${esc(r.payAccountLabel)}</td><td class="l">${esc(r.bankRemark)}</td></tr>`;
    }).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(shortYm)}份直营店铺工资表</title><style>@page{size:A4 portrait;margin:8mm}body{margin:0;font:9pt/1.35 SimSun,"Songti SC",sans-serif;color:#000}h2{margin:0 0 6px;text-align:center;font-size:14pt;letter-spacing:1px}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #000;padding:2px 4px;word-break:break-all}th{text-align:center;font-weight:700;background:#fff}td.c{text-align:center}td.n{text-align:right;font-variant-numeric:tabular-nums}td.l{text-align:left;font-size:8pt}tr.tot td{font-weight:700}</style></head><body><h2>${esc(shortYm)}份直营店铺工资表</h2><table><colgroup><col style="width:13%"><col style="width:7%"><col style="width:6%"><col style="width:8%"><col style="width:7%"><col style="width:7%"><col style="width:8%"><col style="width:8%"><col style="width:11%"><col style="width:25%"></colgroup><thead><tr><th>门店</th><th>姓名</th><th>月份</th><th>应付工资</th><th>对公6385</th><th>对公5733</th><th>工行4203</th><th>其余对私付款</th><th>付款账户</th><th>备注（对公付款不超过${esc(limitYuan)}）</th></tr></thead><tbody>${tr}<tr class="tot"><td class="c">合计</td><td class="c">${rows.length}人</td><td class="c">${esc(shortYm)}</td><td class="n">${esc(moneyYuan(totals.payableMinor))}</td><td class="n">${esc(moneyBlankZero(totals.public6385Minor))}</td><td class="n">${esc(moneyBlankZero(totals.public5733Minor))}</td><td class="n">${esc(moneyBlankZero(totals.private4203Minor))}</td><td class="n">${esc(moneyBlankZero(totals.otherPrivateCombinedMinor))}</td><td></td><td></td></tr></tbody></table></body></html>`;
    const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; document.body.appendChild(f);
    const doc = f.contentDocument; if (!doc) { f.remove(); return; }
    doc.open(); doc.write(html); doc.close();
    f.contentWindow?.focus(); f.contentWindow?.print();
    window.setTimeout(() => f.remove(), 1000);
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
          <label className="payroll-cap">对公上限<input inputMode="decimal" value={limitYuan} onChange={e => setLimitYuan(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} onBlur={() => void saveGlobalCap()} />元</label>
          <UiButton type="default" onClick={printSummary}>打印工资表</UiButton>
          <UiButton type="primary" onClick={() => void client.download('finance', { periodMonth: month }).catch(e => Message.error(String(e)))}>导出财务工资表</UiButton>
        </div>
      </div>
      <div className="payroll-table-scroll">
      <Table
        className="payroll-summary-table" size="small" border={{ wrapper: true, cell: true }} pagination={false} scroll={{ x: 'max-content' }} data={rows} rowKey="employeeId"
        summary={() => (
          <Table.Summary.Row className="payroll-summary-total-row">
            <Table.Summary.Cell>合计</Table.Summary.Cell>
            <Table.Summary.Cell>{rows.length}人</Table.Summary.Cell>
            <Table.Summary.Cell>{shortYm}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyBlankZero(totals.payableMinor)}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyBlankZero(totals.public6385Minor)}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyBlankZero(totals.public5733Minor)}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyBlankZero(totals.private4203Minor)}</Table.Summary.Cell>
            <Table.Summary.Cell style={{ textAlign: 'right' }}>{moneyBlankZero(totals.otherPrivateCombinedMinor)}</Table.Summary.Cell>
            <Table.Summary.Cell />
            <Table.Summary.Cell />
          </Table.Summary.Row>
        )}
        columns={[
          { title: '门店', dataIndex: 'storeNamesSummary', width: 136 },
          { title: '姓名', dataIndex: 'employeeName', width: 76 },
          { title: '月份', width: 64, align: 'center' as const, render: () => shortYm },
          { title: '应付工资', width: 88, align: 'right' as const, render: (_, r) => <strong>{moneyBlankZero((r as SplitRow).payableMinor)}</strong> },
          {
            title: '对公6385', width: 96, align: 'right' as const,
            render: (_, r) => {
              const x = r as SplitRow; const val = drafts[x.employeeId]?.p6385 ?? (x.public6385Minor ? String(x.public6385Minor / 100) : '');
              return UUID_RE.test(x.employeeId) ? (
                <input
                  className="payroll-inline-inp is-num" value={val} placeholder=""
                  onChange={e => setDrafts(d => ({ ...d, [x.employeeId]: { ...d[x.employeeId], p6385: e.target.value } }))}
                  onBlur={() => void commitInline(x, 'p6385')}
                  onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
                />
              ) : moneyBlankZero(x.public6385Minor);
            },
          },
          {
            title: '对公5733', width: 96, align: 'right' as const,
            render: (_, r) => {
              const x = r as SplitRow; const val = drafts[x.employeeId]?.p5733 ?? (x.public5733Minor ? String(x.public5733Minor / 100) : '');
              return UUID_RE.test(x.employeeId) ? (
                <input
                  className="payroll-inline-inp is-num" value={val} placeholder=""
                  onChange={e => setDrafts(d => ({ ...d, [x.employeeId]: { ...d[x.employeeId], p5733: e.target.value } }))}
                  onBlur={() => void commitInline(x, 'p5733')}
                  onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
                />
              ) : moneyBlankZero(x.public5733Minor);
            },
          },
          { title: '工行4203', width: 88, align: 'right' as const, render: (_, r) => moneyBlankZero((r as SplitRow).private4203Minor) },
          {
            title: '其余对私', width: 88, align: 'right' as const,
            render: (_, r) => {
              const x = r as SplitRow;
              return moneyBlankZero((x.private4861Minor ?? 0) + (x.private8547Minor ?? 0) + (x.private6877Minor ?? 0) + x.otherPrivateMinor);
            },
          },
          {
            title: '付款账户', width: 156,
            render: (_, r) => {
              const parts = ((r as SplitRow).payAccountLabel ?? '').split('/').map(s => s.trim()).filter(Boolean);
              return <div className="payroll-acc-tags">{parts.map(p => <span key={p} className={`payroll-acc-chip is-${accountTone(p)}`}>{p}</span>)}</div>;
            },
          },
          {
            title: '备注', width: 180,
            render: (_, r) => {
              const x = r as SplitRow; const val = drafts[x.employeeId]?.remark ?? (x.bankRemark ?? '');
              return UUID_RE.test(x.employeeId) ? (
                <input
                  className="payroll-inline-inp" value={val} placeholder=""
                  onChange={e => setDrafts(d => ({ ...d, [x.employeeId]: { ...d[x.employeeId], remark: e.target.value } }))}
                  onBlur={() => void commitInline(x, 'remark')}
                  onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
                />
              ) : (x.bankRemark ?? '');
            },
          },
        ]}
      />
      </div>
    </section>
  );
}
