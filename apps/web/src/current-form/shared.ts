import { CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS, parseCurrentSalesReferenceQuery, parseCurrentTransferWarehouseQuery, parseCurrentFormProductQuery, parseCurrentFormProductSkuQuery, parseCurrentFormSkuBatchQuery, parseCurrentFormBarcodeQuery, type CurrentFormSku, type CurrentFormBarcodeQuery, type CurrentFormBarcodeResult, type CurrentFormPage, type CurrentFormProduct, type CurrentFormProductQuery, type CurrentFormProductSkuQuery, type CurrentFormSkuBatchQuery, type CurrentFormSavedEditSkuBatch, type CurrentFormSavedEditProduct, type CurrentSalesReferenceItem, type CurrentSalesReferenceQuery, type CurrentTransferWarehouse, type CurrentTransferWarehouseQuery } from '../../../../packages/application/src/current-form-ports.ts';
import { parseCatalogueSettingsListQuery, type CatalogueSettingsEntry, type CatalogueSettingsListQuery, type CatalogueSettingsPage } from '../../../../packages/application/src/settings-read-services.ts';
import type { DictionaryListQuery, DictionaryPage, DictionarySizeGroup } from '../../../../packages/application/src/settings-read-services.ts';
import type { EntityId } from '../../../../packages/domain/src/index.ts';
import { createHttpJsonQuery, type HttpQueryOptions } from '../transport/index.ts';

export function currentBusinessDate(now: Date = new Date()): string {
  if (!Number.isFinite(now.getTime())) throw new TypeError('A valid current instant is required.');
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export type DocumentFitChoice = { readonly id: string; readonly name: string };
export type DocumentFitSku = Pick<CurrentFormSku, 'colorId' | 'fitId' | 'fitName'>;

export function standardDocumentFitSkus(skus: readonly CurrentFormSku[]): readonly DocumentFitSku[] {
  const markers = new Map<string, boolean>();
  for (const sku of skus) {
    if (typeof sku.standardFit !== 'boolean' || (markers.has(sku.fitId) && markers.get(sku.fitId) !== sku.standardFit)) return [];
    markers.set(sku.fitId, sku.standardFit);
  }
  return skus.filter(sku => sku.standardFit === true).map(({ colorId, fitId, fitName }) => ({ colorId, fitId, fitName }));
}

export function defaultDocumentFit(skus: readonly DocumentFitSku[], colorId?: string): DocumentFitChoice | null {
  if (!colorId) return null;
  const choices = new Map(skus.filter(sku => sku.colorId === colorId)
    .map(sku => [sku.fitId, { id: sku.fitId, name: sku.fitName }]));
  return choices.size === 1 ? choices.values().next().value ?? null : null;
}

export function documentSpecOptions<T extends Pick<CurrentFormSku, 'fitId' | 'colorId'>>(rows: readonly T[], kind: 'color' | 'fit', selection?: {
  readonly color: Pick<DocumentFitChoice, 'id'> | null; readonly fit: Pick<DocumentFitChoice, 'id'> | null; readonly defaultFit?: Pick<DocumentFitChoice, 'id'> | null;
} | null): readonly T[] {
  if (kind === 'fit') return selection?.color ? rows.filter(row => row.colorId === selection.color!.id) : rows;
  if (!selection?.fit || selection.fit === selection.defaultFit) return rows;
  return rows.filter(row => row.fitId === selection.fit!.id);
}
export type SalesBusinessMode = 'SALE' | 'RETURN_EXCHANGE';
export function salesBusinessMode(type: 'SALE' | 'RETURN' | 'EXCHANGE'): SalesBusinessMode { return type === 'SALE' ? 'SALE' : 'RETURN_EXCHANGE'; }
export function salesBusinessType(mode: SalesBusinessMode): 'SALE' | 'RETURN' {
  if (mode === 'SALE') return 'SALE';
  return 'RETURN';
}

export function isLegacyExchangeSale(document: { readonly header: { readonly businessType: 'SALE' | 'RETURN' | 'EXCHANGE' }; readonly lines: readonly { readonly quantity: string }[] }): boolean {
  return document.header.businessType === 'EXCHANGE'
    || document.header.businessType === 'RETURN' && document.lines.some(row => /^[1-9]\d*$/.test(row.quantity));
}
const decodePage = <T,>(v: unknown): CurrentFormPage<T> => { const r = v as { page: number; pageSize: 20; exactTotal: string; items: readonly T[]; recommendationAvailability?: 'AVAILABLE' | 'UNAVAILABLE' }; return { ...r, exactTotal: BigInt(r.exactTotal) }; };
const withHeader = (o: HttpQueryOptions, k: string, v: string) => createHttpJsonQuery({ ...o, fetch: (i, init) => { const h = new Headers(init.headers); h.set(k, v); return o.fetch(i, { ...init, headers: h }); } });
export function createCurrentFormHttpReader(options: HttpQueryOptions) {
  const http = createHttpJsonQuery(options), customerHttp = withHeader(options, 'x-naijue-current-form-recommendation', 'customer-v1'), selfSalespersonHttp = withHeader(options, 'x-naijue-current-form-salesperson', 'self-v1'), warehouseHttp = withHeader(options, 'x-naijue-current-form-recommendation', 'warehouse-v1');
  return {
    readAuthenticatedSalesperson: (signal: AbortSignal) => selfSalespersonHttp.post('/current-form/sales-references/query', { kind: 'salesperson', hallId: null, search: '', page: 1, pageSize: 20 } as const, signal, v => { const r = decodePage<CurrentSalesReferenceItem>(v); return r.exactTotal === 1n ? r.items[0] ?? null : null; }),
    readFits: (p: CatalogueSettingsListQuery, s: AbortSignal) => http.post('/catalogue-settings-read/fits/query', parseCatalogueSettingsListQuery(p), s, v => v as CatalogueSettingsPage<CatalogueSettingsEntry>),
    readSizeGroups: (p: DictionaryListQuery, s: AbortSignal) => http.post('/dictionary-read/size-groups/query', p, s, v => v as DictionaryPage<DictionarySizeGroup>),
    readBarcode: (p: CurrentFormBarcodeQuery, s: AbortSignal): Promise<CurrentFormBarcodeResult> => http.post('/current-form/barcode/query', parseCurrentFormBarcodeQuery(p), s, v => v as CurrentFormBarcodeResult),
    readSalesReferences: (p: CurrentSalesReferenceQuery, s: AbortSignal) => { const q = parseCurrentSalesReferenceQuery(p); return (q.kind === 'customer' ? customerHttp : q.kind === 'warehouse' ? warehouseHttp : http).post('/current-form/sales-references/query', q, s, v => decodePage<CurrentSalesReferenceItem>(v)); },
    readTransferWarehouses: (p: CurrentTransferWarehouseQuery, s: AbortSignal) => http.post('/current-form/transfer-warehouses/query', parseCurrentTransferWarehouseQuery(p), s, v => { const page = decodePage<CurrentTransferWarehouse>(v); if (page.items.some(w => !w.enabled)) throw new TypeError('Ineligible transfer warehouse'); return page; }),
    readProducts: (p: CurrentFormProductQuery, s: AbortSignal) => http.post('/current-form/products/query', parseCurrentFormProductQuery(p), s, v => decodePage<CurrentFormProduct>(v)),
    readProductSkus: (p: CurrentFormProductSkuQuery, s: AbortSignal) => {
      const q = parseCurrentFormProductSkuQuery(p); let marker: string | null = null;
      return createHttpJsonQuery({ ...options, fetch: async (i, init) => { const h = new Headers(init.headers); h.set('x-naijue-current-form-sku-fit', 'canonical-v1'); const res = await options.fetch(i, { ...init, headers: h }); marker = res.headers.get('x-naijue-standard-fit-skus'); return res; } }).post('/current-form/product-skus/query', q, s, v => {
        const raw = decodePage<CurrentFormSku>(v), items: readonly CurrentFormSku[] = raw.items.map(({ standardFit: _ignored, ...row }) => row as CurrentFormSku);
        const r: CurrentFormPage<CurrentFormSku> = { ...raw, items }, marked = marker === '-' ? [] : typeof marker === 'string' && marker.length <= 20 * 37 ? marker.split(',') : null;
        return !marked || new Set(marked).size !== marked.length || !marked.every(id => r.items.some(row => row.id === id)) ? r : { ...r, items: r.items.map(row => ({ ...row, standardFit: marked.includes(row.id) })) } as CurrentFormPage<CurrentFormSku>;
      });
    },
    readSkuBatch: (p: CurrentFormSkuBatchQuery, s: AbortSignal) => http.post('/current-form/sku-batch/query', parseCurrentFormSkuBatchQuery(p), s, v => v as readonly CurrentFormSku[]),
    readSavedEditSkuBatch: (p: CurrentFormSkuBatchQuery, s: AbortSignal): Promise<CurrentFormSavedEditSkuBatch> => http.post('/current-form/saved-edit-sku-batch-v2/query', parseCurrentFormSkuBatchQuery(p), s, v => {
      const root = v as { skus: unknown[][]; products: unknown[][] };
      const skus = root.skus.map(t => Object.fromEntries(CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS.map((k, i) => [k, t[i]])) as unknown as CurrentFormSku);
      const products: CurrentFormSavedEditProduct[] = root.products.map(t => t[1] === 'UNAVAILABLE' ? { productId: t[0] as EntityId<'product'>, state: 'UNAVAILABLE' } : { productId: t[0] as EntityId<'product'>, state: 'ELIGIBLE', sizeGroupId: t[2] as EntityId<'sizeGroup'> });
      return { version: 1, skus, products };
    }),
  };
}
