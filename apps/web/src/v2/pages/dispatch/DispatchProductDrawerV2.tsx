import { useEffect, useMemo, useState } from 'react';
import { Popover, Radio } from '@arco-design/web-react';
import type {
  AllocationRoute, AnalysisProduct, Option, StockCell,
} from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import type { DispatchReferenceHttpClient } from '../../../dispatch/api.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiAlertBar, UiButton, UiDrawer, UiFilterSelect, UiSelect, UiStatusTag, type UiFilterChoice, type UiSelectChoice,
} from '../../ui/index.ts';
import { DispatchDelta, DispatchTag } from './DispatchRankingTableV2.tsx';
import {
  ACTION_META, buildInventoryProductHash, computeUnifiedHallRows, DRAWER_ACTION_META, filterVisibleRoutes,
  formatCellsStock, formatInt, formatMoney, formatMoneyExact, formatPct, formatTableMoney, optionName,
  pickDefaultColorId, PRODUCT_TAG_META, sortColorsByActivity, sumCellsSold, sumCellsStock,
  type DispatchDrawerScope, type DispatchFilters, type DispatchHallSortOrder, type DrawerActionKey, type SpecMatcher,
} from './model.ts';

export interface DispatchProductDrawerV2Props {
  readonly productId: string; readonly productCodeHint?: string; readonly filters: DispatchFilters;
  readonly canViewProfit: boolean; readonly client: DispatchReferenceHttpClient; readonly scope: ReadScope;
  readonly denied: (error: HttpQueryError) => void; readonly onClose: () => void;
}

function DrawerSkeleton() {
  return (
    <div className="dp-v2-drawer-skel" aria-busy="true" aria-label="正在加载单款详情">
      <div className="dp-v2-kpi-strip dp-v2-kpi-strip--4">{[0, 1, 2, 3].map(i => <div key={i} className="dp-v2-kpi-item"><span className="nj-skel-bar" style={{ width: '48%', height: 12 }} /><span className="nj-skel-bar" style={{ width: '72%', height: 20 }} /></div>)}</div>
      <div className="dp-v2-skel-body"><span className="nj-skel-bar" style={{ width: '100%', height: 34 }} /><span className="nj-skel-bar" style={{ width: '100%', height: 34 }} /><span className="nj-skel-bar" style={{ width: '92%', height: 34 }} /></div>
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
  const rev = local ? product.hallRevenue : product.revenue;
  const avgPrice = local ? product.hallAvgPrice : product.avgPrice;
  const soldMom = local ? product.hallSoldMomPct : product.soldMomPct;
  const soldYoy = local ? product.hallSoldYoyPct : product.soldYoyPct;
  const revMom = local ? product.hallRevenueMomPct : product.revenueMomPct;
  const revYoy = local ? product.hallRevenueYoyPct : product.revenueYoyPct;
  const disc = avgPrice != null && product.retailPrice != null && product.retailPrice > 0
    ? `${((avgPrice / product.retailPrice) * 10).toFixed(1)}折` : null;
  const marginDiff = canViewProfit && product.marginRate != null && product.catAvgMarginRate != null
    ? Number((product.marginRate - product.catAvgMarginRate).toFixed(1)) : null;

  return (
    <div className={`dp-v2-kpi-strip ${canViewProfit ? 'dp-v2-kpi-strip--4' : 'dp-v2-kpi-strip--3'}`}>
      <div className="dp-v2-kpi-item">
        <span className="dp-v2-kpi-label">{local ? '本店销量' : '销量'}</span>
        <div className="dp-v2-kpi-row nj-tabular">
          <strong className="dp-v2-kpi-val">{formatInt(sold)} 件</strong>
          <span className="dp-v2-kpi-meta">比前30天 <DispatchDelta pct={soldMom} /> · 比去年 <DispatchDelta pct={soldYoy} /></span>
        </div>
      </div>
      <div className="dp-v2-kpi-item">
        <span className="dp-v2-kpi-label">{local ? '本店销售额' : '销售额'}</span>
        <div className="dp-v2-kpi-row nj-tabular">
          <strong className="dp-v2-kpi-val">{formatMoney(rev)}</strong>
          <span className="dp-v2-kpi-meta">均价 {formatMoneyExact(avgPrice)}{disc ? `（${disc}）` : ''}</span>
        </div>
        <span className="dp-v2-kpi-meta nj-tabular">比前30天 <DispatchDelta pct={revMom} /> · 比去年 <DispatchDelta pct={revYoy} /></span>
      </div>
      {canViewProfit ? (
        <div className="dp-v2-kpi-item">
          <span className="dp-v2-kpi-label">毛利率（同品类对比）</span>
          <div className="dp-v2-kpi-row nj-tabular">
            <strong className="dp-v2-kpi-val">{formatPct(product.marginRate)}</strong>
            {marginDiff !== null ? (
              <span className={`dp-v2-pct ${marginDiff >= 0 ? 'is-up' : 'is-down'}`}>
                {marginDiff >= 0 ? `高于均值 +${marginDiff}%` : `低于均值 ${marginDiff}%`}
              </span>
            ) : null}
          </div>
          <span className="dp-v2-kpi-meta nj-tabular">单件毛利 {formatMoneyExact(product.unitMargin)} · 进价 {formatMoneyExact(product.cost)} / 吊牌 {formatMoneyExact(product.retailPrice)}</span>
        </div>
      ) : null}
      <div className="dp-v2-kpi-item">
        <span className="dp-v2-kpi-label">{canViewProfit ? '库存与占压' : '现货分布'}</span>
        <div className="dp-v2-kpi-row nj-tabular">
          <strong className="dp-v2-kpi-val">总仓 {formatInt(product.whStock)}</strong>
          <span className="dp-v2-kpi-meta">营业厅 {formatInt(product.storeStock)} 件{local ? ` · 本店 ${formatInt(product.hallStock)}` : ''}</span>
        </div>
        {canViewProfit ? <span className="dp-v2-kpi-meta nj-tabular">占压 {formatMoney(product.tiedCapital)} · 周期毛利 {formatMoney(product.totalMargin)}</span> : null}
      </div>
    </div>
  );
}

function HallSizeCell({ product, part, sizeId, onHoverSize }: { readonly product: AnalysisProduct; readonly part: readonly StockCell[]; readonly sizeId: string; readonly onHoverSize: (sizeId: string | null) => void }) {
  const total = sumCellsStock(part), missing = part.some(c => c.isMissing);
  const detailLines = part.map(c => ({ key: c.skuId, color: optionName(product.colors, c.colorId), fit: optionName(product.fits, c.fitId), status: c.isMissing ? '缺' : c.stock === null ? '—' : String(c.stock), missing: c.isMissing }));
  const titleText = detailLines.map(d => `${d.color} ${d.fit} ${d.status}`).join('\n');
  const cellClass = total === null ? (missing ? 'is-missing' : 'is-unknown') : (missing ? 'is-missing' : total === 0n ? 'is-zero' : 'is-has');
  const content = total === null ? (missing ? '—/缺' : '—') : missing ? <>{total !== 0n ? <span>{total.toString()}/</span> : null}<span>缺</span></> : total !== 0n ? total.toString() : '·';
  const events = { onMouseEnter: () => onHoverSize(sizeId), onMouseLeave: () => onHoverSize(null) };
  if (!detailLines.length) return <td className={`dp-v2-mx-col-size nj-tabular ${cellClass}`} {...events}>—</td>;
  if (detailLines.length === 1) return <td className={`dp-v2-mx-col-size nj-tabular dp-v2-sz-hover ${cellClass}`} title={titleText} {...events}>{content}</td>;
  return (
    <td className={`dp-v2-mx-col-size nj-tabular dp-v2-sz-hover ${cellClass}`} data-size-detail={titleText} {...events}>
      <Popover trigger="hover" position="top" className="nj-popup" content={<div className="dp-v2-size-pop">{detailLines.map(d => <div key={d.key} className="dp-v2-size-pop-row"><span>{d.color}{product.fits.length > 1 ? ` · ${d.fit}` : ''}</span><strong className={d.missing ? 'is-missing' : ''}>{d.missing ? '缺码' : d.status === '—' ? '待核' : `${d.status}件`}</strong></div>)}</div>}><span className="dp-v2-size-trigger">{content}</span></Popover>
    </td>
  );
}
function formatRouteLinePills(product: AnalysisProduct, route: AllocationRoute, showColor: boolean) {
  return route.lines.map(l => `${showColor && product.colors.length > 1 ? `${optionName(product.colors, l.colorId)} ` : ''}${product.isDualFit ? `${optionName(product.fits, l.fitId)} ` : ''}${product.sizeColumns.find(s => s.sizeId === l.sizeId)?.sizeName ?? '—'}×${l.quantity}`);
}
function UnifiedWarehouseTable({ product, match, visibleRoutes, filtered, activeColorName }: { readonly product: AnalysisProduct; readonly match: SpecMatcher; readonly visibleRoutes: readonly AllocationRoute[]; readonly filtered: boolean; readonly activeColorName: string }) {
  const [drawerScope, setDrawerScope] = useState<DispatchDrawerScope>('all');
  const [selectedActions, setSelectedActions] = useState<DrawerActionKey[]>([]);
  const [order, setOrder] = useState<DispatchHallSortOrder>('action');
  const [hoverPeerId, setHoverPeerId] = useState<string | null>(null);
  const [hoverSizeId, setHoverSizeId] = useState<string | null>(null);
  const whCells = useMemo(() => product.matrix.filter(match), [product.matrix, match]);
  const allRows = useMemo(() => computeUnifiedHallRows(product, match, visibleRoutes, order), [product, match, visibleRoutes, order]);
  const stockedCount = product.halls.length, unstockedCount = product.unstockedHalls.length;
  const scopeRows = useMemo(() => allRows.filter(r => drawerScope === 'all' ? true : r.kind === drawerScope), [allRows, drawerScope]);
  const filteredRows = useMemo(() => (selectedActions.length === 0 ? scopeRows : scopeRows.filter(r => r.actions.some(a => selectedActions.includes(a)))), [scopeRows, selectedActions]);
  // 自动隐藏全表无库存且无销量且无缺码的空尺码列，让最右侧调配方案一屏完整可见
  const visibleSizeColumns = useMemo(() => {
    const active = product.sizeColumns.filter(s => {
      if (whCells.some(c => c.sizeId === s.sizeId && ((c.stock ?? 0) !== 0 || c.sold > 0 || c.isMissing))) return true;
      return allRows.some(r => r.kind === 'stocked' && r.cells.some(c => c.sizeId === s.sizeId && ((c.stock ?? 0) !== 0 || c.isMissing)));
    });
    return active.length > 0 ? active : product.sizeColumns;
  }, [product.sizeColumns, whCells, allRows]);
  const whPlannedBySize = useMemo(() => {
    const map = new Map<string, number>(); let total = 0;
    for (const r of visibleRoutes) if (r.type === 'WH') for (const l of r.lines) { map.set(l.sizeId, (map.get(l.sizeId) ?? 0) + l.quantity); total += l.quantity; }
    return { map, total };
  }, [visibleRoutes]);
  const whTotalStock = sumCellsStock(whCells);
  const whAfterTotal = whTotalStock !== null ? (whTotalStock > BigInt(whPlannedBySize.total) ? whTotalStock - BigInt(whPlannedBySize.total) : 0n) : null;
  const actionChoices = useMemo<readonly UiFilterChoice[]>(() => DRAWER_ACTION_META.map(a => ({ value: a.key, label: a.label, meta: `${scopeRows.filter(r => r.actions.includes(a.key)).length}` })), [scopeRows]);
  const sortChoices: readonly UiSelectChoice[] = [{ value: 'action', label: '按待办优先' }, { value: 'sold', label: '按销量从高到低' }, { value: 'stock', label: '按现货从高到低' }, { value: 'avgPrice', label: '按均价从高到低' }];

  return (
    <section className="dp-v2-sec" aria-label="总仓与各营业厅库存调配一张表">
      <div className="dp-v2-sec-head dp-v2-halls-head">
        <div className="dp-v2-sec-left">
          <strong>总仓与各营业厅库存 · 调配一张表</strong>
          <Radio.Group type="button" size="small" className="dp-v2-radio-group" aria-label="铺货范围" value={drawerScope} onChange={v => setDrawerScope(v as DispatchDrawerScope)}>
            <Radio value="all">全部 {allRows.length}</Radio>
            <Radio value="stocked">已铺 {stockedCount}</Radio>
            <Radio value="unstocked">未铺 {unstockedCount}</Radio>
          </Radio.Group>
          <div className="dp-v2-drawer-action-select">
            <UiFilterSelect
              label="业务动作" value={selectedActions} choices={actionChoices}
              placeholder="全部业务动作" allLabel="全部业务动作" searchPlaceholder="搜动作"
              onChange={vals => setSelectedActions(vals as DrawerActionKey[])}
            />
          </div>
        </div>
        <div className="dp-v2-halls-tools">
          <div className="dp-v2-drawer-sort-select">
            <UiSelect ariaLabel="营业厅排序" value={order} choices={sortChoices} onChange={v => setOrder((v || 'action') as DispatchHallSortOrder)} />
          </div>
        </div>
      </div>

      <div className="dp-v2-unified-wrap">
        <table className="dp-v2-subtable dp-v2-unified-table">
          <thead>
            <tr>
              <th className="dp-v2-hall-col-name">仓库 / 营业厅 &amp; 业务动作</th>
              <th className="dp-v2-hall-col-num">销量</th>
              <th className="dp-v2-hall-col-price">均价</th>
              <th className="dp-v2-hall-col-num">现货</th>
              {visibleSizeColumns.map(s => (
                <th key={s.sizeId} className={`dp-v2-mx-col-size${hoverSizeId === s.sizeId ? ' is-sz-hl' : ''}`}>{s.sizeName}</th>
              ))}
              <th className="dp-v2-plan-col">调配 / 铺货方案（悬停高亮关联仓库）</th>
            </tr>
            {/* 永久吸顶的总仓对照标尺（现货 + 补后余量 + 全盘已售） */}
            <tr className={`dp-v2-wh-row${hoverPeerId === 'wh' ? ' is-peer-hl' : ''}`}>
              <td className="dp-v2-hall-col-name">
                <div className="dp-v2-hall-inline">
                  <strong>{product.sourceWarehouseName || '总仓'}{activeColorName ? `（${activeColorName}）` : ''}</strong>
                  {product.actionCounts.reorder
                    ? <UiStatusTag tone="danger" label="需要补单" />
                    : <UiStatusTag tone="neutral" label="总仓充足" />}
                  <span className="dp-v2-muted">吸顶对照</span>
                </div>
              </td>
              <td className="dp-v2-hall-col-num nj-tabular dp-v2-muted">{formatInt(product.sold)}</td>
              <td className="dp-v2-hall-col-price nj-tabular dp-v2-muted">{formatTableMoney(product.avgPrice)}</td>
              <td className="dp-v2-hall-col-num nj-tabular">
                <strong className={product.actionCounts.reorder ? 'dp-v2-status-text is-danger' : ''}>{formatCellsStock(whCells)}</strong>
              </td>
              {visibleSizeColumns.map(s => {
                const part = whCells.filter(c => c.sizeId === s.sizeId);
                const qty = sumCellsStock(part);
                const isMiss = part.some(c => c.isMissing);
                const hl = hoverSizeId === s.sizeId ? (qty !== null && qty > 0n ? ' is-wh-hl-ok' : ' is-wh-hl-empty') : '';
                const cls = qty === null ? 'is-unknown' : isMiss ? 'is-missing' : qty === 0n ? 'is-zero' : 'is-has';
                return (
                  <td key={s.sizeId} className={`dp-v2-mx-col-size nj-tabular ${cls}${hl}`}>
                    {qty === null ? '—' : qty !== 0n ? qty.toString() : isMiss ? '0' : '·'}
                  </td>
                );
              })}
              <td className="dp-v2-plan-col dp-v2-wh-plan-txt">
                {whPlannedBySize.total > 0
                  ? <>计划补出 <strong className="dp-v2-dir-in">{whPlannedBySize.total}</strong> 件 · 补后余 <strong>{whAfterTotal?.toString() ?? '—'}</strong> 件</>
                  : (product.actionCounts.reorder ? '热销码总仓已空，需跨厅调配并评估补单' : '可作为营业厅缺码优先补货来源')}
              </td>
            </tr>
            <tr className="dp-v2-wh-sub-row">
              <td colSpan={3} className="dp-v2-wh-sub-label">按方案补后余量</td>
              <td className="dp-v2-hall-col-num nj-tabular"><strong>{whAfterTotal?.toString() ?? '—'}</strong></td>
              {visibleSizeColumns.map(s => {
                const part = whCells.filter(c => c.sizeId === s.sizeId);
                const qty = sumCellsStock(part);
                const out = whPlannedBySize.map.get(s.sizeId) ?? 0;
                const left = qty !== null ? (qty > BigInt(out) ? qty - BigInt(out) : 0n) : null;
                const cls = out > 0 ? (left === 0n ? 'is-danger' : 'dp-v2-dir-in') : 'dp-v2-muted';
                return (
                  <td key={s.sizeId} className={`dp-v2-mx-col-size nj-tabular ${cls}`} title={out > 0 && qty !== null ? `现存 ${qty} - 补出 ${out} = 余 ${left}` : undefined}>
                    {left === null ? '—' : qty === 0n ? '·' : left.toString()}
                  </td>
                );
              })}
              <td className="dp-v2-plan-col dp-v2-muted">悬停下方营业厅尺码格，正上方总仓对应尺码同步高亮</td>
            </tr>
            <tr className="dp-v2-wh-sold-row">
              <td colSpan={3} className="dp-v2-wh-sub-label">全盘各码已售</td>
              <td className="dp-v2-hall-col-num nj-tabular">{sumCellsSold(whCells).toString()}</td>
              {visibleSizeColumns.map(s => (
                <td key={s.sizeId} className="dp-v2-mx-col-size nj-tabular">{sumCellsSold(whCells.filter(c => c.sizeId === s.sizeId)).toString()}</td>
              ))}
              <td className="dp-v2-plan-col" />
            </tr>
          </thead>

          <tbody>
            {!filteredRows.length ? (
              <tr><td colSpan={5 + visibleSizeColumns.length} className="dp-v2-sec-empty">当前筛选下暂无营业厅</td></tr>
            ) : filteredRows.map(row => {
              if (row.kind === 'unstocked') {
                const h = row.hall;
                return (
                  <tr key={h.hallId} className={`dp-v2-unstocked-row${h.hallId === product.hallId ? ' is-selected-hall' : ''}`}>
                    <td className="dp-v2-hall-col-name">
                      <div className="dp-v2-hall-inline">
                        <span className="dp-v2-unstocked-name">{h.hallName}</span>
                        <UiStatusTag tone="neutral" label="未铺" />
                        <span className="dp-v2-muted">同类在架{h.onShelfCount}款 · 近30天售{h.sold30d}件</span>
                      </div>
                    </td>
                    <td className="dp-v2-hall-col-num dp-v2-muted">—</td>
                    <td className="dp-v2-hall-col-price dp-v2-muted">—</td>
                    <td className="dp-v2-hall-col-num nj-tabular dp-v2-muted">0</td>
                    {visibleSizeColumns.map(s => <td key={s.sizeId} className="dp-v2-mx-col-size is-zero">·</td>)}
                    <td className="dp-v2-plan-col">
                      <UiStatusTag tone={h.isCrowded ? 'warning' : h.suggestion.includes('待核') ? 'neutral' : 'success'} label={h.suggestion} />
                    </td>
                  </tr>
                );
              }

              const { hall, cells, actions, incomingRoutes, outgoingRoutes } = row;
              const isNew = hall.daysSinceArrival !== null && hall.daysSinceArrival < 30;
              const hasOutlet = hall.outletStock !== null && hall.outletStock !== 0;
              const isLowPrice = actions.includes('price');
              const metas: string[] = [];
              if (isNew) metas.push(`新${hall.daysSinceArrival}天`);
              if (hasOutlet) metas.push(`特卖${hall.outletStock}`);
              if (hall.bulkSold > 0) metas.push(`团${hall.bulkSold}`);

              return (
                <tr key={hall.hallId} className={`${hall.hallId === product.hallId ? 'is-selected-hall' : ''}${hoverPeerId === hall.hallId ? ' is-peer-hl' : ''}`}>
                  <td className="dp-v2-hall-col-name">
                    <div className="dp-v2-hall-inline">
                      <strong>{hall.hallName}</strong>
                      {hall.hallId === product.hallId ? <DispatchTag tone="primary">当前</DispatchTag> : null}
                      {actions.map(a => {
                        const meta = ACTION_META.find(x => x.key === a);
                        return meta ? <UiStatusTag key={a} tone={meta.tone} label={meta.label} /> : null;
                      })}
                      {metas.length ? <span className="dp-v2-muted">{metas.join(' · ')}</span> : null}
                    </div>
                  </td>
                  <td className="dp-v2-hall-col-num nj-tabular">{formatInt(hall.sold)}</td>
                  <td className={`dp-v2-hall-col-price nj-tabular${isLowPrice ? ' dp-v2-status-text is-danger' : ''}`}>
                    {formatTableMoney(hall.avgPrice)}
                  </td>
                  <td className="dp-v2-hall-col-num nj-tabular"><strong>{formatCellsStock(cells)}</strong></td>
                  {visibleSizeColumns.map(s => (
                    <HallSizeCell
                      key={s.sizeId} product={product} part={cells.filter(c => c.sizeId === s.sizeId)}
                      sizeId={s.sizeId} onHoverSize={setHoverSizeId}
                    />
                  ))}
                  <td className="dp-v2-plan-col">
                    {!incomingRoutes.length && !outgoingRoutes.length ? <span className="dp-v2-muted">—</span> : (
                      <div className="dp-v2-plan-list">
                        {incomingRoutes.map((r, idx) => (
                          <div
                            key={`in-${idx}`} className="dp-v2-plan-line" title={r.note}
                            onMouseEnter={() => setHoverPeerId(r.fromHallId ?? 'wh')} onMouseLeave={() => setHoverPeerId(null)}
                          >
                            <span className="dp-v2-dir-in">← {r.fromName}{r.sameCity ? '(同城)' : ''}</span>
                            {formatRouteLinePills(product, r, !filtered).map((txt, i) => (
                              <span key={i} className="dp-v2-plan-sku nj-tabular">{txt}</span>
                            ))}
                          </div>
                        ))}
                        {outgoingRoutes.map((r, idx) => (
                          <div
                            key={`out-${idx}`} className="dp-v2-plan-line" title={r.note}
                            onMouseEnter={() => setHoverPeerId(r.toHallId ?? 'wh')} onMouseLeave={() => setHoverPeerId(null)}
                          >
                            <span className="dp-v2-dir-out">→ {r.type === 'RETURN' ? `退回${r.toName}` : `${r.toName}${r.sameCity ? '(同城)' : ''}`}</span>
                            {formatRouteLinePills(product, r, !filtered).map((txt, i) => (
                              <span key={i} className="dp-v2-plan-sku nj-tabular">{txt}</span>
                            ))}
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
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
        data => {
          if (!signal.aborted) {
            setState({ status: 'ready', data, error: '' });
            setColorId(pickDefaultColorId(data));
          }
        },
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
  const sortedColors = useMemo(() => (product ? sortColorsByActivity(product) : []), [product]);
  const activeColorName = colorId && product ? optionName(product.colors, colorId) : '';
  const hasSpecBar = Boolean(product && (product.colors.length >= 2 || product.fits.length >= 2));

  const titleNode = product ? (
    <div className="dp-v2-drawer-title">
      <strong className="dp-v2-drawer-code nj-tabular">{product.productCode}</strong>
      {product.productName && product.productName !== product.productCode ? <span className="dp-v2-drawer-name" title={product.productName}>{product.productName}</span> : null}
      {product.isDualFit ? <span className="nj-category-pill">AB双版</span> : null}
      {product.productTags.map(k => {
        const meta = PRODUCT_TAG_META.find(x => x.key === k);
        return meta ? <span key={k} title={product.tagReasons[k]}><UiStatusTag tone={meta.tone} label={meta.label} {...(meta.className ? { className: meta.className } : {})} /></span> : null;
      })}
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
          <div className="dp-v2-spec-controls">
            <SpecPills label="颜色" options={sortedColors} value={colorId} onSelect={setColorId} />
            <SpecPills label="版型" options={product.fits} value={fitId} onSelect={setFitId} />
          </div>
          {filtered ? (
            <div className="dp-v2-spec-notice">
              <span>当前精准查看单色规格</span>
              <UiButton type="text" onClick={() => { setColorId(''); setFitId(''); }}>看全部颜色</UiButton>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="dp-v2-drawer-scroll">
        {state.status === 'loading' ? <DrawerSkeleton />
          : state.status === 'error' ? <UiAlertBar tone="danger" label="加载失败" actions={<UiButton type="text" onClick={() => setAttempt(n => n + 1)}>重试</UiButton>}>{state.error}</UiAlertBar>
          : product ? <><ProductKpis product={product} canViewProfit={effectiveProfit} /><UnifiedWarehouseTable product={product} match={match} visibleRoutes={visibleRoutes} filtered={filtered} activeColorName={activeColorName} /></> : null}
      </div>
    </UiDrawer>
  );
}
