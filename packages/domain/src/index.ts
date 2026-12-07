export class DomainError extends Error { readonly code: string; constructor(code: string, message: string) { super(message); this.name = "DomainError"; this.code = code; } }
export function requireDomain(condition: unknown, code: string, message: string): asserts condition { if (!condition) throw new DomainError(code, message); }
declare const entityIdBrand: unique symbol;
export type EntityKind = "product" | "productImage" | "category" | "color" | "fit" | "size" | "sizeGroup" | "season" | "sku" | "barcode" | "barcodeScheme" | "customer" | "supplier" | "hall" | "warehouse" | "staff" | "account" | "paymentMethod" | "paymentAccount" | "sales" | "salesLine" | "settlement" | "transfer" | "transferLine" | "ledger" | "operation" | "audit";
export type EntityId<K extends EntityKind> = string & { readonly [entityIdBrand]: K };
export function entityId<K extends EntityKind>(_kind: K, value: string): EntityId<K> {
  requireDomain(typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value), "INVALID_ID", "Expected a lowercase canonical UUID-shaped internal identifier; no identifier is generated here");
  return value as EntityId<K>;
}
declare const quantityBrand: unique symbol;
export type Quantity = bigint & { readonly [quantityBrand]: true };
export const QUANTITY_MIN = -(2n ** 63n), QUANTITY_MAX = 2n ** 63n - 1n;
const canonicalInteger = /^(?:0|[1-9]\d*|-[1-9]\d*)$/;
export function quantity(value: string): Quantity { requireDomain(typeof value === "string" && canonicalInteger.test(value), "INVALID_QUANTITY", "Quantity must be an exact canonical integer string"); return checkedQuantity(BigInt(value)); }
export function checkedQuantity(value: bigint): Quantity { requireDomain(typeof value === "bigint" && value >= QUANTITY_MIN && value <= QUANTITY_MAX, "QUANTITY_OVERFLOW", "Quantity exceeds the signed bigint storage boundary"); return value as Quantity; }
export const addQuantity = (a: Quantity, b: Quantity): Quantity => checkedQuantity(a + b);
export const negateQuantity = (value: Quantity): Quantity => checkedQuantity(-value);
declare const moneyBrand: unique symbol;
export type MinorAmount = bigint & { readonly [moneyBrand]: true };
export function minorAmount(value: string): MinorAmount { requireDomain(typeof value === "string" && canonicalInteger.test(value), "INVALID_MONEY", "Amount must be an exact canonical minor-unit integer string"); return BigInt(value) as MinorAmount; }
export const addMoney = (a: MinorAmount, b: MinorAmount): MinorAmount => (a + b) as MinorAmount;
export const negateMoney = (value: MinorAmount): MinorAmount => (-value) as MinorAmount;
export const multiplyMoney = (price: MinorAmount, count: Quantity): MinorAmount => (price * count) as MinorAmount;
export function decimalToMinor(value: string, policy: { readonly scale: number; readonly maxAbsMinor?: bigint }): MinorAmount {
  requireDomain(Number.isSafeInteger(policy.scale) && policy.scale >= 0 && policy.scale <= 20, "INVALID_MONEY_SCALE", "Utility scale must be an integer from 0 to 20; no production scale is configured");
  requireDomain(policy.maxAbsMinor === undefined || policy.maxAbsMinor >= 0n, "INVALID_MONEY_LIMIT", "An explicit amount limit cannot be negative");
  requireDomain(typeof value === "string" && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value), "INVALID_MONEY", "Expected an exact decimal string without exponent notation");
  const negative = value.startsWith("-"), [whole = "", fraction = ""] = (negative ? value.slice(1) : value).split(".");
  requireDomain(fraction.length <= policy.scale, "MONEY_PRECISION", "Extra precision must be rejected, never rounded");
  const magnitude = BigInt(whole) * 10n ** BigInt(policy.scale) + BigInt(fraction.padEnd(policy.scale, "0") || "0");
  requireDomain(policy.maxAbsMinor === undefined || magnitude <= policy.maxAbsMinor, "MONEY_OVERFLOW", "Amount exceeds the caller's explicit boundary");
  return (negative ? -magnitude : magnitude) as MinorAmount;
}
declare const versionBrand: unique symbol;
export type Version = number & { readonly [versionBrand]: true };
export function version(value: number): Version { requireDomain(Number.isSafeInteger(value) && value >= 1, "INVALID_VERSION", "Expected a positive safe integer version"); return value as Version; }
export const nextVersion = (value: Version): Version => version(value + 1);
declare const dateBrand: unique symbol;
export type BusinessDate = string & { readonly [dateBrand]: true };
export function businessDate(value: string): BusinessDate {
  requireDomain(/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + "T00:00:00Z")) && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value, "INVALID_BUSINESS_DATE", "Expected an actual ISO calendar date");
  return value as BusinessDate;
}
export type DocumentStatus = "DRAFT" | "APPROVED" | "VOID";
export type SalesBusinessType = "SALE" | "RETURN" | "EXCHANGE";
export type SalesPricingRule = "UNIT_PRICE" | "DISCOUNT";
export interface SkuSnapshot { readonly productCode: string | null; readonly productName: string | null; readonly colorName: string | null; readonly fitName: string | null; readonly sizeName: string | null; readonly barcode: string | null }
export interface SalesHeaderRow { readonly id: EntityId<"sales">; readonly number: string; readonly businessType: SalesBusinessType; readonly businessDate: BusinessDate; readonly hallId: EntityId<"hall"> | null; readonly customerId: EntityId<"customer">; readonly salespersonId: EntityId<"staff"> | null; readonly warehouseId: EntityId<"warehouse">; readonly status: DocumentStatus; readonly version: Version; readonly grossAmount: MinorAmount; readonly orderDiscount: MinorAmount; readonly netDue: MinorAmount; readonly responsibleStaffId: EntityId<"staff"> | null; readonly note: string | null; readonly createdByAccountId: EntityId<"account"> | null; readonly createdByStaffId?: EntityId<"staff"> | null; readonly approvedByStaffId?: EntityId<"staff"> | null; readonly createdHallId: EntityId<"hall"> | null; readonly createdAt: string | null; readonly updatedAt: string | null; readonly approvedByAccountId: EntityId<"account"> | null; readonly approvedAt: string | null }
export interface SalesLineRow { readonly id: EntityId<"salesLine">; readonly salesId: EntityId<"sales">; readonly lineNo: number; readonly skuId: EntityId<"sku">; readonly quantity: Quantity; readonly referencePrice: MinorAmount | null; readonly dealPrice: MinorAmount; readonly pricingRule: SalesPricingRule | null; readonly discountTenths: number | null; readonly zeroConfirmed: boolean | null; readonly lineAmount: MinorAmount; readonly allocatedDiscount: MinorAmount | null; readonly isGift: boolean | null; readonly snapshot: SkuSnapshot; readonly isCurrent: boolean }
export interface SalesSettlementRow { readonly id: EntityId<"settlement">; readonly salesId: EntityId<"sales">; readonly lineNo: number; readonly paymentAccountId: EntityId<"paymentAccount">; readonly paymentMethodId: EntityId<"paymentMethod"> | null; readonly direction: "RECEIVE" | "REFUND"; readonly amount: MinorAmount }
export interface SalesDocument { readonly header: SalesHeaderRow; readonly lines: readonly SalesLineRow[]; readonly settlements: readonly SalesSettlementRow[] }
export type SalesDraftHeader = Omit<SalesHeaderRow, "status" | "version" | "createdByAccountId" | "createdByStaffId" | "approvedByStaffId" | "createdHallId" | "createdAt" | "updatedAt" | "approvedByAccountId" | "approvedAt" | "responsibleStaffId"> & { readonly responsibleStaffId?: EntityId<"staff"> | null };
export interface SalesDraft { readonly header: SalesDraftHeader; readonly lines: readonly SalesLineRow[]; readonly settlements: readonly SalesSettlementRow[] }
export interface TransferHeaderRow { readonly id: EntityId<"transfer">; readonly number: string; readonly businessDate: BusinessDate; readonly fromWarehouseId: EntityId<"warehouse">; readonly toWarehouseId: EntityId<"warehouse">; readonly status: DocumentStatus; readonly version: Version }
export interface TransferLineRow { readonly id: EntityId<"transferLine">; readonly transferId: EntityId<"transfer">; readonly lineNo: number; readonly skuId: EntityId<"sku">; readonly quantity: Quantity; readonly snapshot: SkuSnapshot; readonly isCurrent: boolean }
export interface CustomerRow { readonly id: EntityId<"customer">; readonly code: string; readonly name: string; readonly enabled: boolean; readonly version: Version }
export interface SupplierRow { readonly id: EntityId<"supplier">; readonly code: string; readonly name: string; readonly enabled: boolean; readonly version: Version }
export interface ProductRow { readonly id: EntityId<"product">; readonly productCode: string; readonly name: string; readonly categoryId: EntityId<"category">; readonly supplierId: EntityId<"supplier"> | null; readonly seasonId: EntityId<"season"> | null; readonly sizeGroupId: EntityId<"sizeGroup">; readonly retailPrice: MinorAmount | null; readonly enabled: boolean; readonly version: Version }
export interface SkuRow { readonly id: EntityId<"sku">; readonly productId: EntityId<"product">; readonly colorId: EntityId<"color">; readonly fitId: EntityId<"fit">; readonly sizeId: EntityId<"size">; readonly skuCode: string; readonly enabled: boolean; readonly version: Version }
export interface SizeRow { readonly id: EntityId<"size">; readonly code: string | null; readonly name: string }
export interface SizeGroupRow { readonly id: EntityId<"sizeGroup">; readonly code: string | null; readonly name: string }
export interface SeasonRow { readonly id: EntityId<"season">; readonly code: string; readonly name: string; readonly displayOrder: number }
export interface SizeGroupMemberRow { readonly sizeGroupId: EntityId<"sizeGroup">; readonly sizeId: EntityId<"size">; readonly displayOrder: number }
export interface ReadonlyDictionary<T> { get(id: string): Promise<T | undefined>; list(query: { readonly page: number; readonly pageSize: number; readonly search: string }): Promise<{ readonly items: readonly T[]; readonly total: number }> }
export interface PaymentMethodRow { readonly id: EntityId<"paymentMethod">; readonly name: string; readonly enabled: boolean; readonly version: Version }
export interface PaymentAccountRow { readonly id: EntityId<"paymentAccount">; readonly name: string; readonly paymentMethodId: EntityId<"paymentMethod">; readonly enabled: boolean; readonly version: Version }
export interface PaymentAccountHallRow { readonly paymentAccountId: EntityId<"paymentAccount">; readonly hallId: EntityId<"hall"> }
export interface WarehouseRow { readonly id: EntityId<"warehouse">; readonly hallId: EntityId<"hall">; readonly name: string; readonly enabled: boolean; readonly version: Version }
export interface InventoryBalanceRow { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku">; readonly quantity: Quantity; readonly version: Version; readonly lastOperationId: EntityId<"operation"> | null; readonly updatedAt: string }
export type InventoryRead = { readonly state: "KNOWN"; readonly balance: InventoryBalanceRow } | { readonly state: "NOT_READY" } | { readonly state: "NO_SUCH_SKU" } | { readonly state: "FAILED"; readonly reason: string };
export type InventorySource = { readonly kind: "SALES"; readonly salesId: EntityId<"sales">; readonly salesLineId: EntityId<"salesLine">; readonly endpoint: "SALES_WAREHOUSE" } | { readonly kind: "TRANSFER"; readonly transferId: EntityId<"transfer">; readonly transferLineId: EntityId<"transferLine">; readonly endpoint: "FROM" | "TO" };
export interface InventoryLedgerRow { readonly id: EntityId<"ledger">; readonly operationId: EntityId<"operation">; readonly eventKind: "APPROVE" | "UNAPPROVE"; readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku">; readonly quantityDelta: Quantity; readonly source: InventorySource; readonly sourceDocumentVersion: Version; readonly reversesEntryId: EntityId<"ledger"> | null; readonly baselineAnchorOperationId?: EntityId<"operation"> | null; readonly businessDate: BusinessDate; readonly postedAt: string }
export interface TransferEffect { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku">; readonly quantityDelta: Quantity; readonly source: Extract<InventorySource, { kind: "TRANSFER" }> }
export function planTransferEffects(header: TransferHeaderRow, lines: readonly TransferLineRow[]): readonly TransferEffect[] {
  requireDomain(header.fromWarehouseId !== header.toWarehouseId, "SAME_WAREHOUSE", "Transfer endpoints must be different");
  requireDomain(header.status === "DRAFT", "INVALID_STATE", "Only a draft transfer can be approved");
  const current = lines.filter(line => line.isCurrent);
  requireDomain(current.length > 0, "EMPTY_DOCUMENT", "A transfer requires actual current lines");
  const ids = new Set<string>(), positions = new Set<number>();
  return current.flatMap(line => {
    requireDomain(line.transferId === header.id && line.quantity > 0n && Number.isSafeInteger(line.lineNo) && line.lineNo > 0 && !ids.has(line.id) && !positions.has(line.lineNo), "INVALID_TRANSFER_LINE", "Expected unique, owned, positive-integer transfer lines");
    ids.add(line.id); positions.add(line.lineNo);
    return [
      { warehouseId: header.fromWarehouseId, skuId: line.skuId, quantityDelta: negateQuantity(line.quantity), source: { kind: "TRANSFER" as const, transferId: header.id, transferLineId: line.id, endpoint: "FROM" as const } },
      { warehouseId: header.toWarehouseId, skuId: line.skuId, quantityDelta: line.quantity, source: { kind: "TRANSFER" as const, transferId: header.id, transferLineId: line.id, endpoint: "TO" as const } },
    ];
  });
}
export function discountUnitPrice(referencePrice: MinorAmount, discountTenths: number): MinorAmount {
  requireDomain(referencePrice >= 0n, "INVALID_PRICE", "Reference price cannot be negative");
  requireDomain(Number.isInteger(discountTenths) && discountTenths >= 0 && discountTenths <= 100, "INVALID_LINE_DISCOUNT", "Discount must be integer tenths from 0 through 100");
  return minorAmount(((referencePrice * BigInt(discountTenths) + 50n) / 100n).toString());
}
export function allocateSalesDiscount(gross: readonly MinorAmount[], discount: MinorAmount): readonly MinorAmount[] {
  const total = gross.reduce((sum, amount) => sum + amount, 0n);
  requireDomain(gross.every(amount => amount >= 0n) && discount >= 0n && discount <= total, "INVALID_ORDER_DISCOUNT", "Sales discount must be between zero and nonnegative gross total");
  const shares = gross.map(amount => total === 0n ? 0n : amount * discount / total);
  const order = gross.map((amount, index) => ({ index, remainder: total === 0n ? 0n : amount * discount % total })).sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  let remaining = discount - shares.reduce((sum, amount) => sum + amount, 0n);
  for (const { index } of order) { if (remaining === 0n) break; shares[index] = shares[index]! + 1n; remaining--; }
  requireDomain(remaining === 0n, "DISCOUNT_NOT_CONSERVED", "Discount allocation must conserve exact minor units");
  return shares.map(amount => minorAmount(amount.toString()));
}
export class SalesSettlementMismatchError extends DomainError {
  readonly netDue: bigint; readonly settled: bigint; readonly difference: bigint;
  constructor(netDue: bigint, settled: bigint) {
    super('SETTLEMENT_MISMATCH', 'Approval requires exact settlement');
    if (typeof netDue !== 'bigint' || typeof settled !== 'bigint') throw new TypeError('Settlement facts must be exact minor amounts');
    this.netDue = netDue; this.settled = settled; this.difference = netDue - settled; Object.freeze(this);
  }
}
