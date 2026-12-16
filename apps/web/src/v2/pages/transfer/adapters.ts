import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InventoryReader, Selection } from '../../../inventory/contracts.ts';
import type { ProductBasics, ProductImageSummary, ProductReadOnlyReader, ProductSpecifications } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import type { TransferWarehouse, TransferWarehouseReader } from '../../../transfers/contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { ProductChoice, ProductPhotoGroup, ProductPhotoRole, UiProductSearchPageResult, WarehouseOptions } from '../../ui/index.ts';
import {
  catalogProductToChoice,
  readCatalogProductDetailFast,
  searchCatalogPageChoices,
  useCatalogBootstrapSnapshot,
} from '../../ui/use-catalog-bootstrap.ts';
import {
  findMainWarehouseId,
  inferWarehouseCity,
  inferWarehouseInitials,
  inferWarehouseProvince,
  isSameResponsibleHall,
  orderedResponsibleStaff,
} from '../../ui/warehouse-region.ts';

export {
  findMainWarehouseId,
  inferWarehouseCity,
  inferWarehouseInitials,
  inferWarehouseProvince,
  isSameResponsibleHall,
  orderedResponsibleStaff,
};

export function normalizeTransferQuantityInput(raw: string): string {
  const trimmed = raw.trim();
  return trimmed === '' ? '' : /^0+$/.test(trimmed) ? '0' : /^0+[1-9]\d*$/.test(trimmed) ? trimmed.replace(/^0+/, '') : raw;
}

const RETOUCHED_ROLES: readonly { role: ProductPhotoRole; label: string }[] = [
  { role: 'MAIN', label: '主图' },
  { role: 'WHITE_BACKGROUND', label: '白底图' },
  { role: 'HANG_TAG', label: '吊牌图' },
  { role: 'DETAIL', label: '详情图' },
];

export function groupRetouchedImages(styleCode: string, images: readonly ProductImageSummary[] | undefined): {
  groups: ProductPhotoGroup[];
  flatUrls: string[];
  imageIdByUrl: Map<string, string>;
} {
  const imageIdByUrl = new Map<string, string>();
  const groups: ProductPhotoGroup[] = [];
  const flatUrls: string[] = [];
  if (!images?.length) return { groups, flatUrls, imageIdByUrl };

  for (const { role, label } of RETOUCHED_ROLES) {
    const matched = images.filter(img => img.role === role);
    if (!matched.length) continue;
    groups.push({
      role,
      label,
      photos: matched.map((img, idx) => {
        imageIdByUrl.set(img.thumbnailUrl, img.id);
        flatUrls.push(img.thumbnailUrl);
        return {
          url: img.thumbnailUrl,
          label: img.label || `${styleCode} · ${label} ${idx + 1}`,
          filename: `${styleCode}_${label}_${idx + 1}.jpg`,
        };
      }),
    });
  }
  return { groups, flatUrls, imageIdByUrl };
}

export function useTransferWarehouses(p: {
  reader: TransferWarehouseReader;
  scope: ReadScope;
  hallId: string | null;
  denied: (error: HttpQueryError) => void;
}) {
  const catalogSnap = useCatalogBootstrapSnapshot(p.scope.identity.accountId);
  const [remoteWarehouses, setRemoteWarehouses] = useState<readonly TransferWarehouse[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!p.scope.active || catalogSnap) {
      setLoading(false);
      setError(false);
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setLoading(true);
    setError(false);
    void (async () => {
      try {
        const all: TransferWarehouse[] = [];
        for (let page = 1; page <= 20; page++) {
          const res = await p.reader.readWarehouses({
            parameters: { search: '', selectedIds: [], page, pageSize: 100 },
            signal,
            identity: p.scope.identity,
            routeInstanceId: p.scope.routeInstanceId,
            entityId: null,
          });
          if (signal.aborted) return;
          all.push(...res.items);
          if (BigInt(all.length) >= BigInt(res.exactTotal) || res.items.length === 0) break;
        }
        if (!signal.aborted) {
          setRemoteWarehouses([...new Map(all.map(w => [w.id, w])).values()]);
        }
      } catch (err) {
        if (!signal.aborted) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
            p.denied(err);
          } else {
            setError(true);
          }
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    })();
    return () => ctrl.abort();
  }, [p.reader, p.scope, p.denied, attempt, catalogSnap]);

  const warehouses = catalogSnap ? catalogSnap.transferWarehouses : remoteWarehouses;

  const byId = useMemo(() => new Map(warehouses.map(w => [w.id, w])), [warehouses]);

  const warehouseOptions = useMemo<WarehouseOptions>(() => {
    const empWh = p.hallId ? warehouses.find(w => w.hallId === p.hallId) : undefined;
    const mainWarehouseId = findMainWarehouseId(warehouses);
    return {
      employeeWarehouseId: empWh?.id ?? '',
      ...(mainWarehouseId ? { mainWarehouseId } : {}),
      warehouses: warehouses.map(w => {
        const province = inferWarehouseProvince(w.name, w.hallName);
        const city = inferWarehouseCity(w.name, w.hallName);
        return {
          id: w.id,
          name: w.name,
          ...(province ? { province } : {}),
          city,
          initials: inferWarehouseInitials(w.name, city, w.hallName),
        };
      }),
    };
  }, [warehouses, p.hallId]);

  return { warehouses, byId, warehouseOptions, loading, error, retry: () => setAttempt(n => n + 1) };
}

export function useRemoteProductSearch(p: {
  inventoryReader: InventoryReader;
  productReader: ProductReadOnlyReader;
  scope: ReadScope;
  selected: readonly Selection[];
  denied: (error: HttpQueryError) => void;
}) {
  const catalogSnap = useCatalogBootstrapSnapshot(p.scope.identity.accountId);
  const [cache, setCache] = useState<ReadonlyMap<string, ProductChoice>>(() => new Map());
  const showSupplier = canViewProductSupplier(p.scope.identity);
  const showYear = canViewProductYear(p.scope.identity);

  useEffect(() => {
    if (!p.selected.length) return;
    setCache(prev => {
      let changed = false;
      const next = new Map(prev);
      for (const s of p.selected) {
        const hit = catalogSnap?.productById.get(s.id);
        if (hit && (!next.has(s.id) || next.get(s.id)?.category === undefined)) {
          next.set(s.id, catalogProductToChoice(hit, showSupplier, showYear));
          changed = true;
        } else if (!next.has(s.id)) {
          const parts = s.label.trim().split(/\s+/);
          const styleCode = parts[0] || s.label;
          const name = parts.slice(1).join(' ') || s.label;
          next.set(s.id, { id: s.id, styleCode, name, systemCode: '' });
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [p.selected, catalogSnap, showSupplier, showYear]);

  const searchPage = useMemo(() => {
    const fn = async (term: string, page: number, abortSignal: AbortSignal): Promise<UiProductSearchPageResult> => {
      if (catalogSnap) {
        const { choices, result } = searchCatalogPageChoices(catalogSnap, term, page, true, showSupplier, showYear);
        if (choices.length) {
          setCache(prev => {
            let changed = false;
            const next = new Map(prev);
            for (const c of choices) {
              if (next.get(c.id)?.category === undefined || next.get(c.id)?.styleCode !== c.styleCode) {
                next.set(c.id, c);
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
        return result;
      }
      const signal = AbortSignal.any([p.scope.signal, abortSignal]);
      try {
        const res = await p.inventoryReader.readCandidates({
          parameters: {
            kind: 'product',
            search: term,
            page,
            pageSize: 20,
            selectedIds: [],
            categoryIds: [],
            includeDisabled: true,
          },
          signal,
          identity: p.scope.identity,
          routeInstanceId: p.scope.routeInstanceId,
          entityId: null,
        });
        if (signal.aborted) return { ids: [], hasMore: false };
        setCache(prev => {
          const next = new Map(prev);
          for (const item of res.items) {
            const parts = item.label.trim().split(/\s+/);
            const styleCode = item.code || parts[0] || item.label;
            const name = item.name || parts.slice(1).join(' ') || item.label;
            const existing = next.get(item.id);
            next.set(item.id, {
              ...existing,
              id: item.id,
              styleCode,
              name,
              systemCode: existing?.systemCode ?? '',
              ...(item.disabled !== undefined ? { disabled: item.disabled } : {}),
            });
          }
          return next;
        });
        const totalBig = BigInt(res.exactTotal);
        const totalNum = Number(res.exactTotal);
        return {
          ids: res.items.map(item => item.id),
          hasMore: BigInt(page) * 20n < totalBig && res.items.length > 0,
          ...(Number.isSafeInteger(totalNum) ? { total: totalNum } : {}),
        };
      } catch (err) {
        if (!signal.aborted && err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) {
          p.denied(err);
        }
        throw err;
      }
    };
    return Object.assign(fn, { instant: Boolean(catalogSnap) });
  }, [catalogSnap, showSupplier, showYear, p.inventoryReader, p.scope, p.denied]);

  const searchIds = useCallback(async (term: string, abortSignal: AbortSignal): Promise<readonly string[]> => {
    const res = await searchPage(term, 1, abortSignal);
    return res.ids;
  }, [searchPage]);

  const readDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    if (catalogSnap) {
      const fast = await readCatalogProductDetailFast(catalogSnap, id, p.productReader, p.scope, signal, showSupplier, showYear, groupRetouchedImages);
      if (fast) return fast;
    }
    const req = { parameters: { productId: id }, signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: id };
    const [basics, specs, images] = await Promise.all([
      p.productReader.readProductBasics(req),
      p.productReader.readProductSpecifications(req).catch(() => null),
      p.productReader.readProductImages(req).catch(() => null),
    ]);
    const code = basics?.code ?? '';
    const { flatUrls, groups } = groupRetouchedImages(code, images?.images);
    const attrs: Record<string, string> = {};
    if (showYear) attrs['年份'] = basics?.yearLabel ?? '';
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
      ...(showSupplier ? { supplier: basics?.supplierLabel ?? '' } : {}),
      ...(specs?.colors?.length ? { colors: specs.colors.map(c => c.label) } : {}),
      ...(specs?.fits?.length ? { fit: specs.fits.map(f => f.label).join(' / ') } : {}),
      ...(flatUrls.length ? { photos: flatUrls } : {}),
      ...(groups.length ? { photoGroups: groups } : {}),
      ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
    };
  }, [catalogSnap, p.productReader, p.scope, showSupplier, showYear]);

  const products = useMemo(() => [...cache.values()], [cache]);
  return { products, cache, searchIds, searchPage, readDetail };
}

export interface ProductArchiveData {
  basics: ProductBasics | null;
  specs: ProductSpecifications | null;
  groups: ProductPhotoGroup[];
  imageIdByUrl: Map<string, string>;
  loading: boolean;
  error: boolean;
}

interface ScopedProductArchiveState extends ProductArchiveData {
  productId: string | null;
}

const EMPTY_IMAGE_ID_MAP = new Map<string, string>();

export function useProductArchive(p: {
  productId: string | null;
  productReader: ProductReadOnlyReader;
  scope: ReadScope;
  denied: (error: HttpQueryError) => void;
}): ProductArchiveData & { retry: () => void; downloadAll: (items: { url: string; filename: string }[]) => Promise<void> } {
  const [state, setState] = useState<ScopedProductArchiveState>({
    productId: null,
    basics: null,
    specs: null,
    groups: [],
    imageIdByUrl: new Map(),
    loading: false,
    error: false,
  });
  const [attempt, setAttempt] = useState(0);
  const idMapRef = useRef<{ productId: string | null; map: Map<string, string> }>({ productId: null, map: new Map() });

  useEffect(() => {
    if (!p.productId || !p.scope.active) {
      idMapRef.current = { productId: null, map: new Map() };
      setState({ productId: null, basics: null, specs: null, groups: [], imageIdByUrl: new Map(), loading: false, error: false });
      return;
    }
    const productId = p.productId;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    idMapRef.current = { productId, map: new Map() };
    setState({ productId, basics: null, specs: null, groups: [], imageIdByUrl: new Map(), loading: true, error: false });
    void (async () => {
      const req = { parameters: { productId }, signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: productId };
      let accessErr: HttpQueryError | null = null;
      const safePart = async <T,>(task: Promise<T>): Promise<{ ok: true; data: T } | { ok: false }> => {
        try {
          return { ok: true, data: await task };
        } catch (err) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind) && !accessErr) {
            accessErr = err;
          }
          return { ok: false };
        }
      };
      const [basicsRes, specsRes, imagesRes] = await Promise.all([
        safePart(p.productReader.readProductBasics(req)),
        safePart(p.productReader.readProductSpecifications(req)),
        safePart(p.productReader.readProductImages(req)),
      ]);
      if (signal.aborted) return;
      if (accessErr) {
        p.denied(accessErr);
        return;
      }
      if (!basicsRes.ok && !specsRes.ok && !imagesRes.ok) {
        idMapRef.current = { productId, map: new Map() };
        setState({ productId, basics: null, specs: null, groups: [], imageIdByUrl: new Map(), loading: false, error: true });
        return;
      }
      const basics = basicsRes.ok ? basicsRes.data : null;
      const specs = specsRes.ok ? specsRes.data : null;
      const images = imagesRes.ok ? imagesRes.data : null;
      const { groups, imageIdByUrl } = groupRetouchedImages(basics?.code ?? '', images?.images);
      idMapRef.current = { productId, map: imageIdByUrl };
      setState({ productId, basics, specs, groups, imageIdByUrl, loading: false, error: false });
    })();
    return () => ctrl.abort();
  }, [p.productId, p.productReader, p.scope, attempt]);

  const downloadAll = useCallback(async (items: { url: string; filename: string }[]) => {
    if (!p.productId || !p.scope.active) return;
    const productId = p.productId;
    for (let i = 0; i < items.length; i++) {
      if (idMapRef.current.productId !== productId || !p.scope.active) return;
      const item = items[i]!;
      let targetUrl = item.url;
      const imageId = idMapRef.current.map.get(item.url);
      if (imageId) {
        try {
          const orig = await p.productReader.readProductImage({
            parameters: { productId, imageId },
            signal: p.scope.signal,
            identity: p.scope.identity,
            routeInstanceId: p.scope.routeInstanceId,
            entityId: productId,
          });
          if (orig.url) targetUrl = orig.url;
        } catch {
          // Fallback to thumbnailUrl if original image fetch fails
        }
      }
      if (idMapRef.current.productId !== productId || !p.scope.active) return;
      const link = document.createElement('a');
      link.href = targetUrl;
      link.download = item.filename;
      link.rel = 'noopener';
      document.body.append(link);
      link.click();
      link.remove();
      await new Promise(resolve => window.setTimeout(resolve, 120));
    }
  }, [p.productId, p.productReader, p.scope]);

  const matchesCurrent = Boolean(p.productId && state.productId === p.productId);
  const current: ProductArchiveData = matchesCurrent
    ? {
        basics: state.basics,
        specs: state.specs,
        groups: state.groups,
        imageIdByUrl: state.imageIdByUrl,
        loading: state.loading,
        error: state.error,
      }
    : {
        basics: null,
        specs: null,
        groups: [],
        imageIdByUrl: EMPTY_IMAGE_ID_MAP,
        loading: Boolean(p.productId && p.scope.active),
        error: false,
      };

  return { ...current, retry: () => setAttempt(n => n + 1), downloadAll };
}
