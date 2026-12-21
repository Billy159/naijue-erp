import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { effectiveOperationalRole } from '../../../../../../packages/domain/src/roles.ts';
import type { AuthenticationPrincipal } from '../../../authentication/contracts.ts';
import type { Candidate, CandidateKind, InventoryReader, Selection } from '../../../inventory/contracts.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { BoundedReadPool, runBoundedReads } from '../../../loading/bounded-read-pool.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import { createTransferWarehouseHttpReader } from '../../../transfers/http-reader.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/http-query.ts';
import type { ProductChoice, UiFilterChoice, UiProductBatchResolveResult, UiProductSearchPageResult, WarehouseOptions } from '../../ui/index.ts';
import { findMainWarehouseId, inferWarehouseCity, inferWarehouseInitials, inferWarehouseProvince } from '../../ui/warehouse-region.ts';
import { buildSupplierChoice } from '../purchase/adapters.ts';
import { groupRetouchedImages } from '../transfer/adapters.ts';
import {
  catalogProductToChoice,
  readCatalogProductDetailFast,
  resolveCatalogBatchChoices,
  searchCatalogPageChoices,
  useCatalogBootstrapSnapshot,
} from '../../ui/use-catalog-bootstrap.ts';
import { buildCategoryFilterChoices, buildCategoryTree, isAllCategoryTreeSelected } from './preferences.ts';

const MAX_CANDIDATE_PAGES = 500;
const MAX_BATCH_REQUESTS = 400;

const isAccessDenied = (err: unknown): err is HttpQueryError =>
  err instanceof HttpQueryError && (err.kind === 'unauthenticated' || err.kind === 'forbidden');

export async function fetchAllCandidates(
  reader: Pick<InventoryReader, 'readCandidates'>,
  kind: CandidateKind,
  scope: ReadScope,
  signal: AbortSignal,
  extra?: { readonly categoryIds?: readonly string[]; readonly productIds?: readonly string[] },
): Promise<readonly Candidate[]> {
  const categoryIds = extra?.categoryIds ?? [];
  const productIds = extra?.productIds?.length ? extra.productIds : undefined;
  const readPage = (page: number, pageSignal: AbortSignal) => reader.readCandidates({
    parameters: {
      kind, search: '', page, pageSize: 20, selectedIds: [],
      categoryIds,
      ...(productIds ? { productIds } : {}),
    },
    signal: pageSignal, identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: null,
  });

  const first = await readPage(1, signal);
  if (signal.aborted) return [];
  const all: Candidate[] = [...first.items];
  const totalPages = first.items.length > 0 ? Math.min(MAX_CANDIDATE_PAGES, Math.ceil(first.exactTotal / 20)) : 1;
  if (totalPages > 1) {
    const pages = Array.from({ length: totalPages - 1 }, (_, idx) => idx + 2);
    const rest = await runBoundedReads(pages, signal, async (page, _idx, pageSignal) => (await readPage(page, pageSignal)).items);
    if (signal.aborted) return [];
    for (const items of rest) all.push(...items);
  }
  return [...new Map(all.map(item => [item.id, item])).values()];
}

export function useInventoryColorCandidates(p: {
  inventoryReader: InventoryReader; scope: ReadScope;
  productIds: readonly string[]; categoryIds: readonly string[];
  denied: (error: HttpQueryError) => void;
}) {
  const [colors, setColors] = useState<readonly Candidate[]>([]);
  const scopeKey = useMemo(() => JSON.stringify([p.productIds, p.categoryIds]), [p.productIds, p.categoryIds]);

  useEffect(() => {
    if (!p.scope.active) return;
    const [pids, cids] = JSON.parse(scopeKey) as [string[], string[]];
    if (pids.length === 0) {
      setColors([]);
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    void fetchAllCandidates(p.inventoryReader, 'color', p.scope, signal, { productIds: pids, categoryIds: cids })
      .then(items => { if (!signal.aborted) setColors(items); })
      .catch(err => {
        if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      });
    return () => ctrl.abort();
  }, [p.inventoryReader, p.scope, scopeKey, p.denied]);

  const choices = useMemo<readonly UiFilterChoice[]>(
    () => colors.filter(c => !c.disabled).map(c => ({ value: c.id, label: c.label, search: c.label })),
    [colors],
  );
  const labelMap = useMemo(() => new Map(colors.map(c => [c.id, c.label])), [colors]);
  return { colors, choices, labelMap };
}

export function useInventoryCandidates(p: {
  inventoryReader: InventoryReader; http: HttpQueryOptions; scope: ReadScope;
  principal: AuthenticationPrincipal; showSupplier: boolean; showYear: boolean;
  categoryIds: readonly string[]; selectedSuppliers?: readonly Selection[];
  denied: (error: HttpQueryError) => void;
}) {
  const [warehouses, setWarehouses] = useState<readonly Candidate[]>([]);
  const [employeeWarehouseId, setEmployeeWarehouseId] = useState('');
  const [categories, setCategories] = useState<readonly Candidate[]>([]);
  const [suppliers, setSuppliers] = useState<readonly Candidate[]>([]);
  const [years, setYears] = useState<readonly Candidate[]>([]);
  const [seasons, setSeasons] = useState<readonly Candidate[]>([]);
  const [baseLoading, setBaseLoading] = useState(false);
  const [supplierLoading, setSupplierLoading] = useState(false);
  const [baseError, setBaseError] = useState(false);
  const [supplierError, setSupplierError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const transferWarehouseReader = useMemo(() => createTransferWarehouseHttpReader(p.http), [p.http]);
  const opRole = effectiveOperationalRole(p.principal) ?? p.principal.role;
  const canLookupHallWarehouse = Boolean(p.principal.hallId && opRole !== 'FINANCE');

  const categoryTree = useMemo(() => buildCategoryTree(categories), [categories]);
  const effectiveCategoryIds = useMemo(
    () => (isAllCategoryTreeSelected(p.categoryIds, categoryTree) ? [] : [...p.categoryIds]),
    [p.categoryIds, categoryTree],
  );
  const supplierCategoryKey = useMemo(() => JSON.stringify(effectiveCategoryIds), [effectiveCategoryIds]);
  const stableSupplierCategoryIds = useMemo<readonly string[]>(() => JSON.parse(supplierCategoryKey), [supplierCategoryKey]);
  const supplierCategoryScoped = stableSupplierCategoryIds.length > 0;

  useEffect(() => {
    if (!p.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setBaseLoading(true);
    setBaseError(false);
    void (async () => {
      try {
        const [whRes, catRes, yearRes, seasonRes] = await Promise.allSettled([
          fetchAllCandidates(p.inventoryReader, 'warehouse', p.scope, signal),
          fetchAllCandidates(p.inventoryReader, 'category', p.scope, signal),
          p.showYear ? fetchAllCandidates(p.inventoryReader, 'year', p.scope, signal) : Promise.resolve([]),
          fetchAllCandidates(p.inventoryReader, 'season', p.scope, signal),
        ]);
        if (signal.aborted) return;

        let deniedError: HttpQueryError | null = null;
        let failed = false;
        const handleResult = (res: PromiseSettledResult<readonly Candidate[]>, apply: (items: readonly Candidate[]) => void) => {
          if (res.status === 'fulfilled') apply(res.value);
          else if (isAccessDenied(res.reason)) deniedError ??= res.reason;
          else failed = true;
        };
        handleResult(whRes, setWarehouses);
        handleResult(catRes, setCategories);
        handleResult(yearRes, setYears);
        handleResult(seasonRes, setSeasons);

        if (deniedError) {
          p.denied(deniedError);
          return;
        }
        if (failed) setBaseError(true);

        if (whRes.status === 'fulfilled' && canLookupHallWarehouse && p.principal.hallId) {
          const whList = whRes.value;
          try {
            let matchedId = '';
            for (let page = 1; page <= 10; page++) {
              const res = await transferWarehouseReader.readWarehouses({
                parameters: { search: '', selectedIds: [], page, pageSize: 100 },
                signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: null,
              });
              if (signal.aborted) return;
              const hit = res.items.find(item => item.hallId === p.principal.hallId && whList.some(w => w.id === item.id));
              if (hit) { matchedId = hit.id; break; }
              if (BigInt(page) * 100n >= BigInt(res.exactTotal) || res.items.length === 0) break;
            }
            if (!signal.aborted) setEmployeeWarehouseId(matchedId);
          } catch { if (!signal.aborted) setEmployeeWarehouseId(''); }
        } else if (whRes.status === 'fulfilled') {
          setEmployeeWarehouseId('');
        }
      } finally {
        if (!signal.aborted) setBaseLoading(false);
      }
    })();
    return () => ctrl.abort();
  }, [p.inventoryReader, p.scope, p.showYear, p.principal.hallId, canLookupHallWarehouse, transferWarehouseReader, p.denied, attempt]);

  useEffect(() => {
    if (!p.scope.active || !p.showSupplier) {
      setSuppliers([]);
      setSupplierError(false);
      setSupplierLoading(false);
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setSupplierLoading(true);
    setSupplierError(false);
    void fetchAllCandidates(p.inventoryReader, 'supplier', p.scope, signal, { categoryIds: stableSupplierCategoryIds })
      .then(items => {
        if (!signal.aborted) setSuppliers(items);
      })
      .catch(err => {
        if (!signal.aborted) {
          if (isAccessDenied(err)) p.denied(err);
          else setSupplierError(true);
        }
      })
      .finally(() => {
        if (!signal.aborted) setSupplierLoading(false);
      });
    return () => ctrl.abort();
  }, [p.inventoryReader, p.scope, p.showSupplier, stableSupplierCategoryIds, p.denied, attempt]);

  const warehouseOptions = useMemo<WarehouseOptions>(() => {
    const active = warehouses.filter(w => !w.disabled);
    const mainWarehouseId = findMainWarehouseId(active.map(w => ({ id: w.id, name: w.label })));
    return {
      employeeWarehouseId,
      ...(mainWarehouseId ? { mainWarehouseId } : {}),
      warehouses: active.map(w => {
        const province = inferWarehouseProvince(w.label);
        const city = inferWarehouseCity(w.label);
        return { id: w.id, name: w.label, ...(province ? { province } : {}), city, initials: inferWarehouseInitials(w.label, city) };
      }),
    };
  }, [warehouses, employeeWarehouseId]);

  const categoryChoices = useMemo(() => buildCategoryFilterChoices(categories), [categories]);
  const activeSuppliers = useMemo(() => suppliers.filter(s => !s.disabled), [suppliers]);
  const supplierChoices = useMemo<readonly UiFilterChoice[]>(() => {
    const base = activeSuppliers.map(s => buildSupplierChoice({ id: s.id, name: s.label, ...(s.code ? { code: s.code } : {}) }));
    if (!p.selectedSuppliers?.length) return base;
    const seen = new Set(base.map(choice => choice.value));
    const extras: UiFilterChoice[] = [];
    for (const sel of p.selectedSuppliers) {
      if (!seen.has(sel.id)) {
        seen.add(sel.id);
        extras.push(buildSupplierChoice({ id: sel.id, name: sel.label }));
      }
    }
    return extras.length ? [...base, ...extras] : base;
  }, [activeSuppliers, p.selectedSuppliers]);
  const yearChoices = useMemo<readonly UiFilterChoice[]>(
    () => years.filter(y => !y.disabled).map(y => ({ value: y.id, label: y.label, search: [y.label, y.id].filter(Boolean).join(' ') })),
    [years],
  );
  const seasonChoices = useMemo<readonly UiFilterChoice[]>(
    () => seasons.filter(s => !s.disabled).map(s => ({ value: s.id, label: s.label, search: [s.label, s.code].filter(Boolean).join(' ') })),
    [seasons],
  );
  const labelByKind = useMemo(() => ({
    warehouses: new Map(warehouses.map(w => [w.id, w.label])),
    categories: new Map(categories.map(c => [c.id, c.label])),
    suppliers: new Map(suppliers.map(s => [s.id, s.label])),
    years: new Map(years.map(y => [y.id, y.label])),
    seasons: new Map(seasons.map(s => [s.id, s.label])),
  }), [warehouses, categories, suppliers, years, seasons]);

  const searchRemoteIds = useCallback(async (
    kind: 'supplier' | 'year' | 'season',
    term: string,
    abortSignal: AbortSignal,
    categoryIds: readonly string[] = [],
  ): Promise<readonly string[]> => {
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    const query = (search: string) => p.inventoryReader.readCandidates({
      parameters: { kind, search, page: 1, pageSize: 20, selectedIds: [], categoryIds },
      signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: null,
    });
    try {
      let res = await query(term);
      if (signal.aborted) return [];
      const upper = term.toUpperCase();
      if (res.exactTotal === 0 && upper !== term) {
        res = await query(upper);
        if (signal.aborted) return [];
      }
      return res.items.filter(item => !item.disabled).map(item => item.id);
    } catch (err) {
      if (!signal.aborted && isAccessDenied(err)) p.denied(err);
      return [];
    }
  }, [p.inventoryReader, p.scope, p.denied]);

  const searchSuppliers = useCallback(
    (term: string, signal: AbortSignal) => searchRemoteIds('supplier', term, signal, stableSupplierCategoryIds),
    [searchRemoteIds, stableSupplierCategoryIds],
  );
  const searchYears = useCallback((term: string, signal: AbortSignal) => searchRemoteIds('year', term, signal), [searchRemoteIds]);
  const searchSeasons = useCallback((term: string, signal: AbortSignal) => searchRemoteIds('season', term, signal), [searchRemoteIds]);

  const activeWarehouseIds = useMemo(() => new Set(warehouseOptions.warehouses.map(w => w.id)), [warehouseOptions.warehouses]);
  const activeSupplierIds = useMemo(() => new Set(activeSuppliers.map(s => s.id)), [activeSuppliers]);
  const activeYearIds = useMemo(() => new Set(yearChoices.map(y => y.value)), [yearChoices]);
  const activeSeasonIds = useMemo(() => new Set(seasonChoices.map(s => s.value)), [seasonChoices]);

  return {
    categories, categoryTree, warehouseOptions, categoryChoices, supplierChoices,
    activeSupplierCount: activeSuppliers.length,
    supplierCategoryScoped,
    activeIds: { warehouses: activeWarehouseIds, suppliers: activeSupplierIds, years: activeYearIds, seasons: activeSeasonIds },
    searchSuppliers, searchYears, searchSeasons,
    yearChoices, seasonChoices, labelByKind,
    loading: baseLoading || supplierLoading,
    error: baseError || supplierError,
    retry: () => setAttempt(n => n + 1),
  };
}

export interface BatchPasteFeedback {
  readonly requested: number;
  readonly matched: number;
  readonly skipped: number;
  readonly unmatchedCodes?: readonly string[];
  readonly overflow?: boolean;
}

export function useInventoryProductPicker(p: {
  inventoryReader: InventoryReader; productReader: ProductReadOnlyReader; scope: ReadScope;
  selected: readonly Selection[]; categoryIds: readonly string[];
  denied: (error: HttpQueryError) => void; onBatchMatch?: (feedback: BatchPasteFeedback) => void;
}) {
  const [cache, setCache] = useState<ReadonlyMap<string, ProductChoice>>(() => new Map());
  const cacheRef = useRef<ReadonlyMap<string, ProductChoice>>(cache);
  cacheRef.current = cache;
  const selectedIdsRef = useRef<readonly string[]>([]);
  selectedIdsRef.current = p.selected.map(s => s.id);

  const [pool] = useState(() => new BoundedReadPool());
  const catalogSnap = useCatalogBootstrapSnapshot(p.scope.identity.accountId);
  const showSupplier = canViewProductSupplier(p.scope.identity);
  const showYear = canViewProductYear(p.scope.identity);
  const categoryKey = useMemo(() => JSON.stringify([...p.categoryIds]), [p.categoryIds]);
  const stableCategoryIds = useMemo<readonly string[]>(() => JSON.parse(categoryKey), [categoryKey]);

  const mergeChoices = useCallback((items: readonly ProductChoice[]) => {
    if (!items.length) return;
    const next = new Map(cacheRef.current);
    let changed = false;
    for (const item of items) {
      const existing = next.get(item.id);
      if (!existing || existing.category === undefined && item.category !== undefined || existing.styleCode !== item.styleCode || existing.name !== item.name || existing.disabled !== item.disabled) {
        next.set(item.id, { ...existing, ...item });
        changed = true;
      }
    }
    if (changed) { cacheRef.current = next; setCache(next); }
  }, []);

  useEffect(() => {
    if (!p.selected.length) return;
    const toAdd: ProductChoice[] = [];
    for (const s of p.selected) {
      const hit = catalogSnap?.productById.get(s.id);
      if (hit && (!cacheRef.current.has(s.id) || cacheRef.current.get(s.id)?.category === undefined)) {
        toAdd.push(catalogProductToChoice(hit, showSupplier, showYear));
      } else if (!cacheRef.current.has(s.id)) {
        const parts = s.label.trim().split(/\s+/);
        toAdd.push({ id: s.id, styleCode: parts[0] || s.label, name: parts.slice(1).join(' ') || s.label, systemCode: '' });
      }
    }
    if (toAdd.length) mergeChoices(toAdd);
  }, [p.selected, catalogSnap, showSupplier, showYear, mergeChoices]);

  const toProductChoice = (item: Candidate): ProductChoice => {
    const parts = item.label.trim().split(/\s+/);
    const existing = cacheRef.current.get(item.id);
    return {
      ...existing, id: item.id, styleCode: item.code || parts[0] || item.label, name: item.name || parts.slice(1).join(' ') || item.label,
      systemCode: existing?.systemCode ?? '', ...(item.disabled !== undefined ? { disabled: item.disabled } : {}),
    };
  };

  const searchPage = useMemo(() => {
    const useLocal = Boolean(catalogSnap && stableCategoryIds.length === 0);
    const fn = async (term: string, page: number, abortSignal: AbortSignal): Promise<UiProductSearchPageResult> => {
      if (catalogSnap && stableCategoryIds.length === 0) {
        const { choices, result } = searchCatalogPageChoices(catalogSnap, term, page, false, showSupplier, showYear);
        mergeChoices(choices);
        return result;
      }
      const signal = AbortSignal.any([p.scope.signal, abortSignal]);
      try {
        let res = await p.inventoryReader.readCandidates({
          parameters: { kind: 'product', search: term, page, pageSize: 20, selectedIds: [], categoryIds: stableCategoryIds },
          signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: null,
        });
        if (signal.aborted) return { ids: [], hasMore: false };
        if (res.exactTotal === 0 && term !== term.toUpperCase()) {
          res = await p.inventoryReader.readCandidates({
            parameters: { kind: 'product', search: term.toUpperCase(), page, pageSize: 20, selectedIds: [], categoryIds: stableCategoryIds },
            signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: null,
          });
          if (signal.aborted) return { ids: [], hasMore: false };
        }
        mergeChoices(res.items.map(toProductChoice));
        const totalNum = Number(res.exactTotal);
        return { ids: res.items.map(item => item.id), hasMore: page * 20 < res.exactTotal && res.items.length > 0, ...(Number.isSafeInteger(totalNum) ? { total: totalNum } : {}) };
      } catch (err) {
        if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
        throw err;
      }
    };
    return Object.assign(fn, { instant: useLocal });
  }, [catalogSnap, showSupplier, showYear, p.inventoryReader, p.scope, p.denied, stableCategoryIds, mergeChoices]);

  const resolveBatchCodes = useCallback(async (codes: readonly string[], abortSignal: AbortSignal): Promise<UiProductBatchResolveResult> => {
    if (catalogSnap && stableCategoryIds.length === 0) {
      const { matchedChoices, matchedIds, unmatchedCodes } = resolveCatalogBatchChoices(catalogSnap, codes, false, showSupplier, showYear);
      mergeChoices(matchedChoices);
      const overflow = new Set([...selectedIdsRef.current, ...matchedIds]).size > 100;
      p.onBatchMatch?.({ requested: codes.length, matched: matchedIds.length, skipped: unmatchedCodes.length, unmatchedCodes, overflow });
      return { matchedIds, unmatchedCodes };
    }
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    let requests = 0;
    const lookupExact = async (code: string, searchTerm: string, operationSignal: AbortSignal): Promise<Candidate | null> => {
      for (let page = 1; ; page++) {
        if (operationSignal.aborted || !p.scope.active) throw new DOMException('已取消', 'AbortError');
        const data = await pool.read(operationSignal, () => {
          if (operationSignal.aborted || !p.scope.active) throw new DOMException('已取消', 'AbortError');
          if (++requests > MAX_BATCH_REQUESTS) throw new Error('一次粘贴的款号太多，请分批粘贴。');
          return p.inventoryReader.readCandidates({
            parameters: { kind: 'product', search: searchTerm, page, pageSize: 20, selectedIds: [], categoryIds: stableCategoryIds },
            signal: operationSignal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: null,
          });
        });
        if (operationSignal.aborted) throw new DOMException('已取消', 'AbortError');
        const exact = data.items.filter(item => !item.disabled && item.code?.toLocaleLowerCase() === code.toLocaleLowerCase());
        if (exact.length === 1) return exact[0]!;
        if (page * 20 >= data.exactTotal || data.items.length === 0) return null;
      }
    };
    try {
      const results = await runBoundedReads(codes, signal, async (code, _index, operationSignal) => {
        const direct = await lookupExact(code, code, operationSignal);
        if (direct) return { code, hit: direct };
        const upper = code.toUpperCase();
        if (upper !== code) {
          const retryHit = await lookupExact(code, upper, operationSignal);
          if (retryHit) return { code, hit: retryHit };
        }
        return { code, hit: null as Candidate | null };
      });
      if (signal.aborted) return { matchedIds: [], unmatchedCodes: [] };
      const hits = results.map(r => r.hit).filter((item): item is Candidate => item !== null);
      const unmatchedCodes = results.filter(r => r.hit === null).map(r => r.code);
      const deduped = [...new Map(hits.map(item => [item.id, item])).values()];
      mergeChoices(deduped.map(toProductChoice));
      const matchedIds = deduped.map(item => item.id);
      const overflow = new Set([...selectedIdsRef.current, ...matchedIds]).size > 100;
      p.onBatchMatch?.({ requested: codes.length, matched: matchedIds.length, skipped: unmatchedCodes.length, unmatchedCodes, overflow });
      return { matchedIds, unmatchedCodes };
    } catch (err) {
      if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      throw err;
    }
  }, [catalogSnap, showSupplier, showYear, p.inventoryReader, p.scope, p.denied, p.onBatchMatch, stableCategoryIds, pool, mergeChoices]);

  const readDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    if (catalogSnap) {
      const fast = await readCatalogProductDetailFast(catalogSnap, id, p.productReader, p.scope, signal, showSupplier, showYear, groupRetouchedImages);
      if (fast) return fast;
    }
    const req = { parameters: { productId: id }, signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: id };
    try {
      const [basics, specs, images] = await Promise.all([
        p.productReader.readProductBasics(req),
        p.productReader.readProductSpecifications(req).catch(err => { if (isAccessDenied(err)) throw err; return null; }),
        p.productReader.readProductImages(req).catch(err => { if (isAccessDenied(err)) throw err; return null; }),
      ]);
      const code = basics?.code ?? '';
      const { flatUrls, groups } = groupRetouchedImages(code, images?.images);
      const attrs: Record<string, string> = {};
      if (showYear) attrs['年份'] = basics?.yearLabel ?? '';
      if (basics?.thickness) attrs['厚薄'] = basics.thickness;
      if (basics?.collarPantsType) attrs['领型 / 裤型'] = basics.collarPantsType;
      return {
        id, styleCode: code, name: basics?.name ?? '', systemCode: basics?.systemCode ?? '',
        ...(basics?.categoryLabel ? { category: basics.categoryLabel } : {}),
        ...(basics?.retailPrice ? { retailPrice: basics.retailPrice } : {}),
        ...(basics?.seasonLabel ? { season: basics.seasonLabel } : {}),
        ...(showSupplier ? { supplier: basics?.supplierLabel ?? '' } : {}),
        ...(specs?.colors?.length ? { colors: specs.colors.map(c => c.label) } : {}),
        ...(specs?.fits?.length ? { fit: specs.fits.map(f => f.label).join(' / ') } : {}),
        ...(flatUrls.length ? { photos: flatUrls } : {}),
        ...(groups.length ? { photoGroups: groups } : {}),
        ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
      };
    } catch (err) {
      if (!signal.aborted && isAccessDenied(err)) p.denied(err);
      throw err;
    }
  }, [catalogSnap, p.productReader, p.scope, p.denied, showSupplier, showYear]);

  const products = useMemo(() => [...cache.values()], [cache]);
  return { products, cache, cacheRef, searchPage, resolveBatchCodes, readDetail };
}
