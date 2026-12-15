import type { ReactNode } from 'react';
import type { AnalysisItem, AnalysisList, PriceHall, RouteSummary } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { UiButton, UiCellLink, UiDataTable, UiEmpty, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import { formatInt, formatPct, formatTableMoney, shouldShowTrendPct, type DispatchFilters, type DispatchSortCol } from './model.ts';

type BadgeTone = 'primary' | 'success' | 'warning' | 'danger' | 'neutral';

export function DispatchTag({ tone = 'neutral', children, title }: { readonly tone?: BadgeTone; readonly children: ReactNode; readonly title?: string }) {
  const mapped = tone === 'primary' ? 'info' : tone;
  return title ? <span title={title}><UiStatusTag tone={mapped} label={children} /></span> : <UiStatusTag tone={mapped} label={children} />;
}

export function DispatchTrend({ sold, prev, pct }: { readonly sold: number | null; readonly prev?: number | null; readonly pct: number | null }) {
  const showPct = shouldShowTrendPct(sold, prev ?? null, pct);
  return (
    <span className="dp-v2-trend">
      <span className="dp-v2-num">{formatInt(sold)}</span>
      {showPct && pct !== null ? (
        <span className={`dp-v2-pct ${pct > 0 ? 'is-up' : 'is-down'}`}>
          {pct > 0 ? `↑${pct}%` : `↓${Math.abs(pct)}%`}
        </span>
      ) : null}
    </span>
  );
}

function SortArrow({ dir = 'desc', active = true }: { readonly dir?: 'asc' | 'desc'; readonly active?: boolean }) {
  return (
    <span className="nj-sort-arrows" aria-hidden="true">
      <svg width="7" height="4.5" viewBox="0 0 8 5">
        <path d={dir === 'asc' ? 'M4 0 8 5H0Z' : 'M0 0H8L4 5Z'} fill={active ? 'currentColor' : 'var(--nj-color-text-disabled)'} />
      </svg>
    </span>
  );
}

function DescSortHeader({ label, active, onClick }: { readonly label: string; readonly active: boolean; readonly onClick: () => void }) {
  return (
    <button type="button" className={`nj-theme nj-sort-heading${active ? ' is-sorted' : ''}`} aria-label={`按${label}降序`} onClick={onClick}>
      <span>{label}</span>
      <SortArrow dir="desc" active={active} />
    </button>
  );
}

function StaticSortHeader({ label, dir = 'desc' }: { readonly label: string; readonly dir?: 'asc' | 'desc' }) {
  return (
    <span className="nj-theme nj-sort-heading is-sorted dp-v2-static-sort">
      <span>{label}</span>
      <SortArrow dir={dir} active />
    </span>
  );
}

function renderCoverage(row: AnalysisItem) {
  const cross = row.needCrossHallCount > 0;
  const complete = row.stockedHallCount + row.unstockedHallCount === row.totalHallCount;
  const brokenNode = row.brokenHallCount > 0 ? (
    <span className={`dp-v2-status-text ${cross ? 'is-warning' : row.whStock === null ? 'is-muted' : 'is-primary'}`}>
      {row.brokenHallCount}厅缺码 · {cross ? '跨厅调' : row.whStock === null ? '待核存' : '总仓补'}
    </span>
  ) : (
    <span className="dp-v2-muted">{row.stockedHallCount > 0 ? '齐码' : '未铺'}</span>
  );
  const coverNode = !row.totalHallCount
    ? '—'
    : row.unstockedHallCount > 0
      ? `已铺${row.stockedHallCount}/${row.totalHallCount} · ${row.unstockedHallCount}未铺`
      : complete
        ? `全铺 ${row.stockedHallCount}厅`
        : `已铺${row.stockedHallCount}/${row.totalHallCount}`;
  return (
    <div className="dp-v2-coverage">
      {brokenNode}
      <span className="dp-v2-coverage-sub nj-tabular">{coverNode}</span>
    </div>
  );
}

function renderPriceHall(h: PriceHall | null) {
  return h ? <span className="dp-v2-price-hall"><span>{h.hallName}</span><strong>{formatTableMoney(h.avgPrice)}</strong></span> : <span className="dp-v2-muted">—</span>;
}

function renderPriceSpread(row: AnalysisItem) {
  const { highestPriceHall: hi, lowestPriceHall: lo } = row;
  if (!hi || !lo || hi.hallId === lo.hallId) return renderPriceHall(hi);
  const wide = hi.avgPrice - lo.avgPrice >= 180;
  return (
    <span className="dp-v2-spread" title={`${hi.hallName} ${formatTableMoney(hi.avgPrice)} / ${lo.hallName} ${formatTableMoney(lo.avgPrice)}`}>
      {renderPriceHall(hi)}
      <span className="dp-v2-muted">/</span>
      <span className={`dp-v2-price-hall${wide ? ' is-low-warn' : ''}`}><span>{lo.hallName}</span><strong>{formatTableMoney(lo.avgPrice)}</strong></span>
    </span>
  );
}

function renderRouteText(r: RouteSummary) {
  return (
    <span className="dp-v2-route-inline" title={r.note}>
      <span>{r.fromName} → {r.toName}</span>
      <strong>{r.quantity}件</strong>
      {r.type === 'CROSS' ? (
        <span className={`dp-v2-micro-text ${r.sameCity ? 'is-success' : 'is-warning'}`}>
          {r.sameCity ? '同城' : '跨城'}
        </span>
      ) : null}
    </span>
  );
}

function renderShortageStock(row: AnalysisItem) {
  if (row.whStock === null) return <span className="dp-v2-muted">待核</span>;
  if (row.whStock === 0) return <span className="dp-v2-status-text is-danger">0件</span>;
  if (row.hasAnyHotSpec && !row.whHotStock) return <span className="dp-v2-status-text is-danger">{row.whStock}件（热码空）</span>;
  return <span className="dp-v2-status-text is-danger">剩 {row.whStock} 件</span>;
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

  const numCol = (key: string, header: ReactNode, render: (row: AnalysisItem) => ReactNode, sortKey?: DispatchSortCol): UiDataColumn<AnalysisItem> => ({
    key,
    header: sortKey !== undefined && typeof header === 'string' ? <DescSortHeader label={header} active={filters.sortCol === sortKey} onClick={() => onSort(sortKey)} /> : header,
    headerClassName: 'nj-align-right',
    className: 'nj-align-right nj-tabular',
    ...(sortKey !== undefined && filters.sortCol === sortKey ? { headerAriaSort: 'descending' as const } : {}),
    render,
  });
  const textCol = (key: string, label: string, render: (row: AnalysisItem) => ReactNode, className?: string): UiDataColumn<AnalysisItem> => ({
    key, header: label, ...(className ? { className } : {}), render,
  });

  const soldCol = numCol('sold', '销量', r => formatInt(local ? r.hallSold : r.sold));
  const recentCol = numCol('recent', '近14天', r =>
    local
      ? <DispatchTrend sold={r.hallSold14d} prev={r.hallPrev14d} pct={r.hallMomentumPct} />
      : <DispatchTrend sold={r.sold14d} prev={r.prev14d} pct={r.momentumPct} />,
  );
  const whCol = numCol('wh', '总仓', r => formatInt(r.whStock));
  const storeStockCol = numCol('storeStock', local ? '本店现货' : '营业厅', r => formatInt(local ? r.hallStock : r.storeStock));
  const capitalCol = { ...numCol('capital', <StaticSortHeader label={local ? '本店占压' : '占压成本'} />, r => <strong className="dp-v2-num-strong">{formatTableMoney(r.tiedCapital)}</strong>), headerAriaSort: 'descending' as const };
  const adviceCol = (title: string) => textCol('advice', title, r => <span className="dp-v2-advice-text" title={r.suggestion ?? undefined}>{r.suggestion ?? '—'}</span>);

  let middleCols: UiDataColumn<AnalysisItem>[];
  switch (effectiveRole) {
    case 'profit':
      middleCols = canViewProfit ? [
        numCol('unitMargin', '单件毛利', r => <strong className="dp-v2-num-strong">{formatTableMoney(r.unitMargin)}</strong>, ''),
        numCol('totalMargin', local ? '本店毛利' : '毛利额', r => formatTableMoney(r.totalMargin), 'margin'),
        numCol('marginRate', '毛利率', r => formatPct(r.marginRate), 'rate'),
        numCol('avgPrice', local ? '本店均价' : '均价', r => formatTableMoney(local ? r.hallAvgPrice : r.avgPrice)),
        soldCol,
        ...(local
          ? [storeStockCol, textCol('highestPriceHall', '最高均价厅', r => renderPriceHall(r.highestPriceHall))]
          : [whCol, storeStockCol, textCol('priceSpread', '最高 / 最低均价厅', renderPriceSpread)]),
      ] : [];
      break;
    case 'shortage':
      middleCols = local ? [
        textCol('shortageType', '类型', r => r.isUnstockedHot ? <DispatchTag tone="primary">热销未铺</DispatchTag> : <DispatchTag tone="danger">本店缺码</DispatchTag>),
        numCol('soldCompare', '本店 / 全盘', r => <span><strong className="dp-v2-num-strong">{formatInt(r.hallSold)}</strong><span className="dp-v2-muted"> / {formatInt(r.sold)}</span></span>),
        storeStockCol, whCol, adviceCol('建议'),
      ] : [
        { ...numCol('whShortage', <StaticSortHeader label="总仓" dir="asc" />, renderShortageStock), headerAriaSort: 'ascending' as const }, soldCol, recentCol, storeStockCol,
        textCol('shortageAction', '处理建议', r => (
          <div className="dp-v2-action-cell">
            {r.needReorder ? <DispatchTag tone="danger">补单</DispatchTag> : <span className="dp-v2-muted">季末勿补</span>}
            {r.preferredCross ? renderRouteText(r.preferredCross) : null}
          </div>
        )),
      ];
      break;
    case 'overstock':
      middleCols = local ? [
        ...(canViewProfit ? [capitalCol] : []),
        numCol('storeStock', canViewProfit ? '本店现货' : '本店积压', r => canViewProfit ? formatInt(r.hallStock) : <strong className="dp-v2-num-strong">{formatInt(r.hallStock)}</strong>),
        numCol('hallDays', '到店天数', r => (r.hallDays === null ? '—' : `${r.hallDays}天`)), soldCol,
        adviceCol('调货建议'),
      ] : [
        ...(canViewProfit ? [capitalCol] : [numCol('overstockQty', '积压现货', r => <strong className="dp-v2-num-strong">{formatInt(r.totalStock)}</strong>)]),
        whCol, storeStockCol, soldCol,
        textCol('overstockAction', '处理建议', r => (
          <div className="dp-v2-action-cell">
            {r.overstockAction === 'protected' ? <span className="dp-v2-muted">保护期观察</span>
              : r.overstockAction === 'transfer' && r.overstockRoute ? renderRouteText(r.overstockRoute)
              : r.overstockAction === 'return' && r.overstockRoute ? <><DispatchTag tone="warning">退仓</DispatchTag>{renderRouteText(r.overstockRoute)}</>
              : <span className="dp-v2-muted">暂无可调</span>}
          </div>
        )),
      ];
      break;
    default:
      middleCols = local ? [
        { ...numCol('sold', <StaticSortHeader label="销量" />, r => <strong className="dp-v2-num-strong">{formatInt(r.hallSold)}</strong>), headerAriaSort: 'descending' as const }, recentCol,
        numCol('avgCompare', '本店均价(全盘)', r => <span><strong className="dp-v2-num-strong">{formatTableMoney(r.hallAvgPrice)}</strong><span className="dp-v2-muted"> ({formatTableMoney(r.avgPrice)})</span></span>),
        storeStockCol, whCol, adviceCol('补货提示'),
      ] : [
        numCol('sold', '销量', r => <span><strong className="dp-v2-num-strong">{formatInt(r.sold)}</strong><span className="dp-v2-muted"> · {r.sellingHallCount}厅</span></span>, ''),
        { ...recentCol, header: <DescSortHeader label="近14天" active={filters.sortCol === '14d'} onClick={() => onSort('14d')} />, ...(filters.sortCol === '14d' ? { headerAriaSort: 'descending' as const } : {}) },
        { ...whCol, header: <DescSortHeader label="总仓" active={filters.sortCol === 'wh'} onClick={() => onSort('wh')} />, ...(filters.sortCol === 'wh' ? { headerAriaSort: 'descending' as const } : {}) },
        { ...storeStockCol, header: <DescSortHeader label="营业厅" active={filters.sortCol === 'store'} onClick={() => onSort('store')} />, ...(filters.sortCol === 'store' ? { headerAriaSort: 'descending' as const } : {}) },
        textCol('coverage', '断码 / 铺货', renderCoverage),
      ];
      break;
  }

  const columns: UiDataColumn<AnalysisItem>[] = [
    {
      key: 'rank', header: '#', headerClassName: 'dp-v2-col-rank', className: 'dp-v2-col-rank nj-tabular nj-muted-cell',
      render: r => pageBase + Math.max(0, rows.indexOf(r)) + 1,
    },
    {
      key: 'productCode', header: '款号', cellTitle: r => (r.productName ? `${r.productCode} · ${r.productName}` : r.productCode),
      render: r => (
        <div className="dp-v2-code-cell">
          <UiCellLink variant="number" className="dp-v2-code-link" title={r.productName ? `${r.productCode} · ${r.productName}` : r.productCode} onClick={() => onSelectProduct(r)}>{r.productCode}</UiCellLink>
          {r.isDualFit ? <span className="nj-category-pill">AB双版</span> : null}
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
    ? <UiEmpty message={`未找到款号「${filters.keyword}」`} actions={<UiButton type="primary" onClick={onExitSearch}>退出搜索</UiButton>} />
    : <UiEmpty message="暂无符合条件的货品" actions={<UiButton onClick={onResetFilters}>重置筛选</UiButton>} />;

  return (
    <UiDataTable
      rows={rows} columns={columns} rowKey={r => r.productId} loading={loading} empty={emptyNode}
      ariaLabel="货品分析榜单" scrollRef={scrollRef} tableClassName="dp-v2-table"
      isRowSelected={r => activeProductId === r.productId} onRowClick={r => onSelectProduct(r)}
    />
  );
}
