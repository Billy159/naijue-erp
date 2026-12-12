import type { MerchandiseAnalysisPort } from "./merchandise-analysis-contracts.ts";

export type DispatchDays = 30 | 90 | 180;
export type DispatchGlobalTab = "good" | "bad";
export type DispatchStoreTab = "existing" | "unpushed";
export type DispatchSortKey = "score" | "sold" | "avgPrice" | "storeStock" | "priceDiff" | "pressStock";

export interface DispatchStoreOption {
  readonly hallId: string;
  readonly hallName: string;
  readonly defaultWarehouseId: string | null;
}

export interface DispatchCategoryOption {
  readonly categoryId: string;
  readonly categoryName: string;
}

export interface DispatchReferenceMetaDto {
  readonly sourceWarehouseId: string | null;
  readonly sourceWarehouseName: string;
  readonly stores: readonly DispatchStoreOption[];
  readonly categories: readonly DispatchCategoryOption[];
}

export interface DispatchTopStoreDto {
  readonly hallId: string;
  readonly hallName: string;
  readonly sold: number;
  readonly soldText?: string;
  readonly stock: number | null;
  readonly stockText?: string | null;
  readonly knownStock?: number;
  readonly knownStockText?: string;
  readonly hasPosSku?: boolean;
  readonly avgPrice: number | null;
  readonly avgPriceText?: string | null;
}

export interface DispatchReferenceItemDto {
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly categoryName: string | null;
  readonly whStock: number;
  readonly whStockText?: string;
  readonly whStockPartial?: boolean;
  readonly whCanDispatch?: boolean;
  readonly allStoreStock: number;
  readonly allStoreStockText?: string;
  readonly allStoreStockPartial?: boolean;
  readonly sold: number;
  readonly soldText?: string;
  readonly soldHalls: number;
  readonly purchasePrice: number | null;
  readonly purchasePriceText?: string | null;
  readonly avgPrice: number | null;
  readonly avgPriceText?: string | null;
  readonly lastShipDate: string | null;
  readonly daysSinceShip: number | null;
  readonly topSoldStores: readonly DispatchTopStoreDto[];
  readonly topPriceStores: readonly DispatchTopStoreDto[];
  readonly topPressStores: readonly DispatchTopStoreDto[];
  readonly storeStock: number | null;
  readonly storeStockText?: string | null;
  readonly storeHasPosSku?: boolean;
  readonly storeSold: number | null;
  readonly storeSoldText?: string | null;
  readonly storeAvgPrice: number | null;
  readonly storeAvgPriceText?: string | null;
  readonly priceDiff: number | null;
  readonly priceDiffText?: string | null;
}

export interface DispatchReferenceListFilter {
  readonly hallId?: string | null;
  readonly tab: DispatchGlobalTab | DispatchStoreTab;
  readonly keyword?: string | null;
  readonly categoryId?: string | null;
  readonly days: DispatchDays;
  readonly inStockOnly: boolean;
  readonly sortBy: DispatchSortKey;
  readonly page: number;
  readonly pageSize: 20 | 50 | 100;
}

export interface DispatchReferenceListDto {
  readonly mode: "ALL" | "STORE";
  readonly hallId: string | null;
  readonly hallName: string | null;
  readonly tab: DispatchGlobalTab | DispatchStoreTab;
  readonly days: DispatchDays;
  readonly primaryCount: number;
  readonly secondaryCount: number;
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly items: readonly DispatchReferenceItemDto[];
}

export interface DispatchProductHallRowDto {
  readonly hallId: string;
  readonly hallName: string;
  readonly defaultWarehouseId: string | null;
  readonly sold: number;
  readonly soldText?: string;
  readonly stock: number | null;
  readonly stockText?: string | null;
  readonly knownStock?: number;
  readonly knownStockText?: string;
  readonly hasPosSku?: boolean;
  readonly avgPrice: number | null;
  readonly avgPriceText?: string | null;
  readonly rawAvgPrice?: number | null;
  readonly priceRank?: number | null;
  readonly soldRank?: number | null;
  readonly stockRank?: number | null;
}

export interface DispatchProductHallsDto {
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly categoryName: string | null;
  readonly whStock: number;
  readonly whStockText?: string;
  readonly whStockPartial?: boolean;
  readonly whCanDispatch?: boolean;
  readonly allStoreStock: number;
  readonly allStoreStockText?: string;
  readonly allStoreStockPartial?: boolean;
  readonly sold: number;
  readonly soldText?: string;
  readonly soldHalls: number;
  readonly purchasePrice: number | null;
  readonly purchasePriceText?: string | null;
  readonly avgPrice: number | null;
  readonly avgPriceText?: string | null;
  readonly stores: readonly DispatchProductHallRowDto[];
}

export interface DispatchSkuSizeCellDto {
  readonly skuId: string;
  readonly sizeId: string;
  readonly sizeName: string;
  readonly displayOrder: number;
  readonly whStock: number | null;
  readonly whStockText?: string | null;
  readonly storeStock: number | null;
  readonly storeStockText?: string | null;
}

export interface DispatchSkuColorRowDto {
  readonly colorId: string;
  readonly colorName: string;
  readonly fitId: string | null;
  readonly fitName: string | null;
  readonly sizes: readonly DispatchSkuSizeCellDto[];
}

export interface DispatchProductSkuMatrixDto {
  readonly productId: string;
  readonly productCode: string;
  readonly productName: string;
  readonly sizeGroupId: string;
  readonly sizeColumns: readonly { readonly sizeId: string; readonly sizeName: string }[];
  readonly rows: readonly DispatchSkuColorRowDto[];
}

export interface DispatchSkuMatrixResultDto {
  readonly hallId: string;
  readonly hallName: string;
  readonly targetWarehouseId: string | null;
  readonly sourceWarehouseId: string | null;
  readonly sourceWarehouseName: string;
  readonly products: readonly DispatchProductSkuMatrixDto[];
}

export interface DispatchReplenishmentHintDto {
  readonly productId: string;
  readonly storeSold: number;
  readonly storeSoldText?: string;
  readonly storeStock: number | null;
  readonly storeStockText?: string | null;
  readonly storeHasPosSku?: boolean;
  readonly storeAvgPrice: number | null;
  readonly storeAvgPriceText?: string | null;
  readonly allAvgPrice: number | null;
  readonly allAvgPriceText?: string | null;
  readonly lastShipDate: string | null;
  readonly daysSinceShip: number | null;
}

export interface DispatchReferenceStorePort extends MerchandiseAnalysisPort {
  getMeta(): Promise<DispatchReferenceMetaDto>;
  queryList(filter: DispatchReferenceListFilter): Promise<DispatchReferenceListDto>;
  getProductHalls(productId: string, days: DispatchDays): Promise<DispatchProductHallsDto | null>;
  getSkuMatrix(hallId: string, productIds: readonly string[]): Promise<DispatchSkuMatrixResultDto | null>;
  getReplenishmentHints(hallId: string, productIds: readonly string[], days: DispatchDays): Promise<readonly DispatchReplenishmentHintDto[]>;
  resolveTransferWarehouses(hallId: string): Promise<{
    readonly fromWarehouseId: string;
    readonly toWarehouseId: string;
    readonly hallName: string;
  } | null>;
  hasOperationReceipt?(actorAccountId: string, requestKey: string): Promise<boolean>;
  findTransferReceipt?(actorAccountId: string, requestKey: string): Promise<string | null>;
  getWarehouseSkuStocks?(warehouseId: string, skuIds: readonly string[]): Promise<Readonly<Record<string, number | null>>>;
}

export class DispatchReferenceError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
