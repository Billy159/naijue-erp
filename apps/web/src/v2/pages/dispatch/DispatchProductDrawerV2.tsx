import { Fragment, useEffect, useMemo, useState } from 'react';
import { Popover, Radio } from '@arco-design/web-react';
import type { AllocationRoute, AnalysisProduct, HallAnalysis, Option, StockCell } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import type { DispatchReferenceHttpClient } from '../../../app/runtime/dispatch/api.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiDataTable, UiDrawer, type UiDataColumn } from '../../ui/index.ts';
import { DispatchTag, DispatchTrend } from './DispatchRankingTableV2.tsx';
import {
  buildInventoryProductHash, computeProductHallRows, filterVisibleRoutes, formatCellsStock, formatInt, formatMoney, formatPct, formatTableMoney,
  HALL_DETAIL_TABS, HALL_SORT_OPTIONS, optionName, sumCellsSold, sumCellsStock,
  type DispatchFilters, type DispatchHallSortOrder, type SpecMatcher,
} from './model.ts';

const ROUTE_PREVIEW_LIMIT = 5;

export interface DispatchProductDrawerV2Props {
  readonly productId: string; readonly productCodeHint?: string; readonly filters: DispatchFilters;
  readonly canViewProfit: boolean; readonly client: DispatchReferenceHttpClient; readonly scope: ReadScope;
  readonly denied: (error: HttpQueryError) => void; readonly onClose: () => void;
}

function DrawerSkeleton() {
  return (
    <div className="dp-v2-drawer-skel" aria-busy="true" aria-label="正在加载单款详情">
      <div className="dp-v2-kpi-strip dp-v2-kpi-strip--4">
        {[0, 1, 2, 3].map(i => <div key={i} className="dp-v2-kpi-item"><span className="nj-skel-bar" style={{ width: '48%', height: 12 }} /><span className="nj-skel-bar" style={{ width: '72%', height: 20 }} /></div>)}
      </div>
      {[120, 140].map(w => (
        <div key={w} className="dp-v2-sec">
          <div className="dp-v2-sec-head"><span className="nj-skel-bar" style={{ width: w, height: 14 }} /></div>
          <div className="dp-v2-skel-body"><span className="nj-skel-bar" style={{ width: '96%', height: 24 }} /><span className="nj-skel-bar" style={{ width: '84%', height: 24 }} /></div>
        </div>
      ))}
    </div>
  );
}

function SpecPills({ label, options, value, onSelect }: { readonly label: string; readonly options: readonly Option[]; readonly value: string; readonly onSelect: (id: string) => void }) {
  if (options.length < 2) return null;
  return (
    <div className="dp-v2-spec-group" role="group" aria-label={`按${label}筛选`}>
      <span className="dp-v2-spec-label">{label}</span>
      <Radio.Group type="button" size="small" className="dp-v2-radio-group" value={value} onChange={v => onSelect(String(v))}>
        <Radio value="">全部</Radio>
        {options.map(opt => <Radio key={opt.id} value={opt.id}>{opt.name}</Radio>)}
      </Radio.Group>
    </div>
  );
}

function ProductKpis({ product, canViewProfit }: { readonly product: AnalysisProduct; readonly canViewProfit: boolean }) {
  const local = product.mode === 'STORE';
  const sold = local ? product.hallSold : product.sold;
  const lySold = local ? product.hallLySold : product.lySold;
  const avgPrice = local ? product.hallAvgPrice : product.avgPrice;
  return (
    <div className={`dp-v2-kpi-strip ${canViewProfit ? 'dp-v2-kpi-strip--4' : 'dp-v2-kpi-strip--3'}`}>
      <div className="dp-v2-kpi-item">
        <span className="dp-v2-kpi-label">{local ? '本店销量' : '销量'}</span>
        <div className="dp-v2-kpi-row nj-tabular">
          <strong className="dp-v2-kpi-val">{formatInt(sold)}</strong>
          <span className="dp-v2-kpi-meta">近14天 <DispatchTrend sold={local ? product.hallSold14d : product.sold14d} prev={local ? product.hallPrev14d : product.prev14d} pct={local ? product.hallMomentumPct : product.momentumPct} /></span>
          {lySold !== null ? <span className="dp-v2-kpi-meta">· 去年 {formatInt(lySold)}</span> : null}
        </div>
      </div>
      <div className="dp-v2-kpi-item">
        <span className="dp-v2-kpi-label">现货</span>
        <div className="dp-v2-kpi-row nj-tabular">
          <strong className="dp-v2-kpi-val">总仓 {formatInt(product.whStock)}</strong>
          <span className="dp-v2-kpi-meta">营业厅 {formatInt(product.storeStock)}</span>
          {local ? <span className="dp-v2-kpi-meta">· 本店 {formatInt(product.hallStock)}</span> : null}
        </div>
      </div>
      <div className="dp-v2-kpi-item">
        <span className="dp-v2-kpi-label">{local ? '本店均价' : '均价'}</span>
        <div className="dp-v2-kpi-row nj-tabular">
          <strong className="dp-v2-kpi-val">{formatMoney(avgPrice)}</strong>
          <span className="dp-v2-kpi-meta">{canViewProfit ? `进价 ${formatMoney(product.cost)}` : `吊牌 ${formatMoney(product.retailPrice)}`}</span>
        </div>
      </div>
      {canViewProfit ? (
        <div className="dp-v2-kpi-item">
          <span className="dp-v2-kpi-label">单件毛利</span>
          <div className="dp-v2-kpi-row nj-tabular">
            <strong className="dp-v2-kpi-val">{formatMoney(product.unitMargin)}</strong>
            <span className="dp-v2-kpi-meta">毛利率 {formatPct(product.marginRate)} · 吊牌 {formatMoney(product.retailPrice)}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function WarehouseMatrixPanel({ product, match }: { readonly product: AnalysisProduct; readonly match: SpecMatcher }) {
  const cells = useMemo(() => product.matrix.filter(match), [product.matrix, match]);
  const groups = useMemo(() => {
    const map = new Map<string, StockCell[]>();
    for (const c of cells) { const k = `${c.colorId}/${c.fitId}`, list = map.get(k); if (list) list.push(c); else map.set(k, [c]); }
    return [...map.entries()];
  }, [cells]);
  return (
    <section className="dp-v2-sec" aria-label="总仓现货矩阵">
      <div className="dp-v2-sec-head"><strong>{product.sourceWarehouseName || '总仓'}现货</strong><span className="dp-v2-sec-hint">红0 缺码 · 无货 · — 待核</span></div>
      {!groups.length ? <div className="dp-v2-sec-empty">暂无对应规格</div> : (
        <div className="dp-v2-table-box"><div className="dp-v2-table-scroll">
          <table className="dp-v2-subtable dp-v2-matrix-table">
            <thead><tr>
              <th className="dp-v2-mx-col-color">颜色</th><th className="dp-v2-mx-col-fit">版型</th><th className="dp-v2-mx-col-metric">项目</th>
              {product.sizeColumns.map(s => <th key={s.sizeId} className="dp-v2-mx-col-size">{s.sizeName}</th>)}
              <th className="dp-v2-mx-col-total">合计</th>
            </tr></thead>
            <tbody>
              {groups.map(([key, group]) => {
                const first = group[0]!, bySize = new Map(group.map(c => [c.sizeId, c]));
                return (
                  <Fragment key={key}>
                    <tr>
                      <td rowSpan={2} className="dp-v2-mx-col-color dp-v2-mx-group-cell">{optionName(product.colors, first.colorId)}</td>
                      <td rowSpan={2} className="dp-v2-mx-col-fit dp-v2-mx-group-cell">{optionName(product.fits, first.fitId)}</td>
                      <td className="dp-v2-mx-col-metric">现货</td>
                      {product.sizeColumns.map(s => {
                        const c = bySize.get(s.sizeId);
                        if (c?.stock == null) return <td key={s.sizeId} className="dp-v2-mx-col-size is-unknown" title={c ? '库存未核准' : '无此规格'}>—</td>;
                        return <td key={s.sizeId} className={`dp-v2-mx-col-size nj-tabular ${c.stock !== 0 ? 'is-has' : c.isMissing ? 'is-missing' : 'is-zero'}`}>{c.stock !== 0 ? c.stock : c.isMissing ? '0' : '·'}</td>;
                      })}
                      <td className="dp-v2-mx-col-total nj-tabular"><strong>{formatCellsStock(group)}</strong></td>
                    </tr>
                    <tr className="dp-v2-mx-sold-row">
                      <td className="dp-v2-mx-col-metric">已售</td>
                      {product.sizeColumns.map(s => <td key={s.sizeId} className="dp-v2-mx-col-size nj-tabular">{bySize.get(s.sizeId)?.sold ?? '—'}</td>)}
                      <td className="dp-v2-mx-col-total nj-tabular">{sumCellsSold(group).toString()}</td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
            {groups.length > 1 ? (
              <tfoot><tr>
                <td colSpan={3} className="dp-v2-mx-foot-label">合计</td>
                {product.sizeColumns.map(s => <td key={s.sizeId} className="dp-v2-mx-col-size nj-tabular">{formatCellsStock(cells.filter(c => c.sizeId === s.sizeId))}</td>)}
                <td className="dp-v2-mx-col-total nj-tabular"><strong>{formatCellsStock(cells)}</strong></td>
              </tr></tfoot>
            ) : null}
          </table>
        </div></div>
      )}
    </section>
  );
}

function AllocationRoutesPanel({ product, routes, totalRouteCount, filtered, onClearSpecFilter }: {
  readonly product: AnalysisProduct; readonly routes: readonly AllocationRoute[]; readonly totalRouteCount: number;
  readonly filtered: boolean; readonly onClearSpecFilter: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setExpanded(false); }, [product.productId, routes]);
  const hiddenCount = !expanded && routes.length > ROUTE_PREVIEW_LIMIT ? routes.length - ROUTE_PREVIEW_LIMIT : 0;
  const shownRoutes = useMemo(
    () => (hiddenCount > 0 ? routes.slice(0, ROUTE_PREVIEW_LIMIT) : routes).map((route, index) => ({ route, key: `${route.type}-${route.fromHallId ?? 'wh'}-${route.toHallId ?? 'wh'}-${index}` })),
    [routes, hiddenCount],
  );
  const routeColumns = useMemo<readonly UiDataColumn<{ readonly route: AllocationRoute; readonly key: string }>[]>(() => [
    {
      key: 'type', header: '方式', headerClassName: 'dp-v2-route-col-type', className: 'dp-v2-route-col-type',
      render: ({ route: r }) => (
        r.type === 'WH' ? <span className="dp-v2-status-text is-primary">总仓补货</span>
          : r.type === 'RETURN' ? <DispatchTag tone={r.isFullClear ? 'warning' : 'neutral'}>{r.isFullClear ? '整款退仓' : '部分退仓'}</DispatchTag>
          : <span className={`dp-v2-status-text ${r.sameCity ? 'is-success' : 'is-warning'}`}>跨厅·{r.sameCity ? '同城' : '跨城'}</span>
      ),
    },
    {
      key: 'flow', header: '调出 → 调入', headerClassName: 'dp-v2-route-col-flow', className: 'dp-v2-route-col-flow',
      render: ({ route: r }) => <span className="dp-v2-route-flow"><strong>{r.fromName}</strong><span className="dp-v2-muted">→</span><strong>{r.toName}</strong></span>,
    },
    {
      key: 'detail', header: '尺码与说明', className: 'dp-v2-route-detail-cell',
      render: ({ route: r }) => (
        <div className="dp-v2-route-detail">
          <div className="dp-v2-route-lines">
            {r.lines.map(l => (
              <span key={l.skuId} className="nj-category-pill nj-tabular">
                {product.colors.length > 1 ? `${optionName(product.colors, l.colorId)} ` : ''}{product.isDualFit ? `${optionName(product.fits, l.fitId)} ` : ''}{product.sizeColumns.find(s => s.sizeId === l.sizeId)?.sizeName ?? '—'} ×{l.quantity}
              </span>
            ))}
          </div>
          <span className="dp-v2-route-note">{r.note}</span>
        </div>
      ),
    },
  ], [product.colors, product.fits, product.isDualFit, product.sizeColumns]);

  return (
    <section className="dp-v2-sec" aria-label="调配建议">
      <div className="dp-v2-sec-head">
        <strong>调配建议 <span className="dp-v2-sec-count nj-tabular">{routes.length}</span></strong>
        <span className="dp-v2-sec-hint">总仓优先 · 同城优先</span>
      </div>
      {!routes.length ? (
        <div className="dp-v2-sec-empty">
          {filtered && totalRouteCount > 0 ? <><span>当前规格无调配建议，整款共 {totalRouteCount} 条。</span><UiButton type="text" onClick={onClearSpecFilter}>看全部规格</UiButton></>
            : product.overstockAction === 'protected' ? <span>新到 21 天保护期，暂观察动销</span> : <span>暂无调配建议</span>}
        </div>
      ) : (
        <div className="dp-v2-table-box">
          <UiDataTable
            rows={shownRoutes} columns={routeColumns} rowKey={r => r.key}
            ariaLabel="调配建议列表" className="dp-v2-drawer-table" tableClassName="dp-v2-routes-table"
          />
          {routes.length > ROUTE_PREVIEW_LIMIT ? (
            <div className="dp-v2-route-more"><UiButton type="text" onClick={() => setExpanded(v => !v)}>{expanded ? '收起调配建议' : `展开其余 ${hiddenCount} 条调配建议`}</UiButton></div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function HallSizeCell({ product, part, isExcess }: { readonly product: AnalysisProduct; readonly part: readonly StockCell[]; readonly isExcess: (cell: StockCell) => boolean }) {
  const total = sumCellsStock(part), missing = part.some(c => c.isMissing), hasExcess = part.some(isExcess);
  const detailLines = part.map(c => ({ key: c.skuId, color: optionName(product.colors, c.colorId), fit: optionName(product.fits, c.fitId), status: c.isMissing ? '缺' : c.stock === null ? '—' : String(c.stock), missing: c.isMissing, excess: isExcess(c) }));
  const titleText = detailLines.map(d => `${d.color} ${d.fit} ${d.status}`).join('\n');
  const cellClass = total === null ? (missing ? 'is-missing' : 'is-unknown') : (missing ? 'is-missing' : hasExcess ? 'is-excess' : total === 0n ? 'is-zero' : 'is-has');
  const content = total === null ? (missing ? '— / 缺' : '—') : missing ? <>{total !== 0n ? <span className={hasExcess ? 'dp-v2-extra-qty' : ''}>{total.toString()}/</span> : null}<span>缺</span></> : total !== 0n ? total.toString() : '·';
  if (!detailLines.length) return <td className={`dp-v2-mx-col-size nj-tabular ${cellClass}`}>—</td>;
  if (detailLines.length === 1) return <td className={`dp-v2-mx-col-size nj-tabular ${cellClass}`} title={titleText}>{content}</td>;
  return (
    <td className={`dp-v2-mx-col-size nj-tabular ${cellClass}`} data-size-detail={titleText}>
      <Popover trigger="hover" position="top" className="nj-popup" content={
        <div className="dp-v2-size-pop">{detailLines.map(d => <div key={d.key} className="dp-v2-size-pop-row"><span>{d.color}{product.fits.length > 1 ? ` · ${d.fit}` : ''}</span><strong className={d.missing ? 'is-missing' : d.excess ? 'is-excess' : ''}>{d.missing ? '缺码' : d.status === '—' ? '待核' : `${d.status}件`}</strong></div>)}</div>
      }><span className="dp-v2-size-trigger">{content}</span></Popover>
    </td>
  );
}

function HallsDetailPanel({ product, match, filtered }: { readonly product: AnalysisProduct; readonly match: SpecMatcher; readonly filtered: boolean }) {
  const [tab, setTab] = useState(0);
  const [order, setOrder] = useState<DispatchHallSortOrder>('sold');
  const allRows = useMemo(() => computeProductHallRows(product, match, order), [product, match, order]);
  const brokenRows = useMemo(() => allRows.filter(r => r.broken), [allRows]);
  const donorRows = useMemo(() => allRows.filter(r => r.donor), [allRows]);
  const tabGroups = [allRows, brokenRows, donorRows] as const;
  const counts = [allRows.length, brokenRows.length, donorRows.length, product.unstockedHalls.length] as const;
  const currentBadge = (h: Pick<HallAnalysis, 'hallId'>) => (h.hallId === product.hallId ? <DispatchTag tone="primary">当前</DispatchTag> : null);
  const unstockedColumns = useMemo<readonly UiDataColumn<AnalysisProduct['unstockedHalls'][number]>[]>(() => [
    { key: 'hall', header: '营业厅', render: h => <div className="dp-v2-hall-name-line"><strong>{h.hallName}</strong>{h.hallId === product.hallId ? <DispatchTag tone="primary">当前</DispatchTag> : null}</div> },
    { key: 'city', header: '城市', className: 'nj-muted-cell', render: h => h.city || '—' },
    { key: 'shelf', header: '同类在架', className: 'nj-tabular', render: h => `${h.onShelfCount}款 · 近30天售${h.sold30d}件` },
    { key: 'suggestion', header: '铺货建议', render: h => <span className={`dp-v2-status-text ${h.isCrowded ? 'is-warning' : h.suggestion.includes('待核') ? 'is-muted' : 'is-success'}`}>{h.suggestion}</span> },
  ], [product.hallId]);
  return (
    <section className="dp-v2-sec" aria-label="各营业厅明细">
      <div className="dp-v2-sec-head dp-v2-halls-head">
        <div className="dp-v2-sec-left">
          <strong>各营业厅</strong>
          <Radio.Group type="button" size="small" className="dp-v2-radio-group" aria-label="营业厅分类" value={String(tab)} onChange={v => setTab(Number(v))}>
            {HALL_DETAIL_TABS.map((label, idx) => <Radio key={label} value={String(idx)}>{label} {counts[idx]}</Radio>)}
          </Radio.Group>
        </div>
        <div className="dp-v2-halls-tools">
          {filtered && tab !== 3 ? <span className="dp-v2-sec-hint">现货按所选规格，销量/均价按整款</span> : null}
          {tab !== 3 ? (
            <Radio.Group type="button" size="small" className="dp-v2-radio-group" aria-label="营业厅排序" value={order} onChange={v => setOrder(v as DispatchHallSortOrder)}>
              {HALL_SORT_OPTIONS.map(opt => <Radio key={opt.key} value={opt.key}>{opt.label}</Radio>)}
            </Radio.Group>
          ) : null}
        </div>
      </div>
      {tab === 3 ? (
        !product.unstockedHalls.length ? <div className="dp-v2-sec-empty">暂无未铺营业厅</div> : (
          <div className="dp-v2-table-box">
            <UiDataTable
              rows={product.unstockedHalls} columns={unstockedColumns} rowKey={h => h.hallId}
              ariaLabel="未铺营业厅列表" className="dp-v2-drawer-table" tableClassName="dp-v2-unstocked-table"
              isRowSelected={h => h.hallId === product.hallId}
            />
          </div>
        )
      ) : !(tabGroups[tab]?.length) ? <div className="dp-v2-sec-empty">暂无符合条件的营业厅</div> : (
        <div className="dp-v2-table-box"><div className="dp-v2-table-scroll">
          <table className="dp-v2-subtable dp-v2-halls-table">
            <thead><tr>
              <th className="dp-v2-hall-col-name">营业厅</th><th className="dp-v2-hall-col-num">销量</th>
              <th className="dp-v2-hall-col-price">均价</th><th className="dp-v2-hall-col-num">现货</th>
              {product.isDualFit ? <th className="dp-v2-hall-col-fit">分版</th> : null}
              {product.sizeColumns.map(s => <th key={s.sizeId} className="dp-v2-mx-col-size">{s.sizeName}</th>)}
            </tr></thead>
            <tbody>{tabGroups[tab]!.map(({ hall, cells, broken, donor, full, clearing, isExcess }) => {
              const hasOutlet = hall.outletStock !== null && hall.outletStock !== 0;
              const isNew = hall.daysSinceArrival !== null && hall.daysSinceArrival < 21;
              const hasMeta = broken || donor || isNew || hasOutlet || hall.bulkSold > 0;
              return (
                <tr key={hall.hallId} className={hall.hallId === product.hallId ? 'is-selected-hall' : ''}>
                  <td className="dp-v2-hall-col-name">
                    <div className="dp-v2-hall-cell">
                      <div className="dp-v2-hall-name-line"><strong>{hall.hallName}</strong>{currentBadge(hall)}</div>
                      {hasMeta ? (
                        <div className="dp-v2-hall-meta">
                          {broken ? <span className="dp-v2-status-text is-danger">缺码</span> : null}
                          {donor ? <span className="dp-v2-status-text is-warning">{!full ? '滞销重码' : clearing ? '60天0销整撤' : '60天0销可调'}</span> : null}
                          {isNew ? <span className="dp-v2-muted">新到{hall.daysSinceArrival}天</span> : null}
                          {hasOutlet ? <span className="dp-v2-muted">特卖仓{hall.outletStock}件</span> : null}
                          {hall.bulkSold > 0 ? <span className="dp-v2-muted">团购{hall.bulkSold}件</span> : null}
                        </div>
                      ) : null}
                    </div>
                  </td>
                  <td className="dp-v2-hall-col-num nj-tabular">{formatInt(hall.sold)}</td>
                  <td className="dp-v2-hall-col-price nj-tabular">{formatTableMoney(hall.avgPrice)}</td>
                  <td className="dp-v2-hall-col-num nj-tabular"><strong>{formatCellsStock(cells)}</strong></td>
                  {product.isDualFit ? (
                    <td className="dp-v2-hall-col-fit nj-tabular">{product.fits.map(fit => { const part = cells.filter(c => c.fitId === fit.id); return part.length ? <div key={fit.id} className="dp-v2-fit-line"><span>{fit.name}</span><strong>{formatCellsStock(part)}</strong></div> : null; })}</td>
                  ) : null}
                  {product.sizeColumns.map(s => <HallSizeCell key={s.sizeId} product={product} part={cells.filter(c => c.sizeId === s.sizeId)} isExcess={isExcess} />)}
                </tr>
              );
            })}</tbody>
          </table>
        </div></div>
      )}
    </section>
  );
}

export function DispatchProductDrawerV2({ productId, productCodeHint, filters, canViewProfit, client, scope, denied, onClose }: DispatchProductDrawerV2Props) {
  const [colorId, setColorId] = useState('');
  const [fitId, setFitId] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ readonly status: 'loading' | 'ready' | 'error'; readonly data: AnalysisProduct | null; readonly error: string }>({ status: 'loading', data: null, error: '' });

  useEffect(() => { setColorId(''); setFitId(''); }, [productId]);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    setState({ status: 'loading', data: null, error: '' });
    if (!signal.aborted) {
      void client.getAnalysisProduct(productId, filters, signal).then(
        data => { if (!signal.aborted) setState({ status: 'ready', data, error: '' }); },
        err => {
          if (signal.aborted) return;
          if (err instanceof HttpQueryError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) denied(err);
          else setState({ status: 'error', data: null, error: err instanceof Error ? err.message : '详情加载失败' });
        },
      );
    }
    return () => controller.abort();
  }, [client, productId, filters, scope, denied, attempt]);

  const product = state.data;
  const effectiveProfit = Boolean(canViewProfit && product?.canViewProfit);
  const filtered = Boolean(colorId || fitId);
  const match: SpecMatcher = useMemo(() => spec => (!colorId || colorId === spec.colorId) && (!fitId || fitId === spec.fitId), [colorId, fitId]);
  const visibleRoutes = useMemo(() => (product ? filterVisibleRoutes(product.routes, match, filtered) : []), [product, match, filtered]);
  const scopedProduct = useMemo(() => (product && filtered ? { ...product, routes: visibleRoutes } : product), [product, filtered, visibleRoutes]);
  const hasSpecBar = Boolean(product && (product.colors.length >= 2 || product.fits.length >= 2));

  const titleNode = product ? (
    <div className="dp-v2-drawer-title">
      <strong className="dp-v2-drawer-code nj-tabular">{product.productCode}</strong>
      {product.productName && product.productName !== product.productCode ? <span className="dp-v2-drawer-name" title={product.productName}>{product.productName}</span> : null}
      {product.isDualFit ? <span className="nj-category-pill">AB双版</span> : null}
      <span className="dp-v2-drawer-meta">{product.categoryName || '—'} · {product.seasons.map(s => s.name).join('/') || '—'}</span>
      {product.mode === 'STORE' && product.hallName ? <DispatchTag tone="primary">{product.hallName}</DispatchTag> : null}
    </div>
  ) : <div className="dp-v2-drawer-title"><strong>{productCodeHint || '单款详情'}</strong></div>;

  const extraNode = product ? <UiButton onClick={() => { window.location.hash = buildInventoryProductHash(product); }}>查库存</UiButton> : null;
  const footerNode = product ? (
    <div className="dp-v2-drawer-footer">
      <div className="dp-v2-footer-metrics nj-tabular">
        <span>{product.hallName || '全盘'}</span>
        {effectiveProfit
          ? <><span>占压 <strong>{formatMoney(product.tiedCapital)}</strong></span><span>周期毛利 <strong>{formatMoney(product.totalMargin)}</strong></span></>
          : <><span>总仓 <strong>{formatInt(product.whStock)}件</strong></span><span>{product.mode === 'STORE' ? '本店' : '营业厅'} <strong>{formatInt(product.mode === 'STORE' ? product.hallStock : product.storeStock)}件</strong></span></>}
      </div>
      <span className="dp-v2-footer-dates nj-tabular">{product.startDate} 至 {product.endDate}</span>
    </div>
  ) : null;

  return (
    <UiDrawer visible width="min(calc(100vw - 48px), 1440px)" title={titleNode} extra={extraNode} footer={footerNode}
      closeLabel="关闭详情" className="dp-v2-drawer" bodyClassName="dp-v2-drawer-body" onClose={onClose}>
      {hasSpecBar && product ? (
        <div className={`dp-v2-spec-bar${filtered ? ' is-filtered' : ''}`}>
          <div className="dp-v2-spec-controls"><SpecPills label="颜色" options={product.colors} value={colorId} onSelect={setColorId} /><SpecPills label="版型" options={product.fits} value={fitId} onSelect={setFitId} /></div>
          {filtered ? <div className="dp-v2-spec-notice"><span>仅看所选规格</span><UiButton type="text" onClick={() => { setColorId(''); setFitId(''); }}>恢复全部</UiButton></div> : null}
        </div>
      ) : null}
      <div className="dp-v2-drawer-scroll">
        {state.status === 'loading' ? <DrawerSkeleton />
          : state.status === 'error' ? <UiAlertBar tone="danger" label="加载失败" actions={<UiButton type="text" onClick={() => setAttempt(n => n + 1)}>重试</UiButton>}>{state.error}</UiAlertBar>
          : product ? (
            <>
              <ProductKpis product={product} canViewProfit={effectiveProfit} />
              <WarehouseMatrixPanel product={product} match={match} />
              <AllocationRoutesPanel product={product} routes={visibleRoutes} totalRouteCount={product.routes.length} filtered={filtered} onClearSpecFilter={() => { setColorId(''); setFitId(''); }} />
              <HallsDetailPanel product={scopedProduct!} match={match} filtered={filtered} />
            </>
          ) : null}
      </div>
    </UiDrawer>
  );
}
