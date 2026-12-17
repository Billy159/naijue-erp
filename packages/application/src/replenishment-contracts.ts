export type ReplenishmentStatus = "PENDING" | "COMPLETED" | "WITHDRAWN";
export type ReplenishmentPrintStatus = "PENDING" | "PRINTED";
export type ReplenishmentSource = "ERP" | "WECHAT";
export interface ReplenishmentTrackingItem { readonly no: string; readonly carrier: string }
export interface ReplenishmentCategoryTag { readonly categoryName: string; readonly quantity: number }
export interface ReplenishmentStoreOption { readonly hallId: string; readonly hallName: string; readonly defaultWarehouseId: string | null; readonly staffNames?: readonly string[] }
export interface ReplenishmentLineDto { readonly id: string; readonly lineNo: number; readonly skuId: string; readonly productId: string; readonly quantity: number; readonly productCode: string; readonly productName: string; readonly categoryName: string | null; readonly colorName: string; readonly fitName: string | null; readonly sizeName: string; readonly sourceStock?: string | null; readonly sizeGroupSizes?: readonly string[] }
export interface ReplenishmentOrderSummaryDto { readonly id: string; readonly number: string; readonly businessDate: string; readonly hallId: string; readonly storeName: string; readonly authorName: string; readonly source: ReplenishmentSource; readonly status: ReplenishmentStatus; readonly note: string; readonly totalQuantity: number; readonly categories: readonly ReplenishmentCategoryTag[]; readonly printReadyAt: string; readonly printStatus: ReplenishmentPrintStatus; readonly printedAt: string | null; readonly printCount: number; readonly canWithdraw: boolean; readonly trackings: readonly ReplenishmentTrackingItem[]; readonly createdAt: string; readonly updatedAt?: string }
export interface ReplenishmentOrderDetailDto extends ReplenishmentOrderSummaryDto { readonly sourceWarehouseId: string | null; readonly sourceWarehouseName: string; readonly targetWarehouseId: string | null; readonly printClaimed?: boolean; readonly lines: readonly ReplenishmentLineDto[] }
export interface ReplenishmentPublicLineDto { readonly id: string; readonly lineNo: number; readonly skuId: string; readonly productId: string; readonly quantity: number; readonly productCode: string; readonly productName: string; readonly categoryName: string | null; readonly colorName: string; readonly fitName: string | null; readonly sizeName: string }
export interface ReplenishmentPublicOrderDetailDto { readonly id: string; readonly number: string; readonly businessDate: string; readonly hallId: string; readonly storeName: string; readonly authorName: string; readonly source: ReplenishmentSource; readonly status: ReplenishmentStatus; readonly note: string; readonly totalQuantity: number; readonly categories: readonly ReplenishmentCategoryTag[]; readonly printReadyAt: string; readonly canWithdraw: boolean; readonly trackings: readonly ReplenishmentTrackingItem[]; readonly createdAt: string; readonly lines: readonly ReplenishmentPublicLineDto[] }
export interface ReplenishmentListFilter { readonly unprintedOnly?: boolean; readonly startDate?: string | null; readonly endDate?: string | null; readonly status?: "ALL" | "PENDING" | "COMPLETED"; readonly hallId?: string | null; readonly productId?: string | null; readonly keyword?: string | null; readonly page?: number; readonly pageSize?: 20 | 50 | 100 | 200 }
export interface ReplenishmentListPageDto { readonly items: readonly ReplenishmentOrderSummaryDto[]; readonly totalCount: number; readonly totalQuantity: number; readonly page: number; readonly pageSize: number }
export interface ReplenishmentProductStockSizeDto { readonly skuId: string; readonly sizeName: string; readonly displayOrder: number; readonly stock: string | null }
export interface ReplenishmentProductStockColorDto { readonly colorName: string; readonly fitName: string | null; readonly sizes: readonly ReplenishmentProductStockSizeDto[] }
export interface ReplenishmentProductStockDto { readonly productId: string; readonly productCode: string; readonly productName: string; readonly categoryName: string | null; readonly totalStock: string | null; readonly colors: readonly ReplenishmentProductStockColorDto[] }
export interface ReplenishmentConfigDto { readonly publicPath: string; readonly bufferMinutes: number; readonly sfSenderPhoneLast4: string; readonly sourceWarehouseId: string | null; readonly sourceWarehouseName: string; }
export interface ReplenishmentTrackingStep { readonly time: string; readonly description: string }
export interface ReplenishmentTrackingResultDto { readonly trackingNo: string; readonly carrier: string; readonly isSigned: boolean; readonly fallback: boolean; readonly queryUrl: string; readonly tracks: readonly ReplenishmentTrackingStep[]; readonly fetchedAt: string }
export interface ReplenishmentCreateInput { readonly hallId: string; readonly authorName: string; readonly note: string; readonly source: ReplenishmentSource; readonly clientRequestKey?: string | null; readonly items: readonly { readonly skuId: string; readonly quantity: number; readonly expectedProductId?: string; readonly expectedColorName?: string; readonly expectedFitName?: string | null; readonly expectedSizeName?: string }[] }
export class ReplenishmentError extends Error { readonly code: string; readonly status: number; constructor(code: string, message: string, status = 400) { super(message); this.code = code; this.status = status; } }
export interface InternalReplenishmentConfig extends ReplenishmentConfigDto { readonly publicToken: string; readonly logisticsApiUrl: string | null; readonly logisticsApiKey: string | null }
export interface ReplenishmentStorePort {
  getConfig(): Promise<InternalReplenishmentConfig>;
  updateConfig(patch: { readonly bufferMinutes?: number; readonly sfSenderPhoneLast4?: string; readonly logisticsApiUrl?: string | null; readonly logisticsApiKey?: string | null }): Promise<InternalReplenishmentConfig>;
  listStores(): Promise<readonly ReplenishmentStoreOption[]>;
  searchProductStock(queryText: string, limit?: number): Promise<readonly ReplenishmentProductStockDto[]>;
  createOrder(input: ReplenishmentCreateInput, actorAccountId: string | null): Promise<ReplenishmentOrderDetailDto>;
  getReminders(): Promise<{ readonly pending: number; readonly unprinted: number }>;
  listOrders(filter: ReplenishmentListFilter, restrictHallId: string | null): Promise<ReplenishmentListPageDto>;
  getOrderDetail(orderId: string, restrictHallId: string | null): Promise<ReplenishmentOrderDetailDto | null>;
  withdrawOrder(orderId: string, restrictHallId: string | null, requireSource?: ReplenishmentSource): Promise<ReplenishmentOrderDetailDto>;
  deleteOrder(orderId: string): Promise<{ readonly id: string; readonly number: string }>;
  shipOrders(orderIds: readonly string[], trackings: readonly ReplenishmentTrackingItem[], actorAccountId: string, expectedStatus?: "PENDING" | "COMPLETED", expectedTrackingNos?: readonly string[], expectedUpdatedAtById?: Readonly<Record<string, string>>): Promise<{ readonly updatedCount: number }>;
  revertToPending(orderId: string, expectedTrackingNos?: readonly string[], expectedUpdatedAt?: string): Promise<void>;
  markPrinted(orderId: string, opts?: { readonly mode?: "claim" | "confirm" | "release"; readonly expectedClaimedAt?: string }): Promise<{ readonly printCount: number; readonly printedAt: string; readonly claimedAt?: string }>;
  getTrackingCache(trackingNo: string): Promise<{ readonly carrier: string; readonly isSigned: boolean; readonly tracks: readonly ReplenishmentTrackingStep[]; readonly fetchedAt: string } | null>;
  saveTrackingCache(input: { readonly trackingNo: string; readonly carrier: string; readonly phoneLast4: string; readonly isSigned: boolean; readonly tracks: readonly ReplenishmentTrackingStep[] }): Promise<void>;
}
