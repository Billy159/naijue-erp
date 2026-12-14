import './inventory.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Popover } from '@arco-design/web-react';
import { INVENTORY_MAX_SELECTIONS } from '../../../../../../packages/application/src/inventory-query-validation.ts';
import {
  defaultDisplaySettings,
  emptyInventoryFilter,
  type InventoryCellTarget,
  type InventoryDisplaySettings,
  type InventoryFilter,
  type InventoryPageSize,
  type InventoryParameters,
  type Selection,
} from '../../../inventory/contracts.ts';
import { createIndependentInventoryTotal, type IndependentTotalState } from '../../../inventory/independent-total.ts';
import { createInventoryLedgerHttpReader } from '../../../inventory/ledger-http-reader.ts';
import { createInventoryViewQuery, totalLabel } from '../../../inventory/model.ts';
import { createInventoryOutputReader } from '../../../inventory/output-adapter.ts';
import { snapshotQueryParameters } from '../../../loading/query-parameters.ts';
import { createProductFullPageHttpReader } from '../../../products/product-page-http-reader.ts';
import { canViewProductSupplier, inventoryFilterWithoutSupplier, inventoryParametersWithoutSupplier } from '../../../products/product-supplier-visibility.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import {
  UiAlertBar,
  UiButton,
  UiCellLink,
  UiCheckbox,
  UiEmpty,
  UiFilterBar,
  UiFilterRegion,
  UiFilterSelect,
  UiListPage,
  UiModal,
  UiPageHeader,
  UiPagination,
  UiProductPicker,
  UiWarehousePicker,
  useWarehouseHistory,
  type UiFilterBarField,
} from '../../ui/index.ts';
import { useInventoryCandidates, useInventoryColorCandidates, useInventoryProductPicker, type BatchPasteFeedback } from './adapters.ts';
import { InventoryLedgerDrawerV2 } from './InventoryLedgerDrawerV2.tsx';
import { InventoryMatrixSkeleton, InventoryMatrixV2 } from './InventoryMatrixV2.tsx';
import { InventoryOutputModalsV2 } from './InventoryOutputModalsV2.tsx';
import { InventoryProductDrawerV2 } from './InventoryProductDrawerV2.tsx';
import {
  collectAllColorFoldKeys,
  collectPageColorSummaries,
  effectiveInventoryDisplaySettings,
  filterColorsSignature,
  mergeInventoryDisplaySettingsUpdate,
  normalizeFilterSelectionIds,
  readInventoryDisplayPreferences,
  readLastInventoryQuerySnapshot,
  saveInventoryDisplayPreferences,
  saveLastInventoryQuerySnapshot,
  type ColorOptionSummary,
  type InventoryRouteState,
} from './preferences.ts';

const FILTER_LABELS: Readonly<Record<keyof InventoryFilter, string>> = {
  products: '商品', categories: '商品分类', warehouses: '仓库', suppliers: '供应商', fits: '版型', seasons: '季节', colors: '颜色',
};

function formatScopeSummary(filter: InventoryFilter, key: keyof InventoryFilter, warehouseLabels: readonly string[]): string {
  if (key === 'warehouses') return warehouseLabels.length ? warehouseLabels.join('、') : '无可用仓库';
  const items = filter[key] ?? [];
  return items.length ? items.map(x => x.label).join('、') : `全部${FILTER_LABELS[key]}`;
}

const normalizeFilterForCompare = (filter: InventoryFilter, showSupplier: boolean) => {
  const clean = inventoryFilterWithoutSupplier(filter, showSupplier);
  return { ...clean, colors: clean.colors ?? [] };
};

export function InventoryPageV2(p: V2RegisteredPageProps<InventoryRouteState>) {
  const scope = useMemo(() => p.session.reads.createScope(`v2-inventory:${p.principal.accountId}`), [p.session.reads, p.principal.accountId]);
  useEffect(() => () => scope.dispose(), [scope]);

  const inventoryReader = useMemo(() => createInventoryHttpReader(p.session.http), [p.session.http]);
  const productReader = useMemo(() => createProductHttpReader(p.session.http), [p.session.http]);
  const outputReader = useMemo(() => createInventoryOutputReader({ ...p.session.http, timeoutMs: p.session.http.timeoutMs ?? 120_000 }), [p.session.http]);
  const ledgerReader = useMemo(() => createInventoryLedgerHttpReader(p.session.http), [p.session.http]);
  const yintaiReader = useMemo(() => createProductFullPageHttpReader(p.session.http, ['barcodes']), [p.session.http]);

  const showSupplier = canViewProductSupplier(scope.identity);
  const [query, setQuery] = useState(() => createInventoryViewQuery(scope, inventoryReader));
  const state = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);

  const totalGeneration = useRef(0);
  const [summary, setSummary] = useState<IndependentTotalState>({ phase: 'idle' });
  const independentTotal = useMemo(() => createIndependentInventoryTotal(scope, inventoryReader, setSummary, error => {
    if (error instanceof HttpQueryError && (error.kind === 'forbidden' || error.kind === 'unauthenticated')) {
      p.session.onAccessFailure(error);
      scope.dispose();
    }
  }), [scope, inventoryReader, p.session]);

  const [draft, setDraft] = useState<InventoryFilter>(() => emptyInventoryFilter());
  const [more, setMore] = useState(false);
  const [pageSize, setPageSize] = useState<InventoryPageSize>(100);
  const [rawSettings, setRawSettings] = useState<InventoryDisplaySettings>(() => readInventoryDisplayPreferences(p.principal.accountId));
  useEffect(() => { setRawSettings(readInventoryDisplayPreferences(p.principal.accountId)); }, [p.principal.accountId]);

  const settings = useMemo(() => effectiveInventoryDisplaySettings(rawSettings, showSupplier), [rawSettings, showSupplier]);
  const updateSettings = (next: InventoryDisplaySettings) => {
    const merged = mergeInventoryDisplaySettingsUpdate(rawSettings, next, showSupplier);
    setRawSettings(merged);
    saveInventoryDisplayPreferences(p.principal.accountId, merged);
  };

  const [foldProducts, setFoldProducts] = useState<ReadonlySet<string>>(() => new Set());
  const [foldColors, setFoldColors] = useState<ReadonlySet<string>>(() => new Set());
  const [scopeModalOpen, setScopeModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [viewedProduct, setViewedProduct] = useState<Selection | null>(null);
  const [fitChoices, setFitChoices] = useState<readonly InventoryCellTarget[] | null>(null);
  const [ledgerTarget, setLedgerTarget] = useState<InventoryCellTarget | null>(null);
  const [outputKind, setOutputKind] = useState<'export' | 'print' | null>(null);
  const [filterNotice, setFilterNotice] = useState<{ tone: 'info' | 'warning'; label: string; text: string } | null>(null);
  const [originalQuery, setOriginalQuery] = useState<{ parameters: InventoryParameters | null } | null>(null);

  const viewportRef = useRef<HTMLDivElement>(null);
  const lastSuccessSig = useRef('');
  const mountedRef = useRef(false);
  const handledContextRef = useRef<Selection | undefined>(undefined);

  const success = state.success;
  const data = success?.data;
  const busy = state.phase === 'loading';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      totalGeneration.current++;
      independentTotal.cancel();
      query.cancel();
      queueMicrotask(() => { if (!mountedRef.current) query.dispose(); });
    };
  }, [query, independentTotal]);

  useEffect(() => {
    if (state.phase === 'error' && state.error instanceof HttpQueryError && (state.error.kind === 'forbidden' || state.error.kind === 'unauthenticated')) {
      p.session.onAccessFailure(state.error);
      scope.dispose();
    }
  }, [state, p.session, scope]);

  const candidates = useInventoryCandidates({
    inventoryReader, http: p.session.http, scope, principal: p.principal, showSupplier, denied: p.session.onAccessFailure,
  });
  const colorCandidates = useInventoryColorCandidates({
    inventoryReader, scope, productIds: draft.products.map(x => x.id), categoryIds: draft.categories.map(x => x.id), denied: p.session.onAccessFailure,
  });
  const [scopeColorCache, setScopeColorCache] = useState<{ signature: string; items: readonly ColorOptionSummary[] } | null>(null);

  const { recent: recentWarehouses, commit: commitRecentWarehouses } = useWarehouseHistory(`nj.erp.inventory.recentWarehouses:${p.principal.accountId}`);

  const handleBatchMatch = useCallback((feedback: BatchPasteFeedback) => {
    if (feedback.overflow) {
      setFilterNotice({ tone: 'warning', label: '批量粘贴', text: `最多选择 ${INVENTORY_MAX_SELECTIONS} 款商品，已保留原选择。` });
    } else if (feedback.skipped > 0) {
      setFilterNotice({ tone: 'info', label: '批量粘贴', text: `批量粘贴已匹配 ${feedback.matched} 款，跳过 ${feedback.skipped} 个未匹配或已停用款号。` });
    } else if (feedback.matched > 0) {
      setFilterNotice({ tone: 'info', label: '批量粘贴', text: `批量粘贴已匹配 ${feedback.matched} 款商品。` });
    } else {
      setFilterNotice({ tone: 'warning', label: '批量粘贴', text: '粘贴的款号未匹配到可用商品。' });
    }
  }, []);

  const productPicker = useInventoryProductPicker({
    inventoryReader, productReader, scope, selected: draft.products, categoryIds: draft.categories.map(c => c.id),
    denied: p.session.onAccessFailure, onBatchMatch: handleBatchMatch,
  });

  const run = useCallback((parameters?: InventoryParameters, refreshTotal = true) => {
    setSettingsOpen(false);
    setFilterNotice(null);
    const targetParams: InventoryParameters = parameters ?? { filter: draft, page: 1, pageSize };
    const input = inventoryParametersWithoutSupplier(targetParams, showSupplier);
    if (!parameters && input.filter.warehouses.length > 0) {
      commitRecentWarehouses({ warehouses: input.filter.warehouses.map(w => w.id) });
    }
    const generation = refreshTotal ? ++totalGeneration.current : totalGeneration.current;
    if (refreshTotal) independentTotal.reset();
    void query.run(input).then(outcome => {
      if (refreshTotal && generation === totalGeneration.current && mountedRef.current && outcome.status === 'success' && outcome.data.allMatchesTotal === undefined) {
        void independentTotal.start(input);
      }
    });
  }, [draft, pageSize, showSupplier, commitRecentWarehouses, independentTotal, query]);

  const latestRef = useRef({ run, success });
  latestRef.current = { run, success };

  useEffect(() => {
    if (!success || !scope.active) return;
    if (!originalQuery) saveLastInventoryQuerySnapshot(p.principal.accountId, snapshotQueryParameters(success.parameters));
    if (!(success.parameters.filter.colors?.length) && success.data.exactTotalProducts <= success.data.products.length) {
      const signature = filterColorsSignature(success.parameters.filter);
      setScopeColorCache({ signature, items: collectPageColorSummaries(success.data.products) });
    }
  }, [success, scope.active, originalQuery, p.principal.accountId]);

  useEffect(() => {
    const ctx = p.initialRoute.productContext;
    if (!ctx?.id || !scope.active || handledContextRef.current === ctx) return;
    handledContextRef.current = ctx;
    const saved = latestRef.current.success?.parameters ?? readLastInventoryQuerySnapshot(p.principal.accountId);
    const previous = saved ? snapshotQueryParameters(inventoryParametersWithoutSupplier(saved, showSupplier)) : null;
    setOriginalQuery({ parameters: previous });
    const nextFilter: InventoryFilter = { ...emptyInventoryFilter(), products: [{ id: ctx.id, label: ctx.label }] };
    const nextPageSize: InventoryPageSize = previous?.pageSize ?? 100;
    setDraft(nextFilter);
    setPageSize(nextPageSize);
    latestRef.current.run({ filter: nextFilter, page: 1, pageSize: nextPageSize }, true);
  }, [p.initialRoute.productContext, scope, p.principal.accountId, showSupplier]);

  useLayoutEffect(() => {
    if (!success) return;
    const sig = JSON.stringify(success.parameters);
    if (sig !== lastSuccessSig.current) {
      lastSuccessSig.current = sig;
      viewportRef.current?.scrollTo({ top: 0, left: 0 });
      setFoldProducts(new Set());
      setFoldColors(new Set());
    }
  }, [success]);

  const returnToOriginal = () => {
    if (!originalQuery || !scope.active) return;
    const prev = originalQuery.parameters;
    setOriginalQuery(null);
    setSettingsOpen(false);
    setScopeModalOpen(false);
    setFilterNotice(null);
    p.onRouteChange({ mode: 'list' });
    if (prev) {
      setDraft(prev.filter);
      setPageSize(prev.pageSize);
      run(prev, true);
    } else {
      totalGeneration.current++;
      independentTotal.reset();
      query.dispose();
      setQuery(createInventoryViewQuery(scope, inventoryReader));
      setDraft(emptyInventoryFilter());
      setPageSize(100);
      saveLastInventoryQuerySnapshot(p.principal.accountId, null);
    }
  };

  const handleReset = () => {
    const fresh = emptyInventoryFilter();
    setDraft(fresh);
    setFilterNotice(null);
    setOriginalQuery(null);
    p.onRouteChange({ mode: 'list' });
    run({ filter: fresh, page: 1, pageSize }, true);
  };

  const toggleSet = (setter: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>, id: string) => {
    setter(old => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  };

  const handleCellClick = (targets: readonly InventoryCellTarget[]) => {
    if (targets.length === 1) setLedgerTarget(targets[0]!);
    else if (targets.length > 1) setFitChoices(targets);
  };

  // V2App's hashchange handler routes registered V2 paths in-app and redirects unregistered ones to legacy /#
  const handleNavigateSource = (route: string) => { window.location.hash = `#${route}`; };

  const updateDimension = (
    key: 'categories' | 'warehouses' | 'suppliers' | 'fits' | 'seasons' | 'colors',
    rawIds: readonly string[],
    allCount: number,
  ) => {
    const normalized = normalizeFilterSelectionIds(rawIds, allCount, INVENTORY_MAX_SELECTIONS);
    if (!normalized.ok) {
      setFilterNotice({ tone: 'warning', label: FILTER_LABELS[key], text: normalized.message });
      return;
    }
    setFilterNotice(null);
    const lookup = key === 'colors' ? colorCandidates.labelMap : candidates.labelByKind[key];
    setDraft(old => {
      const existingMap = new Map((old[key] ?? []).map(x => [x.id, x]));
      return { ...old, [key]: normalized.ids.map(id => existingMap.get(id) ?? { id, label: lookup.get(id) ?? id }) };
    });
  };

  const applyInlineColors = (nextColors: readonly Selection[]) => {
    const baseFilter = success?.parameters.filter ?? draft;
    const nextFilter: InventoryFilter = { ...baseFilter, colors: nextColors };
    setDraft(old => ({ ...old, colors: nextColors }));
    run({ filter: nextFilter, page: 1, pageSize: success?.parameters.pageSize ?? pageSize }, true);
  };

  const dirty = Boolean(
    success && JSON.stringify(normalizeFilterForCompare(draft, showSupplier)) !== JSON.stringify(normalizeFilterForCompare(success.parameters.filter, showSupplier)),
  );
  const total = data?.allMatchesTotal ?? (summary.phase === 'ready' ? summary.total : undefined);

  const paginationSummary = data ? (
    total ? (total.completeness === 'complete' ? `合计：${totalLabel(total)} 件` : `合计：${totalLabel(total)}`)
    : summary.phase === 'error' ? (
      <>合计读取失败，<UiButton type="text" className="inv-v2-total-retry" disabled={busy} onClick={() => success && void independentTotal.start(success.parameters)}>重试</UiButton></>
    ) : summary.phase === 'loading' || busy ? '合计计算中…' : '合计未取得'
  ) : undefined;

  const outputEnabled = p.configuration.routes.inventoryOutput !== false;
  const outputUnavailable = outputEnabled ? undefined : '当前发布模式未开放库存导出和打印。';
  const ledgerQuantity = ledgerTarget && data?.products.find(x => x.id === ledgerTarget.productId)?.colorFits.find(x => x.color.id === ledgerTarget.color.id && x.fit.id === ledgerTarget.fit.id)?.rows.find(x => x.warehouse.id === ledgerTarget.warehouse.id)?.cells[ledgerTarget.size.id];
  const allFolded = Boolean(data && data.products.length > 0 && foldProducts.size === data.products.length);
  const allColorFoldKeys = useMemo(() => (data ? collectAllColorFoldKeys(data.products, settings.fit) : new Set<string>()), [data, settings.fit]);
  const allWarehousesFolded = Boolean(allColorFoldKeys.size > 0 && foldProducts.size === 0 && [...allColorFoldKeys].every(k => foldColors.has(k)));
  const headerColorOptions = useMemo<readonly ColorOptionSummary[]>(() => {
    if (!success) return [];
    const sig = filterColorsSignature(success.parameters.filter);
    const isMultiPage = success.data.exactTotalProducts > success.data.products.length;
    const hasExactScopeCache = scopeColorCache?.signature === sig && scopeColorCache.items.length > 0;
    if (hasExactScopeCache) return scopeColorCache.items;

    const pageItems = collectPageColorSummaries(success.data.products).map(item =>
      isMultiPage ? { id: item.id, label: item.label } : item,
    );
    const sameProdCat =
      JSON.stringify(success.parameters.filter.products.map(x => x.id)) === JSON.stringify(draft.products.map(x => x.id))
      && JSON.stringify(success.parameters.filter.categories.map(x => x.id)) === JSON.stringify(draft.categories.map(x => x.id));
    if (sameProdCat && (isMultiPage || (success.parameters.filter.colors?.length ?? 0) > 0 || pageItems.length === 0)) {
      const merged = new Map<string, ColorOptionSummary>(pageItems.map(item => [item.id, item]));
      for (const c of colorCandidates.choices) if (!merged.has(c.value)) merged.set(c.value, { id: c.value, label: c.label });
      return [...merged.values()];
    }
    return pageItems;
  }, [success, scopeColorCache, colorCandidates.choices, draft.products, draft.categories]);
  const appliedColors = success?.parameters.filter.colors ?? [];

  const primaryFields: UiFilterBarField[] = [
    {
      key: 'products', label: '商品', active: draft.products.length > 0,
      render: id => (
        <UiProductPicker
          id={id} mode="multiple" products={productPicker.products} searchPage={productPicker.searchPage}
          resolveBatchCodes={productPicker.resolveBatchCodes} readDetail={productPicker.readDetail}
          historyKey={`nj.erp.inventory.recentProducts:${p.principal.accountId}`}
          placeholder="款号 / 名称 / 货号（支持粘贴多款号）" value={draft.products.map(item => item.id)}
          onChange={ids => {
            setDraft(old => {
              const existingMap = new Map(old.products.map(x => [x.id, x]));
              const selected = ids.map(prodId => existingMap.get(prodId) ?? { id: prodId, label: productPicker.cacheRef.current.get(prodId)?.styleCode ?? prodId });
              return { ...old, products: selected };
            });
          }}
        />
      ),
    },
    {
      key: 'categories', label: '商品分类', active: draft.categories.length > 0,
      render: id => (
        <UiFilterSelect
          id={id} label="商品分类" choices={candidates.categoryChoices} value={draft.categories.map(c => c.id)}
          placeholder="全部分类" allLabel="全部分类" searchPlaceholder="搜索商品分类" metaTone="muted"
          onChange={ids => updateDimension('categories', ids, candidates.categoryChoices.length)}
        />
      ),
    },
    {
      key: 'warehouses', label: '仓库', active: draft.warehouses.length > 0,
      render: id => (
        <UiWarehousePicker
          {...candidates.warehouseOptions} id={id} label="仓库" valueKey="id" placeholder="全部仓库"
          {...(recentWarehouses.warehouses ? { recentIds: recentWarehouses.warehouses } : {})}
          value={draft.warehouses.map(w => w.id)}
          onChange={ids => updateDimension('warehouses', ids, candidates.warehouseOptions.warehouses.length)}
        />
      ),
    },
  ];

  const advancedFields: UiFilterBarField[] = [
    {
      key: 'colors', label: '颜色', active: (draft.colors?.length ?? 0) > 0,
      render: id => (
        <UiFilterSelect
          id={id} label="颜色" choices={colorCandidates.choices} value={(draft.colors ?? []).map(c => c.id)}
          placeholder="全部颜色" allLabel="全部颜色" searchPlaceholder="搜索颜色名称"
          onChange={ids => updateDimension('colors', ids, colorCandidates.choices.length)}
        />
      ),
    },
    ...(showSupplier ? [{
      key: 'suppliers', label: '供应商', active: draft.suppliers.length > 0,
      render: (id: string) => (
        <UiFilterSelect
          id={id} label="供应商" choices={candidates.supplierChoices} value={draft.suppliers.map(s => s.id)}
          placeholder="全部供应商" allLabel="全部供应商" searchPlaceholder="搜索供应商"
          onChange={ids => updateDimension('suppliers', ids, candidates.supplierChoices.length)}
        />
      ),
    } satisfies UiFilterBarField] : []),
    {
      key: 'fits', label: '版型', active: draft.fits.length > 0,
      render: id => (
        <UiFilterSelect
          id={id} label="版型" choices={candidates.fitChoices} value={draft.fits.map(f => f.id)}
          placeholder="全部版型" allLabel="全部版型" searchPlaceholder="搜索版型"
          onChange={ids => updateDimension('fits', ids, candidates.fitChoices.length)}
        />
      ),
    },
    {
      key: 'seasons', label: '季节', active: draft.seasons.length > 0,
      render: id => (
        <UiFilterSelect
          id={id} label="季节" choices={candidates.seasonChoices} value={draft.seasons.map(s => s.id)}
          placeholder="全部季节" allLabel="全部季节" searchPlaceholder="搜索季节"
          onChange={ids => updateDimension('seasons', ids, candidates.seasonChoices.length)}
        />
      ),
    },
  ];

  const settingsContent = (
    <div className="inv-v2-settings-pop" role="dialog" aria-label="显示设置">
      <div className="inv-v2-settings-section">
        <div className="inv-v2-settings-title">商品辅助字段</div>
        <div className="inv-v2-settings-grid">
          {([['category', '商品分类'], ['supplier', '供应商'], ['fit', '版型'], ['sizeGroup', '尺码组'], ['season', '季节']] as const)
            .filter(([key]) => showSupplier || key !== 'supplier')
            .map(([key, label]) => (
              <UiCheckbox key={key} checked={settings[key]} onChange={checked => {
                updateSettings({ ...settings, [key]: checked });
                if (key === 'fit') { setFoldColors(new Set()); if (success) run(success.parameters, false); }
              }}>{label}</UiCheckbox>
            ))}
        </div>
      </div>
      <div className="inv-v2-settings-section">
        <div className="inv-v2-settings-title">汇总显示</div>
        <div className="inv-v2-settings-grid inv-v2-settings-grid--single">
          {([['subtotal', '颜色小计'], ['total', '商品合计'], ['sizeDescription', '显示尺码组说明']] as const).map(([key, label]) => (
            <UiCheckbox key={key} checked={settings[key]} onChange={checked => updateSettings({ ...settings, [key]: checked })}>{label}</UiCheckbox>
          ))}
        </div>
      </div>
      <div className="inv-v2-settings-foot">
        <UiButton type="text" onClick={() => {
          const fitChanged = settings.fit !== defaultDisplaySettings.fit;
          updateSettings(defaultDisplaySettings);
          if (fitChanged) { setFoldColors(new Set()); if (success) run(success.parameters, false); }
        }}>恢复默认</UiButton>
        <UiButton type="text" onClick={() => setSettingsOpen(false)}>关闭</UiButton>
      </div>
    </div>
  );

  if (state.phase === 'disposed' || !scope.active) return null;

  return (
    <UiListPage>
      <UiPageHeader
        title="库存状况表"
        actions={
          <>
            {originalQuery ? <UiButton onClick={returnToOriginal}>返回原查询</UiButton> : null}
            <UiButton disabled={!outputEnabled || !data || busy} {...(outputUnavailable ? { title: outputUnavailable } : {})} onClick={() => { if (outputEnabled) setOutputKind('export'); }}>导出</UiButton>
            <UiButton disabled={!success || busy} onClick={() => success && run(success.parameters, true)}>刷新</UiButton>
            <UiButton disabled={!outputEnabled || !data || busy} {...(outputUnavailable ? { title: outputUnavailable } : {})} onClick={() => { if (outputEnabled) setOutputKind('print'); }}>打印</UiButton>
          </>
        }
      />

      <UiFilterRegion aria-label="库存状况表筛选">
        <UiFilterBar
          className="inv-v2-filter-bar" expanded={more} onExpandedChange={setMore}
          onQuery={() => run(undefined, true)} onReset={handleReset}
          {...(dirty ? { actionHint: '条件已修改，点击「查询」更新结果。' } : {})}
          fields={primaryFields} advancedFields={advancedFields}
        />
        {candidates.error ? (
          <div className="inv-v2-alert-wrap">
            <UiAlertBar tone="warning" label="筛选项" actions={<UiCellLink onClick={candidates.retry}>重试加载</UiCellLink>}>
              部分筛选候选加载失败，请重试后使用。
            </UiAlertBar>
          </div>
        ) : null}
        {filterNotice ? (
          <div className="inv-v2-alert-wrap">
            <UiAlertBar tone={filterNotice.tone} label={filterNotice.label} onClose={() => setFilterNotice(null)}>{filterNotice.text}</UiAlertBar>
          </div>
        ) : null}
        {state.phase === 'error' ? (
          <div className="inv-v2-alert-wrap">
            <UiAlertBar tone="danger" label="查询失败" actions={state.request ? <UiCellLink onClick={() => state.request && run(state.request.parameters, true)}>重试</UiCellLink> : undefined}>
              库存读取失败，请重试。{data ? ' 仍显示上一次查询结果。' : ''}
            </UiAlertBar>
          </div>
        ) : null}
      </UiFilterRegion>

      <div className="inv-v2-toolbar">
        <div className="inv-v2-stats">
          {data ? (
            <>
              <span className="inv-v2-stats-label">{busy ? '正在查询' : '查询结果'}</span>
              <span>
                {busy ? '正在更新库存结果…' : (
                  <>
                    <strong>{data.exactTotalProducts.toLocaleString('zh-CN')}</strong> 款商品 · <strong>{data.warehouseLabels.length}</strong> 个仓库 · 库存{' '}
                    {total ? <strong>{totalLabel(total)}</strong> : summary.phase === 'error' ? (
                      <><span role="status">合计读取失败</span> <UiCellLink onClick={() => success && void independentTotal.start(success.parameters)}>重试合计</UiCellLink></>
                    ) : <span role="status">{summary.phase === 'loading' ? '合计计算中…' : '合计未取得'}</span>}
                  </>
                )}
              </span>
              {!busy ? <UiCellLink onClick={() => setScopeModalOpen(true)} title="看看这次用了哪些条件">查看条件</UiCellLink> : null}
              {!busy && appliedColors.length > 0 ? (
                <span className="inv-v2-active-color-pill">
                  <span>颜色：{appliedColors.map(c => c.label).join('、')}</span>
                  <button type="button" aria-label="清空颜色筛选" title="恢复全部颜色" onClick={() => applyInlineColors([])}>×</button>
                </span>
              ) : null}
            </>
          ) : <span>设置筛选条件后点击「查询」查看实时库存矩阵</span>}
        </div>
        <div className="inv-v2-toolbar-actions">
          {data && !busy && allColorFoldKeys.size > 0 ? (
            <UiButton
              className="inv-v2-toolbar-btn"
              onClick={() => {
                if (allWarehousesFolded) {
                  setFoldColors(new Set());
                } else {
                  setFoldProducts(new Set());
                  setFoldColors(new Set(allColorFoldKeys));
                }
              }}
            >
              {allWarehousesFolded ? '展开仓库' : '折叠仓库'}
            </UiButton>
          ) : null}
          {data && !busy && data.products.length > 0 ? (
            <UiButton className="inv-v2-toolbar-btn" onClick={() => setFoldProducts(old => (old.size === data.products.length ? new Set() : new Set(data.products.map(x => x.id))))}>
              {allFolded ? '全部展开' : '全部折叠'}
            </UiButton>
          ) : null}
          <Popover trigger="click" position="br" className="nj-popup" popupVisible={settingsOpen} onVisibleChange={setSettingsOpen} content={settingsContent}>
            <span><UiButton className="inv-v2-toolbar-btn">显示设置</UiButton></span>
          </Popover>
        </div>
      </div>

      <div ref={viewportRef} className="inv-v2-matrix-surface" role="region" aria-label="库存矩阵，可横向及纵向滚动" aria-busy={busy} tabIndex={0}>
        {busy ? <InventoryMatrixSkeleton label="正在查询库存…" />
        : data ? (
          data.products.length > 0 ? (
            <InventoryMatrixV2
              visible={!busy} data={data} settings={settings} viewport={viewportRef}
              foldProducts={foldProducts} foldColors={foldColors} activeProductId={viewedProduct?.id ?? null}
              colorOptions={headerColorOptions} activeColors={appliedColors} onApplyColors={applyInlineColors}
              toggleProduct={id => toggleSet(setFoldProducts, id)} toggleColor={id => toggleSet(setFoldColors, id)}
              onCell={handleCellClick} onProduct={prod => setViewedProduct(prod)}
            />
          ) : <UiEmpty message="暂无符合条件的库存，调整筛选条件后重新查询。" actions={<UiButton onClick={handleReset}>重置筛选</UiButton>} />
        ) : state.phase !== 'error' ? (
          <UiEmpty message="设置筛选条件后，点击「查询」查看库存。" actions={<UiButton type="primary" onClick={() => run(undefined, true)}>查询全部库存</UiButton>} />
        ) : null}
      </div>

      <UiPagination
        total={data?.exactTotalProducts ?? 0} current={data?.page ?? 1} pageSize={data?.pageSize ?? pageSize}
        pageSizes={[100, 200, 500]} unit="款" pageSizeAriaLabel="每页商品数量"
        totalLabel={data ? `共 ${data.exactTotalProducts.toLocaleString('zh-CN')} 款` : '等待查询'}
        summary={paginationSummary}
        onPageChange={nextPage => { if (success) run({ ...success.parameters, page: nextPage }, false); }}
        onPageSizeChange={nextSize => { const cast = nextSize as InventoryPageSize; setPageSize(cast); if (success) run({ ...success.parameters, page: 1, pageSize: cast }, false); }}
      />

      <UiModal visible={scopeModalOpen && Boolean(data && success)} title="这次的查询条件" width={480} onCancel={() => setScopeModalOpen(false)} footer={<UiButton type="primary" onClick={() => setScopeModalOpen(false)}>知道了</UiButton>}>
        {data && success ? (
          <>
            <ul className="inv-v2-scope-list">
              {(Object.keys(FILTER_LABELS) as (keyof InventoryFilter)[]).filter(key => showSupplier || key !== 'suppliers').map(key => (
                <li key={key}><strong>{FILTER_LABELS[key]}</strong><span>{formatScopeSummary(success.parameters.filter, key, data.warehouseLabels)}</span></li>
              ))}
            </ul>
            <p className="inv-v2-scope-tip">翻页或切换每页条数不会改这些条件。</p>
          </>
        ) : null}
      </UiModal>

      <UiModal visible={fitChoices !== null} title="看哪个版型的库存流水？" width={400} onCancel={() => setFitChoices(null)} footer={<UiButton onClick={() => setFitChoices(null)}>关闭</UiButton>}>
        <div className="inv-v2-fit-choices">
          {fitChoices?.map(target => (
            <UiButton key={target.skuId} className="inv-v2-fit-choice" onClick={() => { setFitChoices(null); setLedgerTarget(target); }}>
              {target.fit.label} · {target.productLabel}
            </UiButton>
          ))}
        </div>
      </UiModal>

      <InventoryProductDrawerV2 product={viewedProduct} productReader={productReader} scope={scope} denied={p.session.onAccessFailure} onClose={() => setViewedProduct(null)} />

      {ledgerTarget && ledgerQuantity ? (
        <InventoryLedgerDrawerV2
          key={`${ledgerTarget.skuId}|${ledgerTarget.warehouse.id}`} target={ledgerTarget}
          quantity={ledgerQuantity.state === 'known' ? ledgerQuantity.quantity : null}
          scope={scope} http={p.session.http} reader={ledgerReader} routes={p.configuration.routes}
          onAccessFailure={p.session.onAccessFailure} onNavigateSource={handleNavigateSource} onClose={() => setLedgerTarget(null)}
        />
      ) : null}

      {outputEnabled && outputKind && success ? (
        <InventoryOutputModalsV2
          kind={outputKind} scope={scope} reader={outputReader} yintaiReader={yintaiReader}
          filter={inventoryFilterWithoutSupplier(success.parameters.filter, showSupplier)}
          settings={settings} onAccessFailure={p.session.onAccessFailure} onClose={() => setOutputKind(null)}
        />
      ) : null}
    </UiListPage>
  );
}
