export const categoryGroups = [
  { key: "all", name: "全部" }, { key: "warm", name: "羽绒/大衣" }, { key: "jacket", name: "夹克/风衣" },
  { key: "suit", name: "西服" }, { key: "knit", name: "毛衫" }, { key: "inner", name: "卫衣/T恤/衬衫" }, { key: "pants", name: "裤装" },
] as const;
export type GroupFilter = typeof categoryGroups[number]["key"];
export type CategoryGroup = Exclude<GroupFilter, "all"> | "other";
export const periods = ["7d", "14d", "30d", "90d", "this_month", "last_month", "custom"] as const;
export type Period = typeof periods[number];
export const analysisRoles = ["best", "profit", "shortage", "overstock"] as const;
export type AnalysisRole = typeof analysisRoles[number];
export const productTags = ["new_arrival", "best", "profit", "shortage", "overstock"] as const;
export type ProductTag = typeof productTags[number];
export const warehouseActionCodes = ["reorder", "missing", "slow", "price"] as const;
export type WarehouseActionCode = typeof warehouseActionCodes[number];
export const sortColumns = ["", "sold", "gmv", "mom", "yoy", "14d", "ly", "wh", "store", "stock", "margin", "rate", "capital"] as const;

export interface AnalysisDates { readonly period: Period; readonly startDate: string; readonly endDate: string; readonly today: string; readonly periodDays: number; readonly lyStart: string; readonly lyEnd: string }
export interface AnalysisQuery extends AnalysisDates { readonly hallId: string | null; readonly canViewProfit: boolean }
export interface AnalysisListFilter extends AnalysisQuery {
  readonly keyword: string; readonly seasonIds: readonly string[]; readonly catGroup: GroupFilter;
  readonly role: AnalysisRole | "all"; readonly tags?: readonly ProductTag[]; readonly actions?: readonly WarehouseActionCode[];
  readonly sortCol: typeof sortColumns[number]; readonly page: number; readonly pageSize: 20 | 50 | 100;
}
export interface Hall { readonly hallId: string; readonly hallName: string; readonly city: string }
export interface Option { readonly id: string; readonly name: string }
export interface AnalysisMeta {
  readonly sourceWarehouseId: string | null; readonly sourceWarehouseName: string; readonly canViewProfit: boolean;
  readonly halls: readonly Hall[]; readonly seasons: readonly Option[]; readonly categoryGroups: typeof categoryGroups;
}
export interface Spec { readonly skuId: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string }
export interface AnalysisSpec extends Spec { readonly transferable: boolean }
export interface StockCell extends AnalysisSpec { readonly stock: number | null; readonly sold: number; readonly isHot: boolean; readonly isMissing: boolean }
export interface RouteLine extends Spec { readonly quantity: number }
export interface AllocationRoute {
  readonly type: "WH" | "CROSS" | "RETURN"; readonly fromHallId: string | null; readonly toHallId: string | null;
  readonly fromName: string; readonly toName: string; readonly isFullClear: boolean; readonly sameCity: boolean;
  readonly lines: readonly RouteLine[]; readonly note: string;
}
export interface Trend {
  readonly sold: number; readonly revenue: number; readonly sold30d: number; readonly prevSold30d: number;
  readonly soldMomPct: number | null; readonly soldYoyPct: number | null;
  readonly revenue30d: number; readonly prevRevenue30d: number; readonly lyRevenue: number | null;
  readonly revenueMomPct: number | null; readonly revenueYoyPct: number | null;
  readonly sold14d: number; readonly prev14d: number; readonly momentumPct: number; readonly lySold: number | null;
  readonly avgPrice: number | null; readonly outletSold: number; readonly bulkSold: number;
}
export interface HallAnalysis extends Hall, Trend {
  readonly sold60d: number; readonly stockComplete: boolean; readonly stock: number | null; readonly outletStock: number | null;
  readonly firstArrivalDate: string | null; readonly lastArrivalDate: string | null; readonly daysInHall: number | null; readonly daysSinceArrival: number | null;
  readonly isBroken: boolean; readonly actions: readonly WarehouseActionCode[]; readonly cells: readonly StockCell[];
}
export interface Capacity { readonly onShelfCount: number; readonly sold30d: number; readonly isCrowded: boolean; readonly suggestion: string }
export interface ProductBase {
  readonly productId: string; readonly productCode: string; readonly productName: string; readonly categoryName: string;
  readonly catGroup: CategoryGroup; readonly year?: number | null; readonly supplierName?: string | null; readonly seasons: readonly Option[]; readonly sizeGroupId: string;
  readonly isDualFit: boolean; readonly cost: number | null; readonly retailPrice: number | null;
}
export type PriceHall = Hall & { readonly avgPrice: number };
export type RouteSummary = Omit<AllocationRoute, "lines"> & { readonly quantity: number | string };
export interface AnalysisItem extends ProductBase, Trend {
  readonly whStock: number | null; readonly whPositiveStock: number | null; readonly storeStock: number | null;
  readonly totalStock: number | null; readonly whHotStock: number | null; readonly canTransfer: boolean;
  readonly hasAnyHotSpec: boolean; readonly needReorder: boolean;
  readonly unitMargin: number | null; readonly totalMargin: number | null; readonly marginRate: number | null;
  readonly catAvgMarginRate: number | null; readonly tiedCapital: number | null;
  readonly brokenHallCount: number; readonly needCrossHallCount: number; readonly sellingHallCount: number; readonly retailHallCount: number;
  readonly stockedHallCount: number; readonly totalHallCount: number; readonly unstockedHallCount: number; readonly protectedOnly: boolean;
  readonly highestPriceHall: PriceHall | null; readonly lowestPriceHall: PriceHall | null;
  readonly preferredCross: RouteSummary | null; readonly overstockAction: "transfer" | "return" | "protected" | "observe"; readonly overstockRoute: RouteSummary | null;
  readonly productTags: readonly ProductTag[]; readonly tagReasons: Partial<Record<ProductTag, string>>; readonly actionCounts: Partial<Record<WarehouseActionCode, number>>;
  readonly hallSold: number | null; readonly hallRevenue: number | null; readonly hallStock: number | null; readonly hallDays: number | null;
  readonly hallBulkSold: number | null; readonly hallOutletSold: number | null; readonly hallOutletStock: number | null; readonly hallAvgPrice: number | null;
  readonly hallSold14d: number | null; readonly hallPrev14d: number | null; readonly hallMomentumPct: number | null; readonly hallLySold: number | null;
  readonly hallSold30d: number | null; readonly hallPrevSold30d: number | null; readonly hallSoldMomPct: number | null; readonly hallSoldYoyPct: number | null;
  readonly hallRevenue30d: number | null; readonly hallPrevRevenue30d: number | null; readonly hallLyRevenue: number | null;
  readonly hallRevenueMomPct: number | null; readonly hallRevenueYoyPct: number | null;
  readonly isHallOverstock: boolean; readonly isHallBroken: boolean; readonly isUnstockedHot: boolean; readonly suggestion: string | null;
}
export interface AnalysisContext extends Pick<AnalysisQuery, "period" | "startDate" | "endDate" | "hallId" | "canViewProfit"> {
  readonly mode: "ALL" | "STORE"; readonly hallName: string | null;
}
export interface AnalysisList extends AnalysisContext {
  readonly isSearching: boolean; readonly roleCounts: { new_arrival?: number; best: number; profit: number | null; shortage: number; overstock: number };
  readonly actionCounts: Record<WarehouseActionCode, number>; readonly catGroupCounts: Record<GroupFilter | "other", number>;
  readonly summary: {
    readonly totalSold: number; readonly totalRevenue: number; readonly totalMargin: number | null;
    readonly totalTiedCapital: number | null; readonly totalOverstockQty: number | null;
    readonly totalWhStock: number | null; readonly totalStoreStock: number | null;
  };
  readonly total: number; readonly page: number; readonly pageSize: number; readonly items: readonly AnalysisItem[];
}
export interface AnalysisProduct extends AnalysisContext, AnalysisItem {
  readonly sourceWarehouseId: string | null; readonly sourceWarehouseName: string;
  readonly colors: readonly Option[]; readonly fits: readonly Option[];
  readonly sizeColumns: readonly { sizeId: string; sizeName: string; displayOrder: number }[];
  readonly matrix: readonly StockCell[]; readonly routes: readonly AllocationRoute[];
  readonly halls: readonly HallAnalysis[]; readonly unstockedHalls: readonly (HallAnalysis & Capacity)[];
}
export interface MerchandiseAnalysisPort {
  getAnalysisMeta(canViewProfit: boolean): Promise<AnalysisMeta>;
  queryAnalysisList(filter: AnalysisListFilter): Promise<AnalysisList>;
  getAnalysisProduct(productId: string, query: AnalysisQuery): Promise<AnalysisProduct | null>;
}
