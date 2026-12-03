import { DomainError } from "../../domain/src/errors.ts";
import { entityId } from "../../domain/src/values.ts";
import type { ActorContext } from "./ports.ts";
import type { ProductImageQuery, ProductQuery, ProductReadGrant } from "./product-query-ports.ts";
import { assertSignalActive, checkedActor, plainRecord } from "./validation-primitives.ts";

export function invalidProductQuery(): never { throw new DomainError("INVALID_PRODUCT_QUERY", "Invalid product read parameters"); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  return plainRecord(value, keys, invalidProductQuery);
}
export function productImageId(value: unknown): string {
  try { if (typeof value !== "string") invalidProductQuery(); return entityId("productImage", value); } catch { return invalidProductQuery(); }
}
function productId(value: unknown) {
  try { if (typeof value !== "string") invalidProductQuery(); return entityId("product", value); } catch { return invalidProductQuery(); }
}
export function parseProductQuery(value: unknown): ProductQuery {
  const row = record(value, ["productId"]); return Object.freeze({ productId: productId(row.productId) });
}
export function parseProductImageQuery(value: unknown): ProductImageQuery {
  const row = record(value, ["productId", "imageId"]);
  return Object.freeze({ productId: productId(row.productId), imageId: productImageId(row.imageId) });
}
export function checkedProductActor(actor: ActorContext): ActorContext {
  return checkedActor(actor, "Invalid trusted product actor");
}
export function checkedProductGrant(value: ProductReadGrant, target: ProductQuery): ProductReadGrant {
  try {
    const hidden = value !== null && typeof value === "object" && Object.hasOwn(value, "hideSupplier");
    const hideYear = value !== null && typeof value === "object" && Object.hasOwn(value, "hideYear");
    const row = record(value, ["productId", ...(hidden ? ["hideSupplier"] : []), ...(hideYear ? ["hideYear"] : [])]);
    if ((hidden && row.hideSupplier !== true) || (hideYear && row.hideYear !== true)) invalidProductQuery();
    const granted = productId(row.productId);
    if (granted !== target.productId) throw new DomainError("FORBIDDEN", "No grant for the requested product");
    return Object.freeze({ productId: granted, ...(hidden ? { hideSupplier: true as const } : {}), ...(hideYear ? { hideYear: true as const } : {}) });
  } catch (error) {
    if (error instanceof DomainError && error.code === "FORBIDDEN") throw error;
    throw new Error("Invalid trusted product grant");
  }
}
export function activeProductRead(signal: AbortSignal): void {
  assertSignalActive(signal, "PRODUCT_READ_ABORTED", "Product read is no longer active");
}
