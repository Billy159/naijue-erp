import type { StocktakeStatus } from "../../domain/src/stocktake.ts";
import type { EntityId } from "../../domain/src/values.ts";
import type { ActorContext } from "./ports.ts";

export interface StocktakeReferenceOption { readonly id: string; readonly label: string; }
export interface StocktakeReferences { readonly warehouses: readonly StocktakeReferenceOption[]; readonly staff: readonly StocktakeReferenceOption[]; }
export interface StocktakeListQuery {
  readonly search: string; readonly status: StocktakeStatus | null; readonly warehouseId: string | null;
  readonly dateFrom: string | null; readonly dateTo: string | null; readonly page: number; readonly pageSize: number;
}
export interface StocktakeListItem {
  readonly id: EntityId<"stocktake">; readonly number: string; readonly businessDate: string;
  readonly warehouseId: EntityId<"warehouse">; readonly warehouseName: string;
  readonly responsibleStaffId: string | null; readonly responsibleStaffName: string | null; readonly status: StocktakeStatus;
  readonly totalBookQuantity: string; readonly totalCountedQuantity: string; readonly totalVarianceQuantity: string;
  readonly lineCount: number; readonly notes: string; readonly version: number; readonly createdAt: string; readonly updatedAt: string;
}
export interface StocktakeListResponse { readonly page: number; readonly pageSize: number; readonly total: number; readonly items: readonly StocktakeListItem[]; }
export interface StocktakeDetailLine {
  readonly id: EntityId<"stocktakeLine">; readonly lineNo: number; readonly skuId: EntityId<"sku">; readonly skuCode: string;
  readonly productId: EntityId<"product">; readonly productCode: string; readonly productName: string;
  readonly colorName: string; readonly fitName: string; readonly sizeName: string; readonly sizeGroupName: string;
  readonly bookQuantity: string; readonly bookStocktakeSeq: number; readonly countedQuantity: string; readonly varianceQuantity: string; readonly notes: string;
}
export interface StocktakeDetailResponse { readonly header: StocktakeListItem; readonly lines: readonly StocktakeDetailLine[]; }
export interface StocktakeBookStockItem { readonly skuId: EntityId<"sku">; readonly bookQuantity: string; readonly bookStocktakeSeq: number; }
export interface StocktakeBarcodeScanResult {
  readonly state: "FOUND" | "NOT_FOUND" | "DISABLED" | "AMBIGUOUS"; readonly barcode: string;
  readonly sku?: {
    readonly skuId: EntityId<"sku">; readonly skuCode: string; readonly productId: EntityId<"product">;
    readonly productCode: string; readonly productName: string; readonly colorName: string; readonly fitName: string;
    readonly sizeName: string; readonly sizeGroupName: string; readonly bookQuantity: string; readonly bookStocktakeSeq: number;
  };
}
export interface StocktakeSaveDraftInput {
  readonly stocktakeId?: string | null; readonly warehouseId: string; readonly businessDate: string;
  readonly responsibleStaffId?: string | null; readonly notes?: string;
  readonly lines: readonly { readonly skuId: string; readonly bookQuantity?: string; readonly bookStocktakeSeq?: number; readonly countedQuantity: string; readonly notes?: string }[];
}
export type StocktakeCommand =
  | { readonly requestKey: string; readonly action: "SAVE"; readonly expectedVersion: number | null; readonly draft: StocktakeSaveDraftInput }
  | { readonly requestKey: string; readonly action: "APPROVE" | "UNAPPROVE" | "VOID"; readonly stocktakeId: string; readonly expectedVersion: number };
export interface StocktakeCommandResult {
  readonly operationId: string; readonly stocktakeId: string; readonly number: string;
  readonly version: number; readonly status: StocktakeStatus; readonly ledgerEntryIds: readonly string[];
}
export interface StocktakeProductSkuOption {
  readonly skuId: EntityId<"sku">; readonly skuCode: string; readonly colorName: string; readonly fitName: string;
  readonly sizeName: string; readonly bookQuantity: string; readonly bookStocktakeSeq: number;
}
export interface StocktakeProductOption {
  readonly id: EntityId<"product">; readonly productCode: string; readonly name: string;
  readonly sizeGroupName: string; readonly skus: readonly StocktakeProductSkuOption[];
}
export interface StocktakeProductPage { readonly page: number; readonly pageSize: number; readonly total: number; readonly items: readonly StocktakeProductOption[]; }
export interface StocktakeStorePort {
  readReferences(actor: ActorContext): Promise<StocktakeReferences>;
  readProducts(actor: ActorContext, query: { readonly warehouseId: string; readonly search: string; readonly page: number; readonly pageSize: number }): Promise<StocktakeProductPage>;
  readList(actor: ActorContext, query: StocktakeListQuery): Promise<StocktakeListResponse>;
  readDetail(actor: ActorContext, stocktakeId: string): Promise<StocktakeDetailResponse>;
  readBookStock(actor: ActorContext, warehouseId: string, skuIds: readonly string[]): Promise<readonly StocktakeBookStockItem[]>;
  scanBarcode(actor: ActorContext, warehouseId: string, barcode: string): Promise<StocktakeBarcodeScanResult>;
  executeCommand(actor: ActorContext, command: StocktakeCommand): Promise<StocktakeCommandResult>;
}
