import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InventoryReader, Selection } from '../../../inventory/contracts.ts';
import type { ProductBasics, ProductImageSummary, ProductReadOnlyReader, ProductSpecifications } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { canViewProductSupplier, canViewProductYear } from '../../../products/product-supplier-visibility.ts';
import type { TransferWarehouse, TransferWarehouseReader } from '../../../transfers/contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import type { ProductChoice, ProductPhotoGroup, ProductPhotoRole, UiProductSearchPageResult, WarehouseOptions } from '../../ui/index.ts';

const CITY_RULES: readonly (readonly [RegExp, string, string])[] = [
  [/杭州|丁桥|多立方|下沙|临平|西湖|萧山|滨江|余杭|富阳|临安|建德|桐庐|淳安/, '杭州', 'hz'],
  [/金华|义乌|兰溪|永康|东阳|浦江|武义|磐安/, '金华', 'jh'],
  [/宁波|余姚|宁海|慈溪|奉化|象山/, '宁波', 'nb'],
  [/舟山|普陀|定海|岱山|嵊泗/, '舟山', 'zs'],
  [/台州|临海|温岭|玉环|天台|仙居|三门|椒江|黄岩|路桥/, '台州', 'tz'],
  [/温州|世贸|大西洋|乐清|瑞安|永嘉|苍南|平阳|龙港/, '温州', 'wz'],
  [/绍兴|嵊州|诸暨|新昌|上虞|柯桥/, '绍兴', 'sx'],
  [/嘉兴|海宁|桐乡|平湖|嘉善|海盐/, '嘉兴', 'jx'],
  [/湖州|德清|长兴|安吉/, '湖州', 'huz'],
  [/衢州|江山|龙游|常山|开化/, '衢州', 'qz'],
  [/丽水|龙泉|青田|缙云|遂昌/, '丽水', 'ls'],
  [/合肥|巢湖|肥东|肥西|长丰|庐江/, '合肥', 'hf'],
  [/六安|舒城|霍邱|金寨|霍山/, '六安', 'la'],
  [/芜湖|马鞍山|安庆|蚌埠|阜阳|宣城|铜陵|池州|黄山|滁州|宿州|淮南|淮北|亳州/, '', ''],
  [/无锡|宜兴|江阴/, '无锡', 'wx'],
  [/苏州|昆山|常熟|张家港|太仓/, '苏州', 'sz'],
  [/南京|常州|南通|扬州|镇江|泰州|盐城|徐州|淮安|连云港|宿迁/, '', ''],
  [/上海/, '上海', 'sh'],
];

export function inferWarehouseCity(name: string, hallName?: string | null): string {
  const source = `${name} ${hallName ?? ''}`;
  for (const [pattern, city] of CITY_RULES) {
    const match = pattern.exec(source);
    if (match) return city || match[0];
  }
  const trimmed = name.trim();
  if (/^[\u4e00-\u9fa5]{2}/.test(trimmed)) return trimmed.slice(0, 2);
  return '';
}

export function inferWarehouseInitials(name: string, city: string, hallName?: string | null): string {
  const matched = CITY_RULES.find(([, c]) => c && c === city);
  return `${name} ${city} ${matched?.[2] ?? ''} ${hallName ?? ''}`.toLowerCase();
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
  const [warehouses, setWarehouses] = useState<readonly TransferWarehouse[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!p.scope.active) return;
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
          setWarehouses([...new Map(all.map(w => [w.id, w])).values()]);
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
  }, [p.reader, p.scope, p.denied, attempt]);

  const byId = useMemo(() => new Map(warehouses.map(w => [w.id, w])), [warehouses]);

  const warehouseOptions = useMemo<WarehouseOptions>(() => {
    const empWh = p.hallId ? warehouses.find(w => w.hallId === p.hallId) : undefined;
    return {
      employeeWarehouseId: empWh?.id ?? '',
      warehouses: warehouses.map(w => {
        const city = inferWarehouseCity(w.name, w.hallName);
        return {
          id: w.id,
          name: w.name,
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
  const [cache, setCache] = useState<ReadonlyMap<string, ProductChoice>>(() => new Map());
  const showSupplier = canViewProductSupplier(p.scope.identity);
  const showYear = canViewProductYear(p.scope.identity);

  useEffect(() => {
    if (!p.selected.length) return;
    setCache(prev => {
      let changed = false;
      const next = new Map(prev);
      for (const s of p.selected) {
        if (!next.has(s.id)) {
          const parts = s.label.trim().split(/\s+/);
          const styleCode = parts[0] || s.label;
          const name = parts.slice(1).join(' ') || s.label;
          next.set(s.id, { id: s.id, styleCode, name, systemCode: '' });
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [p.selected]);

  const searchPage = useCallback(async (term: string, page: number, abortSignal: AbortSignal): Promise<UiProductSearchPageResult> => {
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
  }, [p.inventoryReader, p.scope, p.denied]);

  const searchIds = useCallback(async (term: string, abortSignal: AbortSignal): Promise<readonly string[]> => {
    const res = await searchPage(term, 1, abortSignal);
    return res.ids;
  }, [searchPage]);

  const readDetail = useCallback(async (id: string, abortSignal: AbortSignal): Promise<ProductChoice> => {
    const signal = AbortSignal.any([p.scope.signal, abortSignal]);
    const req = { parameters: { productId: id }, signal, identity: p.scope.identity, routeInstanceId: p.scope.routeInstanceId, entityId: id };
    const [basics, specs, images] = await Promise.all([
      p.productReader.readProductBasics(req),
      p.productReader.readProductSpecifications(req).catch(() => null),
      p.productReader.readProductImages(req).catch(() => null),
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
  }, [p.productReader, p.scope, showSupplier, showYear]);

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
