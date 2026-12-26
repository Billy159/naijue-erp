import { businessDate, quantity } from '../../../../packages/domain/src/values.ts';
import { createStrictResponseReaders } from '../transport/response-validation.ts';
import type { TransferDetailDto, TransferDetailQuery, TransferListDto, TransferListQuery, TransferWarehousePage, TransferWarehouseParameters } from './contracts.ts';

const readers = createStrictResponseReaders('Invalid native transfer response.');
const { invalid, record, nullableId, choice, array, nullableText, stamp, nullableStamp, page } = readers;
const text: typeof readers.text = readers.text;
const id: typeof readers.id = readers.id;
const integer: typeof readers.integer = readers.integer;
const exact: typeof readers.unsignedExact = readers.unsignedExact;
const named: typeof readers.named = readers.named;
function consistent(facts: Map<string, string>, key: string, values: readonly unknown[]) {
  const value = JSON.stringify(values); const known = facts.get(key); if (known !== undefined && known !== value) invalid(); facts.set(key, value);
}
const baseFields = ['id', 'number', 'businessDate', 'fromWarehouseId', 'toWarehouseId', 'status', 'version', 'responsibleStaffId'] as const;
const referenceFields = ['fromWarehouseName', 'toWarehouseName', 'fromHallName', 'toHallName', 'createdByName', 'approvedByName', 'responsibleName'] as const;
function header(row: Record<string, unknown>) {
  id('transfer', row.id); named(row.number); text(row.businessDate); businessDate(row.businessDate);
  id('warehouse', row.fromWarehouseId); id('warehouse', row.toWarehouseId); if (row.fromWarehouseId === row.toWarehouseId) invalid();
  choice(row.status, ['DRAFT', 'APPROVED', 'VOID']); integer(row.version); nullableId('staff', row.responsibleStaffId);
}
function references(row: Record<string, unknown>) { ['fromWarehouseName', 'toWarehouseName', 'fromHallName', 'toHallName'].forEach(field => named(row[field])); nullableText(row.createdByName); nullableText(row.approvedByName); nullableText(row.responsibleName); }
export function transferListResponse(value: unknown, parameters: Readonly<TransferListQuery>): TransferListDto {
  const result = record(value, ['page', 'pageSize', 'exactTotal', 'items']); const items = array(result.items, parameters.pageSize); page(result, parameters, items);
  const seen = new Set<string>();
  for (const value of items) {
    const row = record(value, [...baseFields, 'createdByAccountId', 'createdAt', ...referenceFields, 'updatedAt', 'totalQuantity']); header(row); references(row);
    nullableId('account', row.createdByAccountId); nullableStamp(row.createdAt); nullableStamp(row.updatedAt); exact(row.totalQuantity);
    const f = parameters.filter;
    if ((f.startDate !== null && (row.businessDate as string) < f.startDate) || (f.endDate !== null && (row.businessDate as string) > f.endDate)
      || (f.number !== null && !(row.number as string).toLowerCase().includes(f.number.toLowerCase()))
      || (f.statuses.length > 0 && !f.statuses.includes(row.status as never))
      || (f.fromWarehouseIds.length > 0 && !f.fromWarehouseIds.includes(row.fromWarehouseId as never))
      || (f.toWarehouseIds.length > 0 && !f.toWarehouseIds.includes(row.toWarehouseId as never))) invalid();
    const key = row.id as string; if (seen.has(key)) invalid(); seen.add(key);
  }
  return value as TransferListDto;
}
export function transferDetailResponse(value: unknown, parameters: Readonly<TransferDetailQuery>, currentListCategories?: true): TransferDetailDto {
  const hasCategories = !!value && typeof value === 'object' && Object.hasOwn(value, 'categorySummary');
  const result = record(value, ['document', 'stockBasis', 'references', 'catalog', ...(hasCategories ? ['categorySummary'] : [])]);
  choice(result.stockBasis, ['RUNTIME_LEDGER', 'CUTOFF_HISTORY']);
  if (hasCategories) {
    const summary = record(result.categorySummary, ['basis', 'metric', 'categoryCount', 'items', 'hasMore']);
    choice(summary.metric, ['PRODUCT_COUNT']);
    const items = array(summary.items, 2000);
    if (result.stockBasis === 'CUTOFF_HISTORY' && (!currentListCategories || summary.basis === 'UNKNOWN')) {
      if (summary.basis !== 'UNKNOWN' || summary.categoryCount !== null || items.length || summary.hasMore !== false) invalid();
    } else {
      choice(summary.basis, ['CURRENT']); exact(summary.categoryCount);
      if (BigInt(summary.categoryCount) !== BigInt(items.length) || summary.hasMore !== false) invalid();
      const ids = new Set<unknown>();
      for (const item of items) { const entry = record(item, ['categoryId', 'categoryName', 'value']); nullableId('category', entry.categoryId); nullableText(entry.categoryName); exact(entry.value);
        if ((entry.categoryId === null) !== (entry.categoryName === null) || entry.value === '0' || ids.has(entry.categoryId)) invalid(); ids.add(entry.categoryId);
      }
    }
  }
  const document = record(result.document, ['header', 'lines']);
  const optionalStaffFields = ['createdByStaffId', 'approvedByStaffId'].filter(key => document.header && typeof document.header === 'object' && Object.hasOwn(document.header, key));
  const h = record(document.header, [...baseFields, 'note', 'createdByAccountId', 'createdHallId', 'createdRole', 'createdAt', 'updatedAt', 'approvedByAccountId', 'approvedAt', ...optionalStaffFields]); header(h);
  for (const key of optionalStaffFields) nullableId('staff', h[key]);
  if (h.id !== parameters.transferId) invalid(); nullableText(h.note); nullableId('account', h.createdByAccountId); nullableId('hall', h.createdHallId);
  choice(h.createdRole, [null, 'ADMIN', 'WAREHOUSE', 'SALESPERSON']); nullableStamp(h.createdAt); nullableStamp(h.updatedAt); nullableId('account', h.approvedByAccountId); if (h.approvedAt !== null) stamp(h.approvedAt);
  const optionalHallIds = ['fromHallId', 'toHallId'].filter(key => result.references && typeof result.references === 'object' && Object.hasOwn(result.references, key));
  const names = record(result.references, [...referenceFields, ...optionalHallIds]); references(names);
  for (const key of optionalHallIds) id('hall', names[key]);
  if (h.approvedByAccountId === null && h.approvedByStaffId == null && names.approvedByName !== null) invalid();
  const lines = array(document.lines, 2000); const lineIds = new Set<string>(); const lineNos = new Set<number>(); const lineSkus = new Set<string>(); let previousLine = 0;
  for (const value of lines) {
    const row = record(value, ['id', 'transferId', 'lineNo', 'skuId', 'quantity', 'snapshot', 'isCurrent']);
    id('transferLine', row.id); id('transfer', row.transferId); id('sku', row.skuId); integer(row.lineNo); exact(row.quantity); quantity(row.quantity);
    if (row.transferId !== parameters.transferId || row.isCurrent !== true || row.quantity === '0' || lineIds.has(row.id) || lineNos.has(row.lineNo) || row.lineNo < previousLine) invalid();
    lineIds.add(row.id); lineNos.add(row.lineNo); lineSkus.add(row.skuId); previousLine = row.lineNo;
    const snapshot = record(row.snapshot, ['productCode', 'productName', 'colorName', 'fitName', 'sizeName', 'barcode']);
    [snapshot.productCode, snapshot.productName, snapshot.colorName, snapshot.fitName, snapshot.sizeName].forEach(nullableText); nullableText(snapshot.barcode);
  }
  const catalog = record(result.catalog, ['skus', 'sizeGroups']); const groups = new Map<string, Set<string>>();
  let memberCount = 0; const sizeFacts = new Map<string, string>();
  for (const value of array(catalog.sizeGroups, 2000)) {
    const row = record(value, ['sizeGroupId', 'code', 'name', 'members']); id('sizeGroup', row.sizeGroupId); named(row.code); named(row.name);
    if (groups.has(row.sizeGroupId)) invalid(); const members = new Set<string>(); let previousOrder = -Infinity;
    for (const value of array(row.members, 20000)) {
      const member = record(value, ['sizeId', 'code', 'name', 'displayOrder']); id('size', member.sizeId); nullableText(member.code); named(member.name); integer(member.displayOrder, Number.MIN_SAFE_INTEGER);
      if (members.has(member.sizeId) || member.displayOrder < previousOrder || ++memberCount > 20000) invalid();
      consistent(sizeFacts, member.sizeId, [member.code, member.name]);
      members.add(member.sizeId); previousOrder = member.displayOrder;
    }
    groups.set(row.sizeGroupId, members);
  }
  const skus = new Map<string, Record<string, unknown>>(); const dimensions = new Set<string>(); const actualTuples = new Set<string>(); const groupIds = new Set<string>();
  const productFacts = new Map<string, string>(); const colorFacts = new Map<string, string>(); const fitFacts = new Map<string, string>();
  for (const value of array(catalog.skus, 20000)) {
    const row = record(value, ['skuId', 'productId', 'productCode', 'productName', 'colorId', 'colorName', 'fitId', 'fitName', 'sizeId', 'sizeGroupId']);
    for (const [field, kind] of [['skuId', 'sku'], ['productId', 'product'], ['colorId', 'color'], ['fitId', 'fit'], ['sizeId', 'size'], ['sizeGroupId', 'sizeGroup']] as const) id(kind, row[field]);
    [row.productCode, row.productName, row.colorName, row.fitName].forEach(named);
    consistent(productFacts, row.productId as string, [row.productCode, row.productName, row.sizeGroupId]);
    consistent(colorFacts, row.colorId as string, [row.colorName]); consistent(fitFacts, row.fitId as string, [row.fitName]);
    const tuple = JSON.stringify([row.productId, row.colorId, row.fitId]); const dimension = JSON.stringify([row.productId, row.colorId, row.fitId, row.sizeId]);
    if (skus.has(row.skuId as string) || dimensions.has(dimension) || !groups.get(row.sizeGroupId as string)?.has(row.sizeId as string)) invalid();
    skus.set(row.skuId as string, row); dimensions.add(dimension); groupIds.add(row.sizeGroupId as string); if (lineSkus.has(row.skuId as string)) actualTuples.add(tuple);
  }
  if ([...lineSkus].some(sku => !skus.has(sku)) || groups.size !== groupIds.size) invalid();
  for (const row of skus.values()) if (!actualTuples.has(JSON.stringify([row.productId, row.colorId, row.fitId]))) invalid();
  return value as TransferDetailDto;
}
export function transferWarehousesResponse(value: unknown, parameters: Readonly<TransferWarehouseParameters>): TransferWarehousePage {
  const result = record(value, ['page', 'pageSize', 'exactTotal', 'items']); const items = array(result.items, parameters.pageSize); page(result, parameters, items);
  const seen = new Set<string>(); const halls = new Map<string, string>();
  for (const value of items) {
    const row = record(value, ['id', 'name', 'hallId', 'hallName', 'enabled', 'hallEnabled']); id('warehouse', row.id); named(row.name); id('hall', row.hallId); named(row.hallName);
    choice(row.enabled, [true, false]); choice(row.hallEnabled, [true, false]);
    consistent(halls, row.hallId, [row.hallName, row.hallEnabled]);
    if (seen.has(row.id) || (parameters.selectedIds.length > 0 && !parameters.selectedIds.includes(row.id as never))
      || (parameters.search && !row.name.includes(parameters.search) && !row.hallName.includes(parameters.search))) invalid();
    seen.add(row.id);
  }
  return value as TransferWarehousePage;
}
