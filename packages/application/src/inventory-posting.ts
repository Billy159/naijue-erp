import { requireDomain } from "../../domain/src/errors.ts";
import type { InventoryBalanceRow, InventoryLedgerRow } from "../../domain/src/inventory.ts";
import { addQuantity, checkedQuantity, nextVersion, version } from "../../domain/src/values.ts";
import type { DocumentInventoryAnchor } from "../../domain/src/document-inventory-effects.ts";
import type { EntityId } from "../../domain/src/values.ts";

export interface InventoryPostingTransaction {
  getDocumentInventoryAnchor?(kind: "SALES" | "TRANSFER" | "PURCHASE", documentId: EntityId<"sales"> | EntityId<"transfer"> | EntityId<"purchase">): Promise<DocumentInventoryAnchor | undefined>;
  getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<InventoryBalanceRow | undefined>;
  assertAbsentBalanceIsPublishedZero?(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<void>;
  appendLedger(row: InventoryLedgerRow): Promise<void>;
  putBalance(row: InventoryBalanceRow): Promise<void>;
}
async function proveFirstUse(tx: InventoryPostingTransaction, entry: InventoryLedgerRow): Promise<void> {
  const firstApproval = entry.eventKind === "APPROVE" && entry.reversesEntryId === null && (entry.baselineAnchorOperationId ?? null) === null;
  const firstAnchoredReversal = entry.eventKind === "UNAPPROVE" && entry.reversesEntryId === null && (entry.baselineAnchorOperationId ?? null) !== null;
  requireDomain((firstApproval || firstAnchoredReversal) && tx.assertAbsentBalanceIsPublishedZero,
    "INVENTORY_NOT_READY", "Missing balance requires explicit published-zero proof for the first approval or verified anchor reversal");
  await tx.assertAbsentBalanceIsPublishedZero(entry.warehouseId, entry.skuId);
}
export async function assertPostingCoverage(tx: InventoryPostingTransaction, entries: readonly InventoryLedgerRow[]): Promise<void> {
  const balances = new Map<string, InventoryBalanceRow | undefined>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.warehouseId, entry.skuId]);
    if (!balances.has(key)) balances.set(key, await tx.getBalance(entry.warehouseId, entry.skuId));
    const balance = balances.get(key);
    if (balance === undefined) await proveFirstUse(tx, entry);
    const quantity = checkedQuantity((balance === undefined ? 0n : checkedQuantity(balance.quantity)) + checkedQuantity(entry.quantityDelta));
    balances.set(key, { warehouseId: entry.warehouseId, skuId: entry.skuId, quantity,
      version: balance ? nextVersion(balance.version) : version(1), lastOperationId: entry.operationId, updatedAt: entry.postedAt });
  }
}
export function advanceTimestampAfter(candidateIso: string, floorIsos: readonly (string | null | undefined)[]): string {
  const candidateMs = Date.parse(candidateIso);
  let targetMs = candidateMs;
  for (const floor of floorIsos) {
    if (!floor) continue;
    const floorMs = Date.parse(floor);
    if (!Number.isNaN(floorMs) && targetMs <= floorMs) targetMs = floorMs + 1;
  }
  return targetMs === candidateMs ? candidateIso : new Date(targetMs).toISOString();
}
export async function resolvePostLockTimestamp(
  tx: Pick<InventoryPostingTransaction, "getBalance">,
  touchedKeys: readonly { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }[],
  candidateIso: string,
  extraFloors: readonly (string | null | undefined)[] = [],
): Promise<string> {
  const floors: (string | null | undefined)[] = [...extraFloors];
  for (const key of touchedKeys) {
    const bal = await tx.getBalance(key.warehouseId, key.skuId);
    if (bal && bal.lastOperationId !== null) floors.push(bal.updatedAt);
  }
  return advanceTimestampAfter(candidateIso, floors);
}
export async function applyInventoryEntry(tx: InventoryPostingTransaction, entry: InventoryLedgerRow): Promise<void> {
  const balance = await tx.getBalance(entry.warehouseId, entry.skuId);
  if (balance === undefined) await proveFirstUse(tx, entry);
  const updated: InventoryBalanceRow = balance === undefined
    ? { warehouseId: entry.warehouseId, skuId: entry.skuId, quantity: checkedQuantity(entry.quantityDelta), version: version(1), lastOperationId: entry.operationId, updatedAt: entry.postedAt }
    : { ...balance, quantity: addQuantity(balance.quantity, entry.quantityDelta), version: nextVersion(balance.version), lastOperationId: entry.operationId, updatedAt: entry.postedAt };
  await tx.appendLedger(entry);
  await tx.putBalance(updated);
}
