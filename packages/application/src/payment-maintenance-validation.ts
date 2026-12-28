import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { entityId } from "../../domain/src/values.ts";
import { checkedNonBlankName, checkedRequestKey, plainRecord } from "./validation-primitives.ts";

export type PaymentMaintenanceKind = "PAYMENT_METHOD" | "PAYMENT_ACCOUNT";
export type PaymentMaintenanceAction = "CREATE" | "EDIT" | "DISABLE" | "RESTORE";
export type PaymentValues = { readonly name: string; readonly enabled: boolean };
export interface PaymentAccountValues extends PaymentValues {
  readonly paymentMethodId: string; readonly hallIds: readonly string[];
  readonly bankName?: string | null; readonly bankAccountName?: string | null; readonly bankCardNumber?: string | null; readonly note?: string | null;
}
const detailKeys = ["bankName", "bankAccountName", "bankCardNumber", "note"] as const;
function detail(value: unknown, limit: number): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.includes("\0")) invalid();
  const trimmed = value.trim();
  if (trimmed.length > limit) invalid();
  return trimmed || null;
}
export type PaymentMaintenanceCommand = { readonly requestKey: string } & (
  { readonly action: "CREATE"; readonly values: PaymentValues | PaymentAccountValues }
  | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: number; readonly values: PaymentValues | PaymentAccountValues }
  | { readonly action: "DISABLE" | "RESTORE"; readonly id: string; readonly expectedVersion: number }
);

export function paymentKind(value: unknown): PaymentMaintenanceKind {
  requireDomain(value === "PAYMENT_METHOD" || value === "PAYMENT_ACCOUNT", "INVALID_PAYMENT_COMMAND", "Unknown payment family");
  return value;
}
function invalid(): never { throw new DomainError("INVALID_PAYMENT_COMMAND", "Invalid payment maintenance input"); }
function object(input: unknown, keys: readonly string[]): Record<string, unknown> { return plainRecord(input, keys, invalid, true); }
export function paymentVersion(input: unknown): number {
  if (typeof input !== "number" || !Number.isInteger(input) || input < 1 || input > 2147483647) invalid();
  return input;
}
function id(input: unknown): string { try { if (typeof input !== "string") invalid(); return entityId("paymentAccount", input); } catch { return invalid(); } }
export function parsePaymentCommand(kindInput: PaymentMaintenanceKind, input: unknown): PaymentMaintenanceCommand {
  const kind = paymentKind(kindInput);
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
  const action = (input as Record<string, unknown>).action;
  if (!["CREATE", "EDIT", "DISABLE", "RESTORE"].includes(action as string)) invalid();
  const full = action === "CREATE" || action === "EDIT";
  const r = object(input, ["action", "requestKey", ...(action === "CREATE" ? [] : ["id", "expectedVersion"]), ...(full ? ["values"] : [])]);
  const requestKey = checkedRequestKey(r.requestKey);
  if (!full) return { action: action as "DISABLE" | "RESTORE", requestKey, id: id(r.id), expectedVersion: paymentVersion(r.expectedVersion) };
  const supplied = detailKeys.filter(key => Object.hasOwn(r.values ?? {}, key));
  const v = object(r.values, kind === "PAYMENT_METHOD" ? ["name", "enabled"] : ["name", "enabled", "paymentMethodId", "hallIds", ...supplied]);
  if (typeof v.enabled !== "boolean") invalid();
  let values: PaymentValues | PaymentAccountValues = { name: checkedNonBlankName(v.name), enabled: v.enabled };
  if (kind === "PAYMENT_ACCOUNT") {
    if (!Array.isArray(v.hallIds)) invalid();
    requireDomain(v.hallIds.length <= 5000, "PAYMENT_RELATION_TOO_LARGE", "Hall relation exceeds technical bound");
    const hallIds = v.hallIds.map(id);
    requireDomain(new Set(hallIds).size === hallIds.length, "INVALID_PAYMENT_COMMAND", "Duplicate hall association");
    values = { ...values, paymentMethodId: id(v.paymentMethodId), hallIds: hallIds.sort(),
      ...Object.fromEntries(supplied.map(key => [key, detail(v[key], key === "note" ? 500 : 200)])) };
  }
  return action === "CREATE" ? { action, requestKey, values } : { action: "EDIT", requestKey, id: id(r.id), expectedVersion: paymentVersion(r.expectedVersion), values };
}
