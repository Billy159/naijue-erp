import { runRepeatableReadSnapshot, integerValue, nullableString, stringValue, booleanValue, versionFromSql, type PgClient, type PgPool, type PgQueryResult } from './pg-core.ts';
import { activeProductRead, checkedProductActor, checkedProductGrant, parseProductImageQuery, parseProductQuery, activeProductManagementRead, checkedProductManagementGrant, parseProductManagementCandidateQuery, parseProductManagementListQuery, parseProductDetailsPageQuery, parseProductStockOverviewQuery, type ProductBasicsDto, type ProductImageMetadata, type ProductImageMetadataSet, type ProductImageMime, type ProductImageQuery, type ProductQuery, type ProductScopedRead, type ProductSelection, type ProductSpecificationsDto, type TrustedProductSnapshotReader, type ProductBarcodeDetails, type ProductBarcodePage, type ProductBarcodeQuery, type ProductBarcodeQueryResult, type ProductBarcodeRecordQuery, type ProductBarcodeSkuPage, type ProductBarcodeSkuQuery, type ProductBarcodeSummary, type ProductDefaultScheme, type ProductDetailsScopedRead, type ProductDetailsSnapshotReader, type ProductPriceDetails, type ProductManagementCandidate, type ProductManagementCandidateKind, type ProductManagementCandidatePage, type ProductManagementCandidateQuery, type ProductManagementListPage, type ProductManagementListQuery, type ProductManagementReadGrant, type ProductManagementScopedRead, type TrustedProductManagementSnapshotReader, type ProductDetailsPageQuery, type ProductStockOverviewScopedRead, type ProductWarehouseStockReader } from '../../../packages/application/src/product-read-services.ts';
import { requireDomain, entityId, quantity, type EntityKind } from '../../../packages/domain/src/index.ts';
import { checkedOrdinaryDocumentListOptions, type OrdinaryDocumentRuntime27Capability } from './document-query-readers.ts';
import { CATALOGUE_PRICE_KEYS, type CataloguePriceKey } from '../../../packages/application/src/shared-primitives.ts';
import { randomUUID } from 'node:crypto';
import { checkedInventoryActor, checkedInventoryScope, type InventoryQuery, type InventoryQueryAuthorization } from '../../../packages/application/src/inventory-services.ts';
import type { PgSalesPool, PgSalesClient } from './sales-unit-of-work.ts';

export type PgProductQueryResult = PgQueryResult;
export type PgProductQueryClient = PgClient;
export type PgProductQueryPool = PgPool;
export const PRODUCT_SEASON_LABEL_JOIN = `LEFT JOIN LATERAL (SELECT string_agg(d.name,'、' ORDER BY d.display_order,d.id) AS name FROM naijue_erp.season d WHERE d.id=ANY(p.season_ids)) se ON true`;
export const PRODUCT_READ_MAX_SKUS = 5000;
export const PRODUCT_READ_MAX_GROUP_MEMBERS = 1000;
export const PRODUCT_READ_MAX_IMAGES = 1000;
type Query = (sql: string, values?: unknown[]) => Promise<PgProductQueryResult>;
const text = (v: unknown): string => { const r = stringValue(v); requireDomain(r.trim().length > 0, "INVALID_DATABASE_VALUE", "Missing persisted product label"); return r; };
const optionalText = (v: unknown): string | null => { const r = nullableString(v); return r === null ? null : text(r); };
const retailPrice = (v: unknown): string | null => { if (v === null) return null; requireDomain(typeof v === "string" && /^(?:0|[1-9]\d{0,15})\.\d{2}$/.test(v), "INVALID_DATABASE_VALUE", "Invalid exact native retail price"); return v; };
const id = (kind: EntityKind, v: unknown): string => entityId(kind, stringValue(v));
const oneOrMissing = (rows: readonly Record<string, unknown>[]) => { requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Product target is not unique"); return rows[0] ?? null; };
const bounded = (rows: readonly unknown[], maximum: number) => requireDomain(rows.length <= maximum, "PRODUCT_READ_TOO_LARGE", "Product target exceeds technical response bound");

function metadata(row: Record<string, unknown>, productId: string, classified = false): ProductImageMetadata {
  const mime = stringValue(row.mime), bytes = stringValue(row.byte_size), target = id("product", row.product_id);
  requireDomain(["image/png", "image/jpeg", "image/webp"].includes(mime) && /^[1-9]\d*$/.test(bytes) && BigInt(bytes) <= 8388608n && target === productId, "INVALID_DATABASE_VALUE", "Invalid persisted image metadata");
  let classification: ProductImageMetadata["classification"];
  if (classified) {
    const role = row.image_role, colorId = row.color_id === null ? null : id("color", row.color_id);
    requireDomain((role === null || role === "MAIN" || role === "WHITE_BACKGROUND" || role === "HANG_TAG" || role === "DETAIL" || role === "COLOR") && (role === "COLOR") === (colorId !== null), "INVALID_DATABASE_VALUE", "Invalid persisted image role/color");
    classification = { role, colorId };
  }
  return { id: id("product", row.id), productId: target, fileRef: text(row.file_ref), mime: mime as ProductImageMime, byteSize: BigInt(bytes), displayOrder: integerValue(row.display_order), ...(classification ? { classification } : {}) };
}
const IMAGE_COLUMNS = "i.id, i.product_id, i.file_ref, i.mime, i.byte_size::text, i.display_order";

export class PostgresProductQueryReader implements TrustedProductSnapshotReader {
  private readonly pool: PgProductQueryPool;
  private readonly runtime27: OrdinaryDocumentRuntime27Capability | undefined;
  constructor(pool: PgProductQueryPool, runtime27?: OrdinaryDocumentRuntime27Capability) {
    if (typeof pool?.connect !== "function") throw new TypeError("Product query reader requires an explicit PostgreSQL pool");
    this.pool = pool; this.runtime27 = runtime27 ? checkedOrdinaryDocumentListOptions({ profile: "source-confirmed-unified-native-v1", runtime27 }).runtime27 : undefined;
  }
  private validate<P extends ProductQuery>(read: ProductScopedRead<P>, parameters: P): void {
    checkedProductActor(read.actor); checkedProductGrant(read.grant, parameters); activeProductRead(read.signal);
  }
  private snapshot<T>(signal: AbortSignal, work: (query: Query) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, {
      assertActive: () => activeProductRead(signal), label: "Product", checkAfterCommit: false,
      ...(this.runtime27 ? { beforeWork: client => this.runtime27!.assertReady(client, "ORDINARY_DOCUMENT_READ") } : {}),
    }, work);
  }
  async readBasics(read: ProductScopedRead<ProductQuery>): Promise<ProductBasicsDto | null> {
    const parameters = parseProductQuery(read.parameters); this.validate(read, parameters);
    return this.snapshot(read.signal, async query => {
      const row = oneOrMissing((await query(`SELECT p.id, p.product_code, p.name, p.year, p.system_item_code, p.retail_price::text, p.thickness, p.collar_pants_type,
        c.name AS category_name, se.name AS season_name, su.name AS supplier_name FROM naijue_erp.product p
        JOIN naijue_erp.product_category c ON c.id = p.category_id ${PRODUCT_SEASON_LABEL_JOIN}
        LEFT JOIN naijue_erp.supplier su ON su.id = p.supplier_id WHERE p.id = $1::uuid AND p.deleted_at IS NULL`, [parameters.productId])).rows);
      if (row === null) return null;
      requireDomain(id("product", row.id) === parameters.productId, "INVALID_DATABASE_VALUE", "Mismatched product target");
      return { productId: parameters.productId, code: text(row.product_code), name: text(row.name), categoryLabel: text(row.category_name),
        yearLabel: row.year === null ? null : String(integerValue(row.year)), systemCode: optionalText(row.system_item_code),
        seasonLabel: optionalText(row.season_name), supplierLabel: optionalText(row.supplier_name), retailPrice: retailPrice(row.retail_price),
        thickness: optionalText(row.thickness), collarPantsType: optionalText(row.collar_pants_type) };
    });
  }
  async readSpecifications(read: ProductScopedRead<ProductQuery>): Promise<ProductSpecificationsDto | null> {
    const parameters = parseProductQuery(read.parameters); this.validate(read, parameters);
    return this.snapshot(read.signal, async query => {
      const row = oneOrMissing((await query(`SELECT p.id, p.size_group_id, g.name AS size_group_name FROM naijue_erp.product p JOIN naijue_erp.size_group g ON g.id = p.size_group_id WHERE p.id = $1::uuid AND p.deleted_at IS NULL`, [parameters.productId])).rows);
      if (row === null) return null;
      requireDomain(id("product", row.id) === parameters.productId, "INVALID_DATABASE_VALUE", "Mismatched product target");
      const groupId = id("sizeGroup", row.size_group_id);
      const memberRows = (await query(`SELECT s.id, s.name, m.display_order FROM naijue_erp.size_group_member m JOIN naijue_erp.size s ON s.id = m.size_id WHERE m.size_group_id = $1::uuid ORDER BY m.display_order, s.id LIMIT $2`, [groupId, PRODUCT_READ_MAX_GROUP_MEMBERS + 1])).rows;
      bounded(memberRows, PRODUCT_READ_MAX_GROUP_MEMBERS);
      const sizes = memberRows.map(m => { integerValue(m.display_order); return { id: id("size", m.id), label: text(m.name) }; });
      const sizeIds = new Set(sizes.map(s => s.id)); requireDomain(sizeIds.size === sizes.length, "INVALID_DATABASE_VALUE", "Repeated group size identity");
      const skuRows = (await query(`SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id, c.name AS color_name, f.name AS fit_name, m.size_id AS member_size_id
        FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id
        LEFT JOIN naijue_erp.size_group_member m ON m.size_group_id = $2::uuid AND m.size_id = s.size_id WHERE s.product_id = $1::uuid
        ORDER BY c.code COLLATE "C", c.id, f.code COLLATE "C", f.id, m.display_order, s.size_id, s.id LIMIT $3`, [parameters.productId, groupId, PRODUCT_READ_MAX_SKUS + 1])).rows;
      bounded(skuRows, PRODUCT_READ_MAX_SKUS);
      const colors = new Map<string, ProductSelection>(), fits = new Map<string, ProductSelection>(), skuIds = new Set<string>(), coordinates = new Set<string>();
      const skus = skuRows.map(sku => {
        const skuId = id("sku", sku.id), productId = id("product", sku.product_id), colorId = id("color", sku.color_id), fitId = id("fit", sku.fit_id), sizeId = id("size", sku.size_id);
        const coordinate = JSON.stringify([productId, colorId, fitId, sizeId]);
        requireDomain(productId === parameters.productId && sku.member_size_id === sizeId && sizeIds.has(sizeId) && !skuIds.has(skuId) && !coordinates.has(coordinate), "INVALID_DATABASE_VALUE", "Invalid persisted SKU");
        skuIds.add(skuId); coordinates.add(coordinate);
        const colorName = text(sku.color_name), fitName = text(sku.fit_name);
        colors.set(colorId, { id: colorId, label: colorName }); fits.set(fitId, { id: fitId, label: fitName });
        return { id: skuId, colorId, fitId, sizeId };
      });
      return { productId: parameters.productId, sizeGroup: { id: groupId, label: text(row.size_group_name) }, colors: [...colors.values()], fits: [...fits.values()], sizes, skus };
    });
  }
  async readImages(read: ProductScopedRead<ProductQuery>): Promise<ProductImageMetadataSet | null> {
    const parameters = parseProductQuery(read.parameters); this.validate(read, parameters);
    return this.snapshot(read.signal, async query => {
      const product = oneOrMissing((await query(`SELECT p.id, p.name FROM naijue_erp.product p WHERE p.id = $1::uuid AND p.deleted_at IS NULL`, [parameters.productId])).rows);
      if (product === null) return null;
      requireDomain(id("product", product.id) === parameters.productId, "INVALID_DATABASE_VALUE", "Mismatched product target");
      const rows = (await query(`SELECT ${IMAGE_COLUMNS}, i.image_role, i.color_id FROM naijue_erp.product_image i WHERE i.product_id = $1::uuid ORDER BY i.display_order, i.id LIMIT $2`, [parameters.productId, PRODUCT_READ_MAX_IMAGES + 1])).rows;
      bounded(rows, PRODUCT_READ_MAX_IMAGES);
      const images = rows.map(row => metadata(row, parameters.productId, true));
      requireDomain(new Set(images.map(image => image.id)).size === images.length, "INVALID_DATABASE_VALUE", "Repeated image relation identity");
      return { productId: parameters.productId, productName: text(product.name), images };
    });
  }
  async readImage(read: ProductScopedRead<ProductImageQuery>): Promise<ProductImageMetadata | null> {
    const parameters = parseProductImageQuery(read.parameters); this.validate(read, parameters);
    return this.snapshot(read.signal, async query => {
      const row = oneOrMissing((await query(`SELECT ${IMAGE_COLUMNS} FROM naijue_erp.product_image i JOIN naijue_erp.product p ON p.id = i.product_id WHERE p.id = $1::uuid AND i.id = $2::uuid AND p.deleted_at IS NULL`, [parameters.productId, parameters.imageId])).rows);
      if (row === null) return null;
      const result = metadata(row, parameters.productId);
      requireDomain(result.id === parameters.imageId, "INVALID_DATABASE_VALUE", "Mismatched image target"); return result;
    });
  }
  readCurrentImage(read: ProductScopedRead<ProductImageQuery>): Promise<ProductImageMetadata | null> { return this.readImage(read); }
}
const detailCount = (v: unknown): number => { requireDomain(typeof v === "string" && /^(?:0|[1-9]\d*)$/.test(v) && BigInt(v) <= BigInt(Number.MAX_SAFE_INTEGER), "INVALID_DATABASE_VALUE", "Invalid exact barcode count"); return Number(v); };
function product(rows: readonly Record<string, unknown>[], expected: string): { productId: string; version: number } | null {
  requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Product target is not unique");
  const row = rows[0]; if (!row) return null;
  const productId = entityId("product", stringValue(row.id)); requireDomain(productId === expected, "INVALID_DATABASE_VALUE", "Mismatched product identity");
  return { productId, version: versionFromSql(row.version) };
}
const price = (v: unknown): string | null => { if (v === null) return null; requireDomain(typeof v === "string" && /^(?:0|[1-9]\d{0,15})\.\d{2}$/.test(v), "INVALID_DATABASE_VALUE", "Invalid exact stored price"); return v; };

export async function isProductImageFileRefRetained(pool: PgPool, runtime27: OrdinaryDocumentRuntime27Capability, fileRef: string, signal: AbortSignal): Promise<boolean> {
  return runRepeatableReadSnapshot(pool, { assertActive: () => activeProductRead(signal), label: "Product media retention check", checkAfterCommit: false, beforeWork: client => runtime27.assertReady(client, "ORDINARY_DOCUMENT_READ") }, async query => {
    const rows = (await query("SELECT EXISTS(SELECT 1 FROM naijue_erp.product_image WHERE file_ref = $1) AS retained", [fileRef])).rows;
    return rows[0]?.retained !== false;
  });
}

export class PostgresProductDetailsQueryReader implements ProductDetailsSnapshotReader {
  private readonly pool: PgProductQueryPool;
  private readonly runtime27: OrdinaryDocumentRuntime27Capability;
  constructor(pool: PgProductQueryPool, runtime27: OrdinaryDocumentRuntime27Capability) {
    if (typeof pool?.connect !== "function") throw new TypeError("Product details require an explicit PostgreSQL pool");
    this.pool = pool; this.runtime27 = checkedOrdinaryDocumentListOptions({ profile: "source-confirmed-unified-native-v1", runtime27 }).runtime27;
  }
  private snapshot<T>(signal: AbortSignal, work: (query: Query, client: PgProductQueryClient) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, {
      assertActive: () => activeProductRead(signal), label: "Product details", checkAfterCommit: false,
      beforeWork: client => this.runtime27.assertReady(client, "ORDINARY_DOCUMENT_READ"),
    }, work);
  }
  async readPrices(read: ProductDetailsScopedRead<ProductQuery>): Promise<ProductPriceDetails | null> {
    requireDomain(read.intent.kind === "prices", "FORBIDDEN", "Price-tab grant required");
    return this.snapshot(read.signal, async query => {
      const rows = (await query(`SELECT p.id, p.version, ${CATALOGUE_PRICE_KEYS.map(key => `p.${key}::text AS ${key}`).join(", ")} FROM naijue_erp.product p WHERE p.id = $1::uuid AND p.deleted_at IS NULL`, [read.parameters.productId])).rows;
      const target = product(rows, read.parameters.productId); if (target === null) return null;
      const prices = {} as Record<CataloguePriceKey, string | null>;
      const hideConfidential = read.grant.hideConfidentialPrices === true;
      for (const key of CATALOGUE_PRICE_KEYS) prices[key] = hideConfidential && key !== "retail_price" ? null : price(rows[0]![key]);
      return { ...target, prices };
    });
  }
  private async skuPage(query: Query, p: ProductBarcodeSkuQuery, target: { productId: string; version: number }, defaultScheme: ProductDefaultScheme): Promise<ProductBarcodeSkuPage> {
    const counts = (await query("SELECT count(*)::text AS total FROM naijue_erp.sku s WHERE s.product_id = $1::uuid", [p.productId])).rows;
    requireDomain(counts.length === 1, "INVALID_DATABASE_VALUE", "Expected one SKU total");
    const totalSkus = detailCount(counts[0]!.total);
    const rows = (await query(`SELECT s.id, s.product_id, s.sku_code, s.enabled, s.color_id, c.name AS color_label, s.fit_id, f.name AS fit_label, s.size_id, z.name AS size_label
      FROM naijue_erp.sku s LEFT JOIN naijue_erp.color c ON c.id=s.color_id LEFT JOIN naijue_erp.fit f ON f.id=s.fit_id LEFT JOIN naijue_erp.size z ON z.id=s.size_id
      WHERE s.product_id=$1::uuid ORDER BY s.sku_code COLLATE "C" NULLS LAST, s.id LIMIT $2 OFFSET $3`, [p.productId, p.pageSize, (p.page - 1) * p.pageSize])).rows;
    requireDomain(rows.length === Math.min(p.pageSize, Math.max(0, totalSkus - (p.page - 1) * p.pageSize)), "INVALID_DATABASE_VALUE", "Inconsistent SKU page");
    const skuIds = rows.map(row => { requireDomain(row.product_id === p.productId, "INVALID_DATABASE_VALUE", "SKU page contains another product"); return entityId("sku", stringValue(row.id)); });
    requireDomain(new Set(skuIds).size === skuIds.length, "INVALID_DATABASE_VALUE", "Duplicate SKU page target");
    const summaries = skuIds.length === 0 ? [] : (await query(`WITH ranked AS (
      SELECT b.*, row_number() OVER (PARTITION BY b.sku_id,b.barcode_kind ORDER BY CASE WHEN b.barcode_kind='MAIN' THEN b.enabled END DESC NULLS LAST,b.barcode COLLATE "C",b.id) AS kind_order
      FROM naijue_erp.sku_barcode b WHERE b.sku_id=ANY($1::uuid[]))
      SELECT sku_id,count(*)::text AS binding_count, (count(*) FILTER (WHERE barcode_kind='MAIN' AND enabled))::text AS enabled_main_count,
        (count(*) FILTER (WHERE barcode_kind='MAIN' AND NOT enabled))::text AS disabled_main_count, (count(*) FILTER (WHERE barcode_kind='CONFIRMED_OLD'))::text AS confirmed_old_count,
        (jsonb_agg(jsonb_build_object('id',id,'barcode',barcode,'kind',barcode_kind,'schemeId',scheme_id,'enabled',enabled)) FILTER (WHERE barcode_kind='MAIN' AND enabled AND kind_order=1))->0 AS enabled_main,
        (jsonb_agg(jsonb_build_object('id',id,'barcode',barcode,'kind',barcode_kind,'schemeId',scheme_id,'enabled',enabled)) FILTER (WHERE barcode_kind='CONFIRMED_OLD' AND kind_order=1))->0 AS first_confirmed_old
      FROM ranked GROUP BY sku_id ORDER BY sku_id`, [skuIds])).rows;
    const bySku = new Map<string, Record<string, unknown>>();
    for (const row of summaries) {
      const skuId = entityId("sku", stringValue(row.sku_id)), enabledMainCount = detailCount(row.enabled_main_count);
      requireDomain(skuIds.includes(skuId) && !bySku.has(skuId) && enabledMainCount <= 1 && (enabledMainCount === 0) === (row.enabled_main === null), "INVALID_DATABASE_VALUE", "Invalid SKU binding summary");
      bySku.set(skuId, row);
    }
    const items = rows.map((row, index) => {
      const skuId = skuIds[index]!, summary = bySku.get(skuId);
      return { skuId, skuCode: stringValue(row.sku_code), skuEnabled: booleanValue(row.enabled), colorId: entityId("color", stringValue(row.color_id)), colorLabel: nullableString(row.color_label),
        fitId: entityId("fit", stringValue(row.fit_id)), fitLabel: nullableString(row.fit_label), sizeId: entityId("size", stringValue(row.size_id)), sizeLabel: nullableString(row.size_label),
        bindingCount: summary ? detailCount(summary.binding_count) : 0, main: (summary ? summary.enabled_main : null) as ProductBarcodeSummary | null,
        disabledMainCount: summary ? detailCount(summary.disabled_main_count) : 0, confirmedOldCount: summary ? detailCount(summary.confirmed_old_count) : 0,
        firstConfirmedOld: (summary ? summary.first_confirmed_old : null) as ProductBarcodeSummary | null };
    });
    return { kind: "SKU_PAGE", ...target, page: p.page, pageSize: p.pageSize, totalSkus, defaultScheme, items };
  }
  readBarcodes(read: ProductDetailsScopedRead<ProductBarcodeRecordQuery>): Promise<ProductBarcodePage | null>;
  readBarcodes(read: ProductDetailsScopedRead<ProductBarcodeSkuQuery>): Promise<ProductBarcodeSkuPage | null>;
  readBarcodes(read: ProductDetailsScopedRead<ProductBarcodeQuery>): Promise<ProductBarcodeQueryResult | null>;
  async readBarcodes(read: ProductDetailsScopedRead<ProductBarcodeQuery>): Promise<ProductBarcodeQueryResult | null> {
    requireDomain(read.intent.kind === "barcodes", "FORBIDDEN", "Barcode-tab grant required");
    const p = read.parameters;
    return this.snapshot(read.signal, async query => {
      const targets = (await query(`SELECT p.id, p.version, p.default_barcode_scheme_id FROM naijue_erp.product p WHERE p.id = $1::uuid AND p.deleted_at IS NULL`, [p.productId])).rows;
      const target = product(targets, p.productId); if (target === null) return null;
      const defaultScheme: ProductDefaultScheme = targets[0]!.default_barcode_scheme_id === null ? { state: "NOT_SET" } : { state: "AVAILABLE", schemeId: entityId("product", stringValue(targets[0]!.default_barcode_scheme_id)) };
      if (p.view === "SKU") return this.skuPage(query, p, target, defaultScheme);
      if (p.skuId !== undefined) {
        const skus = (await query("SELECT s.id, s.product_id FROM naijue_erp.sku s WHERE s.id = $1::uuid AND s.product_id = $2::uuid", [p.skuId, p.productId])).rows;
        requireDomain(skus.length <= 1 && skus.every(s => s.id === p.skuId && s.product_id === p.productId), "INVALID_DATABASE_VALUE", "Invalid SKU target membership");
        if (skus.length === 0) return null;
      }
      const counts = (await query(`SELECT count(*)::text AS total FROM naijue_erp.sku_barcode b JOIN naijue_erp.sku s ON s.id = b.sku_id WHERE s.product_id = $1::uuid${p.skuId === undefined ? "" : " AND s.id = $2::uuid"}`, p.skuId === undefined ? [p.productId] : [p.productId, p.skuId])).rows;
      requireDomain(counts.length === 1, "INVALID_DATABASE_VALUE", "Expected one barcode count"); const total = detailCount(counts[0]!.total);
      const rows = (await query(`SELECT b.id, b.barcode, b.sku_id, b.barcode_kind, b.scheme_id, b.enabled, s.product_id, s.sku_code, s.color_id, s.fit_id, s.size_id
        FROM naijue_erp.sku_barcode b JOIN naijue_erp.sku s ON s.id = b.sku_id WHERE s.product_id = $1::uuid${p.skuId === undefined ? "" : " AND s.id = $4::uuid"}
        ORDER BY b.barcode COLLATE "C", b.id LIMIT $2 OFFSET $3`, p.skuId === undefined ? [p.productId, p.pageSize, (p.page - 1) * p.pageSize] : [p.productId, p.pageSize, (p.page - 1) * p.pageSize, p.skuId])).rows;
      requireDomain(rows.length === Math.min(p.pageSize, Math.max(0, total - (p.page - 1) * p.pageSize)), "INVALID_DATABASE_VALUE", "Inconsistent barcode page");
      const ids = new Set<string>(), rawCodes = new Set<string>();
      const items = rows.map((row): ProductBarcodeDetails => {
        const id = entityId("barcode", stringValue(row.id)), barcode = stringValue(row.barcode), skuCode = stringValue(row.sku_code), scheme = nullableString(row.scheme_id);
        requireDomain(row.product_id === p.productId && (p.skuId === undefined || row.sku_id === p.skuId) && barcode.length > 0 && skuCode.length > 0 && !ids.has(id) && !rawCodes.has(barcode) && (row.barcode_kind === "MAIN" || row.barcode_kind === "CONFIRMED_OLD"), "INVALID_DATABASE_VALUE", "Invalid retained barcode identity");
        ids.add(id); rawCodes.add(barcode);
        return { id, barcode, skuId: entityId("sku", stringValue(row.sku_id)), skuCode, colorId: entityId("color", stringValue(row.color_id)), fitId: entityId("fit", stringValue(row.fit_id)), sizeId: entityId("size", stringValue(row.size_id)), kind: row.barcode_kind, schemeId: scheme === null ? null : entityId("product", scheme), enabled: booleanValue(row.enabled) };
      });
      return { ...target, page: p.page, pageSize: p.pageSize, total, items, defaultScheme, ...(p.skuId === undefined ? {} : { skuId: p.skuId }) };
    });
  }
}
export type PgProductManagementQueryPool = PgProductQueryPool;
type Row = Record<string, unknown>;
function integrity(condition: unknown, message: string): asserts condition { requireDomain(condition, "PRODUCT_MANAGEMENT_INTEGRITY_FAILED", message); }
const one = (rows: readonly Row[]): Row => { integrity(rows.length === 1, "Expected one product management evidence row"); return rows[0]!; };
const mgmtCount = (v: unknown): number => { const t = stringValue(v); integrity(/^(?:0|[1-9]\d*)$/.test(t) && BigInt(t) <= BigInt(Number.MAX_SAFE_INTEGER), "Invalid exact product count"); return Number(t); };
const scopeValues = (g: ProductManagementReadGrant): unknown[] => [g.kind === "all", g.kind === "products" ? g.productIds : []];
const SCOPE_SQL = "WITH authorized_products AS (SELECT p.* FROM naijue_erp.product p WHERE p.deleted_at IS NULL AND ($1::boolean OR p.id = ANY($2::uuid[])))";
const MATCHED_SQL = `${SCOPE_SQL}, matched_products AS (SELECT p.* FROM authorized_products p WHERE (cardinality($3::uuid[]) = 0 OR p.id = ANY($3::uuid[])) AND (cardinality($4::uuid[]) = 0 OR p.category_id = ANY($4::uuid[]) OR EXISTS (SELECT 1 FROM naijue_erp.product_category c WHERE c.id = p.category_id AND c.parent_id = ANY($4::uuid[]))) AND (cardinality($5::integer[]) = 0 OR p.year = ANY($5::integer[])) AND (cardinality($6::uuid[]) = 0 OR p.season_ids && $6::uuid[]) AND (cardinality($7::uuid[]) = 0 OR p.supplier_id = ANY($7::uuid[])) AND (cardinality($8::uuid[]) = 0 OR EXISTS (SELECT 1 FROM naijue_erp.sku s WHERE s.product_id = p.id AND s.fit_id = ANY($8::uuid[]))) AND (cardinality($9::text[]) = 0 OR p.thickness = ANY($9::text[])) AND (cardinality($10::text[]) = 0 OR p.collar_pants_type = ANY($10::text[])))`;

export class PostgresProductManagementQueryReader implements TrustedProductManagementSnapshotReader {
  private readonly pool: PgProductManagementQueryPool; private readonly runtime27: OrdinaryDocumentRuntime27Capability | undefined;
  constructor(pool: PgProductManagementQueryPool, runtime27?: OrdinaryDocumentRuntime27Capability) {
    if (typeof pool?.connect !== "function") throw new TypeError("Product management reader requires an explicit PostgreSQL pool");
    this.pool = pool; this.runtime27 = runtime27 ? checkedOrdinaryDocumentListOptions({ profile: "source-confirmed-unified-native-v1", runtime27 }).runtime27 : undefined;
  }
  private snapshot<T>(signal: AbortSignal, work: (query: (sql: string, values?: unknown[]) => Promise<{ rows: Row[] }>) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => activeProductManagementRead(signal), label: "Product management", checkAfterQuery: true, checkAfterBegin: true, ...(this.runtime27 ? { beforeWork: client => this.runtime27!.assertReady(client, "ORDINARY_DOCUMENT_READ") } : {}) }, work);
  }
  async readList(read: ProductManagementScopedRead<ProductManagementListQuery>): Promise<ProductManagementListPage> {
    checkedProductActor(read.actor); const grant = checkedProductManagementGrant(read.grant), parameters = parseProductManagementListQuery(read.parameters);
    const f = parameters.filter, values = [...scopeValues(grant), f.productIds, f.categoryIds, f.years, f.seasonIds, f.supplierIds, f.fitIds, f.thicknesses, f.shapeCodes];
    return this.snapshot(read.signal, async query => {
      const status = one((await query(`/* product-management:count */ ${MATCHED_SQL} SELECT count(*)::text AS exact_total, EXISTS (SELECT 1 FROM matched_products p JOIN naijue_erp.product_category c ON c.id = p.category_id JOIN naijue_erp.product_category parent ON parent.id = c.parent_id WHERE parent.parent_id IS NOT NULL) AS invalid_category_tree FROM matched_products`, values)).rows);
      integrity(!booleanValue(status.invalid_category_tree), "Native categories exceed the two-level contract");
      const total = mgmtCount(status.exact_total);
      if (grant.totalStock === "all-warehouses" && !this.runtime27) await legacyPublishedStockReadiness(query, values);
      const rows = (await query(`/* product-management:page */ ${MATCHED_SQL} SELECT p.id, p.product_code, p.name, c.name AS category_name, p.year, se.name AS season_name, su.name AS supplier_name, p.thickness, p.retail_price::text FROM matched_products p JOIN naijue_erp.product_category c ON c.id = p.category_id ${PRODUCT_SEASON_LABEL_JOIN} LEFT JOIN naijue_erp.supplier su ON su.id = p.supplier_id ORDER BY p.product_code COLLATE "C", p.id LIMIT $11 OFFSET $12`, [...values, parameters.pageSize, (parameters.page - 1) * parameters.pageSize])).rows;
      integrity(rows.length <= parameters.pageSize, "Unbounded product page");
      const ids = rows.map(r => entityId("product", stringValue(r.id)));
      if (grant.totalStock === "all-warehouses" && this.runtime27 && ids.length) {
        const cov = one((await query(`/* product-management:ordinary-stock-coverage */ WITH page_products AS (SELECT p.id, p.size_group_id FROM naijue_erp.product p WHERE p.id = ANY($1::uuid[])) SELECT EXISTS (SELECT 1 FROM naijue_erp.sku s JOIN page_products p ON p.id=s.product_id WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id=p.size_group_id AND m.size_id=s.size_id)) AS invalid_size, EXISTS (SELECT 1 FROM page_products p WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id=p.size_group_id)) AS missing_sizes, EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b JOIN naijue_erp.sku s ON s.id=b.sku_id JOIN page_products p ON p.id=s.product_id WHERE b.version <= 0 OR b.last_operation_id IS NULL) AS invalid_balance`, [ids])).rows);
        integrity(!booleanValue(cov.invalid_size) && !booleanValue(cov.missing_sizes) && !booleanValue(cov.invalid_balance), "Native inventory facts are inconsistent");
      }
      const fitRows = ids.length ? (await query(`/* product-management:fits */ SELECT DISTINCT s.product_id, f.id, f.name, f.code COLLATE "C" AS code FROM naijue_erp.sku s JOIN naijue_erp.fit f ON f.id = s.fit_id WHERE s.product_id = ANY($1::uuid[]) ORDER BY s.product_id, f.code COLLATE "C", f.id LIMIT 50001`, [ids])).rows : [];
      requireDomain(fitRows.length <= 50_000, "PRODUCT_MANAGEMENT_READ_TOO_LARGE", "Product page specifications exceed response bound");
      const fits = new Map<string, { id: string; label: string }[]>();
      for (const r of fitRows) { const pid = entityId("product", stringValue(r.product_id)), fit = { id: entityId("fit", stringValue(r.id)), label: stringValue(r.name) }; const list = fits.get(pid) ?? []; list.push(fit); fits.set(pid, list); }
      const stockSql = this.runtime27
        ? `/* product-management:stock */ SELECT p.id, CASE WHEN (SELECT count(*)::numeric FROM naijue_erp.warehouse) * count(DISTINCT s.id)::numeric = count(w.id)::numeric THEN coalesce(sum(b.quantity) FILTER (WHERE w.id IS NOT NULL),0)::text ELSE NULL END AS quantity FROM naijue_erp.product p LEFT JOIN naijue_erp.sku s ON s.product_id=p.id LEFT JOIN naijue_erp.inventory_balance b ON b.sku_id=s.id LEFT JOIN naijue_erp.warehouse w ON w.id=b.warehouse_id WHERE p.id=ANY($1::uuid[]) GROUP BY p.id ORDER BY p.id`
        : `/* product-management:stock */ SELECT p.id, coalesce(sum(b.quantity), 0)::text AS quantity FROM naijue_erp.product p LEFT JOIN naijue_erp.sku s ON s.product_id = p.id LEFT JOIN naijue_erp.inventory_balance b ON b.sku_id = s.id WHERE p.id = ANY($1::uuid[]) GROUP BY p.id ORDER BY p.id`;
      const stockRows = grant.totalStock === "all-warehouses" && ids.length ? (await query(stockSql, [ids])).rows : [];
      const totals = new Map<string, string | null>();
      for (const r of stockRows) { const pid = entityId("product", stringValue(r.id)); integrity(ids.includes(pid) && !totals.has(pid), "Mismatched total stock target"); integrity(this.runtime27 !== undefined || r.quantity !== null, "Legacy stock requires complete totals"); totals.set(pid, nullableString(r.quantity)); }
      integrity(grant.totalStock !== "all-warehouses" || totals.size === ids.length, "Missing exact all-warehouse stock result");
      return { page: parameters.page, pageSize: parameters.pageSize, exactTotal: total, items: rows.map(r => {
        const pid = entityId("product", stringValue(r.id));
        return { id: pid, code: stringValue(r.product_code), name: stringValue(r.name), categoryLabel: nullableString(r.category_name), year: r.year === null ? null : integerValue(r.year), seasonLabel: nullableString(r.season_name), supplierLabel: nullableString(r.supplier_name), fits: fits.get(pid) ?? [], thickness: nullableString(r.thickness), retailPrice: nullableString(r.retail_price), totalStock: grant.totalStock === "all-warehouses" ? totals.get(pid)! : null };
      }) };
    });
  }
  async readCandidates(read: ProductManagementScopedRead<ProductManagementCandidateQuery>): Promise<ProductManagementCandidatePage> {
    checkedProductActor(read.actor); const grant = checkedProductManagementGrant(read.grant), parameters = parseProductManagementCandidateQuery(read.parameters);
    return this.snapshot(read.signal, async query => {
      const broadProduct = parameters.kind === "product" && grant.kind === "all" && parameters.search === "" && parameters.selectedIds.length === 0;
      const packet = (await query(`/* product-management:candidate-slice */ ${SCOPE_SQL}, native_candidates AS (${candidateSource(parameters.kind)}), matched_candidates AS ${broadProduct ? "NOT MATERIALIZED" : "MATERIALIZED"} (SELECT * FROM native_candidates WHERE (cardinality($3::text[]) = 0 OR id = ANY($3::text[])) AND ($4::text = '' OR strpos(lower(search_text), lower($4::text)) > 0)), slice AS (SELECT * FROM matched_candidates ORDER BY sort_text COLLATE "C", id LIMIT $5 OFFSET $6) SELECT counts.exact_total, slice.* FROM (SELECT count(*)::text AS exact_total FROM matched_candidates) counts LEFT JOIN slice ON true ORDER BY slice.sort_text COLLATE "C", slice.id`, [...scopeValues(grant), parameters.selectedIds, parameters.search, parameters.pageSize, (parameters.page - 1) * parameters.pageSize])).rows;
      integrity(packet.length >= 1 && packet.length <= parameters.pageSize, "Invalid product candidate page packet");
      const exact = packet[0]!.exact_total, total = mgmtCount(exact), empty = packet[0]!.id === null;
      const items: ProductManagementCandidate[] = (empty ? [] : packet).map(row => {
        if (parameters.kind === "category") integrity(row.parent_parent_id === null, "Native categories exceed the two-level contract");
        return { id: stringValue(row.id), label: stringValue(row.label), ...(parameters.kind === "product" ? { code: stringValue(row.code), name: stringValue(row.name) } : {}), ...(parameters.kind === "category" ? { parentId: nullableString(row.parent_id), depth: row.parent_id === null ? 0 as const : 1 as const, ...(row.parent_name === null ? {} : { parentLabel: stringValue(row.parent_name) }) } : {}) };
      });
      return { page: parameters.page, pageSize: 20, exactTotal: total, items };
    });
  }
}
const LEGACY_COMPLETE_SCOPE = "COMPLETE_SCOPE;ABSENT_IS_ZERO;ALL_FILES_VERIFIED;FINAL_DELTA_VERIFIED;NO_UNRESOLVED_EXCEPTIONS";
const LEGACY_GUARDS_SQL = `/* inventory:guards */ SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'naijue_erp.inventory_ledger'::regclass AND confrelid = 'naijue_erp.inventory_balance'::regclass AND conname = 'ledger_retains_balance' AND contype = 'f' AND convalidated AND condeferrable AND confdeltype = 'a') AND NOT EXISTS (SELECT 1 FROM (VALUES ('inventory_ledger','immutable_ledger'),('import_record','immutable_import_record'),('audit_change','immutable_audit'),('operation_receipt','immutable_receipt'),('import_batch','import_batch_transition'),('import_batch','import_batch_command_consistency'),('inventory_balance','inventory_balance_identity'),('inventory_balance','sparse_balance_final_consistency'),('inventory_ledger','cutoff_ledger_guard'),('import_record','import_record_identity'),('warehouse','warehouse_import_identity'),('sku','sku_import_identity'),('import_record','import_source_final_consistency'),('inventory_ledger','baseline_source_final_consistency'),('operation_receipt','import_operation_consistency'),('inventory_ledger','cutoff_ledger_no_truncate'),('inventory_balance','cutoff_balance_no_truncate'),('import_record','cutoff_sources_no_truncate'),('import_batch','cutoff_batch_no_truncate'),('operation_receipt','cutoff_receipts_no_truncate'),('audit_change','cutoff_audits_no_truncate'),('warehouse','cutoff_warehouse_no_truncate'),('sku','cutoff_sku_no_truncate')) AS r(t,n) WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger tg JOIN pg_catalog.pg_class c ON c.oid=tg.tgrelid JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname='naijue_erp' AND c.relname=r.t AND tg.tgname=r.n AND tg.tgenabled='O')) AND NOT EXISTS (SELECT 1 FROM (VALUES ('import_batch','import_one_published_cutoff'),('import_record','import_scope_target_once')) AS r(t,n) WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indrelid JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace JOIN pg_catalog.pg_class x ON x.oid=i.indexrelid WHERE ns.nspname='naijue_erp' AND c.relname=r.t AND x.relname=r.n AND i.indisunique AND i.indisvalid AND i.indisready)) AS integrity_guards_present`;
async function legacyPublishedStockReadiness(query: (sql: string, values?: unknown[]) => Promise<{ rows: Row[] }>, values: unknown[]): Promise<void> {
  const rows = (await query(`/* product-management:publication */ SELECT b.id, b.checkpoint, b.completed_at IS NOT NULL AS completed, EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = b.id AND r.status = 'IMPORTED' AND r.target_type = 'IMPORT_BATCH' AND r.target_id = b.id AND r.source_entity_type = 'INVENTORY_SCOPE_APPROVAL' AND r.source_key = 'FINAL_COMPLETE_SCOPE' AND r.decision_reason = $1 AND r.source_record_hash = b.source_hash AND r.source_file_ref = b.source_manifest_ref) AS final_approval FROM naijue_erp.import_batch b WHERE b.status = 'IMPORTED' AND b.inventory_mode = 'CUTOFF_STOCK_BASELINE' ORDER BY b.id LIMIT 2`, [LEGACY_COMPLETE_SCOPE])).rows;
  requireDomain(rows.length > 0, "PRODUCT_MANAGEMENT_STOCK_NOT_READY", "Complete all-warehouse inventory publication is unavailable");
  integrity(rows.length === 1, "Multiple published inventory scopes");
  const pub = rows[0]!, batchId = entityId("operation", stringValue(pub.id));
  integrity(booleanValue(pub.completed) && booleanValue(pub.final_approval), "Final complete inventory approval is unavailable");
  const cp = pub.checkpoint as Record<string, unknown> | null;
  const counts = cp && typeof cp === "object" && !Array.isArray(cp) ? cp.counts as Record<string, unknown> : null;
  const expected = cp && typeof cp === "object" && !Array.isArray(cp) ? cp.expected as Record<string, unknown> : null;
  const keys = ["WAREHOUSE", "SKU", "INVENTORY_LEDGER", "IMPORT_BATCH"] as const;
  integrity(cp && counts && expected && Object.keys(cp).length === 4 && Object.keys(counts).length === 4 && Object.keys(expected).length === 4 && integerValue(cp.sequence) > 0 && keys.every(k => integerValue(counts[k]) === integerValue(expected[k])) && integerValue(cp.cursor) === keys.reduce((s, k) => s + integerValue(counts[k]), 0), "Published inventory checkpoint is incomplete");
  integrity(booleanValue(one((await query(LEGACY_GUARDS_SQL)).rows).integrity_guards_present), "Sparse inventory guards are unavailable");
  const cov = one((await query(`/* product-management:stock-coverage */ ${MATCHED_SQL} SELECT EXISTS (SELECT 1 FROM naijue_erp.warehouse w WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = $11::uuid AND r.status = 'IMPORTED' AND r.target_type = 'WAREHOUSE' AND r.target_id = w.id)) AS uncovered_warehouse, EXISTS (SELECT 1 FROM naijue_erp.sku s JOIN matched_products p ON p.id = s.product_id WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = $11::uuid AND r.status = 'IMPORTED' AND r.target_type = 'SKU' AND r.target_id = s.id)) AS uncovered_sku, EXISTS (SELECT 1 FROM naijue_erp.sku s JOIN matched_products p ON p.id = s.product_id WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id)) AS invalid_size, EXISTS (SELECT 1 FROM matched_products p WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id)) AS missing_sizes, EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b JOIN naijue_erp.sku s ON s.id = b.sku_id JOIN matched_products p ON p.id = s.product_id WHERE b.version <= 0 OR b.last_operation_id IS NULL) AS invalid_balance`, [...values, batchId])).rows);
  requireDomain(!booleanValue(cov.uncovered_warehouse) && !booleanValue(cov.uncovered_sku), "PRODUCT_MANAGEMENT_STOCK_NOT_READY", "Requested all-warehouse stock is outside the complete published scope");
  integrity(!booleanValue(cov.invalid_size) && !booleanValue(cov.missing_sizes) && !booleanValue(cov.invalid_balance), "Native inventory facts are inconsistent");
}
function candidateSource(kind: ProductManagementCandidateKind): string {
  switch (kind) {
    case "product": return `SELECT p.id::text, p.product_code || ' ' || p.name AS label, p.product_code AS code, p.name, p.product_code || ' ' || p.name || ' ' || coalesce(p.system_item_code, '') AS search_text, p.product_code AS sort_text FROM authorized_products p`;
    case "category": return `SELECT c.id::text, c.name AS label, c.parent_id::text, parent.name AS parent_name, parent.parent_id::text AS parent_parent_id, coalesce(parent.name || ' / ', '') || c.name AS search_text, coalesce(parent.name || ' / ', '') || c.name AS sort_text FROM naijue_erp.product_category c LEFT JOIN naijue_erp.product_category parent ON parent.id = c.parent_id WHERE c.deleted_at IS NULL AND (parent.id IS NULL OR parent.deleted_at IS NULL)`;
    case "year": return `SELECT y.year::text AS id, y.year::text || '年' AS label, y.year::text AS search_text, lpad((9999 - y.year)::text, 4, '0') AS sort_text FROM (SELECT generate_series(2015, EXTRACT(YEAR FROM CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::integer + 1) AS year UNION SELECT DISTINCT p.year FROM authorized_products p WHERE p.year IS NOT NULL) y`;
    case "season": return `SELECT d.id::text, d.name AS label, d.code || ' ' || d.name AS search_text, lpad(d.display_order::text, 8, '0') || ':' || d.code AS sort_text FROM naijue_erp.season d`;
    case "supplier": return `SELECT DISTINCT d.id::text, d.name AS label, d.code || ' ' || d.name AS search_text, d.code AS sort_text FROM authorized_products p JOIN naijue_erp.supplier d ON d.id = p.supplier_id WHERE d.enabled = true`;
    case "fit": return `SELECT d.id::text, d.name AS label, d.code || ' ' || d.name AS search_text, d.code AS sort_text FROM naijue_erp.fit d WHERE d.enabled = true AND d.deleted_at IS NULL`;
    case "thickness": return `SELECT t.id, t.label, t.label AS search_text, t.sort_text FROM (VALUES ('薄款','薄款','1'), ('常规','常规','2'), ('厚款','厚款','3') UNION SELECT DISTINCT p.thickness, p.thickness, '9:' || p.thickness FROM authorized_products p WHERE p.thickness IS NOT NULL AND p.thickness NOT IN ('薄款','常规','厚款')) AS t(id, label, sort_text)`;
    case "shape": return `SELECT s.id, s.label, s.id || ' ' || s.label AS search_text, s.sort_text FROM (VALUES ('01','圆领','01'),('02','中领','02'),('03','高领','03'),('15','西装领','04'),('16','翻领','05'),('17','立领','06'),('18','立翻领','07'),('19','棒球领','08'),('20','带帽','09'),('21','交叉领','10'),('22','正常裤脚','11'),('23','裤脚偏小','12'),('24','裤脚偏大','13'),('26','大版裤','14'),('27','小脚裤','15') UNION SELECT DISTINCT p.collar_pants_type, p.collar_pants_type, '99:' || p.collar_pants_type FROM authorized_products p WHERE p.collar_pants_type IS NOT NULL AND p.collar_pants_type NOT IN ('01','02','03','15','16','17','18','19','20','21','22','23','24','26','27')) AS s(id, label, sort_text)`;
  }
}
const must = (ok: unknown, code = 'INVENTORY_INTEGRITY_FAILED') => requireDomain(ok, code, 'Product warehouse inventory unavailable');
const uint = (v: unknown): bigint => { must(typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v)); return BigInt(v as string); };
const signed = (v: unknown): bigint => { must(typeof v === 'string' && /^(0|[1-9]\d*|-[1-9]\d*)$/.test(v) && v.length <= 100); return BigInt(v as string); };
const importChunkOk = (opCol: string) => `EXISTS(SELECT 1 FROM naijue_erp.operation_receipt op WHERE op.id=${opCol} AND op.status='COMMITTED' AND op.action='IMPORT_CHUNK')`;
async function maintainedInventoryAvailable(query: PgSalesClient['query']): Promise<boolean> {
  const cat = (await query(`/* ordinary-stock:maintained-capability */ SELECT coalesce(pg_catalog.has_table_privilege(pg_catalog.to_regclass('naijue_erp.inventory_maintained_state_v1'),'SELECT') AND pg_catalog.has_table_privilege(pg_catalog.to_regclass('naijue_erp.inventory_maintained_key_v1'),'SELECT'),false) AS installed`)).rows;
  if (cat.length !== 1 || cat[0]?.installed !== true) return false;
  const state = (await query(`/* ordinary-stock:maintained-generation */ SELECT EXISTS (SELECT 1 FROM naijue_erp.inventory_maintained_state_v1 WHERE singleton AND published_batch_id=(SELECT CASE WHEN count(*)=1 THEN (array_agg(id))[1] END FROM naijue_erp.import_batch WHERE status='IMPORTED' AND inventory_mode='CUTOFF_STOCK_BASELINE' AND mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1' AND completed_at IS NOT NULL)) AS ready`)).rows;
  return state.length === 1 && state[0]?.ready === true;
}

export class Ordinary27ProductWarehouseStockReader implements ProductWarehouseStockReader {
  private readonly pool: PgSalesPool; private readonly authorization: InventoryQueryAuthorization; private readonly runtime: OrdinaryDocumentRuntime27Capability;
  constructor(pool: PgSalesPool, authorization: InventoryQueryAuthorization, runtime: OrdinaryDocumentRuntime27Capability) {
    if (typeof pool?.connect !== 'function' || typeof authorization?.authorize !== 'function' || runtime?.profile !== 'EXACT27' || runtime.contract !== 'UNIFIED_ORDINARY_RUNTIME27_V1' || typeof runtime.assertReady !== 'function') throw TypeError('Ordinary V27 pool, authorization and runtime required');
    this.pool = pool; this.authorization = authorization; this.runtime = runtime;
  }
  private async read<T>(actorInput: Parameters<InventoryQueryAuthorization['authorize']>[0], productId: string, signal: AbortSignal, work: (query: PgSalesClient['query'], warehouses: readonly { id: string; hallId: string; label: string }[], hallIds: readonly string[], skuCount: bigint, maintained: boolean) => Promise<T>): Promise<T | null> {
    const active = () => must(!signal.aborted, 'INVENTORY_READ_ABORTED'), actor = checkedInventoryActor(actorInput); entityId('product', productId);
    const request: InventoryQuery = { page: 1, pageSize: 100, filter: { productIds: [entityId('product', productId)], categoryIds: [], warehouseIds: [], supplierIds: [], fitIds: [], seasonIds: [] } };
    const scope = checkedInventoryScope(await this.authorization.authorize(actor, { kind: 'inventory', parameters: request }, signal)); active();
    return runRepeatableReadSnapshot(this.pool, { assertActive: active, label: 'Stock', checkAfterQuery: true, checkAfterBegin: true, beforeWork: c => this.runtime.assertReady(c, 'ORDINARY_DOCUMENT_READ') }, async (query, client) => {
      const products = (await query('/* ordinary-stock:product */ SELECT id FROM naijue_erp.product WHERE id=$1::uuid LIMIT 2', [productId])).rows; must(products.length <= 1);
      if (products.length === 0) { await this.runtime.assertReady(client, 'ORDINARY_DOCUMENT_READ'); return null; }
      must(products[0]!.id === productId);
      const warehouses = (await query('/* ordinary-stock:warehouses */ SELECT w.id,w.hall_id,w.name,w.enabled FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id=w.hall_id WHERE w.id=ANY($1::uuid[]) AND w.hall_id=ANY($2::uuid[]) ORDER BY array_position($1::uuid[],w.id)', [scope.warehouses.map(w => w.id), scope.hallIds])).rows;
      must(warehouses.length === scope.warehouses.length); warehouses.forEach((w, i) => { const e = scope.warehouses[i]!; must(w.id === e.id && w.hall_id === e.hallId && w.name === e.label && typeof w.enabled === 'boolean'); });
      const activeWarehouses = scope.warehouses.filter((_, i) => warehouses[i]!.enabled === true), activeHalls = [...new Set(activeWarehouses.map(w => w.hallId))];
      const counts = (await query(`/* ordinary-stock:count */ SELECT count(*)::text total,coalesce(bool_and(EXISTS(SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id=p.size_group_id AND m.size_id=s.size_id)),true) valid_sizes FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id=s.product_id WHERE s.product_id=$1::uuid`, [productId])).rows;
      must(counts.length === 1 && counts[0]!.valid_sizes === true); const count = uint(counts[0]!.total); must(count * BigInt(activeWarehouses.length) <= 1000000n, 'INVENTORY_READ_TOO_LARGE');
      const maintained = count > 0n && await maintainedInventoryAvailable(query);
      const result = await work(query, activeWarehouses, activeHalls, count, maintained); active(); await this.runtime.assertReady(client, 'ORDINARY_DOCUMENT_READ'); return result;
    });
  }
  async readStock(read: ProductDetailsScopedRead<ProductDetailsPageQuery>) {
    must(read.intent.kind === 'stock', 'FORBIDDEN'); const p = parseProductDetailsPageQuery(read.parameters), id = entityId('product', p.productId);
    return this.read(read.actor, id, read.signal, async (query, warehouses, halls, count, maintained) => {
      const total = count * BigInt(warehouses.length); must(total <= BigInt(Number.MAX_SAFE_INTEGER), 'INVENTORY_READ_TOO_LARGE');
      const rows = (await query(`/* ordinary-stock:page */ WITH page_keys AS MATERIALIZED (SELECT w.id,w.name,s.id sku_id,s.sku_code,array_position($2::uuid[],w.id) warehouse_position FROM naijue_erp.sku s CROSS JOIN naijue_erp.warehouse w WHERE s.product_id=$1::uuid AND w.id=ANY($2::uuid[]) AND w.hall_id=ANY($3::uuid[]) ORDER BY warehouse_position,s.sku_code COLLATE "C",s.id LIMIT $4 OFFSET $5::bigint) SELECT w.id warehouse_id,w.name warehouse_name,w.sku_id,${maintained ? `coalesce(k.balance_present,false) balance_present,k.quantity::text quantity,k.version,k.last_operation_id,CASE WHEN NOT coalesce(k.balance_present,false) THEN coalesce(k.proof_state,'UNKNOWN') END zero_proof_state,coalesce(k.ledger_entries,0)>0 OR (coalesce(k.balance_present,false) AND ${importChunkOk('k.last_operation_id')}) ledger_present FROM page_keys w LEFT JOIN naijue_erp.inventory_maintained_key_v1 k ON k.warehouse_id=w.id AND k.sku_id=w.sku_id` : `b.warehouse_id IS NOT NULL balance_present,b.quantity::text quantity,b.version,b.last_operation_id,CASE WHEN b.warehouse_id IS NULL THEN naijue_erp.standard_inventory_key_proof(w.id,w.sku_id)->>'state' END zero_proof_state,CASE WHEN b.warehouse_id IS NOT NULL THEN EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id=w.id AND l.sku_id=w.sku_id) OR ${importChunkOk('b.last_operation_id')} ELSE EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id=w.id AND l.sku_id=w.sku_id) END ledger_present FROM page_keys w LEFT JOIN naijue_erp.inventory_balance b ON b.warehouse_id=w.id AND b.sku_id=w.sku_id`} ORDER BY w.warehouse_position,w.sku_code COLLATE "C",w.sku_id`, [id, warehouses.map(w => w.id), halls, p.pageSize, String((p.page - 1) * p.pageSize)])).rows;
      must(rows.length === Math.min(p.pageSize, Math.max(0, Number(total) - (p.page - 1) * p.pageSize))); const seen = new Set<string>();
      const items = rows.map(r => {
        entityId('sku', r.sku_id as string); const w = warehouses.find(w => w.id === r.warehouse_id);
        must(w && r.warehouse_name === w.label && typeof r.balance_present === 'boolean' && typeof r.ledger_present === 'boolean');
        const key = `${r.warehouse_id}:${r.sku_id}`; must(!seen.has(key)); seen.add(key);
        if (r.balance_present) { must(r.ledger_present === true && typeof r.quantity === 'string' && Number.isSafeInteger(r.version) && Number(r.version) > 0); quantity(r.quantity as string); entityId('operation', r.last_operation_id as string); }
        else must(r.quantity === null && r.version === null && r.last_operation_id === null && r.ledger_present === false && ['UNKNOWN', 'EXPLICIT_ZERO'].includes(r.zero_proof_state as string));
        return { warehouseId: w!.id, warehouseName: w!.label, skuId: r.sku_id as string, quantity: r.balance_present ? r.quantity as string : r.zero_proof_state === 'EXPLICIT_ZERO' ? '0' : null, state: r.balance_present || r.zero_proof_state === 'EXPLICIT_ZERO' ? 'KNOWN' as const : 'UNKNOWN' as const };
      });
      return { productId: id, page: p.page, pageSize: p.pageSize, total: Number(total), items };
    });
  }
  async readOverview(read: ProductStockOverviewScopedRead) {
    const p = parseProductStockOverviewQuery(read.parameters), id = entityId('product', p.productId);
    return this.read(read.actor, id, read.signal, async (query, warehouses, halls, count, maintained) => {
      must(count > 0n, 'INVENTORY_NOT_READY'); const ids = warehouses.map(w => w.id);
      const coverage = (await query(maintained ? `/* ordinary-stock:coverage */ SELECT NOT EXISTS(SELECT 1 FROM naijue_erp.warehouse w WHERE NOT(w.id=ANY($1::uuid[]) AND w.hall_id=ANY($2::uuid[])) AND w.enabled) AND NOT EXISTS(SELECT 1 FROM naijue_erp.warehouse w CROSS JOIN naijue_erp.sku s LEFT JOIN naijue_erp.inventory_maintained_key_v1 k ON k.warehouse_id=w.id AND k.sku_id=s.id WHERE NOT(w.id=ANY($1::uuid[]) AND w.hall_id=ANY($2::uuid[])) AND s.product_id=$3::uuid AND NOT coalesce((k.balance_present AND (k.ledger_entries>0 OR ${importChunkOk('k.last_operation_id')}) AND k.quantity=0 AND k.version>0 AND k.last_operation_id IS NOT NULL) OR (NOT k.balance_present AND k.ledger_entries=0 AND k.quantity IS NULL AND k.version IS NULL AND k.last_operation_id IS NULL AND k.proof_state='EXPLICIT_ZERO'),false)) full_coverage` : `/* ordinary-stock:coverage */ SELECT NOT EXISTS(SELECT 1 FROM naijue_erp.warehouse w WHERE NOT(w.id=ANY($1::uuid[]) AND w.hall_id=ANY($2::uuid[])) AND w.enabled) AND NOT EXISTS(SELECT 1 FROM naijue_erp.warehouse w JOIN naijue_erp.inventory_balance b ON b.warehouse_id=w.id JOIN naijue_erp.sku s ON s.id=b.sku_id WHERE NOT(w.id=ANY($1::uuid[]) AND w.hall_id=ANY($2::uuid[])) AND s.product_id=$3::uuid AND (b.quantity<>0 OR b.quantity IS NULL OR b.version IS NULL OR b.version<=0 OR b.last_operation_id IS NULL OR NOT (EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id=w.id AND l.sku_id=s.id) OR ${importChunkOk('b.last_operation_id')}))) AND NOT EXISTS(SELECT 1 FROM naijue_erp.warehouse w CROSS JOIN naijue_erp.sku s LEFT JOIN naijue_erp.inventory_balance b ON b.warehouse_id=w.id AND b.sku_id=s.id WHERE NOT(w.id=ANY($1::uuid[]) AND w.hall_id=ANY($2::uuid[])) AND s.product_id=$3::uuid AND b.warehouse_id IS NULL AND (EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id=w.id AND l.sku_id=s.id) OR naijue_erp.standard_inventory_key_proof(w.id,s.id)->>'state' IS DISTINCT FROM 'EXPLICIT_ZERO')) full_coverage`, [ids, halls, id])).rows; must(coverage.length === 1 && typeof coverage[0]!.full_coverage === 'boolean');
      const rows = (await query(maintained ? `/* ordinary-stock:overview */ WITH product_skus AS MATERIALIZED (SELECT id FROM naijue_erp.sku WHERE product_id=$1::uuid), authorized_warehouses AS MATERIALIZED (SELECT id,name FROM naijue_erp.warehouse WHERE id=ANY($2::uuid[]) AND hall_id=ANY($3::uuid[])), facts AS (SELECT k.warehouse_id,count(*) FILTER (WHERE k.balance_present OR k.proof_state='EXPLICIT_ZERO') accounted_keys, sum(k.quantity) FILTER (WHERE k.balance_present) known_quantity, bool_or((k.balance_present AND ((k.ledger_entries=0 AND NOT ${importChunkOk('k.last_operation_id')}) OR k.quantity IS NULL OR k.version IS NULL OR k.version<=0 OR k.last_operation_id IS NULL)) OR (NOT k.balance_present AND (k.ledger_entries>0 OR k.quantity IS NOT NULL OR k.version IS NOT NULL OR k.last_operation_id IS NOT NULL OR k.proof_state='NONZERO'))) invalid FROM naijue_erp.inventory_maintained_key_v1 k JOIN product_skus s ON s.id=k.sku_id JOIN authorized_warehouses w ON w.id=k.warehouse_id GROUP BY k.warehouse_id) SELECT w.id warehouse_id,w.name warehouse_name,(SELECT count(*) FROM product_skus)::text key_count,((SELECT count(*) FROM product_skus)-coalesce(f.accounted_keys,0))::text unknown_keys,coalesce(f.known_quantity,0)::text known_quantity,coalesce(f.invalid,false) invalid FROM authorized_warehouses w LEFT JOIN facts f ON f.warehouse_id=w.id ORDER BY array_position($2::uuid[],w.id)` : `/* ordinary-stock:overview */ WITH facts AS MATERIALIZED (SELECT w.id warehouse_id,w.name warehouse_name,s.id sku_id,b.warehouse_id IS NOT NULL present,b.quantity,b.version,b.last_operation_id,CASE WHEN b.warehouse_id IS NULL THEN naijue_erp.standard_inventory_key_proof(w.id,s.id)->>'state' ELSE NULL END zero_proof_state,CASE WHEN b.warehouse_id IS NOT NULL THEN EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id=w.id AND l.sku_id=s.id) OR ${importChunkOk('b.last_operation_id')} ELSE EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id=w.id AND l.sku_id=s.id) END ledger_present FROM naijue_erp.warehouse w CROSS JOIN naijue_erp.sku s LEFT JOIN naijue_erp.inventory_balance b ON b.warehouse_id=w.id AND b.sku_id=s.id WHERE s.product_id=$1::uuid AND w.id=ANY($2::uuid[]) AND w.hall_id=ANY($3::uuid[])) SELECT warehouse_id,warehouse_name,count(*)::text key_count,count(*) FILTER(WHERE NOT present AND zero_proof_state IS DISTINCT FROM 'EXPLICIT_ZERO')::text unknown_keys,coalesce(sum(quantity),0)::text known_quantity,bool_or((present AND (NOT ledger_present OR quantity IS NULL OR version IS NULL OR version<=0 OR last_operation_id IS NULL)) OR (NOT present AND (ledger_present OR quantity IS NOT NULL OR version IS NOT NULL OR last_operation_id IS NOT NULL OR zero_proof_state IS NULL OR zero_proof_state NOT IN ('UNKNOWN','EXPLICIT_ZERO')))) invalid FROM facts GROUP BY warehouse_id,warehouse_name ORDER BY array_position($2::uuid[],warehouse_id)`, [id, ids, halls])).rows;
      must(rows.length === warehouses.length); let unknown = 0, total = 0n;
      const all = rows.map((r, i) => { const w = warehouses[i]!; must(r.warehouse_id === w.id && r.warehouse_name === w.label && r.invalid === false && uint(r.key_count) === count); const n = uint(r.unknown_keys); must(n <= count); unknown += Number(n); const v = signed(r.known_quantity); total += v; return { warehouseId: w.id, warehouseName: w.label, state: n === 0n ? 'KNOWN' as const : 'UNKNOWN' as const, quantity: n === 0n ? v.toString() : null, unknownSkuCount: Number(n) }; });
      const nonzero = all.filter(x => x.state === 'KNOWN' && x.quantity !== '0').length, missing = all.filter(x => x.state === 'UNKNOWN').length, items = p.warehouseMode === 'ALL' ? all : all.filter(x => x.state === 'UNKNOWN' || x.quantity !== '0');
      return { kind: 'PRODUCT_STOCK_OVERVIEW_V1' as const, productId: id, warehouseMode: p.warehouseMode, readReference: `product-stock:${randomUUID()}`, coverage: coverage[0]!.full_coverage ? 'ALL_BUSINESS_WAREHOUSES' as const : 'AUTHORIZED_SUBSET' as const, counts: { authorizedWarehouses: warehouses.length, nonZeroWarehouses: nonzero, zeroWarehouses: warehouses.length - nonzero - missing, unknownWarehouses: missing, returnedWarehouses: items.length }, total: { state: unknown === 0 ? 'KNOWN' as const : 'UNKNOWN' as const, quantity: unknown === 0 ? total.toString() : null, unknownSkuWarehouseKeys: unknown }, items };
    });
  }
}
