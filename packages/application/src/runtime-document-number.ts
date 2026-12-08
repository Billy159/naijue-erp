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
export function checkedAllocatedDocumentNumber(kind: RuntimeDocumentKind, value: unknown, options?: { readonly allowLegacyV2?: boolean }): string {
  requireDomain(kind === "SALES" || kind === "TRANSFER" || kind === "PURCHASE", "INVALID_DOCUMENT_NUMBER", "Known document number family required");
  const prefix = kind === "SALES" ? "SA-" : kind === "TRANSFER" ? "AL-" : "PS-";
  if (typeof value === "string" && value.startsWith(prefix)) {
    const rest = value.slice(prefix.length);
    const match = /^(\d{4})-(0[1-9]|1[0-2])-(\d{4,19})$/.exec(rest);
    requireDomain(match !== null, "INVALID_DOCUMENT_NUMBER", "Expected monthly YYYY-MM-NNNN document number format");
    const digits = match[3]!;
    requireDomain(BigInt(digits) > 0n && BigInt(digits) <= 9223372036854775807n
      && digits === BigInt(digits).toString().padStart(4, "0"), "INVALID_DOCUMENT_NUMBER", "Positive sequence suffix with minimum four digits required");
    return value;
  }
  if (options?.allowLegacyV2) {
    const legacyPrefix = kind === "SALES" ? "V2-XS-" : kind === "TRANSFER" ? "V2-DB-" : "V2-JH-";
    if (typeof value === "string" && value.startsWith(legacyPrefix)) {
      const digits = value.slice(legacyPrefix.length);
      requireDomain(/^\d{12,19}$/.test(digits) && BigInt(digits) > 0n && BigInt(digits) <= 9223372036854775807n
        && digits === BigInt(digits).toString().padStart(12, "0"), "INVALID_DOCUMENT_NUMBER", "Full positive bigint suffix with minimum twelve digits required");
      return value;
    }
  }
  requireDomain(false, "INVALID_DOCUMENT_NUMBER", "Expected database document number prefix");
}

export function sourceConfirmedCreateDocumentNumber(
  kind: "SALE" | "TRANSFER" | "PURCHASE", documentId: string, sourceNumber?: unknown
): string {
  requireDomain(kind === "SALE" || kind === "TRANSFER" || kind === "PURCHASE", "INVALID_BUSINESS_TYPE", "Unsupported document kind");
  entityId(kind === "SALE" ? "sales" : kind === "TRANSFER" ? "transfer" : "purchase", documentId);
  return typeof sourceNumber === "string" && sourceNumber.trim() && !/^(?:unsaved-|草稿-)/.test(sourceNumber)
    ? sourceNumber.trim() : `V2-${kind === "SALE" ? "XS" : kind === "TRANSFER" ? "DB" : "JH"}-${documentId.slice(0, 8)}`;
}
