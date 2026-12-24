import { historicalHallFields, validateHistoricalHall } from './historical-hall.ts';
import { businessDate, entityId, quantity } from '../../../../packages/domain/src/values.ts';
import type { EntityKind } from '../../../../packages/domain/src/values.ts';
import { isCustomerPriceTier } from '../../../../packages/application/src/customer-pricing.ts';
import type { SalesDetailDto, SalesDetailQuery, SalesListDto, SalesListQuery, SalesReferencePage, SalesReferenceParameters } from './contracts.ts';

function invalid(): never { throw new TypeError('Invalid sales read response.'); }
function record(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== fields.length || fields.some(key => !Object.hasOwn(row, key))) invalid();
  return row;
}
function text(value: unknown): asserts value is string { if (typeof value !== 'string') invalid(); }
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
const summaryFields = ['id', 'number', 'businessType', 'businessDate', 'hallId', 'salespersonId', 'customerId', 'warehouseId', 'status', 'version', 'grossAmount', 'orderDiscount', 'netDue', 'responsibleStaffId'] as const;
function header(row: Record<string, unknown>, allowUnknownHall = false): void {
  id('sales', row.id); text(row.number); text(row.businessDate); businessDate(row.businessDate);
  choice(row.businessType, ['SALE', 'RETURN', 'EXCHANGE']); choice(row.status, ['DRAFT', 'APPROVED', 'VOID']);
  if (row.hallId !== null || !allowUnknownHall) id('hall', row.hallId); nullableId('staff', row.salespersonId); nullableId('staff', row.responsibleStaffId); id('customer', row.customerId); id('warehouse', row.warehouseId); integer(row.version);
  exact(row.grossAmount); exact(row.orderDiscount); exact(row.netDue);
}
function page(row: Record<string, unknown>, parameters: { page: number; pageSize: number }, items: readonly unknown[]): void {
  integer(row.page); integer(row.pageSize); exact(row.exactTotal, true);
  if (row.page !== parameters.page || row.pageSize !== parameters.pageSize) invalid();
  const remaining = BigInt(row.exactTotal) - BigInt(parameters.page - 1) * BigInt(parameters.pageSize);
  const expected = remaining < 0n ? 0n : remaining < BigInt(parameters.pageSize) ? remaining : BigInt(parameters.pageSize);
  if (BigInt(items.length) !== expected) invalid();
}
export function salesListResponse(value: unknown, parameters: Readonly<SalesListQuery>): SalesListDto {
  const result = record(value, ['page', 'pageSize', 'exactTotal', 'items']); const items = array(result.items, parameters.pageSize); page(result, parameters, items);
  const seen = new Set<string>();
  for (const value of items) {
    const row = record(value, [...summaryFields, 'hallName', 'warehouseName', 'customerName', 'salespersonName', 'responsibleName', 'createdByName', 'approvedByName', 'quantity', 'incomingQuantity', 'outgoingQuantity', 'updatedAt', ...historicalHallFields(value)]); header(row, true);
    if (historicalHallFields(value).length) validateHistoricalHall(row.historicalHallEvidence, row.hallId, row.warehouseId, row.historicalHallDiffersFromCurrent);
    if (row.quantity !== null) exact(row.quantity); if (row.incomingQuantity !== null) exact(row.incomingQuantity, true); if (row.outgoingQuantity !== null) exact(row.outgoingQuantity, true); nullableStamp(row.updatedAt);
    if ([row.quantity, row.incomingQuantity, row.outgoingQuantity].some(value => value === null)) { if (![row.quantity, row.incomingQuantity, row.outgoingQuantity].every(value => value === null)) invalid(); }
    else if (BigInt(row.quantity as string) !== BigInt(row.outgoingQuantity as string) - BigInt(row.incomingQuantity as string)) invalid();
    nullableText(row.hallName); if (row.hallId !== null && row.hallName === null) invalid(); for (const label of [row.warehouseName, row.customerName]) text(label); nullableText(row.salespersonName); nullableText(row.responsibleName); nullableText(row.createdByName); nullableText(row.approvedByName);
    const f = parameters.filter;
    for (const [expected, actual] of [[f.statuses, row.status], [f.businessTypes, row.businessType], [f.hallIds, row.hallId], [f.salespersonIds, row.salespersonId], [f.customerIds, row.customerId], [f.warehouseIds, row.warehouseId]] as const) {
      if (expected.length && !(expected as readonly unknown[]).includes(actual)) invalid();
    }
    if ((f.startDate !== null && (row.businessDate as string) < f.startDate) || (f.endDate !== null && (row.businessDate as string) > f.endDate)
      || (f.number !== null && !(row.number as string).toLowerCase().includes(f.number.toLowerCase()))) invalid();
    const key = row.id as string; if (seen.has(key)) invalid(); seen.add(key);
  }
  return value as SalesListDto;
}
export function salesDetailResponse(value: unknown, parameters: Readonly<SalesDetailQuery>): SalesDetailDto {
  const extended = !!value && typeof value === 'object' && (Object.hasOwn(value, 'categorySummary') || Object.hasOwn(value, 'productSummary'));
  const hasOrigin = !!value && typeof value === 'object' && Object.hasOwn(value, 'historicalSaleOrigin');
  const hasCustomerPricing = !!value && typeof value === 'object' && Object.hasOwn(value, 'customerPricing');
  const hasLineMinimumPrices = !!value && typeof value === 'object' && Object.hasOwn(value, 'lineMinimumPrices');
  const hasPrintCatalog = !!value && typeof value === 'object' && Object.hasOwn(value, 'printCatalog');
  const result = record(value, ['document', 'stockBasis', 'referenceNames', 'settlementNames', ...(hasOrigin ? ['historicalSaleOrigin'] : []), ...(hasCustomerPricing ? ['customerPricing'] : []), ...(hasLineMinimumPrices ? ['lineMinimumPrices'] : []), ...(hasPrintCatalog ? ['printCatalog'] : []), ...historicalHallFields(value), ...(extended ? ['productSummary', 'categorySummary'] : [])]); choice(result.stockBasis, ['RUNTIME_LEDGER', 'CUTOFF_HISTORY']);
  if (hasCustomerPricing) {
    const hasScoped = !!result.customerPricing && typeof result.customerPricing === 'object' && Object.hasOwn(result.customerPricing, 'balanceScoped');
    const hasHallDefault = !!result.customerPricing && typeof result.customerPricing === 'object' && Object.hasOwn(result.customerPricing, 'isHallDefaultCustomer');
    const cp = record(result.customerPricing, ['priceTier', 'creditLimit', 'balance', ...(hasScoped ? ['balanceScoped'] : []), ...(hasHallDefault ? ['isHallDefaultCustomer'] : [])]);
    if (!isCustomerPriceTier(cp.priceTier)) invalid();
    if (cp.creditLimit !== null && (typeof cp.creditLimit !== 'string' || !/^(?:0|[1-9]\d{0,15})\.\d{2}$/.test(cp.creditLimit))) invalid();
    if (typeof cp.balance !== 'string' || !/^-?(?:0|[1-9]\d*)\.\d{2}$/.test(cp.balance)) invalid();
    if (hasScoped && typeof cp.balanceScoped !== 'boolean') invalid();
    if (hasHallDefault && typeof cp.isHallDefaultCustomer !== 'boolean') invalid();
  }
  if (hasLineMinimumPrices) {
    const lmp = result.lineMinimumPrices;
    if (!lmp || typeof lmp !== 'object' || Array.isArray(lmp)) invalid();
    for (const [k, v] of Object.entries(lmp as Record<string, unknown>)) {
      id('salesLine', k);
      if (v !== null && (typeof v !== 'string' || !/^(?:0|[1-9]\d{0,15})\.\d{2}$/.test(v))) invalid();
    }
  }
  if (hasPrintCatalog) {
    const pc = record(result.printCatalog, ['lineSizeGroupIds', 'sizeGroups']);
    const lsg = pc.lineSizeGroupIds;
    if (!lsg || typeof lsg !== 'object' || Array.isArray(lsg)) invalid();
    for (const [k, v] of Object.entries(lsg as Record<string, unknown>)) {
      id('salesLine', k);
      nullableId('sizeGroup', v);
    }
    const groups = array(pc.sizeGroups, 1000);
    for (const g of groups) {
      const group = record(g, ['sizeGroupId', 'code', 'name', 'members']);
      id('sizeGroup', group.sizeGroupId); text(group.code); text(group.name);
      for (const m of array(group.members, 1000)) {
        const member = record(m, ['sizeId', 'name', 'displayOrder']);
        id('size', member.sizeId); text(member.name);
        if (typeof member.displayOrder !== 'number' || !Number.isSafeInteger(member.displayOrder)) invalid();
      }
    }
  }
  const document = record(result.document, ['header', 'lines', 'settlements']);
  const optionalStaffFields = ['createdByStaffId', 'approvedByStaffId'].filter(key => document.header && typeof document.header === 'object' && Object.hasOwn(document.header, key));
  const h = record(document.header, [...summaryFields, 'note', 'createdByAccountId', 'createdHallId', 'createdAt', 'updatedAt', 'approvedByAccountId', 'approvedAt', ...optionalStaffFields]); header(h, result.stockBasis === 'CUTOFF_HISTORY');
  if (historicalHallFields(value).length) { if (result.stockBasis !== 'CUTOFF_HISTORY') invalid(); validateHistoricalHall(result.historicalHallEvidence, h.hallId, h.warehouseId, result.historicalHallDiffersFromCurrent); }
  if (hasOrigin) { const origin = record(result.historicalSaleOrigin, ['kind', 'originalOrderDiscount']); if (origin.kind !== 'SIGNED_SALE' || result.stockBasis !== 'CUTOFF_HISTORY' || h.businessType !== 'SALE') invalid(); exact(origin.originalOrderDiscount, true); if (origin.originalOrderDiscount !== h.orderDiscount) invalid(); }
  for (const key of optionalStaffFields) nullableId('staff', h[key]);
  if (h.id !== parameters.salesId) invalid(); nullableText(h.note); nullableId('account', h.createdByAccountId); nullableId('hall', h.createdHallId);
  nullableStamp(h.createdAt); nullableStamp(h.updatedAt); nullableId('account', h.approvedByAccountId); if (h.approvedAt !== null) stamp(h.approvedAt);
  const names = record(result.referenceNames, ['hallName', 'salespersonName', 'customerName', 'warehouseName', 'responsibleName', 'createdByName']);
  nullableText(names.hallName); if (h.hallId !== null && names.hallName === null) invalid(); [names.customerName, names.warehouseName].forEach(text); nullableText(names.createdByName); nullableText(names.salespersonName); nullableText(names.responsibleName);
  if ((h.salespersonId === null) !== (names.salespersonName === null)) invalid();
  const lineIds = new Set<string>(); const lineNos = new Set<number>(); let previousLine = 0;
  for (const value of array(document.lines, 2000)) {
    const row = record(value, ['id', 'salesId', 'lineNo', 'skuId', 'quantity', 'referencePrice', 'dealPrice', 'pricingRule', 'discountTenths', 'zeroConfirmed', 'lineAmount', 'allocatedDiscount', 'isGift', 'snapshot', 'isCurrent']);
    id('salesLine', row.id); id('sales', row.salesId); id('sku', row.skuId); integer(row.lineNo); exact(row.quantity); quantity(row.quantity);
    if (row.salesId !== parameters.salesId || row.isCurrent !== true || lineIds.has(row.id) || lineNos.has(row.lineNo) || row.lineNo < previousLine) invalid();
    lineIds.add(row.id); lineNos.add(row.lineNo); previousLine = row.lineNo;
    if (row.referencePrice !== null) exact(row.referencePrice, true); exact(row.dealPrice, true); exact(row.lineAmount); if (row.allocatedDiscount !== null) exact(row.allocatedDiscount);
    choice(row.pricingRule, [null, 'UNIT_PRICE', 'DISCOUNT']);
    if (row.discountTenths !== null) { integer(row.discountTenths, 0); if (row.discountTenths > 100) invalid(); }
    choice(row.zeroConfirmed, [null, true, false]); choice(row.isGift, [null, true, false]);
    const snapshot = record(row.snapshot, ['productCode', 'productName', 'colorName', 'fitName', 'sizeName', 'barcode']);
    [snapshot.productCode, snapshot.productName, snapshot.colorName, snapshot.fitName, snapshot.sizeName].forEach(nullableText); nullableText(snapshot.barcode);
  }
  if (extended) {
    const products = record(result.productSummary, ['productCount', 'items', 'hasMore']), categories = record(result.categorySummary, ['basis', 'metric', 'categoryCount', 'items', 'hasMore']);
    const productItems = array(products.items, 3), categoryItems = array(categories.items, 2000);
    choice(categories.metric, ['QUANTITY']); choice(products.hasMore, [true, false]); choice(categories.hasMore, [false]);
    if (result.stockBasis === 'CUTOFF_HISTORY') {
      if (products.productCount !== null || categories.categoryCount !== null || productItems.length || categoryItems.length || products.hasMore || categories.basis !== 'UNKNOWN') invalid();
    } else {
      exact(products.productCount, true);
      const count = BigInt(products.productCount);
      if (count > BigInt(lineIds.size) || BigInt(productItems.length) !== (count > 3n ? 3n : count) || products.hasMore !== (count > 3n)) invalid();
      const seenProducts = new Set<string>();
      for (const item of productItems) {
        const row = record(item, ['productId', 'productCodeSnapshot', 'productNameSnapshot']);
        id('product', row.productId); nullableText(row.productCodeSnapshot); nullableText(row.productNameSnapshot);
        if (seenProducts.has(row.productId)) invalid(); seenProducts.add(row.productId);
      }
      const lines = document.lines as { quantity: string; isGift: boolean | null }[];
      if (lines.some(line => line.isGift === null)) {
        if (categories.basis !== 'UNKNOWN' || categories.categoryCount !== null || categoryItems.length) invalid();
      } else {
        choice(categories.basis, ['CURRENT']); exact(categories.categoryCount, true);
        if (BigInt(categories.categoryCount) !== BigInt(categoryItems.length)) invalid();
        const seenCategories = new Set<unknown>(); let categoryQuantity = 0n;
        for (const item of categoryItems) {
          const row = record(item, ['categoryId', 'categoryName', 'value']);
          nullableId('category', row.categoryId); nullableText(row.categoryName); exact(row.value);
          if ((row.categoryId === null) !== (row.categoryName === null) || seenCategories.has(row.categoryId) || row.value === '0') invalid();
          seenCategories.add(row.categoryId); categoryQuantity += BigInt(row.value);
        }
        if (categoryQuantity !== lines.reduce((sum, row) => sum + (row.isGift ? 0n : BigInt(row.quantity)), 0n)) invalid();
      }
    }
  }
  const settlementIds = new Set<string>(); const settlementAccounts = new Map<string, string>(); const settlementNos = new Set<number>(); let previousSettlement = 0;
  for (const value of array(document.settlements, 2000)) {
    const row = record(value, ['id', 'salesId', 'lineNo', 'paymentAccountId', 'paymentMethodId', 'direction', 'amount']);
    id('settlement', row.id); id('sales', row.salesId); id('paymentAccount', row.paymentAccountId); nullableId('paymentMethod', row.paymentMethodId); integer(row.lineNo); exact(row.amount, true); choice(row.direction, ['RECEIVE', 'REFUND']);
    if (row.salesId !== parameters.salesId || settlementIds.has(row.id) || settlementNos.has(row.lineNo) || row.lineNo < previousSettlement) invalid();
    settlementIds.add(row.id); settlementAccounts.set(row.id, row.paymentAccountId); settlementNos.add(row.lineNo); previousSettlement = row.lineNo;
  }
  const settlementNames = array(result.settlementNames, 2000); const seenNames = new Set<string>();
  if (settlementNames.length !== settlementIds.size) invalid();
  for (const value of settlementNames) {
    const row = record(value, ['settlementId', 'paymentAccountId', 'accountNameSnapshot', 'methodNameSnapshot', 'currentAccountName', 'currentMethodName']);
    id('settlement', row.settlementId); id('paymentAccount', row.paymentAccountId);
    [row.accountNameSnapshot, row.methodNameSnapshot].forEach(nullableText); [row.currentAccountName, row.currentMethodName].forEach(text);
    if (seenNames.has(row.settlementId) || settlementAccounts.get(row.settlementId) !== row.paymentAccountId) invalid();
    seenNames.add(row.settlementId);
  }
  return value as SalesDetailDto;
}
export function salesReferencesResponse(value: unknown, parameters: Readonly<SalesReferenceParameters>): SalesReferencePage {
  const result = record(value, ['page', 'exactTotal', 'items']); const items = array(result.items, parameters.pageSize);
  page({ ...result, pageSize: parameters.pageSize }, parameters, items);
  const seen = new Set<string>(); const kinds = { hall: 'hall', salesperson: 'staff', customer: 'customer', warehouse: 'warehouse' } as const;
  for (const value of items) { const row = record(value, ['id', 'label']); id(kinds[parameters.kind], row.id); text(row.label); if (!row.label.trim() || seen.has(row.id)) invalid(); seen.add(row.id); }
  return value as SalesReferencePage;
}
