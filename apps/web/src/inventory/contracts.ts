import type { QueryRead } from '../loading/latest-query.ts';
import type { HttpQueryError } from '../transport/http-query.ts';

export type InventoryPageSize = 100 | 200 | 500;
export type CandidateKind = 'product' | 'category' | 'warehouse' | 'supplier' | 'fit' | 'season' | 'color' | 'year';
export interface Selection { readonly id: string; readonly label: string }
export interface InventoryFilter {
  readonly products: readonly Selection[];
  readonly categories: readonly Selection[];
  readonly warehouses: readonly Selection[];
  readonly suppliers: readonly Selection[];
  readonly fits: readonly Selection[];
  readonly seasons: readonly Selection[];
  readonly years?: readonly Selection[];
  readonly colors?: readonly Selection[];
}
export interface InventoryParameters {
  readonly filter: InventoryFilter;
  readonly page: number;
  readonly pageSize: InventoryPageSize;
}
export interface CandidateParameters {
  readonly kind: CandidateKind;
  readonly search: string;
  readonly page: number;
  readonly pageSize: 20;
  readonly selectedIds: readonly string[];
  readonly categoryIds: readonly string[];
  readonly productIds?: readonly string[];
  readonly includeDisabled?: boolean;
}
export interface Candidate extends Selection {
  readonly code?: string;
  readonly name?: string;
  readonly parentId?: string | null;
  readonly disabled?: boolean;
  readonly parentLabel?: string;
  readonly depth?: 0 | 1;
}
export interface CandidatePage {
  readonly items: readonly Candidate[];
  readonly exactTotal: number;
  readonly page: number;
}
export type StockCell =
  | { readonly state: 'known'; readonly skuId: string | null; readonly quantity: string }
  | { readonly state: 'unknown'; readonly skuId: string };
export interface StockTotal {
  readonly knownQuantity: string;
  readonly completeness: 'complete' | 'incomplete';
  readonly unknownCells: number;
}
export interface InventorySize extends Selection {}
export interface InventoryRow {
  readonly warehouse: Selection;
  readonly cells: Readonly<Record<string, StockCell>>;
  readonly total: StockTotal;
}
export interface InventoryColorFit {
  readonly color: Selection;
  readonly fit: Selection;
  readonly rows: readonly InventoryRow[];
  readonly sizeTotals: Readonly<Record<string, StockTotal>>;
  readonly total: StockTotal;
  readonly skus?: readonly { readonly sizeId: string; readonly skuId: string; readonly mainBarcode?: string | null }[];
}
export interface InventoryProduct {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly categoryLabel: string;
  readonly supplierLabel: string;
  readonly seasonLabel: string;
  readonly systemCode?: string | null;
  readonly retailPrice?: string | null;
  readonly sizeGroup: Selection;
  readonly sizes: readonly InventorySize[];
  readonly colorFits: readonly InventoryColorFit[];
  readonly sizeTotals: Readonly<Record<string, StockTotal>>;
  readonly total: StockTotal;
}
export interface InventoryPage {
  readonly page: number;
  readonly pageSize: InventoryPageSize;
  readonly exactTotalProducts: number;
  readonly products: readonly InventoryProduct[];
  readonly warehouseLabels: readonly string[];
  readonly allMatchesTotal: StockTotal;
  readonly readReference: string;
}
export type InventoryPageRows = Omit<InventoryPage, 'allMatchesTotal'>;
export type InventoryPageView = InventoryPageRows & { readonly allMatchesTotal?: StockTotal };
export interface InventoryReader {
  readPage?(read: QueryRead<InventoryParameters>): Promise<InventoryPageView>;
  readTotal?(read: QueryRead<InventoryParameters>): Promise<StockTotal>;
  readInventory(read: QueryRead<InventoryParameters>): Promise<InventoryPage>;
  readCandidates(read: QueryRead<CandidateParameters>): Promise<CandidatePage>;
}
export interface InventoryOutputData {
  readonly readReference: string;
  readonly exactTotalProducts: number;
  readonly warehouseLabels: readonly string[];
  readonly allMatchesTotal: StockTotal;
  readonly products: readonly InventoryProduct[];
}
export type InventoryOutputChunk = ({readonly kind:'summary'} & Omit<InventoryOutputData,'products'>)
  | {readonly kind:'product';readonly product:InventoryProduct}
  | ({readonly kind:'complete'} & Omit<InventoryOutputData,'products'>);
export interface InventoryOutputReader {
  streamOutput?(read: QueryRead<InventoryFilter>): AsyncIterable<InventoryOutputChunk>;
  readOutput(read: QueryRead<InventoryFilter>): Promise<InventoryOutputData>;
}
export interface InventoryOutputCapability {
  readonly reader: InventoryOutputReader;
  readonly onAccessFailure: (error: HttpQueryError) => void;
}
export interface InventoryCellTarget {
  readonly productId: string;
  readonly productLabel: string;
  readonly color: Selection;
  readonly fit: Selection;
  readonly size: Selection;
  readonly warehouse: Selection;
  readonly skuId: string;
  readonly readReference: string;
}
export interface InventoryActions {
  readonly onOpenCell?: (target: InventoryCellTarget) => void;
  readonly onViewProduct?: (product: Selection) => void;
}
export interface InventoryDisplaySettings {
  readonly category: boolean;
  readonly supplier: boolean;
  readonly fit: boolean;
  readonly sizeGroup: boolean;
  readonly season: boolean;
  readonly subtotal: boolean;
  readonly total: boolean;
  readonly sizeDescription: boolean;
}
export const defaultDisplaySettings: InventoryDisplaySettings = {
  category: true,
  supplier: false,
  fit: false,
  sizeGroup: false,
  season: false,
  subtotal: false,
  total: true,
  sizeDescription: false,
};
export function emptyInventoryFilter(): InventoryFilter {
  return { products: [], categories: [], warehouses: [], suppliers: [], fits: [], seasons: [] };
}
