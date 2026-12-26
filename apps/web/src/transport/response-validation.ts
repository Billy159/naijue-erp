import { entityId, type EntityKind, quantity } from '../../../../packages/domain/src/values.ts';
import type { CandidatePage, CandidateParameters, InventoryFilter, InventoryPage, InventoryParameters, InventoryPageView, InventoryProduct, StockTotal } from '../inventory/contracts.ts';
import { assertInventoryPage, assertInventoryViewPage } from '../inventory/model.ts';
import type { ProductBasics, ProductImage, ProductImageParameters, ProductImages, ProductParameters, ProductSpecifications } from '../inventory/product-contracts.ts';
import { assertProductBasics, assertProductImage, assertProductImages, assertProductSpecifications } from '../inventory/product-model.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, REQUEST_KEY_RE = /^[A-Za-z0-9._:-]{1,200}$/, ISO_OFFSET_RE = /(?:Z|[+-]\d{2}:\d{2})$/;
export const isLowercaseUuid = (value: unknown): value is string => typeof value === 'string' && UUID_RE.test(value);
export const isSafeVersion = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2147483647;
export const isRequestKey = (value: unknown): value is string => typeof value === 'string' && REQUEST_KEY_RE.test(value);
export const isOffsetTimestamp = (value: unknown): value is string => typeof value === 'string' && ISO_OFFSET_RE.test(value) && Number.isFinite(Date.parse(value));
export const isIsoTimestamp = (value: unknown): value is string => typeof value === 'string' && value.length <= 64 && isOffsetTimestamp(value);
export const isNullableOffsetTimestamp = (value: unknown): value is string | null => value === null || isOffsetTimestamp(value);
export function exactRecord(value: unknown, keys: readonly string[], message = 'Invalid response shape', allowNullPrototype = false): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(message);
  const proto = Object.getPrototypeOf(value); if (proto !== Object.prototype && !(allowNullPrototype && proto === null)) throw new TypeError(message);
  const row = value as Record<string, unknown>; if (Object.keys(row).length !== keys.length || !keys.every(key => Object.hasOwn(row, key))) throw new TypeError(message);
  return row;
}
export function expectedPageRowCount(total: string | number | bigint, page: number, pageSize: number): number {
  const remaining = BigInt(total) - BigInt(page - 1) * BigInt(pageSize), limit = BigInt(pageSize);
  return Number(remaining < 0n ? 0n : remaining > limit ? limit : remaining);
}
export function createStrictResponseReaders(errorMessage: string) {
  function invalid(): never { throw new TypeError(errorMessage); }
  function record(value: unknown, fields: readonly string[]) { return exactRecord(value, fields, errorMessage); }
  function text(value: unknown): asserts value is string { if (typeof value !== 'string') invalid(); }
  function named(value: unknown): asserts value is string { text(value); if (!value.trim()) invalid(); }
  function id(kind: EntityKind, value: unknown): asserts value is string { text(value); entityId(kind, value); }
  function nullableId(kind: EntityKind, value: unknown): void { if (value !== null) id(kind, value); }
  function integer(value: unknown, minimum = 1): asserts value is number { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) invalid(); }
  function exact(value: unknown, unsigned = false): asserts value is string {
    text(value); if (value.length > 100 || !(unsigned ? /^(?:0|[1-9]\d*)$/ : /^(?:0|[1-9]\d*|-[1-9]\d*)$/).test(value)) invalid();
  }
  function choice(value: unknown, allowed: readonly unknown[]): void { if (!allowed.includes(value)) invalid(); }
  function array(value: unknown, maximum: number): readonly unknown[] { if (!Array.isArray(value) || value.length > maximum) invalid(); return value; }
  function nullableText(value: unknown): void { if (value !== null) text(value); }
  function nullableStamp(value: unknown): void { if (value !== null) stamp(value); }
  function stamp(value: unknown): void {
    text(value); if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 19) !== value.slice(0, 19)) invalid();
  }
  function unsignedExact(value: unknown): asserts value is string { exact(value, true); }
  function page(row: Record<string, unknown>, parameters: { page: number; pageSize: number }, items: readonly unknown[]): void {
    integer(row.page);
    integer(row.pageSize);
    unsignedExact(row.exactTotal);
    if (row.page !== parameters.page || row.pageSize !== parameters.pageSize
      || items.length !== expectedPageRowCount(row.exactTotal, parameters.page, parameters.pageSize)) invalid();
  }
  return { invalid, record, text, named, id, nullableId, integer, exact, unsignedExact, choice, array, nullableText, stamp, nullableStamp, page };
}

interface MaintenanceMutationCommandShape { readonly action: string; readonly id?: string; readonly expectedVersion?: number; }
export function validateMaintenanceMutationResult<K extends string>(value: unknown, expectedKind: K, original: MaintenanceMutationCommandShape, options?: { readonly allowNullPrototype?: boolean; readonly message?: string }): { readonly operationId: string; readonly kind: K; readonly targetId: string; readonly version: number } {
  const message = options?.message ?? 'Invalid maintenance result', row = exactRecord(value, ['operationId', 'kind', 'targetId', 'version'], message, options?.allowNullPrototype), expectedVersion = original.action === 'CREATE' ? 1 : (original.expectedVersion ?? 0) + 1;
  if (!isLowercaseUuid(row.operationId) || !isLowercaseUuid(row.targetId) || row.kind !== expectedKind || !isSafeVersion(row.version) || row.version !== expectedVersion || (original.action !== 'CREATE' && row.targetId !== original.id)) throw new TypeError(message);
  return Object.freeze({ operationId: row.operationId, kind: expectedKind, targetId: row.targetId, version: row.version });
}
export function validateMaintenanceCommandReceipt<A extends string, R>(value: unknown, original: { readonly requestKey: string; readonly action: A }, validateResult: (raw: unknown) => R, options?: { readonly allowNullPrototype?: boolean; readonly message?: string }): { readonly requestKey: string; readonly action: A; readonly status: 'COMMITTED'; readonly completedAt: string; readonly result: R } {
  const message = options?.message ?? 'Invalid maintenance receipt', row = exactRecord(value, ['requestKey', 'action', 'status', 'completedAt', 'result'], message, options?.allowNullPrototype);
  if (row.requestKey !== original.requestKey || row.action !== original.action || row.status !== 'COMMITTED' || !isIsoTimestamp(row.completedAt)) throw new TypeError(message);
  return Object.freeze({ requestKey: original.requestKey, action: original.action, status: 'COMMITTED' as const, completedAt: row.completedAt, result: validateResult(row.result) });
}
function reject(): never { throw new TypeError('Invalid query response.'); }
function record(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) reject();
  const row = value as Record<string, unknown>; for (let i = 0; i < required.length; i++) if (!Object.hasOwn(row, required[i]!)) reject();
  const keys = Object.keys(row);
  if (optional.length === 0) { if (keys.length > required.length) reject(); for (let i = 0; i < keys.length; i++) if (!required.includes(keys[i]!)) reject(); }
  else { if (keys.length > required.length + optional.length) reject(); for (let i = 0; i < keys.length; i++) { const k = keys[i]!; if (!required.includes(k) && !optional.includes(k)) reject(); } }
  return row;
}
function string(value: unknown): asserts value is string { if (typeof value !== 'string') reject(); }
function text(value: unknown): asserts value is string { string(value); if (!value.trim()) reject(); }
function integerText(value: unknown): asserts value is string { text(value); if (value.length > 100) reject(); }
function number(value: unknown, minimum: number): asserts value is number { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) reject(); }
function array(value: unknown): readonly unknown[] { if (!Array.isArray(value)) reject(); return value; }
function selection(value: unknown): { readonly id: string; readonly label: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) reject();
  const row = value as Record<string, unknown>, keys = Object.keys(row);
  if (!Object.hasOwn(row, 'id') || !Object.hasOwn(row, 'label') || keys.length > 2) reject();
  for (let i = 0; i < keys.length; i++) if (keys[i] !== 'id' && keys[i] !== 'label') reject();
  text(row.id); text(row.label); return row as { readonly id: string; readonly label: string };
}
function total(value: unknown): StockTotal {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) reject();
  const row = value as Record<string, unknown>, keys = Object.keys(row);
  if (!Object.hasOwn(row, 'knownQuantity') || !Object.hasOwn(row, 'completeness') || !Object.hasOwn(row, 'unknownCells') || keys.length > 3) reject();
  for (let i = 0; i < keys.length; i++) { const k = keys[i]!; if (k !== 'knownQuantity' && k !== 'completeness' && k !== 'unknownCells') reject(); }
  if (row.knownQuantity !== '0') { integerText(row.knownQuantity); if (!/^(?:0|[1-9]\d*|-[1-9]\d*)$/.test(row.knownQuantity)) reject(); }
  number(row.unknownCells, 0); if (row.unknownCells === 0 ? row.completeness !== 'complete' : row.completeness !== 'incomplete') reject();
  return row as unknown as StockTotal;
}
function exactSizeRecord(value: unknown, sizeIds: readonly string[], sizeIdSet: ReadonlySet<string>): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) reject();
  const row = value as Record<string, unknown>, keys = Object.keys(row); if (keys.length > sizeIds.length) reject();
  for (let i = 0; i < sizeIds.length; i++) if (!Object.hasOwn(row, sizeIds[i]!)) reject();
  if (keys.length !== sizeIds.length) for (let i = 0; i < keys.length; i++) if (!sizeIdSet.has(keys[i]!)) reject();
  return row;
}
function sizeTotals(value: unknown, sizeIds: readonly string[], sizeIdSet: ReadonlySet<string>): Record<string, StockTotal> {
  const row = exactSizeRecord(value, sizeIds, sizeIdSet); for (let i = 0; i < sizeIds.length; i++) total(row[sizeIds[i]!]); return row as Record<string, StockTotal>;
}
function cell(value: unknown): { readonly state: 'known'; readonly skuId: string | null; readonly quantity: string } | { readonly state: 'unknown'; readonly skuId: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) reject();
  const row = value as Record<string, unknown>, keys = Object.keys(row); if (!Object.hasOwn(row, 'state')) reject();
  if (row.state === 'known') {
    if (!Object.hasOwn(row, 'skuId') || !Object.hasOwn(row, 'quantity') || keys.length > 3) reject();
    for (let i = 0; i < keys.length; i++) { const k = keys[i]!; if (k !== 'state' && k !== 'skuId' && k !== 'quantity') reject(); }
    if (row.skuId === null) { if (row.quantity !== '0') reject(); } else text(row.skuId);
    if (row.quantity !== '0') { integerText(row.quantity); quantity(row.quantity); }
    return row as { readonly state: 'known'; readonly skuId: string | null; readonly quantity: string };
  }
  if (row.state === 'unknown') {
    if (!Object.hasOwn(row, 'skuId') || keys.length > 2) reject();
    for (let i = 0; i < keys.length; i++) if (keys[i] !== 'state' && keys[i] !== 'skuId') reject();
    text(row.skuId); return row as { readonly state: 'unknown'; readonly skuId: string };
  }
  reject();
}
function matchTotal(actual: StockTotal, sum: bigint, unknown: number): void {
  if (actual.unknownCells !== unknown || actual.completeness !== (unknown === 0 ? 'complete' : 'incomplete') || actual.knownQuantity !== (sum === 0n ? '0' : sum.toString())) reject();
}
export interface InventoryStreamValidationContext { readonly productIds: ReadonlySet<string>; readonly fitIds: ReadonlySet<string>; readonly colorIds: ReadonlySet<string>; readonly selectedWarehouses: ReadonlySet<string>; readonly warehouseLabels: readonly string[]; readonly labelIndices: ReadonlyMap<string, readonly number[]>; readonly warehouseLabelById: Map<string, string>; readonly warehouseIdByLabel: Map<string, string>; }
export function createInventoryStreamValidationContext(filter: InventoryFilter, warehouseLabels: readonly string[]): InventoryStreamValidationContext {
  const labelIndices = new Map<string, number[]>();
  for (let i = 0; i < warehouseLabels.length; i++) { const lbl = warehouseLabels[i]!, l = labelIndices.get(lbl); if (l) l.push(i); else labelIndices.set(lbl, [i]); }
  return { productIds: new Set(filter.products.map(v => v.id)), fitIds: new Set(filter.fits.map(v => v.id)), colorIds: new Set((filter.colors ?? []).map(v => v.id)), selectedWarehouses: new Set(filter.warehouses.map(v => v.id)), warehouseLabels, labelIndices, warehouseLabelById: new Map(), warehouseIdByLabel: new Map() };
}
export function inventoryResponse(value: unknown, parameters: Readonly<InventoryParameters>): InventoryPage {
  const page = inventoryViewResponse(value, parameters); if (!page.allMatchesTotal) return reject(); assertInventoryPage(page as InventoryPage, parameters); return page as InventoryPage;
}
export function inventoryTotalResponse(value: unknown): StockTotal {
  const row = record(value, ['allMatchesTotal']); total(row.allMatchesTotal); const valueTotal = row.allMatchesTotal as StockTotal;
  if (!/^(?:0|-?[1-9]\d*)$/.test(valueTotal.knownQuantity)) return reject(); return valueTotal;
}
export function inventoryViewResponse(value: unknown, parameters: Readonly<InventoryParameters>): InventoryPageView {
  const page = record(value, ['page', 'pageSize', 'exactTotalProducts', 'products', 'warehouseLabels', 'readReference'], ['allMatchesTotal']);
  number(page.page, 1); number(page.exactTotalProducts, 0); if (![100, 200, 500].includes(page.pageSize as number)) reject();
  text(page.readReference); if (!/^[A-Za-z0-9._:-]{1,200}$/.test(page.readReference)) reject();
  array(page.warehouseLabels).forEach(text); if (Object.hasOwn(page, 'allMatchesTotal')) total(page.allMatchesTotal);
  const ctx = createInventoryStreamValidationContext(parameters.filter, page.warehouseLabels as readonly string[]);
  if (ctx.productIds.size && page.exactTotalProducts > ctx.productIds.size) reject();
  const skuCoordinates = new Map<string, string>();
  for (const item of array(page.products)) inventoryProductResponse(item, parameters.filter, page.warehouseLabels as readonly string[], ctx, skuCoordinates);
  const data = value as InventoryPageView; assertInventoryViewPage(data, parameters); return data;
}
export function inventoryProductResponse(value: unknown, filter: InventoryFilter, warehouseLabels: readonly string[], context?: InventoryStreamValidationContext, sharedSkuCoords?: Map<string, string>): InventoryProduct {
  const ctx = context ?? createInventoryStreamValidationContext(filter, warehouseLabels), skuCoordinates = sharedSkuCoords ?? new Map<string, string>();
  const product = record(value, ['id', 'code', 'name', 'categoryLabel', 'supplierLabel', 'seasonLabel', 'sizeGroup', 'sizes', 'colorFits', 'sizeTotals', 'total'], ['systemCode', 'retailPrice']);
  text(product.id); text(product.code); text(product.name); string(product.categoryLabel); string(product.supplierLabel); string(product.seasonLabel);
  if (ctx.productIds.size && !ctx.productIds.has(product.id)) reject();
  if (Object.hasOwn(product, 'systemCode') && product.systemCode !== null && (typeof product.systemCode !== 'string' || product.systemCode.includes('\u0000'))) reject();
  if (Object.hasOwn(product, 'retailPrice') && product.retailPrice !== null) text(product.retailPrice);
  selection(product.sizeGroup); const productTotal = total(product.total), sizesRaw = array(product.sizes); if (sizesRaw.length === 0) reject();
  const sizeCount = sizesRaw.length, ids: string[] = new Array(sizeCount), sizeIdSet = new Set<string>();
  for (let i = 0; i < sizeCount; i++) { const s = selection(sizesRaw[i]); if (sizeIdSet.has(s.id)) reject(); sizeIdSet.add(s.id); ids[i] = s.id; }
  const prodSizeTotals = sizeTotals(product.sizeTotals, ids, sizeIdSet), prodSizeSums = new Array<bigint>(sizeCount).fill(0n), prodSizeUnknown = new Array<number>(sizeCount).fill(0);
  let prodSum = 0n, prodUnknown = 0; const seenColorFits = new Set<string>(), colorWarehouses = new Map<string, readonly string[]>(), colorFitsRaw = array(product.colorFits);
  for (let g = 0; g < colorFitsRaw.length; g++) {
    const group = record(colorFitsRaw[g], ['color', 'fit', 'rows', 'sizeTotals', 'total'], ['skus']), color = selection(group.color), fit = selection(group.fit);
    if (ctx.fitIds.size && !ctx.fitIds.has(fit.id)) reject();
    if (ctx.colorIds.size && !ctx.colorIds.has(color.id)) reject();
    const cfKey = `${product.id}\u0000${color.id}\u0000${fit.id}`; if (seenColorFits.has(cfKey)) reject(); seenColorFits.add(cfKey);
    const groupSizeTotals = sizeTotals(group.sizeTotals, ids, sizeIdSet), groupTotal = total(group.total), rowsRaw = array(group.rows);
    if (rowsRaw.length > ctx.warehouseLabels.length || (ctx.selectedWarehouses.size && rowsRaw.length > ctx.selectedWarehouses.size)) reject();
    const variantSizeSums = new Array<bigint>(sizeCount).fill(0n), variantSizeUnknown = new Array<number>(sizeCount).fill(0), coordinateSkus = new Array<string | null | undefined>(sizeCount), rowWarehouseIds: string[] = new Array(rowsRaw.length), seenWhIds = new Set<string>();
    let variantSum = 0n, variantUnknown = 0, lastIndex = -1;
    for (let r = 0; r < rowsRaw.length; r++) {
      const row = record(rowsRaw[r], ['warehouse', 'cells', 'total']), wh = selection(row.warehouse);
      if (seenWhIds.has(wh.id) || (ctx.selectedWarehouses.size && !ctx.selectedWarehouses.has(wh.id))) reject(); seenWhIds.add(wh.id);
      const prevLabel = ctx.warehouseLabelById.get(wh.id); if (prevLabel !== undefined && prevLabel !== wh.label) reject(); ctx.warehouseLabelById.set(wh.id, wh.label);
      const candidates = ctx.labelIndices.get(wh.label); let nextIndex: number | undefined;
      if (candidates) for (let ci = 0; ci < candidates.length; ci++) if (candidates[ci]! > lastIndex) { nextIndex = candidates[ci]!; break; }
      if (nextIndex === undefined) reject();
      if (candidates!.length === 1) { const prevId = ctx.warehouseIdByLabel.get(wh.label); if (prevId !== undefined && prevId !== wh.id) reject(); ctx.warehouseIdByLabel.set(wh.label, wh.id); }
      lastIndex = nextIndex; rowWarehouseIds[r] = wh.id;
      const rowTotal = total(row.total), cellsObj = exactSizeRecord(row.cells, ids, sizeIdSet); let rowSum = 0n, rowUnknown = 0;
      for (let si = 0; si < sizeCount; si++) {
        const sid = ids[si]!, c = cell(cellsObj[sid]), prevSku = coordinateSkus[si];
        if (prevSku !== undefined) { if (prevSku !== c.skuId) reject(); } else coordinateSkus[si] = c.skuId;
        if (c.skuId !== null) { const coord = `${cfKey}\u0000${sid}`, prevCoord = skuCoordinates.get(c.skuId); if (prevCoord !== undefined && prevCoord !== coord) reject(); skuCoordinates.set(c.skuId, coord); }
        if (c.state === 'unknown') { rowUnknown++; variantSizeUnknown[si] = variantSizeUnknown[si]! + 1; }
        else if (c.quantity !== '0') { const q = BigInt(c.quantity); rowSum += q; variantSizeSums[si] = variantSizeSums[si]! + q; }
      }
      matchTotal(rowTotal, rowSum, rowUnknown); variantSum += rowSum; variantUnknown += rowUnknown;
    }
    const prevColorWh = colorWarehouses.get(color.id);
    if (prevColorWh) { if (prevColorWh.length !== rowWarehouseIds.length) reject(); for (let wi = 0; wi < rowWarehouseIds.length; wi++) if (prevColorWh[wi] !== rowWarehouseIds[wi]) reject(); }
    else colorWarehouses.set(color.id, rowWarehouseIds);
    matchTotal(groupTotal, variantSum, variantUnknown);
    for (let si = 0; si < sizeCount; si++) { matchTotal(groupSizeTotals[ids[si]!]!, variantSizeSums[si]!, variantSizeUnknown[si]!); prodSizeSums[si] = prodSizeSums[si]! + variantSizeSums[si]!; prodSizeUnknown[si] = prodSizeUnknown[si]! + variantSizeUnknown[si]!; }
    prodSum += variantSum; prodUnknown += variantUnknown;
    if (Object.hasOwn(group, 'skus')) for (const entry of array(group.skus)) {
      const pair = record(entry, ['sizeId', 'skuId'], ['mainBarcode']); text(pair.sizeId); text(pair.skuId);
      if (Object.hasOwn(pair, 'mainBarcode') && pair.mainBarcode !== null && (typeof pair.mainBarcode !== 'string' || !pair.mainBarcode.length || pair.mainBarcode.includes('\u0000'))) reject();
    }
  }
  matchTotal(productTotal, prodSum, prodUnknown);
  for (let si = 0; si < sizeCount; si++) matchTotal(prodSizeTotals[ids[si]!]!, prodSizeSums[si]!, prodSizeUnknown[si]!);
  return value as InventoryProduct;
}
export function candidatesResponse(value: unknown, parameters: Readonly<CandidateParameters>): CandidatePage {
  const page = record(value, ['items', 'exactTotal', 'page']); number(page.exactTotal, 0); number(page.page, 1); const items = array(page.items);
  if (page.page !== parameters.page || items.length > parameters.pageSize || items.length !== Math.min(parameters.pageSize, Math.max(0, page.exactTotal - (parameters.page - 1) * parameters.pageSize))) reject();
  const ids = new Set<string>();
  for (const item of items) {
    const required = parameters.kind === 'product' ? ['id', 'label', 'code', 'name'] : parameters.kind === 'category' ? ['id', 'label', 'parentId', 'depth'] : ['id', 'label'];
    const row = record(item, required, parameters.kind === 'category' ? ['disabled', 'parentLabel'] : ['disabled']);
    text(row.id); text(row.label); if (ids.has(row.id)) reject(); ids.add(row.id);
    if (Object.hasOwn(row, 'disabled') && typeof row.disabled !== 'boolean') reject();
    if (Object.hasOwn(row, 'parentLabel')) text(row.parentLabel);
    if (parameters.kind === 'product') { text(row.code); text(row.name); }
    if (parameters.kind === 'category') {
      if (row.depth !== 0 && row.depth !== 1) reject(); if (row.parentId !== null) text(row.parentId);
      if (row.parentId === row.id || (row.parentId === null) !== (row.depth === 0) || Object.hasOwn(row, 'parentLabel') !== (row.parentId !== null)) reject();
    }
  }
  return value as CandidatePage;
}
export function productBasicsResponse(value: unknown, parameters: Readonly<ProductParameters>): ProductBasics | null {
  if (value === null) return null;
  const row = record(value, ['productId', 'code', 'name', 'categoryLabel', 'yearLabel', 'seasonLabel', 'supplierLabel', 'systemCode', 'retailPrice'], ['thickness','collarPantsType']);
  [row.productId, row.code, row.name].forEach(text);
  for (const label of [row.categoryLabel, row.yearLabel, row.seasonLabel, row.supplierLabel, row.systemCode]) if (label !== null) text(label);
  const data = value as ProductBasics; assertProductBasics(data, parameters); return data;
}
export function productSpecificationsResponse(value: unknown, parameters: Readonly<ProductParameters>): ProductSpecifications | null {
  if (value === null) return null;
  const row = record(value, ['productId', 'sizeGroup', 'colors', 'fits', 'sizes', 'skus']); text(row.productId); if (row.sizeGroup !== null) selection(row.sizeGroup);
  for (const values of [row.colors, row.fits, row.sizes]) array(values).forEach(selection);
  for (const item of array(row.skus)) { const sku = record(item, ['id', 'colorId', 'fitId', 'sizeId']); [sku.id, sku.colorId, sku.fitId, sku.sizeId].forEach(text); }
  const data = value as ProductSpecifications; assertProductSpecifications(data, parameters); return data;
}
export function productImagesResponse(value: unknown, parameters: Readonly<ProductParameters>): ProductImages | null {
  if (value === null) return null;
  const row = record(value, ['productId', 'images']); text(row.productId);
  for (const item of array(row.images)) { const image = record(item, ['id', 'label', 'thumbnailUrl'], ['role','colorId']); [image.id, image.label, image.thumbnailUrl].forEach(text); }
  const data = value as ProductImages; assertProductImages(data, parameters); return data;
}
export function productImageResponse(value: unknown, parameters: Readonly<ProductImageParameters>): ProductImage {
  const row = record(value, ['productId', 'imageId', 'url']); [row.productId, row.imageId, row.url].forEach(text);
  const data = value as ProductImage; assertProductImage(data, parameters); return data;
}
