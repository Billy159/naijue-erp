import { DomainError, requireDomain } from "../../domain/src/index.ts";
import { entityId } from "../../domain/src/index.ts";
import { assertMaintenanceResultMatches, diffMaintenanceFacts, readAuthorizedMaintenanceReceipt } from "./shared-primitives.ts";
import { checkedActionTimestamp, checkedActor, checkedNonBlankName, checkedRequestKey, parseUuid, plainRecord } from "./shared-primitives.ts";
import { requestHash } from "./shared-primitives.ts";
import type { ActorContext } from "./sales-service.ts";
import type { MaintenanceEvidenceSession, MaintenanceJsonObject, MaintenanceResult } from "./shared-primitives.ts";

export type PaymentMaintenanceKind = "PAYMENT_METHOD" | "PAYMENT_ACCOUNT";
export type PaymentMaintenanceAction = "CREATE" | "EDIT" | "DISABLE" | "RESTORE";
export type PaymentValues = { readonly name: string; readonly enabled: boolean };
export interface PaymentAccountValues extends PaymentValues { readonly paymentMethodId: string; readonly hallIds: readonly string[] }
export type PaymentMaintenanceCommand = { readonly requestKey: string } & ({ readonly action: "CREATE"; readonly values: PaymentValues | PaymentAccountValues } | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: number; readonly values: PaymentValues | PaymentAccountValues } | { readonly action: "DISABLE" | "RESTORE"; readonly id: string; readonly expectedVersion: number });
export type PaymentRecord = (PaymentValues & { readonly kind: "PAYMENT_METHOD"; readonly id: string; readonly version: number }) | (PaymentAccountValues & { readonly kind: "PAYMENT_ACCOUNT"; readonly id: string; readonly version: number });
export interface PaymentMaintenanceTransaction { readonly evidence: MaintenanceEvidenceSession; load(kind: PaymentMaintenanceKind, id: string): Promise<PaymentRecord | undefined>; validateChange(previous: PaymentRecord | undefined, next: PaymentRecord): Promise<void>; put(previous: PaymentRecord | undefined, next: PaymentRecord): Promise<void> }
export interface PaymentMaintenanceUnitOfWork { transaction<T>(work: (tx: PaymentMaintenanceTransaction) => Promise<T>): Promise<T> }
export interface PaymentMaintenanceDependencies { readonly unitOfWork: PaymentMaintenanceUnitOfWork; readonly now: () => string; readonly newId: (kind: "paymentMethod" | "paymentAccount" | "operation") => string }
export interface PaymentMaintenanceService { execute(actor: ActorContext, kind: PaymentMaintenanceKind, input: unknown): Promise<MaintenanceResult>; receipt(actor: ActorContext, kind: PaymentMaintenanceKind, requestKey: string): Promise<{ readonly requestKey: string; readonly action: string; readonly status: "COMMITTED"; readonly completedAt: string; readonly result: MaintenanceResult }> }

export function paymentKind(value: unknown): PaymentMaintenanceKind { requireDomain(value === "PAYMENT_METHOD" || value === "PAYMENT_ACCOUNT", "INVALID_PAYMENT_COMMAND", "Unknown payment family"); return value; }
function invalid(): never { throw new DomainError("INVALID_PAYMENT_COMMAND", "Invalid payment maintenance input"); }
export function paymentVersion(input: unknown): number { if (typeof input !== "number" || !Number.isInteger(input) || input < 1 || input > 2147483647) invalid(); return input; }
const pid = (v: unknown): string => parseUuid(v, "paymentAccount", invalid);
export function parsePaymentCommand(kindInput: PaymentMaintenanceKind, input: unknown): PaymentMaintenanceCommand {
  const kind = paymentKind(kindInput);
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
  const action = (input as Record<string, unknown>).action; if (!["CREATE", "EDIT", "DISABLE", "RESTORE"].includes(action as string)) invalid();
  const full = action === "CREATE" || action === "EDIT";
  const r = plainRecord(input, ["action", "requestKey", ...(action === "CREATE" ? [] : ["id", "expectedVersion"]), ...(full ? ["values"] : [])], invalid, true);
  const requestKey = checkedRequestKey(r.requestKey);
  if (!full) return { action: action as "DISABLE" | "RESTORE", requestKey, id: pid(r.id), expectedVersion: paymentVersion(r.expectedVersion) };
  const v = plainRecord(r.values, kind === "PAYMENT_METHOD" ? ["name", "enabled"] : ["name", "enabled", "paymentMethodId", "hallIds"], invalid, true);
  if (typeof v.enabled !== "boolean") invalid();
  let values: PaymentValues | PaymentAccountValues = { name: checkedNonBlankName(v.name), enabled: v.enabled };
  if (kind === "PAYMENT_ACCOUNT") {
    if (!Array.isArray(v.hallIds)) invalid();
    requireDomain(v.hallIds.length <= 5000, "PAYMENT_RELATION_TOO_LARGE", "Hall relation exceeds technical bound");
    const hallIds = v.hallIds.map(pid); requireDomain(new Set(hallIds).size === hallIds.length, "INVALID_PAYMENT_COMMAND", "Duplicate hall association");
    values = { ...values, paymentMethodId: pid(v.paymentMethodId), hallIds: hallIds.sort() };
  }
  return action === "CREATE" ? { action, requestKey, values } : { action: "EDIT", requestKey, id: pid(r.id), expectedVersion: paymentVersion(r.expectedVersion), values };
}
export async function authorizePaymentMaintenance(evidence: MaintenanceEvidenceSession, actor: ActorContext, kind: PaymentMaintenanceKind, action: string): Promise<void> { await evidence.assertAllowed(checkedActor(actor), kind, action); }

const facts = (r: PaymentRecord): MaintenanceJsonObject => ({ id: r.id, name: r.name, enabled: r.enabled, version: r.version, ...(r.kind === "PAYMENT_ACCOUNT" ? { payment_method_id: r.paymentMethodId, payment_halls: r.hallIds.map(hallId => ({ payment_account_id: r.id, hall_id: hallId })) } : {}) });
export function createPaymentMaintenanceService(deps: PaymentMaintenanceDependencies): PaymentMaintenanceService {
  if (typeof deps?.unitOfWork?.transaction !== "function" || typeof deps?.newId !== "function" || typeof deps?.now !== "function") throw new TypeError("Payment maintenance requires transaction/clock/identifier providers");
  return Object.freeze<PaymentMaintenanceService>({
    async execute(actorInput, kindInput, input) {
      const actor = checkedActor(actorInput), kind = paymentKind(kindInput), cmd = parsePaymentCommand(kind, input), hash = requestHash({ actorAccountId: actor.accountId, kind, command: cmd });
      return deps.unitOfWork.transaction(async tx => {
        await authorizePaymentMaintenance(tx.evidence, actor, kind, cmd.action);
        const receipt = await tx.evidence.getReceipt(actor.accountId, cmd.requestKey, kind);
        if (receipt) { requireDomain(receipt.requestHash === hash && receipt.action === cmd.action && receipt.result.kind === kind, "IDEMPOTENCY_CONFLICT", "Original payment key differs"); await authorizePaymentMaintenance(tx.evidence, actor, kind, cmd.action); return receipt.result; }
        const id = cmd.action === "CREATE" ? entityId(kind === "PAYMENT_METHOD" ? "paymentMethod" : "paymentAccount", deps.newId(kind === "PAYMENT_METHOD" ? "paymentMethod" : "paymentAccount")) : cmd.id, prev = await tx.load(kind, id);
        requireDomain(cmd.action === "CREATE" ? prev === undefined : prev !== undefined, cmd.action === "CREATE" ? "VERSION_CONFLICT" : "PAYMENT_NOT_FOUND", "Native payment identity unavailable");
        if (cmd.action !== "CREATE") requireDomain(prev!.kind === kind && prev!.version === cmd.expectedVersion, "VERSION_CONFLICT", "Payment record changed");
        requireDomain(!prev || prev.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "Payment version exhausted");
        let next: PaymentRecord;
        if (cmd.action === "CREATE" || cmd.action === "EDIT") {
          const base = { id, name: cmd.values.name, enabled: cmd.values.enabled, version: (prev?.version ?? 0) + 1 };
          if (kind === "PAYMENT_ACCOUNT") { const v = cmd.values as PaymentAccountValues; requireDomain(prev === undefined || (prev.kind === "PAYMENT_ACCOUNT" && prev.paymentMethodId === v.paymentMethodId), "IMMUTABLE_PAYMENT_METHOD", "Account method is immutable; create another account instead"); next = { ...base, kind, paymentMethodId: v.paymentMethodId, hallIds: v.hallIds }; }
          else next = { ...base, kind };
        } else {
          requireDomain(cmd.action !== "DISABLE" || prev!.enabled, "INVALID_PAYMENT_STATE", "Payment record already disabled");
          requireDomain(cmd.action !== "RESTORE" || !prev!.enabled, "INVALID_PAYMENT_STATE", "Payment record already enabled");
          next = { ...prev!, enabled: cmd.action === "RESTORE", version: prev!.version + 1 };
        }
        const ts = checkedActionTimestamp(deps.now()), operationId = entityId("operation", deps.newId("operation")), { before, after } = diffMaintenanceFacts(prev ? facts(prev) : null, facts(next));
        requireDomain(prev === undefined || Object.keys(after).some(k => k !== "version"), "NO_PAYMENT_CHANGE", "No actual payment changes supplied");
        await tx.validateChange(prev, next);
        const completion = { operationId, actorAccountId: actor.accountId, requestKey: cmd.requestKey, requestHash: hash, kind, action: cmd.action, targetId: id, oldVersion: prev?.version ?? null, newVersion: next.version, beforeValues: prev ? before : null, afterValues: after, completedAt: ts };
        requireDomain(typeof tx.evidence.prepare === "function", "MAINTENANCE_PREPARE_NOT_READY", "Original audit preparation is unavailable");
        await tx.evidence.prepare(completion); await tx.put(prev, next);
        const res = await tx.evidence.complete(completion); assertMaintenanceResultMatches(res, { kind, targetId: id, operationId, version: next.version }, "Receipt differs from actual payment save"); return res;
      });
    },
    receipt: (actorInput, kindInput, keyInput) => { const kind = paymentKind(kindInput); return deps.unitOfWork.transaction(tx => readAuthorizedMaintenanceReceipt(tx.evidence, checkedActor(actorInput), kind, checkedRequestKey(keyInput), (ev, a, act) => authorizePaymentMaintenance(ev, a, kind, act), { authorizeBeforeLookup: true, notFoundMessage: "Original payment receipt unavailable" })); },
  });
}
