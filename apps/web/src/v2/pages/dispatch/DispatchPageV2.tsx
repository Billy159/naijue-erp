import './dispatch.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AnalysisItem, AnalysisList, AnalysisMeta, AnalysisRole } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { createDispatchReferenceHttpClient } from '../../../app/runtime/dispatch/api.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import {
  UiAlertBar, UiButton, UiCellLink, UiFilterActions, UiFilterField, UiFilterGrid, UiFilterInput, UiFilterRegion,
  UiFilterSelect, UiListPage, UiPageHeader, UiPagination, UiSelect, type UiFilterChoice,
} from '../../ui/index.ts';
import { DispatchPeriodPicker } from './DispatchPeriodPicker.tsx';
import { DispatchProductDrawerV2 } from './DispatchProductDrawerV2.tsx';
import { DispatchRankingTableV2 } from './DispatchRankingTableV2.tsx';
import {
  applyCategoryFilter, applyHallFilter, applyKeywordSearch, applyRoleFilter, buildHallSelectChoices, canAccessDispatchAnalysis,
  DEFAULT_DISPATCH_FILTERS, exitKeywordSearch, formatInt, formatMoney, PROFIT_SORT_OPTIONS, ROLE_TABS, sanitizeFiltersForProfit,
  type DispatchFilters, type DispatchRouteState,
} from './model.ts';

export type { DispatchRouteState };

export function DispatchPageV2(p: V2RegisteredPageProps<DispatchRouteState>) {
  const allowed = canAccessDispatchAnalysis(p.principal);
  const scope = useMemo(() => p.session.reads.createScope(`v2-dispatch:${p.principal.accountId}`), [p.session.reads, p.principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);

  const client = useMemo(() => createDispatchReferenceHttpClient(p.session.http), [p.session.http]);
  const [filters, setFilters] = useState<DispatchFilters>(DEFAULT_DISPATCH_FILTERS);
  const [draftKeyword, setDraftKeyword] = useState('');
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
        else setMetaState(prev => ({ status: 'error', data: prev.data, error: err instanceof Error ? err.message : '货品分析基础信息加载失败，请重试' }));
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
    setListState(prev => ({
      status: 'loading',
      requestKey,
      data: prev.requestKey === requestKey ? prev.data : null,
      error: '',
    }));
    void client.queryAnalysisList(effectiveFilters, signal).then(
      data => { if (!signal.aborted) setListState({ status: 'ready', requestKey, data, error: '' }); },
      err => {
        if (signal.aborted) return;
        if (err instanceof HttpQueryError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) handleDenied(err);
        else setListState(prev => ({
          status: 'error',
          requestKey,
          data: prev.requestKey === requestKey ? prev.data : null,
          error: err instanceof Error ? err.message : '货品分析列表读取失败，请重试',
        }));
      },
    );
    return () => controller.abort();
  }, [allowed, meta, client, effectiveFilters, requestKey, scope, handleDenied, listAttempt]);
  const isSearching = Boolean(effectiveFilters.keyword);
  const pendingKeyword = draftKeyword.trim() !== effectiveFilters.keyword;
  const activeHall = useMemo(() => (meta && effectiveFilters.hallId ? meta.halls.find(h => h.hallId === effectiveFilters.hallId) ?? null : null), [meta, effectiveFilters.hallId]);
  const hallChoices = useMemo(() => (meta ? buildHallSelectChoices(meta.halls, p.principal.hallId) : []), [meta, p.principal.hallId]);
  const seasonChoices = useMemo<readonly UiFilterChoice[]>(() => (meta ? meta.seasons.map(s => ({ value: s.id, label: s.name })) : []), [meta]);

  const scrollTop = () => tableScrollRef.current?.scrollTo({ top: 0 });
  const handleHallChange = (nextHallId: string) => { if (draftKeyword) setDraftKeyword(''); setFilters(prev => applyHallFilter(prev, nextHallId || null)); scrollTop(); };
  const handleQuerySubmit = () => {
    if (pendingKeyword) { setFilters(prev => applyKeywordSearch(prev, draftKeyword)); scrollTop(); }
    else setListAttempt(n => n + 1);
  };
  const handleReset = () => { setDraftKeyword(''); setFilters(DEFAULT_DISPATCH_FILTERS); scrollTop(); };
  const handleExitSearch = () => { setDraftKeyword(''); setFilters(prev => exitKeywordSearch(prev)); scrollTop(); };
  const handleSelectRole = (role: AnalysisRole) => { if (draftKeyword) setDraftKeyword(''); setFilters(prev => applyRoleFilter(prev, role, canViewProfit)); scrollTop(); };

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

  const footerStockSummary = summary ? (
    <span className="dp-v2-foot-stock">
      <span>总仓现货 <strong>{formatInt(summary.totalWhStock)}</strong> 件</span>
      <i aria-hidden="true" />
      <span>{listData?.mode === 'STORE' ? '本店现货' : '营业厅现货'} <strong>{formatInt(summary.totalStoreStock)}</strong> 件</span>
    </span>
  ) : undefined;

  return (
    <UiListPage className="dp-v2-page">
      <UiPageHeader
        title={
          <span className="dp-v2-page-title">
            <span>货品分析</span>
            {isStoreMode && activeHall ? (
              <button type="button" className="dp-v2-mode-pill" aria-label={`退出本店模式（${activeHall.hallName}）`} title="点击退出本店模式，返回全盘视角" onClick={() => handleHallChange('')}>
                <span>本店模式 · {activeHall.hallName}</span><span aria-hidden="true">×</span>
              </button>
            ) : null}
            {isSearching ? <span className="dp-v2-mode-pill is-search">全盘搜款中</span> : null}
          </span>
        }
        actions={listData ? <span className="dp-v2-header-dates nj-tabular">统计区间：{listData.startDate} 至 {listData.endDate}</span> : null}
      />

      <UiFilterRegion aria-label="货品分析筛选">
        <UiFilterGrid gridClassName="dp-v2-filter-grid">
          <div className="dp-v2-filter-line">
            <UiFilterField label="营业厅" htmlFor="dp-v2-hall">
              <UiSelect id="dp-v2-hall" ariaLabel="营业厅" value={isSearching ? '' : (effectiveFilters.hallId ?? '')}
                choices={hallChoices} placeholder="全部营业厅" allowClear showSearch disabled={!meta} onChange={handleHallChange} />
            </UiFilterField>
            <UiFilterField label="季节" htmlFor="dp-v2-season"
              {...(isSearching ? { className: 'dp-v2-field-paused', title: '搜索款号期间暂存原季节条件，退出搜索自动恢复' } : {})}>
              {isSearching ? (
                <div className="dp-v2-paused-input" aria-disabled="true">
                  <span>{effectiveFilters.seasonIds.length ? `已暂存 ${effectiveFilters.seasonIds.length} 个季节` : '全部季节'}</span>
                </div>
              ) : (
                <UiFilterSelect id="dp-v2-season" label="季节" value={[...effectiveFilters.seasonIds]} choices={seasonChoices}
                  placeholder="全部季节" allLabel="全部季节" searchPlaceholder="搜索季节"
                  onChange={seasonIds => { setFilters(prev => ({ ...prev, seasonIds, page: 1 })); scrollTop(); }} />
              )}
            </UiFilterField>
            <UiFilterField label="统计周期" htmlFor="dp-v2-period">
              <DispatchPeriodPicker id="dp-v2-period" period={effectiveFilters.period} startDate={effectiveFilters.startDate} endDate={effectiveFilters.endDate}
                onChange={next => { setFilters(prev => ({ ...prev, ...next, page: 1 })); scrollTop(); }} />
            </UiFilterField>
            <UiFilterField label="款号" htmlFor="dp-v2-keyword">
              <UiFilterInput id="dp-v2-keyword" value={draftKeyword} placeholder="搜款号或尾号（如 33001 / 98802）"
                onChange={setDraftKeyword} onClear={() => setDraftKeyword('')} onPressEnter={handleQuerySubmit} />
            </UiFilterField>
          </div>
          <UiFilterActions>
            <UiButton type="primary" onClick={handleQuerySubmit}>查询</UiButton>
            <UiButton onClick={handleReset}>重置</UiButton>
          </UiFilterActions>
          {pendingKeyword ? <div role="status" className="nj-filter-hint">款号条件已修改，按回车或点击「查询」生效。</div> : null}
        </UiFilterGrid>

        {isSearching ? (
          <div className="dp-v2-banner-wrap">
            <UiAlertBar tone="info" label="全盘搜款" actions={<UiCellLink onClick={handleExitSearch}>退出搜索并恢复原筛选</UiCellLink>}>
              正在全盘检索款号「<strong>{effectiveFilters.keyword}</strong>」（命中 <strong>{listData?.total ?? '—'}</strong> 款），原单厅、季节与榜单条件已暂存。
            </UiAlertBar>
          </div>
        ) : null}
        {metaState.status === 'error' ? (
          <div className="dp-v2-banner-wrap">
            <UiAlertBar tone="danger" label="初始化失败" actions={<UiCellLink onClick={() => setMetaAttempt(n => n + 1)}>重试</UiCellLink>}>{metaState.error}</UiAlertBar>
          </div>
        ) : null}
        {listError ? (
          <div className="dp-v2-banner-wrap">
            <UiAlertBar tone="danger" label="查询失败" actions={<UiCellLink onClick={() => setListAttempt(n => n + 1)}>重试</UiCellLink>}>
              {listError}{listData ? '（下方仍保留上一次查询结果）' : ''}
            </UiAlertBar>
          </div>
        ) : null}
      </UiFilterRegion>

      <section className="dp-v2-workbench-bar" aria-label="四维榜单与分类切换">
        <div className="dp-v2-role-row">
          <div className="dp-v2-role-tabs" role="tablist" aria-label="诊断榜单">
            {visibleRoleTabs.map(tab => {
              const active = !isSearching && effectiveFilters.role === tab.key;
              const count = listData?.roleCounts[tab.key];
              const tone = tab.key === 'shortage' ? 'is-danger' : tab.key === 'overstock' ? 'is-warning' : '';
              return (
                <button key={tab.key} type="button" role="tab" aria-selected={active} aria-pressed={active}
                  className={`dp-v2-role-tab${active ? ' is-active' : ''}`} onClick={() => handleSelectRole(tab.key)}>
                  <span>{tab.label}</span>
                  <span className={`dp-v2-role-count nj-tabular ${tone}`}>{count != null ? formatInt(count) : '—'}</span>
                </button>
              );
            })}
          </div>
          {!isSearching && summary ? (
            <div className="dp-v2-role-summary nj-tabular">
              {isOverstock ? (
                <>
                  {canViewProfit ? <><span>占压成本 <strong>{formatMoney(summary.totalTiedCapital)}</strong></span><i aria-hidden="true" /></> : null}
                  <span>积压现货 <strong>{formatInt(summary.totalOverstockQty)} 件</strong></span>
                </>
              ) : (
                <>
                  <span>当榜销量 <strong>{formatInt(summary.totalSold)} 件</strong></span>
                  {canViewProfit ? <><i aria-hidden="true" /><span>当榜毛利 <strong>{formatMoney(summary.totalMargin)}</strong></span></> : null}
                </>
              )}
            </div>
          ) : null}
        </div>

        <div className="dp-v2-cat-row">
          <div className="dp-v2-cat-pills" role="group" aria-label="品类大组">
            {(meta?.categoryGroups ?? []).map(group => {
              const active = group.key === (isSearching ? 'all' : effectiveFilters.catGroup);
              const count = listData?.catGroupCounts[group.key];
              return (
                <button key={group.key} type="button" disabled={isSearching} aria-pressed={active}
                  className={`dp-v2-cat-pill${active ? ' is-active' : ''}`}
                  onClick={() => { setFilters(prev => applyCategoryFilter(prev, group.key)); scrollTop(); }}>
                  <span>{group.name}</span><small className="nj-tabular">{count !== undefined ? formatInt(count) : '—'}</small>
                </button>
              );
            })}
          </div>
          {isProfitRole ? (
            <div className="dp-v2-profit-sort" role="group" aria-label="利润排序维度">
              <span className="dp-v2-profit-sort-label">排序</span>
              <div className="dp-v2-sort-seg">
                {PROFIT_SORT_OPTIONS.map(opt => (
                  <button key={opt.key || '__unit__'} type="button" aria-pressed={effectiveFilters.sortCol === opt.key}
                    className={effectiveFilters.sortCol === opt.key ? 'is-active' : ''}
                    onClick={() => { setFilters(prev => ({ ...prev, sortCol: opt.key, page: 1 })); scrollTop(); }}>
                    {isStoreMode && opt.storeLabel ? opt.storeLabel : opt.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <DispatchRankingTableV2
        filters={effectiveFilters} data={listData} loading={metaState.status === 'loading' || listLoading}
        canViewProfit={canViewProfit} activeProductId={activeProduct?.id ?? null} scrollRef={tableScrollRef}
        onSort={sortCol => { setFilters(prev => ({ ...prev, sortCol, page: 1 })); scrollTop(); }}
        onSelectProduct={handleOpenProduct} onResetFilters={handleReset} onExitSearch={handleExitSearch}
      />

      <UiPagination
        total={listData?.total ?? 0} current={effectiveFilters.page} pageSize={effectiveFilters.pageSize}
        pageSizes={[20, 50, 100]} unit="款" pageSizeAriaLabel="每页款数"
        totalLabel={listData ? `共 ${formatInt(listData.total)} 款` : '正在加载'}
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
