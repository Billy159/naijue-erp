import { DomainError } from "../../domain/src/errors.ts";
import { quantity } from "../../domain/src/values.ts";

export type InventoryLedgerBalanceTransition =
  | { readonly state: "UNKNOWN"; readonly before: null; readonly after: null; readonly reason: "NO_RECORDED_BALANCE_TRANSITION" }
  | { readonly state: "KNOWN"; readonly before: string; readonly after: string; readonly reason: "RECORDED_BALANCE_TRANSITION" };
export interface InventoryLedgerBalanceContext {
  readonly eventKind: "APPROVE" | "UNAPPROVE" | "CUTOFF_BASELINE" | "HISTORY_REVISION";
  readonly sourceKind: "SALES" | "TRANSFER" | "PURCHASE" | "STOCKTAKE" | "CUTOFF_BASELINE" | "HISTORY_REVISION";
  readonly quantityDelta: string;
}
type Reject = () => never;
const invalid: Reject = () => { throw new DomainError("INVALID_INVENTORY_LEDGER_RESPONSE", "Invalid recorded inventory balance transition"); };
const unknown = (): InventoryLedgerBalanceTransition => Object.freeze({ state: "UNKNOWN", before: null, after: null, reason: "NO_RECORDED_BALANCE_TRANSITION" });
function delta(context: InventoryLedgerBalanceContext, reject: Reject): bigint {
  try { const value = quantity(context.quantityDelta); if (value === 0n) reject(); return value; } catch { return reject(); }
}
export function checkedInventoryLedgerBalanceTransition(value: unknown, context: InventoryLedgerBalanceContext, reject: Reject = invalid): InventoryLedgerBalanceTransition {
  const change = delta(context, reject);
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) reject();
  const keys = ["state", "before", "after", "reason"];
  if (Object.keys(value).length !== keys.length) reject();
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) reject();
  }
  const row = value as Record<string, unknown>;
  if (row.state === "UNKNOWN") {
    if (row.before !== null || row.after !== null || row.reason !== "NO_RECORDED_BALANCE_TRANSITION") reject();
    return unknown();
  }
  if (row.state !== "KNOWN" || row.reason !== "RECORDED_BALANCE_TRANSITION"
    || typeof row.before !== "string" || typeof row.after !== "string"
    || (context.eventKind !== "APPROVE" && context.eventKind !== "UNAPPROVE")
    || (context.sourceKind !== "SALES" && context.sourceKind !== "TRANSFER" && context.sourceKind !== "PURCHASE" && context.sourceKind !== "STOCKTAKE")) reject();
  try {
    if (quantity(row.before) + change !== quantity(row.after)) reject();
  } catch { return reject(); }
  return Object.freeze({ state: "KNOWN", before: row.before, after: row.after, reason: "RECORDED_BALANCE_TRANSITION" });
}
export function decodeInventoryLedgerBalancePair(before: unknown, after: unknown, context: InventoryLedgerBalanceContext, reject: Reject = invalid): InventoryLedgerBalanceTransition {
  if (before === null && after === null) { delta(context, reject); return unknown(); }
  return checkedInventoryLedgerBalanceTransition({ state: "KNOWN", before, after, reason: "RECORDED_BALANCE_TRANSITION" }, context, reject);
}
