import type { RetainedSalesApproval, SalesRetainedApprovalHistory } from './sales-retained-approval.ts';
import type { NativeSalesReferenceFacts, NativeSalesReferenceMode } from "./sales-native-facts.ts";
import type { InventoryPostingTransaction } from "./inventory-posting.ts";
import type { RuntimeDocumentNumberTransaction } from "./runtime-document-number.ts";
import type { SalesDocument, SalesDraft, SalesLineRow, DocumentStatus } from "../../domain/src/documents.ts";
import type { InventoryBalanceRow, InventoryLedgerRow } from "../../domain/src/inventory.ts";
import type { EntityId, EntityKind, Version } from "../../domain/src/values.ts";
import type { NativeSalesSaveProposal } from './native-sales-preparation.ts';
import type { DocumentSpecificationResolution } from './document-specification.ts';

export type SalesAction = "SAVE" | "APPROVE" | "UNAPPROVE" | "VOID";
export interface ActorContext { readonly accountId: EntityId<"account">; readonly hallId: EntityId<"hall"> | null }
export interface CommandEnvelope { readonly actor: ActorContext; readonly requestKey: string }
export type LegacySalesCommand = CommandEnvelope & (
  { readonly action: "SAVE"; readonly expectedVersion: Version | null; readonly draft: SalesDraft }
  | { readonly action: "APPROVE" | "UNAPPROVE" | "VOID"; readonly salesId: EntityId<"sales">; readonly expectedVersion: Version; readonly batchApprove?: true; readonly confirmNegativeStock?: true }
);
export type SalesCommand = LegacySalesCommand | (CommandEnvelope & {
  readonly action: 'SAVE'; readonly expectedVersion: Version | null; readonly proposal: NativeSalesSaveProposal;
});
export interface SalesResult {
  readonly operationId: EntityId<"operation">; readonly salesId: EntityId<"sales">;
  readonly version: Version; readonly status: DocumentStatus; readonly ledgerEntryIds: readonly EntityId<"ledger">[];
}
export interface OperationReceiptRow {
  readonly id: EntityId<"operation">; readonly actorAccountId: EntityId<"account">;
  readonly requestKey: string; readonly requestHash: string; readonly action: SalesAction;
  readonly targetSalesId: EntityId<"sales">; readonly status: "COMMITTED"; readonly result: SalesResult; readonly completedAt: string;
}
export interface SalesAuditValues {
  readonly header: Pick<SalesDocument["header"], "version"> & Partial<Pick<SalesDocument["header"],
    "number" | "businessType" | "businessDate" | "hallId" | "salespersonId" | "customerId" | "warehouseId" | "status"
    | "createdByStaffId" | "approvedByStaffId" | "responsibleStaffId" | "grossAmount" | "orderDiscount" | "netDue" | "note" | "updatedAt" | "approvedByAccountId" | "approvedAt">>;
  readonly lines: readonly Pick<SalesLineRow, "id" | "lineNo" | "skuId" | "quantity" | "referencePrice" | "dealPrice" | "pricingRule" | "discountTenths" | "zeroConfirmed" | "lineAmount" | "allocatedDiscount" | "isGift" | "snapshot" | "isCurrent">[];
  readonly settlements: SalesDocument["settlements"];
}
export interface SalesAuditRow {
  readonly id: EntityId<"audit">; readonly operationId: EntityId<"operation">; readonly actorAccountId: EntityId<"account">;
  readonly salesId: EntityId<"sales">; readonly action: SalesAction; readonly occurredAt: string;
  readonly before: SalesAuditValues | null; readonly after: SalesAuditValues;
}
export interface StoredSales { readonly document: SalesDocument; readonly stockBasis: "RUNTIME_LEDGER" | "CUTOFF_HISTORY" }
export interface SalesCurrentIdentity {
  readonly accountId: EntityId<"account">; readonly staffId: EntityId<"staff">;
  readonly loginEnabled: boolean; readonly role: string; readonly roles?: readonly string[] | undefined; readonly employmentStatus: string;
  readonly hallId: EntityId<"hall"> | null; readonly hallEnabled: boolean | null;
}
export interface SalesTransaction extends InventoryPostingTransaction, RuntimeDocumentNumberTransaction {
  lockBalances?(keys: readonly { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }[]): Promise<void>;
  resolveDocumentSkus?(input: DocumentSpecificationResolution): Promise<readonly EntityId<'sku'>[]>;
  getCurrentSalesIdentity(accountId: EntityId<"account">): Promise<SalesCurrentIdentity | undefined>;
  getCurrentSalesReferenceFacts?(document: SalesDraft | SalesDocument, mode?: NativeSalesReferenceMode): Promise<NativeSalesReferenceFacts>;
  getCurrentSalesSnapshots?(skuIds: readonly EntityId<"sku">[]): Promise<ReadonlyMap<EntityId<"sku">, SalesLineRow["snapshot"]>>;
  getRetainedSalesApprovalHistory?(salesId: EntityId<"sales">, expectedVersion: Version, requireMigrationOrigin?: boolean): Promise<SalesRetainedApprovalHistory>;
  getSales(id: EntityId<"sales">): Promise<StoredSales | undefined>;
  putRuntimeSales(document: SalesDocument): Promise<void>;
  getReceipt(actorId: EntityId<"account">, requestKey: string): Promise<OperationReceiptRow | undefined>;
  insertReceipt(row: OperationReceiptRow): Promise<void>;
  getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<InventoryBalanceRow | undefined>;
  putBalance(row: InventoryBalanceRow): Promise<void>;
  listSalesLedger(salesId: EntityId<"sales">): Promise<readonly InventoryLedgerRow[]>;
  appendLedger(row: InventoryLedgerRow): Promise<void>;
  appendAudit(row: SalesAuditRow): Promise<void>;
}
export interface SalesUnitOfWork { transaction<T>(work: (tx: SalesTransaction) => Promise<T>): Promise<T> }
export interface SalesBusinessRules {
  assertDraftChange(previous: SalesDocument | undefined, draft: SalesDraft, tx?: SalesTransaction, stockBasis?: StoredSales["stockBasis"]): void | Promise<void>;
  assertReferencesAndEconomics(document: SalesDocument, tx?: SalesTransaction, retained?: RetainedSalesApproval, stockBasis?: StoredSales["stockBasis"]): void | Promise<void>;
}
export interface SalesAuthorization {
  assertAllowed(actor: ActorContext, action: SalesAction, document: SalesDocument | SalesDraft, tx?: SalesTransaction, mode?: "COMMAND" | "RECEIPT"): Promise<void>;
}
export interface SalesDependencies {
  readonly unitOfWork: SalesUnitOfWork; readonly rules: SalesBusinessRules; readonly authorization: SalesAuthorization;
  readonly now: () => string; readonly newId: <K extends EntityKind>(kind: K) => EntityId<K>;
}
