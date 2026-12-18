import './dispatch.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Radio } from '@arco-design/web-react';
import dayjs from 'dayjs';
import type {
  AnalysisItem, AnalysisList, AnalysisMeta, GroupFilter, ProductTag, WarehouseActionCode,
} from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { createDispatchReferenceHttpClient } from '../../../dispatch/api.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import {
  UiAlertBar, UiButton, UiCellLink, UiDateRange, UiFilterActions, UiFilterField, UiFilterGrid, UiFilterRegion,
  UiFilterSelect, UiListPage, UiPageHeader, UiPagination, UiProductPicker, UiSelect, type UiFilterChoice, type UiSelectChoice,
} from '../../ui/index.ts';
import { useInventoryProductPicker } from '../inventory/adapters.ts';
import { DispatchProductDrawerV2 } from './DispatchProductDrawerV2.tsx';
import { DispatchRankingTableV2 } from './DispatchRankingTableV2.tsx';
import {
  ACTION_META, ALL_CATS_SENTINEL, ALL_HALLS_SENTINEL, applyActionsFilter, applyCategoryFilter, applyHallFilter,
  applyKeywordSearch, applyTagsFilter, buildHallSelectChoices, canAccessDispatchAnalysis, DEFAULT_DISPATCH_FILTERS,
  exitKeywordSearch, formatInt, formatMoney, PRODUCT_TAG_META, sanitizeFiltersForProfit,
  type DispatchDeltaMetric, type DispatchFilters, type DispatchRouteState,
} from './model.ts';

export type { DispatchRouteState };

export function DispatchPageV2(p: V2RegisteredPageProps<DispatchRouteState>) {
  const allowed = canAccessDispatchAnalysis(p.principal);
  const scope = useMemo(() => p.session.reads.createScope(`v2-dispatch:${p.principal.accountId}`), [p.session.reads, p.principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);

  const client = useMemo(() => createDispatchReferenceHttpClient(p.session.http), [p.session.http]);
  const inventoryReader = useMemo(() => createInventoryHttpReader(p.session.http), [p.session.http]);
  const productReader = useMemo(() => createProductHttpReader(p.session.http), [p.session.http]);
  const [filters, setFilters] = useState<DispatchFilters>(DEFAULT_DISPATCH_FILTERS);
  const [deltaMetric, setDeltaMetric] = useState<DispatchDeltaMetric>('revenue');
  const [helpOpen, setHelpOpen] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<{ readonly id: string; readonly code: string; readonly label: string } | null>(null);
  const [activeProduct, setActiveProduct] = useState<{ readonly id: string; readonly code: string } | null>(null);
  const [metaAttempt, setMetaAttempt] = useState(0);
  const [metaState, setMetaState] = useState<{ readonly status: 'loading' | 'ready' | 'error'; readonly data: AnalysisMeta | null; readonly error: string }>({ status: 'loading', data: null, error: '' });
  const [listAttempt, setListAttempt] = useState(0);
  const [listState, setListState] = useState<{
    readonly status: 'idle' | 'loading' | 'ready' | 'error';
    readonly requestKey: string;
    readonly data: AnalysisList | null;
    readonly error: string;
  }>({ status: 'idle', requestKey: '', data: null, error: '' });

  const tableScrollRef = useRef<HTMLDivElement>(null);
  const overlayReturnRef = useRef<{ trigger: HTMLElement | null; scrollTop: number; scrollLeft: number } | null>(null);
  const handleDenied = useCallback((err: HttpQueryError) => { p.session.onAccessFailure(err); scope.dispose(); }, [p.session, scope]);

  useEffect(() => {
    if (!allowed || !scope.active) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    setMetaState(prev => ({ status: 'loading', data: prev.data, error: '' }));
    void client.getAnalysisMeta(signal).then(
      data => { if (!signal.aborted) setMetaState({ status: 'ready', data, error: '' }); },
      err => {
        if (signal.aborted) return;
        if (err instanceof HttpQueryError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) handleDenied(err);
        else setMetaState(prev => ({ status: 'error', data: prev.data, error: err instanceof Error ? err.message : '基础数据加载失败' }));
      },
    );
    return () => controller.abort();
  }, [allowed, client, scope, handleDenied, metaAttempt]);

  const meta = metaState.data;
  const effectiveFilters = useMemo(() => sanitizeFiltersForProfit(filters, meta ? meta.canViewProfit : false), [filters, meta]);
  const requestKey = useMemo(() => JSON.stringify(effectiveFilters), [effectiveFilters]);
  const listData = listState.requestKey === requestKey ? listState.data : null;
  const listError = listState.requestKey === requestKey && listState.status === 'error' ? listState.error : '';
  const listLoading = Boolean(meta) && (listState.requestKey !== requestKey || listState.status === 'loading');
  const canViewProfit = Boolean(meta?.canViewProfit && (listData?.canViewProfit ?? true));

  useEffect(() => {
    if (!allowed || !meta || !scope.active) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    setListState(prev => ({ status: 'loading', requestKey, data: prev.requestKey === requestKey ? prev.data : null, error: '' }));
    void client.queryAnalysisList(effectiveFilters, signal).then(
      data => { if (!signal.aborted) setListState({ status: 'ready', requestKey, data, error: '' }); },
      err => {
        if (signal.aborted) return;
        if (err instanceof HttpQueryError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) handleDenied(err);
        else setListState(prev => ({ status: 'error', requestKey, data: prev.requestKey === requestKey ? prev.data : null, error: err instanceof Error ? err.message : '列表加载失败' }));
      },
    );
    return () => controller.abort();
  }, [allowed, meta, client, effectiveFilters, requestKey, scope, handleDenied, listAttempt]);

  const isSearching = Boolean(effectiveFilters.keyword);
  const activeHall = useMemo(() => (meta && effectiveFilters.hallId ? meta.halls.find(h => h.hallId === effectiveFilters.hallId) ?? null : null), [meta, effectiveFilters.hallId]);
  const hallChoices = useMemo(() => (meta ? buildHallSelectChoices(meta.halls, p.principal.hallId, meta.sourceWarehouseId) : []), [meta, p.principal.hallId]);
  const seasonChoices = useMemo<readonly UiFilterChoice[]>(() => (meta ? meta.seasons.map(s => ({ value: s.id, label: s.name })) : []), [meta]);

  const tagChoices = useMemo<readonly UiFilterChoice[]>(() => PRODUCT_TAG_META
    .filter(t => t.key !== 'profit' || canViewProfit)
    .map(t => {
      const cnt = listData?.roleCounts[t.key];
      return { value: t.key, label: t.label, ...(cnt != null ? { meta: `${formatInt(cnt)}款` } : {}) };
    }), [canViewProfit, listData?.roleCounts]);

  const actionChoices = useMemo<readonly UiFilterChoice[]>(() => ACTION_META.map(a => {
    const cnt = listData?.actionCounts?.[a.key];
    return { value: a.key, label: a.label, ...(cnt != null ? { meta: `${formatInt(cnt)}款` } : {}) };
  }), [listData?.actionCounts]);

  const catChoices = useMemo<readonly UiSelectChoice[]>(() => [
    { value: ALL_CATS_SENTINEL, label: '全部品类', search: '全部品类 all' },
    ...(meta?.categoryGroups ?? []).filter(g => g.key !== 'all').map(g => {
      const cnt = listData?.catGroupCounts[g.key];
      return { value: g.key, label: g.name, ...(cnt != null ? { meta: `${formatInt(cnt)}` } : {}) };
    }),
  ], [meta?.categoryGroups, listData?.catGroupCounts]);

  const selectedPickerItems = useMemo(() => (selectedProduct ? [{ id: selectedProduct.id, label: selectedProduct.label }] : []), [selectedProduct]);
  const productPicker = useInventoryProductPicker({
    inventoryReader, productReader, scope, selected: selectedPickerItems, categoryIds: [], denied: handleDenied,
  });

  const lastDefaultRangeRef = useRef<{ readonly start: string; readonly end: string } | null>(null);
  if (listData && effectiveFilters.period !== 'custom') {
    lastDefaultRangeRef.current = { start: listData.startDate, end: listData.endDate };
  }
  const fallbackEnd = dayjs().format('YYYY-MM-DD');
  const fallbackStart = dayjs().subtract(29, 'day').format('YYYY-MM-DD');
  const dateStart = effectiveFilters.period === 'custom' ? effectiveFilters.startDate : (listData?.startDate ?? lastDefaultRangeRef.current?.start ?? fallbackStart);
  const dateEnd = effectiveFilters.period === 'custom' ? effectiveFilters.endDate : (listData?.endDate ?? lastDefaultRangeRef.current?.end ?? fallbackEnd);

  const scrollTop = () => tableScrollRef.current?.scrollTo({ top: 0 });
  const handleHallChange = (nextHallId: string) => { setSelectedProduct(null); setFilters(prev => applyHallFilter(prev, !nextHallId || nextHallId === ALL_HALLS_SENTINEL ? null : nextHallId)); scrollTop(); };
  const handleCatChange = (nextCat: string) => { setFilters(prev => applyCategoryFilter(prev, (!nextCat || nextCat === ALL_CATS_SENTINEL ? 'all' : nextCat) as GroupFilter)); scrollTop(); };
  const handleProductChange = (ids: string[]) => {
    const prodId = ids[0];
    if (!prodId) { setSelectedProduct(null); setFilters(prev => exitKeywordSearch(prev)); scrollTop(); return; }
    const hit = productPicker.cacheRef.current.get(prodId), code = hit?.styleCode || prodId;
    setSelectedProduct({ id: prodId, code, label: hit ? `${hit.styleCode} ${hit.name}`.trim() : prodId });
    setFilters(prev => applyKeywordSearch(prev, code)); scrollTop();
  };
  const handleDateRangeChange = (startDate: string, endDate: string) => {
    setFilters(prev => startDate && endDate ? { ...prev, period: 'custom', startDate, endDate, page: 1 } : { ...prev, period: '30d', startDate: '', endDate: '', page: 1 });
    scrollTop();
  };
  const handleQuerySubmit = () => { setListAttempt(n => n + 1); scrollTop(); };
  const handleReset = () => { setSelectedProduct(null); setFilters(DEFAULT_DISPATCH_FILTERS); scrollTop(); };
  const handleExitSearch = () => { setSelectedProduct(null); setFilters(prev => exitKeywordSearch(prev)); scrollTop(); };
  const handleOpenProduct = (item: AnalysisItem) => {
    const vp = tableScrollRef.current;
    overlayReturnRef.current = { trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null, scrollTop: vp?.scrollTop ?? 0, scrollLeft: vp?.scrollLeft ?? 0 };
    setActiveProduct({ id: item.productId, code: item.productCode });
  };
  const handleCloseProduct = () => {
    setActiveProduct(null);
    const saved = overlayReturnRef.current; overlayReturnRef.current = null;
    if (!saved) return;
    requestAnimationFrame(() => { tableScrollRef.current?.scrollTo({ top: saved.scrollTop, left: saved.scrollLeft }); if (saved.trigger?.isConnected) saved.trigger.focus({ preventScroll: true }); });
  };

  if (!allowed) {
    return <UiListPage><div className="dp-v2-forbidden"><UiAlertBar tone="warning" label="无权访问">当前账号无权查看货品分析。</UiAlertBar></div></UiListPage>;
  }

  const summary = listData?.summary;
  const isStoreMode = Boolean(activeHall && !isSearching);

  const footerStockSummary = summary ? (
    <span className="dp-v2-foot-stock">
      <span>总仓 <strong>{formatInt(summary.totalWhStock)}</strong>件</span>
      <span>{listData?.mode === 'STORE' ? '本店' : '营业厅'} <strong>{formatInt(summary.totalStoreStock)}</strong>件</span>
    </span>
  ) : undefined;

  const headerActions = (
    <div className="dp-v2-header-right">
      {isStoreMode && activeHall ? (
        <UiButton onClick={() => handleHallChange('')}>返回全盘（{activeHall.hallName}）</UiButton>
      ) : null}
      {summary ? (
        <span className="dp-v2-header-summary nj-tabular">
          <span>销量 <strong>{formatInt(summary.totalSold)}</strong> 件</span>
          <span>销售额 <strong>{formatMoney(summary.totalRevenue)}</strong></span>
        </span>
      ) : null}
      {listData ? <span className="dp-v2-header-dates nj-tabular">{listData.startDate} 至 {listData.endDate}</span> : null}
      <Radio.Group
        type="button" size="small" className="dp-v2-radio-group" aria-label="对比口径"
        value={deltaMetric} onChange={v => setDeltaMetric(v as DispatchDeltaMetric)}
      >
        <Radio value="revenue">按销售额对比</Radio>
        <Radio value="sold">按销量对比</Radio>
      </Radio.Group>
      <UiButton onClick={() => setHelpOpen(true)}>口径说明</UiButton>
    </div>
  );

  return (
    <UiListPage className="dp-v2-page">
      <UiPageHeader title="货品分析" actions={headerActions} />

      <UiFilterRegion aria-label="货品分析筛选">
        <UiFilterGrid gridClassName="dp-v2-filter-grid">
          <div className="dp-v2-filter-line">
            <UiFilterField label="商品" htmlFor="dp-v2-product">
              <UiProductPicker
                id="dp-v2-product" mode="single" products={productPicker.products}
                searchPage={productPicker.searchPage} readDetail={productPicker.readDetail}
                historyKey={`nj.erp.dispatch.recentProducts:${p.principal.accountId}`}
                placeholder="款号 / 名称 / 货号"
                value={selectedProduct ? [selectedProduct.id] : []}
                onChange={handleProductChange}
              />
            </UiFilterField>
            <UiFilterField label="营业厅" htmlFor="dp-v2-hall">
              <UiSelect id="dp-v2-hall" ariaLabel="营业厅" value={isSearching ? '' : (effectiveFilters.hallId ?? '')}
                choices={hallChoices} placeholder="全部营业厅" allowClear showSearch disabled={!meta} onChange={handleHallChange} />
            </UiFilterField>
            <UiFilterField label="货品标签" htmlFor="dp-v2-tags">
              <UiFilterSelect
                id="dp-v2-tags" label="货品标签" value={[...(effectiveFilters.tags ?? [])]} choices={tagChoices}
                placeholder={listData ? `全部货品标签 (${formatInt(listData.total)})` : '全部货品标签'}
                allLabel="全部货品标签" searchPlaceholder="搜标签"
                onChange={next => { setFilters(prev => applyTagsFilter(prev, next as ProductTag[], canViewProfit)); scrollTop(); }}
              />
            </UiFilterField>
            <UiFilterField label="待办动作" htmlFor="dp-v2-actions">
              <UiFilterSelect
                id="dp-v2-actions" label="待办动作" value={[...(effectiveFilters.actions ?? [])]} choices={actionChoices}
                placeholder="全部待办动作" allLabel="全部待办动作" searchPlaceholder="搜动作"
                onChange={next => { setFilters(prev => applyActionsFilter(prev, next as WarehouseActionCode[])); scrollTop(); }}
              />
            </UiFilterField>
            <UiFilterField label="品类" htmlFor="dp-v2-cat">
              <UiSelect id="dp-v2-cat" ariaLabel="品类" value={effectiveFilters.catGroup === 'all' ? '' : effectiveFilters.catGroup}
                choices={catChoices} placeholder="全部品类" allowClear disabled={!meta || isSearching} onChange={handleCatChange} />
            </UiFilterField>
            <UiFilterField label="季节" htmlFor="dp-v2-season">
              <UiFilterSelect id="dp-v2-season" label="季节" value={[...effectiveFilters.seasonIds]} choices={seasonChoices}
                placeholder="全部季节" allLabel="全部季节" searchPlaceholder="搜季节"
                onChange={seasonIds => { setFilters(prev => ({ ...prev, seasonIds, page: 1 })); scrollTop(); }} />
            </UiFilterField>
            <UiFilterField label="统计日期" htmlFor="dp-v2-date">
              <UiDateRange id="dp-v2-date" label="统计日期" start={dateStart} end={dateEnd} onChange={handleDateRangeChange} />
            </UiFilterField>
          </div>
          <UiFilterActions>
            <UiButton type="primary" onClick={handleQuerySubmit}>查询</UiButton>
            <UiButton onClick={handleReset}>重置</UiButton>
          </UiFilterActions>
        </UiFilterGrid>

        {isSearching ? (
          <div className="dp-v2-search-banner">
            <span>搜「<strong>{effectiveFilters.keyword}</strong>」共 <strong>{listData?.total ?? '—'}</strong> 款（全盘）</span>
            <UiCellLink onClick={handleExitSearch}>退出搜索（恢复原筛选）</UiCellLink>
          </div>
        ) : null}

        {metaState.status === 'error' ? (
          <div className="dp-v2-banner-wrap">
            <UiAlertBar tone="danger" label="加载失败" actions={<UiCellLink onClick={() => setMetaAttempt(n => n + 1)}>重试</UiCellLink>}>{metaState.error}</UiAlertBar>
          </div>
        ) : null}
        {listError ? (
          <div className="dp-v2-banner-wrap">
            <UiAlertBar tone="danger" label="查询失败" actions={<UiCellLink onClick={() => setListAttempt(n => n + 1)}>重试</UiCellLink>}>{listError}</UiAlertBar>
          </div>
        ) : null}
      </UiFilterRegion>

      <DispatchRankingTableV2
        filters={effectiveFilters} data={listData} loading={metaState.status === 'loading' || listLoading}
        deltaMetric={deltaMetric} activeProductId={activeProduct?.id ?? null} scrollRef={tableScrollRef}
        onSort={sortCol => { setFilters(prev => ({ ...prev, sortCol, page: 1 })); scrollTop(); }}
        onSelectProduct={handleOpenProduct} onResetFilters={handleReset} onExitSearch={handleExitSearch}
      />

      <UiPagination
        total={listData?.total ?? 0} current={effectiveFilters.page} pageSize={effectiveFilters.pageSize}
        pageSizes={[20, 50, 100]} unit="款" pageSizeAriaLabel="每页款数"
        totalLabel={listData ? `共 ${formatInt(listData.total)} 款` : '加载中'}
        {...(footerStockSummary ? { summary: footerStockSummary } : {})}
        onPageChange={page => { setFilters(prev => ({ ...prev, page })); scrollTop(); }}
        onPageSizeChange={pageSize => { setFilters(prev => ({ ...prev, page: 1, pageSize: pageSize as DispatchFilters['pageSize'] })); scrollTop(); }}
      />

      {activeProduct ? (
        <DispatchProductDrawerV2
          productId={activeProduct.id} productCodeHint={activeProduct.code} filters={effectiveFilters}
          canViewProfit={canViewProfit} client={client} scope={scope} denied={handleDenied} onClose={handleCloseProduct}
        />
      ) : null}

      <Modal title="货品分析 · 标签与周期口径说明" visible={helpOpen} footer={null} onCancel={() => setHelpOpen(false)} style={{ width: 680 }}>
        <div className="dp-v2-help-body">
          <h4>一、货品标签（同品类内横向评定，畅销与利润完全解耦）</h4>
          <ul>
            <li><strong>畅销款</strong>：只看销量。同品类内周期销量排前 20%，且达到品类最低动销底线（毛衫/卫衣T恤衬衫 ≥ 15 件、裤装 ≥ 12 件、羽绒大衣/夹克/西服 ≥ 8 件）且全盘 ≥ 3 个营业厅有零售动销。</li>
            <li><strong>利润款</strong>：只看毛利率。同品类内毛利率排前 25% 且高于同品类均值，同时单件毛利为正、有基础动销验证（全盘 ≥ 3 件，单厅 ≥ 1 件）。</li>
            <li><strong>缺货款</strong>：动销良好但总仓热销码现货 ≤ 5 件或无货，或全盘 ≥ 2 个畅销营业厅热销码缺码。</li>
            <li><strong>压货款</strong>：持续补货的畅销常青款不标压货。须同时满足非畅销款、已过 30 天新到保护期、全盘现货 ≥ 10 件且近 30 天动销停滞或周转超 120 天。</li>
          </ul>
          <h4>二、仓库业务动作与周期规则</h4>
          <ul>
            <li><strong>30 天新到保护期</strong>：首次到店或最近补货距今不足 30 天，不打滞销、不抽调。</li>
            <li><strong>缺码待补</strong>：营业厅动销良好但热销核心码库存为 0，优先从总仓补，总仓无货则跨厅同城优先调。</li>
            <li><strong>畅销加推</strong>：营业厅近 30 天卖出 ≥ 8 件且现货仅剩 1～5 件，提前从总仓加推。</li>
            <li><strong>滞销待清</strong>：已过 30 天保护期、近 60 天动销 ≤ 1 件且现货 ≥ 3 件，优先抽调支援缺码畅销厅。</li>
            <li><strong>60 天退仓</strong>：到店 ≥ 60 天且近 60 天 0 销，余货整款退回总仓腾衣架。</li>
            <li><strong>低价预警</strong>：该营业厅零售均价低于全盘均价 ≥ 15% 或低 ≥ 150 元。</li>
          </ul>
        </div>
      </Modal>
    </UiListPage>
  );
}
