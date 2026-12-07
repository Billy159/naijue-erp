import { DomainError, requireDomain } from '../../domain/src/index.ts';
import { entityId, type EntityId, type EntityKind } from '../../domain/src/index.ts';
import type { ActorContext } from './sales-service.ts';
import { assertSignalActive, checkedActor, parseUuid, plainRecord } from './shared-primitives.ts';
import type { CompleteCataloguePrices } from './shared-primitives.ts';

export interface ProductQuery { readonly productId: EntityId<"product"> }
export interface ProductImageQuery extends ProductQuery { readonly imageId: string }
export type ProductReadIntent = { readonly kind: "basics" | "specifications" | "images"; readonly parameters: ProductQuery } | { readonly kind: "image"; readonly parameters: ProductImageQuery };
export interface ProductReadGrant { readonly productId: EntityId<"product">; readonly hideYear?: true; readonly hideSupplier?: true }
export interface ProductQueryAuthorization { authorize(actor: ActorContext, intent: ProductReadIntent, signal: AbortSignal): Promise<ProductReadGrant> }
export interface ProductScopedRead<P extends ProductQuery> { readonly actor: ActorContext; readonly grant: ProductReadGrant; readonly parameters: P; readonly signal: AbortSignal }
export interface ProductSelection { readonly id: string; readonly label: string }
export interface ProductBasicsDto { readonly productId: string; readonly code: string; readonly name: string; readonly categoryLabel: string | null; readonly yearLabel: string | null; readonly seasonLabel: string | null; readonly supplierLabel: string | null; readonly systemCode: string | null; readonly retailPrice: string | null; readonly thickness?: string | null; readonly collarPantsType?: string | null }
export interface ProductSpecificationsDto { readonly productId: string; readonly sizeGroup: ProductSelection | null; readonly colors: readonly ProductSelection[]; readonly fits: readonly ProductSelection[]; readonly sizes: readonly ProductSelection[]; readonly skus: readonly { readonly id: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string }[] }
export type ProductImageMime = "image/png" | "image/jpeg" | "image/webp";
export interface ProductImageMetadata { readonly id: string; readonly productId: string; readonly fileRef: string; readonly mime: ProductImageMime; readonly byteSize: bigint; readonly displayOrder: number; readonly classification?: { readonly role: "MAIN" | "WHITE_BACKGROUND" | "HANG_TAG" | "DETAIL" | "COLOR" | null; readonly colorId: string | null } }
export interface ProductImageMetadataSet { readonly productId: string; readonly productName: string; readonly images: readonly ProductImageMetadata[] }
export interface ProductImagesDto { readonly productId: string; readonly images: readonly { readonly id: string; readonly label: string; readonly thumbnailUrl: string; readonly role?: NonNullable<ProductImageMetadata["classification"]>["role"]; readonly colorId?: string | null }[] }
export interface ProductImageDto { readonly productId: string; readonly imageId: string; readonly url: string }
export interface TrustedProductSnapshotReader { readBasics(read: ProductScopedRead<ProductQuery>): Promise<ProductBasicsDto | null>; readSpecifications(read: ProductScopedRead<ProductQuery>): Promise<ProductSpecificationsDto | null>; readImages(read: ProductScopedRead<ProductQuery>): Promise<ProductImageMetadataSet | null>; readImage(read: ProductScopedRead<ProductImageQuery>): Promise<ProductImageMetadata | null> }
export interface CurrentProductImageSnapshotReader { readCurrentImage(read: ProductScopedRead<ProductImageQuery>): Promise<ProductImageMetadata | null> }
export interface ControlledProductMediaLink { readonly imageId: string; readonly variant: "thumbnail" | "original"; readonly url: string }
export interface ProductMediaRead { readonly actor: ActorContext; readonly grant: ProductReadGrant; readonly productId: string; readonly images: readonly ProductImageMetadata[]; readonly signal: AbortSignal }
export interface ControlledProductMedia { readonly deliveryOrigin: string; resolveThumbnails(read: ProductMediaRead): Promise<readonly ControlledProductMediaLink[]>; resolveOriginal(read: ProductMediaRead): Promise<ControlledProductMediaLink>; resolveAvailableThumbnails?(read: ProductMediaRead): Promise<readonly ControlledProductMediaLink[]> }
export const PRODUCT_IMAGE_UPLOAD_MAX_BYTES = 8_388_608;
export interface ControlledProductMediaDelivery { readonly actor: ActorContext; readonly productId: string; readonly imageId: string; readonly revision: string; readonly variant: "thumbnail" | "original"; readonly signal: AbortSignal }
export interface ControlledProductMediaBytes { readonly bytes: Buffer; readonly mime: ProductImageMime }
export interface ControlledProductMediaProvider extends ControlledProductMedia { deliver(input: ControlledProductMediaDelivery): Promise<ControlledProductMediaBytes> }
export interface ProductMediaUploadInput { readonly actor: ActorContext; readonly productId: string | null; readonly commandKey: string; readonly uploadKey: string; readonly declaredMime: string; readonly bytes: Uint8Array; readonly signal: AbortSignal; readonly assertWriteAdmission?: () => Promise<void> }
export interface ProductMediaUploadDto { readonly uploadId: string; readonly mime: ProductImageMime; readonly byteSize: string; readonly expiresAt: string }
export interface ProductMediaStage { stage(input: ProductMediaUploadInput): Promise<ProductMediaUploadDto> }
export interface ProductQueryDependencies { readonly authorization: ProductQueryAuthorization; readonly reader: TrustedProductSnapshotReader; readonly media: ControlledProductMedia | null }

export function invalidProductQuery(): never { throw new DomainError("INVALID_PRODUCT_QUERY", "Invalid product read parameters"); }
export const productImageId = (v: unknown): string => parseUuid(v, "productImage", invalidProductQuery);
const productId = (v: unknown): EntityId<"product"> => entityId("product", parseUuid(v, "product", invalidProductQuery));
export const parseProductQuery = (v: unknown): ProductQuery => Object.freeze({ productId: productId(plainRecord(v, ["productId"], invalidProductQuery).productId) });
export const parseProductImageQuery = (v: unknown): ProductImageQuery => { const r = plainRecord(v, ["productId", "imageId"], invalidProductQuery); return Object.freeze({ productId: productId(r.productId), imageId: productImageId(r.imageId) }); };
export const checkedProductActor = (actor: ActorContext): ActorContext => checkedActor(actor, "Invalid trusted product actor");
export function checkedProductGrant(value: ProductReadGrant, target: ProductQuery): ProductReadGrant {
  try {
    const hidden = value !== null && typeof value === "object" && Object.hasOwn(value, "hideSupplier"), hideYear = value !== null && typeof value === "object" && Object.hasOwn(value, "hideYear");
    const row = plainRecord(value, ["productId", ...(hidden ? ["hideSupplier"] : []), ...(hideYear ? ["hideYear"] : [])], invalidProductQuery);
    if ((hidden && row.hideSupplier !== true) || (hideYear && row.hideYear !== true)) invalidProductQuery();
    const granted = productId(row.productId);
    if (granted !== target.productId) throw new DomainError("FORBIDDEN", "No grant for the requested product");
    return Object.freeze({ productId: granted, ...(hidden ? { hideSupplier: true as const } : {}), ...(hideYear ? { hideYear: true as const } : {}) });
  } catch (error) { if (error instanceof DomainError && error.code === "FORBIDDEN") throw error; throw new Error("Invalid trusted product grant"); }
}
export const activeProductRead = (signal: AbortSignal): void => assertSignalActive(signal, "PRODUCT_READ_ABORTED", "Product read is no longer active");

function mediaOrigin(media: ControlledProductMedia): string {
  let o: URL; try { o = new URL(media.deliveryOrigin); } catch { throw new TypeError("Product media requires an explicit trusted HTTPS delivery origin"); }
  if (o.protocol !== "https:" || o.origin !== media.deliveryOrigin || o.username || o.password || typeof media.resolveThumbnails !== "function" || typeof media.resolveOriginal !== "function") throw new TypeError("Product media requires explicit controlled providers and a trusted HTTPS delivery origin");
  return o.origin;
}
function link(v: ControlledProductMediaLink, meta: ProductImageMetadata, variant: "thumbnail" | "original", origin: string): string {
  try {
    if (!v || v.imageId !== meta.id || v.variant !== variant || typeof v.url !== "string" || /[\s\\]/.test(v.url)) throw new Error();
    const u = new URL(v.url);
    if (u.protocol !== "https:" || u.origin !== origin || u.username || u.password || u.hash || u.href !== v.url || v.url === meta.fileRef || decodeURIComponent(u.pathname + u.search).includes(meta.fileRef)) throw new Error();
    return v.url;
  } catch { throw new Error("Invalid trusted controlled product media link"); }
}
export function createProductQueryService(deps: ProductQueryDependencies) {
  if (typeof deps?.authorization?.authorize !== "function" || typeof deps?.reader?.readBasics !== "function" || typeof deps?.reader?.readSpecifications !== "function" || typeof deps?.reader?.readImages !== "function" || typeof deps?.reader?.readImage !== "function" || !Object.hasOwn(deps, "media")) throw new TypeError("Product queries require explicit trusted authorization, snapshot reader and media availability");
  const { reader, media } = deps, origin = media === null ? null : mediaOrigin(media), authorize = deps.authorization.authorize.bind(deps.authorization);
  async function read<P extends ProductQuery, R extends { readonly productId: string } | null>(actor: ActorContext, parameters: P, intent: ProductReadIntent, signal: AbortSignal, work: (read: ProductScopedRead<P>) => Promise<R>): Promise<R> {
    const trustedActor = checkedProductActor(actor); activeProductRead(signal);
    const grant = checkedProductGrant(await authorize(trustedActor, Object.freeze(intent), signal), parameters); activeProductRead(signal);
    const res = await work(Object.freeze({ actor: trustedActor, grant, parameters, signal })); activeProductRead(signal);
    if (res !== null && res.productId !== parameters.productId) throw new Error("Mismatched trusted product response");
    return res;
  }
  return Object.freeze({
    readBasics: (actor: ActorContext, input: unknown, signal: AbortSignal) => { const p = parseProductQuery(input); return read(actor, p, { kind: "basics", parameters: p }, signal, async s => { const r = await reader.readBasics(s); return r !== null && (s.grant.hideSupplier || s.grant.hideYear) ? Object.freeze({ ...r, ...(s.grant.hideSupplier ? { supplierLabel: null } : {}), ...(s.grant.hideYear ? { yearLabel: null } : {}) }) : r; }); },
    readSpecifications: (actor: ActorContext, input: unknown, signal: AbortSignal) => { const p = parseProductQuery(input); return read(actor, p, { kind: "specifications", parameters: p }, signal, reader.readSpecifications.bind(reader)); },
    readImages: (actor: ActorContext, input: unknown, signal: AbortSignal): Promise<ProductImagesDto | null> => {
      const p = parseProductQuery(input);
      return read(actor, p, { kind: "images", parameters: p }, signal, async s => {
        const r = await reader.readImages(s); activeProductRead(signal); if (r === null) return null;
        if (r.productId !== p.productId || r.images.some(i => i.productId !== p.productId)) throw new Error("Mismatched trusted product image metadata");
        if (!r.images.length) return { productId: r.productId, images: [] };
        if (media === null || origin === null) throw new DomainError("PRODUCT_MEDIA_NOT_IMPLEMENTED", "Controlled product media storage/delivery is not implemented");
        const links = await media.resolveThumbnails({ ...s, productId: p.productId, images: r.images }); activeProductRead(signal);
        if (!Array.isArray(links) || links.length !== r.images.length || new Set(links.map(x => x.imageId)).size !== links.length) throw new Error("Invalid trusted thumbnail batch");
        const byId = new Map(links.map(x => [x.imageId, x]));
        return { productId: r.productId, images: r.images.map(img => { const resolved = byId.get(img.id); if (!resolved) throw new Error("Missing trusted thumbnail link"); return { id: img.id, label: r.productName, thumbnailUrl: link(resolved, img, "thumbnail", origin), ...(img.classification === undefined ? {} : { role: img.classification.role, colorId: img.classification.colorId }) }; }) };
      });
    },
    readImage: (actor: ActorContext, input: unknown, signal: AbortSignal): Promise<ProductImageDto> => {
      const p = parseProductImageQuery(input);
      return read(actor, p, { kind: "image", parameters: p }, signal, async s => {
        const img = await reader.readImage(s); activeProductRead(signal);
        if (img === null) throw new DomainError("PRODUCT_IMAGE_NOT_FOUND", "Product image is unavailable");
        if (img.productId !== p.productId || img.id !== p.imageId) throw new Error("Mismatched trusted product image metadata");
        if (media === null || origin === null) throw new DomainError("PRODUCT_MEDIA_NOT_IMPLEMENTED", "Controlled product media storage/delivery is not implemented");
        const resolved = await media.resolveOriginal({ ...s, productId: p.productId, images: [img] }); activeProductRead(signal);
        return { productId: p.productId, imageId: p.imageId, url: link(resolved, img, "original", origin) };
      });
    },
  });
}
export type ProductDetailsPageSize = 20 | 50 | 100;
export interface ProductDetailsPageQuery extends ProductQuery { readonly page: number; readonly pageSize: ProductDetailsPageSize }
export interface ProductBarcodeRecordQuery extends ProductDetailsPageQuery { readonly skuId?: string; readonly view?: never }
export interface ProductBarcodeSkuQuery extends ProductDetailsPageQuery { readonly view: "SKU"; readonly skuId?: never }
export type ProductBarcodeQuery = ProductBarcodeRecordQuery | ProductBarcodeSkuQuery;
export type ProductDetailsReadIntent = { readonly kind: "prices"; readonly parameters: ProductQuery } | { readonly kind: "barcodes"; readonly parameters: ProductBarcodeQuery } | { readonly kind: "stock"; readonly parameters: ProductDetailsPageQuery };
export interface ProductDetailsReadGrant { readonly kind: ProductDetailsReadIntent["kind"]; readonly productId: string; readonly hideConfidentialPrices?: true }
export interface ProductDetailsQueryAuthorization { authorize(actor: ActorContext, intent: ProductDetailsReadIntent, signal: AbortSignal): Promise<ProductDetailsReadGrant> }
export interface ProductDetailsScopedRead<P extends ProductQuery = ProductQuery> { readonly actor: ActorContext; readonly intent: ProductDetailsReadIntent; readonly grant: ProductDetailsReadGrant; readonly parameters: P; readonly signal: AbortSignal }
export interface ProductPriceDetails { readonly productId: string; readonly version: number; readonly prices: CompleteCataloguePrices }
export interface ProductBarcodeDetails { readonly id: string; readonly barcode: string; readonly skuId: string; readonly skuCode: string; readonly colorId: string; readonly fitId: string; readonly sizeId: string; readonly kind: "MAIN" | "CONFIRMED_OLD"; readonly schemeId: string | null; readonly enabled: boolean }
export type ProductDefaultScheme = { readonly state: "UNAVAILABLE"; readonly reason: "NO_PRODUCT_SCHEME_FIELD" } | { readonly state: "AVAILABLE"; readonly schemeId: string } | { readonly state: "NOT_SET" };
export interface ProductBarcodePage { readonly productId: string; readonly version: number; readonly page: number; readonly pageSize: ProductDetailsPageSize; readonly total: number; readonly items: readonly ProductBarcodeDetails[]; readonly defaultScheme: ProductDefaultScheme; readonly skuId?: string }
export type ProductBarcodeSummary = Pick<ProductBarcodeDetails, "id" | "barcode" | "kind" | "schemeId" | "enabled">;
export interface ProductBarcodeSkuRow { readonly skuId: string; readonly skuCode: string; readonly skuEnabled: boolean; readonly colorId: string; readonly colorLabel: string | null; readonly fitId: string; readonly fitLabel: string | null; readonly sizeId: string; readonly sizeLabel: string | null; readonly bindingCount: number; readonly main: ProductBarcodeSummary | null; readonly disabledMainCount: number; readonly confirmedOldCount: number; readonly firstConfirmedOld: ProductBarcodeSummary | null }
export interface ProductBarcodeSkuPage { readonly kind: "SKU_PAGE"; readonly productId: string; readonly version: number; readonly page: number; readonly pageSize: ProductDetailsPageSize; readonly totalSkus: number; readonly defaultScheme: ProductDefaultScheme; readonly items: readonly ProductBarcodeSkuRow[] }
export type ProductBarcodeQueryResult = ProductBarcodePage | ProductBarcodeSkuPage;
export interface ProductWarehouseStockItem { readonly warehouseId: string; readonly warehouseName: string; readonly skuId: string; readonly quantity: string | null; readonly state: "KNOWN" | "UNKNOWN" | "MISSING" | "UNMAPPED" | "READ_FAILED" }
export interface ProductWarehouseStockPage { readonly productId: string; readonly page: number; readonly pageSize: ProductDetailsPageSize; readonly total: number; readonly items: readonly ProductWarehouseStockItem[] }
export interface ProductStockOverviewQuery extends ProductQuery { readonly warehouseMode: "NON_ZERO" | "ALL" }
export interface ProductStockOverviewScopedRead { readonly actor: ActorContext; readonly intent: { readonly kind: "stock-overview"; readonly parameters: ProductStockOverviewQuery }; readonly grant: ProductDetailsReadGrant; readonly parameters: ProductStockOverviewQuery; readonly signal: AbortSignal }
export interface ProductStockOverviewItem { readonly warehouseId: string; readonly warehouseName: string; readonly state: "KNOWN" | "UNKNOWN"; readonly quantity: string | null; readonly unknownSkuCount: number }
export interface ProductStockOverviewResult { readonly kind: "PRODUCT_STOCK_OVERVIEW_V1"; readonly productId: string; readonly warehouseMode: "NON_ZERO" | "ALL"; readonly readReference: string; readonly coverage: "ALL_BUSINESS_WAREHOUSES" | "AUTHORIZED_SUBSET"; readonly counts: { readonly authorizedWarehouses: number; readonly nonZeroWarehouses: number; readonly zeroWarehouses: number; readonly unknownWarehouses: number; readonly returnedWarehouses: number }; readonly total: { readonly state: "KNOWN" | "UNKNOWN"; readonly quantity: string | null; readonly unknownSkuWarehouseKeys: number }; readonly items: readonly ProductStockOverviewItem[] }
export interface ProductDetailsSnapshotReader { readPrices(read: ProductDetailsScopedRead<ProductQuery>): Promise<ProductPriceDetails | null>; readBarcodes(read: ProductDetailsScopedRead<ProductBarcodeQuery>): Promise<ProductBarcodeQueryResult | null> }
export interface ProductWarehouseStockReader { readStock(read: ProductDetailsScopedRead<ProductDetailsPageQuery>): Promise<ProductWarehouseStockPage | null>; readOverview?(read: ProductStockOverviewScopedRead): Promise<ProductStockOverviewResult | null> }
export interface ProductDetailsQueryDependencies { readonly authorization: ProductDetailsQueryAuthorization; readonly reader: ProductDetailsSnapshotReader; readonly stockReader: ProductWarehouseStockReader | null }

export function invalidProductDetailsQuery(): never { throw new DomainError("INVALID_PRODUCT_DETAILS_QUERY", "Invalid product detail parameters"); }
export function parseProductDetailsPageQuery(value: unknown): ProductDetailsPageQuery {
  const row = plainRecord(value, ["productId", "page", "pageSize"], invalidProductDetailsQuery);
  const { productId } = parseProductQuery({ productId: row.productId });
  if (typeof row.page !== "number" || !Number.isSafeInteger(row.page) || row.page < 1 || (row.pageSize !== 20 && row.pageSize !== 50 && row.pageSize !== 100) || !Number.isSafeInteger((row.page - 1) * row.pageSize)) invalidProductDetailsQuery();
  return { productId, page: row.page, pageSize: row.pageSize };
}
export function parseProductBarcodeQuery(value: unknown): ProductBarcodeQuery {
  const filtered = Boolean(value && typeof value === "object" && Object.hasOwn(value, "skuId")), skuView = Boolean(value && typeof value === "object" && Object.hasOwn(value, "view"));
  if (filtered && skuView) invalidProductDetailsQuery();
  const row = plainRecord(value, ["productId", "page", "pageSize", ...(filtered ? ["skuId"] : skuView ? ["view"] : [])], invalidProductDetailsQuery);
  const p = parseProductDetailsPageQuery({ productId: row.productId, page: row.page, pageSize: row.pageSize });
  if (skuView) { if (row.view !== "SKU") invalidProductDetailsQuery(); return { ...p, view: "SKU" }; }
  return filtered ? { ...p, skuId: parseUuid(row.skuId, "sku", invalidProductDetailsQuery) } : p;
}
export function productDetailsIntent(kind: "prices", parameters: ProductQuery): ProductDetailsReadIntent;
export function productDetailsIntent(kind: "barcodes", parameters: ProductBarcodeQuery): ProductDetailsReadIntent;
export function productDetailsIntent(kind: "stock", parameters: ProductDetailsPageQuery): ProductDetailsReadIntent;
export function productDetailsIntent(kind: ProductDetailsReadIntent["kind"], parameters: ProductQuery | ProductDetailsPageQuery): ProductDetailsReadIntent {
  return kind === "prices" ? { kind, parameters } : { kind, parameters: parameters as ProductDetailsPageQuery };
}
export function parseProductStockOverviewQuery(value: unknown): ProductStockOverviewQuery {
  const row = plainRecord(value, ["productId", "warehouseMode"], invalidProductDetailsQuery);
  if (row.warehouseMode !== "NON_ZERO" && row.warehouseMode !== "ALL") invalidProductDetailsQuery();
  return { productId: parseProductQuery({ productId: row.productId }).productId, warehouseMode: row.warehouseMode };
}

export function createProductDetailsQueryService(dependencies: ProductDetailsQueryDependencies) {
  if (typeof dependencies?.authorization?.authorize !== "function" || typeof dependencies?.reader?.readPrices !== "function" || typeof dependencies.reader.readBarcodes !== "function" || !Object.hasOwn(dependencies, "stockReader") || (dependencies.stockReader !== null && typeof dependencies.stockReader?.readStock !== "function")) throw new TypeError("Product details require explicit per-tab authorization, reader and stock availability");
  const authorize = dependencies.authorization.authorize.bind(dependencies.authorization), reader = dependencies.reader, stock = dependencies.stockReader;
  async function read<P extends ProductQuery, R extends { readonly productId: string } | null>(actor: ActorContext, intent: ProductDetailsReadIntent, parameters: P, signal: AbortSignal, work: (scope: ProductDetailsScopedRead<P>) => Promise<R>): Promise<R> {
    const current = checkedProductActor(actor); activeProductRead(signal);
    const grant = await authorize(current, intent, signal); activeProductRead(signal);
    const result = await work({ actor: current, intent, parameters, grant, signal }); activeProductRead(signal);
    return result;
  }
  function readBarcodes(actor: ActorContext, input: ProductBarcodeSkuQuery, signal: AbortSignal): Promise<ProductBarcodeSkuPage | null>;
  function readBarcodes(actor: ActorContext, input: ProductBarcodeRecordQuery, signal: AbortSignal): Promise<ProductBarcodePage | null>;
  function readBarcodes(actor: ActorContext, input: unknown, signal: AbortSignal): Promise<ProductBarcodeQueryResult | null>;
  async function readBarcodes(actor: ActorContext, input: unknown, signal: AbortSignal): Promise<ProductBarcodeQueryResult | null> { const p = parseProductBarcodeQuery(input); return read(actor, productDetailsIntent("barcodes", p), p, signal, s => reader.readBarcodes(s)); }
  return {
    readPrices: (actor: ActorContext, input: unknown, signal: AbortSignal) => { const p = parseProductQuery(input); return read(actor, productDetailsIntent("prices", p), p, signal, s => reader.readPrices(s)); },
    readBarcodes,
    async readStockOverview(actor: ActorContext, input: unknown, signal: AbortSignal) {
      const p = parseProductStockOverviewQuery(input), current = checkedProductActor(actor); activeProductRead(signal);
      const grant = await authorize(current, productDetailsIntent("stock", { productId: p.productId, page: 1, pageSize: 20 }), signal); activeProductRead(signal);
      if (stock === null || typeof stock.readOverview !== "function") throw new DomainError("PRODUCT_STOCK_NOT_READY", "Controlled whole-scope stock overview is unavailable");
      const result = await stock.readOverview({ actor: current, intent: { kind: "stock-overview", parameters: p }, grant, parameters: p, signal }); activeProductRead(signal); return result;
    },
    readStock: (actor: ActorContext, input: unknown, signal: AbortSignal) => { const p = parseProductDetailsPageQuery(input); return read(actor, productDetailsIntent("stock", p), p, signal, async s => { if (stock === null) throw new DomainError("PRODUCT_STOCK_NOT_READY", "Controlled product stock reader is unavailable"); const r = await stock.readStock(s); activeProductRead(signal); return r; }); },
  };
}
export type ProductManagementPageSize = 100 | 200 | 500;
export interface ProductManagementFilter { readonly productIds: readonly string[]; readonly categoryIds: readonly string[]; readonly years: readonly string[]; readonly seasonIds: readonly string[]; readonly supplierIds: readonly string[]; readonly fitIds: readonly string[]; readonly thicknesses: readonly string[]; readonly shapeCodes: readonly string[] }
export interface ProductManagementListQuery { readonly filter: ProductManagementFilter; readonly page: number; readonly pageSize: ProductManagementPageSize }
export type ProductManagementCandidateKind = "product" | "category" | "year" | "season" | "supplier" | "fit" | "thickness" | "shape";
export interface ProductManagementCandidateQuery { readonly kind: ProductManagementCandidateKind; readonly search: string; readonly selectedIds: readonly string[]; readonly page: number; readonly pageSize: 20 }
export interface ProductManagementSelection { readonly id: string; readonly label: string }
export interface ProductManagementListItem { readonly id: string; readonly code: string; readonly name: string; readonly categoryLabel: string | null; readonly year: number | null; readonly seasonLabel: string | null; readonly supplierLabel: string | null; readonly fits: readonly ProductManagementSelection[]; readonly thickness: string | null; readonly retailPrice: string | null; readonly totalStock: string | null }
export interface ProductManagementListPage { readonly page: number; readonly pageSize: ProductManagementPageSize; readonly exactTotal: number; readonly items: readonly ProductManagementListItem[] }
export interface ProductManagementCandidate extends ProductManagementSelection { readonly code?: string; readonly name?: string; readonly parentId?: string | null; readonly parentLabel?: string; readonly depth?: 0 | 1 }
export interface ProductManagementCandidatePage { readonly page: number; readonly pageSize: 20; readonly exactTotal: number; readonly items: readonly ProductManagementCandidate[] }
export type ProductManagementReadIntent = { readonly kind: "list"; readonly parameters: ProductManagementListQuery } | { readonly kind: "candidates"; readonly parameters: ProductManagementCandidateQuery };
export type ProductManagementReadGrant = { readonly kind: "all"; readonly totalStock: "unavailable" | "all-warehouses"; readonly hideYear?: true; readonly hideSupplier?: true } | { readonly kind: "products"; readonly productIds: readonly string[]; readonly totalStock: "unavailable" | "all-warehouses"; readonly hideYear?: true; readonly hideSupplier?: true };
export interface ProductManagementQueryAuthorization { authorize(actor: ActorContext, intent: ProductManagementReadIntent, signal: AbortSignal): Promise<ProductManagementReadGrant> }
export interface ProductManagementScopedRead<P> { readonly actor: ActorContext; readonly grant: ProductManagementReadGrant; readonly parameters: P; readonly signal: AbortSignal }
export interface TrustedProductManagementSnapshotReader { readList(read: ProductManagementScopedRead<ProductManagementListQuery>): Promise<ProductManagementListPage>; readCandidates(read: ProductManagementScopedRead<ProductManagementCandidateQuery>): Promise<ProductManagementCandidatePage> }
export interface ProductManagementQueryDependencies { readonly authorization: ProductManagementQueryAuthorization; readonly reader: TrustedProductManagementSnapshotReader }

export const PRODUCT_MANAGEMENT_MAX_SELECTIONS = 200;
export function invalidProductManagementQuery(): never { throw new DomainError("INVALID_PRODUCT_MANAGEMENT_QUERY", "Invalid product management read parameters"); }
export const productManagementRecord = (v: unknown, keys: readonly string[]): Record<string, unknown> => plainRecord(v, keys, invalidProductManagementQuery);
const text = (v: unknown, max = 1000): string => { if (typeof v !== "string" || !v.trim() || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) invalidProductManagementQuery(); return v; };
const id = (kind: EntityKind, v: unknown): string => parseUuid(text(v, 36), kind, invalidProductManagementQuery);
const year = (v: unknown): string => { if (typeof v !== "string" || !/^(?:0|[1-9]\d*|-[1-9]\d*)$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) < -2147483648 || Number(v) > 2147483647) invalidProductManagementQuery(); return v; };
const vals = (v: unknown, parse: (v: unknown) => string, max = PRODUCT_MANAGEMENT_MAX_SELECTIONS): readonly string[] => { if (!Array.isArray(v) || v.length > max) invalidProductManagementQuery(); const res = v.map(parse); if (new Set(res).size !== res.length) invalidProductManagementQuery(); return Object.freeze(res); };
const page = (v: unknown): number => { if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > 1_000_000) invalidProductManagementQuery(); return v; };
const pageSize = (v: unknown): ProductManagementPageSize => { if (v !== 100 && v !== 200 && v !== 500) invalidProductManagementQuery(); return v; };
const KINDS = ["product", "category", "year", "season", "supplier", "fit", "thickness", "shape"] as const;

export function parseProductManagementListQuery(v: unknown): ProductManagementListQuery {
  const r = productManagementRecord(v, ["filter", "page", "pageSize"]), f = productManagementRecord(r.filter, ["productIds", "categoryIds", "years", "seasonIds", "supplierIds", "fitIds", "thicknesses", "shapeCodes"]);
  return Object.freeze({ page: page(r.page), pageSize: pageSize(r.pageSize), filter: Object.freeze({ productIds: vals(f.productIds, x => id("product", x)), categoryIds: vals(f.categoryIds, x => id("category", x)), years: vals(f.years, year), seasonIds: vals(f.seasonIds, x => id("season", x)), supplierIds: vals(f.supplierIds, x => id("supplier", x)), fitIds: vals(f.fitIds, x => id("fit", x)), thicknesses: vals(f.thicknesses, x => text(x, 100)), shapeCodes: vals(f.shapeCodes, x => text(x, 100)) }) });
}
export function parseProductManagementCandidateQuery(v: unknown): ProductManagementCandidateQuery {
  const r = productManagementRecord(v, ["kind", "search", "selectedIds", "page", "pageSize"]);
  if (!KINDS.includes(r.kind as ProductManagementCandidateKind) || typeof r.search !== "string" || r.search.length > 100 || /[\u0000-\u001f\u007f]/.test(r.search) || r.pageSize !== 20) invalidProductManagementQuery();
  const kind = r.kind as ProductManagementCandidateKind, selectedIds = vals(r.selectedIds, x => kind === "year" ? year(x) : kind === "thickness" || kind === "shape" ? text(x, 100) : id(kind, x));
  if (selectedIds.length && r.search !== "") invalidProductManagementQuery();
  return Object.freeze({ kind, search: r.search, selectedIds, page: page(r.page), pageSize: 20 });
}
export function checkedProductManagementGrant(v: unknown): ProductManagementReadGrant {
  try {
    if (!v || typeof v !== "object" || !("kind" in v)) throw new Error();
    const keys = v.kind === "all" ? ["kind", "totalStock"] : ["kind", "productIds", "totalStock"], hidden = Object.hasOwn(v, "hideSupplier"), hideYear = Object.hasOwn(v, "hideYear");
    const r = productManagementRecord(v, [...keys, ...(hidden ? ["hideSupplier"] : []), ...(hideYear ? ["hideYear"] : [])]);
    if ((hidden && r.hideSupplier !== true) || (hideYear && r.hideYear !== true) || (r.kind !== "all" && r.kind !== "products") || (r.totalStock !== "unavailable" && r.totalStock !== "all-warehouses")) throw new Error();
    const rest = { ...(hidden ? { hideSupplier: true as const } : {}), ...(hideYear ? { hideYear: true as const } : {}) };
    if (r.kind === "all") return Object.freeze({ kind: "all", totalStock: r.totalStock, ...rest });
    const productIds = vals(r.productIds, x => id("product", x), 10_000); if (!productIds.length) throw new Error();
    return Object.freeze({ kind: "products", productIds, totalStock: r.totalStock, ...rest });
  } catch { throw new DomainError("FORBIDDEN", "No explicit product management grant"); }
}
export const activeProductManagementRead = (signal: AbortSignal): void => { if (signal.aborted) throw new DomainError("PRODUCT_MANAGEMENT_READ_ABORTED", "Product management read is no longer active"); };

export function createProductManagementQueryService(dependencies: ProductManagementQueryDependencies) {
  if (typeof dependencies?.authorization?.authorize !== "function" || typeof dependencies?.reader?.readList !== "function" || typeof dependencies?.reader?.readCandidates !== "function") throw new TypeError("Product management reads require explicit authorization and snapshot reader");
  return {
    async readList(actor: ActorContext, input: unknown, signal: AbortSignal) {
      const parameters = parseProductManagementListQuery(input), trustedActor = checkedProductActor(actor); activeProductManagementRead(signal);
      const grant = checkedProductManagementGrant(await dependencies.authorization.authorize(trustedActor, { kind: "list", parameters }, signal)); activeProductManagementRead(signal);
      requireDomain(!grant.hideSupplier || parameters.filter.supplierIds.length === 0, "FORBIDDEN", "Supplier filters are not available to the current role");
      requireDomain(!grant.hideYear || parameters.filter.years.length === 0, "FORBIDDEN", "Product year filters are not available to the current role");
      const result = await dependencies.reader.readList({ actor: trustedActor, grant, parameters, signal }); activeProductManagementRead(signal);
      return grant.hideSupplier || grant.hideYear ? { ...result, items: result.items.map(item => ({ ...item, ...(grant.hideSupplier ? { supplierLabel: null } : {}), ...(grant.hideYear ? { year: null } : {}) })) } : result;
    },
    async readCandidates(actor: ActorContext, input: unknown, signal: AbortSignal) {
      const parameters = parseProductManagementCandidateQuery(input), trustedActor = checkedProductActor(actor); activeProductManagementRead(signal);
      const grant = checkedProductManagementGrant(await dependencies.authorization.authorize(trustedActor, { kind: "candidates", parameters }, signal)); activeProductManagementRead(signal);
      requireDomain(!grant.hideSupplier || parameters.kind !== "supplier", "FORBIDDEN", "Supplier filters are not available to the current role");
      requireDomain(!grant.hideYear || parameters.kind !== "year", "FORBIDDEN", "Product year filters are not available to the current role");
      const result = await dependencies.reader.readCandidates({ actor: trustedActor, grant, parameters, signal }); activeProductManagementRead(signal); return result;
    },
  };
}
