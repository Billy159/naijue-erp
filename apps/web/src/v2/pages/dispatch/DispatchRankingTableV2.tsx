import type { ReactNode } from 'react';
import { Popover } from '@arco-design/web-react';
import type { AnalysisItem, AnalysisList } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { UiButton, UiCellLink, UiDataTable, UiEmpty, UiStatusTag, type UiDataColumn } from '../../ui/index.ts';
import {
  ACTION_META, formatInt, formatPct, formatTableMoney, PRODUCT_TAG_META,
  type DispatchDeltaMetric, type DispatchFilters, type DispatchSortCol,
} from './model.ts';

type BadgeTone = 'primary' | 'success' | 'warning' | 'danger' | 'neutral';

export function DispatchTag({ tone = 'neutral', children, title }: { readonly tone?: BadgeTone; readonly children: ReactNode; readonly title?: string }) {
  const mapped = tone === 'primary' ? 'info' : tone;
  return title ? <span title={title}><UiStatusTag tone={mapped} label={children} /></span> : <UiStatusTag tone={mapped} label={children} />;
}

export function DispatchDelta({ pct, title }: { readonly pct: number | null; readonly title?: string }) {
  if (pct === null) return <span className="dp-v2-muted" title={title}>暂无</span>;
  const cls = pct > 0 ? 'is-up' : pct < 0 ? 'is-down' : 'dp-v2-muted';
  return <span className={`dp-v2-pct ${cls}`} title={title}>{pct > 0 ? `+${pct}%` : `${pct}%`}</span>;
}

function SortArrow({ dir = 'desc', active = true }: { readonly dir?: 'asc' | 'desc'; readonly active?: boolean }) {
  return <span className="nj-sort-arrows" aria-hidden="true"><svg width="7" height="4.5" viewBox="0 0 8 5"><path d={dir === 'asc' ? 'M4 0 8 5H0Z' : 'M0 0H8L4 5Z'} fill={active ? 'currentColor' : 'var(--nj-color-text-disabled)'} /></svg></span>;
}
function DescSortHeader({ label, active, onClick }: { readonly label: string; readonly active: boolean; readonly onClick: () => void }) {
  return <button type="button" className={`nj-theme nj-sort-heading${active ? ' is-sorted' : ''}`} aria-label={`按${label}降序`} onClick={onClick}><span>{label}</span><SortArrow dir="desc" active={active} /></button>;
}

export interface DispatchRankingTableV2Props {
  readonly filters: DispatchFilters;
  readonly data: AnalysisList | null;
  readonly loading: boolean;
  readonly canViewProfit: boolean;
  readonly deltaMetric: DispatchDeltaMetric;
  readonly onDeltaMetricChange: (metric: DispatchDeltaMetric) => void;
  readonly activeProductId: string | null;
  readonly scrollRef: React.RefObject<HTMLDivElement | null>;
  readonly onSort: (sortCol: DispatchSortCol) => void;
  readonly onSelectProduct: (item: AnalysisItem) => void;
  readonly onResetFilters: () => void;
  readonly onExitSearch: () => void;
}

export function DispatchRankingTableV2({
  filters, data, loading, canViewProfit, deltaMetric, onDeltaMetricChange, activeProductId, scrollRef, onSort, onSelectProduct, onResetFilters, onExitSearch,
}: DispatchRankingTableV2Props) {
  const local = data ? data.mode === 'STORE' && !data.isSearching : Boolean(filters.hallId && !filters.keyword);
  const rows = data?.items ?? [];
  const pageBase = data ? (data.page - 1) * data.pageSize : 0;
  const activeTags = filters.tags ?? [];
  const showProfitCols = canViewProfit && !filters.keyword && (activeTags.includes('profit') || filters.role === 'profit');
  const showCapitalCol = canViewProfit && !filters.keyword && (activeTags.includes('overstock') || filters.role === 'overstock');

  const numCol = (key: string, label: string, render: (row: AnalysisItem) => ReactNode, sortKey?: DispatchSortCol): UiDataColumn<AnalysisItem> => ({
    key,
    header: sortKey !== undefined ? <DescSortHeader label={label} active={filters.sortCol === sortKey} onClick={() => onSort(sortKey)} /> : label,
    headerClassName: 'nj-align-right',
    className: 'nj-align-right nj-tabular',
    ...(sortKey !== undefined && filters.sortCol === sortKey ? { headerAriaSort: 'descending' as const } : {}),
    render,
  });

  const columns: UiDataColumn<AnalysisItem>[] = [
    {
      key: 'rank', header: '#', headerClassName: 'dp-v2-col-rank', className: 'dp-v2-col-rank nj-tabular nj-muted-cell',
      render: r => pageBase + Math.max(0, rows.indexOf(r)) + 1,
    },
    {
      key: 'productCode', header: '款号 / 品名', cellTitle: r => (r.productName ? `${r.productCode} · ${r.productName}` : r.productCode),
      render: r => (
        <div className="dp-v2-code-cell">
          <UiCellLink variant="number" className="dp-v2-code-link" onClick={() => onSelectProduct(r)}>{r.productCode}</UiCellLink>
          {r.isDualFit ? <span className="nj-category-pill">AB双版</span> : null}
          {r.productName && r.productName !== r.productCode ? <span className="dp-v2-prod-name">{r.productName}</span> : null}
        </div>
      ),
    },
    {
      key: 'productTags', header: '货品标签',
      render: r => r.productTags.length ? (
        <div className="dp-v2-tag-row">
          {r.productTags.map(k => {
            const meta = PRODUCT_TAG_META.find(x => x.key === k);
            if (!meta) return null;
            return <span key={k} title={r.tagReasons[k]}><UiStatusTag tone={meta.tone} label={meta.label} /></span>;
          })}
        </div>
      ) : <span className="dp-v2-muted">—</span>,
    },
    { key: 'categoryName', header: '品类', className: 'nj-muted-cell', render: r => r.categoryName || '—' },
    numCol('sold', '销量', r => <strong className="dp-v2-num-strong">{formatInt(local ? r.hallSold : r.sold)}</strong>, 'sold'),
    numCol('gmv', '销售额', r => <strong className="dp-v2-num-strong">{formatTableMoney(local ? r.hallRevenue : r.revenue)}</strong>, 'gmv'),
    ...(showProfitCols ? [
      numCol('rate', '毛利率', r => <strong className="dp-v2-num-strong">{formatPct(r.marginRate)}</strong>, 'rate'),
      numCol('margin', local ? '本店毛利' : '毛利额', r => formatTableMoney(r.totalMargin), 'margin'),
    ] : [
      {
        key: 'mom',
        header: (
          <span className="dp-v2-delta-th">
            <DescSortHeader label="比前30天" active={filters.sortCol === 'mom'} onClick={() => onSort('mom')} />
            <button
              type="button" className="dp-v2-metric-switch" aria-label="切换销售额或销量对比"
              title={`当前按${deltaMetric === 'revenue' ? '销售额' : '销量'}对比，点击切换`}
              onClick={e => { e.stopPropagation(); onDeltaMetricChange(deltaMetric === 'revenue' ? 'sold' : 'revenue'); }}
            >
              <span className={deltaMetric === 'revenue' ? 'is-on' : ''}>额</span>
              <span className={deltaMetric === 'sold' ? 'is-on' : ''}>量</span>
            </button>
          </span>
        ),
        headerClassName: 'nj-align-right', className: 'nj-align-right nj-tabular',
        ...(filters.sortCol === 'mom' ? { headerAriaSort: 'descending' as const } : {}),
        render: (r: AnalysisItem) => {
          const revPct = local ? r.hallRevenueMomPct : r.revenueMomPct;
          const soldPct = local ? r.hallSoldMomPct : r.soldMomPct;
          const shown = deltaMetric === 'revenue' ? revPct : soldPct;
          const otherTxt = deltaMetric === 'revenue'
            ? `当前按销售额；销量比前30天：${soldPct === null ? '暂无' : `${soldPct > 0 ? '+' : ''}${soldPct}%`}`
            : `当前按销量；销售额比前30天：${revPct === null ? '暂无' : `${revPct > 0 ? '+' : ''}${revPct}%`}`;
          return <DispatchDelta pct={shown} title={otherTxt} />;
        },
      },
      numCol('yoy', deltaMetric === 'revenue' ? '比去年(额)' : '比去年(量)', r => {
        const revPct = local ? r.hallRevenueYoyPct : r.revenueYoyPct;
        const soldPct = local ? r.hallSoldYoyPct : r.soldYoyPct;
        const shown = deltaMetric === 'revenue' ? revPct : soldPct;
        const otherTxt = deltaMetric === 'revenue'
          ? `当前按销售额；销量比去年：${soldPct === null ? '暂无' : `${soldPct > 0 ? '+' : ''}${soldPct}%`}`
          : `当前按销量；销售额比去年：${revPct === null ? '暂无' : `${revPct > 0 ? '+' : ''}${revPct}%`}`;
        return <DispatchDelta pct={shown} title={otherTxt} />;
      }, 'yoy'),
    ]),
    numCol('stock', local ? '本店库存' : '总库存', r => (
      <span
        className={r.actionCounts.reorder ? 'dp-v2-status-text is-danger' : 'dp-v2-num'}
        title={`总仓 ${formatInt(r.whStock)} · 营业厅 ${formatInt(r.storeStock)}`}
      >
        {formatInt(local ? r.hallStock : r.totalStock)}
      </span>
    ), 'stock'),
    ...(showCapitalCol ? [numCol('capital', '占压成本', r => <strong className="dp-v2-num-strong">{formatTableMoney(r.tiedCapital)}</strong>, 'capital')] : []),
    {
      key: 'actions', header: '待办动作',
      render: r => {
        const list = ACTION_META.filter(a => (r.actionCounts[a.key] ?? 0) > 0).map(a => {
          const cnt = r.actionCounts[a.key]!;
          const label = a.key === 'reorder' ? a.short : (local ? a.label : `${cnt}厅${a.short}`);
          const fullLabel = a.key === 'reorder' ? a.label : (local ? a.label : `${cnt}厅 · ${a.label}`);
          return { key: a.key, label, fullLabel, tone: a.tone };
        });
        if (!list.length) return <span className="dp-v2-muted">—</span>;
        const shown = list.slice(0, 2);
        const hidden = list.slice(2);
        const rowNode = (
          <div className="dp-v2-tag-row">
            {shown.map(item => <UiStatusTag key={item.key} tone={item.tone} label={item.label} />)}
            {hidden.length > 0 ? <UiStatusTag tone="neutral" label={`+${hidden.length}`} className="dp-v2-more-tag" /> : null}
          </div>
        );
        if (!hidden.length) return rowNode;
        const pop = (
          <div className="dp-v2-action-pop">
            <div className="dp-v2-action-pop-title">全部待办动作（{list.length}项）</div>
            <div className="dp-v2-action-pop-list">
              {list.map(item => <UiStatusTag key={item.key} tone={item.tone} label={item.fullLabel} />)}
            </div>
          </div>
        );
        return <Popover trigger="hover" position="lt" content={pop}>{rowNode}</Popover>;
      },
    },
    {
      key: 'action', header: '操作', headerClassName: 'nj-sticky-action-th', className: 'nj-sticky-action-td',
      render: r => <UiCellLink variant="action" aria-label={`查看 ${r.productCode}`} onClick={() => onSelectProduct(r)}>详情</UiCellLink>,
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
