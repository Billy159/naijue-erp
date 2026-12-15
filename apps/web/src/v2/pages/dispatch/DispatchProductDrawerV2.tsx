import { Fragment, useEffect, useMemo, useState } from 'react';
import { Popover } from '@arco-design/web-react';
import type { AllocationRoute, AnalysisProduct, HallAnalysis, Option, StockCell } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import type { DispatchReferenceHttpClient } from '../../../app/runtime/dispatch/api.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiDrawer } from '../../ui/index.ts';
import { DispatchTag, DispatchTrend } from './DispatchRankingTableV2.tsx';
import {
  buildInventoryProductHash, computeProductHallRows, filterVisibleRoutes, formatCellsStock, formatInt, formatMoney, formatPct,
  HALL_DETAIL_TABS, HALL_SORT_OPTIONS, optionName, sumCellsSold, sumCellsStock,
  type DispatchFilters, type DispatchHallSortOrder, type SpecMatcher,
} from './model.ts';

export interface DispatchProductDrawerV2Props {
  readonly productId: string;
  readonly productCodeHint?: string;
  readonly filters: DispatchFilters;
  readonly canViewProfit: boolean;
  readonly client: DispatchReferenceHttpClient;
  readonly scope: ReadScope;
  readonly denied: (error: HttpQueryError) => void;
  readonly onClose: () => void;
}

function DrawerSkeleton() {
  return (
    <div className="dp-v2-drawer-skel" aria-busy="true" aria-label="正在加载单款详情">
      <div className="dp-v2-kpi-grid dp-v2-kpi-grid--5">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="dp-v2-kpi-card">
            <span className="nj-skel-bar" style={{ width: '56%', height: 12 }} />
            <span className="nj-skel-bar" style={{ width: '74%', height: 22 }} />
            <span className="nj-skel-bar" style={{ width: '68%', height: 12 }} />
          </div>
        ))}
      </div>
      {[120, 140].map(w => (
        <div key={w} className="dp-v2-panel">
          <div className="dp-v2-panel-head"><span className="nj-skel-bar" style={{ width: w, height: 14 }} /></div>
          <div className="dp-v2-skel-body">
            <span className="nj-skel-bar" style={{ width: '96%', height: 24 }} />
            <span className="nj-skel-bar" style={{ width: '88%', height: 24 }} />
          </div>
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
      <div className="dp-v2-spec-pills">
        {[{ id: '', name: '全部' }, ...options].map(opt => (
          <button key={opt.id || '__all__'} type="button" className={`dp-v2-pill${value === opt.id ? ' is-active' : ''}`}
            aria-pressed={value === opt.id} onClick={() => onSelect(opt.id)}>{opt.name}</button>
        ))}
      </div>
    </div>
  );
}

function ProductKpis({ product, canViewProfit }: { readonly product: AnalysisProduct; readonly canViewProfit: boolean }) {
  const local = product.mode === 'STORE';
  const sold = local ? product.hallSold : product.sold;
  const lySold = local ? product.hallLySold : product.lySold;
  const avgPrice = local ? product.hallAvgPrice : product.avgPrice;
  return (
    <div className={`dp-v2-kpi-grid ${canViewProfit ? 'dp-v2-kpi-grid--5' : 'dp-v2-kpi-grid--4'}`}>
      <div className="dp-v2-kpi-card">
        <div className="dp-v2-kpi-label">{local ? '本店销量' : '周期销量'}</div>
        <div className="dp-v2-kpi-main nj-tabular">{formatInt(sold)}{sold !== null ? <small>件</small> : null}</div>
        <div className="dp-v2-kpi-sub"><span>近14天</span><DispatchTrend sold={local ? product.hallSold14d : product.sold14d} pct={local ? product.hallMomentumPct : product.momentumPct} /></div>
      </div>
      <div className="dp-v2-kpi-card">
        <div className="dp-v2-kpi-label">{local ? '本店去年同期' : '去年同期销量'}</div>
        <div className="dp-v2-kpi-main nj-tabular">{formatInt(lySold)}{lySold !== null ? <small>件</small> : null}</div>
        <div className="dp-v2-kpi-sub"><span>同比周期销量参考</span></div>
      </div>
      <div className="dp-v2-kpi-card">
        <div className="dp-v2-kpi-label">现货分布</div>
        <div className="dp-v2-kpi-split nj-tabular">
          <div><span>总仓</span><strong>{formatInt(product.whStock)}</strong></div>
          <i aria-hidden="true" />
          <div><span>营业厅</span><strong>{formatInt(product.storeStock)}</strong></div>
        </div>
        <div className="dp-v2-kpi-sub">
          {local ? <span>本店现货 <b>{formatInt(product.hallStock)}</b> 件</span> : <span>已铺 {product.stockedHallCount}/{product.totalHallCount} 厅</span>}
        </div>
      </div>
      <div className="dp-v2-kpi-card">
        <div className="dp-v2-kpi-label">{local ? '本店实售均价' : '实售均价'}</div>
        <div className="dp-v2-kpi-main nj-tabular">{formatMoney(avgPrice)}</div>
        <div className="dp-v2-kpi-sub">
          {canViewProfit ? <span>进价 <b>{formatMoney(product.cost)}</b></span> : <span>吊牌价 <b>{formatMoney(product.retailPrice)}</b></span>}
        </div>
      </div>
      {canViewProfit ? (
        <div className="dp-v2-kpi-card">
          <div className="dp-v2-kpi-label">单件毛利</div>
          <div className="dp-v2-kpi-main nj-tabular">{formatMoney(product.unitMargin)}</div>
          <div className="dp-v2-kpi-sub">
            <span>吊牌价 <b>{formatMoney(product.retailPrice)}</b></span>
            {product.marginRate !== null ? <span>· 毛利率 <b>{formatPct(product.marginRate)}</b></span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AllocationRoutesPanel({ product, routes, totalRouteCount, filtered, onClearSpecFilter }: {
  readonly product: AnalysisProduct; readonly routes: readonly AllocationRoute[]; readonly totalRouteCount: number;
  readonly filtered: boolean; readonly onClearSpecFilter: () => void;
}) {
  return (
    <section className="dp-v2-panel" aria-label="调配建议">
      <div className="dp-v2-panel-head">
        <div className="dp-v2-panel-title"><strong>调配建议</strong><span className="dp-v2-count-badge">{routes.length}</span></div>
        <span className="dp-v2-panel-hint">总仓优先 · 跨厅优先同店多码/同城 · 仅调已核准规格</span>
      </div>
      {!routes.length ? (
        <div className="dp-v2-panel-empty">
          {filtered && totalRouteCount > 0 ? (
            <><span>当前所选规格暂无调配建议，整款共有 {totalRouteCount} 条调配建议。</span><UiButton type="text" onClick={onClearSpecFilter}>切回全部规格查看</UiButton></>
          ) : product.overstockAction === 'protected' ? <span>新到保护期（21 天内），暂观察动销。</span> : <span>暂无调配建议。</span>}
        </div>
      ) : (
        <div className="dp-v2-table-scroll">
          <table className="dp-v2-subtable dp-v2-routes-table">
            <thead><tr><th className="dp-v2-route-col-type">方式</th><th className="dp-v2-route-col-flow">调出方 → 调入方</th><th>尺码与件数 / 调配规则</th></tr></thead>
            <tbody>
              {routes.map((r, index) => (
                <tr key={`${r.type}-${r.fromHallId ?? 'wh'}-${r.toHallId ?? 'wh'}-${index}`}>
                  <td>
                    {r.type === 'WH' ? <DispatchTag tone="primary">总仓补货</DispatchTag>
                      : r.type === 'RETURN' ? <DispatchTag tone={r.isFullClear ? 'warning' : 'neutral'}>{r.isFullClear ? '整款退仓' : '部分退仓'}</DispatchTag>
                      : <DispatchTag tone={r.sameCity ? 'success' : 'warning'}>跨厅调货 · {r.sameCity ? '同城' : '跨城'}</DispatchTag>}
                  </td>
                  <td><span className="dp-v2-route-flow"><strong>{r.fromName}</strong><span className="dp-v2-route-arrow" aria-hidden="true">→</span><strong>{r.toName}</strong></span></td>
                  <td>
                    <div className="dp-v2-route-detail">
                      <div className="dp-v2-route-lines">
                        {r.lines.map(l => (
                          <DispatchTag key={l.skuId} tone="primary">
                            {product.colors.length > 1 ? `${optionName(product.colors, l.colorId)} ` : ''}
                            {product.isDualFit ? `${optionName(product.fits, l.fitId)} ` : ''}
                            {product.sizeColumns.find(s => s.sizeId === l.sizeId)?.sizeName ?? '—'} × {l.quantity}
                          </DispatchTag>
                        ))}
                      </div>
                      <span className="dp-v2-route-note">{r.note}</span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function WarehouseMatrixPanel({ product, match }: { readonly product: AnalysisProduct; readonly match: SpecMatcher }) {
  const cells = useMemo(() => product.matrix.filter(match), [product.matrix, match]);
  const groups = useMemo(() => {
    const map = new Map<string, StockCell[]>();
    for (const c of cells) {
      const key = `${c.colorId}/${c.fitId}`;
      const list = map.get(key);
      if (list) list.push(c); else map.set(key, [c]);
    }
    return [...map.entries()];
  }, [cells]);

  return (
    <section className="dp-v2-panel" aria-label="总仓现货矩阵">
      <div className="dp-v2-panel-head">
        <div className="dp-v2-panel-title"><strong>{product.sourceWarehouseName || '总仓'}现货矩阵</strong></div>
        <div className="dp-v2-legend">
          <span><i className="dp-v2-legend-dot is-missing" />红 0 好卖缺码</span>
          <span><i className="dp-v2-legend-dot is-zero" />· 非热无货</span>
          <span><i className="dp-v2-legend-dot is-unknown" />— 未核准/无规格</span>
        </div>
      </div>
      {!groups.length ? <div className="dp-v2-panel-empty">暂无对应规格。</div> : (
        <div className="dp-v2-table-scroll">
          <table className="dp-v2-subtable dp-v2-matrix-table">
            <thead>
              <tr>
                <th className="dp-v2-mx-col-color">颜色</th><th className="dp-v2-mx-col-fit">版型</th><th className="dp-v2-mx-col-metric">项目</th>
                {product.sizeColumns.map(s => <th key={s.sizeId} className="dp-v2-mx-col-size">{s.sizeName}</th>)}
                <th className="dp-v2-mx-col-total">合计</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(([key, group]) => {
                const first = group[0]!, bySize = new Map(group.map(c => [c.sizeId, c]));
                return (
                  <Fragment key={key}>
                    <tr>
                      <td rowSpan={2} className="dp-v2-mx-col-color dp-v2-mx-group-cell">{optionName(product.colors, first.colorId)}</td>
                      <td rowSpan={2} className="dp-v2-mx-col-fit dp-v2-mx-group-cell">{optionName(product.fits, first.fitId)}</td>
                      <td className="dp-v2-mx-col-metric">总仓现货</td>
                      {product.sizeColumns.map(s => {
                        const c = bySize.get(s.sizeId);
                        if (c?.stock == null) return <td key={s.sizeId} className="dp-v2-mx-col-size is-unknown" title={c ? '库存未核准' : '无此规格'}>—</td>;
                        return <td key={s.sizeId} className={`dp-v2-mx-col-size nj-tabular ${c.stock !== 0 ? 'is-has' : c.isMissing ? 'is-missing' : 'is-zero'}`}>{c.stock !== 0 ? c.stock : c.isMissing ? '0' : '·'}</td>;
                      })}
                      <td className="dp-v2-mx-col-total nj-tabular"><strong>{formatCellsStock(group)}</strong></td>
                    </tr>
                    <tr className="dp-v2-mx-sold-row">
                      <td className="dp-v2-mx-col-metric">全盘已售</td>
                      {product.sizeColumns.map(s => <td key={s.sizeId} className="dp-v2-mx-col-size nj-tabular">{bySize.get(s.sizeId)?.sold ?? '—'}</td>)}
                      <td className="dp-v2-mx-col-total nj-tabular">{sumCellsSold(group).toString()}</td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
            {groups.length > 1 ? (
              <tfoot>
                <tr>
                  <td colSpan={3} className="dp-v2-mx-foot-label">总仓现货合计</td>
                  {product.sizeColumns.map(s => <td key={s.sizeId} className="dp-v2-mx-col-size nj-tabular">{formatCellsStock(cells.filter(c => c.sizeId === s.sizeId))}</td>)}
                  <td className="dp-v2-mx-col-total nj-tabular"><strong>{formatCellsStock(cells)}</strong></td>
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      )}
    </section>
  );
}

function HallSizeCell({ product, part, isExcess }: { readonly product: AnalysisProduct; readonly part: readonly StockCell[]; readonly isExcess: (cell: StockCell) => boolean }) {
  const total = sumCellsStock(part);
  const missing = part.some(c => c.isMissing);
  const hasExcess = part.some(isExcess);
  const detailLines = part.map(c => ({
    key: c.skuId, color: optionName(product.colors, c.colorId), fit: optionName(product.fits, c.fitId),
    status: c.isMissing ? '缺' : c.stock === null ? '—' : String(c.stock), missing: c.isMissing, excess: isExcess(c),
  }));
  const titleText = detailLines.map(d => `${d.color} ${d.fit} ${d.status}`).join('\n');
  const cellClass = total === null ? (missing ? 'is-missing' : 'is-unknown') : (missing ? 'is-missing' : hasExcess ? 'is-excess' : total === 0n ? 'is-zero' : 'is-has');
  const content = total === null ? (missing ? '— / 缺' : '—')
    : missing ? <>{total !== 0n ? <span className={hasExcess ? 'dp-v2-extra-qty' : ''}>{total.toString()} / </span> : null}<span>缺</span></>
    : total !== 0n ? total.toString() : '·';

  if (!detailLines.length) return <td className={`dp-v2-mx-col-size nj-tabular ${cellClass}`}>—</td>;
  if (detailLines.length === 1) {
    return <td className={`dp-v2-mx-col-size nj-tabular ${cellClass}`} title={titleText}>{content}</td>;
  }
  return (
    <td className={`dp-v2-mx-col-size nj-tabular ${cellClass}`} data-size-detail={titleText}>
      <Popover trigger="hover" position="top" className="nj-popup" content={
        <div className="dp-v2-size-pop">
          {detailLines.map(d => (
            <div key={d.key} className="dp-v2-size-pop-row">
              <span>{d.color}{product.fits.length > 1 ? ` · ${d.fit}` : ''}</span>
              <strong className={d.missing ? 'is-missing' : d.excess ? 'is-excess' : ''}>{d.missing ? '缺码' : d.status === '—' ? '未核准' : `${d.status} 件`}</strong>
            </div>
          ))}
        </div>
      }>
        <span className="dp-v2-size-trigger">{content}</span>
      </Popover>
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
  const currentBadge = (h: HallAnalysis) => (h.hallId === product.hallId ? <DispatchTag tone="primary">当前选中</DispatchTag> : null);

  return (
    <section className="dp-v2-panel" aria-label="各营业厅明细">
      <div className="dp-v2-panel-head">
        <div className="dp-v2-panel-title">
          <strong>各营业厅明细</strong>
          <div className="dp-v2-subtabs" role="tablist" aria-label="营业厅分类">
            {HALL_DETAIL_TABS.map((label, idx) => (
              <button key={label} type="button" role="tab" aria-selected={tab === idx} aria-pressed={tab === idx}
                className={`dp-v2-subtab${tab === idx ? ' is-active' : ''}${idx === 1 && counts[idx]! > 0 ? ' is-alert' : ''}`}
                onClick={() => setTab(idx)}>
                <span>{label}</span><small className="nj-tabular">{counts[idx]}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="dp-v2-halls-tools">
          {filtered && tab !== 3 ? <span className="dp-v2-panel-hint">现货按所选规格显示，销量和均价按整款统计</span> : null}
          {tab !== 3 ? (
            <div className="dp-v2-sort-seg" role="group" aria-label="营业厅排序">
              {HALL_SORT_OPTIONS.map(opt => (
                <button key={opt.key} type="button" aria-pressed={order === opt.key} className={order === opt.key ? 'is-active' : ''}
                  onClick={() => setOrder(opt.key)}>{opt.label} ↓</button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {tab === 3 ? (
        !product.unstockedHalls.length ? <div className="dp-v2-panel-empty">暂无已确认未铺的营业厅。</div> : (
          <div className="dp-v2-table-scroll">
            <table className="dp-v2-subtable">
              <thead><tr><th>营业厅</th><th>同城 / 片区</th><th>本店同类在架情况</th><th>铺货建议</th></tr></thead>
              <tbody>
                {product.unstockedHalls.map(h => (
                  <tr key={h.hallId} className={h.hallId === product.hallId ? 'is-selected-hall' : ''}>
                    <td><div className="dp-v2-hall-name-line"><strong>{h.hallName}</strong>{currentBadge(h)}</div></td>
                    <td className="nj-muted-cell">{h.city || '—'}</td>
                    <td className="nj-tabular">在架 {h.onShelfCount} 款 · 近30天售 {h.sold30d} 件</td>
                    <td><DispatchTag tone={h.isCrowded ? 'warning' : h.suggestion.includes('待核') ? 'neutral' : 'success'}>{h.suggestion}</DispatchTag></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : !(tabGroups[tab]?.length) ? <div className="dp-v2-panel-empty">暂无符合条件的营业厅。</div> : (
        <div className="dp-v2-table-scroll">
          <table className="dp-v2-subtable dp-v2-halls-table">
            <thead>
              <tr>
                <th className="dp-v2-hall-col-name">营业厅</th><th className="dp-v2-hall-col-num">销量</th>
                <th className="dp-v2-hall-col-price">均价</th><th className="dp-v2-hall-col-num">现货</th>
                {product.isDualFit ? <th className="dp-v2-hall-col-fit">版型现货</th> : null}
                {product.sizeColumns.map(s => <th key={s.sizeId} className="dp-v2-mx-col-size">{s.sizeName}</th>)}
              </tr>
            </thead>
            <tbody>
              {tabGroups[tab]!.map(({ hall, cells, broken, donor, full, clearing, isExcess }) => {
                const hasStatus = broken || (hall.daysSinceArrival !== null && hall.daysSinceArrival < 21) || donor || hall.outletStock === null || hall.outletStock !== 0 || hall.bulkSold > 0;
                return (
                  <tr key={hall.hallId} className={hall.hallId === product.hallId ? 'is-selected-hall' : ''}>
                    <td className="dp-v2-hall-col-name">
                      <div className="dp-v2-hall-cell">
                        <div className="dp-v2-hall-name-line"><strong>{hall.hallName}</strong>{currentBadge(hall)}</div>
                        {hasStatus ? (
                          <div className="dp-v2-hall-tags">
                            {broken ? <DispatchTag tone="danger">好卖缺码</DispatchTag> : null}
                            {donor ? <DispatchTag tone="warning">{!full ? '滞销重码' : clearing ? '60天0销整撤' : '60天0销，部分可调'}</DispatchTag> : null}
                            {hall.daysSinceArrival !== null && hall.daysSinceArrival < 21 ? <DispatchTag tone="success">新到{hall.daysSinceArrival}天</DispatchTag> : null}
                            {hall.outletStock === null ? <DispatchTag tone="neutral">特卖仓待核</DispatchTag> : hall.outletStock !== 0 ? <DispatchTag tone="neutral">另特卖仓{hall.outletStock}件</DispatchTag> : null}
                            {hall.bulkSold > 0 ? <DispatchTag tone="neutral">另团购{hall.bulkSold}件</DispatchTag> : null}
                          </div>
                        ) : null}
                      </div>
                    </td>
                    <td className="dp-v2-hall-col-num nj-tabular">{formatInt(hall.sold)}</td>
                    <td className="dp-v2-hall-col-price nj-tabular">{formatMoney(hall.avgPrice)}</td>
                    <td className="dp-v2-hall-col-num nj-tabular"><strong>{formatCellsStock(cells)}</strong></td>
                    {product.isDualFit ? (
                      <td className="dp-v2-hall-col-fit nj-tabular">
                        {product.fits.map(fit => {
                          const part = cells.filter(c => c.fitId === fit.id);
                          return part.length ? <div key={fit.id} className="dp-v2-fit-line"><span>{fit.name}</span><strong>{formatCellsStock(part)}</strong></div> : null;
                        })}
                      </td>
                    ) : null}
                    {product.sizeColumns.map(s => <HallSizeCell key={s.sizeId} product={product} part={cells.filter(c => c.sizeId === s.sizeId)} isExcess={isExcess} />)}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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
          else setState({ status: 'error', data: null, error: err instanceof Error ? err.message : '单款详情读取失败，请重试' });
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
  const scopedProduct = useMemo(
    () => (product && filtered ? { ...product, routes: visibleRoutes } : product),
    [product, filtered, visibleRoutes],
  );
  const hasSpecBar = Boolean(product && (product.colors.length >= 2 || product.fits.length >= 2));

  const titleNode = product ? (
    <div className="dp-v2-drawer-title">
      <strong className="dp-v2-drawer-code nj-tabular">{product.productCode}</strong>
      {product.productName && product.productName !== product.productCode ? <span className="dp-v2-drawer-name" title={product.productName}>{product.productName}</span> : null}
      {product.isDualFit ? <DispatchTag tone="primary">AB双版</DispatchTag> : null}
      <span className="dp-v2-drawer-meta">{product.categoryName || '—'} · {product.seasons.map(s => s.name).join(' / ') || '未标季节'}</span>
      {product.mode === 'STORE' && product.hallName ? <DispatchTag tone="primary">本店视角：{product.hallName}</DispatchTag> : null}
    </div>
  ) : <div className="dp-v2-drawer-title"><strong>{productCodeHint ? `单款分析 · ${productCodeHint}` : '单款分析详情'}</strong></div>;

  const extraNode = product ? <UiButton onClick={() => { window.location.hash = buildInventoryProductHash(product); }}>查看库存明细</UiButton> : null;
  const footerNode = product ? (
    <div className="dp-v2-drawer-footer">
      <div className="dp-v2-footer-metrics nj-tabular">
        <span className="dp-v2-footer-scope">{product.hallName ? `${product.hallName}口径` : '全盘口径'}</span>
        {effectiveProfit ? (
          <><span>占压成本 <strong>{formatMoney(product.tiedCapital)}</strong></span><i aria-hidden="true" /><span>周期毛利 <strong>{formatMoney(product.totalMargin)}</strong></span></>
        ) : (
          <><span>总仓现货 <strong>{formatInt(product.whStock)} 件</strong></span><i aria-hidden="true" /><span>{product.mode === 'STORE' ? '本店现货' : '营业厅现货'} <strong>{formatInt(product.mode === 'STORE' ? product.hallStock : product.storeStock)} 件</strong></span></>
        )}
      </div>
      <span className="dp-v2-footer-dates nj-tabular">统计区间：{product.startDate} 至 {product.endDate}</span>
    </div>
  ) : null;

  return (
    <UiDrawer visible width="min(calc(100vw - 48px), 1360px)" title={titleNode} extra={extraNode} footer={footerNode}
      closeLabel="关闭单款详情" className="dp-v2-drawer" bodyClassName="dp-v2-drawer-body" onClose={onClose}>
      {hasSpecBar && product ? (
        <div className={`dp-v2-spec-bar${filtered ? ' is-filtered' : ''}`}>
          <div className="dp-v2-spec-controls">
            <SpecPills label="颜色" options={product.colors} value={colorId} onSelect={setColorId} />
            <SpecPills label="版型" options={product.fits} value={fitId} onSelect={setFitId} />
          </div>
          {filtered ? (
            <div className="dp-v2-spec-notice">
              <span>当前仅看所选规格的现货与调配，整款状态请切回全部</span>
              <UiButton type="text" onClick={() => { setColorId(''); setFitId(''); }}>恢复全部</UiButton>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="dp-v2-drawer-scroll">
        {state.status === 'loading' ? <DrawerSkeleton />
          : state.status === 'error' ? <UiAlertBar tone="danger" label="加载失败" actions={<UiButton type="text" onClick={() => setAttempt(n => n + 1)}>重试</UiButton>}>{state.error}</UiAlertBar>
          : product ? (
            <>
              <ProductKpis product={product} canViewProfit={effectiveProfit} />
              <AllocationRoutesPanel product={product} routes={visibleRoutes} totalRouteCount={product.routes.length} filtered={filtered} onClearSpecFilter={() => { setColorId(''); setFitId(''); }} />
              <WarehouseMatrixPanel product={product} match={match} />
              <HallsDetailPanel product={scopedProduct!} match={match} filtered={filtered} />
            </>
          ) : null}
      </div>
    </UiDrawer>
  );
}
