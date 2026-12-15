import { Fragment, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { AnalysisProduct as Product, HallAnalysis, Option, Spec, StockCell } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { donorPolicy, routeQuantity } from '../../../../../../packages/application/src/merchandise-analysis-engine.ts';
import type { Filters } from '../../../dispatch/api.ts';
import { money, Tag, Trend, useRead, type Source } from './shared.tsx';

type Match = (spec: Spec) => boolean;
const name = (options: readonly Option[], id: string) => options.find(o => o.id === id)?.name ?? '—';
function stockTotal(cells: readonly StockCell[]) {
  let total = 0n;
  for (const c of cells) {
    if (c.stock === null) return null;
    total += BigInt(c.stock);
  }
  return cells.length ? total : null;
}
const stockText = (cells: readonly StockCell[]) => stockTotal(cells) ?? '—';
const sizes = (p: Product) => p.sizeColumns.map(s => <th key={s.sizeId}>{s.sizeName}</th>);
function Pills({ label, options, value, select }: { label: string; options: readonly Option[]; value: string; select: (id: string) => void }) {
  if (options.length < 2) return null;
  return <div className="ma-pills"><small>{label}</small>{[{ id: '', name: '全部' }, ...options].map(o =>
    <button key={o.id} aria-pressed={value === o.id} onClick={() => select(o.id)}>{o.name}</button>)}</div>;
}
function Panel({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return <section className="ma-box"><div className="ma-bar"><strong>{title}</strong>{extra}</div>
    <div className="ma-grid">{children}</div></section>;
}
function Kpis({ p, profit }: { p: Product; profit: boolean }) {
  const local = p.mode === 'STORE';
  const card = (label: string, value: ReactNode) => <div><small>{label}</small><b>{value}</b></div>;
  return <div className="ma-kpis">
    {card((local ? '本店' : '') + '销量 / 近14天环比', <Trend sold={local ? p.hallSold : p.sold} pct={local ? p.hallMomentumPct : p.momentumPct} />)}
    {card('去年同期销量', (local ? p.hallLySold : p.lySold) ?? '—')}
    {card('总仓现货 / 营业厅现货', (p.whStock ?? '—') + ' / ' + (p.storeStock ?? '—'))}
    {card('进价 / 实售均价', money(p.cost) + ' / ' + money(local ? p.hallAvgPrice : p.avgPrice))}
    {profit ? card('单件毛利 / 吊牌价', money(p.unitMargin) + ' / ' + money(p.retailPrice)) : card('吊牌价', money(p.retailPrice))}
  </div>;
}

function Matrix({ p, match }: { p: Product; match: Match }) {
  const cells = p.matrix.filter(match);
  const groups = new Map<string, StockCell[]>();
  for (const c of cells) {
    const key = c.colorId + '/' + c.fitId;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }
  return <Panel title={(p.sourceWarehouseName || '总仓') + '现货矩阵'} extra={<small>红色 0 表示好卖码无现货，— 表示库存未核准或无此规格</small>}>
    {!groups.size ? <div className="ma-notice">暂无对应规格</div> : <table>
      <thead><tr><th>颜色</th><th>版型</th><th>项目</th>{sizes(p)}<th>合计</th></tr></thead>
      <tbody>{[...groups].map(([key, group]) => {
        const first = group[0]!;
        const bySize = new Map(group.map(c => [c.sizeId, c]));
        return <Fragment key={key}><tr>
          <td rowSpan={2}>{name(p.colors, first.colorId)}</td><td rowSpan={2}>{name(p.fits, first.fitId)}</td><td>总仓现货</td>
          {p.sizeColumns.map(s => {
            const c = bySize.get(s.sizeId);
            if (c?.stock == null) return <td key={s.sizeId} className="ma-unknown" title={c ? '库存未核准' : '无此规格'}>—</td>;
            return <td key={s.sizeId} className={c.stock ? 'ma-has' : c.isMissing ? 'ma-missing' : 'ma-zero'}>
              {c.stock || (c.isMissing ? '0' : '·')}</td>;
          })}<td><b>{stockText(group)}</b></td></tr>
          <tr className="ma-ref"><td>全盘已售</td>{p.sizeColumns.map(s => <td key={s.sizeId}>{bySize.get(s.sizeId)?.sold ?? '—'}</td>)}
            <td>{group.reduce((n, c) => n + BigInt(c.sold), 0n).toString()}</td></tr></Fragment>;
      })}</tbody>
      {groups.size > 1 && <tfoot><tr><td colSpan={3}>总仓现货合计</td>
        {p.sizeColumns.map(s => <td key={s.sizeId}>{stockText(cells.filter(c => c.sizeId === s.sizeId))}</td>)}<td>{stockText(cells)}</td></tr></tfoot>}
    </table>}
  </Panel>;
}

function visibleRoutes(routes: Product['routes'], match: Match): Product['routes'] {
  return routes.flatMap(r => {
    const lines = r.lines.filter(match);
    if (!lines.length) return [];
    const qty = routeQuantity(lines);
    if (r.type === 'WH' && qty === routeQuantity(r.lines)) return [{ ...r, lines }];
    const action = r.type === 'RETURN' ? '可退' : r.type === 'WH' ? '可补' : '可调';
    return [{ ...r, lines, isFullClear: false, note: `当前筛选${action} ${qty} 件（整款状态请切回全部颜色/版型查看）` }];
  });
}
function Routes({ p }: { p: Product }) {
  const rows = p.routes;
  return <Panel title="调配建议" extra={<small>总仓优先 · 跨厅优先多码同店，同量优先同城 · 仅调拨已核准的可调规格</small>}>
    {!rows.length ? <div className="ma-notice">{p.overstockAction === 'protected' ? '新到保护期，暂观察动销' : '暂无调配建议'}</div> : <table className="ma-routes">
      <thead><tr><th>方式</th><th>调出方</th><th>→</th><th>调入方</th><th>尺码与件数 / 调配规则</th></tr></thead>
      <tbody>{rows.map((r, index) => <tr key={index}>
        <td>{r.type === 'WH' ? <Tag tone="blue">总仓补货</Tag> : r.type === 'RETURN' ? <Tag>{r.isFullClear ? '整款退仓' : '部分退仓'}</Tag>
          : <Tag tone={r.sameCity ? 'green' : 'amber'}>跨厅调货 · {r.sameCity ? '同城' : '跨城'}</Tag>}</td>
        <td>{r.fromName}</td><td className="ma-arrow">→</td><td>{r.toName}</td>
        <td><div className="ma-lines">{r.lines.map(l => <Tag key={l.skuId} tone="blue">
          {p.colors.length > 1 && name(p.colors, l.colorId) + ' '}{p.isDualFit && name(p.fits, l.fitId) + ' '}
          {p.sizeColumns.find(s => s.sizeId === l.sizeId)?.sizeName ?? '—'} × {l.quantity}</Tag>)}<small>{r.note}</small></div></td>
      </tr>)}</tbody>
    </table>}
  </Panel>;
}

const hallTabs = ['已铺营业厅', '好卖缺码', '滞销可调', '未铺营业厅'];
const orders = { sold: '销量', stock: '现货', avgPrice: '均价' };
type Order = keyof typeof orders;
function Halls({ p, match, filtered }: { p: Product; match: Match; filtered: boolean }) {
  const [tab, choose] = useState(0), [order, sort] = useState<Order>('sold');
  const known = new Set(p.matrix.filter(c => c.transferable && c.stock !== null).map(c => c.skuId));
  const clearing = new Set(p.routes.filter(r => r.isFullClear).map(r => r.fromHallId));
  const rows = p.halls.map(h => {
    const cells = h.cells.filter(match);
    const policy = donorPolicy(h);
    const full = policy === 'full';
    const available = (c: StockCell) => known.has(c.skuId) && c.stock !== null ? c.stock : 0;
    const excess = (c: StockCell) => policy !== 'protected' && available(c) > 1;
    return { h, cells, stock: stockTotal(cells), sold: h.sold, avgPrice: h.avgPrice, full, excess,
      broken: h.isBroken && cells.some(c => c.isMissing), donor: full ? cells.some(c => available(c) > 0) : cells.some(excess) };
  }).sort((a, b) => {
    const left = a[order] ?? -Infinity, right = b[order] ?? -Infinity;
    return left < right ? 1 : left > right ? -1 : 0;
  });
  const groups = [rows, rows.filter(r => r.broken), rows.filter(r => r.donor)];
  const current = (h: HallAnalysis) => h.hallId === p.hallId && <Tag tone="blue">当前选中</Tag>;
  const tabs = <div className="ma-pills">{hallTabs.map((label, i) =>
    <button key={label} aria-pressed={tab === i} onClick={() => choose(i)}>{label} {groups[i]?.length ?? p.unstockedHalls.length}</button>)}</div>;
  const sorting = <div className="ma-pills">{(Object.keys(orders) as Order[]).map(k =>
    <button key={k} aria-pressed={order === k} onClick={() => sort(k)}>{orders[k]} ↓</button>)}</div>;
  return <Panel title="各营业厅明细" extra={<>{tabs}{tab !== 3 && sorting}
    {filtered && tab !== 3 && <small>现货按所选规格显示，销量和均价按整款统计</small>}</>}>
    {tab === 3 ? !p.unstockedHalls.length ? <div className="ma-notice">暂无已确认未铺的营业厅</div> : <table>
      <thead><tr><th>营业厅</th><th>同城/片区</th><th>本店同类在架情况</th><th>铺货建议</th></tr></thead>
      <tbody>{p.unstockedHalls.map(h => <tr key={h.hallId}>
        <td>{h.hallName} {current(h)}</td><td>{h.city || '—'}</td><td>在架 {h.onShelfCount} 款 · 近30天售 {h.sold30d} 件</td>
        <td><Tag tone={h.isCrowded ? 'amber' : 'green'}>{h.suggestion}</Tag></td>
      </tr>)}</tbody>
    </table> : !groups[tab]?.length ? <div className="ma-notice">暂无符合条件的营业厅</div> : <table>
      <thead><tr><th>营业厅</th><th>销量</th><th>均价</th><th>现货</th>{p.isDualFit && <th>版型现货</th>}{sizes(p)}</tr></thead>
      <tbody>{groups[tab].map(({ h, cells, broken, donor, full, excess }) =>
        <tr key={h.hallId} className={h.hallId === p.hallId ? 'ma-selected' : ''}>
          <td><div className="ma-lines">{h.hallName} {current(h)}{broken && <Tag tone="red">好卖缺码</Tag>}
            {h.daysSinceArrival != null && h.daysSinceArrival < 21 && <Tag tone="green">新到{h.daysSinceArrival}天</Tag>}
            {donor && <Tag tone="amber">{!full ? '滞销重码' : clearing.has(h.hallId) ? '60天0销整撤' : '60天0销，部分可调'}</Tag>}
            {h.outletStock === null ? <Tag>特卖仓待核</Tag> : h.outletStock !== 0 && <Tag>另特卖仓{h.outletStock}件</Tag>}
            {h.bulkSold > 0 && <Tag>另团购{h.bulkSold}件</Tag>}</div></td>
          <td>{h.sold}</td><td>{money(h.avgPrice)}</td><td><b>{stockText(cells)}</b></td>
          {p.isDualFit && <td>{p.fits.map(fit => {
            const part = cells.filter(c => c.fitId === fit.id);
            return part.length ? <div key={fit.id}>{fit.name} {stockText(part)}</div> : null;
          })}</td>}
          {p.sizeColumns.map(s => {
            const part = cells.filter(c => c.sizeId === s.sizeId);
            const qty = stockText(part);
            const missing = part.some(c => c.isMissing);
            const detail = part.map(c => [name(p.colors, c.colorId), name(p.fits, c.fitId), c.isMissing ? '缺' : c.stock ?? '—'].join(' '));
            if (qty === '—') return <td key={s.sizeId} title={detail.join('\n')} className={missing ? 'ma-missing' : 'ma-unknown'}>{missing ? '— / 缺' : '—'}</td>;
            return <td key={s.sizeId} title={detail.join('\n')} className={missing ? 'ma-missing' : part.some(excess) ? 'ma-excess' : ''}>
              {missing ? <>{qty !== 0n && <span className={part.some(excess) ? 'ma-extra' : ''}>{qty} / </span>}缺</>
                : qty || <span className="ma-zero">·</span>}</td>;
          })}
        </tr>)}</tbody>
    </table>}
  </Panel>;
}

export function ProductDrawer({ source, id, f, profit, close }: {
  source: Source; id: string; f: Filters; profit: boolean; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [color, tint] = useState(''), [fit, cut] = useState('');
  const { data, notice } = useRead(source, useCallback((signal: AbortSignal) =>
    source.client.getAnalysisProduct(id, f, signal), [source.client, id, f]));
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const match: Match = c => (!color || color === c.colorId) && (!fit || fit === c.fitId);
  const filtered = !!(color || fit);
  const p = data && filtered ? { ...data, routes: visibleRoutes(data.routes, match) } : data;
  const button = <button className="btn" onClick={close}>关闭</button>;
  return <dialog className="ma-drawer" aria-label="单款详情" ref={dialog} onCancel={close}
    onClick={e => { if (e.target === dialog.current && e.clientX < e.currentTarget.getBoundingClientRect().left) close(); }}>
    <header className="ma-dhead">
      {p ? <><h2><span className="ma-code">{p.productCode}</span> {p.isDualFit && <Tag tone="blue">AB双版</Tag>}{' '}
        <small>{p.categoryName} · {p.seasons.map(s => s.name).join('/') || '—'}</small></h2>
        <Pills label="颜色" options={p.colors} value={color} select={tint} />
        <Pills label="版型" options={p.fits} value={fit} select={cut} /></> : <h2>单款详情</h2>}{button}
    </header>
    {p ? <><div className="ma-body">
      <Kpis p={p} profit={profit && p.canViewProfit} />
      <Matrix p={p} match={match} />
      <Routes p={p} />
      <Halls p={p} match={match} filtered={filtered} />
    </div>
    <footer className="ma-dfoot"><span>{p.hallName && p.hallName + ' · '}占压成本 <b>{money(p.tiedCapital)}</b>
      {profit && p.canViewProfit && <>　周期毛利 <b>{money(p.totalMargin)}</b></>}</span>{button}</footer></> : notice}
  </dialog>;
}
