import type { CatalogBarcodeIndex } from '../../../../packages/application/src/catalog-bootstrap-ports.ts';
import type { CurrentFormProduct, CurrentFormSku } from '../../../../packages/application/src/current-form-ports.ts';
import type { DictionarySizeGroup } from '../../../../packages/application/src/dictionary-read-ports.ts';
import { entityId } from '../../../../packages/domain/src/values.ts';
import type { HydratedCatalogSnapshot } from './bootstrap-client.ts';

export type BarcodeIndex = CatalogBarcodeIndex;

export interface HotProduct {
  readonly product: CurrentFormProduct; readonly skus: readonly CurrentFormSku[];
}
export interface HotScan extends HotProduct {
  readonly state: 'FOUND'; readonly barcode: string; readonly sku: CurrentFormSku;
  // The compact response carries no binding primary key.
  readonly binding: { readonly id: null; readonly kind: 'MAIN' | 'CONFIRMED_OLD' };
}

function* indexSteps(snapshot: HydratedCatalogSnapshot, data: BarcodeIndex, groups: readonly DictionarySizeGroup[]) {
  const products = new Map<string, HotProduct>();
  const byId = new Map<string, CurrentFormSku>();
  const byProduct = new Map<string, CurrentFormSku[]>();
  const invalid = new Set<string>();
  const coordinates = new Set<string>();
  const main = new Map<string, string | null>();
  const codes = new Map<string, string>();
  let processed = 0;
  for (const row of data.skus) {
    if (++processed % 500 === 0) yield;
    if (main.has(row.id)) throw new TypeError('Duplicate SKU');
    main.set(row.id, row.mainBarcode);
    const item = snapshot.productById.get(row.productId);
    if (!item || item.disabled || row.enabled !== true) continue;
    const group = item.sizeGroupId;
    if (row.usable !== true || item.minimumPrice === undefined || !group || !row.colorId || !row.fitId || !row.sizeId || !row.colorName || !row.fitName || !row.sizeName) {
      invalid.add(item.id);
      continue;
    }
    if (row.skuCode) codes.set(item.id, (codes.get(item.id) ?? '') + '\0' + row.skuCode.toLowerCase());
    const sku: CurrentFormSku = Object.freeze({
      id: entityId('sku', row.id), skuCode: row.skuCode ?? '',
      productId: entityId('product', item.id), productCode: item.styleCode, productName: item.name,
      colorId: entityId('color', row.colorId), colorName: row.colorName,
      standardFit: row.standardFit, fitId: entityId('fit', row.fitId), fitName: row.fitName,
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
    if (++processed % 500 === 0) yield;
    if (invalid.has(id)) continue;
    const item = snapshot.productById.get(id)!;
    const product: CurrentFormProduct = Object.freeze({
      id: skus[0]!.productId, code: item.styleCode, name: item.name, sizeGroupId: skus[0]!.sizeGroupId,
      ...(item.categoryId ? { category: Object.freeze({ id: entityId('category', item.categoryId), label: item.category || null }) } : {}),
      retailPrice: item.retailPrice || null, minimumPrice: item.minimumPrice!, minimumPriceAvailability: 'UNAVAILABLE',
    });
    products.set(id, { product, skus: Object.freeze(skus) });
  }
  const hits = new Map<string, HotScan | null>();
  for (const row of data.barcodes) {
    if (++processed % 500 === 0) yield;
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
  for (const [code, hit] of hits) {
    if (++processed % 500 === 0) yield;
    if (!hit) continue;
    const id = hit.product.id;
    codes.set(id, (codes.get(id) ?? '') + '\0' + code.toLowerCase());
  }
  return { groups, codes, product: (id: string) => products.get(id), scan: (code: string) => hits.get(code) ? { ...hits.get(code)! } : null };
}

export function buildHotIndex(...args: Parameters<typeof indexSteps>) {
  const steps = indexSteps(...args);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

export async function buildHotIndexAsync(signal: AbortSignal, ...args: Parameters<typeof indexSteps>) {
  const steps = indexSteps(...args);
  const scheduler = (globalThis as { scheduler?: { yield(): Promise<void> } }).scheduler;
  for (;;) {
    signal.throwIfAborted();
    const step = steps.next();
    if (step.done) return step.value;
    await (scheduler?.yield?.() ?? new Promise(resolve => setTimeout(resolve, 0)));
  }
}

export type HotIndex = ReturnType<typeof buildHotIndex>;
export interface StoredIndex { stamp: string; baseStamp: string; data: BarcodeIndex }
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
