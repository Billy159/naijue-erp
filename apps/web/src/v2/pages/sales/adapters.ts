import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InventoryReader, Selection } from '../../../inventory/contracts.ts';
import type { ProductBasics, ProductImageSummary, ProductReadOnlyReader, ProductSpecifications } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import type { SalesReference, SalesReferenceKind, SalesReferenceReader } from '../../../sales/contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { ProductChoice, ProductPhotoGroup, ProductPhotoRole, UiFilterChoice, UiProductSearchPageResult, WarehouseOptions } from '../../ui/index.ts';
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
import type { V2SalesStaffOption } from './session.ts';

export {
  findMainWarehouseId,
  inferWarehouseCity,
  inferWarehouseInitials,
  inferWarehouseProvince,
  isSameResponsibleHall,
  orderedResponsibleStaff,
};

const RETOUCHED_ROLES: readonly { role: ProductPhotoRole; label: string }[] = [
  { role: 'MAIN', label: '主图' },
  { role: 'WHITE_BACKGROUND', label: '白底图' },
  { role: 'HANG_TAG', label: '吊牌图' },
  { role: 'DETAIL', label: '详情图' },
];

export function groupSalesRetouchedImages(styleCode: string, images: readonly ProductImageSummary[] | undefined): {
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

/** Load filter candidates for hall / salesperson / customer / warehouse from /sales/references/query. */
export function useSalesFilterReferences(p: {
  reader: SalesReferenceReader;
  scope: ReadScope;
  kind: SalesReferenceKind;
  enabled?: boolean;
  denied: (error: HttpQueryError) => void;
}) {
  const enabled = p.enabled ?? true;
  const [items, setItems] = useState<readonly SalesReference[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!p.scope.active || !enabled) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([p.scope.signal, ctrl.signal]);
    setLoading(true);
    setError(false);
    void (async () => {
      try {
        const all: SalesReference[] = [];
        for (let page = 1; page <= 50; page++) {
          const res = await p.reader.readReferences({
            parameters: { kind: p.kind, search: '', page, pageSize: 20 },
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
          setItems([...new Map(all.map(item => [item.id, item])).values()]);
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
  }, [p.reader, p.scope, p.kind, p.denied, enabled, attempt]);

  const byId = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
  return { items, byId, loading, error, retry: () => setAttempt(n => n + 1) };
}

/** Build ordered hall choices with city meta on right: 本厅置顶 -> 浙江 -> 杭州 -> 多立方最上 -> 其他城市. */
export function buildSalesHallChoices(
  halls: readonly { readonly id: string; readonly name: string }[],
  currentHallId: string | null,
): UiFilterChoice[] {
  const enriched = halls.map(h => {
    const province = inferWarehouseProvince(h.name);
    const city = inferWarehouseCity(h.name);
    const isZj = province === '浙江' || (!province && city === '杭州');
    return {
      id: h.id,
      name: h.name,
      isMine: Boolean(currentHallId && h.id === currentHallId),
      provinceRank: isZj ? 0 : province ? 1 : 2,
      province: isZj ? '浙江' : province,
      isHangzhou: city === '杭州',
      isMain: h.name.includes('多立方'),
      city,
      initials: inferWarehouseInitials(h.name, city),
    };
  });

  enriched.sort((a, b) =>
    Number(b.isMine) - Number(a.isMine)
    || a.provinceRank - b.provinceRank
    || a.province.localeCompare(b.province, 'zh-CN')
    || Number(b.isHangzhou) - Number(a.isHangzhou)
    || Number(b.isMain) - Number(a.isMain)
    || a.city.localeCompare(b.city, 'zh-CN')
    || a.name.localeCompare(b.name, 'zh-CN'),
  );

  return enriched.map(item => ({
    value: item.id,
    label: item.name,
    ...(item.city ? { meta: item.city } : {}),
    ...(item.isMine ? { badge: '本厅' } : {}),
    search: `${item.name} ${item.province} ${item.city} ${item.initials}${item.isMine ? ' 本厅' : ''}`,
  }));
}

/** Build ordered UiWarehousePicker options from sales warehouse references. */
export function buildSalesWarehousePickerOptions(
  warehouses: readonly { readonly id: string; readonly name: string; readonly hallId?: string | null; readonly hallName?: string | null }[],
  hallId: string | null,
): WarehouseOptions {
  const empWh = hallId ? warehouses.find(w => w.hallId === hallId) : undefined;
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
}

/** Build ordered staff choices: same-hall staff pinned on top with badge and hall name on right. */
export function buildSalesStaffChoices(
  staffList: readonly V2SalesStaffOption[],
  options: { readonly currentEmployeeId?: string | null; readonly currentHallId?: string | null },
  retained?: { readonly id: string; readonly name: string } | null,
): UiFilterChoice[] {
  const sorted = orderedResponsibleStaff(staffList, options);
  const mapped: UiFilterChoice[] = sorted.map(st => {
    const hallText = st.hallName?.trim() || '总部';
    const recommended = isSameResponsibleHall(st, options);
    return {
      value: st.id,
      label: st.name,
      meta: hallText,
      search: `${st.name} ${hallText}${recommended ? ' 本厅 推荐' : ''}`,
      ...(recommended ? { badge: '本厅推荐' } : {}),
    };
  });
  if (retained && !staffList.some(st => st.id === retained.id)) {
    return [
      { value: retained.id, label: retained.name, meta: '已留存', search: retained.name },
      ...mapped,
    ];
  }
  return mapped;
}

/** Remote product picker for sales list filter (single select, paginated, does not allow selecting disabled products). */
export function useSalesRemoteProductSearch(p: {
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

  const readDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    if (catalogSnap) {
      const fast = await readCatalogProductDetailFast(catalogSnap, id, p.productReader, p.scope, signal, showSupplier, showYear, groupSalesRetouchedImages);
      if (fast) return fast;
    }
    const req = { parameters: { productId: id }, signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: id };
    const [basics, specs, images] = await Promise.all([
      p.productReader.readProductBasics(req),
      p.productReader.readProductSpecifications(req).catch(() => null),
      p.productReader.readProductImages(req).catch(() => null),
    ]);
    const code = basics?.code ?? '';
    const { flatUrls, groups } = groupSalesRetouchedImages(code, images?.images);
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
  return { products, cache, searchPage, readDetail };
}

export interface SalesProductArchiveData {
  basics: ProductBasics | null;
  specs: ProductSpecifications | null;
  groups: ProductPhotoGroup[];
  imageIdByUrl: Map<string, string>;
  loading: boolean;
  error: boolean;
}

const EMPTY_IMAGE_ID_MAP = new Map<string, string>();

export function useSalesProductArchive(p: {
  productId: string | null;
  productReader: ProductReadOnlyReader;
  scope: ReadScope;
  denied: (error: HttpQueryError) => void;
}): SalesProductArchiveData & { retry: () => void; downloadAll: (items: { url: string; filename: string }[]) => Promise<void> } {
  const [state, setState] = useState<SalesProductArchiveData & { productId: string | null }>({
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
        try { return { ok: true, data: await task }; }
        catch (err) {
          if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind) && !accessErr) accessErr = err;
          return { ok: false };
        }
      };
      const [basicsRes, specsRes, imagesRes] = await Promise.all([
        safePart(p.productReader.readProductBasics(req)),
        safePart(p.productReader.readProductSpecifications(req)),
        safePart(p.productReader.readProductImages(req)),
      ]);
      if (signal.aborted) return;
      if (accessErr) { p.denied(accessErr); return; }
      if (!basicsRes.ok && !specsRes.ok && !imagesRes.ok) {
        idMapRef.current = { productId, map: new Map() };
        setState({ productId, basics: null, specs: null, groups: [], imageIdByUrl: new Map(), loading: false, error: true });
        return;
      }
      const basics = basicsRes.ok ? basicsRes.data : null;
      const specs = specsRes.ok ? specsRes.data : null;
      const images = imagesRes.ok ? imagesRes.data : null;
      const { groups, imageIdByUrl } = groupSalesRetouchedImages(basics?.code ?? '', images?.images);
      idMapRef.current = { productId, map: imageIdByUrl };
      setState({ productId, basics, specs, groups, imageIdByUrl, loading: false, error: false });
    })();
    return () => ctrl.abort();
  }, [p.productId, p.productReader, p.scope, attempt, p.denied]);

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
        } catch { /* fallback to thumbnail */ }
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
  const current: SalesProductArchiveData = matchesCurrent
    ? { basics: state.basics, specs: state.specs, groups: state.groups, imageIdByUrl: state.imageIdByUrl, loading: state.loading, error: state.error }
    : { basics: null, specs: null, groups: [], imageIdByUrl: EMPTY_IMAGE_ID_MAP, loading: Boolean(p.productId && p.scope.active), error: false };

  return { ...current, retry: () => setAttempt(n => n + 1), downloadAll };
}
