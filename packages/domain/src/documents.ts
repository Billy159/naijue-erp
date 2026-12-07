import type { BusinessDate, EntityId, MinorAmount, Quantity, Version } from "./values.ts";

export type DocumentStatus = "DRAFT" | "APPROVED" | "VOID";
export type SalesBusinessType = "SALE" | "RETURN" | "EXCHANGE";
export type SalesPricingRule = "UNIT_PRICE" | "DISCOUNT";
export interface SkuSnapshot {
  readonly productCode: string | null; readonly productName: string | null; readonly colorName: string | null;
  readonly fitName: string | null; readonly sizeName: string | null; readonly barcode: string | null;
}
export interface SalesHeaderRow {
  readonly id: EntityId<"sales">; readonly number: string; readonly businessType: SalesBusinessType;
  readonly businessDate: BusinessDate; readonly hallId: EntityId<"hall"> | null; readonly customerId: EntityId<"customer">;
  readonly salespersonId: EntityId<"staff"> | null; readonly warehouseId: EntityId<"warehouse">;
  readonly status: DocumentStatus; readonly version: Version;
  readonly grossAmount: MinorAmount; readonly orderDiscount: MinorAmount; readonly netDue: MinorAmount;
  readonly responsibleStaffId: EntityId<"staff"> | null;
  readonly note: string | null; readonly createdByAccountId: EntityId<"account"> | null;
  readonly createdByStaffId?: EntityId<"staff"> | null; readonly approvedByStaffId?: EntityId<"staff"> | null;
  readonly createdHallId: EntityId<"hall"> | null; readonly createdAt: string | null; readonly updatedAt: string | null;
  readonly approvedByAccountId: EntityId<"account"> | null; readonly approvedAt: string | null;
}
export interface SalesLineRow {
  readonly id: EntityId<"salesLine">; readonly salesId: EntityId<"sales">; readonly lineNo: number;
  readonly skuId: EntityId<"sku">; readonly quantity: Quantity; readonly referencePrice: MinorAmount | null;
  readonly dealPrice: MinorAmount;
  readonly pricingRule: SalesPricingRule | null; readonly discountTenths: number | null; readonly zeroConfirmed: boolean | null;
  readonly lineAmount: MinorAmount; readonly allocatedDiscount: MinorAmount | null;
  readonly isGift: boolean | null; readonly snapshot: SkuSnapshot; readonly isCurrent: boolean;
}
export interface SalesSettlementRow {
  readonly id: EntityId<"settlement">; readonly salesId: EntityId<"sales">; readonly lineNo: number;
  readonly paymentAccountId: EntityId<"paymentAccount">;
  readonly paymentMethodId: EntityId<"paymentMethod"> | null; readonly direction: "RECEIVE" | "REFUND";
  readonly amount: MinorAmount;
}
export interface SalesDocument {
  readonly header: SalesHeaderRow;
  readonly lines: readonly SalesLineRow[];
  readonly settlements: readonly SalesSettlementRow[];
}
export type SalesDraftHeader = Omit<SalesHeaderRow, "status" | "version" | "createdByAccountId" | "createdByStaffId" | "approvedByStaffId" | "createdHallId" | "createdAt" | "updatedAt" | "approvedByAccountId" | "approvedAt" | "responsibleStaffId"> & { readonly responsibleStaffId?: EntityId<"staff"> | null };
export interface SalesDraft { readonly header: SalesDraftHeader; readonly lines: readonly SalesLineRow[]; readonly settlements: readonly SalesSettlementRow[] }

export interface TransferHeaderRow {
  readonly id: EntityId<"transfer">; readonly number: string; readonly businessDate: BusinessDate;
  readonly fromWarehouseId: EntityId<"warehouse">; readonly toWarehouseId: EntityId<"warehouse">;
  readonly status: DocumentStatus; readonly version: Version;
}
export interface TransferLineRow {
  readonly id: EntityId<"transferLine">; readonly transferId: EntityId<"transfer">; readonly lineNo: number;
  readonly skuId: EntityId<"sku">; readonly quantity: Quantity; readonly snapshot: SkuSnapshot; readonly isCurrent: boolean;
}
export type PurchaseBusinessType = "PURCHASE" | "RETURN";
export interface PurchaseHeaderRow {
  readonly id: EntityId<"purchase">; readonly number: string; readonly businessType: PurchaseBusinessType;
  readonly businessDate: BusinessDate; readonly supplierId: EntityId<"supplier">; readonly warehouseId: EntityId<"warehouse">;
  readonly status: DocumentStatus; readonly version: Version; readonly totalAmount: MinorAmount;
  readonly responsibleStaffId: EntityId<"staff"> | null; readonly note: string | null;
  readonly createdByAccountId: EntityId<"account"> | null; readonly createdByStaffId?: EntityId<"staff"> | null;
  readonly approvedByStaffId?: EntityId<"staff"> | null; readonly createdHallId: EntityId<"hall"> | null;
  readonly createdAt: string | null; readonly updatedAt: string | null;
  readonly approvedByAccountId: EntityId<"account"> | null; readonly approvedAt: string | null;
}
export interface PurchaseLineRow {
  readonly id: EntityId<"purchaseLine">; readonly purchaseId: EntityId<"purchase">; readonly lineNo: number;
  readonly skuId: EntityId<"sku">; readonly quantity: Quantity; readonly unitPrice: MinorAmount; readonly lineAmount: MinorAmount;
  readonly snapshot: SkuSnapshot; readonly isCurrent: boolean;
}
