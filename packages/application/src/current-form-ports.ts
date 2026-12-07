import { DomainError } from "../../domain/src/index.ts";
import { entityId, type EntityId, type EntityKind } from "../../domain/src/index.ts";
import type { ActorContext } from "./sales-service.ts";
import { plainRecord } from "./shared-primitives.ts";

export interface CurrentFormPage<T> { readonly page: number; readonly pageSize: 20; readonly exactTotal: bigint; readonly items: readonly T[]; readonly recommendationAvailability?: "AVAILABLE" | "UNAVAILABLE" }
export type CurrentFormContext = { readonly kind: "SALES"; readonly hallId: EntityId<"hall"> } | { readonly kind: "TRANSFER" };
export type CurrentFormLineContext = CurrentFormContext | { readonly kind: "SALES_DRAFT" };
export interface CurrentFormSearch { readonly search: string; readonly page: number; readonly pageSize: 20 }
export type CurrentSalesReferenceQuery = CurrentFormSearch & ({ readonly kind: "hall"; readonly hallId: null } | { readonly kind: "salesperson" | "paymentMethod"; readonly hallId: EntityId<"hall"> | null } | { readonly kind: "customer" | "warehouse"; readonly hallId: EntityId<"hall"> } | { readonly kind: "paymentAccount"; readonly hallId: EntityId<"hall">; readonly paymentMethodId: EntityId<"paymentMethod"> });
export interface CurrentSalesReferenceItem { readonly id: string; readonly name: string; readonly code: string | null; readonly hallId: EntityId<"hall"> | null; readonly hallName: string | null; readonly paymentMethodId: EntityId<"paymentMethod"> | null; readonly paymentMethodName: string | null; readonly isRecommended?: boolean }
export interface CurrentTransferWarehouseQuery extends CurrentFormSearch { readonly direction: "FROM" | "TO" }
export interface CurrentTransferWarehouse { readonly id: EntityId<"warehouse">; readonly name: string; readonly hallId: EntityId<"hall">; readonly hallName: string; readonly enabled: boolean; readonly hallEnabled: boolean; readonly hasNonzeroInventory: boolean }
export interface CurrentFormProductQuery extends CurrentFormSearch { readonly context: CurrentFormLineContext }
export interface CurrentFormProduct { readonly id: EntityId<"product">; readonly code: string; readonly name: string; readonly sizeGroupId?: EntityId<"sizeGroup">; readonly retailPrice: string | null; readonly minimumPriceAvailability: "UNAVAILABLE"; readonly category?: { readonly id: EntityId<"category">; readonly label: string | null } }
export interface CurrentFormProductSkuQuery { readonly context: CurrentFormLineContext; readonly productId: EntityId<"product">; readonly page: number; readonly pageSize: 20 }
export const CURRENT_FORM_MAX_TARGET_SKUS = 200;
export interface CurrentFormSkuBatchQuery { readonly context: CurrentFormContext; readonly skuIds: readonly EntityId<"sku">[] }
export interface CurrentFormSku { readonly id: EntityId<"sku">; readonly skuCode: string; readonly productId: EntityId<"product">; readonly productCode: string; readonly productName: string; readonly colorId: EntityId<"color">; readonly colorName: string; readonly fitId: EntityId<"fit">; readonly fitName: string; readonly sizeId: EntityId<"size">; readonly sizeName: string; readonly sizeGroupId: EntityId<"sizeGroup">; readonly standardFit?: boolean; readonly barcodeAvailability: "UNAVAILABLE" }
export type CurrentFormSavedEditProduct = { readonly productId: EntityId<"product">; readonly state: "ELIGIBLE"; readonly sizeGroupId: EntityId<"sizeGroup"> } | { readonly productId: EntityId<"product">; readonly state: "UNAVAILABLE" };
export interface CurrentFormSavedEditSkuBatch { readonly version: 1; readonly skus: readonly CurrentFormSku[]; readonly products: readonly CurrentFormSavedEditProduct[] }
export const CURRENT_FORM_SAVED_EDIT_SKU_WIRE_FIELDS = Object.freeze(["id", "skuCode", "productId", "productCode", "productName", "colorId", "colorName", "fitId", "fitName", "sizeId", "sizeName", "sizeGroupId", "barcodeAvailability"] as const);
export type CurrentFormSavedEditSkuTupleV2 = readonly [EntityId<"sku">, string, EntityId<"product">, string, string, EntityId<"color">, string, EntityId<"fit">, string, EntityId<"size">, string, EntityId<"sizeGroup">, "UNAVAILABLE"];
export type CurrentFormSavedEditProductTupleV2 = readonly [EntityId<"product">, "ELIGIBLE", EntityId<"sizeGroup">] | readonly [EntityId<"product">, "UNAVAILABLE"];
export interface CurrentFormSavedEditSkuBatchWireV2 { readonly version: 2; readonly skus: readonly CurrentFormSavedEditSkuTupleV2[]; readonly products: readonly CurrentFormSavedEditProductTupleV2[] }
export type CurrentFormBarcodeContext = { readonly kind: "SALES"; readonly hallId: EntityId<"hall">; readonly warehouseId: EntityId<"warehouse"> } | { readonly kind: "TRANSFER"; readonly fromWarehouseId: EntityId<"warehouse">; readonly toWarehouseId: EntityId<"warehouse"> } | { readonly kind: "SALES_DRAFT" } | { readonly kind: "TRANSFER_DRAFT" };
export interface CurrentFormBarcodeQuery { readonly context: CurrentFormBarcodeContext; readonly barcode: string }
export type CurrentFormBarcodeResult = { readonly state: "FOUND"; readonly barcode: string; readonly binding: { readonly id: string; readonly kind: "MAIN" | "CONFIRMED_OLD" }; readonly sku: CurrentFormSku } | { readonly state: "NOT_FOUND" | "UNAVAILABLE"; readonly barcode: string; readonly binding: null; readonly sku: null };
export interface CurrentFormIdentity { readonly accountId: EntityId<"account">; readonly staffId: EntityId<"staff">; readonly role: "ADMIN" | "WAREHOUSE" | "SALESPERSON"; readonly hallId: EntityId<"hall"> | null }
export type CurrentFormIntent = { readonly kind: "sales-references"; readonly parameters: CurrentSalesReferenceQuery } | { readonly kind: "transfer-warehouses"; readonly parameters: CurrentTransferWarehouseQuery } | { readonly kind: "products"; readonly parameters: CurrentFormProductQuery } | { readonly kind: "product-skus"; readonly parameters: CurrentFormProductSkuQuery } | { readonly kind: "sku-batch" | "saved-edit-sku-batch"; readonly parameters: CurrentFormSkuBatchQuery } | { readonly kind: "barcode"; readonly parameters: CurrentFormBarcodeQuery };
export type CurrentFormReadGrant = { readonly kind: "all" } | { readonly kind: "halls"; readonly hallIds: readonly EntityId<"hall">[] };
export interface CurrentFormAuthorization { authorize(context: { readonly actor: ActorContext; readonly identity: CurrentFormIdentity }, intent: CurrentFormIntent, signal: AbortSignal): Promise<CurrentFormReadGrant> }
export interface CurrentFormReader { readSavedEditSkuBatch?(actor: ActorContext, parameters: CurrentFormSkuBatchQuery, signal: AbortSignal): Promise<CurrentFormSavedEditSkuBatch>; readBarcode?(actor: ActorContext, parameters: CurrentFormBarcodeQuery, signal: AbortSignal): Promise<CurrentFormBarcodeResult>; readSalesReferences(actor: ActorContext, parameters: CurrentSalesReferenceQuery, signal: AbortSignal, mode?: "AUTHENTICATED_SELF"): Promise<CurrentFormPage<CurrentSalesReferenceItem>>; readTransferWarehouses(actor: ActorContext, parameters: CurrentTransferWarehouseQuery, signal: AbortSignal): Promise<CurrentFormPage<CurrentTransferWarehouse>>; readProducts(actor: ActorContext, parameters: CurrentFormProductQuery, signal: AbortSignal): Promise<CurrentFormPage<CurrentFormProduct>>; readProductSkus(actor: ActorContext, parameters: CurrentFormProductSkuQuery, signal: AbortSignal, includeStandardFit?: boolean): Promise<CurrentFormPage<CurrentFormSku>>; readSkuBatch(actor: ActorContext, parameters: CurrentFormSkuBatchQuery, signal: AbortSignal): Promise<readonly CurrentFormSku[]> }

function invalid(): never { throw new DomainError("INVALID_CURRENT_FORM_QUERY", "Invalid current form query"); }
const rec = (v: unknown, keys: readonly string[]) => plainRecord(v, keys, invalid);
const id = <K extends EntityKind>(kind: K, v: unknown): EntityId<K> => { try { if (typeof v !== "string") invalid(); return entityId(kind, v); } catch { return invalid(); } };
const paging = (r: Record<string, unknown>): { readonly page: number; readonly pageSize: 20 } => { if (typeof r.page !== "number" || !Number.isSafeInteger(r.page) || r.page < 1 || r.pageSize !== 20 || !Number.isSafeInteger(r.page * 20)) invalid(); return { page: r.page, pageSize: 20 }; };
const search = (r: Record<string, unknown>): CurrentFormSearch => { if (typeof r.search !== "string" || r.search.length > 200 || r.search.trim() !== r.search || /[\x00-\x1f\x7f]/.test(r.search)) invalid(); return { ...paging(r), search: r.search }; };
const context = (v: unknown): CurrentFormContext => v && typeof v === "object" && "kind" in v && v.kind === "TRANSFER" ? (rec(v, ["kind"]), Object.freeze({ kind: "TRANSFER" })) : (() => { const r = rec(v, ["kind", "hallId"]); if (r.kind !== "SALES") invalid(); return Object.freeze({ kind: "SALES", hallId: id("hall", r.hallId) }); })();
const lineContext = (v: unknown): CurrentFormLineContext => v && typeof v === "object" && "kind" in v && v.kind === "SALES_DRAFT" ? (rec(v, ["kind"]), Object.freeze({ kind: "SALES_DRAFT" })) : context(v);

export function parseCurrentSalesReferenceQuery(v: unknown): CurrentSalesReferenceQuery {
  const isAcc = v !== null && typeof v === "object" && !Array.isArray(v) && (v as Record<string, unknown>).kind === "paymentAccount";
  const r = rec(v, isAcc ? ["kind", "hallId", "paymentMethodId", "search", "page", "pageSize"] : ["kind", "hallId", "search", "page", "pageSize"]);
  if (r.kind === "hall") { if (r.hallId !== null) invalid(); return Object.freeze({ ...search(r), kind: "hall", hallId: null }); }
  if (r.kind === "salesperson" || r.kind === "paymentMethod") return Object.freeze({ ...search(r), kind: r.kind, hallId: r.hallId === null ? null : id("hall", r.hallId) });
  const hallId = id("hall", r.hallId);
  if (r.kind === "paymentAccount") return Object.freeze({ ...search(r), kind: "paymentAccount", hallId, paymentMethodId: id("paymentMethod", r.paymentMethodId) });
  if (r.kind !== "customer" && r.kind !== "warehouse") invalid();
  return Object.freeze({ ...search(r), kind: r.kind, hallId });
}
export function parseCurrentTransferWarehouseQuery(v: unknown): CurrentTransferWarehouseQuery { const r = rec(v, ["direction", "search", "page", "pageSize"]); if (r.direction !== "FROM" && r.direction !== "TO") invalid(); return Object.freeze({ ...search(r), direction: r.direction }); }
export const parseCurrentFormProductQuery = (v: unknown): CurrentFormProductQuery => { const r = rec(v, ["context", "search", "page", "pageSize"]); return Object.freeze({ ...search(r), context: lineContext(r.context) }); };
export const parseCurrentFormProductSkuQuery = (v: unknown): CurrentFormProductSkuQuery => { const r = rec(v, ["context", "productId", "page", "pageSize"]); return Object.freeze({ ...paging(r), context: lineContext(r.context), productId: id("product", r.productId) }); };
export function parseCurrentFormSkuBatchQuery(v: unknown): CurrentFormSkuBatchQuery {
  const r = rec(v, ["context", "skuIds"]); if (!Array.isArray(r.skuIds) || r.skuIds.length < 1 || r.skuIds.length > CURRENT_FORM_MAX_TARGET_SKUS) invalid();
  const skuIds = r.skuIds.map((x: unknown) => id("sku", x)); if (new Set(skuIds).size !== skuIds.length) invalid();
  return Object.freeze({ context: context(r.context), skuIds: Object.freeze(skuIds) });
}
export function parseCurrentFormBarcodeQuery(v: unknown): CurrentFormBarcodeQuery {
  const r = rec(v, ["context", "barcode"]); if (typeof r.barcode !== "string" || r.barcode.length < 1 || r.barcode.length > 512 || /[\x00-\x1f\x7f]/.test(r.barcode)) invalid();
  let target: CurrentFormBarcodeContext;
  if (r.context && typeof r.context === "object" && "kind" in r.context && (r.context.kind === "SALES_DRAFT" || r.context.kind === "TRANSFER_DRAFT")) { rec(r.context, ["kind"]); target = Object.freeze({ kind: r.context.kind }); }
  else if (r.context && typeof r.context === "object" && "kind" in r.context && r.context.kind === "TRANSFER") { const c = rec(r.context, ["kind", "fromWarehouseId", "toWarehouseId"]), fromWarehouseId = id("warehouse", c.fromWarehouseId), toWarehouseId = id("warehouse", c.toWarehouseId); if (fromWarehouseId === toWarehouseId) invalid(); target = Object.freeze({ kind: "TRANSFER", fromWarehouseId, toWarehouseId }); }
  else { const c = rec(r.context, ["kind", "hallId", "warehouseId"]); if (c.kind !== "SALES") invalid(); target = Object.freeze({ kind: "SALES", hallId: id("hall", c.hallId), warehouseId: id("warehouse", c.warehouseId) }); }
  return Object.freeze({ context: target, barcode: r.barcode });
}
export function checkedCurrentFormActor(v: ActorContext): ActorContext {
  try { if (!v || !Object.hasOwn(v, "hallId")) invalid(); return Object.freeze({ accountId: id("account", v.accountId), hallId: v.hallId === null ? null : id("hall", v.hallId) }); }
  catch { throw new TypeError("Invalid trusted current form actor"); }
}
export function checkedCurrentFormGrant(v: CurrentFormReadGrant): CurrentFormReadGrant {
  try {
    if (v?.kind === "all") { rec(v, ["kind"]); return Object.freeze({ kind: "all" }); }
    const r = rec(v, ["kind", "hallIds"]); if (r.kind !== "halls" || !Array.isArray(r.hallIds) || r.hallIds.length < 1 || r.hallIds.length > 1000) invalid();
    const hallIds = r.hallIds.map((x: unknown) => id("hall", x)); if (new Set(hallIds).size !== hallIds.length) invalid();
    return Object.freeze({ kind: "halls", hallIds: Object.freeze(hallIds) });
  } catch { throw new DomainError("FORBIDDEN", "Current form authorization did not supply a valid grant"); }
}
export const activeCurrentFormRead = (signal: AbortSignal): void => { if (signal.aborted) throw new DomainError("CURRENT_FORM_READ_ABORTED", "Current form read is no longer active"); };

function denied(): never { throw new DomainError("FORBIDDEN", "Current form is not authorized"); }
function formContext(intent: CurrentFormIntent): CurrentFormLineContext | CurrentFormBarcodeContext | null {
  plainRecord(intent, ["kind", "parameters"], denied);
  if (intent.kind === "sales-references") { const q = parseCurrentSalesReferenceQuery(intent.parameters); return q.hallId === null ? null : { kind: "SALES", hallId: q.hallId }; }
  if (intent.kind === "transfer-warehouses") { parseCurrentTransferWarehouseQuery(intent.parameters); return { kind: "TRANSFER" }; }
  if (intent.kind === "products") return parseCurrentFormProductQuery(intent.parameters).context;
  if (intent.kind === "product-skus") return parseCurrentFormProductSkuQuery(intent.parameters).context;
  if (intent.kind === "sku-batch" || intent.kind === "saved-edit-sku-batch") return parseCurrentFormSkuBatchQuery(intent.parameters).context;
  if (intent.kind === "barcode") return parseCurrentFormBarcodeQuery(intent.parameters).context;
  return denied();
}
export function createSourceConfirmedCurrentFormAuthorization(): CurrentFormAuthorization {
  return Object.freeze<CurrentFormAuthorization>({
    async authorize(ctx, intent, signal) {
      activeCurrentFormRead(signal);
      try {
        plainRecord(ctx, ["actor", "identity"], denied);
        const actor = checkedCurrentFormActor(ctx.actor), ident = plainRecord(ctx.identity, ["accountId", "staffId", "role", "hallId"], denied);
        if (typeof ident.accountId !== "string" || entityId("account", ident.accountId) !== actor.accountId || typeof ident.staffId !== "string") denied();
        entityId("staff", ident.staffId);
        const hallId = ident.hallId === null ? null : typeof ident.hallId === "string" ? entityId("hall", ident.hallId) : denied();
        if (hallId !== actor.hallId || !["ADMIN", "WAREHOUSE", "SALESPERSON"].includes(ident.role as string) || (ident.role === "SALESPERSON" && hallId === null)) denied();
        const target = formContext(intent);
        if (ident.role !== "SALESPERSON" || target?.kind === "TRANSFER" || target?.kind === "TRANSFER_DRAFT") return Object.freeze({ kind: "all" as const });
        if (hallId === null || (target?.kind === "SALES" && target.hallId !== hallId)) denied();
        return Object.freeze({ kind: "halls" as const, hallIds: Object.freeze([hallId]) });
      } catch { return denied(); }
    },
  });
}
