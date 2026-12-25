import type { DocumentStatus, PurchaseBusinessType, PurchaseHeaderRow, PurchaseLineRow, SkuSnapshot } from "../../domain/src/documents.ts";
import type { InventoryBalanceRow, InventoryLedgerRow } from "../../domain/src/inventory.ts";
import type { BusinessDate, EntityId, EntityKind, MinorAmount, Version } from "../../domain/src/values.ts";
import type { DocumentSpecification, DocumentSpecificationResolution } from "./document-specification.ts";
import type { InventoryPostingTransaction } from "./inventory-posting.ts";
import type { ActorContext } from "./ports.ts";
import type { RuntimeDocumentNumberTransaction } from "./runtime-document-number.ts";
import type { TransferRole } from "./transfer-ports.ts";
import type { DocumentCategorySummary } from "./sales-query-ports.ts";
import type { TransferDetailCatalog, TransferWarehousePage, TransferWarehouseQuery } from "./transfer-query-ports.ts";

export type PurchaseAction = "SAVE" | "APPROVE" | "UNAPPROVE" | "VOID";
export interface PurchaseActor extends ActorContext {
  readonly role: TransferRole;
  readonly roles?: readonly TransferRole[] | undefined;
}
export interface PurchaseDocument { readonly header: PurchaseHeaderRow; readonly lines: readonly PurchaseLineRow[] }
export interface PurchaseSaveProposalLine {
  readonly lineId?: string;
  readonly skuId?: string;
  readonly spec?: DocumentSpecification;
  readonly quantity: string;
  readonly unitPrice: string;
}
export interface PurchaseSaveProposal {
  readonly purchaseId: EntityId<"purchase"> | null;
  readonly businessDate: string;
  readonly businessType: PurchaseBusinessType;
  readonly supplierId: string;
  readonly warehouseId: string;
  readonly responsibleStaffId?: string | null;
  readonly note: string | null;
  readonly lines: readonly PurchaseSaveProposalLine[];
}
export type PurchaseCommand =
  | { readonly actor: PurchaseActor; readonly requestKey: string; readonly action: "SAVE"; readonly expectedVersion: Version | null; readonly proposal: PurchaseSaveProposal }
  | { readonly actor: PurchaseActor; readonly requestKey: string; readonly action: "APPROVE"; readonly purchaseId: EntityId<"purchase">; readonly expectedVersion: Version; readonly confirmNegativeStock?: boolean }
  | { readonly actor: PurchaseActor; readonly requestKey: string; readonly action: "UNAPPROVE" | "VOID"; readonly purchaseId: EntityId<"purchase">; readonly expectedVersion: Version };
export interface PurchaseResult {
  readonly operationId: EntityId<"operation">; readonly purchaseId: EntityId<"purchase">;
  readonly version: Version; readonly status: DocumentStatus; readonly ledgerEntryIds: readonly EntityId<"ledger">[];
}
export interface PurchaseReceiptRow {
  readonly id: EntityId<"operation">; readonly actorAccountId: EntityId<"account">; readonly requestKey: string;
  readonly requestHash: string; readonly action: PurchaseAction; readonly targetPurchaseId: EntityId<"purchase">;
  readonly status: "COMMITTED"; readonly result: PurchaseResult; readonly completedAt: string;
}
export interface PurchaseReceiptView {
  readonly requestKey: string; readonly action: PurchaseAction; readonly status: "COMMITTED";
  readonly completedAt: string; readonly result: PurchaseResult;
}
export interface PurchaseAuditValues {
  readonly header: Pick<PurchaseHeaderRow, "number" | "businessType" | "businessDate" | "supplierId" | "warehouseId" | "status" | "version" | "totalAmount" | "note" | "responsibleStaffId">
    & Partial<Pick<PurchaseHeaderRow, "createdByStaffId" | "approvedByStaffId">>;
  readonly lines: readonly Omit<PurchaseLineRow, "purchaseId">[];
}
export interface PurchaseAuditRow {
  readonly id: EntityId<"audit">; readonly operationId: EntityId<"operation">; readonly actorAccountId: EntityId<"account">;
  readonly purchaseId: EntityId<"purchase">; readonly action: PurchaseAction; readonly occurredAt: string;
  readonly before: PurchaseAuditValues | null; readonly after: PurchaseAuditValues;
}
export interface StoredPurchase { readonly document: PurchaseDocument; readonly stockBasis: "RUNTIME_LEDGER" | "CUTOFF_HISTORY" }
export interface PurchaseCurrentIdentity {
  readonly accountId: EntityId<"account">; readonly staffId: EntityId<"staff">;
  readonly loginEnabled: boolean; readonly role: string; readonly roles?: readonly string[] | undefined;
  readonly employmentStatus: string;
  readonly hallId: EntityId<"hall"> | null; readonly hallEnabled: boolean | null;
}
export interface PurchaseWarehouseFact { readonly id: EntityId<"warehouse">; readonly enabled: boolean; readonly hallEnabled: boolean }
export interface PurchaseSupplierFact { readonly id: EntityId<"supplier">; readonly enabled: boolean }
export interface PurchaseSkuFact { readonly id: EntityId<"sku">; readonly enabled: boolean; readonly inSizeGroup?: boolean }
export interface PurchaseResponsibleStaffFact {
  readonly id: EntityId<"staff">;
  readonly role: string;
  readonly roles?: readonly string[] | undefined;
  readonly employmentStatus: string;
}

export interface PurchaseTransaction extends InventoryPostingTransaction, RuntimeDocumentNumberTransaction {
  resolveDocumentSkus(input: DocumentSpecificationResolution): Promise<readonly EntityId<"sku">[]>;
  getCurrentPurchaseIdentity(accountId: EntityId<"account">): Promise<PurchaseCurrentIdentity | undefined>;
  getCurrentPurchaseSnapshots(skuIds: readonly EntityId<"sku">[]): Promise<ReadonlyMap<EntityId<"sku">, SkuSnapshot>>;
  getPurchase(id: EntityId<"purchase">): Promise<StoredPurchase | undefined>;
  putRuntimePurchase(document: PurchaseDocument): Promise<void>;
  getReceipt(actorId: EntityId<"account">, requestKey: string): Promise<PurchaseReceiptRow | undefined>;
  insertReceipt(row: PurchaseReceiptRow): Promise<void>;
  getWarehouseFact(id: EntityId<"warehouse">): Promise<PurchaseWarehouseFact | undefined>;
  getSupplierFact(id: EntityId<"supplier">): Promise<PurchaseSupplierFact | undefined>;
  getResponsibleStaffFact(id: EntityId<"staff">): Promise<PurchaseResponsibleStaffFact | undefined>;
  prefetchSkuFacts?(skuIds: readonly EntityId<"sku">[]): Promise<void>;
  getSkuFact(id: EntityId<"sku">): Promise<PurchaseSkuFact | undefined>;
  lockBalances(keys: readonly { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }[]): Promise<void>;
  getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<InventoryBalanceRow | undefined>;
  putBalance(row: InventoryBalanceRow): Promise<void>;
  listPurchaseLedger(id: EntityId<"purchase">): Promise<readonly InventoryLedgerRow[]>;
  appendLedger(row: InventoryLedgerRow): Promise<void>;
  appendAudit(row: PurchaseAuditRow): Promise<void>;
}
export interface PurchaseUnitOfWork { transaction<T>(work: (tx: PurchaseTransaction) => Promise<T>): Promise<T> }
export interface PurchaseDependencies {
  readonly unitOfWork: PurchaseUnitOfWork;
  readonly now: () => string;
  readonly newId: <K extends EntityKind>(kind: K) => EntityId<K>;
}

export const PURCHASE_QUERY_MAX_PAGE_SIZE = 200;
export interface PurchaseQueryFilter {
  readonly startDate: BusinessDate | null; readonly endDate: BusinessDate | null;
  readonly businessTypes: readonly PurchaseBusinessType[];
  readonly statuses: readonly DocumentStatus[];
  readonly supplierIds: readonly EntityId<"supplier">[];
  readonly warehouseIds: readonly EntityId<"warehouse">[];
  readonly productIds?: readonly EntityId<"product">[];
  readonly responsibleStaffId: EntityId<"staff"> | null;
  readonly keyword: string | null;
}
export interface PurchaseListQuery { readonly filter: PurchaseQueryFilter; readonly page: number; readonly pageSize: number }
export interface PurchaseTotalsQuery { readonly filter: PurchaseQueryFilter }
export interface PurchaseDetailQuery { readonly purchaseId: EntityId<"purchase"> }
export interface PurchaseHistoryQuery { readonly purchaseId: EntityId<"purchase">; readonly page: number; readonly pageSize: number }
export interface PurchaseProductDefaultsQuery { readonly productIds: readonly EntityId<"product">[] }
export interface PurchaseResponsibleStaffQuery { readonly search: string; readonly page: number; readonly pageSize: number }
export interface PurchaseResponsibleStaffCandidate { readonly id: EntityId<"staff">; readonly name: string }
export interface PurchaseResponsibleStaffPage {
  readonly page: number; readonly pageSize: number; readonly exactTotal: bigint;
  readonly items: readonly PurchaseResponsibleStaffCandidate[];
}
export interface PurchaseReferenceNames {
  readonly supplierCode: string; readonly supplierName: string;
  readonly warehouseName: string; readonly hallName: string;
  readonly responsibleName: string | null;
  readonly createdByName: string | null; readonly approvedByName: string | null;
}
export interface PurchaseSummary {
  readonly id: EntityId<"purchase">; readonly number: string; readonly businessType: PurchaseBusinessType;
  readonly businessDate: BusinessDate; readonly supplierId: EntityId<"supplier">; readonly supplierCode: string; readonly supplierName: string;
  readonly warehouseId: EntityId<"warehouse">; readonly warehouseName: string;
  readonly status: DocumentStatus; readonly version: Version; readonly totalAmount: MinorAmount;
  readonly incomingQuantity: bigint; readonly returnQuantity: bigint; readonly netQuantity: bigint;
  readonly productSummary: string | null; readonly categorySummary: DocumentCategorySummary; readonly note: string | null;
  readonly responsibleStaffId: EntityId<"staff"> | null; readonly responsibleName: string | null;
  readonly createdByAccountId: EntityId<"account"> | null; readonly createdByName: string | null;
  readonly approvedByName: string | null; readonly createdAt: string | null; readonly updatedAt: string | null;
}
export interface PurchaseListPage { readonly page: number; readonly pageSize: number; readonly exactTotal: bigint; readonly items: readonly PurchaseSummary[] }
export interface PurchaseTotals {
  readonly documentCount: bigint; readonly incomingQuantity: bigint; readonly returnQuantity: bigint;
  readonly netQuantity: bigint; readonly totalAmount: MinorAmount;
}
export interface PurchaseDetail {
  readonly document: PurchaseDocument; readonly stockBasis: "RUNTIME_LEDGER" | "CUTOFF_HISTORY";
  readonly references: PurchaseReferenceNames; readonly catalog: TransferDetailCatalog;
  readonly categorySummary: DocumentCategorySummary;
}
export interface PurchaseHistoryEntry {
  readonly id: EntityId<"audit">; readonly operationId: EntityId<"operation">; readonly actorAccountId: EntityId<"account">;
  readonly actorName: string | null; readonly action: PurchaseAction; readonly occurredAt: string;
  readonly oldVersion: Version | null; readonly newVersion: Version;
}
export interface PurchaseHistoryPage extends PurchaseHistoryQuery { readonly exactTotal: bigint; readonly items: readonly PurchaseHistoryEntry[] }
export interface PurchaseProductDefault {
  readonly productId: EntityId<"product">; readonly purchasePrice: string | null;
  readonly supplierId: EntityId<"supplier"> | null; readonly supplierName: string | null; readonly supplierEnabled: boolean | null;
}
export interface PurchaseProductDefaultsResult { readonly items: readonly PurchaseProductDefault[] }
export interface PurchaseQueryContext<P> { readonly actor: PurchaseActor; readonly parameters: P; readonly signal: AbortSignal }
export interface TrustedPurchaseQueryReader {
  readList(read: PurchaseQueryContext<PurchaseListQuery>): Promise<PurchaseListPage>;
  readTotals(read: PurchaseQueryContext<PurchaseTotalsQuery>): Promise<PurchaseTotals>;
  readDetail(read: PurchaseQueryContext<PurchaseDetailQuery>): Promise<PurchaseDetail>;
  readHistory(read: PurchaseQueryContext<PurchaseHistoryQuery>): Promise<PurchaseHistoryPage>;
  readWarehouses(read: PurchaseQueryContext<TransferWarehouseQuery>): Promise<TransferWarehousePage>;
  readProductDefaults(read: PurchaseQueryContext<PurchaseProductDefaultsQuery>): Promise<PurchaseProductDefaultsResult>;
  readResponsibleStaff(read: PurchaseQueryContext<PurchaseResponsibleStaffQuery>): Promise<PurchaseResponsibleStaffPage>;
}
