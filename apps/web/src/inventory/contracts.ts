import type { QueryRead } from '../loading/latest-query.ts';
import type { HttpQueryError } from '../transport/http-query.ts';

/** Published read DTO. The server supplies explicit known, unknown and inapplicable facts.
 * A completed transport is distinct from a source-unknown quantity; no client zero is inferred.
 * Read DTO only. No URL, authentication token, mutable cache, write or stock adjustment. */
export type InventoryPageSize = 100 | 200 | 500;
export type CandidateKind = 'product' | 'category' | 'warehouse' | 'supplier' | 'fit' | 'season';
export interface Selection { readonly id: string; readonly label: string }
export interface InventoryFilter {
  readonly products: readonly Selection[];
  readonly categories: readonly Selection[];
  readonly warehouses: readonly Selection[];
  readonly suppliers: readonly Selection[];
  readonly fits: readonly Selection[];
  readonly seasons: readonly Selection[];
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
}
export interface Candidate extends Selection {
  /** Required on product candidates; source code/name are not derived from label. */
  readonly code?: string;
  readonly name?: string;
  /** Required on category candidates; null is an actual root. */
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
  | { readonly state: 'known'; readonly skuId: string; readonly quantity: string }
  | { readonly state: 'unknown'; readonly skuId: string }
  | { readonly state: 'not-applicable' };
export interface StockTotal {
  readonly knownQuantity: string;
  readonly completeness: 'complete' | 'incomplete';
  readonly unknownCells: number;
}
export interface InventorySize extends Selection {}
export interface InventoryRow {
  readonly warehouse: Selection;
  /** Every column has an explicit state. Missing keys are invalid, not zero. */
  readonly cells: Readonly<Record<string, StockCell>>;
  readonly total: StockTotal;
}
export interface InventoryColorFit {
  readonly color: Selection;
  readonly fit: Selection;
  readonly rows: readonly InventoryRow[];
  readonly sizeTotals: Readonly<Record<string, StockTotal>>;
  readonly total: StockTotal;
  readonly skus?: readonly { readonly sizeId: string; readonly skuId: string }[];
}
export interface InventoryProduct {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly categoryLabel: string;
  readonly supplierLabel: string;
  readonly seasonLabel: string;
  readonly sizeGroup: Selection;
  /** Source order and full labels (e.g. 165/S), never inferred from a code. */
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
  /** Server-authorized full-filter summary. Never summed from the current page DOM. */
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
/** Released only after the output stream's matching committed complete frame. */
export interface InventoryOutputData {
  readonly readReference: string;
  readonly exactTotalProducts: number;
  readonly warehouseLabels: readonly string[];
  readonly allMatchesTotal: StockTotal;
  readonly products: readonly InventoryProduct[];
}
/** Incremental validated facts are operation-local until matching complete + normal EOF. */
export type InventoryOutputChunk = ({readonly kind:'summary'} & Omit<InventoryOutputData,'products'>)
  | {readonly kind:'product';readonly product:InventoryProduct}
  | ({readonly kind:'complete'} & Omit<InventoryOutputData,'products'>);
export interface InventoryOutputReader {
  /** No accumulated product DTO. Do not publish partial chunks as a successful output. */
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
  /** Only a clicked valid warehouse + SKU. The host authorizes and loads its ledger. */
  readonly onOpenCell?: (target: InventoryCellTarget) => void;
  readonly onViewProduct?: (product: Selection) => void;
}
export function emptyInventoryFilter(): InventoryFilter {
  return { products: [], categories: [], warehouses: [], suppliers: [], fits: [], seasons: [] };
}
