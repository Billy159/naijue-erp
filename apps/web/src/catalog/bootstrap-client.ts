import { effectiveOperationalRole, hasAnyStaffRole } from '../../../../packages/domain/src/roles.ts';
import type { AuthenticationPrincipal } from '../authentication/contracts.ts';
import type { HotIndex } from './hot-index.ts';
import type {
  CatalogBootstrapProductRecord, CatalogBootstrapResponse, CatalogBootstrapWarehouseRecord,
} from '../../../../packages/application/src/catalog-bootstrap-ports.ts';
import { entityId } from '../../../../packages/domain/src/values.ts';
import type { ProductImageSummary } from '../inventory/product-contracts.ts';
import type { TransferWarehouse } from '../transfers/contracts.ts';
import { HttpQueryError, createHttpJsonQuery, type HttpQueryOptions } from '../transport/http-query.ts';

export interface HydratedCatalogProduct {
  readonly sizeGroupId?: string; readonly minimumPrice?: string | null;
  readonly id: string; readonly styleCode: string; readonly name: string; readonly systemCode: string;
  readonly categoryId?: string; readonly category: string; readonly season: string; readonly supplier: string; readonly retailPrice: string;
  readonly year: string; readonly thickness: string; readonly collarPantsType: string;
  readonly colors: readonly string[]; readonly fitLabel: string; readonly disabled: boolean;
  readonly hasImages: boolean; readonly searchLower: string; readonly codeLower: string;
}

export interface HydratedCatalogSnapshot {
  readonly truncated?: boolean; readonly hot?: HotIndex; readonly accountId: string; readonly stamp: string; readonly canSeeSupplyChain: boolean;
  readonly products: readonly HydratedCatalogProduct[];
  readonly productById: ReadonlyMap<string, HydratedCatalogProduct>;
  readonly warehouses: readonly CatalogBootstrapWarehouseRecord[];
  readonly transferWarehouses: readonly TransferWarehouse[];
}

type PrefetchedBox = Promise<{ readonly ok: true; readonly r: Response } | { readonly ok: false; readonly e: unknown }>;

const STORAGE_PREFIX = 'nj.erp.catalog.v2:';
const STAMP_KEY = 'nj.erp.catalog.activeStamp';

let activeSnapshot: HydratedCatalogSnapshot | null = null;
let inflightKey = '';
let inflightPromise: Promise<HydratedCatalogSnapshot | null> | null = null;
const imageCache = new Map<string, readonly ProductImageSummary[]>();
const listeners = new Set<() => void>();

interface CatalogAccess {
  readonly key: string; readonly http: HttpQueryOptions; readonly accountId: string;
  controller: AbortController; readonly role: ReturnType<typeof effectiveOperationalRole>;
  readonly hallId: string | null; readonly canSeeSupplyChain: boolean;
  hot?: HotIndex;
  checkedAt: number; verifiedAt: number;
  version: number;
}
let access: CatalogAccess | null = null;
let epoch = 0, suspended = false;
export function suspendCatalog() {
  suspended = true; epoch++; inflightPromise = null;
  access?.controller.abort();
  notify();
}
export function resumeCatalog(http: HttpQueryOptions) {
  if (access?.http !== http) return;
  access.controller = new AbortController(); suspended = false;
  notify();
  void ensureCatalogBootstrap(http, access.accountId, false);
}

export function bindCatalog(http: HttpQueryOptions, principal: AuthenticationPrincipal) {
  // The old IndexedDB database held only barcode packs. Base data lives in localStorage.
  try { indexedDB.deleteDatabase('nj.erp.catalog.v2'); } catch { /* storage disabled */ }
  const { accountId, role, roles, staffId, hallId, authVersion, mustChangePassword } = principal;
  const key = JSON.stringify([accountId, staffId, role, [...(roles ?? [role])].sort(), hallId, authVersion, mustChangePassword === true]);
  if (access || activeSnapshot || inflightPromise) clearCatalogBootstrapMemory(access?.accountId);
  try {
    const last = localStorage.getItem(STORAGE_PREFIX + 'scope');
    if (last && last !== key) {
      localStorage.removeItem(STORAGE_PREFIX + last);
    }
    localStorage.setItem(STORAGE_PREFIX + 'scope', key);
  } catch { /* storage disabled */ }
  suspended = false;
  access = { key, http, accountId, role: effectiveOperationalRole(principal), hallId, canSeeSupplyChain: hasAnyStaffRole(principal, 'ADMIN', 'WAREHOUSE'), controller: new AbortController(), checkedAt: Date.now(), verifiedAt: 0, version: 0 };
}

export function catalogAccess(http: HttpQueryOptions) {
  return !suspended && access?.http === http ? access : null;
}

export function invalidateCatalogReferences(http: HttpQueryOptions) {
  const current = catalogAccess(http);
  if (current) current.version++;
}

export function recheckCatalog(http: HttpQueryOptions) {
  const current = catalogAccess(http);
  if (!current || inflightPromise || Date.now() - current.checkedAt < 60_000) return;
  current.checkedAt = Date.now();
  void ensureCatalogBootstrap(http, current.accountId);
}

const belongs = (value: object, id: string) =>
  'accountId' in value && value.accountId === id
  && !(access && access.accountId === id && !access.canSeeSupplyChain && 'canSeeSupplyChain' in value && value.canSeeSupplyChain === true);
function trusted(value: object, id: string) {
  if (belongs(value, id)) return true;
  clearCatalogBootstrapMemory(id);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('nj-session-changed'));
  return false;
}
function verified(http: HttpQueryOptions, snapshot: HydratedCatalogSnapshot) {
  const current = catalogAccess(http);
  if (!current || current.accountId !== snapshot.accountId) return;
  current.checkedAt = Date.now();
}

// Kept for route callers. Scans use the combined server lookup on demand.
export function setCatalogRoute(_http: HttpQueryOptions, _route: string) {}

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
  if (suspended || !accountId || (access && access.accountId !== accountId)) return null;
  if (activeSnapshot && activeSnapshot.accountId === accountId) return activeSnapshot;
  const restored = restoreFromStorage(accountId);
  if (restored) {
    activeSnapshot = restored;
    return restored;
  }
  return null;
}

export function clearCatalogBootstrapMemory(clearPersistentForAccount?: string | null): void {
  epoch++;
  const previous = access;
  previous?.controller.abort();
  if (previous) {
    delete previous.hot;
    previous.version++;
  }
  access = null;
  activeSnapshot = null;
  inflightKey = '';
  inflightPromise = null;
  imageCache.clear();
  try {
    sessionStorage.removeItem(STAMP_KEY);
    if (clearPersistentForAccount) {
      localStorage.removeItem(STORAGE_PREFIX + (previous?.key ?? localStorage.getItem(STORAGE_PREFIX + 'scope') ?? clearPersistentForAccount));
      localStorage.removeItem(STORAGE_PREFIX + 'scope');
    }
  } catch { /* ignore */ }
  notify();
}

export function getCachedProductImages(stamp: string, productId: string): readonly ProductImageSummary[] | undefined {
  return suspended ? undefined : imageCache.get(`${stamp}\0${productId}`);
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
      id: r.id, ...(r.sizeGroupId ? { sizeGroupId: r.sizeGroupId } : {}), ...(r.minimumPrice !== undefined ? { minimumPrice: r.minimumPrice } : {}),
      styleCode: r.code,
      name: r.name,
      systemCode: r.systemCode,
      ...(r.categoryId ? { categoryId: r.categoryId } : {}),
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
      searchLower: `${codeLower}\0${r.name.toLowerCase()}\0${r.systemCode.toLowerCase()}\0${(categories[r.categoryIdx] ?? '').toLowerCase()}`,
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
    products, truncated: products.length >= 20_000,
    productById,
    warehouses: payload.warehouses,
    transferWarehouses,
  };
}

function restoreFromStorage(accountId: string): HydratedCatalogSnapshot | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + (access?.key ?? accountId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredPayload;
    if (!parsed || !belongs(parsed, accountId) || parsed.unchanged !== false || typeof parsed.stamp !== 'string' || !Array.isArray(parsed.products) || !Array.isArray(parsed.warehouses)) {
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
    localStorage.setItem(STORAGE_PREFIX + (access?.key ?? accountId), JSON.stringify(payload));
    sessionStorage.setItem(STAMP_KEY, payload.stamp);
  } catch { /* quota exceeded or private mode */ }
}

export function ensureCatalogBootstrap(
  http: HttpQueryOptions,
  accountId: string,
  forceRevalidate = false,
  sessionRevision?: string,
): Promise<HydratedCatalogSnapshot | null> {
  if (suspended) return Promise.resolve(null);
  if (access && (access.http !== http || access.accountId !== accountId)) return Promise.resolve(null);
  const forcing = forceRevalidate && access;
  const existing = getCatalogBootstrapSnapshot(accountId);
  const key = `${access?.key ?? accountId}:${forceRevalidate ? 'force' : (existing?.stamp ?? 'cold')}`;
  if (!forcing && inflightPromise && inflightKey === key) return inflightPromise;

  const generation = ++epoch;
  const currentStamp = forcing ? null : existing?.stamp ?? null;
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
        if (generation !== epoch) return null;
        if (box.r.status === 401 || box.r.status === 403) {
          clearCatalogBootstrapMemory(accountId);
          return null;
        }
        if (!box.r.ok) return existing;
        res = (await box.r.json()) as CatalogBootstrapResponse;
      } else {
        const controller = access?.controller ?? new AbortController();
        res = await client.post(
          '/catalog-bootstrap/query',
          currentStamp ? { ifNoneMatchStamp: currentStamp } : {},
          controller.signal,
          v => v as CatalogBootstrapResponse,
        );
      }
      if (generation !== epoch) return null;
      if (!trusted(res, accountId)) return null;
      if (res.unchanged) {
        if (existing && existing.stamp === res.stamp) {
          verified(http, existing);
          try { sessionStorage.setItem(STAMP_KEY, existing.stamp); } catch { /* ignore */ }
          return existing;
        }
        // Client lost local storage while prefetch used old stamp: fetch full payload once
        const controller = access?.controller ?? new AbortController();
        const fresh = await client.post('/catalog-bootstrap/query', {}, controller.signal, v => v as CatalogBootstrapResponse);
        if (generation !== epoch || !trusted(fresh, accountId) || fresh.unchanged) return null;
        res = fresh;
      }
      const hydrated = hydratePayload(accountId, res);
      if (activeSnapshot?.stamp !== hydrated.stamp) imageCache.clear();
      if (access) {
        delete access.hot;
        access.version++;
      }
      activeSnapshot = hydrated;
      verified(http, hydrated);
      persistToStorage(accountId, res);
      notify();
      return hydrated;
    } catch (error) {
      if (generation !== epoch) return null;
      if (error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(error.kind)) {
        clearCatalogBootstrapMemory(accountId);
        return null;
      }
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
    if (!p.searchLower.includes(term) && !snapshot.hot?.codes.get(p.id)?.includes(term)) continue;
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
