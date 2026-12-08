import { requireDomain } from "../../domain/src/errors.ts";
import { businessDate, entityId } from "../../domain/src/values.ts";
import type { BusinessDate, EntityId } from "../../domain/src/values.ts";

export type RuntimeDocumentKind = "SALES" | "TRANSFER" | "PURCHASE";
export interface RuntimeDocumentNumberInput {
  readonly kind: RuntimeDocumentKind;
  readonly documentId: EntityId<"sales"> | EntityId<"transfer"> | EntityId<"purchase">;
  readonly actorAccountId: EntityId<"account">;
  readonly businessDate?: BusinessDate;
}
export interface RuntimeDocumentNumberTransaction {
  reserveRuntimeDocumentNumber?(input: RuntimeDocumentNumberInput): Promise<string>;
  assertRuntimeDocumentNumber?(input: RuntimeDocumentNumberInput & { readonly number: string }): Promise<void>;
}
export function checkedRuntimeDocumentNumberInput(input: RuntimeDocumentNumberInput): RuntimeDocumentNumberInput {
  requireDomain(input?.kind === "SALES" || input?.kind === "TRANSFER" || input?.kind === "PURCHASE", "INVALID_DOCUMENT_NUMBER", "Known document number family required");
  return Object.freeze({ kind: input.kind, documentId: input.kind === "SALES" ? entityId("sales", input.documentId) : input.kind === "TRANSFER" ? entityId("transfer", input.documentId) : entityId("purchase", input.documentId),
    actorAccountId: entityId("account", input.actorAccountId),
    ...(input.businessDate !== undefined ? { businessDate: businessDate(input.businessDate) } : {}) });
}
export function checkedAllocatedDocumentNumber(kind: RuntimeDocumentKind, value: unknown): string {
  requireDomain(kind === "SALES" || kind === "TRANSFER" || kind === "PURCHASE", "INVALID_DOCUMENT_NUMBER", "Known document number family required");
  requireDomain(
    typeof value === "string" && value.length >= 1 && value.length <= 64 && value === value.trim() && !/[\x00-\x1f\x7f\s]/.test(value),
    "INVALID_DOCUMENT_NUMBER",
    "Non-empty database document number without whitespace or control characters required"
  );
  return value;
}

export function sourceConfirmedCreateDocumentNumber(
  kind: "SALE" | "TRANSFER" | "PURCHASE", documentId: string, sourceNumber?: unknown
): string {
  requireDomain(kind === "SALE" || kind === "TRANSFER" || kind === "PURCHASE", "INVALID_BUSINESS_TYPE", "Unsupported document kind");
  entityId(kind === "SALE" ? "sales" : kind === "TRANSFER" ? "transfer" : "purchase", documentId);
  return typeof sourceNumber === "string" && sourceNumber.trim() && !/^(?:unsaved-|草稿-)/.test(sourceNumber)
    ? sourceNumber.trim() : `V2-${kind === "SALE" ? "XS" : kind === "TRANSFER" ? "DB" : "JH"}-${documentId.slice(0, 8)}`;
}
