import { requireDomain } from "../../domain/src/errors.ts";
import { entityId } from "../../domain/src/values.ts";
import { assertMaintenanceResultMatches, diffMaintenanceFacts, readAuthorizedMaintenanceReceipt } from "./maintenance-helpers.ts";
import { checkedActionTimestamp, checkedActor, checkedRequestKey } from "./validation-primitives.ts";
import { parsePaymentCommand, paymentKind, type PaymentAccountValues, type PaymentMaintenanceKind, type PaymentValues } from "./payment-maintenance-validation.ts";
import { requestHash } from "./request-hash.ts";
export { parsePaymentCommand, paymentKind, paymentVersion } from "./payment-maintenance-validation.ts";
export type { PaymentAccountValues, PaymentMaintenanceAction, PaymentMaintenanceCommand, PaymentMaintenanceKind, PaymentValues } from "./payment-maintenance-validation.ts";
import type { ActorContext } from "./ports.ts";
import type { MaintenanceEvidenceSession, MaintenanceJsonObject, MaintenanceResult } from "./maintenance-commit-ports.ts";
function facts(row: PaymentRecord): MaintenanceJsonObject {
  return { id: row.id, name: row.name, enabled: row.enabled, version: row.version,
    ...(row.kind === "PAYMENT_ACCOUNT" ? { payment_method_id: row.paymentMethodId,
      bank_name: row.bankName ?? null, bank_account_name: row.bankAccountName ?? null,
      bank_card_number: row.bankCardNumber ?? null, note: row.note ?? null,
      payment_halls: row.hallIds.map(hallId => ({ payment_account_id: row.id, hall_id: hallId })) } : {}) };
}
export function createPaymentMaintenanceService(dependencies: PaymentMaintenanceDependencies): PaymentMaintenanceService {
  if (typeof dependencies?.unitOfWork?.transaction !== "function" || typeof dependencies?.newId !== "function" || typeof dependencies?.now !== "function")
    throw new TypeError("Payment maintenance requires transaction/clock/identifier providers");
  const service: PaymentMaintenanceService = {
    async execute(actorInput, kindInput, input) {
      const actor = checkedActor(actorInput), kind = paymentKind(kindInput), command = parsePaymentCommand(kind, input);
      const hash = requestHash({ actorAccountId: actor.accountId, kind, command });
      return dependencies.unitOfWork.transaction(async tx => {
        await authorizePaymentMaintenance(tx.evidence, actor, kind, command.action);
        const receipt = await tx.evidence.getReceipt(actor.accountId, command.requestKey, kind);
        if (receipt) {
          requireDomain(receipt.requestHash === hash && receipt.action === command.action && receipt.result.kind === kind, "IDEMPOTENCY_CONFLICT", "Original payment key differs");
          await authorizePaymentMaintenance(tx.evidence, actor, kind, command.action); return receipt.result;
        }
        const id = command.action === "CREATE" ? entityId(kind === "PAYMENT_METHOD" ? "paymentMethod" : "paymentAccount", dependencies.newId(kind === "PAYMENT_METHOD" ? "paymentMethod" : "paymentAccount")) : command.id;
        const previous = await tx.load(kind, id);
        requireDomain(command.action === "CREATE" ? previous === undefined : previous !== undefined, command.action === "CREATE" ? "VERSION_CONFLICT" : "PAYMENT_NOT_FOUND", "Native payment identity unavailable");
        if (command.action !== "CREATE") requireDomain(previous!.kind === kind && previous!.version === command.expectedVersion, "VERSION_CONFLICT", "Payment record changed");
        requireDomain(!previous || previous.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "Payment version exhausted");
        let next: PaymentRecord;
        if (command.action === "CREATE" || command.action === "EDIT") {
          const base = { id, name: command.values.name, enabled: command.values.enabled, version: (previous?.version ?? 0) + 1 };
          if (kind === "PAYMENT_ACCOUNT") {
            const values = command.values as PaymentAccountValues;
            const prior = previous?.kind === "PAYMENT_ACCOUNT" ? previous : undefined;
            next = { ...base, kind, bankName: prior?.bankName ?? null, bankAccountName: prior?.bankAccountName ?? null,
              bankCardNumber: prior?.bankCardNumber ?? null, note: prior?.note ?? null, ...values };
          } else next = { ...base, kind };
        } else {
          requireDomain(command.action !== "DISABLE" || previous!.enabled, "INVALID_PAYMENT_STATE", "Payment record already disabled");
          requireDomain(command.action !== "RESTORE" || !previous!.enabled, "INVALID_PAYMENT_STATE", "Payment record already enabled");
          next = { ...previous!, enabled: command.action === "RESTORE", version: previous!.version + 1 };
        }
        const timestamp = checkedActionTimestamp(dependencies.now()), operationId = entityId("operation", dependencies.newId("operation"));
        const { before, after } = diffMaintenanceFacts(previous ? facts(previous) : null, facts(next));
        requireDomain(previous === undefined || Object.keys(after).some(k => k !== "version"), "NO_PAYMENT_CHANGE", "No actual payment changes supplied");
        await tx.validateChange(previous, next);
        const completion = { operationId, actorAccountId: actor.accountId, requestKey: command.requestKey, requestHash: hash, kind, action: command.action,
          targetId: id, oldVersion: previous?.version ?? null, newVersion: next.version, beforeValues: previous ? before : null, afterValues: after, completedAt: timestamp };
        requireDomain(typeof tx.evidence.prepare === "function", "MAINTENANCE_PREPARE_NOT_READY", "Original audit preparation is unavailable");
        await tx.evidence.prepare(completion); await tx.put(previous, next);
        const result = await tx.evidence.complete(completion);
        assertMaintenanceResultMatches(result, { kind, targetId: id, operationId, version: next.version }, "Receipt differs from actual payment save"); return result;
      });
    },
    async receipt(actorInput, kindInput, requestKeyInput) {
      const actor = checkedActor(actorInput), kind = paymentKind(kindInput), key = checkedRequestKey(requestKeyInput);
      return dependencies.unitOfWork.transaction(tx => readAuthorizedMaintenanceReceipt(
        tx.evidence, actor, kind, key, (evidence, a, action) => authorizePaymentMaintenance(evidence, a, kind, action),
        { authorizeBeforeLookup: true, notFoundMessage: "Original payment receipt unavailable" }
      ));
    }
  }; return Object.freeze(service);
}

export type PaymentRecord =
  | (PaymentValues & { readonly kind: "PAYMENT_METHOD"; readonly id: string; readonly version: number })
  | (PaymentAccountValues & { readonly kind: "PAYMENT_ACCOUNT"; readonly id: string; readonly version: number });
export interface PaymentMaintenanceTransaction {
  readonly evidence: MaintenanceEvidenceSession;
  load(kind: PaymentMaintenanceKind, id: string): Promise<PaymentRecord | undefined>;
  validateChange(previous: PaymentRecord | undefined, next: PaymentRecord): Promise<void>;
  put(previous: PaymentRecord | undefined, next: PaymentRecord): Promise<void>;
}
export interface PaymentMaintenanceUnitOfWork { transaction<T>(work: (tx: PaymentMaintenanceTransaction) => Promise<T>): Promise<T> }
export interface PaymentMaintenanceDependencies {
  readonly unitOfWork: PaymentMaintenanceUnitOfWork; readonly now: () => string;
  readonly newId: (kind: "paymentMethod" | "paymentAccount" | "operation") => string;
}
interface PaymentMaintenanceService {
  execute(actor: ActorContext, kind: PaymentMaintenanceKind, input: unknown): Promise<MaintenanceResult>;
  receipt(actor: ActorContext, kind: PaymentMaintenanceKind, requestKey: string): Promise<{ readonly requestKey: string; readonly action: string; readonly status: "COMMITTED"; readonly completedAt: string; readonly result: MaintenanceResult }>;
}

async function authorizePaymentMaintenance(evidence: MaintenanceEvidenceSession, actor: ActorContext, kind: PaymentMaintenanceKind, action: string): Promise<void> { await evidence.assertAllowed(checkedActor(actor), kind, action); }
