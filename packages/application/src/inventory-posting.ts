import { requireDomain } from "../../domain/src/errors.ts";
import { NegativeStockError, type NegativeStockShortage } from "../../domain/src/negative-stock-error.ts";
import type { InventoryBalanceRow, InventoryLedgerRow } from "../../domain/src/inventory.ts";
import { addQuantity, checkedQuantity, nextVersion, version } from "../../domain/src/values.ts";
import type { DocumentInventoryAnchor } from "../../domain/src/document-inventory-effects.ts";
import type { EntityId } from "../../domain/src/values.ts";

export interface InventoryPostingTransaction {
  getDocumentInventoryAnchor?(kind: "SALES" | "TRANSFER" | "PURCHASE", documentId: EntityId<"sales"> | EntityId<"transfer"> | EntityId<"purchase">): Promise<DocumentInventoryAnchor | undefined>;
  getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<InventoryBalanceRow | undefined>;
  getWarehouseAllowNegativeStock?(warehouseId: EntityId<"warehouse">): Promise<boolean>;
  assertAbsentBalanceIsPublishedZero?(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<void>;
  applyInventoryBatch?(entries: readonly InventoryLedgerRow[]): Promise<void>;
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
export async function applyInventoryEntries(tx: InventoryPostingTransaction, entries: readonly InventoryLedgerRow[]): Promise<void> {
  if (tx.applyInventoryBatch && entries.some(e => e.warehouseId !== entries[0]!.warehouseId || e.skuId !== entries[0]!.skuId)) return tx.applyInventoryBatch(entries);
  for (const entry of entries) await applyInventoryEntry(tx, entry);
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

/**
 * Enforces hall-level negative-stock approval policy on already-locked balances:
 * - SAVE is never checked (negative stock always permitted on drafts).
 * - UNAPPROVE is never checked (reversals always permitted).
 * - APPROVE: if any outbound (warehouse, sku) balance would drop below 0:
 *   - allowNegativeStock === false -> throws INSUFFICIENT_STOCK with exact shortages.
 *   - allowNegativeStock === true && !confirmNegativeStock -> throws NEGATIVE_STOCK_CONFIRMATION_REQUIRED.
 *   - allowNegativeStock === true && confirmNegativeStock === true -> permitted.
 */
export async function assertApprovalNegativeStockPolicy(
  tx: InventoryPostingTransaction,
  entries: readonly InventoryLedgerRow[],
  confirmNegativeStock: boolean,
  options?: { readonly disallowNegativeStock?: boolean; readonly disallowMessage?: string },
): Promise<void> {
  if (typeof tx.getWarehouseAllowNegativeStock !== "function") return;
  const deltaByKey = new Map<string, { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku">; delta: bigint }>();
  for (const entry of entries) {
    const key = `${entry.warehouseId}:${entry.skuId}`;
    const existing = deltaByKey.get(key);
    const delta = checkedQuantity(entry.quantityDelta);
    if (existing) existing.delta += delta;
    else deltaByKey.set(key, { warehouseId: entry.warehouseId, skuId: entry.skuId, delta });
  }
  const shortages: NegativeStockShortage[] = [];
  const affectedWarehouses = new Set<EntityId<"warehouse">>();
  for (const item of deltaByKey.values()) {
    if (item.delta >= 0n) continue;
    const balance = await tx.getBalance(item.warehouseId, item.skuId);
    const current = balance === undefined ? 0n : checkedQuantity(balance.quantity);
    const after = checkedQuantity(current + item.delta);
    if (after < 0n) {
      affectedWarehouses.add(item.warehouseId);
      shortages.push({
        warehouseId: item.warehouseId,
        skuId: item.skuId,
        currentQuantity: current.toString(),
        deltaQuantity: item.delta.toString(),
        afterQuantity: after.toString(),
      });
    }
  }
  if (shortages.length === 0) return;
  if (options?.disallowNegativeStock === true) {
    throw new NegativeStockError(
      "INSUFFICIENT_STOCK",
      options.disallowMessage ?? "出库仓库存不足，当前账号无法进行负库存审核",
      false,
      shortages,
    );
  }
  let allAllowed = true;
  for (const warehouseId of affectedWarehouses) {
    const allowed = await tx.getWarehouseAllowNegativeStock(warehouseId);
    if (!allowed) {
      allAllowed = false;
      break;
    }
  }
  if (!allAllowed) {
    throw new NegativeStockError(
      "INSUFFICIENT_STOCK",
      "出库仓库存不足，当前营业厅不允许负库存审核",
      false,
      shortages,
    );
  }
  if (!confirmNegativeStock) {
    throw new NegativeStockError(
      "NEGATIVE_STOCK_CONFIRMATION_REQUIRED",
      "审核后将产生负库存，请核对当前库存并确认后再审核",
      true,
      shortages,
    );
  }
}
