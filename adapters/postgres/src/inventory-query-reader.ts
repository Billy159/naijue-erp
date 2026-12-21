import { catalogueRetainedDeleteEnabled } from "./product-query-reader.ts";
import type { CatalogueRetainedDeleteCapability } from "./product-query-reader.ts";
import { runRepeatableReadSnapshot, type PgClient, type PgPool, type PgQueryResult } from "./pg-transactions.ts";
import { randomUUID } from "node:crypto";
import { INVENTORY_BARCODE_MAX_CHARS, INVENTORY_MATRIX_CHUNK_MAX_UNITS, INVENTORY_PRODUCT_MAX_SIZES, INVENTORY_PRODUCT_MAX_VARIANTS, INVENTORY_TEXT_MAX_CHARS, INVENTORY_TOTAL_MAX_CHARS } from "../../../packages/application/src/inventory-query-contracts.ts";
import type { InventoryCandidatePage, InventoryCandidateQuery, InventoryQuery, InventoryQueryCandidate, InventoryQueryColorFit, InventoryQueryPage, InventoryPageRows, InventoryFilterTotal, InventoryQueryProduct, InventoryReadScope, InventoryReadSnapshot, InventoryScopedRead, InventorySelection, InventoryStockCell, InventoryStockTotal, InventoryOutputFrame, TrustedInventorySnapshotReader } from "../../../packages/application/src/inventory-query-contracts.ts";
import { checkedInventoryActor } from "../../../packages/application/src/inventory-query-service.ts";
import { checkedCandidateSnapshot, checkedInventorySnapshot, checkedInventoryTotalSnapshot } from "../../../packages/application/src/inventory-query-response.ts";
import { checkedInventoryScope, parseInventoryCandidateQuery, parseInventoryQuery, record, yearValue } from "../../../packages/application/src/inventory-query-validation.ts";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { sizeGroupLabelRank, sizeGroupLabelRankSql } from "../../../packages/domain/src/size-group-order.ts";
import type { EntityKind } from "../../../packages/domain/src/values.ts";
import { booleanValue, COMPLETE_SCOPE_DECISION, decodeImportCheckpoint, entityIdFromSql as id, integerValue, quantityFromSql, stringValue, versionFromSql } from "./codec.ts";
import { GUARD_CAPABILITY } from "./inventory-publication-guards.ts";
import { productSeasonArrayEnabled, productSeasonLabelJoin, type ProductSeasonArrayCapability } from "./product-query-reader.ts";
import { checkedOrdinaryDocumentListOptions, type OrdinaryDocumentRuntime27Capability } from "./ordinary-document-list-reader.ts";

export type PgInventoryQueryResult = PgQueryResult;
export type PgInventoryQueryClient = PgClient;
export type PgInventoryQueryPool = PgPool;
export const INVENTORY_READ_MAX_PAGE_SIZES = 50_000;
export const INVENTORY_READ_MAX_PAGE_SKUS = 50_000;
export const INVENTORY_READ_MAX_PAGE_BALANCES = 250_000;
export const INVENTORY_READ_MAX_MATRIX_UNITS = INVENTORY_MATRIX_CHUNK_MAX_UNITS;
type Query = (sql: string, values?: unknown[]) => Promise<PgInventoryQueryResult>;
type Row = Record<string, unknown>;
function integrity(condition: unknown, message: string): asserts condition {
  requireDomain(condition, "INVENTORY_INTEGRITY_FAILED", message);
}
export type InventoryPageCheck = "KEY_COVERAGE" | "KEY_IDENTITY" | "STOCK_PRESENCE" | "MISSING_BALANCE_PROOF" | "MISSING_BALANCE_LEDGER" | "STORED_BALANCE_NO_LEDGER" | "STORED_BALANCE_VALUE" | "PAGE_MATRIX";
export class InventoryPageCheckError extends DomainError {
  readonly check: InventoryPageCheck;
  constructor(check: InventoryPageCheck, code: string, message: string) {
    super(code, message);
    this.check = check;
  }
}
function pageIntegrity(condition: unknown, check: InventoryPageCheck, message: string): asserts condition {
  if (!condition) throw new InventoryPageCheckError(check, "INVENTORY_INTEGRITY_FAILED", message);
}
function active(signal: AbortSignal): void {
  requireDomain(!signal.aborted, "INVENTORY_READ_ABORTED", "Inventory read no longer active");
}
function label(value: unknown): string {
  const text = stringValue(value);
  integrity(text.trim().length > 0 && text.length <= INVENTORY_TEXT_MAX_CHARS && !/[\u0000-\u001f\u007f]/.test(text), "Invalid native inventory label");
  return text;
}
function inlineMeta(value: unknown, max: number, allowEmpty: boolean): string | undefined { const t = stringValue(value); return (allowEmpty || t.length > 0) && t.length <= max && !t.includes("\u0000") ? t : undefined; }
function aggregate(value: unknown): bigint {
  const text = stringValue(value);
  integrity(/^(?:0|[1-9]\d*|-[1-9]\d*)$/.test(text) && text.length <= INVENTORY_TOTAL_MAX_CHARS, "Invalid exact inventory aggregate");
  return BigInt(text);
}
function count(value: unknown): number {
  const result = aggregate(value);
  integrity(result >= 0n && result <= BigInt(Number.MAX_SAFE_INTEGER), "Inventory count cannot be represented by the native DTO");
  return Number(result);
}
function one(result: PgInventoryQueryResult): Row { integrity(result.rows.length === 1, "Expected one native inventory evidence row"); return result.rows[0]!; }
function bounded(rows: { readonly length: number }, maximum: number): void {
  requireDomain(rows.length <= maximum, "INVENTORY_READ_TOO_LARGE", "Inventory page exceeds a technical response bound");
}
function total(value: bigint, unknownCells = 0): InventoryStockTotal { return { knownQuantity: value.toString(), completeness: unknownCells === 0 ? "complete" : "incomplete", unknownCells }; }
function checkedParameters(value: InventoryQuery): InventoryQuery {
  const input = record(value, ["filter", "page", "pageSize"]);
  const filter = record(input.filter, ["productIds", "categoryIds", "warehouseIds", "supplierIds", "fitIds", "seasonIds"], ["colorIds", "years"]);
  const selections = (value: unknown) => Array.isArray(value) ? value.map(id => ({ id, label: "native-id" })) : value;
  return parseInventoryQuery({ page: input.page, pageSize: input.pageSize, filter: {
    products: selections(filter.productIds), categories: selections(filter.categoryIds),
    warehouses: selections(filter.warehouseIds), suppliers: selections(filter.supplierIds), fits: selections(filter.fitIds), seasons: selections(filter.seasonIds),
    ...(Object.hasOwn(filter, "colorIds") ? { colors: selections(filter.colorIds) } : {}), ...(Object.hasOwn(filter, "years") ? { years: selections(filter.years) } : {})
  } });
}
function inventoryScope(scope: InventoryReadScope, parameters: InventoryQuery): InventoryReadScope {
  const checked = checkedInventoryScope(scope);
  requireDomain(parameters.filter.warehouseIds.every(id => checked.warehouses.some(warehouse => warehouse.id === id)), "FORBIDDEN", "Requested warehouse is outside authorized inventory scope");
  return parameters.filter.warehouseIds.length === 0 ? checked : checkedInventoryScope({ ...checked,
    warehouses: checked.warehouses.filter(warehouse => parameters.filter.warehouseIds.includes(warehouse.id)) });
}

async function publishedBatch(query: Query, runtime27 = false): Promise<string> {
  if (runtime27) {
    const rows = (await query(`/* inventory:publication */ SELECT id, naijue_erp.standard_business_ready() AS ready
      FROM naijue_erp.import_batch WHERE status='IMPORTED' AND inventory_mode='CUTOFF_STOCK_BASELINE'
      AND mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1' AND completed_at IS NOT NULL ORDER BY id LIMIT 2`)).rows;
    requireDomain(rows.length === 1 && rows[0]!.ready === true, "INVENTORY_NOT_READY", "One completely published standard baseline is required");
    return id("operation", rows[0]!.id);
  }
  const rows = (await query(`/* inventory:publication */ SELECT b.id, b.checkpoint, b.completed_at IS NOT NULL AS completed,
    EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = b.id AND r.status = 'IMPORTED'
      AND r.target_type = 'IMPORT_BATCH' AND r.target_id = b.id AND r.source_entity_type = 'INVENTORY_SCOPE_APPROVAL'
      AND r.source_key = 'FINAL_COMPLETE_SCOPE' AND r.decision_reason = $1 AND r.source_record_hash = b.source_hash
      AND r.source_file_ref = b.source_manifest_ref) AS final_approval
    FROM naijue_erp.import_batch b WHERE b.status = 'IMPORTED' AND b.inventory_mode = 'CUTOFF_STOCK_BASELINE' ORDER BY b.id LIMIT 2`, [COMPLETE_SCOPE_DECISION])).rows;
  requireDomain(rows.length > 0, "INVENTORY_NOT_READY", "No completely published inventory takeover is available");
  integrity(rows.length === 1, "Multiple published initial scopes are not legal");
  const row = rows[0]!; const batchId = id("operation", row.id);
  integrity(booleanValue(row.completed) && booleanValue(row.final_approval), "Published complete-scope approval is unavailable");
  const checkpoint = decodeImportCheckpoint(row.checkpoint);
  integrity(checkpoint.sequence > 0 && Object.entries(checkpoint.expected).every(([kind, expected]) => checkpoint.counts[kind as keyof typeof checkpoint.counts] === expected)
    && checkpoint.cursor === Object.values(checkpoint.counts).reduce((sum, value) => sum + value, 0), "Published checkpoint is incomplete");
  integrity(booleanValue(one(await query(GUARD_CAPABILITY)).integrity_guards_present), "Native sparse inventory guards are unavailable");
  return batchId;
}
async function verifyWarehouses(query: Query, scope: InventoryReadScope, batchId: string, runtime27 = false): Promise<InventoryReadScope> {
  const rows = (await query(`/* inventory:warehouses */ SELECT w.id, w.hall_id, w.name, w.enabled,
    ${runtime27 ? '$3::uuid IS NOT NULL' : `EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = $3::uuid AND r.status = 'IMPORTED'
      AND r.target_type = 'WAREHOUSE' AND r.target_id = w.id)`} AS published
    FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id = w.hall_id
    WHERE w.id = ANY($1::uuid[]) AND w.hall_id = ANY($2::uuid[]) ORDER BY w.id LIMIT 1001`,
  [scope.warehouses.map(row => row.id), scope.hallIds, batchId])).rows;
  integrity(rows.length === scope.warehouses.length, "Authorized warehouse/hall facts are stale or unavailable");
  const seen = new Set<string>(), enabled = new Set<string>();
  const authorizedById = new Map<string, InventoryReadScope["warehouses"][number]>(scope.warehouses.map(warehouse => [warehouse.id, warehouse] as const));
  for (const row of rows) {
    const warehouseId = id("warehouse", row.id); const nativeHallId = id("hall", row.hall_id);
    const authorized = authorizedById.get(warehouseId);
    integrity(authorized && !seen.has(warehouseId) && authorized.hallId === nativeHallId && authorized.label === label(row.name), "Authorized warehouse identity or display facts differ from native data");
    requireDomain(booleanValue(row.published), "INVENTORY_NOT_READY", "Authorized warehouse is outside the completely published scope");
    if (booleanValue(row.enabled)) enabled.add(warehouseId); seen.add(warehouseId);
  }
  const warehouses = Object.freeze(scope.warehouses.filter(w => enabled.has(w.id)));
  return Object.freeze({ hallIds: Object.freeze([...new Set(warehouses.map(w => w.hallId))]), warehouses, ...(scope.hideSupplier ? { hideSupplier: true as const } : {}), ...(scope.hideYear ? { hideYear: true as const } : {}) });
}

/** Fixed positions keep every warehouse/hall/filter/batch value parameterized across all set queries.
 * Catalogues have no hall ownership column: warehouse/hall intersection bounds the stock relation,
 * while the native product catalogue is shared. No stock-presence predicate hides zero-stock products. */
const catalog = (seasonArray: boolean, colorParam?: number, yearParam?: number) => `WITH published_scope AS (
  SELECT id FROM naijue_erp.import_batch WHERE id = $8::uuid AND status = 'IMPORTED' AND inventory_mode = 'CUTOFF_STOCK_BASELINE'
), authorized_warehouses AS (
  SELECT w.id,w.hall_id FROM naijue_erp.warehouse w WHERE w.id = ANY($1::uuid[]) AND w.hall_id = ANY($2::uuid[]) AND EXISTS (SELECT 1 FROM published_scope)
), matched_products AS (
  SELECT p.id, p.size_group_id FROM naijue_erp.product p WHERE EXISTS (SELECT 1 FROM authorized_warehouses)
    AND (cardinality($3::uuid[]) = 0 OR p.id = ANY($3::uuid[])) AND (cardinality($4::uuid[]) = 0 OR p.category_id = ANY($4::uuid[]) OR EXISTS (
      SELECT 1 FROM naijue_erp.product_category category WHERE category.id = p.category_id AND category.parent_id = ANY($4::uuid[])))
    AND (cardinality($5::uuid[]) = 0 OR p.supplier_id = ANY($5::uuid[]))
    AND (cardinality($7::uuid[]) = 0 OR ${seasonArray ? "p.season_ids && $7::uuid[]" : "p.season_id = ANY($7::uuid[])"})
    AND (cardinality($6::uuid[]) = 0 OR EXISTS (SELECT 1 FROM naijue_erp.sku sf WHERE sf.product_id = p.id AND sf.fit_id = ANY($6::uuid[])))${colorParam ? `\n    AND (cardinality($${colorParam}::uuid[]) = 0 OR EXISTS (SELECT 1 FROM naijue_erp.sku sc WHERE sc.product_id = p.id AND sc.color_id = ANY($${colorParam}::uuid[])))` : ""}${yearParam ? `\n    AND (cardinality($${yearParam}::integer[]) = 0 OR p.year = ANY($${yearParam}::integer[]))` : ""}
), filtered_skus AS (
  SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id, p.size_group_id FROM naijue_erp.sku s JOIN matched_products p ON p.id = s.product_id
    WHERE (cardinality($6::uuid[]) = 0 OR s.fit_id = ANY($6::uuid[]))${colorParam ? ` AND (cardinality($${colorParam}::uuid[]) = 0 OR s.color_id = ANY($${colorParam}::uuid[]))` : ""}
)`;
// Direct balance visibility: include every matched product that has at least one
// non-zero balance (positive, negative, or cross-fit offsetting) in authorized warehouses.
const visibleStockProducts = (colorParam?: number) => `, visible_products AS MATERIALIZED (
  SELECT s.product_id AS id, sum(b.quantity) AS product_qty
  FROM naijue_erp.inventory_balance b
  JOIN authorized_warehouses w ON w.id = b.warehouse_id
  JOIN naijue_erp.sku s ON s.id = b.sku_id
  JOIN matched_products p ON p.id = s.product_id
  WHERE b.quantity <> 0 AND (cardinality($6::uuid[]) = 0 OR s.fit_id = ANY($6::uuid[]))${colorParam ? ` AND (cardinality($${colorParam}::uuid[]) = 0 OR s.color_id = ANY($${colorParam}::uuid[]))` : ""}
  GROUP BY s.product_id
)`;
function parameters(scope: InventoryReadScope, filter: InventoryQuery["filter"], batchId: string): unknown[] {
  return [scope.warehouses.map(row => row.id), scope.hallIds, filter.productIds, filter.categoryIds, filter.supplierIds, filter.fitIds, filter.seasonIds, batchId];
}
async function verifyCandidateMembership(query: Query, values: unknown[], kind: InventoryCandidateQuery["kind"], ids: readonly string[], seasonArray: boolean, runtime27 = false): Promise<void> {
  if (ids.length === 0 || kind === "warehouse" || kind === "category" || kind === "fit" || kind === "season" || kind === "color" || kind === "year") return;
  const target = { product: "p.id = ANY($9::uuid[])",
    supplier: "native.supplier_id = ANY($9::uuid[])" }[kind];
  const candidateScope = `${catalog(seasonArray)}, candidate_products AS (
    SELECT p.id, p.size_group_id FROM matched_products p JOIN naijue_erp.product native ON native.id = p.id WHERE ${target}
  ), candidate_skus AS (
    SELECT s.id, s.product_id, s.size_id FROM naijue_erp.sku s JOIN candidate_products p ON p.id = s.product_id
  )`;
  const row = one(await query(`/* inventory:candidate-integrity */ ${candidateScope} SELECT
    EXISTS (SELECT 1 FROM candidate_products p WHERE NOT EXISTS (
      SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id)) AS missing_sizes,
    EXISTS (SELECT 1 FROM candidate_products p JOIN naijue_erp.product native ON native.id = p.id
      JOIN naijue_erp.product_category child ON child.id = native.category_id
      JOIN naijue_erp.product_category parent ON parent.id = child.parent_id WHERE parent.parent_id IS NOT NULL) AS invalid_category_tree,
    ${runtime27 ? 'false' : `EXISTS (SELECT 1 FROM candidate_skus s WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.import_record r
      WHERE r.import_batch_id = $8::uuid AND r.status = 'IMPORTED' AND r.target_type = 'SKU' AND r.target_id = s.id))`} AS uncovered_sku,
    EXISTS (SELECT 1 FROM candidate_skus s JOIN candidate_products p ON p.id = s.product_id WHERE NOT EXISTS (
      SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id)) AS invalid_sku_size`, [...values, ids]));
  requireDomain(!booleanValue(row.uncovered_sku), "INVENTORY_NOT_READY", "Returned candidate denotes SKU identities outside the published scope");
  integrity(!booleanValue(row.missing_sizes) && !booleanValue(row.invalid_category_tree) && !booleanValue(row.invalid_sku_size), "Returned native candidate catalogue relationships are inconsistent");
}

interface ProductFacts { readonly row: Row; readonly id: string; readonly groupId: string; readonly sizes: InventorySelection[]; readonly sizeIds: Set<string>; readonly skus: SkuFacts[] }
interface SkuFacts { readonly id: string; readonly color: InventorySelection; readonly fit: InventorySelection; readonly sizeId: string }
interface PageProductsOptions { readonly sizesByGroup?: ReadonlyMap<string, { readonly sizes: InventorySelection[]; readonly sizeIds: Set<string> }>; }
const ABSENT_STOCK_CELL: InventoryStockCell = Object.freeze({ state: "known", skuId: null, quantity: "0" });
const ZERO_STOCK_TOTAL: InventoryStockTotal = Object.freeze({ knownQuantity: "0", completeness: "complete", unknownCells: 0 });
function cachedSelection(cache: Map<string, InventorySelection>, kind: EntityKind, rawId: unknown, rawName: unknown): InventorySelection {
  if (typeof rawId === "string" && typeof rawName === "string") { const c = cache.get(rawId); if (c !== undefined && c.label === rawName) return c; }
  const entry = { id: id(kind, rawId), label: label(rawName) }; if (!cache.has(entry.id)) cache.set(entry.id, entry); return entry;
}
function compareUtf8(a: string, b: string): number {
  if (a === b) return 0;
  for (let i = 0; i < a.length; i++) if (a.charCodeAt(i) >= 0x80) return Buffer.compare(Buffer.from(a), Buffer.from(b));
  for (let i = 0; i < b.length; i++) if (b.charCodeAt(i) >= 0x80) return Buffer.compare(Buffer.from(a), Buffer.from(b));
  return a < b ? -1 : 1;
}
function pageProducts(productRows: readonly Row[], sizeRows: readonly Row[], skuRows: readonly Row[], balanceRows: readonly Row[], scope: InventoryReadScope, _runtime27 = false, mainBarcodes?: ReadonlyMap<string, string | undefined>, includeOutputMeta = false, options?: PageProductsOptions): InventoryQueryProduct[] {
  const products = new Map<string, ProductFacts>(), sizesByGroup = options?.sizesByGroup;
  for (const row of productRows) {
    const productId = id("product", row.id); integrity(!products.has(productId), "Repeated native product identity");
    const groupId = id("sizeGroup", row.size_group_id), groupSizes = sizesByGroup?.get(groupId);
    products.set(productId, { row, id: productId, groupId, sizes: groupSizes ? groupSizes.sizes : [], sizeIds: groupSizes ? groupSizes.sizeIds : new Set(), skus: [] });
  }
  const sizeCache = new Map<string, InventorySelection>();
  if (!sizesByGroup) for (const row of sizeRows) {
    const product = products.get(id("product", row.product_id)), sizeSel = cachedSelection(sizeCache, "size", row.size_id, row.size_name);
    integrity(product && product.groupId === id("sizeGroup", row.size_group_id) && !product.sizeIds.has(sizeSel.id), "Invalid page size-group membership");
    integerValue(row.display_order); product.sizeIds.add(sizeSel.id); product.sizes.push(sizeSel);
  }
  const colorCache = new Map<string, InventorySelection>(), fitCache = new Map<string, InventorySelection>(), skuIds = new Set<string>(), coordinates = new Set<string>();
  for (const row of skuRows) {
    const product = typeof row.product_id === "string" ? products.get(row.product_id) : products.get(id("product", row.product_id)), skuId = id("sku", row.id);
    const sizeId = typeof row.size_id === "string" && product?.sizeIds.has(row.size_id) ? row.size_id : id("size", row.size_id);
    const color = cachedSelection(colorCache, "color", row.color_id, row.color_name), fit = cachedSelection(fitCache, "fit", row.fit_id, row.fit_name);
    const coordinate = `${product?.id ?? ""}:${color.id}:${fit.id}:${sizeId}`;
    integrity(product && product.sizeIds.has(sizeId) && !skuIds.has(skuId) && !coordinates.has(coordinate), "Native SKU identity or coordinate is inconsistent");
    skuIds.add(skuId); coordinates.add(coordinate); product.skus.push({ id: skuId, color, fit, sizeId });
  }
  const warehouseIds = new Set<string>(scope.warehouses.map(warehouse => warehouse.id)), balancesBySku = new Map<string, Map<string, bigint>>(), nonZeroBySku = new Map<string, Set<string>>();
  for (const row of balanceRows) {
    const warehouseId = typeof row.warehouse_id === "string" && warehouseIds.has(row.warehouse_id) ? row.warehouse_id : id("warehouse", row.warehouse_id);
    const skuId = typeof row.sku_id === "string" && skuIds.has(row.sku_id) ? row.sku_id : id("sku", row.sku_id);
    let byWarehouse = balancesBySku.get(skuId);
    pageIntegrity(warehouseIds.has(warehouseId) && skuIds.has(skuId) && !(byWarehouse && byWarehouse.has(warehouseId)), "KEY_IDENTITY", "Page balance is outside its requested formal key");
    try {
      versionFromSql(row.version); id("operation", row.last_operation_id); const qty = quantityFromSql(row.quantity);
      if (!byWarehouse) { byWarehouse = new Map(); balancesBySku.set(skuId, byWarehouse); }
      byWarehouse.set(warehouseId, qty);
      if (qty !== 0n) { let whSet = nonZeroBySku.get(skuId); if (!whSet) { whSet = new Set(); nonZeroBySku.set(skuId, whSet); } whSet.add(warehouseId); }
    } catch (error) { if (!(error instanceof DomainError)) throw error; throw new InventoryPageCheckError("STORED_BALANCE_VALUE", error.code, error.message); }
  }
  const warehouseSelections = scope.warehouses.map(w => ({ id: w.id, label: w.label })), result: InventoryQueryProduct[] = [];
  let units = 0;
  for (const product of products.values()) {
    const sizeCount = product.sizes.length;
    integrity(sizeCount > 0, "Native product size columns are unavailable"); bounded(product.sizes, INVENTORY_PRODUCT_MAX_SIZES);
    const variants = new Map<string, { color: InventorySelection; fit: InventorySelection; skus: Map<string, string> }>(), activeWarehousesByColor = new Map<string, Set<string>>();
    for (const sku of product.skus) {
      const key = `${sku.color.id}:${sku.fit.id}`, previous = variants.get(key);
      if (previous) { integrity(previous.color.label === sku.color.label && previous.fit.label === sku.fit.label, "Native specification labels are inconsistent"); previous.skus.set(sku.sizeId, sku.id); }
      else variants.set(key, { color: sku.color, fit: sku.fit, skus: new Map([[sku.sizeId, sku.id]]) });
      const nonZeroWarehouses = nonZeroBySku.get(sku.id);
      if (nonZeroWarehouses) { let colorSet = activeWarehousesByColor.get(sku.color.id); if (!colorSet) { colorSet = new Set(); activeWarehousesByColor.set(sku.color.id, colorSet); } for (const wid of nonZeroWarehouses) colorSet.add(wid); }
    }
    bounded({ length: variants.size }, INVENTORY_PRODUCT_MAX_VARIANTS); bounded({ length: units + variants.size * (1 + sizeCount) }, INVENTORY_READ_MAX_MATRIX_UNITS);
    const productSizeSums = new Array<bigint>(sizeCount).fill(0n), colorFits: InventoryQueryColorFit[] = []; let productSum = 0n;
    for (const variant of variants.values()) {
      const activeSet = activeWarehousesByColor.get(variant.color.id), activeWarehouses = activeSet ? warehouseSelections.filter(w => activeSet.has(w.id)) : [];
      units += 1 + sizeCount + activeWarehouses.length * (1 + sizeCount); bounded({ length: units }, INVENTORY_READ_MAX_MATRIX_UNITS);
      const variantSizeSums = new Array<bigint>(sizeCount).fill(0n), variantSkuIds = new Array<string | undefined>(sizeCount), variantSkuBalances = new Array<Map<string, bigint> | undefined>(sizeCount); let variantSum = 0n;
      for (let i = 0; i < sizeCount; i++) { const sid = variant.skus.get(product.sizes[i]!.id); variantSkuIds[i] = sid; variantSkuBalances[i] = sid !== undefined ? balancesBySku.get(sid) : undefined; }
      const rows = activeWarehouses.map(warehouse => {
        const cells: Record<string, InventoryStockCell> = {}; let sum = 0n;
        for (let sizeIndex = 0; sizeIndex < sizeCount; sizeIndex++) {
          const sizeId = product.sizes[sizeIndex]!.id, skuId = variantSkuIds[sizeIndex];
          if (skuId === undefined) cells[sizeId] = ABSENT_STOCK_CELL;
          else { const exact = variantSkuBalances[sizeIndex]?.get(warehouse.id) ?? 0n; cells[sizeId] = { state: "known", skuId, quantity: exact === 0n ? "0" : exact.toString() }; if (exact !== 0n) { sum += exact; variantSizeSums[sizeIndex] = variantSizeSums[sizeIndex]! + exact; } }
        }
        variantSum += sum; return { warehouse, cells, total: sum === 0n ? ZERO_STOCK_TOTAL : total(sum, 0) };
      });
      const sizeTotals: Record<string, InventoryStockTotal> = {};
      for (let index = 0; index < sizeCount; index++) { const sum = variantSizeSums[index]!; productSizeSums[index] = productSizeSums[index]! + sum; sizeTotals[product.sizes[index]!.id] = sum === 0n ? ZERO_STOCK_TOTAL : total(sum, 0); }
      productSum += variantSum; const skus: { sizeId: string; skuId: string; mainBarcode?: string | null }[] = [];
      for (let i = 0; i < sizeCount; i++) { const skuId = variantSkuIds[i]; if (!skuId) continue; const mb = mainBarcodes?.has(skuId) ? mainBarcodes.get(skuId) : null; skus.push({ sizeId: product.sizes[i]!.id, skuId, ...(includeOutputMeta && mb !== undefined ? { mainBarcode: mb } : {}) }); }
      colorFits.push({ color: variant.color, fit: variant.fit, rows, sizeTotals, total: variantSum === 0n ? ZERO_STOCK_TOTAL : total(variantSum, 0), skus });
    }
    const productSizeTotals: Record<string, InventoryStockTotal> = {};
    for (let index = 0; index < sizeCount; index++) { const sum = productSizeSums[index]!; productSizeTotals[product.sizes[index]!.id] = sum === 0n ? ZERO_STOCK_TOTAL : total(sum, 0); }
    const sc = !includeOutputMeta ? undefined : product.row.system_item_code == null ? null : inlineMeta(product.row.system_item_code, INVENTORY_TEXT_MAX_CHARS, true);
    result.push({ id: product.id, code: label(product.row.product_code), name: label(product.row.name), categoryLabel: label(product.row.category_name), supplierLabel: scope.hideSupplier || product.row.supplier_name === null ? "" : label(product.row.supplier_name), seasonLabel: product.row.season_name === null ? "" : label(product.row.season_name), ...(includeOutputMeta ? { ...(sc !== undefined ? { systemCode: sc } : {}), retailPrice: product.row.retail_price == null ? null : stringValue(product.row.retail_price) } : {}), sizeGroup: { id: product.groupId, label: label(product.row.size_group_name) }, sizes: product.sizes, colorFits, sizeTotals: productSizeTotals, total: productSum === 0n ? ZERO_STOCK_TOTAL : total(productSum, 0) });
  }
  return result;
}

const productSelection = (seasonArray: boolean, includeOutputMeta = false) => `SELECT p.id, p.product_code, p.name, p.size_group_id, g.name AS size_group_name, c.name AS category_name,
          su.name AS supplier_name, se.name AS season_name${includeOutputMeta ? ", p.system_item_code, p.retail_price::text AS retail_price" : ""} FROM matched_products mp JOIN naijue_erp.product p ON p.id = mp.id
        JOIN naijue_erp.product_category c ON c.id = p.category_id JOIN naijue_erp.size_group g ON g.id = p.size_group_id
        LEFT JOIN naijue_erp.supplier su ON su.id = p.supplier_id ${productSeasonLabelJoin(seasonArray)}`;
export interface InventoryPageCoverage {
  readonly expected: number;
  readonly returned: number;
  readonly validUnique: number;
  readonly duplicates: number;
  readonly missing: number;
}
export type InventoryQueryProgress = InventoryPageCoverage | boolean;

function pageCoverage(warehouses: InventoryReadScope["warehouses"], skuIds: readonly string[], rows: readonly Row[]): InventoryPageCoverage {
  const requestedWarehouses = new Set<string>(warehouses.map(warehouse => warehouse.id));
  // The native SKU has a unique product, colour, fit and size tuple.
  const requestedSkus = new Set(skuIds);
  const seen = new Map<unknown, Set<unknown>>();
  const expected = requestedWarehouses.size * requestedSkus.size;
  let validUnique = 0;
  let duplicates = 0;
  for (const row of rows) {
    const warehouse = row.warehouse_id, sku = row.sku_id;
    let warehouseSkus = seen.get(warehouse);
    if (!warehouseSkus) {
      warehouseSkus = new Set();
      seen.set(warehouse, warehouseSkus);
    }
    if (warehouseSkus.has(sku)) {
      duplicates++;
      continue;
    }
    warehouseSkus.add(sku);
    if (typeof warehouse === "string" && requestedWarehouses.has(warehouse)
      && typeof sku === "string" && requestedSkus.has(sku)) validUnique++;
  }
  return { expected, returned: rows.length, validUnique, duplicates, missing: expected - validUnique };
}

async function productMatrices(query: Query, products: Row[], input: InventoryQuery, scope: InventoryReadScope, batchId: string, runtime27 = false,
  observeCoverage?: (progress: InventoryPageCoverage) => void, _useMaintainedPage = false, _batchProof = false, includeOutputMeta = false): Promise<{ matrices: InventoryQueryProduct[]; skuIds: string[]; maintained: boolean }> {
  bounded(products, input.pageSize); const pageIds = products.map(row => id("product", row.id));
  let sizes: Row[] = []; let skus: Row[] = []; let balances: Row[] = []; let skuIds: string[] = []; const maintained = false;
  const mainBarcodes = new Map<string, string | undefined>();
  if (pageIds.length) {
    sizes = (await query(`/* inventory:sizes */ SELECT p.id AS product_id, p.size_group_id, m.size_id, s.name AS size_name, m.display_order
      FROM naijue_erp.product p JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id
      JOIN naijue_erp.size s ON s.id = m.size_id WHERE p.id = ANY($1::uuid[])
      ORDER BY p.id, m.display_order, s.id LIMIT $2`, [pageIds, INVENTORY_READ_MAX_PAGE_SIZES + 1])).rows;
    bounded(sizes, INVENTORY_READ_MAX_PAGE_SIZES);
    skus = (await query(`/* inventory:skus */ SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id, c.name AS color_name, f.name AS fit_name
      FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id
      JOIN naijue_erp.product p ON p.id = s.product_id LEFT JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = s.size_id
      WHERE s.product_id = ANY($1::uuid[]) AND (cardinality($2::uuid[]) = 0 OR s.fit_id = ANY($2::uuid[]))${input.filter.colorIds?.length ? " AND s.color_id = ANY($4::uuid[])" : ""}
      ORDER BY p.id, c.code COLLATE "C", c.id, f.code COLLATE "C", f.id, m.display_order, s.size_id, s.id LIMIT $3`,
    input.filter.colorIds?.length ? [pageIds, input.filter.fitIds, INVENTORY_READ_MAX_PAGE_SKUS + 1, input.filter.colorIds] : [pageIds, input.filter.fitIds, INVENTORY_READ_MAX_PAGE_SKUS + 1])).rows;
    bounded(skus, INVENTORY_READ_MAX_PAGE_SKUS); skuIds = skus.map(row => id("sku", row.id));
    if (includeOutputMeta && skuIds.length) {
      for (const row of (await query(`/* inventory:main-barcodes */ SELECT DISTINCT ON (b.sku_id) b.sku_id, b.barcode FROM naijue_erp.sku_barcode b WHERE b.sku_id = ANY($1::uuid[]) AND b.enabled = true AND b.barcode_kind IN ('MAIN', 'CONFIRMED_OLD') ORDER BY b.sku_id, CASE WHEN b.barcode_kind = 'MAIN' THEN 0 ELSE 1 END, b.barcode COLLATE "C", b.id`, [skuIds])).rows) {
        const skuId = id("sku", row.sku_id); integrity(!mainBarcodes.has(skuId), "Duplicate enabled main barcode for one SKU"); mainBarcodes.set(skuId, inlineMeta(row.barcode, INVENTORY_BARCODE_MAX_CHARS, false));
      }
    }
    balances = (await query(`/* inventory:balances */
      SELECT b.warehouse_id, b.sku_id, b.quantity::text, b.version, b.last_operation_id
      FROM naijue_erp.inventory_balance b
      JOIN naijue_erp.warehouse w ON w.id = b.warehouse_id
      WHERE w.id = ANY($1::uuid[]) AND w.hall_id = ANY($2::uuid[])
        AND b.sku_id = ANY($3::uuid[]) AND b.quantity <> 0
      ORDER BY b.warehouse_id, b.sku_id LIMIT $4`,
    [scope.warehouses.map(warehouse => warehouse.id), scope.hallIds, skuIds, INVENTORY_READ_MAX_PAGE_BALANCES + 1])).rows;
    if (observeCoverage) observeCoverage(pageCoverage(scope.warehouses, skuIds, balances));
    bounded(balances, INVENTORY_READ_MAX_PAGE_BALANCES);
  }
  if (!pageIds.length && observeCoverage) observeCoverage(pageCoverage(scope.warehouses, skuIds, balances));
  try {
    return { matrices: pageProducts(products, sizes, skus, balances, scope, runtime27, mainBarcodes, includeOutputMeta), skuIds, maintained };
  } catch (error) {
    if (error instanceof InventoryPageCheckError || !(error instanceof DomainError)) throw error;
    throw new InventoryPageCheckError("PAGE_MATRIX", error.code, error.message);
  }
}

/** Injected native PostgreSQL protocol reader. No Pool construction, legacy projection, source-file read,
 * migration, server, import or write. Each call has one RR READ ONLY snapshot and fixed set-query count.
 * Signals stop subsequent work, not an already-running SQL query or pool acquisition; host timeouts remain required. */
export class PostgresInventoryQueryReader implements TrustedInventorySnapshotReader {
  private readonly pool: PgInventoryQueryPool;
  private readonly seasonArray: boolean;
  private readonly retainedDelete: boolean;
  private readonly runtime27: OrdinaryDocumentRuntime27Capability | undefined;
  private readonly observePageCheck: ((error: InventoryPageCheckError) => void) | undefined;
  private readonly observeProgress: ((progress: InventoryQueryProgress) => void) | undefined;
  private readonly mvccCache: import("./mvcc-domain-cache.ts").MvccDomainCache | undefined;
  constructor(pool: PgInventoryQueryPool, seasonArray: ProductSeasonArrayCapability | null = null, retainedDelete: CatalogueRetainedDeleteCapability | null = null, runtime27?: OrdinaryDocumentRuntime27Capability, observePageCheck?: (error: InventoryPageCheckError) => void, observeProgress?: (progress: InventoryQueryProgress) => void, mvccCache?: import("./mvcc-domain-cache.ts").MvccDomainCache) {
    this.observePageCheck = observePageCheck;
    this.observeProgress = observeProgress;
    this.mvccCache = mvccCache;
    if (typeof pool?.connect !== "function") throw new TypeError("Inventory query reader requires an explicit PostgreSQL pool");
    this.runtime27 = runtime27 ? checkedOrdinaryDocumentListOptions({ profile: "source-confirmed-unified-native-v1", runtime27 }).runtime27 : undefined;
    this.retainedDelete = this.runtime27 ? true : catalogueRetainedDeleteEnabled(pool, retainedDelete);
    this.pool = pool;
    this.seasonArray = this.runtime27 ? true : productSeasonArrayEnabled(pool, seasonArray);
  }
  private snapshot<T>(signal: AbortSignal, work: (query: Query) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, {
      assertActive: () => active(signal),
      label: "Inventory",
      ...(this.runtime27 ? { beforeWork: client => this.runtime27!.assertReady(client, "ORDINARY_DOCUMENT_READ") } : {}),
      onError: error => { if (error instanceof InventoryPageCheckError) this.observePageCheck?.(error); },
    }, work);
  }
  private async *streamSnapshot<T>(signal: AbortSignal, work: (query: Query) => AsyncIterable<T>): AsyncIterable<T> {
    active(signal); const client = await this.pool.connect(); let began = false, committing = false, committed = false;
    let discard: Error | undefined, failure: unknown;
    const query: Query = (sql, values = []) => { active(signal); return client.query(sql, values); };
    try {
      active(signal); await query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); began = true;
      if (this.runtime27) { await this.runtime27.assertReady(client, "ORDINARY_DOCUMENT_READ"); active(signal); }
      for await (const frame of work(query)) { active(signal); yield frame; active(signal); }
      active(signal); committing = true; await query("COMMIT"); committed = true; active(signal);
    } catch (error) {
      failure = error; if (!committed && (!began || committing)) discard = error instanceof Error ? error : new Error("Inventory output snapshot failed"); throw error;
    } finally {
      try {
        // Generator return on cancellation also leaves a transaction to close.
        if (began && !committing) try { await client.query("ROLLBACK"); }
        catch (error) { discard = error instanceof Error ? error : new Error("Inventory output rollback failed"); throw new AggregateError([...(failure === undefined ? [] : [failure]), error], "Inventory output rollback failed; client discarded"); }
      } finally { client.release(discard); }
    }
  }
  async *readInventoryOutput(read: InventoryScopedRead<InventoryQuery>): AsyncIterable<InventoryOutputFrame> {
    checkedInventoryActor(read.actor); const input = { ...checkedParameters(read.parameters), page: 1, pageSize: 100 as const }, scope = inventoryScope(read.scope, input), seasonArray = this.seasonArray;
    let completion: Extract<InventoryOutputFrame, { kind: "complete" }> | undefined; const runtime27 = !!this.runtime27;
    yield* this.streamSnapshot<InventoryOutputFrame>(read.signal, async function* (query) {
      const batchId = await publishedBatch(query, runtime27), activeScope = await verifyWarehouses(query, scope, batchId, runtime27);
      const values = parameters(activeScope, input.filter, batchId);
      const colorIds = input.filter.colorIds ?? [];
      const years = input.filter.years ?? [];
      const hasColor = colorIds.length > 0;
      const queryValues: unknown[] = [...values];
      const colorParam = hasColor ? queryValues.push(colorIds) : undefined;
      const yearParam = years.length > 0 ? queryValues.push(years) : undefined;
      const readReference = `inventory:${randomUUID()}`;
      const warehouseLabels = activeScope.warehouses.map(w => w.label);
      if (runtime27) {
        const productRows = (await query(`/* inventory:output-products-all */ ${catalog(seasonArray, colorParam, yearParam)}${visibleStockProducts(colorParam)}
          SELECT p.id, p.product_code, p.name, p.size_group_id, g.name AS size_group_name, c.name AS category_name, su.name AS supplier_name, se.name AS season_name, p.system_item_code, p.retail_price::text AS retail_price, pt.product_qty::text AS product_qty
          FROM visible_products pt JOIN naijue_erp.product p ON p.id = pt.id JOIN naijue_erp.product_category c ON c.id = p.category_id JOIN naijue_erp.size_group g ON g.id = p.size_group_id LEFT JOIN naijue_erp.supplier su ON su.id = p.supplier_id ${productSeasonLabelJoin(seasonArray)}
          ORDER BY ${sizeGroupLabelRankSql("g.name")}, p.product_code COLLATE "C", p.id`, queryValues)).rows;
        const exactTotal = productRows.length, productIds: string[] = new Array(exactTotal), sizeGroupIdSet = new Set<string>(); let knownQuantity = 0n;
        for (let i = 0; i < exactTotal; i++) { const r = productRows[i]!; productIds[i] = id("product", r.id); sizeGroupIdSet.add(id("sizeGroup", r.size_group_id)); knownQuantity += aggregate(r.product_qty); }
        const allMatchesTotal = total(knownQuantity, 0);
        yield { kind: "summary", readReference, exactTotalProducts: exactTotal, warehouseLabels, allMatchesTotal };
        if (exactTotal === 0) { completion = { kind: "complete", readReference, exactTotalProducts: 0, emittedProducts: 0, allMatchesTotal }; return; }
        const sizeGroupRows = (await query(`/* inventory:output-size-groups */ SELECT m.size_group_id, m.size_id, s.name AS size_name, m.display_order FROM naijue_erp.size_group_member m JOIN naijue_erp.size s ON s.id = m.size_id WHERE m.size_group_id = ANY($1::uuid[]) ORDER BY m.size_group_id, m.display_order, s.id`, [[...sizeGroupIdSet]])).rows;
        const sizesByGroup = new Map<string, { sizes: InventorySelection[]; sizeIds: Set<string> }>(), sizeCache = new Map<string, InventorySelection>();
        for (const row of sizeGroupRows) {
          const groupId = id("sizeGroup", row.size_group_id), sizeSel = cachedSelection(sizeCache, "size", row.size_id, row.size_name); integerValue(row.display_order);
          let entry = sizesByGroup.get(groupId); if (!entry) { entry = { sizes: [], sizeIds: new Set() }; sizesByGroup.set(groupId, entry); }
          integrity(!entry.sizeIds.has(sizeSel.id), "Invalid size-group membership"); entry.sizeIds.add(sizeSel.id); entry.sizes.push(sizeSel);
        }
        const activeWhIds = activeScope.warehouses.map(w => w.id);
        let countProducts = 0, sum = 0n, unknown = 0, lastGroupRank: number | null = null, lastCode: string | null = null, lastId: string | null = null;
        for (let offset = 0; offset < exactTotal; offset += 100) {
          const batchRows = productRows.slice(offset, offset + 100), batchIds = productIds.slice(offset, offset + 100);
          const skuRows = (await query(`/* inventory:output-skus */ SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id, c.name AS color_name, f.name AS fit_name, COALESCE(sb.barcode, (SELECT sb2.barcode FROM naijue_erp.sku_barcode sb2 WHERE sb2.sku_id = s.id AND sb2.enabled = true AND sb2.barcode_kind = 'CONFIRMED_OLD' ORDER BY sb2.barcode COLLATE "C", sb2.id LIMIT 1)) AS main_barcode
            FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id JOIN naijue_erp.product p ON p.id = s.product_id
            LEFT JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = s.size_id LEFT JOIN naijue_erp.sku_barcode sb ON sb.sku_id = s.id AND sb.enabled = true AND sb.barcode_kind = 'MAIN'
            WHERE s.product_id = ANY($1::uuid[]) AND (cardinality($2::uuid[]) = 0 OR s.fit_id = ANY($2::uuid[]))${hasColor ? " AND s.color_id = ANY($4::uuid[])" : ""} ORDER BY p.id, c.code COLLATE "C", c.id, f.code COLLATE "C", f.id, m.display_order, s.size_id, s.id LIMIT $3`, hasColor ? [batchIds, input.filter.fitIds, INVENTORY_READ_MAX_PAGE_SKUS + 1, colorIds] : [batchIds, input.filter.fitIds, INVENTORY_READ_MAX_PAGE_SKUS + 1])).rows;
          bounded(skuRows, INVENTORY_READ_MAX_PAGE_SKUS);
          const mainBarcodes = new Map<string, string | undefined>(), skuIds: string[] = new Array(skuRows.length);
          for (let i = 0; i < skuRows.length; i++) { const row = skuRows[i]!, skuId = id("sku", row.id); skuIds[i] = skuId; if (row.main_barcode != null) { integrity(!mainBarcodes.has(skuId), "Duplicate enabled main barcode for one SKU"); mainBarcodes.set(skuId, inlineMeta(row.main_barcode, INVENTORY_BARCODE_MAX_CHARS, false)); } }
          const balanceRows = skuIds.length === 0 ? [] : (await query(`/* inventory:output-balances */ SELECT b.warehouse_id, b.sku_id, b.quantity::text, b.version, b.last_operation_id FROM naijue_erp.inventory_balance b WHERE b.warehouse_id = ANY($1::uuid[]) AND b.sku_id = ANY($2::uuid[]) AND b.quantity <> 0 LIMIT $3`, [activeWhIds, skuIds, INVENTORY_READ_MAX_PAGE_BALANCES + 1])).rows;
          bounded(balanceRows, INVENTORY_READ_MAX_PAGE_BALANCES);
          const matrices = pageProducts(batchRows, [], skuRows, balanceRows, activeScope, true, mainBarcodes, true, { sizesByGroup });
          for (const product of matrices) {
            const currentGroupRank = sizeGroupLabelRank(product.sizeGroup.label);
            if (lastCode !== null) {
              const groupOrder = lastGroupRank! - currentGroupRank;
              const codeOrder = groupOrder === 0 ? compareUtf8(lastCode, product.code) : groupOrder;
              integrity(codeOrder < 0 || codeOrder === 0 && lastId! < product.id, "Inventory output product order did not advance");
            }
            lastGroupRank = currentGroupRank; lastCode = product.code; lastId = product.id; countProducts++; sum += BigInt(product.total.knownQuantity); unknown += product.total.unknownCells; yield { kind: "product", product };
          }
        }
        integrity(countProducts === exactTotal && sum === knownQuantity && unknown === 0, "Complete inventory output differs from full-filter summary");
        completion = { kind: "complete", readReference, exactTotalProducts: countProducts, emittedProducts: countProducts, allMatchesTotal }; return;
      }
      const summary = one(await query(`/* inventory:output-summary */ ${catalog(seasonArray, colorParam, yearParam)}${visibleStockProducts(colorParam)}
        SELECT count(*)::text AS exact_total, coalesce(sum(product_qty), 0)::text AS known_quantity FROM visible_products`, queryValues));
      const exactTotal = count(summary.exact_total);
      const status = { exactTotal, allMatchesTotal: total(aggregate(summary.known_quantity), 0) };
      yield { kind: "summary", readReference, exactTotalProducts: status.exactTotal, warehouseLabels, allMatchesTotal: status.allMatchesTotal };
      let countProducts = 0, sum = 0n, unknown = 0, lastGroupRank: number | null = null, lastCode: string | null = null, lastId: string | null = null;
      const pageSource = `${catalog(seasonArray, colorParam, yearParam)}${visibleStockProducts(colorParam)} ${productSelection(seasonArray, true)}
        JOIN visible_products visible ON visible.id=p.id ORDER BY ${sizeGroupLabelRankSql("g.name")},p.product_code COLLATE "C",p.id`;
      const cursor = status.exactTotal > 100;
      // For multi-batch output, let PostgreSQL reuse the ordered catalogue plan in
      // this transaction. The non-holdable cursor is closed by COMMIT or ROLLBACK.
      if (cursor) await query(`/* inventory:output-cursor */ DECLARE inventory_output_products NO SCROLL CURSOR FOR ${pageSource}`, queryValues);
      while (countProducts < status.exactTotal) {
        const products = (await (cursor
          ? query("/* inventory:output-products */ FETCH FORWARD 100 FROM inventory_output_products")
          : query(`/* inventory:output-products */ ${pageSource} LIMIT $${queryValues.length + 1}`, [...queryValues, 100]))).rows;
        const pageInput = { ...input, page: countProducts / 100 + 1 }, { matrices } = await productMatrices(query, products, input, activeScope, batchId, runtime27, undefined, false, false, true);
        const page = checkedInventorySnapshot({ readReference, readiness: "ready", data: { page: pageInput.page, pageSize: 100, exactTotalProducts: status.exactTotal,
          products: matrices, warehouseLabels, allMatchesTotal: status.allMatchesTotal, readReference } }, pageInput, activeScope).data;
        for (const product of page.products) {
          const currentGroupRank = sizeGroupLabelRank(product.sizeGroup.label);
          if (lastCode !== null) {
            const groupOrder = lastGroupRank! - currentGroupRank;
            const codeOrder = groupOrder === 0 ? compareUtf8(lastCode, product.code) : groupOrder;
            integrity(codeOrder < 0 || codeOrder === 0 && lastId! < product.id, "Inventory output product order did not advance");
          }
          lastGroupRank = currentGroupRank; lastCode = product.code; lastId = product.id; countProducts++; sum += BigInt(product.total.knownQuantity); unknown += product.total.unknownCells;
          yield { kind: "product", product };
        }
      }
      integrity(countProducts === status.exactTotal && sum.toString() === status.allMatchesTotal.knownQuantity && unknown === status.allMatchesTotal.unknownCells, "Complete inventory output differs from full-filter summary");
      completion = { kind: "complete", readReference, exactTotalProducts: countProducts, emittedProducts: countProducts, allMatchesTotal: status.allMatchesTotal };
    });
    // The transaction generator returns normally only after confirmed COMMIT.
    active(read.signal); integrity(completion, "Complete inventory output is unavailable"); yield completion;
  }
  async readInventory(read: InventoryScopedRead<InventoryQuery>): Promise<InventoryReadSnapshot<InventoryQueryPage>> {
    return this.inventoryPage(read, false);
  }
  async readPage(read: InventoryScopedRead<InventoryQuery>): Promise<InventoryReadSnapshot<InventoryPageRows>> {
    return this.readInventory(read);
  }
  private inventoryPage(read: InventoryScopedRead<InventoryQuery>, pageOnly: false): Promise<InventoryReadSnapshot<InventoryQueryPage>>;
  private inventoryPage(read: InventoryScopedRead<InventoryQuery>, pageOnly: true): Promise<InventoryReadSnapshot<InventoryPageRows>>;
  private async inventoryPage(read: InventoryScopedRead<InventoryQuery>, _pageOnly: boolean): Promise<InventoryReadSnapshot<InventoryQueryPage>> {
    checkedInventoryActor(read.actor); const input = checkedParameters(read.parameters); const scope = inventoryScope(read.scope, input);
    const progress = this.observeProgress;
    const observe = progress && ((sample: InventoryQueryProgress) => {
      try { progress(sample); } catch { /* Operational diagnostics must not affect the inventory read. */ }
    });
    observe?.(false);
    return this.snapshot(read.signal, async query => {
      const batchId = await publishedBatch(query, !!this.runtime27), activeScope = await verifyWarehouses(query, scope, batchId, !!this.runtime27);
      const computePage = async () => {
        const values = parameters(activeScope, input.filter, batchId), colorIds = input.filter.colorIds ?? [], years = input.filter.years ?? [];
        const pageParameters: unknown[] = [...values, input.pageSize, String((input.page - 1) * input.pageSize)];
        const colorParam = colorIds.length ? pageParameters.push(colorIds) : undefined;
        const yearParam = years.length ? pageParameters.push(years) : undefined;
        const page = one(await query(`/* inventory:products */ ${catalog(this.seasonArray, colorParam, yearParam)}${visibleStockProducts(colorParam)},
          page_products AS (${productSelection(this.seasonArray)} JOIN visible_products visible ON visible.id=p.id ORDER BY ${sizeGroupLabelRankSql("g.name")}, p.product_code COLLATE "C", p.id LIMIT $9 OFFSET $10::bigint)
          SELECT (SELECT count(*)::text FROM visible_products) AS exact_total, (SELECT coalesce(sum(product_qty), 0)::text FROM visible_products) AS known_quantity,
            coalesce(jsonb_agg(page_products ORDER BY ${sizeGroupLabelRankSql("size_group_name")}, product_code COLLATE "C", id),'[]'::jsonb) AS page_rows FROM page_products`, pageParameters));
        const exactTotalProducts = count(page.exact_total), allMatchesTotal = total(aggregate(page.known_quantity), 0);
        integrity(Array.isArray(page.page_rows), "Invalid visible inventory page");
        let recordedCoverage: InventoryPageCoverage | undefined;
        const { matrices } = await productMatrices(query, page.page_rows as Row[], input, activeScope, batchId, !!this.runtime27, cov => { recordedCoverage = cov; }, false, false);
        return { exactTotalProducts, allMatchesTotal, matrices, recordedCoverage };
      };
      const cached = this.mvccCache ? await this.mvccCache.getOrCompute(query, ["CATALOG", "INVENTORY"], "inv:page", JSON.stringify([batchId, activeScope, input]), computePage) : await computePage();
      if (cached.recordedCoverage) observe?.(cached.recordedCoverage);
      const readReference = `inventory:${randomUUID()}`;
      return checkedInventorySnapshot({ readReference, readiness: "ready", data: { page: input.page, pageSize: input.pageSize, exactTotalProducts: cached.exactTotalProducts,
        products: cached.matrices, warehouseLabels: activeScope.warehouses.map(row => row.label), allMatchesTotal: cached.allMatchesTotal, readReference } }, input, activeScope);
    });
  }
  async readTotal(read: InventoryScopedRead<InventoryQuery>): Promise<InventoryReadSnapshot<InventoryFilterTotal>> {
    checkedInventoryActor(read.actor); const input = checkedParameters(read.parameters); const scope = inventoryScope(read.scope, input);
    return this.snapshot(read.signal, async query => {
      const native = !!this.runtime27;
      const batchId = await publishedBatch(query, native), activeScope = await verifyWarehouses(query, scope, batchId, native);
      const computeTotal = async () => {
        const values = parameters(activeScope, input.filter, batchId), colorIds = input.filter.colorIds ?? [], years = input.filter.years ?? [];
        const totalValues: unknown[] = [...values];
        const colorParam = colorIds.length ? totalValues.push(colorIds) : undefined;
        const yearParam = years.length ? totalValues.push(years) : undefined;
        const row = one(await query(`/* inventory:total */ ${catalog(this.seasonArray, colorParam, yearParam)}
          SELECT coalesce(sum(b.quantity), 0)::text AS known_quantity FROM naijue_erp.inventory_balance b JOIN authorized_warehouses w ON w.id = b.warehouse_id JOIN naijue_erp.sku s ON s.id = b.sku_id JOIN matched_products p ON p.id = s.product_id
          WHERE b.quantity <> 0 AND (cardinality($6::uuid[]) = 0 OR s.fit_id = ANY($6::uuid[]))${colorParam ? ` AND s.color_id = ANY($${colorParam}::uuid[])` : ""}`, totalValues));
        return total(aggregate(row.known_quantity), 0);
      };
      const allMatchesTotal = this.mvccCache ? await this.mvccCache.getOrCompute(query, ["CATALOG", "INVENTORY"], "inv:total", JSON.stringify([batchId, activeScope, input.filter]), computeTotal) : await computeTotal();
      return checkedInventoryTotalSnapshot({ readReference: `inventory-total:${randomUUID()}`, readiness: "ready", data: { allMatchesTotal } });
    });
  }
  async readCandidates(read: InventoryScopedRead<InventoryCandidateQuery>): Promise<InventoryReadSnapshot<InventoryCandidatePage>> {
    checkedInventoryActor(read.actor); const input = parseInventoryCandidateQuery(read.parameters); const scope = checkedInventoryScope(read.scope);
    if (input.kind === "warehouse") requireDomain(input.selectedIds.every(id => scope.warehouses.some(warehouse => warehouse.id === id)), "FORBIDDEN", "Selected warehouse is outside authorized inventory scope");
    return this.snapshot(read.signal, async query => {
      const batchId = await publishedBatch(query, !!this.runtime27), activeScope = await verifyWarehouses(query, scope, batchId, !!this.runtime27);
      const computeCandidates = async () => {
        const filter: InventoryQuery["filter"] = { productIds: input.kind === "color" ? (input.productIds ?? []) : [], categoryIds: input.kind === "category" || input.kind === "warehouse" ? [] : input.categoryIds, warehouseIds: [], supplierIds: [], fitIds: [], seasonIds: [] };
        const values = parameters(activeScope, filter, batchId), source = candidateSource(input.kind, this.seasonArray, this.retainedDelete, input.includeDisabled === true); values.push(input.search);
        const pageValues = [...values, 20, String((input.page - 1) * 20)];
        let exactTotal: number, rows: Row[];
        if (this.runtime27) {
          const page = one(await query(`/* inventory:candidates-with-count */ ${catalog(this.seasonArray)}, qualified_candidates AS MATERIALIZED (SELECT r.id ${source.from} WHERE ${source.where})
            SELECT (SELECT count(*)::text FROM qualified_candidates) AS exact_total, ARRAY(SELECT to_jsonb(candidate_page) FROM (SELECT ${source.columns} ${source.from} JOIN qualified_candidates q ON q.id=r.id ORDER BY ${source.order} LIMIT $10 OFFSET $11::bigint) candidate_page) AS candidate_rows`, pageValues));
          exactTotal = count(page.exact_total);
          integrity(Array.isArray(page.candidate_rows) && page.candidate_rows.every(item => item !== null && typeof item === "object" && !Array.isArray(item)), "Invalid projected candidate rows");
          rows = page.candidate_rows as Row[];
        } else {
          exactTotal = count(one(await query(`/* inventory:candidate-count */ ${catalog(this.seasonArray)} SELECT count(*)::text AS exact_total ${source.from} WHERE ${source.where}`, [...values])).exact_total);
          rows = (await query(`/* inventory:candidates */ ${catalog(this.seasonArray)} SELECT ${source.columns} ${source.from} WHERE ${source.where}
          ORDER BY ${source.order} LIMIT $10 OFFSET $11::bigint`, pageValues)).rows;
        }
        bounded(rows, 20);
        if (input.kind === "category") for (const row of rows) integrity(booleanValue(row.category_valid), "Returned native category is outside the supported two-level hierarchy");
        const items: InventoryQueryCandidate[] = rows.map(row => ({ id: input.kind === "year" ? yearValue(row.id) : id(input.kind, row.id), label: label(row.label),
          ...(row.disabled === null ? {} : { disabled: booleanValue(row.disabled) }), ...(row.parent_label === null ? {} : { parentLabel: label(row.parent_label) }),
          ...(row.depth === undefined ? {} : { depth: integerValue(row.depth) as 0 | 1 }), ...(input.kind === "product" ? { code: label(row.code), name: label(row.name) } : {}),
          ...(input.kind === "category" ? { parentId: row.parent_id === null ? null : id("category", row.parent_id) } : {}) }));
        await verifyCandidateMembership(query, values.slice(0, 8), input.kind, items.map(item => item.id), this.seasonArray, !!this.runtime27);
        return { items, exactTotal };
      };
      const { items, exactTotal } = this.mvccCache ? await this.mvccCache.getOrCompute(query, ["CATALOG", "INVENTORY"], "inv:cand", JSON.stringify([batchId, activeScope, input]), computeCandidates) : await computeCandidates();
      return checkedCandidateSnapshot({ readReference: `inventory:${randomUUID()}`, readiness: "ready", data: { items, exactTotal, page: input.page } }, input, activeScope);
    });
  }
}
interface CandidateSource { readonly columns: string; readonly from: string; readonly where: string; readonly order: string }
function candidateSource(kind: InventoryCandidateQuery["kind"], seasonArray: boolean, retainedDelete: boolean, includeDisabled = false): CandidateSource {
  switch (kind) {
    case "warehouse": return { columns: "r.id, r.name AS label, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.warehouse r JOIN authorized_warehouses w ON w.id = r.id",
      where: "r.enabled = true AND strpos(r.name, $9::text) > 0", order: "array_position($1::uuid[], r.id), r.id" };
    case "product": return { columns: "r.id, r.product_code || ' ' || r.name AS label, r.product_code AS code, r.name, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.product r JOIN matched_products p ON p.id = r.id",
      where: `${includeDisabled ? "" : "r.enabled = true AND "}${retainedDelete ? "r.deleted_at IS NULL AND " : ""}(strpos(r.product_code, $9::text) > 0 OR strpos(r.name, $9::text) > 0 OR strpos(r.system_item_code, $9::text) > 0)`, order: 'r.product_code COLLATE "C", r.id' };
    case "category": return { columns: `r.id, r.name AS label, r.parent_id, NULL::boolean AS disabled, parent.name AS parent_label, CASE WHEN r.parent_id IS NULL THEN 0 ELSE 1 END AS depth, (r.parent_id IS NULL OR (parent.id IS NOT NULL AND parent.parent_id IS NULL${retainedDelete ? " AND parent.deleted_at IS NULL" : ""})) AS category_valid`, from: "FROM naijue_erp.product_category r LEFT JOIN naijue_erp.product_category parent ON parent.id = r.parent_id",
      where: `${retainedDelete ? "r.deleted_at IS NULL AND " : ""}EXISTS (SELECT 1 FROM authorized_warehouses) AND strpos(r.name, $9::text) > 0`, order: 'r.display_order, r.name COLLATE "C", r.id' };
    case "fit": return { columns: "r.id, r.name AS label, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.fit r",
      where: `r.enabled = true AND ${retainedDelete ? "r.deleted_at IS NULL AND " : ""}EXISTS (SELECT 1 FROM authorized_warehouses) AND (strpos(r.code, $9::text) > 0 OR strpos(r.name, $9::text) > 0)`, order: 'r.code COLLATE "C", r.id' };
    case "supplier": return { columns: "r.id, r.name AS label, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.supplier r",
      where: "r.enabled = true AND EXISTS (SELECT 1 FROM matched_products p JOIN naijue_erp.product native ON native.id = p.id WHERE native.supplier_id = r.id) AND (strpos(r.code, $9::text) > 0 OR strpos(r.name, $9::text) > 0)", order: 'r.code COLLATE "C", r.id' };
    case "season": return { columns: "r.id, r.name AS label, NULL::boolean AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.season r",
      where: "EXISTS (SELECT 1 FROM authorized_warehouses) AND (strpos(r.code, $9::text) > 0 OR strpos(r.name, $9::text) > 0)", order: 'r.display_order, r.code COLLATE "C", r.id' };
    case "color": return { columns: "r.id, r.name AS label, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.color r",
      where: `r.enabled = true AND ${retainedDelete ? "r.deleted_at IS NULL AND " : ""}EXISTS (SELECT 1 FROM authorized_warehouses) AND ((cardinality($3::uuid[]) = 0 AND cardinality($4::uuid[]) = 0) OR EXISTS (SELECT 1 FROM naijue_erp.sku s JOIN matched_products p ON p.id = s.product_id WHERE s.color_id = r.id)) AND (strpos(r.code, $9::text) > 0 OR strpos(r.name, $9::text) > 0)`, order: 'r.code COLLATE "C", r.id' };
    case "year": return { columns: "r.id, r.label, NULL::boolean AS disabled, NULL::text AS parent_label",
      from: "FROM (SELECT y.year::text AS id, y.year::text || '年' AS label, y.year FROM (SELECT generate_series(2015, EXTRACT(YEAR FROM CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::integer + 1) AS year UNION SELECT DISTINCT p.year FROM naijue_erp.product p WHERE p.year IS NOT NULL) y) r",
      where: "EXISTS (SELECT 1 FROM authorized_warehouses) AND (strpos(r.id, $9::text) > 0 OR strpos(r.label, $9::text) > 0)", order: "r.year DESC, r.id" };
    default: throw new DomainError("INVALID_INVENTORY_INPUT", "Unsupported inventory candidate kind");
  }
}
