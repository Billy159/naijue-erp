import './dispatch.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Radio, Tabs } from '@arco-design/web-react';
import dayjs from 'dayjs';
import type { AnalysisItem, AnalysisList, AnalysisMeta, AnalysisRole } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { createDispatchReferenceHttpClient } from '../../../app/runtime/dispatch/api.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import {
  UiAlertBar, UiButton, UiCellLink, UiDateRange, UiFilterActions, UiFilterField, UiFilterGrid, UiFilterRegion,
  UiFilterSelect, UiListPage, UiPageHeader, UiPagination, UiProductPicker, UiSelect, type UiFilterChoice,
} from '../../ui/index.ts';
import { useInventoryProductPicker } from '../inventory/adapters.ts';
import { DispatchProductDrawerV2 } from './DispatchProductDrawerV2.tsx';
import { DispatchRankingTableV2 } from './DispatchRankingTableV2.tsx';
import {
  ALL_HALLS_SENTINEL, applyCategoryFilter, applyHallFilter, applyKeywordSearch, applyRoleFilter, buildHallSelectChoices,
  canAccessDispatchAnalysis, DEFAULT_DISPATCH_FILTERS, exitKeywordSearch, formatInt, formatMoney, PROFIT_SORT_OPTIONS,
  ROLE_TABS, sanitizeFiltersForProfit, type DispatchFilters, type DispatchRouteState, type DispatchSortCol,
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
  const selectedPickerItems = useMemo(() => (selectedProduct ? [{ id: selectedProduct.id, label: selectedProduct.label }] : []), [selectedProduct]);
  const productPicker = useInventoryProductPicker({
    inventoryReader, productReader, scope, selected: selectedPickerItems, categoryIds: [], denied: handleDenied,
  });
  const lastDefaultRangeRef = useRef<{ readonly start: string; readonly end: string } | null>(null);
  if (listData && effectiveFilters.period !== 'custom') {
    lastDefaultRangeRef.current = { start: listData.startDate, end: listData.endDate };
  }
  const fallbackEnd = dayjs().format('YYYY-MM-DD');
  const fallbackStart = dayjs().subtract(89, 'day').format('YYYY-MM-DD');
  const dateStart = effectiveFilters.period === 'custom' ? effectiveFilters.startDate : (listData?.startDate ?? lastDefaultRangeRef.current?.start ?? fallbackStart);
  const dateEnd = effectiveFilters.period === 'custom' ? effectiveFilters.endDate : (listData?.endDate ?? lastDefaultRangeRef.current?.end ?? fallbackEnd);

  const scrollTop = () => tableScrollRef.current?.scrollTo({ top: 0 });
  const handleHallChange = (nextHallId: string) => {
    setSelectedProduct(null);
    const target = !nextHallId || nextHallId === ALL_HALLS_SENTINEL ? null : nextHallId;
    setFilters(prev => applyHallFilter(prev, target));
    scrollTop();
  };
  const handleProductChange = (ids: string[]) => {
    const prodId = ids[0];
    if (!prodId) {
      setSelectedProduct(null);
      setFilters(prev => exitKeywordSearch(prev));
      scrollTop();
      return;
    }
    const hit = productPicker.cacheRef.current.get(prodId);
    const code = hit?.styleCode || prodId;
    const label = hit ? `${hit.styleCode} ${hit.name}`.trim() : prodId;
    setSelectedProduct({ id: prodId, code, label });
    setFilters(prev => applyKeywordSearch(prev, code));
    scrollTop();
  };
  const handleDateRangeChange = (startDate: string, endDate: string) => {
    if (startDate && endDate) setFilters(prev => ({ ...prev, period: 'custom', startDate, endDate, page: 1 }));
    else setFilters(prev => ({ ...prev, period: '90d', startDate: '', endDate: '', page: 1 }));
    scrollTop();
  };
  const handleQuerySubmit = () => { setListAttempt(n => n + 1); scrollTop(); };
  const handleReset = () => { setSelectedProduct(null); setFilters(DEFAULT_DISPATCH_FILTERS); scrollTop(); };
  const handleExitSearch = () => { setSelectedProduct(null); setFilters(prev => exitKeywordSearch(prev)); scrollTop(); };
  const handleSelectRole = (role: AnalysisRole) => { setSelectedProduct(null); setFilters(prev => applyRoleFilter(prev, role, canViewProfit)); scrollTop(); };

  const handleOpenProduct = (item: AnalysisItem) => {
    const vp = tableScrollRef.current;
    overlayReturnRef.current = { trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null, scrollTop: vp?.scrollTop ?? 0, scrollLeft: vp?.scrollLeft ?? 0 };
    setActiveProduct({ id: item.productId, code: item.productCode });
  };
  const handleCloseProduct = () => {
    setActiveProduct(null);
    const saved = overlayReturnRef.current;
    overlayReturnRef.current = null;
    if (!saved) return;
    requestAnimationFrame(() => {
      tableScrollRef.current?.scrollTo({ top: saved.scrollTop, left: saved.scrollLeft });
      if (saved.trigger?.isConnected) saved.trigger.focus({ preventScroll: true });
    });
  };

  if (!allowed) {
    return <UiListPage><div className="dp-v2-forbidden"><UiAlertBar tone="warning" label="无权访问">当前账号无权查看货品分析。</UiAlertBar></div></UiListPage>;
  }

  const visibleRoleTabs = ROLE_TABS.filter(t => t.key !== 'profit' || canViewProfit);
  const summary = listData?.summary;
  const isStoreMode = Boolean(activeHall && !isSearching);
  const isOverstock = !isSearching && effectiveFilters.role === 'overstock';
  const isProfitRole = !isSearching && effectiveFilters.role === 'profit' && canViewProfit;

  const tabExtra = !isSearching && summary ? (
    <div className="dp-v2-tab-summary nj-tabular">
      {isOverstock ? (
        <>
          {canViewProfit ? <span>占压 <strong>{formatMoney(summary.totalTiedCapital)}</strong></span> : null}
          <span>积压 <strong>{formatInt(summary.totalOverstockQty)}件</strong></span>
        </>
      ) : (
        <>
          <span>销量 <strong>{formatInt(summary.totalSold)}件</strong></span>
          {canViewProfit ? <span>毛利 <strong>{formatMoney(summary.totalMargin)}</strong></span> : null}
        </>
      )}
    </div>
  ) : null;

  const footerStockSummary = summary ? (
    <span className="dp-v2-foot-stock">
      <span>总仓 <strong>{formatInt(summary.totalWhStock)}</strong>件</span>
      <span>{listData?.mode === 'STORE' ? '本店' : '营业厅'} <strong>{formatInt(summary.totalStoreStock)}</strong>件</span>
    </span>
  ) : undefined;

  const headerActions = (isStoreMode && activeHall) || listData ? (
    <>
      {isStoreMode && activeHall ? (
        <UiButton onClick={() => handleHallChange('')}>返回全盘（{activeHall.hallName}）</UiButton>
      ) : null}
      {listData ? <span className="dp-v2-header-dates nj-tabular">{listData.startDate} 至 {listData.endDate}</span> : null}
    </>
  ) : null;

  return (
    <UiListPage className="dp-v2-page">
      <UiPageHeader className="dp-v2-header-tabbed" title="货品分析" actions={headerActions} />

      <Tabs
        className="nj-theme dp-v2-arco-tabs"
        type="line"
        headerPadding={false}
        activeTab={isSearching ? '__search__' : effectiveFilters.role}
        extra={tabExtra}
        onChange={key => handleSelectRole(key as AnalysisRole)}
      >
        {visibleRoleTabs.map(tab => {
          const count = listData?.roleCounts[tab.key];
          return (
            <Tabs.TabPane
              key={tab.key}
              title={
                <span className="dp-v2-tab-label">
                  <span>{tab.label}</span>
                  <small className="nj-tabular">{count != null ? formatInt(count) : '—'}</small>
                </span>
              }
            />
          );
        })}
      </Tabs>

      <UiFilterRegion aria-label="货品分析筛选">
        <UiFilterGrid gridClassName="dp-v2-filter-grid">
          <div className="dp-v2-filter-line">
            <UiFilterField label="营业厅" htmlFor="dp-v2-hall">
              <UiSelect id="dp-v2-hall" ariaLabel="营业厅" value={isSearching ? '' : (effectiveFilters.hallId ?? '')}
                choices={hallChoices} placeholder="全部营业厅" allowClear showSearch disabled={!meta} onChange={handleHallChange} />
            </UiFilterField>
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
            <UiFilterField label="季节" htmlFor="dp-v2-season">
              {isSearching ? (
                <div className="dp-v2-disabled-select" aria-disabled="true">
                  <span>{effectiveFilters.seasonIds.length ? `已选 ${effectiveFilters.seasonIds.length} 季` : '全部季节'}</span>
                  <svg className="nj-original-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </div>
              ) : (
                <UiFilterSelect id="dp-v2-season" label="季节" value={[...effectiveFilters.seasonIds]} choices={seasonChoices}
                  placeholder="全部季节" allLabel="全部季节" searchPlaceholder="搜季节"
                  onChange={seasonIds => { setFilters(prev => ({ ...prev, seasonIds, page: 1 })); scrollTop(); }} />
              )}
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

        {metaState.status === 'error' ? (
          <div className="dp-v2-banner-wrap">
            <UiAlertBar tone="danger" label="加载失败" actions={<UiCellLink onClick={() => setMetaAttempt(n => n + 1)}>重试</UiCellLink>}>{metaState.error}</UiAlertBar>
          </div>
        ) : null}
        {listError ? (
          <div className="dp-v2-banner-wrap">
            <UiAlertBar tone="danger" label="查询失败" actions={<UiCellLink onClick={() => setListAttempt(n => n + 1)}>重试</UiCellLink>}>
              {listError}
            </UiAlertBar>
          </div>
        ) : null}
      </UiFilterRegion>

      <div className="dp-v2-subbar">
        {isSearching ? (
          <div className="dp-v2-search-status">
            <span>搜「<strong>{effectiveFilters.keyword}</strong>」共 <strong>{listData?.total ?? '—'}</strong> 款（全盘）</span>
            <UiCellLink onClick={handleExitSearch}>退出搜索</UiCellLink>
          </div>
        ) : (
          <div className="dp-v2-cat-scroll">
            <Radio.Group
              type="button" size="small" className="dp-v2-radio-group dp-v2-cat-radio" aria-label="品类"
              value={effectiveFilters.catGroup}
              onChange={v => { setFilters(prev => applyCategoryFilter(prev, v as DispatchFilters['catGroup'])); scrollTop(); }}
            >
              {(meta?.categoryGroups ?? []).map(group => {
                const count = listData?.catGroupCounts[group.key];
                return (
                  <Radio key={group.key} value={group.key}>
                    <span className="dp-v2-cat-option">
                      <span>{group.name}</span>
                      <small className="nj-tabular">{count !== undefined ? formatInt(count) : '—'}</small>
                    </span>
                  </Radio>
                );
              })}
            </Radio.Group>
          </div>
        )}

        {isProfitRole ? (
          <Radio.Group type="button" size="small" className="dp-v2-radio-group dp-v2-profit-sort" aria-label="利润排序"
            value={effectiveFilters.sortCol}
            onChange={v => { setFilters(prev => ({ ...prev, sortCol: v as DispatchSortCol, page: 1 })); scrollTop(); }}>
            {PROFIT_SORT_OPTIONS.map(opt => (
              <Radio key={opt.key || '__unit__'} value={opt.key}>{isStoreMode && opt.storeLabel ? opt.storeLabel : opt.label}</Radio>
            ))}
          </Radio.Group>
        ) : null}
      </div>

      <DispatchRankingTableV2
        filters={effectiveFilters} data={listData} loading={metaState.status === 'loading' || listLoading}
        canViewProfit={canViewProfit} activeProductId={activeProduct?.id ?? null} scrollRef={tableScrollRef}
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
    </UiListPage>
  );
}
