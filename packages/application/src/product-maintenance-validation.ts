import { DomainError, requireDomain } from "../../domain/src/errors.ts";
import { entityId } from "../../domain/src/values.ts";
import { validateCompleteCataloguePrices } from "./catalogue-price-input.ts";
import { partyName, partyObject, partyRequestKey } from "./party-maintenance-validation.ts";
import type { ProductBarcodeInput, ProductMaintenanceCandidateQuery, ProductMaintenanceCommand, ProductMaintenanceCommandV2, ProductSkuInput, ProductWriteValues, ProductWriteValuesV2 } from "./product-maintenance-ports.ts";
import type { ProductImageChange, ProductMaintenanceMediaCommandV2, ProductMaintenanceImageMetadata, ProductSkuSelection } from "./product-maintenance-ports.ts";
export const PRODUCT_MAINTENANCE_MAX_SKUS = 5000, PRODUCT_MAINTENANCE_MAX_BARCODES = 20000;
function invalid(): never { throw new DomainError("INVALID_PRODUCT_MAINTENANCE", "Invalid product maintenance command"); }
function bag(input: unknown, keys: readonly string[]) { try { return partyObject(input, keys); } catch { return invalid(); } }
function id(input: unknown, nullable = false): string | null {
  if (nullable && input === null) return null;
  try { if (typeof input !== "string") invalid(); return entityId("product", input); } catch { return invalid(); }
}
function text(input: unknown, nullable = false): string | null {
  if (nullable && input === null) return null; try { return partyName(input); } catch { return invalid(); }
}
/** Barcode source is stored as supplied; empty/blank means no generated barcode,
 * not a reason to reject the product or silently normalize an existing code. */
function barcodeSource(input: unknown): string | null {
  if (input === null) return null;
  if (typeof input !== "string" || input.includes("\0") ) invalid();
  return input;
}
export function productMaintenanceVersion(input: unknown): number {
  if (typeof input !== "number" || !Number.isInteger(input) || input < 1 || input > 2147483647) invalid(); return input;
}
function bool(input: unknown): boolean { if (typeof input !== "boolean") invalid(); return input; }
export function parseProductMaintenanceCandidates(input: unknown): ProductMaintenanceCandidateQuery {
  const r = bag(input, ["kind", "search", "page", "pageSize"]);
  if (typeof r.kind !== "string" || !["categories", "suppliers", "seasons", "size-groups", "colors", "fits", "barcode-schemes", "years", "thicknesses", "collar-pants-types"].includes(r.kind)
    || typeof r.search !== "string" || r.search.length > 200 || r.search.includes("\0") || typeof r.page !== "number" || !Number.isSafeInteger(r.page) || r.page < 1
    || (r.pageSize !== 20 && r.pageSize !== 50 && r.pageSize !== 100) || !Number.isSafeInteger((r.page - 1) * r.pageSize)) invalid();
  return { kind: r.kind as ProductMaintenanceCandidateQuery["kind"], search: r.search, page: r.page, pageSize: r.pageSize };
}
/** Reject malformed sets before sorting; no deduplication, coercion or unknown-to-empty conversion. */
export function parseProductSeasonIds(input: unknown): readonly string[] | null {
  if (input === null) return null;
  if (!Array.isArray(input) || Object.keys(input).length !== input.length) invalid();
  const result: string[] = [], seen = new Set<string>();
  for (const value of input) { const key = id(value)!; if (seen.has(key)) invalid(); seen.add(key); result.push(key); }
  return Object.freeze(result.sort());
}
function values(input: unknown, version: 1 | 2): ProductWriteValues | ProductWriteValuesV2 {
  const r = bag(input, ["productCode", "name", "categoryId", "supplierId", version === 2 ? "seasonIds" : "seasonId", "sizeGroupId", "year", "systemItemCode", "thickness", "collarPantsType", "defaultBarcodeSchemeId", "enabled", "prices"]);
  if (r.year !== null && (typeof r.year !== "number" || !Number.isInteger(r.year) || r.year < -2147483648 || r.year > 2147483647)) invalid();
  return Object.freeze({ productCode: text(r.productCode)!, name: text(r.name)!, categoryId: id(r.categoryId)!, supplierId: id(r.supplierId, true),
    ...(version === 2 ? { seasonIds: parseProductSeasonIds(r.seasonIds) } : { seasonId: id(r.seasonId, true) }), sizeGroupId: id(r.sizeGroupId)!, year: r.year as number | null, systemItemCode: barcodeSource(r.systemItemCode),
    thickness: text(r.thickness, true), collarPantsType: text(r.collarPantsType, true), defaultBarcodeSchemeId: id(r.defaultBarcodeSchemeId, true),
    enabled: bool(r.enabled), prices: validateCompleteCataloguePrices(r.prices) });
}
function parseCommand(input: unknown, version: 1 | 2): ProductMaintenanceCommand | ProductMaintenanceCommandV2 {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid(); const action = (input as Record<string, unknown>).action;
  if (!["CREATE", "EDIT", "DISABLE", "RESTORE", "DELETE"].includes(action as string)) invalid();
  if (Object.hasOwn(input, "mainBarcodeAdditions")) {
    if (version !== 2 || action !== "EDIT") invalid();
    const r = bag(input, ["action", "requestKey", "id", "expectedVersion", "mainBarcodeAdditions"]);
    const additions = r.mainBarcodeAdditions;
    if (!Array.isArray(additions) || additions.length === 0 || additions.length > PRODUCT_MAINTENANCE_MAX_SKUS
      || Object.keys(additions).length !== additions.length) invalid();
    const skus = new Set<string>(), codes = new Set<string>();
    const mainBarcodeAdditions = additions.map(value => {
      const row = bag(value, ["skuId", "barcode", "schemeId"]);
      const skuId = id(row.skuId)!, schemeId = id(row.schemeId)!;
      const barcode = row.barcode;
      if (typeof barcode !== "string" || barcode.trim().length === 0 || barcode.length > 512 || /[\x00-\x1f\x7f]/.test(barcode)) invalid();
      requireDomain(!skus.has(skuId) && !codes.has(barcode), "BARCODE_CONFLICT", "Repeated SKU or exact barcode in main additions");
      skus.add(skuId);
      codes.add(barcode);
      return { skuId, barcode, schemeId };
    });
    return { action, requestKey: partyRequestKey(r.requestKey), id: id(r.id)!, expectedVersion: productMaintenanceVersion(r.expectedVersion), mainBarcodeAdditions };
  }
  const full = action === "CREATE" || action === "EDIT";
  const selected = version === 2 && full && Object.hasOwn(input, "skuSelection");
  const refill = version === 2 && action === "EDIT" && Object.hasOwn(input, "generateBarcodeSkuIds");
  const keys = ["action", "requestKey", ...(action === "CREATE" ? [] : ["id", "expectedVersion"]), ...(full ? ["values", "skus", "barcodes"] : []), ...(selected ? ["skuSelection"] : []), ...(refill ? ["generateBarcodeSkuIds"] : [])];
  const r = bag(input, keys), requestKey = partyRequestKey(r.requestKey);
  if (!full) return { action: action as "DISABLE" | "RESTORE" | "DELETE", requestKey, id: id(r.id)!, expectedVersion: productMaintenanceVersion(r.expectedVersion) };
  const data = values(r.values, version);
  requireDomain(action !== "CREATE" || typeof data.systemItemCode === "string" && data.systemItemCode.trim().length > 0, "PRODUCT_SYSTEM_ITEM_CODE_REQUIRED", "新商品需要手工填写系统货号");
  requireDomain(action !== "CREATE" || !("seasonIds" in data) || data.seasonIds !== null, "INVALID_PRODUCT_MAINTENANCE", "CREATE requires an explicit season array");
  requireDomain(action !== "CREATE" || (/^[A-Za-z0-9_-]+$/.test(data.productCode) && data.supplierId !== null && ("seasonIds" in data || data.seasonId !== null)
    && data.year !== null), "PRODUCT_REQUIRED_FIELDS", "New product requires code, supplier, year and season");
  if (!Array.isArray(r.skus) || !Array.isArray(r.barcodes)) invalid();
  requireDomain(r.skus.length <= PRODUCT_MAINTENANCE_MAX_SKUS && r.barcodes.length <= PRODUCT_MAINTENANCE_MAX_BARCODES,
    "PRODUCT_MAINTENANCE_TOO_LARGE", "Product command exceeds technical bound");
  const coordinates = new Set<string>(), skuIds = new Set<string>();
  const skus: ProductSkuInput[] = r.skus.map(value => {
    const s = bag(value, ["id", "expectedVersion", "skuCode", "colorId", "fitId", "sizeId", "enabled"]), skuId = id(s.id, true);
    if ((skuId === null) !== (s.expectedVersion === null)) invalid();
    const colorId = id(s.colorId)!, fitId = id(s.fitId)!, sizeId = id(s.sizeId)!, key = JSON.stringify([colorId, fitId, sizeId]);
    requireDomain(!coordinates.has(key) && (skuId === null || !skuIds.has(skuId)), "PRODUCT_SPEC_CONFLICT", "Repeated actual SKU identity/coordinate");
    coordinates.add(key); if (skuId !== null) skuIds.add(skuId);
    return { id: skuId, expectedVersion: s.expectedVersion === null ? null : productMaintenanceVersion(s.expectedVersion), skuCode: text(s.skuCode)!, colorId, fitId, sizeId, enabled: bool(s.enabled) };
  });
  let skuSelection: ProductSkuSelection | undefined;
  if (selected) {
    const selection = bag(r.skuSelection, ["colorIds", "fitIds"]);
    const ids = (value: unknown): readonly string[] => {
      if (!Array.isArray(value) || Object.keys(value).length !== value.length || value.length > PRODUCT_MAINTENANCE_MAX_SKUS) invalid();
      const parsed = value.map(v => id(v)!); if (new Set(parsed).size !== parsed.length) invalid(); return Object.freeze(parsed.sort());
    };
    skuSelection = { colorIds: ids(selection.colorIds), fitIds: ids(selection.fitIds) };
  }
  const raw = new Set<string>(), barcodeIds = new Set<string>();
  const barcodes: ProductBarcodeInput[] = r.barcodes.map(value => {
    const b = bag(value, ["id", "barcode", "colorId", "fitId", "sizeId", "kind", "schemeId", "enabled"]), barcodeId = id(b.id, true);
    if (typeof b.barcode !== "string" || b.barcode.length === 0 || b.barcode.includes("\0") || !["MAIN", "CONFIRMED_OLD"].includes(b.kind as string)) invalid();
    // New bindings must be scannable. Existing identities remain readable and unchanged.
    if (barcodeId === null && (b.barcode.length > 512 || /[\x00-\x1f\x7f]/.test(b.barcode))) invalid();
    requireDomain(!raw.has(b.barcode) && (barcodeId === null || !barcodeIds.has(barcodeId)), "BARCODE_CONFLICT", "Repeated raw barcode identity");
    raw.add(b.barcode); if (barcodeId !== null) barcodeIds.add(barcodeId);
    return { id: barcodeId, barcode: b.barcode, colorId: id(b.colorId)!, fitId: id(b.fitId)!, sizeId: id(b.sizeId)!, kind: b.kind as "MAIN" | "CONFIRMED_OLD", schemeId: id(b.schemeId, true), enabled: bool(b.enabled) };
  });
  if (action === "CREATE") return { action, requestKey, values: data, skus, barcodes, ...(skuSelection === undefined ? {} : { skuSelection }) } as ProductMaintenanceCommand | ProductMaintenanceCommandV2;
  let generateBarcodeSkuIds: readonly string[] | undefined;
  if (refill) {
    if (!Array.isArray(r.generateBarcodeSkuIds) || r.generateBarcodeSkuIds.length === 0 || r.generateBarcodeSkuIds.length > PRODUCT_MAINTENANCE_MAX_SKUS || Object.keys(r.generateBarcodeSkuIds).length !== r.generateBarcodeSkuIds.length) invalid();
    const parsed = r.generateBarcodeSkuIds.map(v => id(v)!); if (new Set(parsed).size !== parsed.length) invalid();
    generateBarcodeSkuIds = Object.freeze(parsed.sort());
  }
  return { action: "EDIT", requestKey, id: id(r.id)!, expectedVersion: productMaintenanceVersion(r.expectedVersion), values: data, skus, barcodes, ...(skuSelection === undefined ? {} : { skuSelection }), ...(generateBarcodeSkuIds === undefined ? {} : { generateBarcodeSkuIds }) } as ProductMaintenanceCommand | ProductMaintenanceCommandV2;
}

export function parseProductMaintenanceCommand(input: unknown): ProductMaintenanceCommand { return parseCommand(input, 1) as ProductMaintenanceCommand; }
export function parseProductMaintenanceCommandV2(input: unknown): ProductMaintenanceCommandV2 { return parseCommand(input, 2) as ProductMaintenanceCommandV2; }

/** Separate explicit extension: the old parser/output/hash never gains a synthesized empty array. */
export function parseProductMaintenanceMediaCommandV2(input: unknown): ProductMaintenanceMediaCommandV2 {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
    const r = input as Record<string, unknown>;
    if (r.action !== "CREATE" && r.action !== "EDIT") invalid();
    bag(r, ["action", "requestKey", ...(r.action === "EDIT" ? ["id", "expectedVersion"] : []), "values", "skus", "barcodes", "imageChanges", ...(Object.hasOwn(r, "skuSelection") ? ["skuSelection"] : []), ...(r.action === "EDIT" && Object.hasOwn(r, "generateBarcodeSkuIds") ? ["generateBarcodeSkuIds"] : [])]);
    const { imageChanges, ...old } = r, legacy = parseProductMaintenanceCommandV2(old);
    if (!("values" in legacy)) invalid();
    if (!Array.isArray(imageChanges) || imageChanges.length > 1000 || Object.keys(imageChanges).length !== imageChanges.length) invalid();
    const seen = new Set<string>();
    const changes: ProductImageChange[] = imageChanges.map(value => {
      if (!value || typeof value !== "object" || Array.isArray(value)) invalid(); const action = (value as Record<string, unknown>).action;
      if (!["ADD", "REPLACE", "EDIT_METADATA", "REMOVE"].includes(action as string)) invalid();
      const v = bag(value, ["action", ...(action !== "ADD" ? ["id", "expectedVersion"] : []), ...(action === "ADD" || action === "REPLACE" ? ["uploadId"] : []), ...(action !== "REMOVE" ? ["role", "colorId", "displayOrder"] : [])]);
      const existing = action === "ADD" ? null : id(v.id)!;
      if (existing !== null) { if (seen.has(existing)) invalid(); seen.add(existing); }
      const base = existing === null ? {} : { id: existing, expectedVersion: productMaintenanceVersion(v.expectedVersion) };
      if (action === "REMOVE") return { action, ...base } as ProductImageChange;
      if (v.role !== null && !["MAIN", "WHITE_BACKGROUND", "HANG_TAG", "DETAIL", "COLOR"].includes(v.role as string) || action === "ADD" && v.role === null) invalid();
      const colorId = id(v.colorId, true);
      if ((v.role === "COLOR") !== (colorId !== null) || typeof v.displayOrder !== "number" || !Number.isInteger(v.displayOrder) || v.displayOrder < -2147483648 || v.displayOrder > 2147483647) invalid();
      return { action, ...base, ...(action === "ADD" || action === "REPLACE" ? { uploadId: id(v.uploadId)! } : {}), role: v.role, colorId, displayOrder: v.displayOrder } as ProductImageChange;
    });
    return { ...legacy, imageChanges: Object.freeze(changes) };
  } catch { throw new DomainError("INVALID_PRODUCT_MEDIA_COMMAND", "Invalid explicit product image changes"); }
}
export interface ProductImageWritePlan { readonly ordered: readonly ProductMaintenanceImageMetadata[]; readonly reinsertIds: readonly string[] }
/** Plan final rows only. Cycles require a separately verified v4 guard before any SQL mutation. */
export function planProductImageWrites(before: readonly ProductMaintenanceImageMetadata[], after: readonly ProductMaintenanceImageMetadata[]): ProductImageWritePlan {
  requireDomain(new Set(before.map(i => i.id)).size === before.length && new Set(after.map(i => i.id)).size === after.length
    && new Set(before.filter(i => i.role === "COLOR").map(i => i.colorId)).size === before.filter(i => i.role === "COLOR").length
    && new Set(after.filter(i => i.role === "COLOR").map(i => i.colorId)).size === after.filter(i => i.role === "COLOR").length,
  "COLOR_IMAGE_CONFLICT", "Unique image identities and final colors required");
  const old = new Map(before.map(i => [i.id, i])), occupied = new Map(before.filter(i => i.role === "COLOR").map(i => [i.colorId!, i.id]));
  const nextIds = new Set(after.map(i => i.id)); for (const i of before) if (!nextIds.has(i.id) && i.role === "COLOR") occupied.delete(i.colorId!);
  const pending = [...after], ordered: ProductMaintenanceImageMetadata[] = [], reinsertIds: string[] = [];
  while (pending.length) {
    const index = pending.findIndex(i => i.role !== "COLOR" || !occupied.has(i.colorId!) || occupied.get(i.colorId!) === i.id);
    if (index < 0) {
      // With unique final colors, every blocked node must belong to a closed permutation cycle.
      const ids = new Set(pending.map(i => i.id));
      requireDomain(pending.every(i => { const p = old.get(i.id); return p?.role === "COLOR" && i.role === "COLOR" && ids.has(occupied.get(i.colorId!)!)
        && p.productId === i.productId && p.createdAt === i.createdAt && p.createdByAccountId === i.createdByAccountId && i.version === p.version + 1; }),
      "INVALID_PRODUCT_MEDIA_COMMAND", "A color cycle must preserve actual image identity/provenance and advance once");
      for (const i of pending) { occupied.delete(old.get(i.id)!.colorId!); reinsertIds.push(i.id); }
      continue;
    }
    const i = pending.splice(index, 1)[0]!, previous = old.get(i.id);
    if (previous?.role === "COLOR") occupied.delete(previous.colorId!);
    if (i.role === "COLOR") occupied.set(i.colorId!, i.id); ordered.push(i);
  }
  return { ordered, reinsertIds };
}
/** Existing acyclic API stays closed to reinsert operations without the explicit v4 seam. */
export function orderProductImageWrites(before: readonly ProductMaintenanceImageMetadata[], after: readonly ProductMaintenanceImageMetadata[]): readonly ProductMaintenanceImageMetadata[] {
  const plan = planProductImageWrites(before, after);
  requireDomain(plan.reinsertIds.length === 0, "PRODUCT_MEDIA_NOT_READY", "Circular color-image reassignment requires the verified v4 guard");
  return plan.ordered;
}
