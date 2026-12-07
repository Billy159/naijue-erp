import type { BusinessDate, EntityId } from "../../domain/src/values.ts";
import type { InventoryQueryAuthorization, InventoryReadScope, InventorySelection } from "./inventory-query-contracts.ts";
import type { ActorContext } from "./ports.ts";
import type { InventoryLedgerBalanceTransition } from "./inventory-ledger-balance-transition.ts";

export const INVENTORY_LEDGER_MAX_PAGE_SIZE = 200;
export interface InventoryLedgerCursor { readonly postedAt: string; readonly entryId: EntityId<"ledger"> }
export const INVENTORY_LEDGER_BUSINESS_TYPES = ["BASELINE", "TRANSFER_IN", "TRANSFER_OUT", "SALE", "RETURN", "EXCHANGE", "PURCHASE_IN", "PURCHASE_RETURN", "STOCKTAKE_IN", "STOCKTAKE_OUT", "UNAPPROVE", "UNKNOWN"] as const;
export type InventoryLedgerBusinessType = typeof INVENTORY_LEDGER_BUSINESS_TYPES[number];
export interface InventoryLedgerFilter {
  readonly dateFrom: string | null; readonly dateTo: string | null;
  readonly businessType: InventoryLedgerBusinessType | null;
  readonly source: string;
}
export interface InventoryLedgerQuery {
  readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku">;
  readonly pageSize: number; readonly after: InventoryLedgerCursor | null;
  readonly page?: number; readonly filter?: InventoryLedgerFilter;
}
export interface InventoryLedgerSku {
  readonly id: EntityId<"sku">; readonly code: string;
  readonly product: { readonly id: EntityId<"product">; readonly code: string; readonly name: string };
  readonly color: InventorySelection; readonly fit: InventorySelection & { readonly code: string };
  readonly sizeGroup: InventorySelection; readonly size: InventorySelection & { readonly code: string | null };
}
export type InventoryLedgerSource =
  | { readonly kind: "SALES"; readonly salesId: EntityId<"sales"> | null; readonly salesLineId: EntityId<"salesLine"> | null; readonly endpoint: "SALES_WAREHOUSE" }
  | { readonly kind: "TRANSFER"; readonly transferId: EntityId<"transfer"> | null; readonly transferLineId: EntityId<"transferLine"> | null; readonly endpoint: "FROM" | "TO" }
  | { readonly kind: "PURCHASE"; readonly purchaseId: EntityId<"purchase"> | null; readonly purchaseLineId: EntityId<"purchaseLine"> | null; readonly endpoint: "PURCHASE_WAREHOUSE" }
  | { readonly kind: "STOCKTAKE"; readonly stocktakeId: EntityId<"stocktake"> | null; readonly stocktakeLineId: EntityId<"stocktakeLine"> | null; readonly endpoint: "STOCKTAKE_WAREHOUSE" }
  | { readonly kind: "HISTORY_REVISION"; readonly documentKind: "SALES"; readonly revisionId: EntityId<"operation"> | null; readonly salesId: EntityId<"sales"> | null; readonly salesLineId: EntityId<"salesLine"> | null; readonly endpoint: "SALES_WAREHOUSE" }
  | { readonly kind: "HISTORY_REVISION"; readonly documentKind: "TRANSFER"; readonly revisionId: EntityId<"operation"> | null; readonly transferId: EntityId<"transfer"> | null; readonly transferLineId: EntityId<"transferLine"> | null; readonly endpoint: "FROM" | "TO" }
  | { readonly kind: "CUTOFF_BASELINE"; readonly importBatchId: string; readonly endpoint: "IMPORT_BASELINE" };
export interface InventoryLedgerEntry {
  readonly id: EntityId<"ledger">; readonly operationId: EntityId<"operation">; readonly eventKind: "APPROVE" | "UNAPPROVE" | "CUTOFF_BASELINE" | "HISTORY_REVISION";
  readonly quantityDelta: string; readonly source: InventoryLedgerSource; readonly sourceDocumentVersion: number | null;
  readonly reversesEntryId: EntityId<"ledger"> | null; readonly baselineAnchorOperationId?: EntityId<"operation">; readonly businessDate: BusinessDate;
  readonly postedAt: string;
  readonly display?: {
    readonly date: string; readonly businessType: InventoryLedgerBusinessType;
    readonly sourceNumber: string | null;
    readonly operator: { readonly accountId: string | null; readonly name: string | null; readonly labelBasis: "CURRENT_REFERENCE" };
    readonly balanceTransition: InventoryLedgerBalanceTransition;
    readonly navigation: "NOT_CHECKED";
  };
}
export interface InventoryLedgerPage {
  readonly pageSize: number; readonly labelBasis: "CURRENT_REFERENCE";
  readonly warehouse: InventorySelection & { readonly hallId: EntityId<"hall"> };
  readonly sku: InventoryLedgerSku; readonly entries: readonly InventoryLedgerEntry[];
  readonly nextCursor: InventoryLedgerCursor | null;
  readonly page?: number; readonly filteredTotal?: string;
}
export interface InventoryLedgerSnapshot { readonly readReference: string; readonly readiness: "ready"; readonly data: InventoryLedgerPage }
export interface InventoryLedgerScopedRead {
  readonly actor: ActorContext; readonly scope: InventoryReadScope; readonly parameters: InventoryLedgerQuery; readonly signal: AbortSignal;
}
export interface TrustedInventoryLedgerSnapshotReader { readLedger(read: InventoryLedgerScopedRead): Promise<InventoryLedgerSnapshot> }
export interface InventoryLedgerQueryDependencies {
  readonly authorization: InventoryQueryAuthorization;
  readonly reader: TrustedInventoryLedgerSnapshotReader;
}
