import { runRepeatableReadSnapshot, booleanValue, integerValue, quantityFromSql, stringValue, versionFromSql, type PgClient, type PgPool, type PgQueryResult } from './pg-core.ts';
import { randomUUID } from 'node:crypto';
import { INVENTORY_BARCODE_MAX_CHARS, INVENTORY_MATRIX_CHUNK_MAX_UNITS, INVENTORY_PRODUCT_MAX_SIZES, INVENTORY_PRODUCT_MAX_VARIANTS, INVENTORY_TEXT_MAX_CHARS, INVENTORY_TOTAL_MAX_CHARS, checkedInventoryActor, checkedInventoryScope, parseInventoryCandidateQuery, parseInventoryQuery, record, activeInventoryLedgerRead, parseInventoryLedgerQuery, decodeInventoryLedgerBalancePair, type InventoryCandidatePage, type InventoryCandidateQuery, type InventoryQuery, type InventoryQueryCandidate, type InventoryQueryColorFit, type InventoryQueryPage, type InventoryPageRows, type InventoryFilterTotal, type InventoryQueryProduct, type InventoryReadScope, type InventoryReadSnapshot, type InventoryScopedRead, type InventorySelection, type InventoryStockCell, type InventoryStockTotal, type InventoryOutputFrame, type TrustedInventorySnapshotReader, type InventoryLedgerEntry, type InventoryLedgerScopedRead, type InventoryLedgerSnapshot, type InventoryLedgerSource, type TrustedInventoryLedgerSnapshotReader, type InventoryLedgerBalanceTransition } from '../../../packages/application/src/inventory-services.ts';
import { DomainError, requireDomain, entityId, type EntityKind, type EntityId } from '../../../packages/domain/src/index.ts';
import { PRODUCT_SEASON_LABEL_JOIN } from './product-query-reader.ts';
import { checkedOrdinaryDocumentListOptions, type OrdinaryDocumentRuntime27Capability } from './document-query-readers.ts';

export type PgInventoryQueryResult = PgQueryResult;
export type PgInventoryQueryClient = PgClient;
export type PgInventoryQueryPool = PgPool;
export const INVENTORY_READ_MAX_PAGE_SIZES = 50_000, INVENTORY_READ_MAX_PAGE_SKUS = 50_000, INVENTORY_READ_MAX_PAGE_BALANCES = 250_000, INVENTORY_READ_MAX_MATRIX_UNITS = INVENTORY_MATRIX_CHUNK_MAX_UNITS;
type Query = (sql: string, values?: unknown[]) => Promise<PgInventoryQueryResult>;
type Row = Record<string, unknown>;
const id = (kind: EntityKind, value: unknown): string => entityId(kind, stringValue(value));
function integrity(condition: unknown, message: string): asserts condition { requireDomain(condition, "INVENTORY_INTEGRITY_FAILED", message); }
export type InventoryPageCheck = "KEY_COVERAGE" | "KEY_IDENTITY" | "STOCK_PRESENCE" | "MISSING_BALANCE_PROOF" | "MISSING_BALANCE_LEDGER" | "STORED_BALANCE_NO_LEDGER" | "STORED_BALANCE_VALUE" | "PAGE_MATRIX";
export class InventoryPageCheckError extends DomainError { readonly check: InventoryPageCheck; constructor(check: InventoryPageCheck, code: string, message: string) { super(code, message); this.check = check; } }
function pageIntegrity(condition: unknown, check: InventoryPageCheck, message: string): asserts condition { if (!condition) throw new InventoryPageCheckError(check, "INVENTORY_INTEGRITY_FAILED", message); }
const active = (signal: AbortSignal): void => requireDomain(!signal.aborted, "INVENTORY_READ_ABORTED", "Inventory read no longer active");
const label = (value: unknown): string => { const text = stringValue(value); integrity(text.trim().length > 0 && text.length <= INVENTORY_TEXT_MAX_CHARS && !/[\u0000-\u001f\u007f]/.test(text), "Invalid native inventory label"); return text; };
const inlineMeta = (value: unknown, max: number, allowEmpty: boolean): string | undefined => { const t = stringValue(value); return (allowEmpty || t.length > 0) && t.length <= max && !t.includes("\u0000") ? t : undefined; };
const aggregate = (value: unknown): bigint => { const text = stringValue(value); integrity(/^(?:0|[1-9]\d*|-[1-9]\d*)$/.test(text) && text.length <= INVENTORY_TOTAL_MAX_CHARS, "Invalid exact inventory aggregate"); return BigInt(text); };
const count = (value: unknown): number => { const r = aggregate(value); integrity(r >= 0n && r <= BigInt(Number.MAX_SAFE_INTEGER), "Inventory count out of range"); return Number(r); };
const one = (result: PgInventoryQueryResult): Row => { integrity(result.rows.length === 1, "Expected one native inventory evidence row"); return result.rows[0]!; };
const bounded = (rows: { readonly length: number }, maximum: number): void => requireDomain(rows.length <= maximum, "INVENTORY_READ_TOO_LARGE", "Inventory page exceeds a technical response bound");
const total = (value: bigint, unknownCells = 0): InventoryStockTotal => ({ knownQuantity: value.toString(), completeness: unknownCells === 0 ? "complete" : "incomplete", unknownCells });
function checkedParameters(value: InventoryQuery): InventoryQuery {
  const input = record(value, ["filter", "page", "pageSize"]), filter = record(input.filter, ["productIds", "categoryIds", "warehouseIds", "supplierIds", "fitIds", "seasonIds"]);
  const sel = (v: unknown) => Array.isArray(v) ? v.map(x => ({ id: x, label: "native-id" })) : v;
  return parseInventoryQuery({ page: input.page, pageSize: input.pageSize, filter: { products: sel(filter.productIds), categories: sel(filter.categoryIds), warehouses: sel(filter.warehouseIds), suppliers: sel(filter.supplierIds), fits: sel(filter.fitIds), seasons: sel(filter.seasonIds) } });
}
function inventoryScope(scope: InventoryReadScope, parameters: InventoryQuery): InventoryReadScope {
  const checked = checkedInventoryScope(scope);
  requireDomain(parameters.filter.warehouseIds.every(w => checked.warehouses.some(warehouse => warehouse.id === w)), "FORBIDDEN", "Requested warehouse is outside authorized inventory scope");
  return parameters.filter.warehouseIds.length === 0 ? checked : checkedInventoryScope({ ...checked, warehouses: checked.warehouses.filter(w => parameters.filter.warehouseIds.includes(w.id)) });
}
async function publishedBatch(query: Query): Promise<string> {
  const rows = (await query(`/* inventory:publication */ SELECT id, naijue_erp.standard_business_ready() AS ready FROM naijue_erp.import_batch WHERE status='IMPORTED' AND inventory_mode='CUTOFF_STOCK_BASELINE' AND mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1' AND completed_at IS NOT NULL ORDER BY id LIMIT 2`)).rows;
  requireDomain(rows.length === 1 && rows[0]!.ready === true, "INVENTORY_NOT_READY", "One completely published standard baseline is required");
  return id("operation", rows[0]!.id);
}
async function verifyWarehouses(query: Query, scope: InventoryReadScope): Promise<InventoryReadScope> {
  const rows = (await query(`/* inventory:warehouses */ SELECT w.id, w.hall_id, w.name, w.enabled FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id = w.hall_id WHERE w.id = ANY($1::uuid[]) AND w.hall_id = ANY($2::uuid[]) ORDER BY w.id LIMIT 1001`, [scope.warehouses.map(r => r.id), scope.hallIds])).rows;
  integrity(rows.length === scope.warehouses.length, "Authorized warehouse/hall facts are stale or unavailable");
  const seen = new Set<string>(), enabled = new Set<string>(), auth = new Map(scope.warehouses.map(w => [w.id, w] as const));
  for (const row of rows) {
    const wid = id("warehouse", row.id), a = auth.get(wid as InventoryReadScope["warehouses"][number]["id"]);
    integrity(a && !seen.has(wid) && a.hallId === id("hall", row.hall_id) && a.label === label(row.name), "Authorized warehouse identity or display facts differ from native data");
    if (booleanValue(row.enabled)) enabled.add(wid); seen.add(wid);
  }
  const warehouses = Object.freeze(scope.warehouses.filter(w => enabled.has(w.id)));
  return Object.freeze({ hallIds: Object.freeze([...new Set(warehouses.map(w => w.hallId))]), warehouses, ...(scope.hideSupplier ? { hideSupplier: true as const } : {}) });
}

const CATALOG = `WITH published_scope AS (SELECT id FROM naijue_erp.import_batch WHERE id = $8::uuid AND status = 'IMPORTED' AND inventory_mode = 'CUTOFF_STOCK_BASELINE'), authorized_warehouses AS (SELECT w.id,w.hall_id FROM naijue_erp.warehouse w WHERE w.id = ANY($1::uuid[]) AND w.hall_id = ANY($2::uuid[]) AND EXISTS (SELECT 1 FROM published_scope)), matched_products AS (SELECT p.id, p.size_group_id FROM naijue_erp.product p WHERE EXISTS (SELECT 1 FROM authorized_warehouses) AND (cardinality($3::uuid[]) = 0 OR p.id = ANY($3::uuid[])) AND (cardinality($4::uuid[]) = 0 OR p.category_id = ANY($4::uuid[]) OR EXISTS (SELECT 1 FROM naijue_erp.product_category category WHERE category.id = p.category_id AND category.parent_id = ANY($4::uuid[]))) AND (cardinality($5::uuid[]) = 0 OR p.supplier_id = ANY($5::uuid[])) AND (cardinality($7::uuid[]) = 0 OR p.season_ids && $7::uuid[]) AND (cardinality($6::uuid[]) = 0 OR EXISTS (SELECT 1 FROM naijue_erp.sku sf WHERE sf.product_id = p.id AND sf.fit_id = ANY($6::uuid[])))), filtered_skus AS (SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id, p.size_group_id FROM naijue_erp.sku s JOIN matched_products p ON p.id = s.product_id WHERE cardinality($6::uuid[]) = 0 OR s.fit_id = ANY($6::uuid[]))`;
const VISIBLE_STOCK_PRODUCTS = `, active_balances AS MATERIALIZED (SELECT s.product_id, b.quantity FROM naijue_erp.inventory_balance b JOIN authorized_warehouses w ON w.id = b.warehouse_id JOIN naijue_erp.sku s ON s.id = b.sku_id JOIN matched_products p ON p.id = s.product_id WHERE b.quantity <> 0 AND (cardinality($6::uuid[]) = 0 OR s.fit_id = ANY($6::uuid[]))), visible_products AS MATERIALIZED (SELECT DISTINCT product_id AS id FROM active_balances)`;
const parameters = (scope: InventoryReadScope, filter: InventoryQuery["filter"], batchId: string): unknown[] => [scope.warehouses.map(r => r.id), scope.hallIds, filter.productIds, filter.categoryIds, filter.supplierIds, filter.fitIds, filter.seasonIds, batchId];
const productSelection = (includeOutputMeta = false) => `SELECT p.id, p.product_code, p.name, p.size_group_id, g.name AS size_group_name, c.name AS category_name, su.name AS supplier_name, se.name AS season_name${includeOutputMeta ? ", p.system_item_code, p.retail_price::text AS retail_price" : ""} FROM matched_products mp JOIN naijue_erp.product p ON p.id = mp.id JOIN naijue_erp.product_category c ON c.id = p.category_id JOIN naijue_erp.size_group g ON g.id = p.size_group_id LEFT JOIN naijue_erp.supplier su ON su.id = p.supplier_id ${PRODUCT_SEASON_LABEL_JOIN}`;

interface ProductFacts { readonly row: Row; readonly id: string; readonly groupId: string; readonly sizes: InventorySelection[]; readonly sizeIds: Set<string>; readonly skus: { readonly id: string; readonly color: InventorySelection; readonly fit: InventorySelection; readonly sizeId: string }[] }
interface PageProductsOptions { readonly sizesByGroup?: ReadonlyMap<string, { readonly sizes: InventorySelection[]; readonly sizeIds: Set<string> }> }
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
function pageProducts(productRows: readonly Row[], sizeRows: readonly Row[], skuRows: readonly Row[], balanceRows: readonly Row[], scope: InventoryReadScope, mainBarcodes?: ReadonlyMap<string, string | undefined>, includeOutputMeta = false, options?: PageProductsOptions): InventoryQueryProduct[] {
  const products = new Map<string, ProductFacts>(), sizesByGroup = options?.sizesByGroup;
  for (const row of productRows) {
    const pid = id("product", row.id), groupId = id("sizeGroup", row.size_group_id), gs = sizesByGroup?.get(groupId);
    integrity(!products.has(pid), "Repeated native product identity");
    products.set(pid, { row, id: pid, groupId, sizes: gs ? gs.sizes : [], sizeIds: gs ? gs.sizeIds : new Set(), skus: [] });
  }
  const sizeCache = new Map<string, InventorySelection>();
  if (!sizesByGroup) for (const row of sizeRows) {
    const p = products.get(id("product", row.product_id)), sizeSel = cachedSelection(sizeCache, "size", row.size_id, row.size_name);
    integrity(p && p.groupId === id("sizeGroup", row.size_group_id) && !p.sizeIds.has(sizeSel.id), "Invalid page size-group membership");
    integerValue(row.display_order); p.sizeIds.add(sizeSel.id); p.sizes.push(sizeSel);
  }
  const colorCache = new Map<string, InventorySelection>(), fitCache = new Map<string, InventorySelection>(), skuIds = new Set<string>(), coords = new Set<string>();
  for (const row of skuRows) {
    const p = typeof row.product_id === "string" ? products.get(row.product_id) : products.get(id("product", row.product_id)), skuId = id("sku", row.id);
    const sizeId = typeof row.size_id === "string" && p?.sizeIds.has(row.size_id) ? row.size_id : id("size", row.size_id);
    const color = cachedSelection(colorCache, "color", row.color_id, row.color_name), fit = cachedSelection(fitCache, "fit", row.fit_id, row.fit_name), coord = `${p?.id ?? ""}:${color.id}:${fit.id}:${sizeId}`;
    integrity(p && p.sizeIds.has(sizeId) && !skuIds.has(skuId) && !coords.has(coord), "Native SKU identity or coordinate is inconsistent");
    skuIds.add(skuId); coords.add(coord); p.skus.push({ id: skuId, color, fit, sizeId });
  }
  const warehouseIds = new Set<string>(scope.warehouses.map(w => w.id)), balancesBySku = new Map<string, Map<string, bigint>>(), nonZeroBySku = new Map<string, Set<string>>();
  for (const row of balanceRows) {
    const wid = typeof row.warehouse_id === "string" && warehouseIds.has(row.warehouse_id) ? row.warehouse_id : id("warehouse", row.warehouse_id);
    const skuId = typeof row.sku_id === "string" && skuIds.has(row.sku_id) ? row.sku_id : id("sku", row.sku_id);
    let byWh = balancesBySku.get(skuId);
    pageIntegrity(warehouseIds.has(wid) && skuIds.has(skuId) && !(byWh && byWh.has(wid)), "KEY_IDENTITY", "Page balance is outside its requested formal key");
    try {
      versionFromSql(row.version); id("operation", row.last_operation_id); const qty = quantityFromSql(row.quantity);
      if (!byWh) { byWh = new Map(); balancesBySku.set(skuId, byWh); }
      byWh.set(wid, qty);
      if (qty !== 0n) { let s = nonZeroBySku.get(skuId); if (!s) nonZeroBySku.set(skuId, s = new Set()); s.add(wid); }
    } catch (error) { if (!(error instanceof DomainError)) throw error; throw new InventoryPageCheckError("STORED_BALANCE_VALUE", error.code, error.message); }
  }
  const warehouseSelections = scope.warehouses.map(w => ({ id: w.id, label: w.label })), result: InventoryQueryProduct[] = [];
  let units = 0;
  for (const product of products.values()) {
    const sizeCount = product.sizes.length;
    integrity(sizeCount > 0, "Native product size columns are unavailable"); bounded(product.sizes, INVENTORY_PRODUCT_MAX_SIZES);
    const variants = new Map<string, { color: InventorySelection; fit: InventorySelection; skus: Map<string, string> }>(), activeByColor = new Map<string, Set<string>>();
    for (const sku of product.skus) {
      const key = `${sku.color.id}:${sku.fit.id}`, prev = variants.get(key);
      if (prev) { integrity(prev.color.label === sku.color.label && prev.fit.label === sku.fit.label, "Native specification labels are inconsistent"); prev.skus.set(sku.sizeId, sku.id); }
      else variants.set(key, { color: sku.color, fit: sku.fit, skus: new Map([[sku.sizeId, sku.id]]) });
      const nz = nonZeroBySku.get(sku.id);
      if (nz) { let cs = activeByColor.get(sku.color.id); if (!cs) activeByColor.set(sku.color.id, cs = new Set()); for (const wid of nz) cs.add(wid); }
    }
    bounded({ length: variants.size }, INVENTORY_PRODUCT_MAX_VARIANTS); bounded({ length: units + variants.size * (1 + sizeCount) }, INVENTORY_READ_MAX_MATRIX_UNITS);
    const productSizeSums = new Array<bigint>(sizeCount).fill(0n), colorFits: InventoryQueryColorFit[] = []; let productSum = 0n;
    for (const v of variants.values()) {
      const activeSet = activeByColor.get(v.color.id), activeWhs = activeSet ? warehouseSelections.filter(w => activeSet.has(w.id)) : [];
      units += 1 + sizeCount + activeWhs.length * (1 + sizeCount); bounded({ length: units }, INVENTORY_READ_MAX_MATRIX_UNITS);
      const variantSizeSums = new Array<bigint>(sizeCount).fill(0n), variantSkuIds = new Array<string | undefined>(sizeCount), variantSkuBalances = new Array<Map<string, bigint> | undefined>(sizeCount); let variantSum = 0n;
      for (let i = 0; i < sizeCount; i++) { const sid = v.skus.get(product.sizes[i]!.id); variantSkuIds[i] = sid; variantSkuBalances[i] = sid !== undefined ? balancesBySku.get(sid) : undefined; }
      const rows = activeWhs.map(w => {
        const cells: Record<string, InventoryStockCell> = {}; let sum = 0n;
        for (let i = 0; i < sizeCount; i++) {
          const sizeId = product.sizes[i]!.id, skuId = variantSkuIds[i];
          if (skuId === undefined) cells[sizeId] = ABSENT_STOCK_CELL;
          else { const exact = variantSkuBalances[i]?.get(w.id) ?? 0n; cells[sizeId] = { state: "known", skuId, quantity: exact === 0n ? "0" : exact.toString() }; if (exact !== 0n) { sum += exact; variantSizeSums[i] = variantSizeSums[i]! + exact; } }
        }
        variantSum += sum; return { warehouse: w, cells, total: sum === 0n ? ZERO_STOCK_TOTAL : total(sum, 0) };
      });
      const sizeTotals: Record<string, InventoryStockTotal> = {};
      for (let i = 0; i < sizeCount; i++) { const s = variantSizeSums[i]!; productSizeSums[i] = productSizeSums[i]! + s; sizeTotals[product.sizes[i]!.id] = s === 0n ? ZERO_STOCK_TOTAL : total(s, 0); }
      productSum += variantSum; const skus: { sizeId: string; skuId: string; mainBarcode?: string | null }[] = [];
      for (let i = 0; i < sizeCount; i++) { const skuId = variantSkuIds[i]; if (!skuId) continue; const mb = mainBarcodes?.has(skuId) ? mainBarcodes.get(skuId) : null; skus.push({ sizeId: product.sizes[i]!.id, skuId, ...(includeOutputMeta && mb !== undefined ? { mainBarcode: mb } : {}) }); }
      colorFits.push({ color: v.color, fit: v.fit, rows, sizeTotals, total: variantSum === 0n ? ZERO_STOCK_TOTAL : total(variantSum, 0), skus });
    }
    const productSizeTotals: Record<string, InventoryStockTotal> = {};
    for (let i = 0; i < sizeCount; i++) { const s = productSizeSums[i]!; productSizeTotals[product.sizes[i]!.id] = s === 0n ? ZERO_STOCK_TOTAL : total(s, 0); }
    const sc = !includeOutputMeta ? undefined : product.row.system_item_code == null ? null : inlineMeta(product.row.system_item_code, INVENTORY_TEXT_MAX_CHARS, true);
    result.push({ id: product.id, code: label(product.row.product_code), name: label(product.row.name), categoryLabel: label(product.row.category_name),
      supplierLabel: scope.hideSupplier || product.row.supplier_name === null ? "" : label(product.row.supplier_name), seasonLabel: product.row.season_name === null ? "" : label(product.row.season_name),
      ...(includeOutputMeta ? { ...(sc !== undefined ? { systemCode: sc } : {}), retailPrice: product.row.retail_price == null ? null : stringValue(product.row.retail_price) } : {}),
      sizeGroup: { id: product.groupId, label: label(product.row.size_group_name) }, sizes: product.sizes, colorFits, sizeTotals: productSizeTotals, total: productSum === 0n ? ZERO_STOCK_TOTAL : total(productSum, 0) });
  }
  return result;
}

export interface InventoryPageCoverage { readonly expected: number; readonly returned: number; readonly validUnique: number; readonly duplicates: number; readonly missing: number; }
export type InventoryQueryProgress = InventoryPageCoverage | boolean;
function pageCoverage(warehouses: InventoryReadScope["warehouses"], skuIds: readonly string[], rows: readonly Row[]): InventoryPageCoverage {
  const reqW = new Set<string>(warehouses.map(w => w.id)), reqS = new Set(skuIds), seen = new Map<unknown, Set<unknown>>(); let validUnique = 0, duplicates = 0;
  for (const r of rows) {
    let ws = seen.get(r.warehouse_id); if (!ws) seen.set(r.warehouse_id, ws = new Set());
    if (ws.has(r.sku_id)) { duplicates++; continue; }
    ws.add(r.sku_id); if (typeof r.warehouse_id === "string" && reqW.has(r.warehouse_id) && typeof r.sku_id === "string" && reqS.has(r.sku_id)) validUnique++;
  }
  const expected = reqW.size * reqS.size; return { expected, returned: rows.length, validUnique, duplicates, missing: expected - validUnique };
}

async function productMatrices(query: Query, products: Row[], input: InventoryQuery, scope: InventoryReadScope, observeCoverage?: (progress: InventoryPageCoverage) => void, includeOutputMeta = false): Promise<{ matrices: InventoryQueryProduct[]; skuIds: string[] }> {
  bounded(products, input.pageSize); const pageIds = products.map(r => id("product", r.id));
  let sizes: Row[] = [], skus: Row[] = [], balances: Row[] = [], skuIds: string[] = []; const mainBarcodes = new Map<string, string | undefined>();
  if (pageIds.length) {
    sizes = (await query(`/* inventory:sizes */ SELECT p.id AS product_id, p.size_group_id, m.size_id, s.name AS size_name, m.display_order FROM naijue_erp.product p JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id JOIN naijue_erp.size s ON s.id = m.size_id WHERE p.id = ANY($1::uuid[]) ORDER BY p.id, m.display_order, s.id LIMIT $2`, [pageIds, INVENTORY_READ_MAX_PAGE_SIZES + 1])).rows;
    bounded(sizes, INVENTORY_READ_MAX_PAGE_SIZES);
    skus = (await query(`/* inventory:skus */ SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id, c.name AS color_name, f.name AS fit_name FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id JOIN naijue_erp.product p ON p.id = s.product_id LEFT JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = s.size_id WHERE s.product_id = ANY($1::uuid[]) AND (cardinality($2::uuid[]) = 0 OR s.fit_id = ANY($2::uuid[])) ORDER BY p.id, c.code COLLATE "C", c.id, f.code COLLATE "C", f.id, m.display_order, s.size_id, s.id LIMIT $3`, [pageIds, input.filter.fitIds, INVENTORY_READ_MAX_PAGE_SKUS + 1])).rows;
    bounded(skus, INVENTORY_READ_MAX_PAGE_SKUS); skuIds = skus.map(r => id("sku", r.id));
    if (includeOutputMeta && skuIds.length) {
      for (const r of (await query(`/* inventory:main-barcodes */ SELECT b.sku_id, b.barcode FROM naijue_erp.sku_barcode b WHERE b.sku_id = ANY($1::uuid[]) AND b.enabled = true AND b.barcode_kind = 'MAIN' ORDER BY b.sku_id`, [skuIds])).rows) {
        const sid = id("sku", r.sku_id); integrity(!mainBarcodes.has(sid), "Duplicate enabled main barcode for one SKU"); mainBarcodes.set(sid, inlineMeta(r.barcode, INVENTORY_BARCODE_MAX_CHARS, false));
      }
    }
    balances = (await query(`/* inventory:balances */ SELECT b.warehouse_id, b.sku_id, b.quantity::text, b.version, b.last_operation_id FROM naijue_erp.inventory_balance b JOIN naijue_erp.warehouse w ON w.id = b.warehouse_id WHERE w.id = ANY($1::uuid[]) AND w.hall_id = ANY($2::uuid[]) AND b.sku_id = ANY($3::uuid[]) AND b.quantity <> 0 ORDER BY b.warehouse_id, b.sku_id LIMIT $4`, [scope.warehouses.map(w => w.id), scope.hallIds, skuIds, INVENTORY_READ_MAX_PAGE_BALANCES + 1])).rows;
    observeCoverage?.(pageCoverage(scope.warehouses, skuIds, balances)); bounded(balances, INVENTORY_READ_MAX_PAGE_BALANCES);
  } else observeCoverage?.(pageCoverage(scope.warehouses, skuIds, balances));
  try { return { matrices: pageProducts(products, sizes, skus, balances, scope, mainBarcodes, includeOutputMeta), skuIds }; }
  catch (error) { if (error instanceof InventoryPageCheckError || !(error instanceof DomainError)) throw error; throw new InventoryPageCheckError("PAGE_MATRIX", error.code, error.message); }
}

export class PostgresInventoryQueryReader implements TrustedInventorySnapshotReader {
  private readonly pool: PgInventoryQueryPool; private readonly runtime27: OrdinaryDocumentRuntime27Capability;
  private readonly observePageCheck: ((error: InventoryPageCheckError) => void) | undefined;
  private readonly observeProgress: ((progress: InventoryQueryProgress) => void) | undefined;
  constructor(pool: PgInventoryQueryPool, runtime27: OrdinaryDocumentRuntime27Capability, observePageCheck?: (error: InventoryPageCheckError) => void, observeProgress?: (progress: InventoryQueryProgress) => void) {
    if (typeof pool?.connect !== "function") throw new TypeError("Inventory query reader requires an explicit PostgreSQL pool");
    this.pool = pool; this.runtime27 = checkedOrdinaryDocumentListOptions({ profile: "source-confirmed-unified-native-v1", runtime27 }).runtime27;
    this.observePageCheck = observePageCheck; this.observeProgress = observeProgress;
  }
  private snapshot<T>(signal: AbortSignal, work: (query: Query) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => active(signal), label: "Inventory", beforeWork: client => this.runtime27.assertReady(client, "ORDINARY_DOCUMENT_READ"), onError: e => { if (e instanceof InventoryPageCheckError) this.observePageCheck?.(e); } }, work);
  }
  private async *streamSnapshot<T>(signal: AbortSignal, work: (query: Query) => AsyncIterable<T>): AsyncIterable<T> {
    active(signal); const client = await this.pool.connect(); let began = false, committing = false, committed = false, discard: Error | undefined, failure: unknown;
    const query: Query = (sql, values = []) => { active(signal); return client.query(sql, values); };
    try {
      active(signal); await query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); began = true;
      await this.runtime27.assertReady(client, "ORDINARY_DOCUMENT_READ"); active(signal);
      for await (const frame of work(query)) { active(signal); yield frame; active(signal); }
      active(signal); committing = true; await query("COMMIT"); committed = true; active(signal);
    } catch (error) { failure = error; if (!committed && (!began || committing)) discard = error instanceof Error ? error : new Error("Inventory output snapshot failed"); throw error; }
    finally {
      try { if (began && !committing) try { await client.query("ROLLBACK"); } catch (e) { discard = e instanceof Error ? e : new Error("Rollback failed"); throw new AggregateError([...(failure === undefined ? [] : [failure]), e], "Inventory output rollback failed"); } }
      finally { client.release(discard); }
    }
  }
  async *readInventoryOutput(read: InventoryScopedRead<InventoryQuery>): AsyncIterable<InventoryOutputFrame> {
    checkedInventoryActor(read.actor); const input = { ...checkedParameters(read.parameters), page: 1, pageSize: 100 as const }, scope = inventoryScope(read.scope, input);
    let completion: Extract<InventoryOutputFrame, { kind: "complete" }> | undefined;
    yield* this.streamSnapshot<InventoryOutputFrame>(read.signal, async function* (query) {
      const batchId = await publishedBatch(query), activeScope = await verifyWarehouses(query, scope), values = parameters(activeScope, input.filter, batchId);
      const readReference = `inventory:${randomUUID()}`, warehouseLabels = activeScope.warehouses.map(w => w.label);
      const productRows = (await query(`/* inventory:output-products-all */ ${CATALOG}${VISIBLE_STOCK_PRODUCTS}, product_totals AS (SELECT product_id, sum(quantity)::text AS product_qty FROM active_balances GROUP BY product_id) SELECT p.id, p.product_code, p.name, p.size_group_id, g.name AS size_group_name, c.name AS category_name, su.name AS supplier_name, se.name AS season_name, p.system_item_code, p.retail_price::text AS retail_price, pt.product_qty FROM product_totals pt JOIN naijue_erp.product p ON p.id = pt.product_id JOIN naijue_erp.product_category c ON c.id = p.category_id JOIN naijue_erp.size_group g ON g.id = p.size_group_id LEFT JOIN naijue_erp.supplier su ON su.id = p.supplier_id ${PRODUCT_SEASON_LABEL_JOIN} ORDER BY p.product_code COLLATE "C", p.id`, values)).rows;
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
      let countProducts = 0, sum = 0n, unknown = 0, lastCode: string | null = null, lastId: string | null = null;
      for (let offset = 0; offset < exactTotal; offset += 100) {
        const batchRows = productRows.slice(offset, offset + 100), batchIds = productIds.slice(offset, offset + 100);
        const skuRows = (await query(`/* inventory:output-skus */ SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id, c.name AS color_name, f.name AS fit_name, sb.barcode AS main_barcode FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id JOIN naijue_erp.product p ON p.id = s.product_id LEFT JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = s.size_id LEFT JOIN naijue_erp.sku_barcode sb ON sb.sku_id = s.id AND sb.enabled = true AND sb.barcode_kind = 'MAIN' WHERE s.product_id = ANY($1::uuid[]) AND (cardinality($2::uuid[]) = 0 OR s.fit_id = ANY($2::uuid[])) ORDER BY p.id, c.code COLLATE "C", c.id, f.code COLLATE "C", f.id, m.display_order, s.size_id, s.id LIMIT $3`, [batchIds, input.filter.fitIds, INVENTORY_READ_MAX_PAGE_SKUS + 1])).rows;
        bounded(skuRows, INVENTORY_READ_MAX_PAGE_SKUS);
        const mainBarcodes = new Map<string, string | undefined>(), skuIds: string[] = new Array(skuRows.length);
        for (let i = 0; i < skuRows.length; i++) { const row = skuRows[i]!, skuId = id("sku", row.id); skuIds[i] = skuId; if (row.main_barcode != null) { integrity(!mainBarcodes.has(skuId), "Duplicate enabled main barcode for one SKU"); mainBarcodes.set(skuId, inlineMeta(row.main_barcode, INVENTORY_BARCODE_MAX_CHARS, false)); } }
        const balanceRows = skuIds.length === 0 ? [] : (await query(`/* inventory:output-balances */ SELECT b.warehouse_id, b.sku_id, b.quantity::text, b.version, b.last_operation_id FROM naijue_erp.inventory_balance b WHERE b.warehouse_id = ANY($1::uuid[]) AND b.sku_id = ANY($2::uuid[]) AND b.quantity <> 0 LIMIT $3`, [activeWhIds, skuIds, INVENTORY_READ_MAX_PAGE_BALANCES + 1])).rows;
        bounded(balanceRows, INVENTORY_READ_MAX_PAGE_BALANCES);
        const matrices = pageProducts(batchRows, [], skuRows, balanceRows, activeScope, mainBarcodes, true, { sizesByGroup });
        for (const product of matrices) {
          if (lastCode !== null) { const order = compareUtf8(lastCode, product.code); integrity(order < 0 || order === 0 && lastId! < product.id, "Inventory output product order did not advance"); }
          lastCode = product.code; lastId = product.id; countProducts++; sum += BigInt(product.total.knownQuantity); unknown += product.total.unknownCells; yield { kind: "product", product };
        }
      }
      integrity(countProducts === exactTotal && sum === knownQuantity && unknown === 0, "Complete inventory output differs from full-filter summary");
      completion = { kind: "complete", readReference, exactTotalProducts: countProducts, emittedProducts: countProducts, allMatchesTotal };
    });
    active(read.signal); integrity(completion, "Complete inventory output is unavailable"); yield completion;
  }
  async readInventory(read: InventoryScopedRead<InventoryQuery>): Promise<InventoryReadSnapshot<InventoryQueryPage>> {
    checkedInventoryActor(read.actor); const input = checkedParameters(read.parameters), scope = inventoryScope(read.scope, input);
    const progress = this.observeProgress, observe = progress && ((sample: InventoryQueryProgress) => { try { progress(sample); } catch {} });
    observe?.(false);
    return this.snapshot(read.signal, async query => {
      const batchId = await publishedBatch(query), activeScope = await verifyWarehouses(query, scope), values = parameters(activeScope, input.filter, batchId);
      const page = one(await query(`/* inventory:products */ ${CATALOG}${VISIBLE_STOCK_PRODUCTS}, page_products AS (${productSelection()} JOIN visible_products visible ON visible.id=p.id ORDER BY p.product_code COLLATE "C", p.id LIMIT $9 OFFSET $10::bigint) SELECT (SELECT count(*)::text FROM visible_products) AS exact_total, (SELECT coalesce(sum(quantity), 0)::text FROM active_balances) AS known_quantity, coalesce(jsonb_agg(page_products ORDER BY product_code COLLATE "C", id),'[]'::jsonb) AS page_rows FROM page_products`, [...values, input.pageSize, String((input.page - 1) * input.pageSize)]));
      integrity(Array.isArray(page.page_rows), "Invalid visible inventory page");
      const { matrices } = await productMatrices(query, page.page_rows as Row[], input, activeScope, observe), readReference = `inventory:${randomUUID()}`;
      return { readReference, readiness: "ready", data: { page: input.page, pageSize: input.pageSize, exactTotalProducts: count(page.exact_total), products: matrices, warehouseLabels: activeScope.warehouses.map(r => r.label), allMatchesTotal: total(aggregate(page.known_quantity), 0), readReference } };
    });
  }
  readPage(read: InventoryScopedRead<InventoryQuery>): Promise<InventoryReadSnapshot<InventoryPageRows>> { return this.readInventory(read); }
  async readTotal(read: InventoryScopedRead<InventoryQuery>): Promise<InventoryReadSnapshot<InventoryFilterTotal>> {
    checkedInventoryActor(read.actor); const input = checkedParameters(read.parameters), scope = inventoryScope(read.scope, input);
    return this.snapshot(read.signal, async query => {
      const batchId = await publishedBatch(query), activeScope = await verifyWarehouses(query, scope);
      const row = one(await query(`/* inventory:total */ ${CATALOG} SELECT coalesce(sum(b.quantity), 0)::text AS known_quantity FROM naijue_erp.inventory_balance b JOIN authorized_warehouses w ON w.id = b.warehouse_id JOIN naijue_erp.sku s ON s.id = b.sku_id JOIN matched_products p ON p.id = s.product_id WHERE b.quantity <> 0 AND (cardinality($6::uuid[]) = 0 OR s.fit_id = ANY($6::uuid[]))`, parameters(activeScope, input.filter, batchId)));
      return { readReference: `inventory-total:${randomUUID()}`, readiness: "ready", data: { allMatchesTotal: total(aggregate(row.known_quantity), 0) } };
    });
  }
  async readCandidates(read: InventoryScopedRead<InventoryCandidateQuery>): Promise<InventoryReadSnapshot<InventoryCandidatePage>> {
    checkedInventoryActor(read.actor); const input = parseInventoryCandidateQuery(read.parameters), scope = checkedInventoryScope(read.scope);
    if (input.kind === "warehouse") requireDomain(input.selectedIds.every(w => scope.warehouses.some(warehouse => warehouse.id === w)), "FORBIDDEN", "Selected warehouse is outside authorized inventory scope");
    return this.snapshot(read.signal, async query => {
      const batchId = await publishedBatch(query), activeScope = await verifyWarehouses(query, scope);
      const filter: InventoryQuery["filter"] = { productIds: [], categoryIds: input.kind === "category" || input.kind === "warehouse" ? [] : input.categoryIds, warehouseIds: [], supplierIds: [], fitIds: [], seasonIds: [] };
      const values = parameters(activeScope, filter, batchId), source = candidateSource(input.kind);
      const page = one(await query(`/* inventory:candidates-with-count */ ${CATALOG}, qualified_candidates AS MATERIALIZED (SELECT r.id ${source.from} WHERE ${source.where}) SELECT (SELECT count(*)::text FROM qualified_candidates) AS exact_total, ARRAY(SELECT to_jsonb(candidate_page) FROM (SELECT ${source.columns} ${source.from} JOIN qualified_candidates q ON q.id=r.id ORDER BY ${source.order} LIMIT $10 OFFSET $11::bigint) candidate_page) AS candidate_rows`, [...values, input.search, 20, String((input.page - 1) * 20)]));
      integrity(Array.isArray(page.candidate_rows) && page.candidate_rows.every(item => item !== null && typeof item === "object" && !Array.isArray(item)), "Invalid projected candidate rows");
      const rows = page.candidate_rows as Row[]; bounded(rows, 20);
      if (input.kind === "category") for (const r of rows) integrity(booleanValue(r.category_valid), "Returned native category is outside the supported two-level hierarchy");
      const items: InventoryQueryCandidate[] = rows.map(row => ({ id: id(input.kind, row.id), label: label(row.label), ...(row.disabled === null ? {} : { disabled: booleanValue(row.disabled) }), ...(row.parent_label === null ? {} : { parentLabel: label(row.parent_label) }), ...(row.depth === undefined ? {} : { depth: integerValue(row.depth) as 0 | 1 }), ...(input.kind === "product" ? { code: label(row.code), name: label(row.name) } : {}), ...(input.kind === "category" ? { parentId: row.parent_id === null ? null : id("category", row.parent_id) } : {}) }));
      return { readReference: `inventory:${randomUUID()}`, readiness: "ready", data: { items, exactTotal: count(page.exact_total), page: input.page } };
    });
  }
}

function candidateSource(kind: InventoryCandidateQuery["kind"]) {
  switch (kind) {
    case "warehouse": return { columns: "r.id, r.name AS label, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.warehouse r JOIN authorized_warehouses w ON w.id = r.id", where: "r.enabled = true AND strpos(r.name, $9::text) > 0", order: "array_position($1::uuid[], r.id), r.id" };
    case "product": return { columns: "r.id, r.product_code || ' ' || r.name AS label, r.product_code AS code, r.name, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.product r JOIN matched_products p ON p.id = r.id", where: "r.enabled = true AND r.deleted_at IS NULL AND (strpos(r.product_code, $9::text) > 0 OR strpos(r.name, $9::text) > 0 OR strpos(r.system_item_code, $9::text) > 0)", order: 'r.product_code COLLATE "C", r.id' };
    case "category": return { columns: "r.id, r.name AS label, r.parent_id, NULL::boolean AS disabled, parent.name AS parent_label, CASE WHEN r.parent_id IS NULL THEN 0 ELSE 1 END AS depth, (r.parent_id IS NULL OR (parent.id IS NOT NULL AND parent.parent_id IS NULL AND parent.deleted_at IS NULL)) AS category_valid", from: "FROM naijue_erp.product_category r LEFT JOIN naijue_erp.product_category parent ON parent.id = r.parent_id", where: "r.deleted_at IS NULL AND EXISTS (SELECT 1 FROM authorized_warehouses) AND strpos(r.name, $9::text) > 0", order: 'r.display_order, r.name COLLATE "C", r.id' };
    case "fit": return { columns: "r.id, r.name AS label, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.fit r", where: "r.enabled = true AND r.deleted_at IS NULL AND EXISTS (SELECT 1 FROM authorized_warehouses) AND (strpos(r.code, $9::text) > 0 OR strpos(r.name, $9::text) > 0)", order: 'r.code COLLATE "C", r.id' };
    case "supplier": return { columns: "r.id, r.name AS label, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.supplier r", where: "r.enabled = true AND EXISTS (SELECT 1 FROM matched_products p JOIN naijue_erp.product native ON native.id = p.id WHERE native.supplier_id = r.id) AND (strpos(r.code, $9::text) > 0 OR strpos(r.name, $9::text) > 0)", order: 'r.code COLLATE "C", r.id' };
    case "season": return { columns: "r.id, r.name AS label, NULL::boolean AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.season r", where: "EXISTS (SELECT 1 FROM authorized_warehouses) AND (strpos(r.code, $9::text) > 0 OR strpos(r.name, $9::text) > 0)", order: 'r.display_order, r.code COLLATE "C", r.id' };
    default: throw new DomainError("INVALID_INVENTORY_INPUT", "Unsupported inventory candidate kind");
  }
}
export type PgInventoryLedgerQueryResult = PgQueryResult;
export type PgInventoryLedgerQueryClient = PgClient;
export type PgInventoryLedgerQueryPool = PgPool;
function ledgerIntegrity(condition: unknown, message: string): asserts condition { requireDomain(condition, "INVENTORY_INTEGRITY_FAILED", message); }
const ledgerOne = (result: PgInventoryLedgerQueryResult): Row => { ledgerIntegrity(result.rows.length === 1, "Expected one exact native inventory ledger fact"); return result.rows[0]!; };
const ledgerId = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> => entityId(kind, stringValue(value));

function decodeEntry(row: Row, publishedBatchId: string): InventoryLedgerEntry {
  ledgerIntegrity(row.event_kind !== "HISTORY_REVISION" && row.source_history_revision_id === null && row.source_history_sales_line_id === null && row.source_history_transfer_line_id === null, "Unexpected historical revision ledger entry");
  let source: InventoryLedgerSource;
  if (row.source_sales_line_id !== null) {
    ledgerIntegrity(row.source_transfer_line_id === null && row.source_import_batch_id === null && row.source_transfer_id === null, "Native ledger source is not a closed sales variant");
    source = { kind: "SALES", salesId: ledgerId("sales", row.source_sales_id), salesLineId: ledgerId("salesLine", row.source_sales_line_id), endpoint: row.endpoint as "SALES_WAREHOUSE" };
  } else if (row.source_transfer_line_id !== null) {
    ledgerIntegrity(row.source_import_batch_id === null && row.source_sales_id === null, "Native ledger source is not a closed transfer variant");
    source = { kind: "TRANSFER", transferId: ledgerId("transfer", row.source_transfer_id), transferLineId: ledgerId("transferLine", row.source_transfer_line_id), endpoint: row.endpoint as "FROM" | "TO" };
  } else {
    ledgerIntegrity(row.source_sales_id === null && row.source_transfer_id === null && row.source_import_batch_id === publishedBatchId, "Baseline source is not the published native cutoff");
    source = { kind: "CUTOFF_BASELINE", importBatchId: publishedBatchId, endpoint: row.endpoint as "IMPORT_BASELINE" };
  }
  return { id: ledgerId("ledger", row.id), operationId: ledgerId("operation", row.operation_id), eventKind: row.event_kind as InventoryLedgerEntry["eventKind"], quantityDelta: stringValue(row.quantity_delta), source, sourceDocumentVersion: row.source_document_version as number | null, reversesEntryId: row.reverses_entry_id === null ? null : ledgerId("ledger", row.reverses_entry_id), ...(row.baseline_anchor_operation_id != null ? { baselineAnchorOperationId: ledgerId("operation", row.baseline_anchor_operation_id) } : {}), businessDate: row.business_date as InventoryLedgerEntry["businessDate"], postedAt: stringValue(row.posted_at) };
}
function maskLedgerSource(source: InventoryLedgerSource): InventoryLedgerSource {
  if (source.kind === "SALES") return { kind: "SALES", salesId: null, salesLineId: null, endpoint: source.endpoint };
  if (source.kind === "TRANSFER") return { kind: "TRANSFER", transferId: null, transferLineId: null, endpoint: source.endpoint };
  if (source.kind === "HISTORY_REVISION") return source.documentKind === "SALES" ? { kind: "HISTORY_REVISION", documentKind: "SALES", revisionId: null, salesId: null, salesLineId: null, endpoint: source.endpoint } : { kind: "HISTORY_REVISION", documentKind: "TRANSFER", revisionId: null, transferId: null, transferLineId: null, endpoint: source.endpoint };
  return source;
}
const displayEntry = (row: Row, balanceTransition: InventoryLedgerBalanceTransition, maskCrossHall = false): NonNullable<InventoryLedgerEntry["display"]> => ({ date: stringValue(row.display_date), businessType: stringValue(row.display_business_type) as NonNullable<InventoryLedgerEntry["display"]>["businessType"], sourceNumber: maskCrossHall || row.display_source_number === null ? null : stringValue(row.display_source_number), operator: { accountId: maskCrossHall || row.display_operator_account_id === null ? null : ledgerId("account", row.display_operator_account_id), name: maskCrossHall || row.display_operator_name === null ? null : stringValue(row.display_operator_name), labelBasis: "CURRENT_REFERENCE" }, balanceTransition, navigation: "NOT_CHECKED" });

export class PostgresInventoryLedgerQueryReader implements TrustedInventoryLedgerSnapshotReader {
  private readonly pool: PgInventoryLedgerQueryPool; private readonly runtime27: OrdinaryDocumentRuntime27Capability;
  constructor(pool: PgInventoryLedgerQueryPool, runtime27: OrdinaryDocumentRuntime27Capability) {
    if (typeof pool?.connect !== "function") throw new TypeError("Inventory ledger reader requires an explicit PostgreSQL pool");
    this.pool = pool; this.runtime27 = checkedOrdinaryDocumentListOptions({ profile: "source-confirmed-unified-native-v1", runtime27 }).runtime27;
  }
  async readLedger(read: InventoryLedgerScopedRead): Promise<InventoryLedgerSnapshot> {
    checkedInventoryActor(read.actor); const parameters = parseInventoryLedgerQuery(read.parameters), supplied = checkedInventoryScope(read.scope);
    const warehouse = supplied.warehouses.find(item => item.id === parameters.warehouseId);
    requireDomain(warehouse, "FORBIDDEN", "Requested warehouse is outside authorized inventory scope");
    const restrictSalespersonHall = supplied.hideSupplier === true, maskCrossHall = restrictSalespersonHall && warehouse.hallId !== read.actor.hallId;
    checkedInventoryScope({ hallIds: [warehouse.hallId], warehouses: [warehouse], ...(restrictSalespersonHall ? { hideSupplier: true as const } : {}) });
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => activeInventoryLedgerRead(read.signal), label: "Inventory ledger", beforeWork: client => this.runtime27.assertReady(client, "ORDINARY_DOCUMENT_READ") }, async query => {
      const warehouses = await query(`/* inventory-ledger:warehouse */ SELECT w.id, w.hall_id, w.name FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id = w.hall_id WHERE w.id = $1::uuid AND w.hall_id = $2::uuid LIMIT 2`, [parameters.warehouseId, warehouse.hallId]);
      requireDomain(warehouses.rows.length > 0, "FORBIDDEN", "Authorized inventory warehouse is unavailable");
      const w = ledgerOne(warehouses); ledgerIntegrity(w.id === warehouse.id && w.hall_id === warehouse.hallId && w.name === warehouse.label, "Trusted warehouse/hall facts are stale");
      const skus = await query(`/* inventory-ledger:sku */ SELECT s.id, s.sku_code, p.id AS product_id, p.product_code, p.name AS product_name, s.color_id, c.name AS color_name, s.fit_id, f.code AS fit_code, f.name AS fit_name, p.size_group_id, g.name AS size_group_name, s.size_id, z.code AS size_code, z.name AS size_name, EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id) AS size_member FROM naijue_erp.sku s LEFT JOIN naijue_erp.product p ON p.id = s.product_id LEFT JOIN naijue_erp.color c ON c.id = s.color_id LEFT JOIN naijue_erp.fit f ON f.id = s.fit_id LEFT JOIN naijue_erp.size_group g ON g.id = p.size_group_id LEFT JOIN naijue_erp.size z ON z.id = s.size_id WHERE s.id = $1::uuid LIMIT 2`, [parameters.skuId]);
      requireDomain(skus.rows.length > 0, "SKU_NOT_FOUND", "Exact inventory SKU is unavailable");
      const s = ledgerOne(skus); ledgerIntegrity(s.id === parameters.skuId && booleanValue(s.size_member), "Invalid canonical SKU/size-group identity");
      const publication = (await query(`/* inventory-ledger:publication */ SELECT id, naijue_erp.standard_business_ready() AS ready FROM naijue_erp.import_batch WHERE status='IMPORTED' AND inventory_mode='CUTOFF_STOCK_BASELINE' AND mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1' AND completed_at IS NOT NULL ORDER BY id LIMIT 2`)).rows;
      requireDomain(publication.length === 1 && publication[0]!.ready === true, "INVENTORY_NOT_READY", "One completely published standard baseline is required");
      const batchId = ledgerId("operation", publication[0]!.id);
      const columns = `l.id, l.operation_id, l.event_kind, l.warehouse_id, l.sku_id, l.quantity_delta::text AS quantity_delta, l.quantity_before::text AS quantity_before, l.quantity_after::text AS quantity_after, l.source_sales_line_id, sl.sales_id AS source_sales_id, l.source_transfer_line_id, tl.transfer_id AS source_transfer_id, l.source_import_batch_id, l.endpoint, l.source_history_revision_id, l.source_history_sales_line_id, l.source_history_transfer_line_id, l.source_document_version, l.reverses_entry_id, l.baseline_anchor_operation_id, to_char(l.business_date, 'YYYY-MM-DD') AS business_date, to_char(l.posted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS posted_at`;
      const source = `FROM naijue_erp.inventory_ledger l JOIN naijue_erp.warehouse w ON w.id = l.warehouse_id LEFT JOIN naijue_erp.sales_line sl ON sl.id = l.source_sales_line_id LEFT JOIN naijue_erp.transfer_line tl ON tl.id = l.source_transfer_line_id`;
      const exactKey = "l.warehouse_id = $1::uuid AND w.hall_id = $2::uuid AND l.sku_id = $3::uuid";
      let rows: Row[], filteredTotal: string | undefined;
      if (parameters.page !== undefined) {
        const f = parameters.filter!;
        if (maskCrossHall && f.source !== "") { rows = []; filteredTotal = "0"; } else {
          const needsDocuments = f.businessType !== null || f.source !== "";
          const displayDate = `CASE WHEN l.event_kind='UNAPPROVE' THEN to_char(l.posted_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') ELSE to_char(l.business_date,'YYYY-MM-DD') END`;
          const displayBusinessType = `CASE WHEN l.event_kind='CUTOFF_BASELINE' THEN 'BASELINE' WHEN l.event_kind='UNAPPROVE' THEN 'UNAPPROVE' WHEN tl.id IS NOT NULL AND l.endpoint='TO' THEN 'TRANSFER_IN' WHEN tl.id IS NOT NULL AND l.endpoint='FROM' THEN 'TRANSFER_OUT' WHEN sh.business_type IN ('SALE','RETURN','EXCHANGE') THEN sh.business_type ELSE 'UNKNOWN' END`;
          const displaySourceNumber = restrictSalespersonHall && !maskCrossHall ? `CASE WHEN sl.id IS NOT NULL AND sh.hall_id IS DISTINCT FROM $2::uuid THEN NULL ELSE coalesce(sh.number,th.number) END` : "coalesce(sh.number,th.number)";
          const headers = "LEFT JOIN naijue_erp.sales_header sh ON sh.id=sl.sales_id LEFT JOIN naijue_erp.transfer_header th ON th.id=tl.transfer_id";
          const display = `SELECT ${columns}, sh.hall_id AS source_sales_hall_id, ${displayDate} AS display_date, ${displayBusinessType} AS display_business_type, ${displaySourceNumber} AS display_source_number, receipt.actor_account_id AS display_operator_account_id, operator_staff.name AS display_operator_name ${source} ${headers} LEFT JOIN naijue_erp.operation_receipt receipt ON receipt.id=l.operation_id AND receipt.status='COMMITTED' LEFT JOIN naijue_erp.user_account operator_account ON operator_account.id=receipt.actor_account_id LEFT JOIN naijue_erp.staff operator_staff ON operator_staff.id=operator_account.staff_id`;
          const result = (await query(`/* inventory-ledger:numbered-with-count */ WITH filter_facts AS (SELECT l.id, l.posted_at, ${displayDate} AS display_date, ${needsDocuments ? displayBusinessType : "NULL::text"} AS display_business_type, ${needsDocuments ? displaySourceNumber : "NULL::text"} AS display_source_number ${needsDocuments ? `${source} ${headers}` : "FROM naijue_erp.inventory_ledger l JOIN naijue_erp.warehouse w ON w.id=l.warehouse_id"} WHERE ${exactKey}), matching AS MATERIALIZED (SELECT id, posted_at FROM filter_facts WHERE ($4::date IS NULL OR display_date >= to_char($4::date,'YYYY-MM-DD')) AND ($5::date IS NULL OR display_date <= to_char($5::date,'YYYY-MM-DD')) AND ($6::text IS NULL OR display_business_type=$6::text) AND ($7::text='' OR strpos(lower(coalesce(display_source_number,'')),lower($7::text))>0)), page_keys AS MATERIALIZED (SELECT id,posted_at FROM matching ORDER BY posted_at DESC,id DESC LIMIT $8 OFFSET $9::bigint), page_rows AS (SELECT page_row.* FROM page_keys keys CROSS JOIN LATERAL (${display} WHERE ${exactKey} AND l.id=keys.id OFFSET 0) page_row) SELECT page_rows.*, totals.total FROM (SELECT count(*)::text AS total FROM matching) totals LEFT JOIN page_rows ON true ORDER BY page_rows.posted_at DESC, page_rows.id DESC`, [parameters.warehouseId, warehouse.hallId, parameters.skuId, f.dateFrom, f.dateTo, f.businessType, f.source, parameters.pageSize, ((BigInt(parameters.page) - 1n) * 20n).toString()])).rows;
          const total = result[0]?.total; ledgerIntegrity(typeof total === "string" && /^(0|[1-9]\d{0,127})$/.test(total), "Exact filtered inventory ledger total is unavailable");
          filteredTotal = total; rows = result.filter(row => row.id !== null);
        }
      } else {
        rows = (await query(`/* inventory-ledger:entries */ SELECT ${columns}${restrictSalespersonHall ? ", sh.hall_id AS source_sales_hall_id" : ""} ${source}${restrictSalespersonHall ? " LEFT JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id" : ""} WHERE ${exactKey} AND ($4::timestamptz IS NULL OR (l.posted_at, l.id) < ($4::timestamptz, $5::uuid)) ORDER BY l.posted_at DESC, l.id DESC LIMIT $6`, [parameters.warehouseId, warehouse.hallId, parameters.skuId, parameters.after?.postedAt ?? null, parameters.after?.entryId ?? null, parameters.pageSize + 1])).rows;
      }
      ledgerIntegrity(rows.length <= parameters.pageSize + 1 && rows.every(r => r.warehouse_id === parameters.warehouseId && r.sku_id === parameters.skuId), "Ledger facts exceeded bound or escaped key");
      const entries = rows.map(row => {
        const entry = decodeEntry(row, batchId);
        const balanceTransition = decodeInventoryLedgerBalancePair(row.quantity_before, row.quantity_after, { eventKind: entry.eventKind, sourceKind: entry.source.kind, quantityDelta: entry.quantityDelta }, () => { throw new DomainError("INVENTORY_INTEGRITY_FAILED", "Invalid recorded native inventory balance pair"); });
        const maskRow = restrictSalespersonHall && (maskCrossHall || (entry.source.kind === "SALES" && (read.actor.hallId === null || row.source_sales_hall_id !== read.actor.hallId)));
        return { ...entry, ...(maskRow ? { source: maskLedgerSource(entry.source) } : {}), ...(parameters.page !== undefined ? { display: displayEntry(row, balanceTransition, maskRow) } : {}) };
      });
      const visible = parameters.page !== undefined ? entries : entries.slice(0, parameters.pageSize), last = visible.at(-1);
      return { readReference: randomUUID(), readiness: "ready", data: { pageSize: parameters.pageSize, labelBasis: "CURRENT_REFERENCE", warehouse: { id: ledgerId("warehouse", w.id), hallId: ledgerId("hall", w.hall_id), label: stringValue(w.name) }, sku: { id: ledgerId("sku", s.id), code: stringValue(s.sku_code), product: { id: ledgerId("product", s.product_id), code: stringValue(s.product_code), name: stringValue(s.product_name) }, color: { id: ledgerId("color", s.color_id), label: stringValue(s.color_name) }, fit: { id: ledgerId("fit", s.fit_id), code: stringValue(s.fit_code), label: stringValue(s.fit_name) }, sizeGroup: { id: ledgerId("sizeGroup", s.size_group_id), label: stringValue(s.size_group_name) }, size: { id: ledgerId("size", s.size_id), code: s.size_code === null ? null : stringValue(s.size_code), label: stringValue(s.size_name) } }, entries: visible, nextCursor: parameters.page === undefined && entries.length > parameters.pageSize && last ? { postedAt: last.postedAt, entryId: last.id } : null, ...(parameters.page !== undefined ? { page: parameters.page, filteredTotal: filteredTotal! } : {}) } };
    });
  }
}
