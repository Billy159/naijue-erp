import type { CustomerPriceTier } from "./customer-pricing.ts";
import type { HistoricalSalesHallEvidence } from './historical-sales-hall-evidence.ts';
import type { OrdinaryDocumentPage, OrdinarySalesSummary, OrdinarySalesTotalsQuery, OrdinaryDocumentTotals, OrdinarySalesTotals } from './ordinary-document-query.ts';
import type { ActorContext, SalesAction } from "./ports.ts";
import type { DocumentStatus, SalesBusinessType, SalesDocument, SalesHeaderRow } from "../../domain/src/documents.ts";
import type { BusinessDate, EntityId, MinorAmount, Version } from "../../domain/src/values.ts";

export type SalesQueryPageSize = 20 | 50 | 100 | 200;
export const SALES_QUERY_MAX_FILTER_IDS = 1000;
export interface SalesQueryFilter {
  readonly startDate: BusinessDate | null; readonly endDate: BusinessDate | null;
  readonly statuses: readonly DocumentStatus[]; readonly businessTypes: readonly SalesBusinessType[];
  readonly hallIds: readonly EntityId<"hall">[]; readonly salespersonIds: readonly EntityId<"staff">[];
  readonly customerIds: readonly EntityId<"customer">[]; readonly warehouseIds: readonly EntityId<"warehouse">[];
  readonly productIds?: readonly EntityId<"product">[];
  readonly number: string | null;
}
export interface SalesListQuery { readonly filter: SalesQueryFilter; readonly page: number; readonly pageSize: SalesQueryPageSize }
export type SalesFilterReferenceKind = "hall" | "salesperson" | "customer" | "warehouse";
export interface SalesFilterReferenceQuery {
  readonly kind: SalesFilterReferenceKind;
  readonly search: string; readonly page: number; readonly pageSize: 20;
}
export interface SalesFilterReference { readonly id: string; readonly label: string }
export interface SalesFilterReferencePage { readonly page: number; readonly exactTotal: bigint; readonly items: readonly SalesFilterReference[] }
export interface SalesDetailQuery { readonly salesId: EntityId<"sales"> }
export interface SalesHistoryQuery extends SalesDetailQuery { readonly page: number; readonly pageSize: SalesQueryPageSize }
export type SalesReadIntent =
  | { readonly kind: "list"; readonly parameters: SalesListQuery }
  | { readonly kind: "detail"; readonly parameters: SalesDetailQuery }
  | { readonly kind: "history"; readonly parameters: SalesHistoryQuery };
export interface SalesReadScopeClause {
  readonly hallId?: EntityId<"hall">; readonly warehouseId?: EntityId<"warehouse">;
  readonly salespersonId?: EntityId<"staff">; readonly createdByAccountId?: EntityId<"account">;
  readonly createdHallId?: EntityId<"hall">;
}
export type SalesReadScope = { readonly kind: "all" } | { readonly kind: "restricted"; readonly clauses: readonly SalesReadScopeClause[] };
export interface SalesQueryAuthorization { authorize(actor: ActorContext, intent: SalesReadIntent, signal: AbortSignal): Promise<SalesReadScope> }
export interface SalesScopedRead<P> { readonly actor: ActorContext; readonly scope: SalesReadScope; readonly parameters: P; readonly signal: AbortSignal }
export interface SalesSummaryQuantities {
  readonly quantity: bigint | null; readonly incomingQuantity: bigint | null; readonly outgoingQuantity: bigint | null;
}
export type SalesSummary = Pick<SalesHeaderRow, "id" | "number" | "businessType" | "businessDate" | "hallId" | "salespersonId" | "customerId" | "warehouseId" | "status" | "version" | "grossAmount" | "orderDiscount" | "netDue" | "updatedAt" | "responsibleStaffId"> & SalesSummaryQuantities & {
  readonly historicalHallEvidence?: HistoricalSalesHallEvidence;
  readonly historicalHallDiffersFromCurrent?: boolean;
  readonly hallName: string | null; readonly warehouseName: string; readonly customerName: string; readonly salespersonName: string | null; readonly responsibleName: string | null; readonly createdByName: string | null; readonly approvedByName: string | null;
};
export interface SalesListPage { readonly page: number; readonly pageSize: SalesQueryPageSize; readonly exactTotal: bigint; readonly items: readonly SalesSummary[] }
export type DocumentHistoryCoverage = "PUBLISHED_AUTHORIZED" | "NOT_PUBLISHED" | "AUTHORIZATION_UNAVAILABLE";
export interface DocumentProductSummary {
  readonly productCount: bigint | null;
  readonly items: readonly { readonly productId: string | null; readonly productCodeSnapshot: string | null; readonly productNameSnapshot: string | null }[];
  readonly hasMore: boolean;
}
export interface DocumentCategorySummary {
  readonly categoryCount?: bigint | null;
  readonly basis: "CURRENT" | "UNKNOWN";
  readonly metric: "QUANTITY" | "PRODUCT_COUNT";
  readonly items: readonly { readonly categoryId: string | null; readonly categoryName: string | null; readonly value: bigint }[];
  readonly hasMore: boolean;
}
export interface DocumentListIdentity {
  readonly categorySummary?: DocumentCategorySummary;
  readonly dataset: "LIVE" | "HISTORY"; readonly batchId: string | null; readonly documentId: string;
  readonly effectiveVersion: number; readonly productSummary: DocumentProductSummary;
}
export type SalesUnifiedSummary = (SalesSummary & DocumentListIdentity & { readonly dataset: "LIVE"; readonly batchId: null })
  | (Omit<SalesSummary, "businessDate" | "updatedAt" | "createdByName" | "quantity" | "incomingQuantity" | "outgoingQuantity" | "grossAmount" | "orderDiscount" | "netDue" | "hallName" | "warehouseName" | "customerName"> & DocumentListIdentity & {
    readonly dataset: "HISTORY"; readonly batchId: string; readonly businessDate: BusinessDate | null; readonly updatedAt: string | null;
    readonly createdLocalAt: string | null; readonly updatedLocalAt: string | null;
    readonly createdByName: string | null; readonly hallName: string | null; readonly warehouseName: string | null; readonly customerName: string | null;
    readonly quantity: bigint | null; readonly incomingQuantity: bigint | null; readonly outgoingQuantity: bigint | null;
    readonly grossAmount: bigint | null; readonly orderDiscount: bigint | null; readonly netDue: bigint | null;
  });
export interface SalesUnifiedListPage {
  readonly page: number; readonly pageSize: SalesQueryPageSize; readonly exactTotal: bigint;
  readonly items: readonly SalesUnifiedSummary[]; readonly historyCoverage: DocumentHistoryCoverage;
  readonly totals: { readonly quantity: bigint | null; readonly incomingQuantity: bigint | null; readonly outgoingQuantity: bigint | null;
    readonly grossAmount: bigint | null; readonly orderDiscount: bigint | null; readonly netDue: bigint | null };
}
export interface SalesSettlementNames {
  readonly settlementId: EntityId<"settlement">; readonly paymentAccountId: EntityId<"paymentAccount">;
  readonly accountNameSnapshot: string | null; readonly methodNameSnapshot: string | null;
  readonly currentAccountName: string; readonly currentMethodName: string;
}
export interface SalesHistoricalOrigin {
  readonly kind:'SIGNED_SALE'; readonly originalOrderDiscount:MinorAmount;
}
export interface SalesDetailCustomerPricing {
  readonly priceTier: CustomerPriceTier;
  readonly creditLimit: string | null;
  readonly balance: string;
  readonly balanceScoped?: boolean;
  readonly isHallDefaultCustomer?: boolean;
}
export interface SalesPrintSizeGroupMember {
  readonly sizeId: EntityId<"size">;
  readonly name: string;
  readonly displayOrder: number;
}
export interface SalesPrintSizeGroup {
  readonly sizeGroupId: EntityId<"sizeGroup">;
  readonly code: string;
  readonly name: string;
  readonly members: readonly SalesPrintSizeGroupMember[];
}
export interface SalesPrintCatalog {
  readonly lineSizeGroupIds: Readonly<Record<string, EntityId<"sizeGroup"> | null>>;
  readonly sizeGroups: readonly SalesPrintSizeGroup[];
}
export interface SalesDetail {
  readonly historicalHallEvidence?: HistoricalSalesHallEvidence;
  readonly historicalHallDiffersFromCurrent?: boolean;
  readonly historicalSaleOrigin?:SalesHistoricalOrigin;
  readonly productSummary?: DocumentProductSummary; readonly categorySummary?: DocumentCategorySummary;
  readonly customerPricing?: SalesDetailCustomerPricing;
  readonly lineMinimumPrices?: Readonly<Record<string, string | null>>;
  readonly printCatalog?: SalesPrintCatalog;
  readonly document: SalesDocument; readonly stockBasis: "RUNTIME_LEDGER" | "CUTOFF_HISTORY";
  readonly referenceNames: Pick<SalesSummary, "hallName" | "salespersonName" | "customerName" | "warehouseName" | "responsibleName" | "createdByName">;
  readonly settlementNames: readonly SalesSettlementNames[];
}
export interface SalesHistoryEntry {
  readonly id: EntityId<"audit">; readonly operationId: EntityId<"operation">; readonly actorAccountId: EntityId<"account">;
  readonly action: SalesAction; readonly occurredAt: string; readonly oldVersion: Version | null; readonly newVersion: Version;
}
export interface SalesHistoryPage { readonly salesId: EntityId<"sales">; readonly page: number; readonly pageSize: SalesQueryPageSize; readonly exactTotal: bigint; readonly items: readonly SalesHistoryEntry[] }
export interface TrustedSalesSnapshotReader {
  readTotals?(read: SalesScopedRead<OrdinarySalesTotalsQuery>): Promise<OrdinaryDocumentTotals<OrdinarySalesTotals>>;
  readReferences(read: SalesScopedRead<SalesFilterReferenceQuery>): Promise<SalesFilterReferencePage>;
  readList(read: SalesScopedRead<SalesListQuery>, firstScreenBundle?: true): Promise<SalesListPage | SalesUnifiedListPage | OrdinaryDocumentPage<OrdinarySalesSummary, OrdinarySalesTotals>>;
  readDetail(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail>;
  readViewDetail?(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail>;
  readEditDetail?(read: SalesScopedRead<SalesDetailQuery>): Promise<SalesDetail>;
  readHistory?(read: SalesScopedRead<SalesHistoryQuery>): Promise<SalesHistoryPage>;
}
export interface SalesQueryDependencies { readonly authorization: SalesQueryAuthorization; readonly reader: TrustedSalesSnapshotReader }
