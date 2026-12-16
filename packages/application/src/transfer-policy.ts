import { requireDomain } from "../../domain/src/errors.ts";
import { isSalespersonOnly, tryNormalizeStaffRoles } from "../../domain/src/roles.ts";
import { entityId } from "../../domain/src/values.ts";
import type { EntityId } from "../../domain/src/values.ts";
import type { TransferAuthorization, TransferDocument, TransferReferences, TransferWarehouseFact } from "./transfer-ports.ts";

function validIdentityId(kind: "account" | "staff" | "hall", value: unknown): boolean {
  try { return typeof value === "string" && entityId(kind, value) === value; } catch { return false; }
}
export function createSourceConfirmedTransferAuthorization(): TransferAuthorization {
  return { async assertAllowed(actor, action, document, previous, tx, mode = "COMMAND") {
    requireDomain(tx, "TRANSFER_POLICY_CONTEXT_REQUIRED", "Transfer authorization requires transaction-local trusted warehouse facts");
    requireDomain(typeof tx.getCurrentTransferIdentity === "function", "FORBIDDEN", "Transfer action requires current transaction identity");
    const identity = await tx.getCurrentTransferIdentity(actor.accountId);
    requireDomain(identity && validIdentityId("account", actor.accountId) && identity.accountId === actor.accountId
      && validIdentityId("staff", identity.staffId) && identity.loginEnabled === true && identity.employmentStatus === "在职"
      && ["ADMIN", "WAREHOUSE", "SALESPERSON"].includes(identity.role)
      && (identity.roles === undefined || tryNormalizeStaffRoles(identity.roles) !== null)
      && identity.role === actor.role && identity.hallId === actor.hallId
      && (identity.hallId === null ? identity.hallEnabled === null : validIdentityId("hall", identity.hallId) && identity.hallEnabled === true),
    "FORBIDDEN", "Current account is not authorized for transfer actions");
    const fromWarehouse = await tx.getWarehouseFact(document.header.fromWarehouseId);
    const toWarehouse = await tx.getWarehouseFact(document.header.toWarehouseId);
    requireDomain(fromWarehouse !== undefined && toWarehouse !== undefined, "WAREHOUSE_UNAVAILABLE", "Both warehouses must exist");
    if (identity.role !== "SALESPERSON") return;
    const pureSalesperson = isSalespersonOnly(identity);
    requireDomain(identity.hallId !== null, "FORBIDDEN", "Salesperson requires an authoritative hall");
    const creator = previous?.header ?? ("createdRole" in document.header ? (document as TransferDocument).header : undefined);
    const touchesHall = fromWarehouse.hallId === identity.hallId || toWarehouse.hallId === identity.hallId;
    if (mode === "RECEIPT") {
      const createdHere = creator ? creator.createdRole === "SALESPERSON" && creator.createdHallId === identity.hallId
        && creator.createdByAccountId === actor.accountId : false;
      requireDomain(createdHere || touchesHall, "FORBIDDEN", "Transfer is outside current hall visibility");
      return;
    }
    requireDomain(action !== "UNAPPROVE", "FORBIDDEN", "Salespeople cannot unapprove transfers");
    if (action === "APPROVE") {
      requireDomain(toWarehouse.hallId === identity.hallId, "FORBIDDEN", "Salespeople can only approve incoming transfers to their current hall");
      return;
    }
    if (action === "SAVE") {
      if (pureSalesperson) requireDomain(fromWarehouse.hallId === identity.hallId, "FORBIDDEN", "Salespeople can only save transfers from their current hall");
    } else requireDomain(touchesHall, "FORBIDDEN", "Transfer must involve salesperson's current hall");
    if (creator) {
      requireDomain(creator.createdRole === "SALESPERSON" && creator.createdHallId === identity.hallId
        && creator.createdByAccountId === actor.accountId,
      "FORBIDDEN", "Salespeople can only operate on their own hall transfers");
    }
  } };
}
export function createSourceConfirmedTransferReferences(): TransferReferences {
  return { async assertValid(tx, _actor, action, previous, proposed) {
    const header = proposed.header;
    requireDomain(header.fromWarehouseId !== header.toWarehouseId, "SAME_WAREHOUSE", "Transfer warehouses must differ");
    const fromFact = await tx.getWarehouseFact(header.fromWarehouseId);
    const toFact = await tx.getWarehouseFact(header.toWarehouseId);
    requireDomain(fromFact && toFact, "WAREHOUSE_UNAVAILABLE", "Warehouse does not exist");
    if (action === "SAVE" || action === "APPROVE") {
      const fromActive = fromFact.enabled && fromFact.hallEnabled;
      const toActive = toFact.enabled && toFact.hallEnabled;
      requireDomain(toActive, "WAREHOUSE_UNAVAILABLE", "Target warehouse and hall must be enabled");
      if (!fromActive) {
        requireDomain(fromFact.hasNonzeroInventory, "WAREHOUSE_UNAVAILABLE", "Disabled warehouses may only transfer out existing nonzero inventory");
        if (typeof tx.getWarehouseSkuQuantities === "function") {
          const requestedBySku = new Map<EntityId<"sku">, bigint>();
          for (const line of proposed.lines.filter(line => line.isCurrent)) {
            requestedBySku.set(line.skuId, (requestedBySku.get(line.skuId) ?? 0n) + line.quantity);
          }
          const balances = await tx.getWarehouseSkuQuantities(header.fromWarehouseId, [...requestedBySku.keys()]);
          for (const [skuId, requested] of requestedBySku) {
            const available = balances.get(skuId) ?? 0n;
            requireDomain(available > 0n && requested <= available, "WAREHOUSE_UNAVAILABLE", "停用仓库仅允许调出当前正库存规格，且调出数量不能超过现有库存");
          }
        }
      }
    }
    const remaining = new Map<string, bigint>();
    if ((action === "SAVE" || action === "APPROVE") && previous && previous.header.fromWarehouseId === header.fromWarehouseId
      && previous.header.toWarehouseId === header.toWarehouseId) {
      for (const line of previous.lines.filter(line => line.isCurrent)) remaining.set(line.skuId, (remaining.get(line.skuId) ?? 0n) + line.quantity);
    }
    for (const line of proposed.lines.filter(line => line.isCurrent)) {
      const sku = await tx.getSkuFact(line.skuId);
      requireDomain(sku, "SKU_UNAVAILABLE", "Formal SKU is missing");
      if (sku.enabled || (action !== "SAVE" && action !== "APPROVE")) continue;
      const allowance = remaining.get(line.skuId) ?? 0n;
      requireDomain((action === "SAVE" || action === "APPROVE") && line.quantity > 0n && line.quantity <= allowance, "SKU_UNAVAILABLE", "Disabled SKU cannot introduce or increase usage or move endpoints");
      remaining.set(line.skuId, allowance - line.quantity);
    }
  },
  async assertLockedBalances(tx, action, proposed) {
    if (action !== "APPROVE") return;
    const fromFact = await tx.getWarehouseFact(proposed.header.fromWarehouseId);
    requireDomain(fromFact, "WAREHOUSE_UNAVAILABLE", "Warehouse does not exist");
    if (fromFact.enabled && fromFact.hallEnabled) return;
    const requestedBySku = new Map<EntityId<"sku">, bigint>();
    for (const line of proposed.lines.filter(line => line.isCurrent)) {
      requestedBySku.set(line.skuId, (requestedBySku.get(line.skuId) ?? 0n) + line.quantity);
    }
    for (const [skuId, requested] of requestedBySku) {
      const locked = await tx.getBalance(proposed.header.fromWarehouseId, skuId);
      const available = locked?.quantity ?? 0n;
      requireDomain(available > 0n && requested <= available, "WAREHOUSE_UNAVAILABLE", "停用仓库仅允许调出当前正库存规格，且调出数量不能超过现有库存");
    }
  } };
}
