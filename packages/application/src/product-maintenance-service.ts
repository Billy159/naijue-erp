import { DomainError, requireDomain } from "../../domain/src/index.ts";
import { entityId } from "../../domain/src/index.ts";
import { validateCompleteCataloguePrices, type CompleteCataloguePrices } from "./shared-primitives.ts";
import { activeProductRead, parseProductQuery, type ControlledProductMedia, type ProductImageMetadata } from "./product-read-services.ts";
import { canonicalValuesEqual, checkedActor, checkedNonBlankName, checkedRequestKey, plainRecord } from "./shared-primitives.ts";
import { requestHash } from "./shared-primitives.ts";
import { BARCODE_SCHEMES, generateSkuBarcode } from "./shared-primitives.ts";
import type { ActorContext } from "./sales-service.ts";

export type ProductMaintenanceImageRole = "MAIN" | "WHITE_BACKGROUND" | "HANG_TAG" | "DETAIL" | "COLOR";
export interface ProductMaintenanceImageMetadata extends ProductImageMetadata { readonly version: number; readonly role: ProductMaintenanceImageRole | null; readonly colorId: string | null; readonly createdAt: string; readonly createdByAccountId: string | null }
export interface ProductMaintenanceImageSnapshot { readonly productId: string; readonly version: number; readonly images: readonly ProductMaintenanceImageMetadata[] }
export interface ProductMaintenanceImagesDto { readonly productId: string; readonly version: number; readonly images: readonly (Omit<ProductMaintenanceImageMetadata, "productId" | "fileRef" | "byteSize"> & { readonly byteSize: string; readonly thumbnailUrl: string | null; readonly thumbnailState: "READY" | "UNAVAILABLE" })[] }
export type ProductImageChange = { readonly action: "ADD"; readonly uploadId: string; readonly role: ProductMaintenanceImageRole; readonly colorId: string | null; readonly displayOrder: number } | { readonly action: "REPLACE"; readonly id: string; readonly expectedVersion: number; readonly uploadId: string; readonly role: ProductMaintenanceImageRole | null; readonly colorId: string | null; readonly displayOrder: number } | { readonly action: "EDIT_METADATA"; readonly id: string; readonly expectedVersion: number; readonly role: ProductMaintenanceImageRole | null; readonly colorId: string | null; readonly displayOrder: number } | { readonly action: "REMOVE"; readonly id: string; readonly expectedVersion: number };
export type ProductMaintenanceMediaCommandV2 = Extract<ProductMaintenanceCommandV2, { readonly values: ProductWriteValuesV2 }> & { readonly imageChanges: readonly ProductImageChange[] };
export interface ProductImageStageConsumer { readonly profile: "PRIVATE_PRODUCT_MEDIA_STAGE_V1"; consume(input: { readonly actor: ActorContext; readonly productId: string | null; readonly commandKey: string; readonly uploadId: string; readonly signal: AbortSignal }): Promise<{ readonly profile: "PRIVATE_PRODUCT_MEDIA_STAGE_V1"; readonly uploadId: string; readonly actorAccountId: string; readonly productId: string | null; readonly commandKey: string; readonly fileRef: string; readonly createdAt: string; readonly expiresAt: string; readonly original: { readonly mime: ProductImageMetadata["mime"]; readonly byteSize: bigint; readonly sha256: string }; readonly thumbnail: { readonly mime: "image/webp"; readonly byteSize: bigint; readonly sha256: string; readonly derivedFromOriginalSha256: string } }> }
export type ProductMaintenanceAction = "CREATE" | "EDIT" | "DISABLE" | "RESTORE" | "DELETE";
export type ProductAuditValue = string | number | boolean | null | readonly ProductAuditValue[] | { readonly [key: string]: ProductAuditValue };
export interface ProductAuditObject { readonly [key: string]: ProductAuditValue }
export interface ProductWriteValues { readonly productCode: string; readonly name: string; readonly categoryId: string; readonly supplierId: string | null; readonly seasonId: string | null; readonly sizeGroupId: string; readonly year: number | null; readonly systemItemCode: string | null; readonly thickness: string | null; readonly collarPantsType: string | null; readonly defaultBarcodeSchemeId: string | null; readonly enabled: boolean; readonly prices: CompleteCataloguePrices }
export interface ProductWriteValuesV2 extends Omit<ProductWriteValues, "seasonId"> { readonly seasonIds: readonly string[] | null }
export interface ProductStoredRecord extends ProductWriteValues { readonly id: string; readonly version: number; readonly deletedAt: string | null; readonly seasonIds?: readonly string[] | null }
export interface ProductSkuInput { readonly id: string | null; readonly expectedVersion: number | null; readonly skuCode: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string; readonly enabled: boolean }
export interface ProductSkuRecord { readonly id: string; readonly productId: string; readonly skuCode: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string; readonly enabled: boolean; readonly version: number; readonly createdOperationId: string | null }
export interface ProductBarcodeInput { readonly id: string | null; readonly barcode: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string; readonly kind: "MAIN" | "CONFIRMED_OLD"; readonly schemeId: string | null; readonly enabled: boolean }
export interface ProductBarcodeRecord { readonly id: string; readonly barcode: string; readonly skuId: string; readonly kind: "MAIN" | "CONFIRMED_OLD"; readonly schemeId: string | null; readonly enabled: boolean }
export interface ProductAggregate { readonly product: ProductStoredRecord; readonly skus: readonly ProductSkuRecord[]; readonly barcodes: readonly ProductBarcodeRecord[] }
export interface ProductDetailReference { readonly id: string; readonly name: string }
export interface ProductDetailReferences { readonly categoryPath: readonly ProductDetailReference[]; readonly supplier: (ProductDetailReference & { readonly enabled: boolean }) | null; readonly season: ProductDetailReference | null; readonly seasons?: readonly ProductDetailReference[]; readonly sizeGroup: ProductDetailReference; readonly defaultBarcodeScheme: (ProductDetailReference & { readonly ruleVersion: string; readonly status: "CURRENT" | "HISTORICAL" }) | null }
export type ProductMaintenanceCandidateKind = "categories" | "suppliers" | "seasons" | "size-groups" | "colors" | "fits" | "barcode-schemes" | "years" | "thicknesses" | "collar-pants-types";
export interface ProductMaintenanceCandidateQuery { readonly kind: ProductMaintenanceCandidateKind; readonly search: string; readonly page: number; readonly pageSize: 20 | 50 | 100 }
export interface ProductMaintenanceCandidate { readonly id: string; readonly name: string; readonly code: string | null; readonly parentId: string | null; readonly version: number | null }
export interface ProductMaintenanceCandidatePage { readonly kind: ProductMaintenanceCandidateKind; readonly page: number; readonly pageSize: 20 | 50 | 100; readonly total: number; readonly items: readonly ProductMaintenanceCandidate[] }
export interface ProductMaintenanceDetailV2 { readonly productId: string; readonly version: number; readonly deletedAt: string | null; readonly values: ProductWriteValuesV2; readonly skus: readonly ProductSkuInput[]; readonly barcodes: readonly ProductBarcodeInput[]; readonly references: Omit<ProductDetailReferences, "season" | "seasons"> & { readonly seasons: readonly ProductDetailReference[] } }
export interface ProductSkuSelection { readonly colorIds: readonly string[]; readonly fitIds: readonly string[] }
export interface ProductMainBarcodeAddition { readonly skuId: string; readonly barcode: string; readonly schemeId: string }
export type ProductMaintenanceCommandV2 = { readonly requestKey: string } & ({ readonly action: "CREATE"; readonly values: ProductWriteValuesV2 & { readonly seasonIds: readonly string[] }; readonly skus: readonly ProductSkuInput[]; readonly barcodes: readonly ProductBarcodeInput[]; readonly skuSelection?: ProductSkuSelection } | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: number; readonly values: ProductWriteValuesV2; readonly skus: readonly ProductSkuInput[]; readonly barcodes: readonly ProductBarcodeInput[]; readonly skuSelection?: ProductSkuSelection; readonly generateBarcodeSkuIds?: readonly string[] } | { readonly action: "EDIT"; readonly id: string; readonly expectedVersion: number; readonly mainBarcodeAdditions: readonly ProductMainBarcodeAddition[] } | { readonly action: "DISABLE" | "RESTORE" | "DELETE"; readonly id: string; readonly expectedVersion: number });
export interface ProductMaintenanceResult { readonly operationId: string; readonly kind: "PRODUCT"; readonly targetId: string; readonly version: number }
export interface DocumentProductSkuAppendInput { readonly actor: ActorContext; readonly productId: string; readonly expectedVersion: number; readonly operationId: string; readonly requestKey: string; readonly completedAt: string; readonly skus: readonly ProductSkuRecord[] }
export interface ProductMaintenanceEvidence { assertAllowed(actor: ActorContext, kind: "PRODUCT", action: ProductMaintenanceAction | "RECEIPT" | "DETAIL" | "CANDIDATES"): Promise<void>; getReceipt(actorAccountId: string, requestKey: string, kind: "PRODUCT"): Promise<{ readonly requestHash: string; readonly action: string; readonly result: { readonly operationId: string; readonly kind: string; readonly targetId: string; readonly version: number }; readonly completedAt: string } | undefined>; prepare?(input: Parameters<ProductMaintenanceEvidence["complete"]>[0]): Promise<void>; complete(input: { readonly operationId: string; readonly actorAccountId: string; readonly requestKey: string; readonly requestHash: string; readonly kind: "PRODUCT"; readonly action: ProductMaintenanceAction; readonly targetId: string; readonly oldVersion: number | null; readonly newVersion: number; readonly beforeValues: ProductAuditObject | null; readonly afterValues: ProductAuditObject; readonly completedAt: string }): Promise<{ readonly operationId: string; readonly kind: string; readonly targetId: string; readonly version: number }> }
export interface ProductBarcodeGenerationReferences { readonly scheme: { readonly id: string; readonly status: string; readonly codeLength: number | null }; readonly colors: readonly { readonly id: string; readonly code: string | null }[]; readonly fits: readonly { readonly id: string; readonly code: string | null }[]; readonly sizes: readonly { readonly id: string; readonly code: string | null }[]; readonly historical?: readonly { readonly skuId: string; readonly schemeId: string; readonly productSegment: string; readonly colorCode: string; readonly sizeCode: string; readonly evidenceRef: string }[] }
export interface ProductMaintenanceTransaction { readonly evidence: ProductMaintenanceEvidence; assertPendingCapacity(completion: Parameters<ProductMaintenanceEvidence["complete"]>[0]): Promise<void>; assertImageWriteReady?(): Promise<void>; assertImagesPrepared?(completion: Parameters<ProductMaintenanceEvidence["complete"]>[0]): Promise<void>; assertImageColorSwapReady?(completion: Parameters<ProductMaintenanceEvidence["complete"]>[0]): Promise<void>; loadImages?(productId: string): Promise<readonly ProductMaintenanceImageMetadata[]>; writeImages?(before: readonly ProductMaintenanceImageMetadata[], after: readonly ProductMaintenanceImageMetadata[]): Promise<void>; readImageSnapshot?(productId: string): Promise<ProductMaintenanceImageSnapshot | null>; load(id: string): Promise<ProductAggregate | undefined>; readReferences(product: ProductStoredRecord): Promise<ProductDetailReferences>; readCandidates(query: ProductMaintenanceCandidateQuery): Promise<ProductMaintenanceCandidatePage>; readBarcodeGenerationReferences?(productId: string, schemeId: string, skus: readonly ProductSkuRecord[]): Promise<ProductBarcodeGenerationReferences>; readDefaultHistoricalFit?(): Promise<string | null>; readExistingBarcodeValues?(values: readonly string[]): Promise<readonly string[]>; readSkuSelectionSizes?(productId: string, sizeGroupId: string, selection: ProductSkuSelection): Promise<readonly string[]>; validateReferences(previous: ProductAggregate | undefined, next: ProductAggregate): Promise<void>; assertCanDelete(previous: ProductAggregate): Promise<void>; putProduct(next: ProductStoredRecord, previous: ProductStoredRecord | undefined): Promise<void>; putSku(next: ProductSkuRecord, previous: ProductSkuRecord | undefined): Promise<void>; putBarcode(next: ProductBarcodeRecord, previous: ProductBarcodeRecord | undefined): Promise<void> }
export interface ProductMaintenanceUnitOfWork { readonly seasonContract?: "product-season-array-v1"; transaction<T>(work: (tx: ProductMaintenanceTransaction) => Promise<T>): Promise<T> }
export interface ProductMaintenanceDependencies { readonly unitOfWork: ProductMaintenanceUnitOfWork; readonly now: () => string; readonly newId: (kind: "product" | "sku" | "barcode" | "operation") => string; readonly media?: ControlledProductMedia | null; readonly imageStage?: ProductImageStageConsumer | null; readonly newImageId?: () => string }

export const PRODUCT_MAINTENANCE_MAX_SKUS = 5000, PRODUCT_MAINTENANCE_MAX_BARCODES = 20000;
function invalidProductCmd(): never { throw new DomainError("INVALID_PRODUCT_MAINTENANCE", "Invalid product maintenance command"); }
const pmBag = (v: unknown, keys: readonly string[]) => plainRecord(v, keys, invalidProductCmd, true);
const pmId = (v: unknown, nullable = false): string | null => { if (nullable && v === null) return null; try { if (typeof v !== "string") invalidProductCmd(); return entityId("product", v); } catch { return invalidProductCmd(); } };
const pmText = (v: unknown, nullable = false): string | null => nullable && v === null ? null : checkedNonBlankName(v, invalidProductCmd);
const pmBarcodeSrc = (v: unknown): string | null => v === null ? null : (typeof v !== "string" || v.includes("\0") ? invalidProductCmd() : v);
export const productMaintenanceVersion = (v: unknown): number => { if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 2147483647) invalidProductCmd(); return v; };
const pmBool = (v: unknown): boolean => { if (typeof v !== "boolean") invalidProductCmd(); return v; };
const uniqueSortedIds = (v: unknown, max = Infinity, nonEmpty = false): readonly string[] => { if (!Array.isArray(v) || Object.keys(v).length !== v.length || (nonEmpty && !v.length) || v.length > max) invalidProductCmd(); const parsed = v.map(x => pmId(x)!); if (new Set(parsed).size !== parsed.length) invalidProductCmd(); return Object.freeze(parsed.sort()); };
export function parseProductMaintenanceCandidates(input: unknown): ProductMaintenanceCandidateQuery {
  const r = pmBag(input, ["kind", "search", "page", "pageSize"]);
  if (typeof r.kind !== "string" || !["categories", "suppliers", "seasons", "size-groups", "colors", "fits", "barcode-schemes", "years", "thicknesses", "collar-pants-types"].includes(r.kind) || typeof r.search !== "string" || r.search.length > 200 || r.search.includes("\0") || typeof r.page !== "number" || !Number.isSafeInteger(r.page) || r.page < 1 || (r.pageSize !== 20 && r.pageSize !== 50 && r.pageSize !== 100) || !Number.isSafeInteger((r.page - 1) * r.pageSize)) invalidProductCmd();
  return { kind: r.kind as ProductMaintenanceCandidateKind, search: r.search, page: r.page, pageSize: r.pageSize };
}
export const parseProductSeasonIds = (input: unknown): readonly string[] | null => input === null ? null : uniqueSortedIds(input);
function valuesV2(input: unknown): ProductWriteValuesV2 {
  const r = pmBag(input, ["productCode", "name", "categoryId", "supplierId", "seasonIds", "sizeGroupId", "year", "systemItemCode", "thickness", "collarPantsType", "defaultBarcodeSchemeId", "enabled", "prices"]);
  if (r.year !== null && (typeof r.year !== "number" || !Number.isInteger(r.year) || r.year < -2147483648 || r.year > 2147483647)) invalidProductCmd();
  return Object.freeze({ productCode: pmText(r.productCode)!, name: pmText(r.name)!, categoryId: pmId(r.categoryId)!, supplierId: pmId(r.supplierId, true), seasonIds: parseProductSeasonIds(r.seasonIds), sizeGroupId: pmId(r.sizeGroupId)!, year: r.year as number | null, systemItemCode: pmBarcodeSrc(r.systemItemCode), thickness: pmText(r.thickness, true), collarPantsType: pmText(r.collarPantsType, true), defaultBarcodeSchemeId: pmId(r.defaultBarcodeSchemeId, true), enabled: pmBool(r.enabled), prices: validateCompleteCataloguePrices(r.prices) });
}
export function parseProductMaintenanceCommandV2(input: unknown): ProductMaintenanceCommandV2 {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalidProductCmd();
  const action = (input as Record<string, unknown>).action; if (!["CREATE", "EDIT", "DISABLE", "RESTORE", "DELETE"].includes(action as string)) invalidProductCmd();
  if (Object.hasOwn(input, "mainBarcodeAdditions")) {
    if (action !== "EDIT") invalidProductCmd();
    const r = pmBag(input, ["action", "requestKey", "id", "expectedVersion", "mainBarcodeAdditions"]), additions = r.mainBarcodeAdditions;
    if (!Array.isArray(additions) || !additions.length || additions.length > PRODUCT_MAINTENANCE_MAX_SKUS || Object.keys(additions).length !== additions.length) invalidProductCmd();
    const skus = new Set<string>(), codes = new Set<string>();
    const mainBarcodeAdditions = additions.map(v => { const row = pmBag(v, ["skuId", "barcode", "schemeId"]), skuId = pmId(row.skuId)!, schemeId = pmId(row.schemeId)!, barcode = row.barcode; if (typeof barcode !== "string" || !barcode.trim().length || barcode.length > 512 || /[\x00-\x1f\x7f]/.test(barcode)) invalidProductCmd(); requireDomain(!skus.has(skuId) && !codes.has(barcode), "BARCODE_CONFLICT", "Repeated SKU or exact barcode in main additions"); skus.add(skuId); codes.add(barcode); return { skuId, barcode, schemeId }; });
    return { action, requestKey: checkedRequestKey(r.requestKey), id: pmId(r.id)!, expectedVersion: productMaintenanceVersion(r.expectedVersion), mainBarcodeAdditions };
  }
  const full = action === "CREATE" || action === "EDIT", selected = full && Object.hasOwn(input, "skuSelection"), refill = action === "EDIT" && Object.hasOwn(input, "generateBarcodeSkuIds");
  const r = pmBag(input, ["action", "requestKey", ...(action === "CREATE" ? [] : ["id", "expectedVersion"]), ...(full ? ["values", "skus", "barcodes"] : []), ...(selected ? ["skuSelection"] : []), ...(refill ? ["generateBarcodeSkuIds"] : [])]);
  const requestKey = checkedRequestKey(r.requestKey);
  if (!full) return { action: action as "DISABLE" | "RESTORE" | "DELETE", requestKey, id: pmId(r.id)!, expectedVersion: productMaintenanceVersion(r.expectedVersion) };
  const data = valuesV2(r.values);
  requireDomain(action !== "CREATE" || (typeof data.systemItemCode === "string" && data.systemItemCode.trim().length > 0), "PRODUCT_SYSTEM_ITEM_CODE_REQUIRED", "新商品需要手工填写系统货号");
  requireDomain(action !== "CREATE" || data.seasonIds !== null, "INVALID_PRODUCT_MAINTENANCE", "CREATE requires an explicit season array");
  requireDomain(action !== "CREATE" || (/^[A-Za-z0-9_-]+$/.test(data.productCode) && data.supplierId !== null && data.year !== null), "PRODUCT_REQUIRED_FIELDS", "New product requires code, supplier, year and season");
  if (!Array.isArray(r.skus) || !Array.isArray(r.barcodes)) invalidProductCmd();
  requireDomain(r.skus.length <= PRODUCT_MAINTENANCE_MAX_SKUS && r.barcodes.length <= PRODUCT_MAINTENANCE_MAX_BARCODES, "PRODUCT_MAINTENANCE_TOO_LARGE", "Product command exceeds technical bound");
  const coords = new Set<string>(), skuIds = new Set<string>(), raw = new Set<string>(), barcodeIds = new Set<string>();
  const skus: ProductSkuInput[] = r.skus.map(v => { const s = pmBag(v, ["id", "expectedVersion", "skuCode", "colorId", "fitId", "sizeId", "enabled"]), skuId = pmId(s.id, true); if ((skuId === null) !== (s.expectedVersion === null)) invalidProductCmd(); const colorId = pmId(s.colorId)!, fitId = pmId(s.fitId)!, sizeId = pmId(s.sizeId)!, k = JSON.stringify([colorId, fitId, sizeId]); requireDomain(!coords.has(k) && (skuId === null || !skuIds.has(skuId)), "PRODUCT_SPEC_CONFLICT", "Repeated actual SKU identity/coordinate"); coords.add(k); if (skuId !== null) skuIds.add(skuId); return { id: skuId, expectedVersion: s.expectedVersion === null ? null : productMaintenanceVersion(s.expectedVersion), skuCode: pmText(s.skuCode)!, colorId, fitId, sizeId, enabled: pmBool(s.enabled) }; });
  let skuSelection: ProductSkuSelection | undefined;
  if (selected) { const sel = pmBag(r.skuSelection, ["colorIds", "fitIds"]); skuSelection = { colorIds: uniqueSortedIds(sel.colorIds, PRODUCT_MAINTENANCE_MAX_SKUS), fitIds: uniqueSortedIds(sel.fitIds, PRODUCT_MAINTENANCE_MAX_SKUS) }; }
  const barcodes: ProductBarcodeInput[] = r.barcodes.map(v => { const b = pmBag(v, ["id", "barcode", "colorId", "fitId", "sizeId", "kind", "schemeId", "enabled"]), barcodeId = pmId(b.id, true); if (typeof b.barcode !== "string" || !b.barcode.length || b.barcode.includes("\0") || !["MAIN", "CONFIRMED_OLD"].includes(b.kind as string)) invalidProductCmd(); if (barcodeId === null && (b.barcode.length > 512 || /[\x00-\x1f\x7f]/.test(b.barcode))) invalidProductCmd(); requireDomain(!raw.has(b.barcode) && (barcodeId === null || !barcodeIds.has(barcodeId)), "BARCODE_CONFLICT", "Repeated raw barcode identity"); raw.add(b.barcode); if (barcodeId !== null) barcodeIds.add(barcodeId); return { id: barcodeId, barcode: b.barcode, colorId: pmId(b.colorId)!, fitId: pmId(b.fitId)!, sizeId: pmId(b.sizeId)!, kind: b.kind as "MAIN" | "CONFIRMED_OLD", schemeId: pmId(b.schemeId, true), enabled: pmBool(b.enabled) }; });
  if (action === "CREATE") return { action, requestKey, values: data as ProductWriteValuesV2 & { readonly seasonIds: readonly string[] }, skus, barcodes, ...(skuSelection === undefined ? {} : { skuSelection }) };
  const generateBarcodeSkuIds = refill ? uniqueSortedIds(r.generateBarcodeSkuIds, PRODUCT_MAINTENANCE_MAX_SKUS, true) : undefined;
  return { action: "EDIT", requestKey, id: pmId(r.id)!, expectedVersion: productMaintenanceVersion(r.expectedVersion), values: data, skus, barcodes, ...(skuSelection === undefined ? {} : { skuSelection }), ...(generateBarcodeSkuIds === undefined ? {} : { generateBarcodeSkuIds }) };
}
export function parseProductMaintenanceMediaCommandV2(input: unknown): ProductMaintenanceMediaCommandV2 {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) invalidProductCmd();
    const r = input as Record<string, unknown>; if (r.action !== "CREATE" && r.action !== "EDIT") invalidProductCmd();
    pmBag(r, ["action", "requestKey", ...(r.action === "EDIT" ? ["id", "expectedVersion"] : []), "values", "skus", "barcodes", "imageChanges", ...(Object.hasOwn(r, "skuSelection") ? ["skuSelection"] : []), ...(r.action === "EDIT" && Object.hasOwn(r, "generateBarcodeSkuIds") ? ["generateBarcodeSkuIds"] : [])]);
    const { imageChanges, ...old } = r, legacy = parseProductMaintenanceCommandV2(old);
    if (!("values" in legacy) || !Array.isArray(imageChanges) || imageChanges.length > 1000 || Object.keys(imageChanges).length !== imageChanges.length) invalidProductCmd();
    const seen = new Set<string>();
    const changes: ProductImageChange[] = imageChanges.map(val => {
      if (!val || typeof val !== "object" || Array.isArray(val)) invalidProductCmd();
      const action = (val as Record<string, unknown>).action; if (!["ADD", "REPLACE", "EDIT_METADATA", "REMOVE"].includes(action as string)) invalidProductCmd();
      const v = pmBag(val, ["action", ...(action !== "ADD" ? ["id", "expectedVersion"] : []), ...(action === "ADD" || action === "REPLACE" ? ["uploadId"] : []), ...(action !== "REMOVE" ? ["role", "colorId", "displayOrder"] : [])]);
      const existing = action === "ADD" ? null : pmId(v.id)!; if (existing !== null) { if (seen.has(existing)) invalidProductCmd(); seen.add(existing); }
      const base = existing === null ? {} : { id: existing, expectedVersion: productMaintenanceVersion(v.expectedVersion) };
      if (action === "REMOVE") return { action, ...base } as ProductImageChange;
      if ((v.role !== null && !["MAIN", "WHITE_BACKGROUND", "HANG_TAG", "DETAIL", "COLOR"].includes(v.role as string)) || (action === "ADD" && v.role === null)) invalidProductCmd();
      const colorId = pmId(v.colorId, true);
      if ((v.role === "COLOR") !== (colorId !== null) || typeof v.displayOrder !== "number" || !Number.isInteger(v.displayOrder) || v.displayOrder < -2147483648 || v.displayOrder > 2147483647) invalidProductCmd();
      return { action, ...base, ...(action === "ADD" || action === "REPLACE" ? { uploadId: pmId(v.uploadId)! } : {}), role: v.role, colorId, displayOrder: v.displayOrder } as ProductImageChange;
    });
    return { ...legacy, imageChanges: Object.freeze(changes) };
  } catch { throw new DomainError("INVALID_PRODUCT_MEDIA_COMMAND", "Invalid explicit product image changes"); }
}
export interface ProductImageWritePlan { readonly ordered: readonly ProductMaintenanceImageMetadata[]; readonly reinsertIds: readonly string[] }
export function planProductImageWrites(before: readonly ProductMaintenanceImageMetadata[], after: readonly ProductMaintenanceImageMetadata[]): ProductImageWritePlan {
  requireDomain(new Set(before.map(i => i.id)).size === before.length && new Set(after.map(i => i.id)).size === after.length && new Set(before.filter(i => i.role === "COLOR").map(i => i.colorId)).size === before.filter(i => i.role === "COLOR").length && new Set(after.filter(i => i.role === "COLOR").map(i => i.colorId)).size === after.filter(i => i.role === "COLOR").length, "COLOR_IMAGE_CONFLICT", "Unique image identities and final colors required");
  const old = new Map(before.map(i => [i.id, i])), occupied = new Map(before.filter(i => i.role === "COLOR").map(i => [i.colorId!, i.id])), nextIds = new Set(after.map(i => i.id));
  for (const i of before) if (!nextIds.has(i.id) && i.role === "COLOR") occupied.delete(i.colorId!);
  const pending = [...after], ordered: ProductMaintenanceImageMetadata[] = [], reinsertIds: string[] = [];
  while (pending.length) {
    const idx = pending.findIndex(i => i.role !== "COLOR" || !occupied.has(i.colorId!) || occupied.get(i.colorId!) === i.id);
    if (idx < 0) { const ids = new Set(pending.map(i => i.id)); requireDomain(pending.every(i => { const p = old.get(i.id); return p?.role === "COLOR" && i.role === "COLOR" && ids.has(occupied.get(i.colorId!)!) && p.productId === i.productId && p.createdAt === i.createdAt && p.createdByAccountId === i.createdByAccountId && i.version === p.version + 1; }), "INVALID_PRODUCT_MEDIA_COMMAND", "A color cycle must preserve actual image identity/provenance and advance once"); for (const i of pending) { occupied.delete(old.get(i.id)!.colorId!); reinsertIds.push(i.id); } continue; }
    const i = pending.splice(idx, 1)[0]!, prev = old.get(i.id);
    if (prev?.role === "COLOR") occupied.delete(prev.colorId!);
    if (i.role === "COLOR") occupied.set(i.colorId!, i.id); ordered.push(i);
  }
  return { ordered, reinsertIds };
}
export function orderProductImageWrites(before: readonly ProductMaintenanceImageMetadata[], after: readonly ProductMaintenanceImageMetadata[]): readonly ProductMaintenanceImageMetadata[] {
  const plan = planProductImageWrites(before, after); requireDomain(plan.reinsertIds.length === 0, "PRODUCT_MEDIA_NOT_READY", "Circular color-image reassignment requires the verified v4 guard"); return plan.ordered;
}

export async function authorizeProductMaintenance(evidence: ProductMaintenanceEvidence, actor: ActorContext, action: ProductMaintenanceAction | "RECEIPT" | "DETAIL" | "CANDIDATES"): Promise<void> {
  requireDomain(typeof evidence?.assertAllowed === "function", "FORBIDDEN", "Current maintenance authority is unavailable");
  await evidence.assertAllowed(checkedActor(actor), "PRODUCT", action);
}
const coord = (r: { readonly colorId: string; readonly fitId: string; readonly sizeId: string }) => JSON.stringify([r.colorId, r.fitId, r.sizeId]);
const diff = (a: unknown, b: unknown) => !canonicalValuesEqual(a, b);
const productFacts = (p: ProductStoredRecord): ProductAuditObject => ({ id: p.id, product_code: p.productCode, name: p.name, category_id: p.categoryId, supplier_id: p.supplierId, season_id: p.seasonId, size_group_id: p.sizeGroupId, year: p.year, system_item_code: p.systemItemCode, thickness: p.thickness, collar_pants_type: p.collarPantsType, default_barcode_scheme_id: p.defaultBarcodeSchemeId, enabled: p.enabled, deleted_at: p.deletedAt, version: p.version, ...p.prices, ...(Object.hasOwn(p, "seasonIds") ? { season_ids: p.seasonIds! } : {}) });
const skuFacts = (s: ProductSkuRecord): ProductAuditObject => ({ id: s.id, product_id: s.productId, color_id: s.colorId, fit_id: s.fitId, size_id: s.sizeId, sku_code: s.skuCode, enabled: s.enabled, version: s.version, created_operation_id: s.createdOperationId });
const barcodeFacts = (b: ProductBarcodeRecord): ProductAuditObject => ({ id: b.id, barcode: b.barcode, sku_id: b.skuId, barcode_kind: b.kind, scheme_id: b.schemeId, enabled: b.enabled });
const imageFacts = (i: ProductMaintenanceImageMetadata): ProductAuditObject => ({ id: i.id, product_id: i.productId, file_ref: i.fileRef, mime: i.mime, byte_size: i.byteSize.toString(), display_order: i.displayOrder, created_at: i.createdAt, created_by_account_id: i.createdByAccountId, version: i.version, image_role: i.role, color_id: i.colorId });
const newSku = (item: Pick<ProductSkuInput, "skuCode" | "colorId" | "fitId" | "sizeId" | "enabled">, id: string, productId: string, opId: string): ProductSkuRecord => ({ id, productId, skuCode: item.skuCode, colorId: item.colorId, fitId: item.fitId, sizeId: item.sizeId, enabled: item.enabled, version: 1, createdOperationId: opId });
function rootDelta(prev: ProductStoredRecord | undefined, next: ProductStoredRecord) {
  const after: Record<string, ProductAuditObject[string]> = {}, before: Record<string, ProductAuditObject[string]> = {}, facts = productFacts(next), old = prev ? productFacts(prev) : null;
  for (const [k, v] of Object.entries(facts)) if (old === null || diff(v, old[k]!)) { after[k] = v; if (old !== null) before[k] = old[k]!; }
  return { before, after };
}
function checkedResult(v: { readonly operationId: string; readonly kind: string; readonly targetId: string; readonly version: number }): ProductMaintenanceResult {
  requireDomain(v.kind === "PRODUCT", "INVALID_DATABASE_VALUE", "Invalid product receipt kind");
  return { operationId: entityId("operation", v.operationId), kind: "PRODUCT", targetId: entityId("product", v.targetId), version: productMaintenanceVersion(v.version) };
}
const UNABLE_BARCODE = new Set(["PRODUCT_BARCODE_SCHEME_NOT_READY", "PRODUCT_BARCODE_ITEM_CODE_REQUIRED", "PRODUCT_BARCODE_COLOR_CODE_REQUIRED", "PRODUCT_BARCODE_SIZE_CODE_REQUIRED", "PRODUCT_BARCODE_FIT_CODE_REQUIRED", "PRODUCT_BARCODE_TOO_LONG"]);
async function generateNewSkuMainBarcodes(tx: ProductMaintenanceTransaction, product: ProductStoredRecord, added: readonly ProductSkuRecord[], barcodes: Map<string, ProductBarcodeRecord>, newId: ProductMaintenanceDependencies["newId"]): Promise<void> {
  const retainedMain = new Set([...barcodes.values()].filter(b => b.kind === "MAIN").map(b => b.skuId));
  const targets = added.filter(s => s.enabled && !retainedMain.has(s.id));
  if (!targets.length || product.defaultBarcodeSchemeId === null || product.systemItemCode === null) return;
  requireDomain(typeof tx.readBarcodeGenerationReferences === "function", "PRODUCT_SPEC_GENERATION_NOT_READY", "Original transaction barcode reference reader required");
  const schemeId = product.defaultBarcodeSchemeId, refs = await tx.readBarcodeGenerationReferences(product.id, schemeId, targets);
  requireDomain(refs.scheme.id === schemeId, "PRODUCT_REFERENCE_UNAVAILABLE", "所选条码方案不存在");
  const idx = (rows: readonly { readonly id: string; readonly code: string | null }[], ids: readonly string[]) => {
    const exp = new Set(ids), map = new Map(rows.map(r => [r.id, r.code]));
    requireDomain(rows.length === map.size && rows.every(r => exp.has(r.id) && (r.code === null || typeof r.code === "string")), "INVALID_DATABASE_VALUE", "Barcode reference identities must be exact and unique"); return map;
  };
  const colors = idx(refs.colors, targets.map(s => s.colorId)), fits = idx(refs.fits, targets.map(s => s.fitId)), sizes = idx(refs.sizes, targets.map(s => s.sizeId));
  const pending: { sku: ProductSkuRecord; raw: string }[] = [];
  for (const sku of targets) {
    try { pending.push({ sku, raw: generateSkuBarcode({ schemeId, productSegment: product.systemItemCode, fitCode: fits.get(sku.fitId) ?? null, colorCode: colors.get(sku.colorId) ?? null, sizeCode: sizes.get(sku.sizeId) ?? null }) }); }
    catch (e) { if (!(e instanceof DomainError) || !UNABLE_BARCODE.has(e.code)) throw e; }
  }
  if (!pending.length) return;
  requireDomain(typeof tx.readExistingBarcodeValues === "function", "PRODUCT_SPEC_GENERATION_NOT_READY", "Original transaction barcode conflict reader required");
  const counts = new Map<string, number>(); for (const item of pending) counts.set(item.raw, (counts.get(item.raw) ?? 0) + 1);
  const retained = new Set([...barcodes.values()].map(b => b.barcode));
  const cands = [...new Set(pending.filter(i => counts.get(i.raw) === 1 && !retained.has(i.raw)).map(i => i.raw))];
  if (!cands.length) return;
  const existing = await tx.readExistingBarcodeValues(cands), reqSet = new Set(cands);
  requireDomain(Array.isArray(existing) && new Set(existing).size === existing.length && existing.every(v => reqSet.has(v)), "INVALID_DATABASE_VALUE", "Barcode conflict lookup must return only exact requested values");
  const conflicts = new Set(existing), admitted = pending.filter(i => counts.get(i.raw) === 1 && !retained.has(i.raw) && !conflicts.has(i.raw));
  requireDomain(barcodes.size + admitted.length <= PRODUCT_MAINTENANCE_MAX_BARCODES, "PRODUCT_MAINTENANCE_TOO_LARGE", "Generated barcode bound exceeded");
  for (const { sku, raw } of admitted) {
    const id = entityId("barcode", newId("barcode")); requireDomain(!barcodes.has(id), "BARCODE_CONFLICT", "Generated barcode id already exists");
    barcodes.set(id, { id, barcode: raw, skuId: sku.id, kind: "MAIN", schemeId, enabled: true });
  }
}

export async function appendProductSkusInTransaction(tx: ProductMaintenanceTransaction, original: DocumentProductSkuAppendInput, options?: { readonly newBarcodeId: () => string; readonly assertSkuWriteReady: () => Promise<void>; readonly assertBarcodeWriteReady: () => Promise<void> }): Promise<{ readonly result: ProductMaintenanceResult; readonly addedSkus: readonly ProductSkuRecord[] }> {
  const input = structuredClone(original), actor = checkedActor(input.actor), productId = entityId("product", input.productId), expectedVersion = productMaintenanceVersion(input.expectedVersion), operationId = entityId("operation", input.operationId), requestKey = checkedRequestKey(input.requestKey);
  requireDomain(typeof input.completedAt === "string" && Number.isFinite(Date.parse(input.completedAt)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(input.completedAt), "INVALID_ACTION_TIME", "Trusted action time with timezone required");
  requireDomain(Array.isArray(input.skus) && input.skus.length > 0 && input.skus.length <= PRODUCT_MAINTENANCE_MAX_SKUS, "PRODUCT_SPEC_REQUIRED", "Only actual missing document specifications may be appended");
  const ids = new Set<string>(), codes = new Set<string>(), coords = new Set<string>();
  const skus = input.skus.map(r => {
    const id = entityId("sku", r.id); entityId("color", r.colorId); entityId("fit", r.fitId); entityId("size", r.sizeId);
    const code = checkedNonBlankName(r.skuCode), k = coord(r);
    requireDomain(r.productId === productId && r.version === 1 && r.createdOperationId === operationId && r.enabled === true && code === `NJNEW-${id.replaceAll("-", "").toLowerCase()}`, "INVALID_PRODUCT_MAINTENANCE", "Exact new document SKU identity, code and creation operation required");
    requireDomain(!ids.has(id) && !codes.has(code) && !coords.has(k), "PRODUCT_SPEC_CONFLICT", "Repeated new SKU identity, code or coordinate");
    ids.add(id); codes.add(code); coords.add(k); return newSku(r, id, productId, operationId);
  });
  const hash = requestHash({ kind: "DOCUMENT_SKU_APPEND_V1", actorAccountId: actor.accountId, productId, expectedVersion, skus });
  await authorizeProductMaintenance(tx.evidence, actor, "EDIT");
  const receipt = await tx.evidence.getReceipt(actor.accountId, requestKey, "PRODUCT");
  if (receipt) {
    requireDomain(receipt.requestHash === hash && receipt.action === "EDIT", "IDEMPOTENCY_CONFLICT", "Original append key has different content");
    await authorizeProductMaintenance(tx.evidence, actor, "EDIT");
    const saved = checkedResult(receipt.result);
    requireDomain(saved.operationId === operationId && saved.targetId === productId && saved.version === expectedVersion + 1, "INVALID_DATABASE_VALUE", "Append receipt differs from original operation");
    return { result: saved, addedSkus: skus };
  }
  const previous = await tx.load(productId);
  requireDomain(previous !== undefined, "PRODUCT_NOT_FOUND", "Product identity is unavailable");
  requireDomain(previous.product.version === expectedVersion, "VERSION_CONFLICT", "Product version changed");
  requireDomain(previous.product.deletedAt === null, "PRODUCT_DELETED", "Deleted product identity is retained read-only");
  requireDomain(previous.product.enabled, "PRODUCT_REFERENCE_UNAVAILABLE", "Document specification requires an enabled product");
  requireDomain(expectedVersion < 2147483647, "VERSION_STORAGE_OVERFLOW", "Product version exhausted");
  requireDomain(previous.skus.every(s => !ids.has(s.id) && !coords.has(coord(s)) && !codes.has(s.skuCode)), "PRODUCT_SPEC_CONFLICT", "Retained SKU identity, code or coordinate cannot be recreated or restored");
  const barcodeMap = new Map(previous.barcodes.map(b => [b.id, b]));
  if (options) await generateNewSkuMainBarcodes(tx, previous.product, skus, barcodeMap, kind => { requireDomain(kind === "barcode", "TRANSACTION_SCOPE", "Only barcode identities may be allocated here"); return options.newBarcodeId(); });
  const addedBarcodes = [...barcodeMap.values()].filter(b => !previous.barcodes.some(o => o.id === b.id));
  if (options) await options.assertSkuWriteReady();
  if (addedBarcodes.length) { requireDomain(options !== undefined && typeof options.assertBarcodeWriteReady === "function", "DOCUMENT_BARCODE_SCHEMA_NOT_READY", "Actual document barcode authority required"); await options.assertBarcodeWriteReady(); }
  const next: ProductAggregate = { product: { ...previous.product, version: expectedVersion + 1 }, skus: [...previous.skus, ...skus], barcodes: [...barcodeMap.values()] };
  requireDomain(next.skus.length <= PRODUCT_MAINTENANCE_MAX_SKUS, "PRODUCT_MAINTENANCE_TOO_LARGE", "Saved aggregate would exceed readable SKU bound");
  await tx.validateReferences(previous, next);
  const { before, after } = rootDelta(previous.product, next.product);
  before.skus = []; after.skus = skus.map(skuFacts);
  if (addedBarcodes.length) { before.barcodes = []; after.barcodes = addedBarcodes.map(barcodeFacts); }
  const completion = { operationId, actorAccountId: actor.accountId, requestKey, requestHash: hash, kind: "PRODUCT" as const, action: "EDIT" as const, targetId: productId, oldVersion: expectedVersion, newVersion: next.product.version, beforeValues: before, afterValues: after, completedAt: input.completedAt };
  requireDomain(typeof tx.evidence.prepare === "function", "MAINTENANCE_PREPARE_NOT_READY", "Original audit preparation is unavailable");
  requireDomain(typeof tx.assertPendingCapacity === "function", "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Product capacity admission unavailable");
  await tx.assertPendingCapacity(completion); await tx.evidence.prepare(completion); await tx.putProduct(next.product, previous.product);
  for (const s of skus) await tx.putSku(s, undefined); for (const b of addedBarcodes) await tx.putBarcode(b, undefined);
  const saved = checkedResult(await tx.evidence.complete(completion));
  requireDomain(saved.operationId === operationId && saved.targetId === productId && saved.version === next.product.version, "INVALID_DATABASE_VALUE", "Product evidence differs from saved append");
  return { result: saved, addedSkus: skus };
}

export function createProductMaintenanceService(deps: ProductMaintenanceDependencies) {
  if (typeof deps?.unitOfWork?.transaction !== "function" || typeof deps?.now !== "function" || typeof deps?.newId !== "function") throw new TypeError("Product maintenance requires an explicit transaction, clock and identifiers");
  async function images(tx: ProductMaintenanceTransaction, actor: ActorContext, command: ProductMaintenanceMediaCommandV2, productId: string, next: ProductAggregate, timestamp: string, signal: AbortSignal) {
    const existing = await tx.loadImages!(productId), old = new Map(existing.map(i => [i.id, i])), final = new Map(old), expiries: number[] = [];
    requireDomain(existing.length <= 1000 && old.size === existing.length && existing.every(i => i.productId === productId), "INVALID_DATABASE_VALUE", "Invalid locked image snapshot");
    for (const ch of command.imageChanges) {
      const prev = ch.action === "ADD" ? undefined : old.get(ch.id);
      if (ch.action !== "ADD") requireDomain(prev && prev.version === ch.expectedVersion, prev ? "VERSION_CONFLICT" : "PRODUCT_IMAGE_NOT_FOUND", "Image identity/version changed");
      if (ch.action === "REMOVE") { final.delete(ch.id); continue; }
      requireDomain(!prev || prev.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "Image version exhausted");
      requireDomain(ch.role !== null || prev?.role === null, "INVALID_PRODUCT_MEDIA_COMMAND", "Only an existing unknown role may remain unknown");
      let content = prev;
      if (ch.action === "ADD" || ch.action === "REPLACE") {
        activeProductRead(signal); const prep = await deps.imageStage!.consume({ actor, productId: command.action === "CREATE" ? null : productId, commandKey: command.requestKey, uploadId: ch.uploadId, signal }); activeProductRead(signal);
        const now = Date.parse(deps.now()), exp = Date.parse(prep.expiresAt);
        requireDomain(prep.profile === "PRIVATE_PRODUCT_MEDIA_STAGE_V1" && prep.uploadId === ch.uploadId && prep.actorAccountId === actor.accountId && prep.productId === (command.action === "CREATE" ? null : productId) && prep.commandKey === command.requestKey, "MEDIA_SCOPE_MISMATCH", "Stage differs from original product command");
        requireDomain(Number.isFinite(now) && Number.isFinite(exp) && Number.isFinite(Date.parse(prep.createdAt)) && now >= Date.parse(prep.createdAt) && now < exp, "UPLOAD_EXPIRED", "Stage is not currently valid");
        requireDomain(prep.fileRef === `staged-product-media:${ch.uploadId}` && ["image/png", "image/jpeg", "image/webp"].includes(prep.original.mime) && typeof prep.original.byteSize === "bigint" && prep.original.byteSize > 0n && prep.original.byteSize <= 8388608n && /^[a-f0-9]{64}$/.test(prep.original.sha256) && prep.thumbnail.mime === "image/webp" && typeof prep.thumbnail.byteSize === "bigint" && prep.thumbnail.byteSize > 0n && prep.thumbnail.byteSize <= 262144n && /^[a-f0-9]{64}$/.test(prep.thumbnail.sha256) && prep.thumbnail.derivedFromOriginalSha256 === prep.original.sha256, "PRODUCT_MEDIA_NOT_READY", "Verified original/thumbnail stage facts required");
        expiries.push(exp);
        const id = prev?.id ?? entityId("productImage", deps.newImageId!());
        requireDomain(prev !== undefined || (id !== ch.uploadId && !final.has(id) && !old.has(id)), "VERSION_CONFLICT", "Native image identity must be allocated independently");
        content = { id, productId, fileRef: prep.fileRef, mime: prep.original.mime, byteSize: prep.original.byteSize, displayOrder: ch.displayOrder, version: (prev?.version ?? 0) + 1, role: ch.role, colorId: ch.colorId, createdAt: prev?.createdAt ?? timestamp, createdByAccountId: prev?.createdByAccountId ?? (prev ? null : actor.accountId) };
      }
      requireDomain(content, "PRODUCT_IMAGE_NOT_FOUND", "Actual image is unavailable");
      final.set(content.id, { ...content, version: (prev?.version ?? 0) + 1, role: ch.role, colorId: ch.colorId, displayOrder: ch.displayOrder });
    }
    requireDomain(final.size <= 1000, "PRODUCT_MAINTENANCE_TOO_LARGE", "Final image set exceeds readable bound");
    const colors = new Set(next.skus.map(s => s.colorId)), used = new Set<string>();
    for (const img of final.values()) { requireDomain(img.role === "COLOR" ? img.colorId !== null && colors.has(img.colorId) && !used.has(img.colorId) : img.colorId === null, "COLOR_IMAGE_CONFLICT", "Final image roles/colors conflict with actual SKU set"); if (img.colorId !== null) used.add(img.colorId); }
    const before = existing.filter(i => !final.has(i.id) || diff(imageFacts(i), imageFacts(final.get(i.id)!))).sort((a, b) => a.id.localeCompare(b.id));
    const after = [...final.values()].filter(i => !old.has(i.id) || diff(imageFacts(i), imageFacts(old.get(i.id)!))).sort((a, b) => a.id.localeCompare(b.id));
    const plan = planProductImageWrites(before, after);
    requireDomain(plan.reinsertIds.length === 0 || typeof tx.assertImageColorSwapReady === "function", "PRODUCT_MEDIA_NOT_READY", "Actual color-swap guard capability required");
    return { before, after, expiries, reinsertIds: plan.reinsertIds };
  }
  async function detailV2(actorInput: ActorContext, input: unknown): Promise<ProductMaintenanceDetailV2> {
    const actor = checkedActor(actorInput), { productId } = parseProductQuery(input);
    return deps.unitOfWork.transaction(async tx => {
      await authorizeProductMaintenance(tx.evidence, actor, "DETAIL");
      requireDomain(deps.unitOfWork.seasonContract === "product-season-array-v1", "PRODUCT_SEASON_NOT_READY", "Verified season array contract is unavailable");
      const agg = await tx.load(productId); requireDomain(agg, "PRODUCT_NOT_FOUND", "Product is unavailable");
      const p = agg.product, skus = new Map(agg.skus.map(s => [s.id, s])), refs = await tx.readReferences(p);
      requireDomain(refs.categoryPath.length > 0 && refs.categoryPath.at(-1)!.id === p.categoryId && refs.sizeGroup.id === p.sizeGroupId && (refs.supplier?.id ?? null) === p.supplierId && (refs.season?.id ?? null) === p.seasonId && (refs.defaultBarcodeScheme?.id ?? null) === p.defaultBarcodeSchemeId, "INVALID_DATABASE_VALUE", "Maintenance references differ from actual foreign keys");
      requireDomain(Object.hasOwn(p, "seasonIds") && (p.seasonIds === null || Array.isArray(p.seasonIds)), "INVALID_DATABASE_VALUE", "Season array column was not read");
      const seasons = refs.seasons; requireDomain(Array.isArray(seasons) && seasons.length === (p.seasonIds?.length ?? 0) && new Set(seasons.map(s => s.id)).size === seasons.length && seasons.every(s => p.seasonIds?.includes(s.id)), "INVALID_DATABASE_VALUE", "Season references differ from stored members");
      const { season: _s, seasons: _ss, ...rest } = refs;
      return { productId, version: p.version, deletedAt: p.deletedAt, values: { productCode: p.productCode, name: p.name, categoryId: p.categoryId, supplierId: p.supplierId, seasonIds: p.seasonIds!, sizeGroupId: p.sizeGroupId, year: p.year, systemItemCode: p.systemItemCode, thickness: p.thickness, collarPantsType: p.collarPantsType, defaultBarcodeSchemeId: p.defaultBarcodeSchemeId, enabled: p.enabled, prices: p.prices }, skus: agg.skus.map(s => ({ id: s.id, expectedVersion: s.version, skuCode: s.skuCode, colorId: s.colorId, fitId: s.fitId, sizeId: s.sizeId, enabled: s.enabled })), barcodes: agg.barcodes.map(b => { const s = skus.get(b.skuId); requireDomain(s, "INVALID_DATABASE_VALUE", "Barcode has no actual SKU"); return { id: b.id, barcode: b.barcode, colorId: s.colorId, fitId: s.fitId, sizeId: s.sizeId, kind: b.kind, schemeId: b.schemeId, enabled: b.enabled }; }), references: { ...rest, seasons } };
    });
  }
  async function executeV2(actorInput: ActorContext, input: unknown, signal = new AbortController().signal): Promise<ProductMaintenanceResult> {
    const actor = checkedActor(actorInput), mediaCmd = input && typeof input === "object" && Object.hasOwn(input, "imageChanges") ? parseProductMaintenanceMediaCommandV2(input) : null;
    const command = mediaCmd ?? parseProductMaintenanceCommandV2(input), full = command.action === "CREATE" || command.action === "EDIT";
    const hash = requestHash({ kind: "PRODUCT", actorAccountId: actor.accountId, command, ...(full ? { contractVersion: 2 } : {}) });
    return deps.unitOfWork.transaction(async tx => {
      await authorizeProductMaintenance(tx.evidence, actor, command.action);
      const receipt = await tx.evidence.getReceipt(actor.accountId, command.requestKey, "PRODUCT");
      if (receipt) { requireDomain(receipt.requestHash === hash && receipt.action === command.action, "IDEMPOTENCY_CONFLICT", "Original product key has different content"); await authorizeProductMaintenance(tx.evidence, actor, command.action); return checkedResult(receipt.result); }
      requireDomain(deps.unitOfWork.seasonContract === "product-season-array-v1", "PRODUCT_SEASON_NOT_READY", "Verified season array contract is unavailable");
      if (command.action === "CREATE") {
        requireDomain(command.values.defaultBarcodeSchemeId !== null, "PRODUCT_SCHEME_REQUIRED", "新商品必须选择默认条码方案");
        const sel = "skuSelection" in command ? command.skuSelection : undefined;
        requireDomain(sel ? sel.colorIds.length > 0 && sel.fitIds.length > 0 : command.skus.some(s => s.enabled), "PRODUCT_SPEC_REQUIRED", "新商品必须选择颜色、版型和尺码组");
      }
      if (mediaCmd !== null) {
        requireDomain(deps.imageStage?.profile === "PRIVATE_PRODUCT_MEDIA_STAGE_V1" && typeof deps.imageStage.consume === "function" && typeof tx.assertImageWriteReady === "function" && typeof tx.assertImagesPrepared === "function" && typeof tx.loadImages === "function" && typeof tx.writeImages === "function" && (!mediaCmd.imageChanges.some(c => c.action === "ADD") || typeof deps.newImageId === "function"), "PRODUCT_MEDIA_NOT_READY", "Explicit actual stage and image-write capabilities required");
        activeProductRead(signal); await tx.assertImageWriteReady(); activeProductRead(signal);
      }
      const id = command.action === "CREATE" ? entityId("product", deps.newId("product")) : command.id, previous = await tx.load(id);
      requireDomain(command.action === "CREATE" ? previous === undefined : previous !== undefined, command.action === "CREATE" ? "VERSION_CONFLICT" : "PRODUCT_NOT_FOUND", "Product identity is unavailable");
      if (command.action !== "CREATE") requireDomain(previous!.product.version === command.expectedVersion, "VERSION_CONFLICT", "Product version changed");
      requireDomain(!previous || previous.product.deletedAt === null, "PRODUCT_DELETED", "Deleted product identity is retained read-only");
      requireDomain(!previous || previous.product.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "Product version exhausted");
      const timestamp = deps.now(), operationId = entityId("operation", deps.newId("operation"));
      requireDomain(typeof timestamp === "string" && Number.isFinite(Date.parse(timestamp)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp), "INVALID_ACTION_TIME", "Trusted action time with timezone required");
      let nextProduct: ProductStoredRecord;
      const skus = new Map((previous?.skus ?? []).map(s => [s.id, { ...s }])), barcodes = new Map((previous?.barcodes ?? []).map(b => [b.id, { ...b }]));
      if ("mainBarcodeAdditions" in command) {
        const product = previous!.product, schemeId = product.defaultBarcodeSchemeId;
        requireDomain(schemeId !== null, "PRODUCT_SCHEME_REQUIRED", "The product needs an existing default barcode scheme");
        const origMain = new Set([...barcodes.values()].filter(b => b.kind === "MAIN").map(b => b.skuId)), retCodes = new Set([...barcodes.values()].map(b => b.barcode));
        for (const a of command.mainBarcodeAdditions) {
          requireDomain(skus.get(a.skuId)?.enabled === true, "PRODUCT_BARCODE_SKU_NOT_AVAILABLE", "An existing enabled SKU of the locked product is required");
          requireDomain(!origMain.has(a.skuId), "PRODUCT_BARCODE_MAIN_EXISTS", "The SKU already has a retained main barcode");
          requireDomain(a.schemeId === schemeId, "PRODUCT_BARCODE_SCHEME_NOT_READY", "The barcode scheme must match the locked product default");
          requireDomain(!retCodes.has(a.barcode), "BARCODE_CONFLICT", "The exact barcode already exists");
        }
        requireDomain(barcodes.size + command.mainBarcodeAdditions.length <= PRODUCT_MAINTENANCE_MAX_BARCODES, "PRODUCT_MAINTENANCE_TOO_LARGE", "Saved aggregate would exceed the readable barcode bound");
        requireDomain(typeof tx.readExistingBarcodeValues === "function", "PRODUCT_SPEC_GENERATION_NOT_READY", "Original transaction barcode conflict reader required");
        requireDomain((await tx.readExistingBarcodeValues(command.mainBarcodeAdditions.map(i => i.barcode))).length === 0, "BARCODE_CONFLICT", "The exact barcode already exists");
        for (const { skuId, barcode } of command.mainBarcodeAdditions) {
          const bid = entityId("barcode", deps.newId("barcode")); requireDomain(!barcodes.has(bid), "BARCODE_CONFLICT", "New barcode id already exists");
          barcodes.set(bid, { id: bid, barcode, skuId, schemeId, kind: "MAIN", enabled: true });
        }
        nextProduct = { ...product, version: product.version + 1 };
      } else if (full) {
        if (command.action === "EDIT") { const code = command.values.systemItemCode; requireDomain((typeof code === "string" && code.trim().length > 0) || code === previous!.product.systemItemCode, "PRODUCT_SYSTEM_ITEM_CODE_REQUIRED", "修改系统货号时不能留空"); }
        requireDomain(!previous || previous.product.productCode === command.values.productCode, "IMMUTABLE_PRODUCT_CODE", "Existing product code is read-only");
        requireDomain(!previous || Object.hasOwn(previous.product, "seasonIds"), "INVALID_DATABASE_VALUE", "Actual season array is unavailable");
        requireDomain(command.values.seasonIds !== null || previous?.product.seasonIds === null, "PRODUCT_SEASON_UNKNOWN_RESET", "Known seasons cannot be changed to unknown");
        const seasonIds = previous?.product.seasonIds && command.values.seasonIds && !diff([...previous.product.seasonIds].sort(), command.values.seasonIds) ? previous.product.seasonIds : command.values.seasonIds;
        nextProduct = { ...command.values, seasonIds, seasonId: previous?.product.seasonId ?? null, id, version: (previous?.product.version ?? 0) + 1, deletedAt: null };
        const generated: { colorId: string; fitId: string; sizeId: string }[] = [];
        const loadSizes = async (sel: { colorIds: readonly string[]; fitIds: readonly string[] }) => {
          requireDomain(typeof tx.readSkuSelectionSizes === "function", "PRODUCT_SPEC_GENERATION_NOT_READY", "Original transaction selection reader required");
          const raw = await tx.readSkuSelectionSizes(id, nextProduct.sizeGroupId, sel);
          requireDomain(Array.isArray(raw) && raw.length > 0 && raw.length <= PRODUCT_MAINTENANCE_MAX_SKUS, "PRODUCT_SPEC_REQUIRED", "Complete nonempty product size group required");
          const sizes = raw.map(s => entityId("size", s)); requireDomain(new Set(sizes).size === sizes.length, "INVALID_DATABASE_VALUE", "Repeated group member identity"); return sizes;
        };
        if ("skuSelection" in command && command.skuSelection !== undefined) {
          let sel = command.skuSelection;
          if (sel.colorIds.length && !sel.fitIds.length && nextProduct.defaultBarcodeSchemeId !== null && nextProduct.defaultBarcodeSchemeId !== BARCODE_SCHEMES.y2026 && Object.values(BARCODE_SCHEMES).includes(nextProduct.defaultBarcodeSchemeId as typeof BARCODE_SCHEMES[keyof typeof BARCODE_SCHEMES])) {
            const actual = typeof tx.readDefaultHistoricalFit === "function" ? await tx.readDefaultHistoricalFit() : null;
            if (actual !== null) sel = { ...sel, fitIds: [entityId("fit", actual)] };
          }
          requireDomain(!previous || previous.product.sizeGroupId === nextProduct.sizeGroupId, "PRODUCT_SIZE_GROUP_MISMATCH", "Selection generation cannot migrate an existing product group");
          if (sel.colorIds.length && sel.fitIds.length) {
            const sizes = await loadSizes(sel);
            requireDomain(BigInt(sel.colorIds.length) * BigInt(sel.fitIds.length) * BigInt(sizes.length) <= BigInt(PRODUCT_MAINTENANCE_MAX_SKUS), "PRODUCT_MAINTENANCE_TOO_LARGE", "Selected specifications exceed the existing SKU bound");
            const occ = new Set([...skus.values(), ...command.skus.filter(s => s.id === null)].map(coord));
            for (const colorId of sel.colorIds) for (const fitId of sel.fitIds) for (const sizeId of sizes) { const spec = { colorId, fitId, sizeId }; if (!occ.has(coord(spec))) generated.push(spec); }
            requireDomain(skus.size + command.skus.filter(s => s.id === null).length + generated.length <= PRODUCT_MAINTENANCE_MAX_SKUS, "PRODUCT_MAINTENANCE_TOO_LARGE", "Saved aggregate would exceed the existing SKU bound");
          }
        }
        const explicitSpecs = command.skus.filter(i => i.id === null);
        if (explicitSpecs.length) {
          const pairs = new Map(explicitSpecs.map(i => [JSON.stringify([i.colorId, i.fitId]), { colorId: i.colorId, fitId: i.fitId }]));
          const sizes = await loadSizes({ colorIds: [...new Set(explicitSpecs.map(i => i.colorId))], fitIds: [...new Set(explicitSpecs.map(i => i.fitId))] });
          const occ = new Set([...skus.values(), ...generated, ...explicitSpecs].map(coord));
          for (const pair of pairs.values()) for (const sizeId of sizes) { const spec = { ...pair, sizeId }, k = coord(spec); if (!occ.has(k)) { generated.push(spec); occ.add(k); } }
          requireDomain(skus.size + explicitSpecs.length + generated.length <= PRODUCT_MAINTENANCE_MAX_SKUS, "PRODUCT_MAINTENANCE_TOO_LARGE", "Selected specifications exceed the existing SKU bound");
        }
        for (const item of command.skus) {
          if (item.id === null) {
            requireDomain(![...skus.values()].some(s => coord(s) === coord(item)), "PRODUCT_SPEC_CONFLICT", "Existing SKU coordinate cannot be recreated");
            const skuId = entityId("sku", deps.newId("sku")); requireDomain(!skus.has(skuId), "PRODUCT_SPEC_CONFLICT", "New SKU id already exists");
            skus.set(skuId, newSku(item, skuId, id, operationId));
          } else {
            const old = skus.get(item.id); requireDomain(old && old.version === item.expectedVersion, "VERSION_CONFLICT", "SKU version changed");
            requireDomain(coord(old) === coord(item) && old.skuCode === item.skuCode, "IMMUTABLE_SKU_IDENTITY", "SKU coordinate/code cannot be rewritten");
            if (old.enabled !== item.enabled) { requireDomain(old.version < 2147483647, "VERSION_STORAGE_OVERFLOW", "SKU version exhausted"); skus.set(old.id, { ...old, enabled: item.enabled, version: old.version + 1 }); }
          }
        }
        for (const spec of generated) { const skuId = entityId("sku", deps.newId("sku")); requireDomain(!skus.has(skuId), "PRODUCT_SPEC_CONFLICT", "New SKU id already exists"); skus.set(skuId, newSku({ ...spec, skuCode: `NJNEW-${skuId.replaceAll("-", "")}`, enabled: true }, skuId, id, operationId)); }
        const byCoord = new Map([...skus.values()].map(s => [coord(s), s]));
        for (const item of command.barcodes) {
          const sku = byCoord.get(coord(item)); requireDomain(sku, "PRODUCT_SPEC_NOT_FOUND", "Barcode needs a real retained SKU");
          if (item.id === null) {
            requireDomain(![...barcodes.values()].some(b => b.barcode === item.barcode), "BARCODE_CONFLICT", "Retained raw barcode already exists");
            const bid = entityId("barcode", deps.newId("barcode")); requireDomain(!barcodes.has(bid), "BARCODE_CONFLICT", "New barcode id already exists");
            barcodes.set(bid, { id: bid, barcode: item.barcode, skuId: sku.id, kind: item.kind, schemeId: item.schemeId, enabled: item.enabled });
          } else {
            const old = barcodes.get(item.id); requireDomain(old && old.barcode === item.barcode && old.skuId === sku.id && old.kind === item.kind && old.schemeId === item.schemeId, "IMMUTABLE_BARCODE_IDENTITY", "Existing raw barcode binding/provenance cannot change");
            barcodes.set(old.id, { ...old, enabled: item.enabled });
          }
        }
        const oldIds = new Set(previous?.skus.map(s => s.id) ?? []), refill = new Set("generateBarcodeSkuIds" in command ? command.generateBarcodeSkuIds : []);
        for (const reqId of refill) { const r = skus.get(reqId); requireDomain(r && oldIds.has(reqId) && r.enabled, "PRODUCT_BARCODE_SKU_NOT_AVAILABLE", "指定SKU不存在或已停用"); }
        await generateNewSkuMainBarcodes(tx, nextProduct, [...skus.values()].filter(s => !oldIds.has(s.id) || refill.has(s.id)), barcodes, deps.newId);
        const main = new Set<string>(); for (const b of barcodes.values()) if (b.enabled && b.kind === "MAIN") { requireDomain(!main.has(b.skuId), "BARCODE_CONFLICT", "Only one enabled main barcode per SKU"); main.add(b.skuId); }
      } else {
        const old = previous!.product;
        requireDomain(command.action !== "DISABLE" || old.enabled, "INVALID_PRODUCT_STATE", "Product is already disabled");
        requireDomain(command.action !== "RESTORE" || !old.enabled, "INVALID_PRODUCT_STATE", "Product is already enabled");
        if (command.action === "DELETE") await tx.assertCanDelete(previous!);
        nextProduct = { ...old, version: old.version + 1, enabled: command.action === "RESTORE" ? true : command.action === "DISABLE" ? false : old.enabled, deletedAt: command.action === "DELETE" ? timestamp : null };
      }
      const next: ProductAggregate = { product: nextProduct, skus: [...skus.values()], barcodes: [...barcodes.values()] };
      requireDomain(next.skus.length <= PRODUCT_MAINTENANCE_MAX_SKUS && next.barcodes.length <= PRODUCT_MAINTENANCE_MAX_BARCODES, "PRODUCT_MAINTENANCE_TOO_LARGE", "Saved aggregate would exceed the readable edit bound");
      await tx.validateReferences(previous, next);
      requireDomain(!previous || previous.product.sizeGroupId === nextProduct.sizeGroupId, "PRODUCT_SIZE_GROUP_MISMATCH", "Existing product size group cannot be migrated");
      const imagePlan = mediaCmd !== null ? await images(tx, actor, mediaCmd, id, next, timestamp, signal) : null;
      const oldSkus = new Map((previous?.skus ?? []).map(s => [s.id, s])), oldBarcodes = new Map((previous?.barcodes ?? []).map(b => [b.id, b]));
      const changedSkus = next.skus.filter(s => !oldSkus.has(s.id) || diff(s, oldSkus.get(s.id)!)), changedBarcodes = next.barcodes.filter(b => !oldBarcodes.has(b.id) || diff(b, oldBarcodes.get(b.id)!));
      const { before, after } = rootDelta(previous?.product, nextProduct);
      requireDomain(previous === undefined || Object.keys(after).some(k => k !== "version") || changedSkus.length > 0 || changedBarcodes.length > 0 || ("generateBarcodeSkuIds" in command && (command.generateBarcodeSkuIds?.length ?? 0) > 0) || (imagePlan !== null && (imagePlan.before.length > 0 || imagePlan.after.length > 0)), "NO_PRODUCT_CHANGE", "No actual product changes supplied");
      if (changedSkus.length) { after.skus = changedSkus.map(skuFacts); before.skus = changedSkus.flatMap(s => oldSkus.has(s.id) ? [skuFacts(oldSkus.get(s.id)!)] : []); }
      if (changedBarcodes.length) { after.barcodes = changedBarcodes.map(barcodeFacts); before.barcodes = changedBarcodes.flatMap(b => oldBarcodes.has(b.id) ? [barcodeFacts(oldBarcodes.get(b.id)!)] : []); }
      if (imagePlan && (imagePlan.before.length || imagePlan.after.length)) { before.images = imagePlan.before.map(imageFacts); after.images = imagePlan.after.map(imageFacts); }
      const completion = { operationId, actorAccountId: actor.accountId, requestKey: command.requestKey, requestHash: hash, kind: "PRODUCT" as const, action: command.action, targetId: id, oldVersion: previous?.product.version ?? null, newVersion: nextProduct.version, beforeValues: previous ? before : null, afterValues: after, completedAt: timestamp };
      requireDomain(typeof tx.evidence.prepare === "function", "MAINTENANCE_PREPARE_NOT_READY", "Original audit preparation is unavailable");
      if (imagePlan) { activeProductRead(signal); requireDomain(imagePlan.expiries.every(t => Date.parse(deps.now()) < t), "UPLOAD_EXPIRED", "Image stage expired before mutation"); }
      requireDomain(typeof tx.assertPendingCapacity === "function", "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Product capacity admission unavailable");
      await tx.assertPendingCapacity(completion); await tx.evidence.prepare(completion);
      if (imagePlan) await tx.assertImagesPrepared!(completion);
      if (imagePlan?.reinsertIds.length) await tx.assertImageColorSwapReady!(completion);
      await tx.putProduct(nextProduct, previous?.product);
      for (const s of changedSkus) await tx.putSku(s, oldSkus.get(s.id)); for (const b of changedBarcodes) await tx.putBarcode(b, oldBarcodes.get(b.id));
      if (imagePlan && (imagePlan.before.length || imagePlan.after.length)) await tx.writeImages!(imagePlan.before, imagePlan.after);
      const checked = checkedResult(await tx.evidence.complete(completion));
      requireDomain(checked.operationId === operationId && checked.targetId === id && checked.version === nextProduct.version, "INVALID_DATABASE_VALUE", "Product evidence differs from saved aggregate");
      return checked;
    });
  }
  return Object.freeze({
    async readImages(actorInput: ActorContext, input: unknown, signal: AbortSignal): Promise<ProductMaintenanceImagesDto> {
      const actor = checkedActor(actorInput), parameters = parseProductQuery(input); activeProductRead(signal);
      const snapshot = await deps.unitOfWork.transaction(async tx => {
        await authorizeProductMaintenance(tx.evidence, actor, "DETAIL"); activeProductRead(signal);
        requireDomain(typeof tx.readImageSnapshot === "function", "PRODUCT_MEDIA_NOT_READY", "Actual image metadata reader unavailable");
        const res = await tx.readImageSnapshot(parameters.productId); activeProductRead(signal); requireDomain(res, "PRODUCT_NOT_FOUND", "Product is unavailable"); return res;
      });
      activeProductRead(signal); requireDomain(snapshot.productId === parameters.productId && Array.isArray(snapshot.images) && snapshot.images.length <= 1000, "INVALID_DATABASE_VALUE", "Invalid product image snapshot");
      const version = productMaintenanceVersion(snapshot.version), ids = new Set<string>(), colors = new Set<string>(); let prev: { order: number; id: string } | undefined;
      for (const img of snapshot.images) {
        const id = entityId("product", img.id); productMaintenanceVersion(img.version);
        requireDomain(!ids.has(id) && img.productId === parameters.productId && typeof img.fileRef === "string" && img.fileRef.length > 0 && (img.role === null || ["MAIN", "WHITE_BACKGROUND", "HANG_TAG", "DETAIL", "COLOR"].includes(img.role)) && (img.role === "COLOR" ? img.colorId !== null && !colors.has(img.colorId) : img.colorId === null) && Number.isInteger(img.displayOrder) && img.displayOrder >= -2147483648 && img.displayOrder <= 2147483647 && (!prev || img.displayOrder > prev.order || (img.displayOrder === prev.order && id > prev.id)) && ["image/png", "image/jpeg", "image/webp"].includes(img.mime) && typeof img.byteSize === "bigint" && img.byteSize > 0n && img.byteSize <= 8388608n && typeof img.createdAt === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(img.createdAt) && Number.isFinite(Date.parse(img.createdAt)), "INVALID_DATABASE_VALUE", "Invalid actual image metadata");
        if (img.colorId !== null) { entityId("color", img.colorId); colors.add(img.colorId); }
        if (img.createdByAccountId !== null) entityId("account", img.createdByAccountId);
        ids.add(id); prev = { order: img.displayOrder, id };
      }
      const media = deps.media ?? null, links = new Map<string, string>();
      if (media !== null && typeof media.resolveAvailableThumbnails === "function" && snapshot.images.length) {
        let origin: URL; try { origin = new URL(media.deliveryOrigin); } catch { throw Error("Invalid controlled media origin"); }
        requireDomain(origin.protocol === "https:" && origin.origin === media.deliveryOrigin && !origin.username && !origin.password, "INVALID_DATABASE_VALUE", "Invalid controlled media origin");
        const resolved = await media.resolveAvailableThumbnails({ actor, grant: { productId: parameters.productId }, productId: parameters.productId, images: snapshot.images, signal }); activeProductRead(signal);
        requireDomain(Array.isArray(resolved) && resolved.length <= snapshot.images.length, "INVALID_DATABASE_VALUE", "Invalid controlled thumbnail batch");
        for (const entry of resolved) {
          const img = snapshot.images.find(i => i.id === entry.imageId); let url: URL; try { url = new URL(entry.url); } catch { throw Error("Invalid controlled thumbnail link"); }
          requireDomain(img && !links.has(entry.imageId) && entry.variant === "thumbnail" && url.origin === origin.origin && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && url.href === entry.url && url.pathname.endsWith(`/products/media/${parameters.productId}/${entry.imageId}/${url.pathname.split("/").at(-2)}/thumbnail`) && /^[a-f0-9]{64}$/.test(url.pathname.split("/").at(-2) ?? "") && !entry.url.includes(img.fileRef), "INVALID_DATABASE_VALUE", "Unsafe controlled thumbnail link");
          links.set(entry.imageId, entry.url);
        }
      }
      return { productId: parameters.productId, version, images: snapshot.images.map(i => ({ id: i.id, version: i.version, role: i.role, colorId: i.colorId, displayOrder: i.displayOrder, mime: i.mime, byteSize: i.byteSize.toString(), createdAt: i.createdAt, createdByAccountId: i.createdByAccountId, thumbnailUrl: links.get(i.id) ?? null, thumbnailState: links.has(i.id) ? "READY" : "UNAVAILABLE" })) };
    },
    candidates: (actorInput: ActorContext, input: unknown) => { const actor = checkedActor(actorInput), q = parseProductMaintenanceCandidates(input); return deps.unitOfWork.transaction(async tx => { await authorizeProductMaintenance(tx.evidence, actor, "CANDIDATES"); return tx.readCandidates(q); }); },
    detailV2, executeV2,
    receipt: (actorInput: ActorContext, keyInput: string) => {
      const actor = checkedActor(actorInput), key = checkedRequestKey(keyInput);
      return deps.unitOfWork.transaction(async tx => {
        await authorizeProductMaintenance(tx.evidence, actor, "RECEIPT"); const r = await tx.evidence.getReceipt(actor.accountId, key, "PRODUCT");
        requireDomain(r, "RECEIPT_NOT_FOUND", "Original receipt is unavailable");
        requireDomain(["CREATE", "EDIT", "DISABLE", "RESTORE", "DELETE"].includes(r.action), "INVALID_DATABASE_VALUE", "Invalid product receipt action");
        await authorizeProductMaintenance(tx.evidence, actor, r.action as ProductMaintenanceAction);
        return { requestKey: key, action: r.action, status: "COMMITTED" as const, completedAt: r.completedAt, result: checkedResult(r.result) };
      });
    },
  });
}
