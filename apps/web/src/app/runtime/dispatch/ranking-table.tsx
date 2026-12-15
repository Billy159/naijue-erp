import type { ReactNode } from 'react';
import type { AnalysisItem as Item, AnalysisList, PriceHall, RouteSummary } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import type { Filters } from '../../../dispatch/api.ts';
import { money, pct, Tag, Trend } from './shared.tsx';

type Sort = Filters['sortCol'];
type Column = { title: string; cell: (row: Item) => ReactNode; sort?: Sort; left?: boolean };
const text = (title: string, cell: Column['cell']): Column => ({ title, cell, left: true });
const num = (title: string, cell: Column['cell']): Column => ({ title, cell });

function coverage(r: Item) {
  const cross = r.needCrossHallCount > 0;
  const complete = r.stockedHallCount + r.unstockedHallCount === r.totalHallCount;
  return <div className="ma-coverage">
    <span>{r.brokenHallCount ? <Tag tone={cross ? 'amber' : 'blue'}>{r.brokenHallCount}厅缺码 · {cross ? '需跨厅调' : r.whStock === null ? '待核仓存' : '总仓可补'}</Tag>
      : <small>{r.stockedHallCount ? '暂无已确认缺码' : '暂无已铺厅'}</small>}</span>
    <span><progress value={r.stockedHallCount} max={r.totalHallCount || 1} /> {!r.totalHallCount ? '暂无营业厅' : r.unstockedHallCount ? r.unstockedHallCount + '厅未铺' : complete ? '全厅已铺' : '铺货待核'}</span>
  </div>;
}
function price(h: PriceHall | null) {
  return h ? <>{h.hallName} <b>{money(h.avgPrice)}</b></> : '—';
}
function spread({ highestPriceHall: hi, lowestPriceHall: lo }: Item) {
  if (!hi || !lo || hi.hallId === lo.hallId) return price(hi);
  return <>{price(hi)} <small>vs</small> <span className={hi.avgPrice - lo.avgPrice >= 180 ? 'ma-down' : ''}>{price(lo)}</span></>;
}
function route(r: RouteSummary) {
  return <span title={r.note}>{r.fromName} <b className="ma-arrow">→</b> {r.toName} {r.quantity}件{' '}
    {r.type === 'CROSS' && <Tag tone={r.sameCity ? 'green' : 'amber'}>{r.sameCity ? '同城' : '跨城'}{r.quantity !== 1 && ' · 同店多码'}</Tag>}</span>;
}
function shortage(r: Item) {
  if (r.whStock === null) return <small>部分库存未核准</small>;
  return <Tag tone="red">{!r.whStock ? '0件' : r.hasAnyHotSpec && !r.whHotStock ? r.whStock + '件 (好卖码全空)' : '剩' + r.whStock + '件'}</Tag>;
}
function columns(f: Filters, local: boolean): Column[] {
  const sold = num('销量', r => local ? r.hallSold : r.sold);
  const recent = num('近14天销量', r => local ? <Trend sold={r.hallSold14d} pct={r.hallMomentumPct} /> : <Trend sold={r.sold14d} pct={r.momentumPct} />);
  const last = num('去年销量', r => r.lySold ?? '—');
  const wh = num('总仓现货', r => r.whStock);
  const stock = num(local ? '本店现货' : '营业厅现货', r => local ? r.hallStock : r.storeStock);
  const cost = num('进价', r => money(r.cost));
  const capital = num(local ? '本店占压成本 ↓' : '占压成本 ↓', r => money(r.tiedCapital));
  const advice = (title: string) => text(title, r => r.suggestion ?? '—');
  switch (f.keyword ? 'best' : f.role) {
    case 'profit':
      return [{ ...num('单件毛利', r => money(r.unitMargin)), sort: '' },
        { ...num(local ? '本店毛利' : '毛利额', r => money(r.totalMargin)), sort: 'margin' },
        { ...num('毛利率', r => pct(r.marginRate)), sort: 'rate' }, cost,
        num(local ? '本店均价' : '实售均价', r => money(local ? r.hallAvgPrice : r.avgPrice)), sold,
        ...(local ? [stock, text('最高均价厅参考', r => price(r.highestPriceHall))]
          : [wh, stock, text('最高均价厅 vs 最低均价厅', spread)])];
    case 'shortage':
      return local ? [
        text('缺货类型', r => r.isUnstockedHot ? <Tag tone="blue">全盘热销 · 本店未铺</Tag> : <Tag tone="red">本店好卖 · 缺码</Tag>),
        num('本店销量 / 全盘销量', r => <>{r.hallSold} / {r.sold}</>), stock, wh, advice('补货与铺货建议'),
      ] : [num('总仓现货 ↑', shortage), sold, recent, last, stock,
        text('补单 & 跨厅调货建议', r => <>{r.needReorder ? <Tag tone="red">建议补单</Tag> : <Tag>季末勿补单</Tag>}{' '}
          {r.preferredCross && route(r.preferredCross)}</>)];
    case 'overstock':
      return local ? [capital, stock, num('到店天数', r => r.hallDays == null ? '—' : r.hallDays + '天'), sold, cost, advice('建议调往好卖营业厅')]
        : [capital, wh, stock, sold, cost, text('积压营业厅 & 处理建议', r =>
          r.overstockAction === 'protected' ? '新到保护期，暂观察动销'
            : r.overstockAction === 'transfer' && r.overstockRoute ? route(r.overstockRoute)
            : r.overstockAction === 'return' && r.overstockRoute ? <>建议退仓 · {route(r.overstockRoute)}</> : '暂无可调营业厅')];
    case 'best':
      return local ? [{ ...sold, title: '销量 ↓' }, recent, num('本店均价 (对比全盘)', r =>
        <>{money(r.hallAvgPrice)} <small>({money(r.avgPrice)})</small></>), stock, wh, advice('本店缺码与补货提示')]
        : [{ ...sold, sort: '', cell: r => <>{r.sold} <small>({r.sellingHallCount}厅)</small></> },
          { ...recent, sort: '14d' }, { ...last, sort: 'ly' }, { ...wh, sort: 'wh' }, { ...stock, sort: 'store' },
          text('营业厅断码 / 未铺', coverage)];
  }
}

export function RankingTable({ f, data, profit, sort, show }: {
  f: Filters; data: AnalysisList; profit: boolean; sort: (key: Sort) => void; show: (id: string) => void;
}) {
  if (!profit && f.role === 'profit' && !f.keyword) return <div className="ma-notice">无权查看利润款</div>;
  const cols = columns(f, data.mode === 'STORE' && !data.isSearching);
  return <div className="ma-scroll">
    <table className="ma-main" aria-label="货品分析榜单">
      <thead><tr><th>#</th><th>款号</th><th>品类</th>
        {cols.map(c => <th key={c.title} className={c.left ? '' : 'num'} aria-sort={c.sort === f.sortCol ? 'descending' : undefined}>
          {c.sort === undefined ? c.title : <button onClick={() => sort(c.sort!)}>{c.title} {c.sort === f.sortCol ? '↓' : '↕'}</button>}
        </th>)}<th>操作</th></tr></thead>
      <tbody>{data.items.map((r, i) => {
        const rank = (data.page - 1) * data.pageSize + i + 1;
        return <tr key={r.productId} onClick={() => show(r.productId)}>
          <td><span className="ma-rank" data-top={rank <= 3}>{rank}</span></td>
          <td><b className="ma-code">{r.productCode}</b> {r.isDualFit && <Tag tone="blue">AB双版</Tag>}</td><td>{r.categoryName}</td>
          {cols.map(c => <td key={c.title} className={c.left ? '' : 'num'}>{c.cell(r) ?? '—'}</td>)}
          <td><button className="btn" aria-label={'查看 ' + r.productCode}>查看</button></td>
        </tr>;
      })}</tbody>
    </table>
    {!data.items.length && <div className="ma-notice">暂无符合条件的货品</div>}
  </div>;
}
