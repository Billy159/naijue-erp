import type { CurrentFormProduct, CurrentFormSku } from '../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../packages/application/src/dictionary-read-ports.ts';
import { entityId } from '../../../../packages/domain/src/values.ts';
import type { HydratedCatalogSnapshot } from './bootstrap-client.ts';

export interface BarcodeIndex {
  readonly skus: readonly {
    id: string; productId: string; colorId: string | null; fitId: string | null; sizeId: string | null;
    colorName: string; fitName: string; sizeName: string; mainBarcode: string | null; enabled: boolean;
    skuCode?: string;
  }[];
  readonly barcodes: readonly {
    barcode: string; skuId: string; productId: string; kind: 'MAIN' | 'LEGACY'; enabled: boolean;
  }[];
}

export interface HotProduct {
  readonly product: CurrentFormProduct;
  readonly skus: readonly CurrentFormSku[];
}
export interface HotScan extends HotProduct {
  readonly state: 'FOUND';
  readonly barcode: string;
  readonly sku: CurrentFormSku;
  // The compact response carries no binding primary key.
  readonly binding: { readonly id: null; readonly kind: 'MAIN' | 'CONFIRMED_OLD' };
}

export function buildHotIndex(snapshot: HydratedCatalogSnapshot, data: BarcodeIndex, groups: readonly DictionarySizeGroup[]) {
  // A size can be shared by several groups. Only a unique intersection
  // across the style's complete set of active sizes identifies its group.
  const memberships = new Map<string, string[]>();
  for (const group of groups) for (const size of group.sizes) {
    const ids = memberships.get(size.id) ?? [];
    ids.push(group.id);
    memberships.set(size.id, ids);
  }
  const candidates = new Map<string, string[]>();
  for (const row of data.skus) {
    if (!row.enabled || !row.sizeId) continue;
    const ids = memberships.get(row.sizeId) ?? [];
    const previous = candidates.get(row.productId);
    candidates.set(row.productId, previous ? previous.filter(id => ids.includes(id)) : ids);
  }
  const products = new Map<string, HotProduct>();
  const byId = new Map<string, CurrentFormSku>();
  const byProduct = new Map<string, CurrentFormSku[]>();
  const invalid = new Set<string>();
  const coordinates = new Set<string>();
  const main = new Map<string, string | null>();
  for (const row of data.skus) {
    if (main.has(row.id)) throw new TypeError('Duplicate SKU');
    main.set(row.id, row.mainBarcode);
    const item = snapshot.productById.get(row.productId);
    if (!item || item.disabled || row.enabled !== true) continue;
    const ids = candidates.get(row.productId);
    const group = ids?.length === 1 ? ids[0] : undefined;
    if (!group || !row.colorId || !row.fitId || !row.sizeId || !row.colorName || !row.fitName || !row.sizeName) {
      invalid.add(item.id);
      continue;
    }
    const sku: CurrentFormSku = Object.freeze({
      id: entityId('sku', row.id), skuCode: row.skuCode ?? '',
      productId: entityId('product', item.id), productCode: item.styleCode, productName: item.name,
      colorId: entityId('color', row.colorId), colorName: row.colorName,
      fitId: entityId('fit', row.fitId), fitName: row.fitName,
      sizeId: entityId('size', row.sizeId), sizeName: row.sizeName,
      sizeGroupId: entityId('sizeGroup', group), barcodeAvailability: 'UNAVAILABLE',
    });
    const coordinate = [sku.productId, sku.colorId, sku.fitId, sku.sizeId].join(':');
    if (coordinates.has(coordinate)) invalid.add(item.id);
    coordinates.add(coordinate);
    byId.set(row.id, sku);
    const list = byProduct.get(item.id) ?? [];
    list.push(sku);
    byProduct.set(item.id, list);
  }
  for (const [id, skus] of byProduct) {
    if (invalid.has(id)) continue;
    const item = snapshot.productById.get(id)!;
    const product: CurrentFormProduct = Object.freeze({
      id: skus[0]!.productId, code: item.styleCode, name: item.name, sizeGroupId: skus[0]!.sizeGroupId,
      retailPrice: item.retailPrice || null, minimumPriceAvailability: 'UNAVAILABLE',
    });
    products.set(id, { product, skus: Object.freeze(skus) });
  }
  const hits = new Map<string, HotScan | null>();
  const codes = new Map<string, string>();
  for (const row of data.barcodes) {
    const code = row.barcode;
    if (!code || hits.has(code)) { hits.set(code, null); continue; }
    hits.set(code, null);
    const sku = byId.get(row.skuId), info = products.get(row.productId);
    if (!sku || !info || sku.productId !== row.productId || row.enabled !== true) continue;
    if (row.kind !== 'MAIN' && row.kind !== 'LEGACY') continue;
    if (row.kind === 'MAIN' && main.get(row.skuId) !== code) continue;
    hits.set(code, { ...info, state: 'FOUND', barcode: code, sku,
      binding: { id: null, kind: row.kind === 'MAIN' ? 'MAIN' : 'CONFIRMED_OLD' } });
  }
  for (const [code, hit] of hits) if (hit) {
    const id = hit.product.id;
    codes.set(id, (codes.get(id) ?? '') + '\0' + code.toLowerCase());
  }
  return { groups, codes, product: (id: string) => products.get(id), scan: (code: string) => hits.get(code) ?? null };
}

export type HotIndex = ReturnType<typeof buildHotIndex>;
export interface StoredIndex { stamp: string; data: BarcodeIndex }
let database: Promise<IDBDatabase> | undefined;

// One authenticated scope per browser. Switching scope retires the old record
// in the same transaction. IndexedDB failures never block the HTTP reader.
export async function storedIndex(key: string, value?: StoredIndex | null): Promise<StoredIndex | undefined> {
  try {
    if (typeof indexedDB === 'undefined') return;
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('nj.erp.catalog.v2', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('index');
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => reject(new Error('Storage unavailable'));
    });
    const db = await database;
    return await new Promise<StoredIndex | undefined>((resolve, reject) => {
      const tx = db.transaction('index', value === undefined ? 'readonly' : 'readwrite');
      const store = tx.objectStore('index');
      const read = value === undefined ? store.get(key) : undefined;
      if (value === null) {
        if (key) store.delete(key);
        else store.clear();
      } else if (value) {
        store.clear();
        store.put(value, key);
      }
      tx.oncomplete = () => resolve(read?.result);
      tx.onabort = () => reject(tx.error);
    });
  } catch { return undefined; }
}
