import type { ActorContext } from "./ports.ts";
import type { EntityId } from "../../domain/src/values.ts";
import type { CustomerPriceTier } from "./customer-pricing.ts";

export interface CurrentFormPage<T> {
  readonly page: number; readonly pageSize: 20; readonly exactTotal: bigint; readonly items: readonly T[];
  readonly recommendationAvailability?: "AVAILABLE" | "UNAVAILABLE";
}
export type CurrentFormContext = { readonly kind: "SALES"; readonly hallId: EntityId<"hall"> }
  | { readonly kind: "TRANSFER" };
export type CurrentFormLineContext = CurrentFormContext | { readonly kind: "SALES_DRAFT" };
export interface CurrentFormSearch { readonly search: string; readonly page: number; readonly pageSize: 20 }
export type CurrentSalesReferenceQuery = CurrentFormSearch & (
  { readonly kind: "hall"; readonly hallId: null }
  | { readonly kind: "salesperson"; readonly hallId: EntityId<"hall"> | null }
  | { readonly kind: "customer" | "warehouse"; readonly hallId: EntityId<"hall"> | null }
  | { readonly kind: "paymentMethod"; readonly hallId: EntityId<"hall"> | null }
  | { readonly kind: "paymentAccount"; readonly hallId: EntityId<"hall"> | null; readonly paymentMethodId: EntityId<"paymentMethod"> }
);
export interface CurrentSalesReferenceItem {
  readonly id: string; readonly name: string; readonly code: string | null;
  readonly hallId: EntityId<"hall"> | null; readonly hallName: string | null;
  readonly paymentMethodId: EntityId<"paymentMethod"> | null; readonly paymentMethodName: string | null;
  readonly isRecommended?: boolean; readonly isHallDefaultCustomer?: boolean; readonly priceTier?: CustomerPriceTier;
  readonly creditLimit?: string | null; readonly balance?: string; readonly balanceScoped?: boolean;
  readonly cashierMode?: "MALL" | "SELF";
  readonly allowNegativeStock?: boolean;
}
export interface CurrentTransferWarehouseQuery extends CurrentFormSearch { readonly direction: "FROM" | "TO" }
export interface CurrentTransferWarehouse {
  readonly id: EntityId<"warehouse">; readonly name: string; readonly hallId: EntityId<"hall">; readonly hallName: string;
  readonly enabled: boolean; readonly hallEnabled: boolean; readonly hasNonzeroInventory: boolean;
  readonly allowNegativeStock?: boolean;
}
export interface CurrentFormProductQuery extends CurrentFormSearch { readonly context: CurrentFormLineContext; readonly customerId?: EntityId<"customer"> }
export interface CurrentFormWholesalePrice {
  readonly tier: CustomerPriceTier; readonly label: string; readonly price: string;
}
export interface CurrentFormProduct {
  readonly id: EntityId<"product">; readonly code: string; readonly name: string;
  readonly sizeGroupId?: EntityId<"sizeGroup">;
  readonly retailPrice: string | null; readonly minimumPriceAvailability: "UNAVAILABLE";
  readonly minimumPrice?: string | null; readonly customerPrice?: string | null; readonly priceFallbackToRetail?: boolean;
  readonly wholesalePrices?: readonly CurrentFormWholesalePrice[]; readonly lastDealPrice?: string | null; readonly lastDealDate?: string | null;
  readonly category?: { readonly id: EntityId<"category">; readonly label: string | null };
}
export interface CurrentFormProductSkuQuery {
  readonly context: CurrentFormLineContext; readonly productId: EntityId<"product">; readonly page: number; readonly pageSize: 20;
}
export const CURRENT_FORM_MAX_TARGET_SKUS = 200;
export interface CurrentFormSkuBatchQuery { readonly context: CurrentFormContext; readonly skuIds: readonly EntityId<"sku">[] }
export interface CurrentFormSku {
  readonly id: EntityId<"sku">; readonly skuCode: string;
  readonly productId: EntityId<"product">; readonly productCode: string; readonly productName: string;
  readonly colorId: EntityId<"color">; readonly colorName: string; readonly fitId: EntityId<"fit">; readonly fitName: string;
  readonly sizeId: EntityId<"size">; readonly sizeName: string; readonly sizeGroupId: EntityId<"sizeGroup">;
  readonly standardFit?: boolean;
  readonly barcodeAvailability: "UNAVAILABLE";
}
export type CurrentFormSavedEditProduct = { readonly productId: EntityId<"product">; readonly state: "ELIGIBLE"; readonly sizeGroupId: EntityId<"sizeGroup"> }
  | { readonly productId: EntityId<"product">; readonly state: "UNAVAILABLE" };
export interface CurrentFormSavedEditSkuBatch {
  readonly version: 1;
  readonly skus: readonly CurrentFormSku[];
  readonly products: readonly CurrentFormSavedEditProduct[];
}
export const CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS = Object.freeze([
  "id", "skuCode", "productId", "productCode", "productName", "colorId", "colorName", "fitId", "fitName", "sizeId", "sizeName", "sizeGroupId", "barcodeAvailability"
] as const);
export type CurrentFormSavedEditSkuTupleV2 = readonly [EntityId<"sku">, string, EntityId<"product">, string, string,
  EntityId<"color">, string, EntityId<"fit">, string, EntityId<"size">, string, EntityId<"sizeGroup">, "UNAVAILABLE"];
export type CurrentFormSavedEditProductTupleV2 = readonly [EntityId<"product">, "ELIGIBLE", EntityId<"sizeGroup">]
  | readonly [EntityId<"product">, "UNAVAILABLE"];
export interface CurrentFormSavedEditSkuBatchWireV2 {
  readonly version: 2; readonly skus: readonly CurrentFormSavedEditSkuTupleV2[]; readonly products: readonly CurrentFormSavedEditProductTupleV2[];
}
export type CurrentFormBarcodeContext = { readonly kind: "SALES"; readonly hallId: EntityId<"hall">; readonly warehouseId: EntityId<"warehouse"> }
  | { readonly kind: "TRANSFER"; readonly fromWarehouseId: EntityId<"warehouse">; readonly toWarehouseId: EntityId<"warehouse"> }
  | { readonly kind: "SALES_DRAFT" } | { readonly kind: "TRANSFER_DRAFT" };
export interface CurrentFormBarcodeQuery { readonly context: CurrentFormBarcodeContext; readonly barcode: string;
  readonly includeProductSkus?: boolean; readonly customerId?: EntityId<"customer">;
}
type BarcodeHit = { readonly state: "FOUND"; readonly barcode: string;
  readonly binding: { readonly id: string; readonly kind: "MAIN" | "CONFIRMED_OLD" }; readonly sku: CurrentFormSku };
export type CurrentFormBarcodeResult = BarcodeHit
  | (BarcodeHit & { readonly product: CurrentFormProduct; readonly skus: readonly CurrentFormSku[] })
  | { readonly state: "NOT_FOUND" | "UNAVAILABLE"; readonly barcode: string; readonly binding: null; readonly sku: null };
export interface CurrentFormIdentity {
  readonly accountId: EntityId<"account">; readonly staffId: EntityId<"staff">;
  readonly role: "ADMIN" | "WAREHOUSE" | "SALESPERSON" | "FINANCE"; readonly hallId: EntityId<"hall"> | null;
}
export interface CurrentFormWarehouseStockQuery {
  readonly warehouseId: EntityId<"warehouse">;
  readonly skuIds: readonly EntityId<"sku">[];
}
export interface CurrentFormWarehouseStockResult {
  readonly warehouseId: EntityId<"warehouse">;
  readonly allowNegativeStock: boolean;
  readonly balances: Readonly<Record<string, string>>;
}
export type CurrentFormIntent = { readonly kind: "sales-references"; readonly parameters: CurrentSalesReferenceQuery }
  | { readonly kind: "transfer-warehouses"; readonly parameters: CurrentTransferWarehouseQuery }
  | { readonly kind: "products"; readonly parameters: CurrentFormProductQuery }
  | { readonly kind: "product-skus"; readonly parameters: CurrentFormProductSkuQuery }
  | { readonly kind: "sku-batch"; readonly parameters: CurrentFormSkuBatchQuery }
  | { readonly kind: "saved-edit-sku-batch"; readonly parameters: CurrentFormSkuBatchQuery }
  | { readonly kind: "barcode"; readonly parameters: CurrentFormBarcodeQuery }
  | { readonly kind: "warehouse-stock"; readonly parameters: CurrentFormWarehouseStockQuery };
export type CurrentFormReadGrant = { readonly kind: "all" }
  | { readonly kind: "halls"; readonly hallIds: readonly EntityId<"hall">[] };
export interface CurrentFormAuthorization {
  authorize(context: { readonly actor: ActorContext; readonly identity: CurrentFormIdentity }, intent: CurrentFormIntent,
    signal: AbortSignal): Promise<CurrentFormReadGrant>;
}
export interface CurrentFormReader {
  readSavedEditSkuBatch?(actor: ActorContext, parameters: CurrentFormSkuBatchQuery, signal: AbortSignal): Promise<CurrentFormSavedEditSkuBatch>;
  readBarcode?(actor: ActorContext, parameters: CurrentFormBarcodeQuery, signal: AbortSignal): Promise<CurrentFormBarcodeResult>;
  readWarehouseStock?(actor: ActorContext, parameters: CurrentFormWarehouseStockQuery, signal: AbortSignal): Promise<CurrentFormWarehouseStockResult>;
  readSalesReferences(actor: ActorContext, parameters: CurrentSalesReferenceQuery, signal: AbortSignal, mode?: "AUTHENTICATED_SELF"): Promise<CurrentFormPage<CurrentSalesReferenceItem>>;
  readTransferWarehouses(actor: ActorContext, parameters: CurrentTransferWarehouseQuery, signal: AbortSignal): Promise<CurrentFormPage<CurrentTransferWarehouse>>;
  readProducts(actor: ActorContext, parameters: CurrentFormProductQuery, signal: AbortSignal): Promise<CurrentFormPage<CurrentFormProduct>>;
  readProductSkus(actor: ActorContext, parameters: CurrentFormProductSkuQuery, signal: AbortSignal, includeStandardFit?: boolean): Promise<CurrentFormPage<CurrentFormSku>>;
  readSkuBatch(actor: ActorContext, parameters: CurrentFormSkuBatchQuery, signal: AbortSignal): Promise<readonly CurrentFormSku[]>;
}
