import { useSyncExternalStore } from 'react';
import {
  getCachedProductImages,
  getCatalogBootstrapSnapshot,
  searchCatalogProductsInMemory,
  setCachedProductImages,
  subscribeCatalogBootstrap,
  type HydratedCatalogProduct,
  type HydratedCatalogSnapshot,
} from '../../catalog/bootstrap-client.ts';
import type { ProductImageSummary, ProductReadOnlyReader } from '../../inventory/product-contracts.ts';
import type { ReadScope } from '../../loading/read-scope.ts';
import type { ProductChoice, ProductPhotoGroup, UiProductSearchPageResult } from './ProductPicker.tsx';

export function useCatalogBootstrapSnapshot(accountId: string | null | undefined): HydratedCatalogSnapshot | null {
  const snapshot = useSyncExternalStore(subscribeCatalogBootstrap, () => getCatalogBootstrapSnapshot(accountId), () => null);
  return snapshot?.truncated ? null : snapshot;
}

export function catalogProductToChoice(item: HydratedCatalogProduct, showSupplier: boolean, showYear: boolean): ProductChoice {
  const attrs: Record<string, string> = {};
  if (showYear && item.year) attrs['年份'] = item.year;
  if (item.thickness) attrs['厚薄'] = item.thickness;
  if (item.collarPantsType) attrs['领型 / 裤型'] = item.collarPantsType;
  return {
    id: item.id, styleCode: item.styleCode, name: item.name, systemCode: item.systemCode,
    ...(item.category ? { category: item.category } : {}),
    ...(item.retailPrice ? { retailPrice: item.retailPrice } : {}),
    ...(item.season ? { season: item.season } : {}),
    ...(showSupplier && item.supplier ? { supplier: item.supplier } : {}),
    ...(item.colors.length ? { colors: [...item.colors] } : {}),
    ...(item.fitLabel ? { fit: item.fitLabel } : {}),
    ...(item.disabled ? { disabled: true } : {}),
    ...(Object.keys(attrs).length ? { attributes: attrs } : {}),
  };
}

export function searchCatalogPageChoices(
  snap: HydratedCatalogSnapshot, term: string, page: number, includeDisabled: boolean, showSupplier: boolean, showYear: boolean,
): { readonly choices: readonly ProductChoice[]; readonly result: UiProductSearchPageResult } {
  const res = searchCatalogProductsInMemory(snap, term, page, 20, includeDisabled);
  const choices = res.items.map(item => catalogProductToChoice(item, showSupplier, showYear));
  return { choices, result: { ids: res.items.map(item => item.id), hasMore: res.hasMore, total: res.total } };
}

export function resolveCatalogBatchChoices(
  snap: HydratedCatalogSnapshot, codes: readonly string[], includeDisabled: boolean, showSupplier: boolean, showYear: boolean,
): { readonly matchedChoices: readonly ProductChoice[]; readonly matchedIds: readonly string[]; readonly unmatchedCodes: readonly string[] } {
  const byLowerCode = new Map<string, HydratedCatalogProduct[]>();
  for (const p of snap.products) {
    if (!includeDisabled && p.disabled) continue;
    const list = byLowerCode.get(p.codeLower);
    if (list) list.push(p);
    else byLowerCode.set(p.codeLower, [p]);
  }
  const seenIds = new Set<string>();
  const matchedChoices: ProductChoice[] = [];
  const matchedIds: string[] = [];
  const unmatchedCodes: string[] = [];
  for (const code of codes) {
    const hits = byLowerCode.get(code.toLowerCase());
    if (hits && hits.length === 1) {
      const item = hits[0]!;
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        matchedIds.push(item.id);
        matchedChoices.push(catalogProductToChoice(item, showSupplier, showYear));
      }
    } else {
      unmatchedCodes.push(code);
    }
  }
  return { matchedChoices, matchedIds, unmatchedCodes };
}

export async function readCatalogProductDetailFast(
  snap: HydratedCatalogSnapshot,
  productId: string,
  productReader: ProductReadOnlyReader,
  scope: ReadScope,
  signal: AbortSignal,
  showSupplier: boolean,
  showYear: boolean,
  groupImages: (styleCode: string, images: readonly ProductImageSummary[] | undefined) => {
    readonly groups: ProductPhotoGroup[];
    readonly flatUrls: string[];
  },
): Promise<ProductChoice | null> {
  const item = snap.productById.get(productId);
  if (!item) return null;
  const base = catalogProductToChoice(item, showSupplier, showYear);
  if (!item.hasImages) return base;
  let imgs = getCachedProductImages(snap.stamp, productId);
  if (imgs === undefined) {
    const req = { parameters: { productId }, signal, identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: productId };
    const loaded = await productReader.readProductImages(req).catch(() => null);
    if (signal.aborted) return base;
    imgs = loaded?.images ?? [];
    setCachedProductImages(snap.stamp, productId, imgs);
  }
  const { flatUrls, groups } = groupImages(item.styleCode, imgs);
  return {
    ...base,
    ...(flatUrls.length ? { photos: flatUrls } : {}),
    ...(groups.length ? { photoGroups: groups } : {}),
  };
}
