import { requireDomain } from "../../domain/src/errors.ts";
import { entityId } from "../../domain/src/values.ts";
import type { EntityId } from "../../domain/src/values.ts";

export type RuntimeDocumentKind = "SALES" | "TRANSFER" | "PURCHASE";
export interface RuntimeDocumentNumberInput {
  readonly kind: RuntimeDocumentKind;
  readonly documentId: EntityId<"sales"> | EntityId<"transfer"> | EntityId<"purchase">;
  readonly actorAccountId: EntityId<"account">;
}
export interface RuntimeDocumentNumberTransaction {
  reserveRuntimeDocumentNumber?(input: RuntimeDocumentNumberInput): Promise<string>;
  assertRuntimeDocumentNumber?(input: RuntimeDocumentNumberInput & { readonly number: string }): Promise<void>;
}
export function checkedRuntimeDocumentNumberInput(input: RuntimeDocumentNumberInput): RuntimeDocumentNumberInput {
  requireDomain(input?.kind === "SALES" || input?.kind === "TRANSFER" || input?.kind === "PURCHASE", "INVALID_DOCUMENT_NUMBER", "Known document number family required");
  return Object.freeze({ kind: input.kind, documentId: input.kind === "SALES" ? entityId("sales", input.documentId) : input.kind === "TRANSFER" ? entityId("transfer", input.documentId) : entityId("purchase", input.documentId),
    actorAccountId: entityId("account", input.actorAccountId) });
}
export function checkedAllocatedDocumentNumber(kind: RuntimeDocumentKind, value: unknown): string {
  requireDomain(kind === "SALES" || kind === "TRANSFER" || kind === "PURCHASE", "INVALID_DOCUMENT_NUMBER", "Known document number family required");
  const prefix = kind === "SALES" ? "V2-XS-" : kind === "TRANSFER" ? "V2-DB-" : "V2-JH-";
  requireDomain(typeof value === "string" && value.startsWith(prefix), "INVALID_DOCUMENT_NUMBER", "Expected database document number prefix");
  const digits = value.slice(prefix.length);
  requireDomain(/^\d{12,19}$/.test(digits) && BigInt(digits) > 0n && BigInt(digits) <= 9223372036854775807n
    && digits === BigInt(digits).toString().padStart(12, "0"), "INVALID_DOCUMENT_NUMBER", "Full positive bigint suffix with minimum twelve digits required");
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
