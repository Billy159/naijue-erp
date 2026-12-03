import { requireDomain } from "../../domain/src/errors.ts";
import type { MaintenanceEvidenceSession, MaintenanceJsonObject, MaintenanceJsonValue, MaintenanceKind, MaintenanceResult } from "./maintenance-commit-ports.ts";
import type { ActorContext } from "./ports.ts";
import { canonicalValuesEqual } from "./validation-primitives.ts";

export function diffMaintenanceFacts(
  previousFacts: MaintenanceJsonObject | null,
  nextFacts: MaintenanceJsonObject
): { readonly before: Record<string, MaintenanceJsonValue>; readonly after: Record<string, MaintenanceJsonValue> } {
  const before: Record<string, MaintenanceJsonValue> = {};
  const after: Record<string, MaintenanceJsonValue> = {};
  for (const [key, value] of Object.entries(nextFacts)) {
    if (previousFacts === null || !canonicalValuesEqual(value, previousFacts[key])) {
      after[key] = value;
      if (previousFacts !== null) before[key] = previousFacts[key]!;
    }
  }
  return { before, after };
}

export function assertMaintenanceResultMatches(
  result: MaintenanceResult,
  expected: { readonly kind: MaintenanceKind; readonly targetId: string; readonly operationId: string; readonly version: number },
  message: string
): void {
  requireDomain(
    result.kind === expected.kind && result.targetId === expected.targetId
      && result.operationId === expected.operationId && result.version === expected.version,
    "INVALID_DATABASE_VALUE",
    message
  );
}

export async function readAuthorizedMaintenanceReceipt<K extends MaintenanceKind>(
  evidence: MaintenanceEvidenceSession,
  actor: ActorContext,
  kind: K,
  requestKey: string,
  authorize: (evidence: MaintenanceEvidenceSession, actor: ActorContext, action: string) => Promise<void>,
  options: { readonly authorizeBeforeLookup?: boolean; readonly notFoundMessage?: string } = {}
): Promise<{ readonly requestKey: string; readonly action: string; readonly status: "COMMITTED"; readonly completedAt: string; readonly result: MaintenanceResult }> {
  if (options.authorizeBeforeLookup) await authorize(evidence, actor, "RECEIPT");
  const receipt = await evidence.getReceipt(actor.accountId, requestKey, kind);
  if (!options.authorizeBeforeLookup) await authorize(evidence, actor, "RECEIPT");
  requireDomain(receipt && receipt.result.kind === kind, "RECEIPT_NOT_FOUND", options.notFoundMessage ?? "Original receipt unavailable");
  await authorize(evidence, actor, receipt.action);
  return { requestKey, action: receipt.action, status: "COMMITTED" as const, completedAt: receipt.completedAt, result: receipt.result };
}
