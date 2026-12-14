import './inventory.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Radio, Tag, Trigger } from '@arco-design/web-react';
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
import { createInventoryViewQuery, formatQuantity, totalLabel } from '../../../inventory/model.ts';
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
  UiDescriptions,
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
  type UiFilterChoice,
} from '../../ui/index.ts';
import { useInventoryCandidates, useInventoryColorCandidates, useInventoryProductPicker, type BatchPasteFeedback } from './adapters.ts';
import { InventoryCategorySelectV2 } from './InventoryCategorySelectV2.tsx';
import { InventoryLedgerDrawerV2 } from './InventoryLedgerDrawerV2.tsx';
import { InventoryMatrixSkeleton, InventoryMatrixV2 } from './InventoryMatrixV2.tsx';
import { InventoryOutputModalsV2 } from './InventoryOutputModalsV2.tsx';
import { InventoryProductDrawerV2 } from './InventoryProductDrawerV2.tsx';
import {
  buildCategoryTree,
  collectAllColorFoldKeys,
  collectPageColorSummaries,
  effectiveInventoryDisplaySettings,
  filterColorsSignature,
  INVENTORY_POPUP_ALIGN,
  mergeInventoryDisplaySettingsUpdate,
  normalizeFilterSelectionIds,
  readInventoryDisplayPreferences,
  readLastInventoryQuerySnapshot,
  resolveInventoryViewLevel,
  saveInventoryDisplayPreferences,
  saveLastInventoryQuerySnapshot,
  type ColorOptionSummary,
  type InventoryRouteState,
  type InventoryViewLevel,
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

  const settingsTriggerRef = useRef<HTMLSpanElement>(null);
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
  const appliedProductIds = useMemo(() => success?.parameters.filter.products.map(x => x.id) ?? [], [success]);
  const appliedCategoryIds = useMemo(() => success?.parameters.filter.categories.map(x => x.id) ?? [], [success]);
  const colorCandidates = useInventoryColorCandidates({
    inventoryReader, scope, productIds: appliedProductIds, categoryIds: appliedCategoryIds, denied: p.session.onAccessFailure,
  });
  const [scopeColorCache, setScopeColorCache] = useState<{ signature: string; items: readonly ColorOptionSummary[] } | null>(null);

  const { recent: recentWarehouses, commit: commitRecentWarehouses } = useWarehouseHistory(`nj.erp.inventory.recentWarehouses:${p.principal.accountId}`);

  const handleBatchMatch = useCallback((feedback: BatchPasteFeedback) => {
    if (feedback.overflow) {
      setFilterNotice({ tone: 'warning', label: '批量粘贴', text: `最多选择 ${INVENTORY_MAX_SELECTIONS} 款商品，已保留原选择。` });
    } else {
      setFilterNotice(null);
    }
  }, []);

  const productPicker = useInventoryProductPicker({
    inventoryReader, productReader, scope, selected: draft.products, categoryIds: draft.categories.map(c => c.id),
    denied: p.session.onAccessFailure, onBatchMatch: handleBatchMatch,
  });

  const run = useCallback((parameters?: InventoryParameters, refreshTotal = true) => {
    setSettingsOpen(false);
    setFilterNotice(null);
    const rawParams: InventoryParameters = parameters ?? { filter: draft, page: 1, pageSize };
    const productChanged =
      !parameters
      && Boolean(success)
      && JSON.stringify(rawParams.filter.products.map(x => x.id)) !== JSON.stringify(success?.parameters.filter.products.map(x => x.id));
    const cleanedFilter: InventoryFilter =
      rawParams.filter.products.length === 0 || productChanged
        ? { ...rawParams.filter, colors: [] }
        : rawParams.filter;
    if (!parameters && (rawParams.filter.products.length === 0 || productChanged) && (draft.colors?.length ?? 0) > 0) {
      setDraft(old => ({ ...old, colors: [] }));
    }
    const targetParams: InventoryParameters = { ...rawParams, filter: cleanedFilter };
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
  }, [draft, pageSize, showSupplier, success, commitRecentWarehouses, independentTotal, query]);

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

  const clearAppliedDimension = (key: keyof InventoryFilter) => {
    const baseFilter = success?.parameters.filter ?? draft;
    const clearColors = key === 'products' ? { colors: [] as readonly Selection[] } : {};
    const nextFilter: InventoryFilter = { ...baseFilter, [key]: [], ...clearColors };
    setDraft(old => ({ ...old, [key]: [], ...clearColors }));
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
  const allColorFoldKeys = useMemo(() => (data ? collectAllColorFoldKeys(data.products, settings.fit) : new Set<string>()), [data, settings.fit]);
  const viewLevel = resolveInventoryViewLevel({
    productCount: data?.products.length ?? 0,
    foldProductsCount: foldProducts.size,
    foldColors,
    allColorFoldKeys,
  });
  const applyViewLevel = (level: InventoryViewLevel) => {
    if (!data) return;
    if (level === 'warehouse') {
      setFoldProducts(new Set());
      setFoldColors(new Set());
    } else if (level === 'color') {
      setFoldProducts(new Set());
      setFoldColors(new Set(allColorFoldKeys));
    } else {
      setFoldProducts(new Set(data.products.map(x => x.id)));
    }
  };
  const categoryTree = useMemo(() => buildCategoryTree(candidates.categories), [candidates.categories]);
  const appliedColors = success?.parameters.filter.colors ?? [];
  const productColorChoices = useMemo<readonly UiFilterChoice[]>(() => {
    if (!success || success.parameters.filter.products.length === 0) return [];
    const sig = filterColorsSignature(success.parameters.filter);
    const isMultiPage = success.data.exactTotalProducts > success.data.products.length;
    const hasExactScopeCache = scopeColorCache?.signature === sig && scopeColorCache.items.length > 0;
    const summaries: readonly ColorOptionSummary[] = hasExactScopeCache
      ? scopeColorCache.items
      : (() => {
          const pageItems = collectPageColorSummaries(success.data.products).map(item =>
            isMultiPage ? { id: item.id, label: item.label } : item,
          );
          const merged = new Map<string, ColorOptionSummary>(pageItems.map(item => [item.id, item]));
          for (const c of colorCandidates.choices) if (!merged.has(c.value)) merged.set(c.value, { id: c.value, label: c.label });
          for (const sel of appliedColors) if (!merged.has(sel.id)) merged.set(sel.id, { id: sel.id, label: sel.label });
          return [...merged.values()];
        })();
    return summaries.map(opt => ({
      value: opt.id,
      label: opt.label,
      search: opt.label,
      ...(opt.knownQuantity !== undefined ? { meta: `${formatQuantity(opt.knownQuantity)} 件` } : {}),
    }));
  }, [success, scopeColorCache, colorCandidates.choices, appliedColors]);
  const showProductColorSelect = Boolean(
    success && !busy && success.parameters.filter.products.length > 0 && (productColorChoices.length > 1 || appliedColors.length > 0),
  );
  const activeChips = useMemo(() => {
    if (!success) return [];
    const f = success.parameters.filter;
    const defs: readonly [keyof InventoryFilter, string, string][] = [
      ['products', '商品', '款'],
      ['categories', '分类', '项'],
      ['warehouses', '仓库', '仓'],
      ...(!showProductColorSelect ? [['colors', '颜色', '色'] as [keyof InventoryFilter, string, string]] : []),
      ...(showSupplier ? [['suppliers', '供应商', '家'] as [keyof InventoryFilter, string, string]] : []),
      ['fits', '版型', '项'],
      ['seasons', '季节', '季'],
    ];
    return defs.flatMap(([key, label, unit]) => {
      const items = f[key] ?? [];
      if (!items.length) return [];
      const summaryText = items.length === 1
        ? items[0]!.label
        : key === 'colors' && items.length === 2
          ? items.map(x => x.label).join('、')
          : `${items[0]!.label} 等 ${items.length} ${unit}`;
      return [{ key, label, summaryText, count: items.length, fullText: items.map(x => x.label).join('、') }];
    });
  }, [success, showSupplier, showProductColorSelect]);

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
              return { ...old, products: selected, ...(selected.length === 0 ? { colors: [] } : {}) };
            });
          }}
        />
      ),
    },
    {
      key: 'categories', label: '商品分类', active: draft.categories.length > 0,
      render: id => (
        <InventoryCategorySelectV2
          id={id}
          tree={categoryTree}
          value={draft.categories.map(c => c.id)}
          placeholder="全部分类"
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

  const settingsPanel = (
    <div
      className="nj-select-panel inv-v2-settings-panel"
      role="dialog"
      aria-label="显示设置"
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          setSettingsOpen(false);
          settingsTriggerRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
        }
      }}
    >
      <div className="nj-select-heading">
        <span>显示设置</span>
        <Button
          type="text"
          size="mini"
          onClick={() => {
            const fitChanged = settings.fit !== defaultDisplaySettings.fit;
            updateSettings(defaultDisplaySettings);
            if (fitChanged) { setFoldColors(new Set()); if (success) run(success.parameters, false); }
          }}
        >
          恢复默认
        </Button>
      </div>
      <div className="nj-select-menu inv-v2-settings-body">
        <div className="inv-v2-settings-group">
          <div className="inv-v2-settings-title">商品辅助字段</div>
          <div className="inv-v2-settings-grid">
            {([['category', '商品分类'], ['supplier', '供应商'], ['fit', '版型'], ['sizeGroup', '尺码组'], ['season', '季节']] as const)
              .filter(([key]) => showSupplier || key !== 'supplier')
              .map(([key, label]) => (
                <div key={key} className={`inv-v2-option-row${settings[key] ? ' is-selected' : ''}`}>
                  <UiCheckbox checked={settings[key]} onChange={checked => {
                    updateSettings({ ...settings, [key]: checked });
                    if (key === 'fit') { setFoldColors(new Set()); if (success) run(success.parameters, false); }
                  }}>{label}</UiCheckbox>
                </div>
              ))}
          </div>
        </div>
        <div className="inv-v2-settings-group">
          <div className="inv-v2-settings-title">汇总显示</div>
          <div className="inv-v2-settings-list">
            {([['subtotal', '颜色小计'], ['total', '商品合计'], ['sizeDescription', '显示尺码组说明']] as const).map(([key, label]) => (
              <div key={key} className={`inv-v2-option-row${settings[key] ? ' is-selected' : ''}`}>
                <UiCheckbox checked={settings[key]} onChange={checked => updateSettings({ ...settings, [key]: checked })}>{label}</UiCheckbox>
              </div>
            ))}
          </div>
        </div>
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
        <div className="inv-v2-active-chips">
          {busy ? (
            <span className="inv-v2-toolbar-hint">正在更新库存…</span>
          ) : (
            <>
              {showProductColorSelect ? (
                <div className="inv-v2-inline-color-wrap">
                  <UiFilterSelect
                    label="颜色"
                    choices={productColorChoices}
                    value={appliedColors.map(c => c.id)}
                    placeholder="筛选当前货品颜色"
                    allLabel="全部颜色"
                    searchPlaceholder="搜索颜色名称"
                    metaTone="muted"
                    onChange={rawIds => {
                      const normalized = normalizeFilterSelectionIds(rawIds, productColorChoices.length, INVENTORY_MAX_SELECTIONS);
                      if (!normalized.ok) {
                        setFilterNotice({ tone: 'warning', label: '颜色', text: normalized.message });
                        return;
                      }
                      const labelLookup = new Map(productColorChoices.map(c => [c.value, c.label]));
                      const existingLookup = new Map(appliedColors.map(c => [c.id, c.label]));
                      applyInlineColors(normalized.ids.map(id => ({ id, label: labelLookup.get(id) ?? existingLookup.get(id) ?? id })));
                    }}
                  />
                </div>
              ) : null}
              {activeChips.slice(0, 4).map(chip => (
                <Tag
                  key={chip.key}
                  closable
                  size="small"
                  className="inv-v2-filter-tag"
                  title={`${chip.label}：${chip.fullText}`}
                  onClose={() => clearAppliedDimension(chip.key)}
                >
                  {chip.label}：{chip.summaryText}
                </Tag>
              ))}
              {activeChips.length > 4 || activeChips.some(c => c.count > 1) ? (
                <UiCellLink onClick={() => setScopeModalOpen(true)}>全部条件</UiCellLink>
              ) : null}
            </>
          )}
        </div>
        <div className="inv-v2-toolbar-actions">
          {data && !busy && data.products.length > 0 ? (
            <Radio.Group
              name="inv-v2-view-level"
              type="button"
              size="small"
              className="inv-v2-view-radio"
              aria-label="展开层级"
              value={viewLevel ?? ''}
              onChange={val => applyViewLevel(val as InventoryViewLevel)}
            >
              <Radio value="warehouse">按仓库</Radio>
              <Radio value="color">按颜色</Radio>
              <Radio value="product">按商品</Radio>
            </Radio.Group>
          ) : null}
          <Trigger
            trigger="click"
            position="br"
            className="nj-popup"
            classNames="nj-instant"
            duration={0}
            popupAlign={INVENTORY_POPUP_ALIGN}
            escToClose
            popupVisible={settingsOpen}
            onVisibleChange={setSettingsOpen}
            popup={() => settingsPanel}
          >
            <span ref={settingsTriggerRef}><UiButton className="inv-v2-toolbar-btn">显示设置</UiButton></span>
          </Trigger>
        </div>
      </div>

      <div ref={viewportRef} className="inv-v2-matrix-surface" role="region" aria-label="库存矩阵，可横向及纵向滚动" aria-busy={busy} tabIndex={0}>
        {busy ? <InventoryMatrixSkeleton label="正在查询库存…" />
        : data ? (
          data.products.length > 0 ? (
            <InventoryMatrixV2
              visible={!busy} data={data} settings={settings} viewport={viewportRef}
              foldProducts={foldProducts} foldColors={foldColors} activeProductId={viewedProduct?.id ?? null}
              toggleProduct={id => toggleSet(setFoldProducts, id)} toggleColor={id => toggleSet(setFoldColors, id)}
              onCell={handleCellClick} onProduct={prod => setViewedProduct(prod)}
            />
          ) : <UiEmpty message="暂无符合条件的库存，调整筛选条件后重新查询。" actions={<UiButton onClick={handleReset}>重置筛选</UiButton>} />
        ) : state.phase !== 'error' ? (
          <UiEmpty message="设置筛选条件后，点击「查询」查看库存。" />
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
            <UiDescriptions
              column={1}
              size="small"
              data={(Object.keys(FILTER_LABELS) as (keyof InventoryFilter)[])
                .filter(key => (showSupplier || key !== 'suppliers') && (key !== 'colors' || success.parameters.filter.products.length > 0 || (success.parameters.filter.colors?.length ?? 0) > 0))
                .map(key => ({
                  label: FILTER_LABELS[key],
                  value: formatScopeSummary(success.parameters.filter, key, data.warehouseLabels),
                }))}
            />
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
