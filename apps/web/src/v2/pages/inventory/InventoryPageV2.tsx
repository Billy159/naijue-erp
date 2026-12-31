import { useReactivation } from '../../app/use-reactivation.ts';
import './inventory.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Radio, Trigger } from '@arco-design/web-react';
import { INVENTORY_MAX_SELECTIONS } from '../../../../../../packages/application/src/inventory-query-validation.ts';
import {
  defaultDisplaySettings, emptyInventoryFilter, type InventoryCellTarget, type InventoryDisplaySettings,
  type InventoryFilter, type InventoryPageSize, type InventoryParameters, type Selection,
} from '../../../inventory/contracts.ts';
import { createIndependentInventoryTotal, type IndependentTotalState } from '../../../inventory/independent-total.ts';
import { createInventoryLedgerHttpReader } from '../../../inventory/ledger-http-reader.ts';
import { createInventoryViewQuery, totalLabel } from '../../../inventory/model.ts';
import { createInventoryOutputReader } from '../../../inventory/output-adapter.ts';
import { InventoryOutputTooLargeError } from '../../../inventory/output-budget.ts';
import { snapshotQueryParameters } from '../../../loading/query-parameters.ts';
import { createProductFullPageHttpReader } from '../../../products/product-page-http-reader.ts';
import { canViewProductSupplier, canViewProductYear, inventoryFilterWithoutRestricted, inventoryParametersWithoutRestricted } from '../../../products/product-supplier-visibility.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { createInventoryHttpReader } from '../../../transport/inventory-http-reader.ts';
import { createProductHttpReader } from '../../../transport/product-http-reader.ts';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import {
  UiActionMenu, UiAlertBar, UiButton, UiCellLink, UiCheckbox, UiEmpty, UiFilterBar, UiFilterRegion, UiFilterSelect,
  UiListPage, UiModal, UiPageHeader, UiPagination, UiProductPicker, UiWarehousePicker, type UiFilterBarField,
} from '../../ui/index.ts';
import { useInventoryCandidates, useInventoryColorCandidates, useInventoryProductPicker, type BatchPasteFeedback } from './adapters.ts';
import { InventoryCategorySelectV2 } from './InventoryCategorySelectV2.tsx';
import { InventoryLedgerDrawerV2 } from './InventoryLedgerDrawerV2.tsx';
import { InventoryMatrixSkeleton, InventoryMatrixV2 } from './InventoryMatrixV2.tsx';
import { downloadInventoryWorkbook, InventoryOutputModalsV2, type InventoryExportTemplate } from './InventoryOutputModalsV2.tsx';
import { InventoryProductDrawerV2 } from './InventoryProductDrawerV2.tsx';
import {
  collectAllColorFoldKeys, collectPageColorSummaries, effectiveInventoryDisplaySettings, filterColorsSignature,
  INVENTORY_POPUP_ALIGN, isAllCategoryTreeSelected, mergeInventoryDisplaySettingsUpdate, normalizeFilterSelectionIds,
  readInventoryDisplayPreferences, readLastInventoryQuerySnapshot, resolveInventoryViewLevel,
  saveInventoryDisplayPreferences, saveLastInventoryQuerySnapshot, type ColorOptionSummary, type InventoryRouteState,
  type InventoryViewLevel,
} from './preferences.ts';

const FILTER_LABELS: Readonly<Record<keyof InventoryFilter, string>> = {
  products: '商品', categories: '商品分类', warehouses: '仓库', suppliers: '供应商', fits: '版型', years: '年份', seasons: '季节', colors: '颜色',
};

const normalizeFilterForCompare = (filter: InventoryFilter, showSupplier: boolean, showYear: boolean) => {
  const clean = inventoryFilterWithoutRestricted(filter, showSupplier, showYear);
  return { ...clean, years: clean.years ?? [], colors: clean.colors ?? [] };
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
  const showYear = canViewProductYear(scope.identity);
  const [query, setQuery] = useState(() => createInventoryViewQuery(scope, inventoryReader));
  const state = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);

  const totalFilter = useRef('');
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [viewedProduct, setViewedProduct] = useState<Selection | null>(null);
  const [fitChoices, setFitChoices] = useState<readonly InventoryCellTarget[] | null>(null);
  const [ledgerTarget, setLedgerTarget] = useState<InventoryCellTarget | null>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [exporting, setExporting] = useState<InventoryExportTemplate | null>(null);
  const [exportError, setExportError] = useState<{ template: InventoryExportTemplate; message: string } | null>(null);
  const [filterNotice, setFilterNotice] = useState<{ tone: 'info' | 'warning'; label: string; text: string } | null>(null);
  const [originalQuery, setOriginalQuery] = useState<{ parameters: InventoryParameters | null } | null>(null);

  const settingsTriggerRef = useRef<HTMLSpanElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const overlayReturnRef = useRef<{ trigger: HTMLElement | null; scrollTop: number; scrollLeft: number } | null>(null);
  const exportCtrlRef = useRef<AbortController | null>(null);
  const exportGenRef = useRef(0);
  const lastSuccessSig = useRef('');
  const mountedRef = useRef(false);
  const handledContextRef = useRef<Selection | undefined>(undefined);

  const success = state.success;
  const data = success?.data;
  const busy = state.phase === 'loading';
  const replacingPage = busy && (!success || JSON.stringify(state.request?.parameters) !== JSON.stringify(success.parameters));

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

  useEffect(() => () => {
    exportGenRef.current++;
    exportCtrlRef.current?.abort();
    exportCtrlRef.current = null;
  }, []);

  useEffect(() => {
    if (state.phase === 'error' && state.error instanceof HttpQueryError && (state.error.kind === 'forbidden' || state.error.kind === 'unauthenticated')) {
      p.session.onAccessFailure(state.error);
      scope.dispose();
    }
  }, [state, p.session, scope]);

  const draftCategoryIds = useMemo(() => draft.categories.map(c => c.id), [draft.categories]);
  const candidates = useInventoryCandidates({
    inventoryReader, http: p.session.http, scope, principal: p.principal, showSupplier, showYear,
    categoryIds: draftCategoryIds, selectedSuppliers: draft.suppliers,
    denied: p.session.onAccessFailure,
  });
  const appliedProductIds = useMemo(() => success?.parameters.filter.products.map(x => x.id) ?? [], [success]);
  const appliedCategoryIds = useMemo(() => success?.parameters.filter.categories.map(x => x.id) ?? [], [success]);
  const colorCandidates = useInventoryColorCandidates({
    inventoryReader, scope, productIds: appliedProductIds, categoryIds: appliedCategoryIds, denied: p.session.onAccessFailure,
  });
  const [scopeColorCache, setScopeColorCache] = useState<{ signature: string; items: readonly ColorOptionSummary[] } | null>(null);

  const { categoryTree } = candidates;

  const normalizeFilterForQuery = useCallback((filter: InventoryFilter): InventoryFilter => {
    const collapseByIds = (items: readonly Selection[], allIds: ReadonlySet<string>) => {
      if (allIds.size === 0 || items.length < allIds.size) return items;
      const selected = new Set(items.map(x => x.id));
      for (const id of allIds) if (!selected.has(id)) return items;
      return [];
    };
    const catIds = filter.categories.map(c => c.id);
    const categories = isAllCategoryTreeSelected(catIds, categoryTree) ? [] : filter.categories;
    return {
      ...filter,
      categories,
      warehouses: collapseByIds(filter.warehouses, candidates.activeIds.warehouses),
      suppliers: categories.length === 0 && !candidates.supplierCategoryScoped
        ? collapseByIds(filter.suppliers, candidates.activeIds.suppliers)
        : filter.suppliers,
      years: collapseByIds(filter.years ?? [], candidates.activeIds.years),
      seasons: collapseByIds(filter.seasons, candidates.activeIds.seasons),
    };
  }, [
    categoryTree,
    candidates.activeIds.warehouses,
    candidates.activeIds.suppliers,
    candidates.activeIds.years,
    candidates.activeIds.seasons,
    candidates.supplierCategoryScoped,
  ]);

  const effectiveDraft = useMemo(() => normalizeFilterForQuery(draft), [draft, normalizeFilterForQuery]);

  const handleBatchMatch = useCallback((feedback: BatchPasteFeedback) => {
    if (feedback.overflow) {
      setFilterNotice({ tone: 'warning', label: '批量粘贴', text: `最多选择 ${INVENTORY_MAX_SELECTIONS} 款商品，已保留原选择。` });
    } else {
      setFilterNotice(null);
    }
  }, []);

  const productPicker = useInventoryProductPicker({
    inventoryReader, productReader, scope, selected: draft.products, categoryIds: effectiveDraft.categories.map(c => c.id),
    denied: p.session.onAccessFailure, onBatchMatch: handleBatchMatch,
  });

  const run = useCallback((
    parameters?: InventoryParameters,
    refreshTotal = true,
    source: 'user' | 'resume' = 'user',
  ) => {
    if (source === 'user') {
      setSettingsOpen(false);
      setFilterNotice(null);
      setExportError(null);
    }
    const rawParams: InventoryParameters = parameters ?? { filter: effectiveDraft, page: 1, pageSize };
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
    const targetParams: InventoryParameters = parameters
      ? { ...rawParams, filter: cleanedFilter }
      : { ...rawParams, filter: normalizeFilterForQuery(cleanedFilter) };
    const input = inventoryParametersWithoutRestricted(targetParams, showSupplier, showYear);
    const generation = refreshTotal ? ++totalGeneration.current : totalGeneration.current;
    void query.run(input).then(outcome => {
      if (refreshTotal && generation === totalGeneration.current && mountedRef.current && outcome.status === 'success') {
        totalFilter.current = JSON.stringify(input.filter);
        if (outcome.data.allMatchesTotal === undefined) void independentTotal.start(input);
        else independentTotal.reset();
      }
    });
  }, [draft.colors, effectiveDraft, normalizeFilterForQuery, pageSize, showSupplier, showYear, success, independentTotal, query]);

  useReactivation(p.active, () => {
    const current = query.getSnapshot();
    if (current.phase === 'success' && current.success) run(current.success.parameters, true, 'resume');
  });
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
    const previous = saved ? snapshotQueryParameters(inventoryParametersWithoutRestricted(saved, showSupplier, showYear)) : null;
    setOriginalQuery({ parameters: previous });
    const nextFilter: InventoryFilter = { ...emptyInventoryFilter(), products: [{ id: ctx.id, label: ctx.label }] };
    const nextPageSize: InventoryPageSize = previous?.pageSize ?? 100;
    setDraft(nextFilter);
    setPageSize(nextPageSize);
    latestRef.current.run({ filter: nextFilter, page: 1, pageSize: nextPageSize }, true);
  }, [p.initialRoute.productContext, scope, p.principal.accountId, showSupplier, showYear]);

  useLayoutEffect(() => {
    if (!success) return;
    const sig = JSON.stringify(success.parameters);
    if (sig !== lastSuccessSig.current) {
      lastSuccessSig.current = sig;
      overlayReturnRef.current = null;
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
    setFilterNotice(null);
    setExportError(null);
    p.onRouteChange({ mode: 'list' });
    if (prev) {
      setDraft(prev.filter);
      setPageSize(prev.pageSize);
      run(prev, true);
    } else {
      totalGeneration.current++;
      exportGenRef.current++;
      exportCtrlRef.current?.abort();
      exportCtrlRef.current = null;
      setExporting(null);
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

  const captureOverlayReturn = useCallback(() => {
    const vp = viewportRef.current;
    overlayReturnRef.current = {
      trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      scrollTop: vp?.scrollTop ?? 0,
      scrollLeft: vp?.scrollLeft ?? 0,
    };
  }, []);

  const restoreOverlayReturn = useCallback(() => {
    const saved = overlayReturnRef.current;
    overlayReturnRef.current = null;
    if (!saved) return;
    requestAnimationFrame(() => {
      const vp = viewportRef.current;
      if (vp) vp.scrollTo({ top: saved.scrollTop, left: saved.scrollLeft });
      if (saved.trigger && saved.trigger.isConnected) saved.trigger.focus({ preventScroll: true });
    });
  }, []);

  const handleCellClick = (targets: readonly InventoryCellTarget[]) => {
    if (targets.length === 1) {
      captureOverlayReturn();
      setLedgerTarget(targets[0]!);
    } else if (targets.length > 1) {
      captureOverlayReturn();
      setFitChoices(targets);
    }
  };

  // V2App's hashchange handler routes registered V2 paths in-app and redirects unregistered ones to legacy /#
  const handleNavigateSource = (route: string) => { window.location.hash = `#${route}`; };

  const updateDimension = (
    key: 'categories' | 'warehouses' | 'suppliers' | 'years' | 'seasons' | 'colors',
    rawIds: readonly string[],
    allCount: number,
  ) => {
    const unique = [...new Set(rawIds)];
    const isFull =
      key === 'categories'
        ? isAllCategoryTreeSelected(unique, categoryTree)
        : allCount > 0 && unique.length >= allCount;
    if (!isFull && unique.length > INVENTORY_MAX_SELECTIONS) {
      setFilterNotice({
        tone: 'warning',
        label: FILTER_LABELS[key],
        text: `单次最多选择 ${INVENTORY_MAX_SELECTIONS} 项，已保留原选择；如需全选请直接点击「全选」或清空该条件。`,
      });
      return;
    }
    setFilterNotice(null);
    const lookup = key === 'colors' ? colorCandidates.labelMap : candidates.labelByKind[key];
    setDraft(old => {
      const existingMap = new Map((old[key] ?? []).map(x => [x.id, x]));
      const nextValues = unique.map(id => existingMap.get(id) ?? { id, label: lookup.get(id) ?? id });
      if (key === 'categories' && !candidates.supplierCategoryScoped && candidates.activeIds.suppliers.size > 0 && old.suppliers.length >= candidates.activeIds.suppliers.size) {
        const selectedSuppliers = new Set(old.suppliers.map(s => s.id));
        const wasGlobalFull = [...candidates.activeIds.suppliers].every(id => selectedSuppliers.has(id));
        if (wasGlobalFull) return { ...old, categories: nextValues, suppliers: [] };
      }
      return { ...old, [key]: nextValues };
    });
  };

  const applyInlineColors = (nextColors: readonly Selection[]) => {
    const normalized = normalizeFilterSelectionIds(
      nextColors.map(x => x.id),
      productColorSummaries.length,
      INVENTORY_MAX_SELECTIONS,
    );
    if (!normalized.ok) {
      setFilterNotice({ tone: 'warning', label: '颜色', text: normalized.message });
      return;
    }
    setFilterNotice(null);
    const labelMap = new Map(nextColors.map(x => [x.id, x.label]));
    const cleanColors = normalized.ids.map(id => ({ id, label: labelMap.get(id) ?? id }));
    const baseFilter = success?.parameters.filter ?? draft;
    const nextFilter: InventoryFilter = { ...baseFilter, colors: cleanColors };
    setDraft(old => ({ ...old, colors: cleanColors }));
    run({ filter: nextFilter, page: 1, pageSize: success?.parameters.pageSize ?? pageSize }, true);
  };

  const dirty = Boolean(
    success
    && JSON.stringify(normalizeFilterForCompare(effectiveDraft, showSupplier, showYear))
      !== JSON.stringify(normalizeFilterForCompare(success.parameters.filter, showSupplier, showYear)),
  );
  const sameFilter = Boolean(success && totalFilter.current === JSON.stringify(success.parameters.filter));
  const total = data?.allMatchesTotal ?? (sameFilter && summary.phase === 'ready' ? summary.total : undefined);

  const paginationSummary = data ? (
    total ? (total.completeness === 'complete' ? `合计：${totalLabel(total)} 件` : `合计：${totalLabel(total)}`)
    : summary.phase === 'error' ? (
      <>合计读取失败，<UiButton type="text" className="inv-v2-total-retry" disabled={busy} onClick={() => success && void independentTotal.start(success.parameters)}>重试</UiButton></>
    ) : summary.phase === 'loading' || busy ? '合计计算中…' : '暂未算出合计'
  ) : undefined;


  const handleExport = useCallback(async (template: InventoryExportTemplate) => {
    if (!success || !scope.active || exportCtrlRef.current) return;
    const own = new AbortController();
    const gen = ++exportGenRef.current;
    exportCtrlRef.current = own;
    const signal = AbortSignal.any([own.signal, scope.signal]);
    const isCurrent = () => !signal.aborted && exportGenRef.current === gen && mountedRef.current;
    setExporting(template);
    setExportError(null);
    try {
      await downloadInventoryWorkbook({
        template,
        scope,
        reader: outputReader,
        yintaiReader,
        filter: inventoryFilterWithoutRestricted(success.parameters.filter, showSupplier, showYear),
        settings,
        signal,
      });
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof HttpQueryError && ['forbidden', 'unauthenticated'].includes(err.kind)) {
        p.session.onAccessFailure(err);
        scope.dispose();
        return;
      }
      if (err instanceof InventoryOutputTooLargeError) {
        own.abort(err);
        setExporting(null);
        setExportError({ template, message: err.message });
      } else {
        setExportError({ template, message: '导出失败了，请再试一次。' });
      }
    } finally {
      if (exportCtrlRef.current === own) exportCtrlRef.current = null;
      if (exportGenRef.current === gen && mountedRef.current && scope.active) setExporting(null);
    }
  }, [success, scope, outputReader, yintaiReader, showSupplier, showYear, settings, p.session]);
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
  const appliedColors = success?.parameters.filter.colors ?? [];
  const hasProductScope = Boolean(success && success.parameters.filter.products.length > 0);
  const productColorSummaries = useMemo<readonly ColorOptionSummary[]>(() => {
    if (!success || success.parameters.filter.products.length === 0) return [];
    const sig = filterColorsSignature(success.parameters.filter);
    const isMultiPage = success.data.exactTotalProducts > success.data.products.length;
    const hasExactScopeCache = scopeColorCache?.signature === sig && scopeColorCache.items.length > 0;
    if (hasExactScopeCache) return scopeColorCache.items;
    const pageItems = collectPageColorSummaries(success.data.products).map(item =>
      isMultiPage ? { id: item.id, label: item.label } : item,
    );
    const merged = new Map<string, ColorOptionSummary>(pageItems.map(item => [item.id, item]));
    for (const c of colorCandidates.choices) if (!merged.has(c.value)) merged.set(c.value, { id: c.value, label: c.label });
    for (const sel of appliedColors) if (!merged.has(sel.id)) merged.set(sel.id, { id: sel.id, label: sel.label });
    return [...merged.values()];
  }, [success, scopeColorCache, colorCandidates.choices, appliedColors]);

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
      key: 'categories', label: '商品分类', active: effectiveDraft.categories.length > 0,
      render: id => (
        <InventoryCategorySelectV2
          id={id}
          tree={categoryTree}
          value={draft.categories.map(c => c.id)}
          placeholder="全部分类"
          onChange={ids => updateDimension('categories', ids, categoryTree.length)}
        />
      ),
    },
    {
      key: 'warehouses', label: '仓库', active: effectiveDraft.warehouses.length > 0,
      render: id => (
        <UiWarehousePicker
          {...candidates.warehouseOptions} id={id} label="仓库" valueKey="id" placeholder="全部仓库"
          value={draft.warehouses.map(w => w.id)}
          onChange={ids => updateDimension('warehouses', ids, candidates.warehouseOptions.warehouses.length)}
        />
      ),
    },
  ];

  const advancedFields: UiFilterBarField[] = [
    ...(showSupplier ? [{
      key: 'suppliers', label: '供应商', active: effectiveDraft.suppliers.length > 0,
      render: (id: string) => (
        <UiFilterSelect
          id={id} label="供应商" className="inv-v2-supplier-select" choices={candidates.supplierChoices} value={draft.suppliers.map(s => s.id)}
          placeholder="全部供应商"
          allLabel={!candidates.supplierCategoryScoped && candidates.activeSupplierCount > 0
            ? '全部供应商'
            : draft.suppliers.length === 0
              ? '全部供应商'
              : draft.suppliers.length === 1
                ? draft.suppliers[0]!.label
                : `${draft.suppliers[0]!.label} +${draft.suppliers.length - 1}`}
          searchPlaceholder="搜索供应商名称、编码或城市" metaTone="muted"
          onRemoteSearch={candidates.searchSuppliers}
          onChange={ids => updateDimension('suppliers', ids, candidates.supplierCategoryScoped || candidates.activeSupplierCount === 0 ? 0 : candidates.supplierChoices.length)}
        />
      ),
    } satisfies UiFilterBarField] : []),
    ...(showYear ? [{
      key: 'years', label: '年份', active: (effectiveDraft.years?.length ?? 0) > 0,
      render: (id: string) => (
        <UiFilterSelect
          id={id} label="年份" choices={candidates.yearChoices} value={(draft.years ?? []).map(y => y.id)}
          placeholder="全部年份" allLabel="全部年份" searchPlaceholder="搜索年份"
          onRemoteSearch={candidates.searchYears}
          onChange={ids => updateDimension('years', ids, candidates.yearChoices.length)}
        />
      ),
    } satisfies UiFilterBarField] : []),
    {
      key: 'seasons', label: '季节', active: effectiveDraft.seasons.length > 0,
      render: id => (
        <UiFilterSelect
          id={id} label="季节" choices={candidates.seasonChoices} value={draft.seasons.map(s => s.id)}
          placeholder="全部季节" allLabel="全部季节" searchPlaceholder="搜索季节名称或编码"
          onRemoteSearch={candidates.searchSeasons}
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
          <div className="inv-v2-settings-list">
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
            {data && !replacingPage && data.products.length > 0 ? (
              <>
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
                <span className="inv-v2-header-sep" aria-hidden="true" />
              </>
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
              <span ref={settingsTriggerRef}><UiButton>显示设置</UiButton></span>
            </Trigger>
            {exporting ? (
              <UiButton loading>导出中…</UiButton>
            ) : (
              <span>
                <UiActionMenu
                  label="导出 Excel"
                  buttonType="secondary"
                  position="br"
                  disabled={!data || busy}
                  items={[
                    {
                      key: 'default',
                      label: '默认库存明细',
                      title: '按仓库分别展示，尺码横向排列（不含小计和合计）',
                    },
                    {
                      key: 'yintai',
                      label: '银泰库存模板',
                      title: '按颜色、尺码合并所选仓库，保留各版型条码',
                    },
                  ]}
                  onSelect={key => {
                    if (key === 'default' || key === 'yintai') void handleExport(key);
                  }}
                />
              </span>
            )}
            <UiButton disabled={!data || busy} onClick={() => { setPrintOpen(true); }}>打印</UiButton>
          </>
        }
      />

      <UiFilterRegion aria-label="库存状况表筛选">
        <UiFilterBar
          className="inv-v2-filter-bar" expanded={more} onExpandedChange={setMore}
          onQuery={() => run(undefined, true)} onReset={handleReset}
          {...(dirty ? { actionHint: '筛选条件已修改，点击「查询」更新列表' } : {})}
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
        {exportError ? (
          <div className="inv-v2-alert-wrap">
            <UiAlertBar
              tone="danger"
              label="导出失败"
              onClose={() => setExportError(null)}
              actions={success && !exporting ? <UiCellLink onClick={() => void handleExport(exportError.template)}>重试</UiCellLink> : undefined}
            >
              {exportError.message}
            </UiAlertBar>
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

      <div ref={viewportRef} className="inv-v2-matrix-surface" role="region" aria-label="库存矩阵，可横向及纵向滚动" aria-busy={busy} tabIndex={0}>
        {replacingPage ? <InventoryMatrixSkeleton label="正在查询库存…" />
        : data ? (
          data.products.length > 0 ? (
            <InventoryMatrixV2
              visible={p.active !== false}
              data={data}
              settings={settings}
              viewport={viewportRef}
              foldProducts={foldProducts} foldColors={foldColors} activeProductId={viewedProduct?.id ?? null}
              {...(hasProductScope ? { colorOptions: productColorSummaries, activeColors: appliedColors, onApplyColors: applyInlineColors } : {})}
              toggleProduct={id => toggleSet(setFoldProducts, id)} toggleColor={id => toggleSet(setFoldColors, id)}
              onCell={handleCellClick} onProduct={prod => { captureOverlayReturn(); setViewedProduct(prod); }}
            />
          ) : appliedColors.length > 0 ? (
            <UiEmpty
              message={`当前已按颜色筛选（${appliedColors.map(c => c.label).join('、')}），暂无符合条件的库存。`}
              actions={
                <div className="inv-v2-empty-actions">
                  <UiButton type="primary" onClick={() => applyInlineColors([])}>清除颜色筛选</UiButton>
                  <UiButton onClick={handleReset}>重置筛选</UiButton>
                </div>
              }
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

      <UiModal visible={fitChoices !== null} title="看哪个版型的库存流水？" width={400} onCancel={() => { setFitChoices(null); restoreOverlayReturn(); }} footer={<UiButton onClick={() => { setFitChoices(null); restoreOverlayReturn(); }}>关闭</UiButton>}>
        <div className="inv-v2-fit-choices">
          {fitChoices?.map(target => (
            <UiButton key={target.skuId} className="inv-v2-fit-choice" onClick={() => { setFitChoices(null); setLedgerTarget(target); }}>
              {target.fit.label} · {target.productLabel}
            </UiButton>
          ))}
        </div>
      </UiModal>

      <InventoryProductDrawerV2 product={viewedProduct} productReader={productReader} scope={scope} denied={p.session.onAccessFailure} onClose={() => { setViewedProduct(null); restoreOverlayReturn(); }} />

      {ledgerTarget && ledgerQuantity ? (
        <InventoryLedgerDrawerV2
          key={`${ledgerTarget.skuId}|${ledgerTarget.warehouse.id}`} target={ledgerTarget}
          quantity={ledgerQuantity.state === 'known' ? ledgerQuantity.quantity : null}
          scope={scope} http={p.session.http} reader={ledgerReader}
          onAccessFailure={p.session.onAccessFailure} onNavigateSource={handleNavigateSource} onClose={() => { setLedgerTarget(null); restoreOverlayReturn(); }}
        />
      ) : null}

      {printOpen && success ? (
        <InventoryOutputModalsV2
          scope={scope} reader={outputReader}
          filter={inventoryFilterWithoutRestricted(success.parameters.filter, showSupplier, showYear)}
          settings={settings} onAccessFailure={p.session.onAccessFailure} onClose={() => setPrintOpen(false)}
        />
      ) : null}
    </UiListPage>
  );
}
