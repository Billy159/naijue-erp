import type {
  CatalogBootstrapProductRecord,
  CatalogBootstrapResponse,
  CatalogBootstrapWarehouseRecord,
} from '../../../../packages/application/src/catalog-bootstrap-ports.ts';
import { entityId } from '../../../../packages/domain/src/values.ts';
import type { ProductImageSummary } from '../inventory/product-contracts.ts';
import type { TransferWarehouse } from '../transfers/contracts.ts';
import { createHttpJsonQuery, type HttpQueryOptions } from '../transport/http-query.ts';

export interface HydratedCatalogProduct {
  readonly id: string;
  readonly styleCode: string;
  readonly name: string;
  readonly systemCode: string;
  readonly category: string;
  readonly season: string;
  readonly supplier: string;
  readonly retailPrice: string;
  readonly year: string;
  readonly thickness: string;
  readonly collarPantsType: string;
  readonly colors: readonly string[];
  readonly fitLabel: string;
  readonly disabled: boolean;
  readonly hasImages: boolean;
  readonly searchLower: string;
  readonly codeLower: string;
}

export interface HydratedCatalogSnapshot {
  readonly accountId: string;
  readonly stamp: string;
  readonly canSeeSupplyChain: boolean;
  readonly products: readonly HydratedCatalogProduct[];
  readonly productById: ReadonlyMap<string, HydratedCatalogProduct>;
  readonly warehouses: readonly CatalogBootstrapWarehouseRecord[];
  readonly transferWarehouses: readonly TransferWarehouse[];
}

type PrefetchedBox = Promise<{ readonly ok: true; readonly r: Response } | { readonly ok: false; readonly e: unknown }>;

const STORAGE_PREFIX = 'nj.erp.catalog.v1:';
const STAMP_KEY = 'nj.erp.catalog.activeStamp';

let activeSnapshot: HydratedCatalogSnapshot | null = null;
let inflightKey = '';
let inflightPromise: Promise<HydratedCatalogSnapshot | null> | null = null;
const imageCache = new Map<string, readonly ProductImageSummary[]>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of [...listeners]) {
    try { fn(); } catch { /* ignore */ }
  }
}

export function subscribeCatalogBootstrap(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getCatalogBootstrapSnapshot(accountId?: string | null): HydratedCatalogSnapshot | null {
  if (!accountId) return null;
  if (activeSnapshot && activeSnapshot.accountId === accountId) return activeSnapshot;
  const restored = restoreFromStorage(accountId);
  if (restored) {
    activeSnapshot = restored;
    return restored;
  }
  return null;
}

export function clearCatalogBootstrapMemory(clearPersistentForAccount?: string | null): void {
  activeSnapshot = null;
  inflightKey = '';
  inflightPromise = null;
  imageCache.clear();
  try {
    sessionStorage.removeItem(STAMP_KEY);
    if (clearPersistentForAccount) {
      localStorage.removeItem(STORAGE_PREFIX + clearPersistentForAccount);
    }
  } catch { /* ignore */ }
  notify();
}

export function getCachedProductImages(stamp: string, productId: string): readonly ProductImageSummary[] | undefined {
  return imageCache.get(`${stamp}\0${productId}`);
}

export function setCachedProductImages(stamp: string, productId: string, images: readonly ProductImageSummary[]): void {
  if (imageCache.size >= 512) {
    const first = imageCache.keys().next().value;
    if (first !== undefined) imageCache.delete(first);
  }
  imageCache.set(`${stamp}\0${productId}`, images);
}

type StoredPayload = Extract<CatalogBootstrapResponse, { readonly unchanged: false }>;

function hydratePayload(accountId: string, payload: StoredPayload): HydratedCatalogSnapshot {
  const { categories, seasons, suppliers, colors, fits, canSeeSupplyChain, stamp } = payload;
  const products: HydratedCatalogProduct[] = new Array(payload.products.length);
  const productById = new Map<string, HydratedCatalogProduct>();

  for (let i = 0; i < payload.products.length; i++) {
    const r: CatalogBootstrapProductRecord = payload.products[i]!;
    const codeLower = r.code.toLowerCase();
    const item: HydratedCatalogProduct = {
      id: r.id,
      styleCode: r.code,
      name: r.name,
      systemCode: r.systemCode,
      category: r.categoryIdx >= 0 ? (categories[r.categoryIdx] ?? '') : '',
      season: r.seasonIdx >= 0 ? (seasons[r.seasonIdx] ?? '') : '',
      supplier: canSeeSupplyChain && r.supplierIdx >= 0 ? (suppliers[r.supplierIdx] ?? '') : '',
      retailPrice: r.retailPrice,
      year: canSeeSupplyChain ? (r.year ?? '') : '',
      thickness: r.thickness ?? '',
      collarPantsType: r.collarPantsType ?? '',
      colors: r.colorIdxs.map(idx => colors[idx] ?? '').filter(Boolean),
      fitLabel: r.fitIdxs.map(idx => fits[idx] ?? '').filter(Boolean).join(' / '),
      disabled: r.disabled === true,
      hasImages: r.hasImages === true,
      codeLower,
      searchLower: `${codeLower}\0${r.name.toLowerCase()}\0${r.systemCode.toLowerCase()}`,
    };
    products[i] = item;
    productById.set(item.id, item);
  }

  const allowedTwSet = payload.transferWarehouseIds ? new Set(payload.transferWarehouseIds) : null;
  const transferWarehouses: TransferWarehouse[] = payload.warehouses
    .filter(w => !allowedTwSet || allowedTwSet.has(w.id))
    .map(w => ({
      id: entityId('warehouse', w.id),
      name: w.name,
      hallId: entityId('hall', w.hallId),
      hallName: w.hallName,
      enabled: true,
      hallEnabled: w.hallEnabled,
    }));

  return {
    accountId,
    stamp,
    canSeeSupplyChain,
    products,
    productById,
    warehouses: payload.warehouses,
    transferWarehouses,
  };
}

function restoreFromStorage(accountId: string): HydratedCatalogSnapshot | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + accountId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredPayload;
    if (!parsed || parsed.unchanged !== false || typeof parsed.stamp !== 'string' || !Array.isArray(parsed.products) || !Array.isArray(parsed.warehouses)) {
      return null;
    }
    return hydratePayload(accountId, parsed);
  } catch {
    return null;
  }
}

function persistToStorage(accountId: string, payload: StoredPayload): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_PREFIX + accountId, JSON.stringify(payload));
    sessionStorage.setItem(STAMP_KEY, payload.stamp);
  } catch { /* quota exceeded or private mode */ }
}

export function ensureCatalogBootstrap(
  http: HttpQueryOptions,
  accountId: string,
  forceRevalidate = false,
  sessionRevision?: string,
): Promise<HydratedCatalogSnapshot | null> {
  const existing = getCatalogBootstrapSnapshot(accountId);
  const key = `${accountId}:${forceRevalidate ? 'force' : (existing?.stamp ?? 'cold')}`;
  if (inflightPromise && inflightKey === key) return inflightPromise;

  const currentStamp = existing?.stamp ?? null;
  const g = globalThis as { __njCatalogPrefetch?: { readonly stamp: string | null; readonly promise: PrefetchedBox; readonly accountId?: string; readonly sessionRevision?: string } };
  const rawPrefetch = !forceRevalidate ? g.__njCatalogPrefetch : undefined;
  if (rawPrefetch) delete g.__njCatalogPrefetch;
  const prefetched = rawPrefetch && sessionRevision !== undefined && rawPrefetch.accountId === accountId && rawPrefetch.sessionRevision === sessionRevision
    ? rawPrefetch
    : undefined;

  const client = createHttpJsonQuery(http);
  inflightKey = key;
  let task: Promise<HydratedCatalogSnapshot | null> | null = null;
  task = (async (): Promise<HydratedCatalogSnapshot | null> => {
    try {
      let res: CatalogBootstrapResponse;
      if (prefetched && (prefetched.stamp === currentStamp || !currentStamp)) {
        const box = await prefetched.promise;
        if (!box.ok) throw box.e;
        if (!box.r.ok) return existing;
        res = (await box.r.json()) as CatalogBootstrapResponse;
      } else {
        const controller = new AbortController();
        res = await client.post(
          '/catalog-bootstrap/query',
          currentStamp ? { ifNoneMatchStamp: currentStamp } : {},
          controller.signal,
          v => v as CatalogBootstrapResponse,
        );
      }
      if (res.unchanged) {
        if (existing) {
          try { sessionStorage.setItem(STAMP_KEY, existing.stamp); } catch { /* ignore */ }
          return existing;
        }
        // Client lost local storage while prefetch used old stamp: fetch full payload once
        const controller = new AbortController();
        const fresh = await client.post('/catalog-bootstrap/query', {}, controller.signal, v => v as CatalogBootstrapResponse);
        if (fresh.unchanged) return null;
        res = fresh;
      }
      const hydrated = hydratePayload(accountId, res);
      if (activeSnapshot?.stamp !== hydrated.stamp) imageCache.clear();
      activeSnapshot = hydrated;
      persistToStorage(accountId, res);
      notify();
      return hydrated;
    } catch {
      return existing;
    } finally {
      if (inflightPromise === task) {
        inflightPromise = null;
        inflightKey = '';
      }
    }
  })();
  inflightPromise = task;
  return task;
}

export function searchCatalogProductsInMemory(
  snapshot: HydratedCatalogSnapshot,
  rawTerm: string,
  page: number,
  pageSize = 20,
  includeDisabled = true,
): { readonly items: readonly HydratedCatalogProduct[]; readonly total: number; readonly hasMore: boolean } {
  const term = rawTerm.trim().toLowerCase();
  const safePage = Math.max(1, Math.floor(page));
  const offset = (safePage - 1) * pageSize;

  if (!term) {
    const source = includeDisabled ? snapshot.products : snapshot.products.filter(p => !p.disabled);
    const items = source.slice(offset, offset + pageSize);
    return { items, total: source.length, hasMore: offset + items.length < source.length };
  }

  const exactOrPrefix: HydratedCatalogProduct[] = [];
  const restMatches: HydratedCatalogProduct[] = [];
  for (let i = 0; i < snapshot.products.length; i++) {
    const p = snapshot.products[i]!;
    if (!includeDisabled && p.disabled) continue;
    if (!p.searchLower.includes(term)) continue;
    if (p.codeLower.startsWith(term)) exactOrPrefix.push(p);
    else restMatches.push(p);
  }
  const total = exactOrPrefix.length + restMatches.length;
  const items: HydratedCatalogProduct[] = [];
  for (let idx = offset; idx < Math.min(total, offset + pageSize); idx++) {
    items.push(idx < exactOrPrefix.length ? exactOrPrefix[idx]! : restMatches[idx - exactOrPrefix.length]!);
  }
  return { items, total, hasMore: offset + items.length < total };
}
