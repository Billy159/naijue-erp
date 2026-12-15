import type { ReactNode } from 'react';
import type { AnalysisItem, AnalysisList, PriceHall, RouteSummary } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { UiButton, UiCellLink, UiDataTable, UiEmpty, UiSortHeading, type UiDataColumn } from '../../ui/index.ts';
import { formatInt, formatMoney, formatPct, type DispatchFilters, type DispatchSortCol } from './model.ts';

type BadgeTone = 'primary' | 'success' | 'warning' | 'danger' | 'neutral';

export function DispatchTag({ tone = 'neutral', children, title }: { readonly tone?: BadgeTone; readonly children: ReactNode; readonly title?: string }) {
  return <span className={`dp-v2-tag dp-v2-tag--${tone}`} {...(title ? { title } : {})}>{children}</span>;
}

export function DispatchTrend({ sold, pct }: { readonly sold: number | null; readonly pct: number | null }) {
  return (
    <span className="dp-v2-trend">
      <span className="dp-v2-num-strong">{formatInt(sold)}</span>
      {pct !== null ? (
        <span className={`dp-v2-pct ${pct > 0 ? 'is-up' : pct < 0 ? 'is-down' : 'is-flat'}`}>
          {pct > 0 ? `↑${pct}%` : pct < 0 ? `↓${Math.abs(pct)}%` : '持平 0%'}
        </span>
      ) : null}
    </span>
  );
}

function renderCoverage(row: AnalysisItem) {
  const cross = row.needCrossHallCount > 0;
  const complete = row.stockedHallCount + row.unstockedHallCount === row.totalHallCount;
  const ratio = row.totalHallCount > 0 ? Math.min(100, Math.round((row.stockedHallCount / row.totalHallCount) * 100)) : 0;
  const statusNode = row.brokenHallCount > 0
    ? <DispatchTag tone={cross ? 'warning' : row.whStock === null ? 'neutral' : 'primary'}>{row.brokenHallCount}厅缺码 · {cross ? '跨厅调' : row.whStock === null ? '待核存' : '总仓补'}</DispatchTag>
    : <span className="dp-v2-muted-state">{row.stockedHallCount > 0 ? '齐码正常' : '暂无已铺厅'}</span>;
  const coverLabel = !row.totalHallCount ? '暂无营业厅' : row.unstockedHallCount > 0 ? `${row.unstockedHallCount}厅未铺` : complete ? '全厅已铺' : '铺货待核';
  return (
    <div className="dp-v2-coverage">
      <div className="dp-v2-coverage-status">{statusNode}</div>
      <div className="dp-v2-coverage-meter">
        <span className="dp-v2-coverage-bar" aria-hidden="true"><span className="dp-v2-coverage-bar-fill" style={{ width: `${ratio}%` }} /></span>
        <span className="dp-v2-coverage-ratio">{row.stockedHallCount}/{row.totalHallCount}</span>
        <span className="dp-v2-coverage-text">{coverLabel}</span>
      </div>
    </div>
  );
}

function renderPriceHall(h: PriceHall | null) {
  return h ? <span className="dp-v2-price-hall"><span>{h.hallName}</span><strong>{formatMoney(h.avgPrice)}</strong></span> : <span className="dp-v2-muted">—</span>;
}

function renderPriceSpread(row: AnalysisItem) {
  const { highestPriceHall: hi, lowestPriceHall: lo } = row;
  if (!hi || !lo || hi.hallId === lo.hallId) return renderPriceHall(hi);
  const diff = hi.avgPrice - lo.avgPrice, wide = diff >= 180;
  return (
    <span className="dp-v2-spread">
      {renderPriceHall(hi)}<span className="dp-v2-spread-sep">vs</span>
      <span className={`dp-v2-price-hall${wide ? ' is-low-warn' : ''}`}><span>{lo.hallName}</span><strong>{formatMoney(lo.avgPrice)}</strong></span>
      {wide ? <span className="dp-v2-spread-diff">-{formatMoney(Math.round(diff))}</span> : null}
    </span>
  );
}

function renderRouteChip(r: RouteSummary) {
  return (
    <span className="dp-v2-route-chip" title={r.note}>
      <span className="dp-v2-route-path">{r.fromName}<span className="dp-v2-route-arrow" aria-hidden="true">→</span>{r.toName}</span>
      <strong className="dp-v2-route-qty">{r.quantity}件</strong>
      {r.type === 'CROSS' ? <DispatchTag tone={r.sameCity ? 'success' : 'warning'}>{r.sameCity ? '同城' : '跨城'}{r.quantity !== 1 ? '·多码' : ''}</DispatchTag> : null}
    </span>
  );
}

function renderShortageStock(row: AnalysisItem) {
  if (row.whStock === null) return <span className="dp-v2-muted">部分库存未核准</span>;
  if (row.whStock === 0) return <DispatchTag tone="danger">0件</DispatchTag>;
  if (row.hasAnyHotSpec && !row.whHotStock) return <DispatchTag tone="danger">{row.whStock}件（好卖码全空）</DispatchTag>;
  return <DispatchTag tone="danger">剩 {row.whStock} 件</DispatchTag>;
}

export interface DispatchRankingTableV2Props {
  readonly filters: DispatchFilters;
  readonly data: AnalysisList | null;
  readonly loading: boolean;
  readonly canViewProfit: boolean;
  readonly activeProductId: string | null;
  readonly scrollRef: React.RefObject<HTMLDivElement | null>;
  readonly onSort: (sortCol: DispatchSortCol) => void;
  readonly onSelectProduct: (item: AnalysisItem) => void;
  readonly onResetFilters: () => void;
  readonly onExitSearch: () => void;
}

export function DispatchRankingTableV2({
  filters, data, loading, canViewProfit, activeProductId, scrollRef, onSort, onSelectProduct, onResetFilters, onExitSearch,
}: DispatchRankingTableV2Props) {
  const effectiveRole = filters.keyword ? 'best' : filters.role;
  const local = data ? data.mode === 'STORE' && !data.isSearching : Boolean(filters.hallId && !filters.keyword);
  const rows = data?.items ?? [];
  const pageBase = data ? (data.page - 1) * data.pageSize : 0;

  const sortHead = (label: string, sortKey: DispatchSortCol) => (
    <UiSortHeading label={label} {...(filters.sortCol === sortKey ? { direction: 'descending' as const } : {})} onClick={() => onSort(sortKey)} />
  );
  const numCol = (key: string, label: string, render: (row: AnalysisItem) => ReactNode, sortKey?: DispatchSortCol): UiDataColumn<AnalysisItem> => ({
    key, header: sortKey !== undefined ? sortHead(label, sortKey) : label, headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular',
    ...(sortKey !== undefined && filters.sortCol === sortKey ? { headerAriaSort: 'descending' as const } : {}), render,
  });
  const textCol = (key: string, label: string, render: (row: AnalysisItem) => ReactNode, className?: string): UiDataColumn<AnalysisItem> => ({
    key, header: label, ...(className ? { className } : {}), render,
  });

  const soldCol = numCol('sold', '销量', r => formatInt(local ? r.hallSold : r.sold));
  const recentCol = numCol('recent', '近14天销量', r => local ? <DispatchTrend sold={r.hallSold14d} pct={r.hallMomentumPct} /> : <DispatchTrend sold={r.sold14d} pct={r.momentumPct} />);
  const lastCol = numCol('ly', '去年销量', r => formatInt(local ? r.hallLySold : r.lySold));
  const whCol = numCol('wh', '总仓现货', r => formatInt(r.whStock));
  const storeStockCol = numCol('storeStock', local ? '本店现货' : '营业厅现货', r => formatInt(local ? r.hallStock : r.storeStock));
  const costCol = numCol('cost', '进价', r => formatMoney(r.cost));
  const capitalCol = numCol('capital', local ? '本店占压成本 ↓' : '占压成本 ↓', r => <strong className="dp-v2-num-strong">{formatMoney(r.tiedCapital)}</strong>);
  const adviceCol = (title: string) => textCol('advice', title, r => <span className="dp-v2-advice-text" title={r.suggestion ?? undefined}>{r.suggestion ?? '—'}</span>);

  let middleCols: UiDataColumn<AnalysisItem>[];
  switch (effectiveRole) {
    case 'profit':
      middleCols = canViewProfit ? [
        numCol('unitMargin', '单件毛利', r => <strong className="dp-v2-num-strong">{formatMoney(r.unitMargin)}</strong>, ''),
        numCol('totalMargin', local ? '本店毛利' : '毛利额', r => formatMoney(r.totalMargin), 'margin'),
        numCol('marginRate', '毛利率', r => formatPct(r.marginRate), 'rate'),
        costCol, numCol('avgPrice', local ? '本店均价' : '实售均价', r => formatMoney(local ? r.hallAvgPrice : r.avgPrice)), soldCol,
        ...(local ? [storeStockCol, textCol('highestPriceHall', '最高均价厅参考', r => renderPriceHall(r.highestPriceHall))]
          : [whCol, storeStockCol, textCol('priceSpread', '最高均价厅 vs 最低均价厅', renderPriceSpread)]),
      ] : [];
      break;
    case 'shortage':
      middleCols = local ? [
        textCol('shortageType', '缺货类型', r => r.isUnstockedHot ? <DispatchTag tone="primary">全盘热销 · 本店未铺</DispatchTag> : <DispatchTag tone="danger">本店好卖 · 缺码</DispatchTag>),
        numCol('soldCompare', '本店 / 全盘销量', r => <span><strong className="dp-v2-num-strong">{formatInt(r.hallSold)}</strong><span className="dp-v2-muted"> / {formatInt(r.sold)}</span></span>),
        storeStockCol, whCol, adviceCol('补货与铺货建议'),
      ] : [
        numCol('whShortage', '总仓现货 ↑', renderShortageStock), soldCol, recentCol, lastCol, storeStockCol,
        textCol('shortageAction', '补单 & 跨厅调货建议', r => (
          <div className="dp-v2-action-cell">
            {r.needReorder ? <DispatchTag tone="danger">建议补单</DispatchTag> : <DispatchTag tone="neutral">季末勿补单</DispatchTag>}
            {r.preferredCross ? renderRouteChip(r.preferredCross) : null}
          </div>
        )),
      ];
      break;
    case 'overstock':
      middleCols = local ? [
        ...(canViewProfit ? [capitalCol] : []),
        numCol('storeStock', canViewProfit ? '本店现货' : '本店积压现货', r => canViewProfit ? formatInt(r.hallStock) : <strong className="dp-v2-num-strong">{formatInt(r.hallStock)}</strong>),
        numCol('hallDays', '到店天数', r => (r.hallDays === null ? '—' : `${r.hallDays}天`)), soldCol,
        ...(canViewProfit ? [costCol] : []), adviceCol('建议调往好卖营业厅'),
      ] : [
        ...(canViewProfit ? [capitalCol] : [numCol('overstockQty', '积压现货', r => <strong className="dp-v2-num-strong">{formatInt(r.totalStock)}</strong>)]),
        whCol, storeStockCol, soldCol, ...(canViewProfit ? [costCol] : []),
        textCol('overstockAction', '积压营业厅 & 处理建议', r => (
          <div className="dp-v2-action-cell">
            {r.overstockAction === 'protected' ? <DispatchTag tone="success">新到保护期 · 暂观察动销</DispatchTag>
              : r.overstockAction === 'transfer' && r.overstockRoute ? renderRouteChip(r.overstockRoute)
              : r.overstockAction === 'return' && r.overstockRoute ? <><DispatchTag tone="warning">建议退仓</DispatchTag>{renderRouteChip(r.overstockRoute)}</>
              : <span className="dp-v2-muted">暂无可调营业厅</span>}
          </div>
        )),
      ];
      break;
    default:
      middleCols = local ? [
        numCol('sold', '销量 ↓', r => <strong className="dp-v2-num-strong">{formatInt(r.hallSold)}</strong>), recentCol,
        numCol('avgCompare', '本店均价 (全盘)', r => <span><strong className="dp-v2-num-strong">{formatMoney(r.hallAvgPrice)}</strong><span className="dp-v2-muted"> ({formatMoney(r.avgPrice)})</span></span>),
        storeStockCol, whCol, adviceCol('本店缺码与补货提示'),
      ] : [
        numCol('sold', '销量', r => <span><strong className="dp-v2-num-strong">{formatInt(r.sold)}</strong><span className="dp-v2-muted"> ({r.sellingHallCount}厅)</span></span>, ''),
        { ...recentCol, header: sortHead('近14天销量', '14d'), ...(filters.sortCol === '14d' ? { headerAriaSort: 'descending' as const } : {}) },
        { ...lastCol, header: sortHead('去年销量', 'ly'), ...(filters.sortCol === 'ly' ? { headerAriaSort: 'descending' as const } : {}) },
        { ...whCol, header: sortHead('总仓现货', 'wh'), ...(filters.sortCol === 'wh' ? { headerAriaSort: 'descending' as const } : {}) },
        { ...storeStockCol, header: sortHead('营业厅现货', 'store'), ...(filters.sortCol === 'store' ? { headerAriaSort: 'descending' as const } : {}) },
        textCol('coverage', '营业厅断码 / 未铺', renderCoverage),
      ];
      break;
  }

  const columns: UiDataColumn<AnalysisItem>[] = [
    {
      key: 'rank', header: '#', headerClassName: 'dp-v2-col-rank', className: 'dp-v2-col-rank nj-tabular',
      render: r => { const rank = pageBase + Math.max(0, rows.indexOf(r)) + 1; return <span className={`dp-v2-rank${rank <= 3 ? ' is-top' : ''}`}>{rank}</span>; },
    },
    {
      key: 'productCode', header: '款号', cellTitle: r => (r.productName ? `${r.productCode} · ${r.productName}` : r.productCode),
      render: r => (
        <div className="dp-v2-code-cell">
          <UiCellLink variant="number" className="dp-v2-code-link" title={r.productName ? `${r.productCode} · ${r.productName}` : r.productCode} onClick={() => onSelectProduct(r)}>{r.productCode}</UiCellLink>
          {r.isDualFit ? <DispatchTag tone="primary">AB双版</DispatchTag> : null}
        </div>
      ),
    },
    { key: 'categoryName', header: '品类', className: 'nj-muted-cell', render: r => r.categoryName || '—' },
    ...middleCols,
    {
      key: 'action', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td',
      render: r => <UiCellLink variant="action" aria-label={`查看 ${r.productCode}`} onClick={() => onSelectProduct(r)}>查看</UiCellLink>,
    },
  ];

  const emptyNode = filters.keyword
    ? <UiEmpty message={`未找到匹配款号「${filters.keyword}」的货品。`} actions={<UiButton type="primary" onClick={onExitSearch}>退出搜索</UiButton>} />
    : <UiEmpty message="暂无符合当前筛选条件的货品。" actions={<UiButton onClick={onResetFilters}>重置筛选</UiButton>} />;

  return (
    <UiDataTable
      rows={rows} columns={columns} rowKey={r => r.productId} loading={loading} empty={emptyNode}
      ariaLabel="货品分析榜单" scrollRef={scrollRef} tableClassName="dp-v2-table"
      isRowSelected={r => activeProductId === r.productId} onRowClick={r => onSelectProduct(r)}
    />
  );
}
