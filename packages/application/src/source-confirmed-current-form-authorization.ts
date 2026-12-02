import type { CurrentFormAuthorization, CurrentFormLineContext, CurrentFormBarcodeContext, CurrentFormIntent } from "./current-form-ports.ts";
import { activeCurrentFormRead, checkedCurrentFormActor, parseCurrentFormProductQuery,
  parseCurrentFormProductSkuQuery, parseCurrentFormSkuBatchQuery, parseCurrentSalesReferenceQuery,
  parseCurrentTransferWarehouseQuery, parseCurrentFormBarcodeQuery } from "./current-form-validation.ts";
import { DomainError } from "../../domain/src/errors.ts";
import { entityId } from "../../domain/src/values.ts";

function denied(): never { throw new DomainError("FORBIDDEN", "Current form is not authorized"); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype
    || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) denied();
  return value as Record<string, unknown>;
}
function formContext(intent: CurrentFormIntent): CurrentFormLineContext | CurrentFormBarcodeContext | null {
  record(intent, ["kind", "parameters"]);
  switch (intent.kind) {
    case "sales-references": {
      const query = parseCurrentSalesReferenceQuery(intent.parameters);
      return query.hallId === null ? null : { kind: "SALES", hallId: query.hallId };
    }
    case "transfer-warehouses": parseCurrentTransferWarehouseQuery(intent.parameters); return { kind: "TRANSFER" };
    case "products": return parseCurrentFormProductQuery(intent.parameters).context;
    case "product-skus": return parseCurrentFormProductSkuQuery(intent.parameters).context;
    case "sku-batch": return parseCurrentFormSkuBatchQuery(intent.parameters).context;
    case "saved-edit-sku-batch": return parseCurrentFormSkuBatchQuery(intent.parameters).context;
    case "barcode": return parseCurrentFormBarcodeQuery(intent.parameters).context;
    default: return denied();
  }
}

export function createSourceConfirmedCurrentFormAuthorization(): CurrentFormAuthorization {
  return Object.freeze<CurrentFormAuthorization>({ async authorize(context, intent, signal) {
    activeCurrentFormRead(signal);
    try {
      record(context, ["actor", "identity"]);
      const actor = checkedCurrentFormActor(context.actor);
      const identity = record(context.identity, ["accountId", "staffId", "role", "hallId"]);
      if (typeof identity.accountId !== "string" || entityId("account", identity.accountId) !== actor.accountId
        || typeof identity.staffId !== "string") denied();
      entityId("staff", identity.staffId);
      const hallId = identity.hallId === null ? null
        : typeof identity.hallId === "string" ? entityId("hall", identity.hallId) : denied();
      if (hallId !== actor.hallId || (identity.role !== "ADMIN" && identity.role !== "WAREHOUSE" && identity.role !== "SALESPERSON")
        || (identity.role === "SALESPERSON" && hallId === null)) denied();
      const target = formContext(intent);
      if (identity.role !== "SALESPERSON" || (target?.kind === "TRANSFER" || target?.kind === "TRANSFER_DRAFT")) return Object.freeze({ kind: "all" as const });
      if (hallId === null || (target?.kind === "SALES" && target.hallId !== hallId)) denied();
      return Object.freeze({ kind: "halls" as const, hallIds: Object.freeze([hallId]) });
    } catch { return denied(); }
  } });
}
