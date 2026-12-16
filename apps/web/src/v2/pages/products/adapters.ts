import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Selection } from '../../../inventory/contracts.ts';
import type { ProductImageSummary, ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import { BoundedReadPool, runBoundedReads } from '../../../loading/bounded-read-pool.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type {
  ProductFilterDraft,
  ProductManagementCandidateKind,
  ProductManagementCandidatePage,
  ProductManagementPageSize,
  ProductManagementReader,
} from '../../../products/contracts.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import type { ProductMaintenanceCommand } from '../../../products/product-editor-contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { ProductChoice, UiProductBatchResolveResult, UiProductSearchPageResult } from '../../ui/index.ts';
import { groupRetouchedImages } from '../transfer/adapters.ts';
import {
  catalogProductToChoice,
  readCatalogProductDetailFast,
  resolveCatalogBatchChoices,
  searchCatalogPageChoices,
  useCatalogBootstrapSnapshot,
} from '../../ui/use-catalog-bootstrap.ts';

type ProductManagementCandidate = ProductManagementCandidatePage['items'][number];

const MAX_CANDIDATE_PAGES = 100;
const MAX_BATCH_REQUESTS = 400;
const LIST_STATE_KEY_PREFIX = 'naijue:v2-products-list:v1:';

export const isAccessDeniedError = (err: unknown): err is HttpQueryError =>
  err instanceof HttpQueryError && (err.kind === 'unauthenticated' || err.kind === 'forbidden');

export function readProductsErrorMessage(err: unknown, fallback = '读取失败，请重试。'): string {
  if (err instanceof HttpQueryError) {
    const map: Readonly<Record<string, string>> = {
      unauthenticated: '登录已失效，请重新登录。',
      forbidden: '没有执行当前操作的权限。',
      unavailable: '服务暂未就绪，请稍后重试。',
      timeout: '请求超时，请重试。',
      network: '无法连接服务器，请检查网络后重试。',
      'malformed-response': '服务器返回的数据不完整，请重试。',
      'too-large': '数据量超出安全上限，请缩小筛选范围。',
    };
    return map[err.kind] ?? fallback;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

/* 跨路由返回记忆：从商品页跳库存状况表再后退回来，原筛选、树选中和页码不丢失 */
export interface ProductsListSnapshot {
  readonly draft: ProductFilterDraft;
  readonly selectedTreeCatId: string | null;
  readonly page: number;
  readonly pageSize: ProductManagementPageSize;
  readonly treeCollapsed: boolean;
}

export function readProductsListSnapshot(accountId: string): ProductsListSnapshot | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(LIST_STATE_KEY_PREFIX + accountId) ?? 'null');
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Partial<ProductsListSnapshot>;
    if (!obj.draft || typeof obj.draft !== 'object') return null;
    const page = typeof obj.page === 'number' && Number.isSafeInteger(obj.page) && obj.page >= 1 ? obj.page : 1;
    const pageSize: ProductManagementPageSize = obj.pageSize === 200 || obj.pageSize === 500 ? obj.pageSize : 100;
    const selectedTreeCatId = typeof obj.selectedTreeCatId === 'string' && obj.selectedTreeCatId ? obj.selectedTreeCatId : null;
    return {
      draft: obj.draft,
      selectedTreeCatId,
      page,
      pageSize,
      treeCollapsed: Boolean(obj.treeCollapsed),
    };
  } catch {
    return null;
  }
}

export function saveProductsListSnapshot(accountId: string, snapshot: ProductsListSnapshot): void {
  try {
    sessionStorage.setItem(LIST_STATE_KEY_PREFIX + accountId, JSON.stringify(snapshot));
  } catch { /* ignore */ }
}

/* 模块级未完成商品命令恢复缓存（切换抽屉或页面再返回时可查回弱网未决提交） */
const pendingProductCommands = new Map<string, ProductMaintenanceCommand>();

function recoveryKey(accountId: string, productId: string | null): string {
  return `${accountId}:${productId ?? '__NEW__'}`;
}

export function retainPendingProductCommand(accountId: string, command: ProductMaintenanceCommand): void {
  const pid = command.action === 'CREATE' ? null : command.id;
  pendingProductCommands.set(recoveryKey(accountId, pid), command);
}

export function readPendingProductCommand(accountId: string, productId: string | null): ProductMaintenanceCommand | null {
  return pendingProductCommands.get(recoveryKey(accountId, productId)) ?? null;
}

export function clearPendingProductCommand(accountId: string, requestKey: string): void {
  for (const [key, cmd] of pendingProductCommands) {
    if (key.startsWith(`${accountId}:`) && cmd.requestKey === requestKey) {
      pendingProductCommands.delete(key);
    }
  }
}

export async function fetchAllProductCandidates(
  reader: Pick<ProductManagementReader, 'readCandidates'>,
  kind: ProductManagementCandidateKind,
  scope: ReadScope,
  signal: AbortSignal,
): Promise<readonly ProductManagementCandidate[]> {
  const readPage = (page: number, pageSignal: AbortSignal) => reader.readCandidates({
    parameters: { kind, search: '', page, pageSize: 20, selectedIds: [] },
    signal: pageSignal,
    identity: scope.identity,
    routeInstanceId: scope.routeInstanceId,
    entityId: null,
  });

  const first = await readPage(1, signal);
  if (signal.aborted) return [];
  const all: ProductManagementCandidate[] = [...first.items];
  const totalPages = first.items.length > 0 ? Math.min(MAX_CANDIDATE_PAGES, Math.ceil(first.exactTotal / 20)) : 1;
  if (totalPages > 1) {
    const pages = Array.from({ length: totalPages - 1 }, (_, idx) => idx + 2);
    const rest = await runBoundedReads(pages, signal, async (page, _idx, pageSignal) => (await readPage(page, pageSignal)).items);
    if (signal.aborted) return [];
    for (const rows of rest) all.push(...rows);
  }
  return [...new Map(all.map(item => [item.id, item])).values()];
}

export function useProductFilterCandidates(p: {
  reader: ProductManagementReader;
  scope: ReadScope;
  showYear: boolean;
  showSupplier: boolean;
  refreshTick?: number;
  denied: (err: HttpQueryError) => void;
}) {
  const [years, setYears] = useState<readonly ProductManagementCandidate[]>([]);
  const [seasons, setSeasons] = useState<readonly ProductManagementCandidate[]>([]);
  const [suppliers, setSuppliers] = useState<readonly ProductManagementCandidate[]>([]);
  const [fits, setFits] = useState<readonly ProductManagementCandidate[]>([]);
  const [thicknesses, setThicknesses] = useState<readonly ProductManagementCandidate[]>([]);
  const [shapes, setShapes] = useState<readonly ProductManagementCandidate[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!p.scope.active) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setLoading(true);
    void (async () => {
      try {
        const tasks: Promise<readonly ProductManagementCandidate[]>[] = [
          p.showYear ? fetchAllProductCandidates(p.reader, 'year', p.scope, signal) : Promise.resolve([]),
          fetchAllProductCandidates(p.reader, 'season', p.scope, signal),
          p.showSupplier ? fetchAllProductCandidates(p.reader, 'supplier', p.scope, signal) : Promise.resolve([]),
          fetchAllProductCandidates(p.reader, 'fit', p.scope, signal),
          fetchAllProductCandidates(p.reader, 'thickness', p.scope, signal),
          fetchAllProductCandidates(p.reader, 'shape', p.scope, signal),
        ];
        const results = await Promise.allSettled(tasks);
        if (signal.aborted) return;
        let deniedErr: HttpQueryError | null = null;
        const pick = (idx: number, apply: (items: readonly ProductManagementCandidate[]) => void) => {
          const res = results[idx]!;
          if (res.status === 'fulfilled') apply(res.value);
          else if (isAccessDeniedError(res.reason)) deniedErr ??= res.reason;
        };
        pick(0, setYears);
        pick(1, setSeasons);
        pick(2, setSuppliers);
        pick(3, setFits);
        pick(4, setThicknesses);
        pick(5, setShapes);
        if (deniedErr) p.denied(deniedErr);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    })();
    return () => ctrl.abort();
  }, [p.reader, p.scope, p.showYear, p.showSupplier, p.refreshTick, p.denied]);

  return { years, seasons, suppliers, fits, thicknesses, shapes, loading };
}

export function useProductManagementPicker(p: {
  reader: ProductManagementReader;
  productReader: ProductReadOnlyReader;
  scope: ReadScope;
  selected: readonly Selection[];
  onBatchFeedback?: (message: string) => void;
  denied: (err: HttpQueryError) => void;
}) {
  const [cache, setCache] = useState<ReadonlyMap<string, ProductChoice>>(() => new Map());
  const cacheRef = useRef(cache);
  cacheRef.current = cache;
  const [pool] = useState(() => new BoundedReadPool());
  const catalogSnap = useCatalogBootstrapSnapshot(p.scope.identity.accountId);
  const showSupplier = canViewProductSupplier(p.scope.identity);
  const showYear = canViewProductYear(p.scope.identity);

  const mergeChoices = useCallback((items: readonly ProductChoice[]) => {
    if (!items.length) return;
    setCache(prev => {
      const next = new Map(prev);
      for (const item of items) {
        const existing = next.get(item.id);
        next.set(item.id, existing ? { ...existing, ...item } : item);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!p.selected.length) return;
    const missing: ProductChoice[] = [];
    for (const sel of p.selected) {
      const hit = catalogSnap?.productById.get(sel.id);
      if (hit && (!cacheRef.current.has(sel.id) || cacheRef.current.get(sel.id)?.category === undefined)) {
        missing.push(catalogProductToChoice(hit, showSupplier, showYear));
      } else if (!cacheRef.current.has(sel.id)) {
        missing.push({ id: sel.id, styleCode: sel.label, name: '', systemCode: '' });
      }
    }
    if (missing.length) mergeChoices(missing);
  }, [p.selected, catalogSnap, showSupplier, showYear, mergeChoices]);

  const toChoice = (item: ProductManagementCandidate): ProductChoice => {
    const existing = cacheRef.current.get(item.id);
    const parts = item.label.trim().split(/\s+/);
    return {
      ...existing,
      id: item.id,
      styleCode: item.code || parts[0] || item.label,
      name: item.name || parts.slice(1).join(' ') || item.label,
      systemCode: existing?.systemCode ?? '',
    };
  };

  const searchPage = useMemo(() => {
    const fn = async (term: string, page: number, abortSignal: AbortSignal): Promise<UiProductSearchPageResult> => {
      if (catalogSnap) {
        const { choices, result } = searchCatalogPageChoices(catalogSnap, term, page, true, showSupplier, showYear);
        mergeChoices(choices);
        return result;
      }
      const signal = AbortSignal.any([p.scope.signal, abortSignal]);
      try {
        let res = await p.reader.readCandidates({
          parameters: { kind: 'product', search: term, page, pageSize: 20, selectedIds: [] },
          signal,
          identity: p.scope.identity,
          routeInstanceId: p.scope.routeInstanceId,
          entityId: null,
        });
        if (signal.aborted) return { ids: [], hasMore: false };
        if (res.exactTotal === 0 && term !== term.toUpperCase()) {
          res = await p.reader.readCandidates({
            parameters: { kind: 'product', search: term.toUpperCase(), page, pageSize: 20, selectedIds: [] },
            signal,
            identity: p.scope.identity,
            routeInstanceId: p.scope.routeInstanceId,
            entityId: null,
          });
          if (signal.aborted) return { ids: [], hasMore: false };
        }
        mergeChoices(res.items.map(toChoice));
        return {
          ids: res.items.map(x => x.id),
          hasMore: page * 20 < res.exactTotal && res.items.length > 0,
          total: res.exactTotal,
        };
      } catch (err) {
        if (!signal.aborted && isAccessDeniedError(err)) p.denied(err);
        throw err;
      }
    };
    return Object.assign(fn, { instant: Boolean(catalogSnap) });
  }, [catalogSnap, showSupplier, showYear, p.reader, p.scope, p.denied, mergeChoices]);

  const resolveBatchCodes = useCallback(async (codes: readonly string[], abortSignal: AbortSignal): Promise<UiProductBatchResolveResult> => {
    if (catalogSnap) {
      const { matchedChoices, matchedIds, unmatchedCodes } = resolveCatalogBatchChoices(catalogSnap, codes, true, showSupplier, showYear);
      mergeChoices(matchedChoices);
      if (unmatchedCodes.length > 0) {
        p.onBatchFeedback?.(`${unmatchedCodes.length} 个款号未匹配，已跳过`);
      }
      return { matchedIds, unmatchedCodes };
    }
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    let requests = 0;
    const lookupExact = async (code: string, searchTerm: string, opSignal: AbortSignal): Promise<ProductManagementCandidate | null> => {
      for (let page = 1; ; page++) {
        if (opSignal.aborted || !p.scope.active) throw new DOMException('已取消', 'AbortError');
        const data = await pool.read(opSignal, () => {
          if (opSignal.aborted || !p.scope.active) throw new DOMException('已取消', 'AbortError');
          if (++requests > MAX_BATCH_REQUESTS) throw new Error('一次粘贴的款号太多，请分批粘贴。');
          return p.reader.readCandidates({
            parameters: { kind: 'product', search: searchTerm, page, pageSize: 20, selectedIds: [] },
            signal: opSignal,
            identity: p.scope.identity,
            routeInstanceId: p.scope.routeInstanceId,
            entityId: null,
          });
        });
        if (opSignal.aborted) throw new DOMException('已取消', 'AbortError');
        const exact = data.items.filter(item => item.code?.toLocaleLowerCase() === code.toLocaleLowerCase());
        if (exact.length === 1) return exact[0]!;
        if (page * 20 >= data.exactTotal || data.items.length === 0) return null;
      }
    };
    try {
      const results = await runBoundedReads(codes, signal, async (code, _idx, opSignal) => {
        const hit = await lookupExact(code, code, opSignal);
        if (hit) return { code, hit };
        const upper = code.toUpperCase();
        if (upper !== code) {
          const retryHit = await lookupExact(code, upper, opSignal);
          if (retryHit) return { code, hit: retryHit };
        }
        return { code, hit: null as ProductManagementCandidate | null };
      });
      if (signal.aborted) return { matchedIds: [], unmatchedCodes: [] };
      const hits = results.map(r => r.hit).filter((x): x is ProductManagementCandidate => x !== null);
      const unmatchedCodes = results.filter(r => r.hit === null).map(r => r.code);
      const deduped = [...new Map(hits.map(item => [item.id, item])).values()];
      mergeChoices(deduped.map(toChoice));
      if (unmatchedCodes.length > 0) {
        p.onBatchFeedback?.(`${unmatchedCodes.length} 个款号未匹配，已跳过`);
      }
      return { matchedIds: deduped.map(x => x.id), unmatchedCodes };
    } catch (err) {
      if (!signal.aborted && isAccessDeniedError(err)) p.denied(err);
      throw err;
    }
  }, [catalogSnap, showSupplier, showYear, p.reader, p.scope, p.denied, p.onBatchFeedback, pool, mergeChoices]);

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
        p.productReader.readProductSpecifications(req).catch(err => { if (isAccessDeniedError(err)) throw err; return null; }),
        p.productReader.readProductImages(req).catch(err => { if (isAccessDeniedError(err)) throw err; return null; }),
      ]);
      const code = basics?.code ?? '';
      const { flatUrls, groups } = groupRetouchedImages(code, images?.images);
      const attrs: Record<string, string> = {};
      if (showYear && basics?.yearLabel) attrs['年份'] = basics.yearLabel;
      if (basics?.thickness) attrs['厚薄'] = basics.thickness;
      if (basics?.collarPantsType) attrs['领型 / 裤型'] = basics.collarPantsType;
      return {
        id,
        styleCode: code,
        name: basics?.name ?? '',
        systemCode: basics?.systemCode ?? '',
        ...(basics?.categoryLabel ? { category: basics.categoryLabel } : {}),
        ...(basics?.retailPrice ? { retailPrice: basics.retailPrice } : {}),
        ...(basics?.seasonLabel ? { season: basics.seasonLabel } : {}),
        ...(showSupplier && basics?.supplierLabel ? { supplier: basics.supplierLabel } : {}),
        ...(specs?.colors?.length ? { colors: specs.colors.map(c => c.label) } : {}),
        ...(specs?.fits?.length ? { fit: specs.fits.map(f => f.label).join(' / ') } : {}),
        ...(flatUrls.length ? { photos: flatUrls } : {}),
        ...(groups.length ? { photoGroups: groups } : {}),
        ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
      };
    } catch (err) {
      if (!signal.aborted && isAccessDeniedError(err)) p.denied(err);
      throw err;
    }
  }, [catalogSnap, p.productReader, p.scope, p.denied, showSupplier, showYear]);

  const products = useMemo(() => [...cache.values()], [cache]);
  return { products, cacheRef, searchPage, resolveBatchCodes, readDetail };
}

export function pickCoverThumbnailUrl(images: readonly ProductImageSummary[] | undefined): string | null {
  if (!images?.length) return null;
  for (const role of ['MAIN', 'WHITE_BACKGROUND', 'DETAIL', 'HANG_TAG', 'COLOR'] as const) {
    const found = images.find(img => img.role === role && img.thumbnailUrl);
    if (found?.thumbnailUrl) return found.thumbnailUrl;
  }
  return images.find(img => img.thumbnailUrl)?.thumbnailUrl ?? null;
}
