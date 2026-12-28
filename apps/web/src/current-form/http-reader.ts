import { catalogAccess, getCatalogBootstrapSnapshot, searchCatalogProductsInMemory } from '../catalog/bootstrap-client.ts';
import type { HotScan } from '../catalog/hot-index.ts';
import { isCustomerPriceTier, type CustomerPriceTier } from '../../../../packages/application/src/customer-pricing.ts';
import { parseCatalogueSettingsListQuery, validateCatalogueSettingsPage } from '../../../../packages/application/src/catalogue-settings-read-validation.ts';
import type { CatalogueSettingsListQuery } from '../../../../packages/application/src/catalogue-settings-read-ports.ts';
import type { DictionaryListQuery } from '../../../../packages/application/src/dictionary-read-ports.ts';
import { CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS } from '../../../../packages/application/src/current-form-ports.ts';
import { validateDictionaryPage, validateDictionarySizeGroup } from '../../../../packages/application/src/dictionary-read-validation.ts';
import type { CurrentFormBarcodeQuery, CurrentFormBarcodeResult, CurrentFormPage, CurrentFormProduct, CurrentFormProductQuery, CurrentFormProductSkuQuery, CurrentFormSku,
  CurrentFormSkuBatchQuery, CurrentFormSavedEditSkuBatch, CurrentFormSavedEditProduct, CurrentFormWarehouseStockQuery, CurrentFormWarehouseStockResult, CurrentSalesReferenceItem, CurrentSalesReferenceQuery, CurrentTransferWarehouse, CurrentTransferWarehouseQuery } from '../../../../packages/application/src/current-form-ports.ts';
import { parseCurrentSalesReferenceQuery, parseCurrentTransferWarehouseQuery, parseCurrentFormProductQuery,
  parseCurrentFormProductSkuQuery, parseCurrentFormSkuBatchQuery, parseCurrentFormBarcodeQuery, parseCurrentFormWarehouseStockQuery } from '../../../../packages/application/src/current-form-validation.ts';
import { entityId } from '../../../../packages/domain/src/values.ts';
import type { EntityKind, EntityId } from '../../../../packages/domain/src/values.ts';
import { createHttpJsonQuery, HttpQueryError } from '../transport/http-query.ts';
import type { HttpQueryOptions } from '../transport/http-query.ts';

function invalid(): never { throw new TypeError('Invalid current form response.'); }
function object(value: unknown, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) invalid();
  const row = value as Record<string, unknown>;
  if (keys.some(key => !Object.hasOwn(row, key)) || Object.keys(row).some(key => !keys.includes(key) && !optional.includes(key))) invalid();
  return row;
}
function id<K extends EntityKind>(kind: K, value: unknown): EntityId<K> {
  if (typeof value !== 'string') invalid(); return entityId(kind, value);
}
function text(value: unknown): string { if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f]/.test(value)) invalid(); return value; }
function nullableText(value: unknown): string | null { return value === null ? null : text(value); }
function boolean(value: unknown): boolean { if (typeof value !== 'boolean') invalid(); return value; }
function array(value: unknown): readonly unknown[] { if (!Array.isArray(value)) invalid(); return value; }
function price(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,15})\.\d{2}$/.test(value)) invalid(); return value;
}
function page<T extends { readonly id: string }>(value: unknown, parameters: { readonly page: number; readonly pageSize: 20 },
  decode: (row: unknown, recommendation?: 'AVAILABLE' | 'UNAVAILABLE') => T, account = false,customer = false,warehouse = false): CurrentFormPage<T> {
  const row = object(value, ['page', 'pageSize', 'exactTotal', 'items'], account||customer||warehouse ? ['recommendationAvailability'] : []);
  if (row.page !== parameters.page || row.pageSize !== 20 || typeof row.exactTotal !== 'string' || !/^(?:0|[1-9]\d{0,19})$/.test(row.exactTotal)) invalid();
  const total = BigInt(row.exactTotal); const remaining = total - BigInt((parameters.page - 1) * 20);
  const expected = remaining < 0n ? 0 : remaining > 20n ? 20 : Number(remaining);
  const input = array(row.items); if (input.length !== expected) invalid();
  const hasHint=account||(customer||warehouse)&&Object.hasOwn(row,'recommendationAvailability');
  if (hasHint && row.recommendationAvailability !== 'AVAILABLE' && row.recommendationAvailability !== 'UNAVAILABLE') invalid();
  const recommendation = hasHint ? row.recommendationAvailability as 'AVAILABLE' | 'UNAVAILABLE' : undefined;
  const items = input.map(item => decode(item, recommendation)); if (new Set(items.map(item => item.id)).size !== items.length) invalid();
  if (warehouse && items.filter(item => 'isRecommended' in item && item.isRecommended === true).length > 1) invalid();
  return Object.freeze({ page: parameters.page, pageSize: 20, exactTotal: total, items: Object.freeze(items),
    ...(hasHint ? { recommendationAvailability: row.recommendationAvailability as 'AVAILABLE' | 'UNAVAILABLE' } : {}) });
}
function signedPrice(value: unknown): string {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d*)\.\d{2}$/.test(value)) invalid(); return value;
}
function salesReference(value: unknown, parameters: CurrentSalesReferenceQuery, recommendation?: 'AVAILABLE' | 'UNAVAILABLE'): CurrentSalesReferenceItem {
  const row = object(value, ['id', 'name', 'code', 'hallId', 'hallName', 'paymentMethodId', 'paymentMethodName'], ['isRecommended', 'priceTier', 'creditLimit', 'balance', 'balanceScoped', 'isHallDefaultCustomer', 'cashierMode', 'allowNegativeStock']);
  const kind = ({ hall: 'hall', customer: 'customer', salesperson: 'staff', warehouse: 'warehouse', paymentMethod: 'paymentMethod', paymentAccount: 'paymentAccount' } as const)[parameters.kind];
  const nativeId = id(kind, row.id), hallId = row.hallId === null ? null : id('hall', row.hallId), hallName = nullableText(row.hallName);
  const paymentMethodId = row.paymentMethodId === null ? null : id('paymentMethod', row.paymentMethodId), paymentMethodName = nullableText(row.paymentMethodName);
  if ((hallId === null) !== (hallName === null) || (paymentMethodId === null) !== (paymentMethodName === null)) invalid();
  if (parameters.kind === 'hall' ? hallId !== nativeId : parameters.kind === 'warehouse' ? (parameters.hallId !== null ? hallId !== parameters.hallId : hallId === null) : parameters.kind === 'salesperson' || (parameters.kind === 'customer' && parameters.hallId === null) ? false : hallId !== null) invalid();
  if (parameters.kind === 'paymentAccount' ? paymentMethodId !== parameters.paymentMethodId : paymentMethodId !== null) invalid();
  if (parameters.kind === 'customer' ? row.code === null : parameters.kind !== 'paymentAccount' && row.code !== null) invalid();
  if (Object.hasOwn(row, 'isRecommended') && (parameters.kind !== 'paymentAccount' && parameters.kind !== 'customer' && parameters.kind !== 'warehouse' || recommendation !== 'AVAILABLE' || typeof row.isRecommended !== 'boolean')) invalid();
  if (parameters.kind === 'warehouse' && recommendation === 'AVAILABLE' && !Object.hasOwn(row, 'isRecommended')) invalid();
  const hasCustomerFields = Object.hasOwn(row, 'priceTier') || Object.hasOwn(row, 'creditLimit') || Object.hasOwn(row, 'balance') || Object.hasOwn(row, 'isHallDefaultCustomer');
  if (hasCustomerFields && parameters.kind !== 'customer') invalid();
  if (Object.hasOwn(row, 'priceTier') && !isCustomerPriceTier(row.priceTier)) invalid();
  const hasCashierMode = Object.hasOwn(row, 'cashierMode');
  if (hasCashierMode && (parameters.kind !== 'hall' || (row.cashierMode !== 'MALL' && row.cashierMode !== 'SELF'))) invalid();
  const hasAllowNeg = Object.hasOwn(row, 'allowNegativeStock');
  if (hasAllowNeg && (parameters.kind !== 'hall' && parameters.kind !== 'warehouse')) invalid();
  const allowNegativeStock = hasAllowNeg ? boolean(row.allowNegativeStock) : undefined;
  return Object.freeze({
    ...(Object.hasOwn(row, 'isRecommended') ? { isRecommended: boolean(row.isRecommended) } : {}),
    ...(Object.hasOwn(row, 'priceTier') ? { priceTier: row.priceTier as CustomerPriceTier } : {}),
    ...(Object.hasOwn(row, 'creditLimit') ? { creditLimit: price(row.creditLimit) } : {}),
    ...(Object.hasOwn(row, 'balance') ? { balance: signedPrice(row.balance) } : {}),
    ...(Object.hasOwn(row, 'balanceScoped') ? { balanceScoped: boolean(row.balanceScoped) } : {}),
    ...(Object.hasOwn(row, 'isHallDefaultCustomer') ? { isHallDefaultCustomer: boolean(row.isHallDefaultCustomer) } : {}),
    ...(hasCashierMode ? { cashierMode: row.cashierMode as 'MALL' | 'SELF' } : {}),
    ...(allowNegativeStock !== undefined ? { allowNegativeStock } : {}),
    id: nativeId, name: text(row.name), code: nullableText(row.code), hallId, hallName, paymentMethodId, paymentMethodName
  });
}
function warehouse(value: unknown, _parameters: CurrentTransferWarehouseQuery): CurrentTransferWarehouse {
  const row = object(value, ['id', 'name', 'hallId', 'hallName', 'enabled', 'hallEnabled', 'hasNonzeroInventory'], ['allowNegativeStock']);
  const enabled = boolean(row.enabled), hasNonzeroInventory = boolean(row.hasNonzeroInventory);
  if (!enabled) invalid();
  return Object.freeze({ id: id('warehouse', row.id), name: text(row.name), hallId: id('hall', row.hallId), hallName: text(row.hallName),
    enabled, hallEnabled: boolean(row.hallEnabled), hasNonzeroInventory,
    ...(Object.hasOwn(row, 'allowNegativeStock') ? { allowNegativeStock: boolean(row.allowNegativeStock) } : {}) });
}
function product(value: unknown): CurrentFormProduct {
  const row = object(value, ['id', 'code', 'name', 'retailPrice', 'minimumPriceAvailability'], ['category', 'sizeGroupId', 'minimumPrice', 'customerPrice', 'priceFallbackToRetail', 'wholesalePrices', 'lastDealPrice', 'lastDealDate']);
  if (row.minimumPriceAvailability !== 'UNAVAILABLE') invalid();
  const category = Object.hasOwn(row, 'category') ? object(row.category, ['id', 'label']) : null;
  const sizeGroupId = Object.hasOwn(row, 'sizeGroupId') ? id('sizeGroup', row.sizeGroupId) : undefined;
  let wholesalePrices: readonly { readonly tier: CustomerPriceTier; readonly label: string; readonly price: string }[] | undefined;
  if (Object.hasOwn(row, 'wholesalePrices')) {
    const items = array(row.wholesalePrices);
    if (items.length > 10) invalid();
    wholesalePrices = Object.freeze(items.map(entry => {
      const e = object(entry, ['tier', 'label', 'price']);
      if (!isCustomerPriceTier(e.tier)) invalid();
      const p = price(e.price);
      if (p === null) invalid();
      return Object.freeze({ tier: e.tier, label: text(e.label), price: p });
    }));
  }
  const lastDealDate = Object.hasOwn(row, 'lastDealDate')
    ? (row.lastDealDate === null ? null : (typeof row.lastDealDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.lastDealDate) ? row.lastDealDate : invalid()))
    : undefined;
  return Object.freeze({ id: id('product', row.id), code: text(row.code), name: text(row.name), retailPrice: price(row.retailPrice), minimumPriceAvailability: 'UNAVAILABLE',
    ...(sizeGroupId !== undefined ? { sizeGroupId } : {}),
    ...(Object.hasOwn(row, 'minimumPrice') ? { minimumPrice: price(row.minimumPrice) } : {}),
    ...(Object.hasOwn(row, 'customerPrice') ? { customerPrice: price(row.customerPrice) } : {}),
    ...(Object.hasOwn(row, 'priceFallbackToRetail') ? { priceFallbackToRetail: boolean(row.priceFallbackToRetail) } : {}),
    ...(wholesalePrices !== undefined ? { wholesalePrices } : {}),
    ...(Object.hasOwn(row, 'lastDealPrice') ? { lastDealPrice: price(row.lastDealPrice) } : {}),
    ...(lastDealDate !== undefined ? { lastDealDate } : {}),
    ...(category ? { category: Object.freeze({ id: id('category', category.id), label: nullableText(category.label) }) } : {}) });
}
function sku(value: unknown): CurrentFormSku {
  const row = object(value, ['id', 'skuCode', 'productId', 'productCode', 'productName', 'colorId', 'colorName', 'fitId', 'fitName', 'sizeId', 'sizeName', 'sizeGroupId', 'barcodeAvailability']);
  if (row.barcodeAvailability !== 'UNAVAILABLE') invalid();
  return Object.freeze({ id: id('sku', row.id), skuCode: text(row.skuCode), productId: id('product', row.productId), productCode: text(row.productCode), productName: text(row.productName),
    colorId: id('color', row.colorId), colorName: text(row.colorName), fitId: id('fit', row.fitId), fitName: text(row.fitName), sizeId: id('size', row.sizeId), sizeName: text(row.sizeName),
    sizeGroupId: id('sizeGroup', row.sizeGroupId), barcodeAvailability: 'UNAVAILABLE' });
}
export function createCurrentFormHttpReader(options: HttpQueryOptions) {
  const http = createHttpJsonQuery(options);
  const owner = catalogAccess(options);
  const current = () => owner && owner === catalogAccess(options) ? owner : null;
  const index = (context?: CurrentFormProductQuery['context'] | CurrentFormBarcodeQuery['context']) => {
    const access = current();
    if (!access?.hot || Date.now() - access.verifiedAt >= 60_000 || !access.role || access.role === 'FINANCE') return;
    if (!context) return access.hot;
    const snapshot = getCatalogBootstrapSnapshot(access.accountId);
    if (!snapshot) return;
    if (context.kind === 'SALES' || context.kind === 'SALES_DRAFT') {
      const hall = context.kind === 'SALES' ? context.hallId : access.hallId;
      if (access.role === 'SALESPERSON' && (!hall || access.hallId !== hall)) return;
      if (hall && !snapshot.warehouses.some(w => w.hallEnabled && w.hallId === hall &&
        (!('warehouseId' in context) || w.id === context.warehouseId))) return;
    }
    if (context.kind === 'TRANSFER' && 'fromWarehouseId' in context) {
      for (const id of [context.fromWarehouseId, context.toWarehouseId]) {
        if (!snapshot.transferWarehouses.some(w => w.id === id && w.enabled)) return;
      }
    }
    return access.hot;
  };
  // Every complete read owns a signal shared by all of its pages.
  type Source = { firstPage: number; skus: readonly CurrentFormSku[] | null };
  const sources = new WeakMap<AbortSignal, Map<string, Source>>();
  let salesperson: { version: number; expires: number; value: CurrentSalesReferenceItem } | undefined;
  const references = new Map<string, { expires: number; value: CurrentFormPage<CurrentSalesReferenceItem> }>();
  const customerHttp=createHttpJsonQuery({...options,fetch:(input,init)=>{const headers=new Headers(init.headers);headers.set('x-naijue-current-form-recommendation','customer-v3');return options.fetch(input,{...init,headers});}});
  const productHttp=createHttpJsonQuery({...options,fetch:(input,init)=>{const headers=new Headers(init.headers);headers.set('x-naijue-product-pricing','product-pricing-v2');return options.fetch(input,{...init,headers});}});
  const selfSalespersonHttp=createHttpJsonQuery({...options,fetch:(input,init)=>{const headers=new Headers(init.headers);headers.set('x-naijue-current-form-salesperson','self-v1');return options.fetch(input,{...init,headers});}});
  const hallHttp=createHttpJsonQuery({...options,fetch:(input,init)=>{const headers=new Headers(init.headers);headers.set('x-naijue-current-form-recommendation','hall-v1');return options.fetch(input,{...init,headers});}});
  const warehouseHttp=createHttpJsonQuery({...options,fetch:(input,init)=>{const headers=new Headers(init.headers);headers.set('x-naijue-current-form-recommendation','warehouse-v1');return options.fetch(input,{...init,headers});}});
  return Object.freeze({
    readAuthenticatedSalesperson(signal: AbortSignal) {
      const version = current()?.version;
      if (!signal.aborted && salesperson && salesperson.version === version && salesperson.expires > Date.now()) return Promise.resolve(salesperson.value);
      const parameters = { kind: 'salesperson', hallId: null, search: '', page: 1, pageSize: 20 } as const;
      return selfSalespersonHttp.post('/current-form/sales-references/query', parameters, signal, raw => {
        const result = page(raw, parameters, row => salesReference(row, parameters));
        const value = result.exactTotal === 1n ? result.items[0] ?? null : null;
        if (value && version !== undefined && current()?.version === version) salesperson = { version, expires: Date.now() + 30_000, value };
        return value;
      });
    },
    readFits(parameters: CatalogueSettingsListQuery, signal: AbortSignal) {
      const query = parseCatalogueSettingsListQuery(parameters);
      return http.post('/catalogue-settings-read/fits/query', query, signal, value => validateCatalogueSettingsPage(value, query));
    },
    readSizeGroups(parameters: DictionaryListQuery, signal: AbortSignal) {
      const groups = index()?.groups;
      if (!signal.aborted && groups && !parameters.search && parameters.page >= 1) {
        const { page, pageSize } = parameters;
        return Promise.resolve({ page, pageSize, total: groups.length, items: groups.slice((page - 1) * pageSize, page * pageSize) });
      }
      return http.post('/dictionary-read/size-groups/query', parameters, signal, value => validateDictionaryPage(value, parameters, validateDictionarySizeGroup));
    },
    readBarcode(parameters: CurrentFormBarcodeQuery, signal: AbortSignal): Promise<CurrentFormBarcodeResult | HotScan> {
      const parsed = parseCurrentFormBarcodeQuery(parameters);
      const hit = !signal.aborted && index(parsed.context)?.scan(parsed.barcode);
      if (hit) return Promise.resolve(hit);
      const request = (body: CurrentFormBarcodeQuery) => (body.includeProductSkus ? productHttp : http)
        .post<CurrentFormBarcodeResult>('/current-form/barcode/query', body, signal, value => {
          const row = object(value, ['state', 'barcode', 'binding', 'sku'], body.includeProductSkus ? ['product', 'skus'] : []);
          if (row.barcode !== parsed.barcode) invalid();
          if (row.state === 'FOUND') {
            const binding = object(row.binding, ['id', 'kind']);
            if (binding.kind !== 'MAIN' && binding.kind !== 'CONFIRMED_OLD') invalid();
            const found = Object.freeze({ state: 'FOUND' as const, barcode: parsed.barcode,
              binding: Object.freeze({ id: id('barcode', binding.id), kind: binding.kind }), sku: sku(row.sku) });
            if (!('product' in row) && !('skus' in row)) return found;
            const item = product(row.product), skus = Object.freeze(array(row.skus).map(entry => {
              if (!entry || typeof entry !== 'object' || !('standardFit' in entry)) return sku(entry);
              const { standardFit, ...fields } = entry;
              return Object.freeze({ ...sku(fields), standardFit: boolean(standardFit) });
            }));
            const ids = new Set<string>(), coordinates = new Set<string>();
            for (const entry of skus) {
              const key = JSON.stringify([entry.colorId, entry.fitId, entry.sizeId]);
              if (entry.productId !== item.id || entry.sizeGroupId !== item.sizeGroupId || ids.has(entry.id) || coordinates.has(key)) invalid();
              ids.add(entry.id);
              coordinates.add(key);
            }
            const match = skus.find(entry => entry.id === found.sku.id);
            if (!match || CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS.some(key => match[key] !== found.sku[key])) invalid();
            return Object.freeze({ ...found, product: item, skus });
          }
          if ((row.state !== 'NOT_FOUND' && row.state !== 'UNAVAILABLE') || row.binding !== null || row.sku !== null
            || 'product' in row || 'skus' in row) invalid();
          return Object.freeze({ state: row.state, barcode: parsed.barcode, binding: null, sku: null });
        });
      return request(parsed).catch(error => {
        // Strict legacy servers reject unknown request keys before lookup.
        if (!parsed.includeProductSkus || signal.aborted || !(error instanceof HttpQueryError) || error.status !== 400) throw error;
        return request({ context: parsed.context, barcode: parsed.barcode });
      });
    },
    readWarehouseStock(parameters: CurrentFormWarehouseStockQuery, signal: AbortSignal): Promise<CurrentFormWarehouseStockResult> {
      const parsed = parseCurrentFormWarehouseStockQuery(parameters);
      return http.post('/current-form/warehouse-stock/query', parsed, signal, value => {
        const row = object(value, ['warehouseId', 'allowNegativeStock', 'balances']);
        const warehouseId = id('warehouse', row.warehouseId);
        if (warehouseId !== parsed.warehouseId) invalid();
        const allowNegativeStock = boolean(row.allowNegativeStock);
        if (!row.balances || typeof row.balances !== 'object' || Array.isArray(row.balances) || Object.getPrototypeOf(row.balances) !== Object.prototype) invalid();
        const rawBalances = row.balances as Record<string, unknown>;
        const balances: Record<string, string> = {};
        for (const skuId of parsed.skuIds) {
          const qty = rawBalances[skuId];
          if (typeof qty !== 'string' || !/^-?(?:0|[1-9]\d*)$/.test(qty)) invalid();
          balances[skuId] = qty;
        }
        return Object.freeze({ warehouseId, allowNegativeStock, balances: Object.freeze(balances) });
      });
    },
    readSalesReferences(parameters: CurrentSalesReferenceQuery, signal: AbortSignal) {
      const parsed = parseCurrentSalesReferenceQuery(parameters);
      const client = parsed.kind === 'customer' ? customerHttp : parsed.kind === 'warehouse' ? warehouseHttp : parsed.kind === 'hall' ? hallHttp : http;
      const cacheable = current() && !signal.aborted && !parsed.search && ['hall', 'warehouse', 'paymentMethod', 'paymentAccount'].includes(parsed.kind);
      const key = JSON.stringify([owner?.version, parsed]);
      const cached = cacheable && references.get(key);
      if (cached && cached.expires > Date.now()) return Promise.resolve(cached.value);
      const request = client.post('/current-form/sales-references/query', parsed, signal, value => page(value, parsed, (row, recommendation) => salesReference(row, parsed, recommendation), parsed.kind === 'paymentAccount',parsed.kind==='customer',parsed.kind==='warehouse'));
      if (!cacheable) return request;
      return request.then(value => {
        if (current() && !signal.aborted) {
          if (references.size >= 128) references.clear();
          references.set(key, { value, expires: Date.now() + 30_000 });
        }
        return value;
      });
    },
    readTransferWarehouses(parameters: CurrentTransferWarehouseQuery, signal: AbortSignal) {
      const parsed = parseCurrentTransferWarehouseQuery(parameters);
      return http.post('/current-form/transfer-warehouses/query', parsed, signal, value => page(value, parsed, row => warehouse(row, parsed)));
    },
    readProducts(parameters: CurrentFormProductQuery, signal: AbortSignal, preferLocal = false) {
      const parsed = parseCurrentFormProductQuery(parameters);
      const hot = preferLocal && index(parsed.context);
      const snapshot = hot && getCatalogBootstrapSnapshot(owner?.accountId);
      if (!signal.aborted && snapshot && !snapshot.truncated && hot) {
        const { page, pageSize } = parsed;
        const result = searchCatalogProductsInMemory(snapshot, parsed.search, page, pageSize, false);
        const items = result.items.flatMap(item => hot.product(item.id)?.product ?? []);
        if (items.length && items.length === result.items.length) {
          return Promise.resolve({ page, pageSize, exactTotal: BigInt(result.total), items });
        }
      }
      return productHttp.post('/current-form/products/query', parsed, signal, value => page(value, parsed, product));
    },
    readProductSkus(parameters: CurrentFormProductSkuQuery, signal: AbortSignal) {
      const parsed = parseCurrentFormProductSkuQuery(parameters);
      const key = JSON.stringify([parsed.context, parsed.productId]);
      const pinned = sources.get(signal) ?? new Map<string, Source>();
      const available = index(parsed.context)?.product(parsed.productId)?.skus ?? null;
      const prior = pinned.get(key);
      if (!prior || prior.firstPage === parsed.page) {
        pinned.set(key, { firstPage: parsed.page, skus: available });
        sources.set(signal, pinned);
      }
      const skus = pinned.get(key)!.skus;
      if (skus && (skus !== available || signal.aborted)) return Promise.reject(new Error('SKU_SOURCE_CHANGED'));
      if (skus) {
        const { page, pageSize } = parsed;
        return Promise.resolve({ page, pageSize, exactTotal: BigInt(skus.length), items: skus.slice((page - 1) * pageSize, page * pageSize) });
      }
      let marker: string | null = null;
      const resolved = createHttpJsonQuery({ ...options, fetch: async (input, init) => {
        const headers = new Headers(init.headers);
        headers.set('x-naijue-current-form-sku-fit', 'canonical-v1');
        const response = await options.fetch(input, { ...init, headers });
        marker = response.headers.get('x-naijue-standard-fit-skus');
        return response;
      } });
      return resolved.post('/current-form/product-skus/query', parsed, signal, value => {
        const result = page(value, parsed, row => {
          const rowSku = sku(row); if (rowSku.productId !== parsed.productId) invalid(); return rowSku;
        });
        const marked = marker === '-' ? [] : typeof marker === 'string' && marker.length <= 20 * 37 ? marker.split(',') : null;
        if (!marked || new Set(marked).size !== marked.length || !marked.every(id => result.items.some(row => row.id === id))) return result;
        return Object.freeze({ ...result, items: Object.freeze(result.items.map(row => Object.freeze({ ...row, standardFit: marked.includes(row.id) }))) });
      });
    },
    readSkuBatch(parameters: CurrentFormSkuBatchQuery, signal: AbortSignal) {
      const parsed = parseCurrentFormSkuBatchQuery(parameters);
      return http.post('/current-form/sku-batch/query', parsed, signal, value => {
        const rows = array(value); if (rows.length !== parsed.skuIds.length) invalid();
        const items = rows.map(sku); if (items.some((item, index) => item.id !== parsed.skuIds[index])) invalid();
        return Object.freeze(items);
      });
    },
    readSavedEditSkuBatch(parameters: CurrentFormSkuBatchQuery, signal: AbortSignal): Promise<CurrentFormSavedEditSkuBatch> {
      const parsed = parseCurrentFormSkuBatchQuery(parameters);
      return http.post('/current-form/saved-edit-sku-batch-v2/query', parsed, signal, value => {
        const root = object(value, ['version', 'skus', 'products']);
        if (root.version !== 2) invalid();
        const rows = array(root.skus); if (rows.length !== parsed.skuIds.length) invalid();
        const skus = rows.map(value => {
          const tuple = array(value); if (tuple.length !== CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS.length) invalid();
          return sku(Object.fromEntries(CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS.map((key, index) => [key, tuple[index]])));
        });
        if (skus.some((item, index) => item.id !== parsed.skuIds[index])) invalid();
        const unique = new Map<EntityId<'product'>, CurrentFormSku>();
        for (const item of skus) {
          const previous = unique.get(item.productId);
          if (previous && (previous.sizeGroupId !== item.sizeGroupId || previous.productCode !== item.productCode || previous.productName !== item.productName)) invalid();
          unique.set(item.productId, item);
        }
        const productIds = [...unique.keys()], outcomes = array(root.products);
        if (outcomes.length !== productIds.length) invalid();
        const products = outcomes.map((value, index): CurrentFormSavedEditProduct => {
          const tuple = array(value), state = tuple[1];
          if (state === 'ELIGIBLE' ? tuple.length !== 3 : state !== 'UNAVAILABLE' || tuple.length !== 2) invalid();
          const productId = id('product', tuple[0]);
          if (productId !== productIds[index]) invalid();
          if (state === 'UNAVAILABLE') return Object.freeze({ productId, state: 'UNAVAILABLE' });
          const sizeGroupId = id('sizeGroup', tuple[2]);
          if (sizeGroupId !== unique.get(productId)!.sizeGroupId) invalid();
          return Object.freeze({ productId, state: 'ELIGIBLE', sizeGroupId });
        });
        return Object.freeze({ version: 1, skus: Object.freeze(skus), products: Object.freeze(products) });
      });
    }
  });
}
