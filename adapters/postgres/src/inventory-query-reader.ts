import { catalogueRetainedDeleteEnabled } from "./product-query-reader.ts";
import type { CatalogueRetainedDeleteCapability } from "./product-query-reader.ts";
import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { INVENTORY_MATRIX_CHUNK_MAX_UNITS, INVENTORY_PRODUCT_MAX_SIZES, INVENTORY_PRODUCT_MAX_VARIANTS, INVENTORY_TEXT_MAX_CHARS, INVENTORY_TOTAL_MAX_CHARS } from "../../../packages/application/src/inventory-query-contracts.ts";
import type { InventoryCandidatePage, InventoryCandidateQuery, InventoryQuery, InventoryQueryCandidate, InventoryQueryColorFit, InventoryQueryPage, InventoryPageRows, InventoryFilterTotal, InventoryQueryProduct, InventoryReadScope, InventoryReadSnapshot, InventoryScopedRead, InventorySelection, InventoryStockCell, InventoryStockTotal, InventoryOutputFrame, TrustedInventorySnapshotReader } from "../../../packages/application/src/inventory-query-contracts.ts";
import { checkedInventoryActor } from "../../../packages/application/src/inventory-query-service.ts";
import { checkedCandidateSnapshot, checkedInventorySnapshot, checkedInventoryTotalSnapshot } from "../../../packages/application/src/inventory-query-response.ts";
import { checkedInventoryScope, parseInventoryCandidateQuery, parseInventoryQuery, record } from "../../../packages/application/src/inventory-query-validation.ts";
import { COMPLETE_SCOPE_DECISION } from "../../../packages/application/src/inventory-cutoff-import.ts";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { EntityKind } from "../../../packages/domain/src/values.ts";
import { booleanValue, integerValue, quantityFromSql, stringValue, versionFromSql } from "./codec.ts";
import { decodeImportCheckpoint } from "./inventory-cutoff-import-store.ts";
import { GUARD_CAPABILITY, maintainedInventoryAvailable } from "./inventory-publication-guards.ts";
import { productSeasonArrayEnabled, productSeasonLabelJoin, type ProductSeasonArrayCapability } from "./product-query-reader.ts";
import { checkedNativeRuntime26Capability } from "../../../packages/application/src/native-import-schema-contract.ts";
import type { NativeRuntime26Capability } from "../../../packages/application/src/native-import-schema-contract.ts";
import { readInventoryKeyAdmissions } from "./inventory-key-admission-reader.ts";
import { checkedOrdinaryDocumentListOptions, type OrdinaryDocumentRuntime27Capability } from "./ordinary-document-list-reader.ts";

export interface PgInventoryQueryResult { readonly rows: Record<string, unknown>[]; readonly rowCount: number | null }
export interface PgInventoryQueryClient {
  query(text: string, values?: unknown[]): Promise<PgInventoryQueryResult>;
  release(error?: Error | boolean): void;
}
export interface PgInventoryQueryPool { connect(): Promise<PgInventoryQueryClient> }
type PgPoolCompatibility = Pool extends PgInventoryQueryPool ? true : never;
const pgPoolCompatibility: PgPoolCompatibility = true; void pgPoolCompatibility;
/** Technical response/work limits, not business catalogue maxima. Overflow fails the whole read. */
export const INVENTORY_READ_MAX_PAGE_SIZES = 50_000;
export const INVENTORY_READ_MAX_PAGE_SKUS = 50_000;
export const INVENTORY_READ_MAX_PAGE_BALANCES = 250_000;
export const INVENTORY_READ_MAX_MATRIX_UNITS = INVENTORY_MATRIX_CHUNK_MAX_UNITS;
type Query = (sql: string, values?: unknown[]) => Promise<PgInventoryQueryResult>;
type Row = Record<string, unknown>;
const id = (kind: EntityKind, value: unknown): string => entityId(kind, stringValue(value));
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
  // Reuse the public parser's ID, uniqueness, pagination and selection bounds without accepting labels as facts.
  const input = record(value, ["filter", "page", "pageSize"]);
  const filter = record(input.filter, ["productIds", "categoryIds", "warehouseIds", "supplierIds", "fitIds", "seasonIds"]);
  const selections = (value: unknown) => Array.isArray(value) ? value.map(id => ({ id, label: "native-id" })) : value;
  return parseInventoryQuery({ page: input.page, pageSize: input.pageSize, filter: {
    products: selections(filter.productIds), categories: selections(filter.categoryIds),
    warehouses: selections(filter.warehouseIds), suppliers: selections(filter.supplierIds), fits: selections(filter.fitIds), seasons: selections(filter.seasonIds)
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
  // Publication did the one full source/balance reconciliation. The immutable final receipt below is
  // constant-size evidence; do NOT materialize all W+SKU members or re-count source history per page.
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
async function verifyWarehouses(query: Query, scope: InventoryReadScope, batchId: string, runtime26?: NativeRuntime26Capability, runtime27 = false): Promise<void> {
  const rows = (await query(`/* inventory:warehouses */ SELECT w.id, w.hall_id, w.name,
    ${runtime27 ? '$3::uuid IS NOT NULL' : `EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = $3::uuid AND r.status = 'IMPORTED'
      AND r.target_type = 'WAREHOUSE' AND r.target_id = w.id)`} AS published
    FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id = w.hall_id
    WHERE w.id = ANY($1::uuid[]) AND w.hall_id = ANY($2::uuid[]) ORDER BY w.id LIMIT 1001`,
  [scope.warehouses.map(row => row.id), scope.hallIds, batchId])).rows;
  integrity(rows.length === scope.warehouses.length, "Authorized warehouse/hall facts are stale or unavailable");
  const seen = new Set<string>(), additional: string[] = [];
  const authorizedById = new Map<string, InventoryReadScope["warehouses"][number]>(scope.warehouses.map(warehouse => [warehouse.id, warehouse] as const));
  for (const row of rows) {
    const warehouseId = id("warehouse", row.id); const nativeHallId = id("hall", row.hall_id);
    const authorized = authorizedById.get(warehouseId);
    integrity(authorized && !seen.has(warehouseId) && authorized.hallId === nativeHallId && authorized.label === label(row.name), "Authorized warehouse identity or display facts differ from native data");
    if (!booleanValue(row.published)) {
      requireDomain(runtime26 !== undefined, "INVENTORY_NOT_READY", "Authorized warehouse is outside the completely published scope"); additional.push(warehouseId);
    }
    seen.add(warehouseId);
  }
  if (additional.length) {
    // A real retained SKU is only a qualification witness. It never replaces
    // a selected business SKU or supplies stock/identity to the DTO. Prefer the
    // cutoff member; an empty cutoff may instead have a native creation to prove.
    let witness = (await query(`/* inventory:admission-witness */ SELECT s.id FROM naijue_erp.import_record r
      JOIN naijue_erp.sku s ON s.id=r.target_id WHERE r.import_batch_id=$1::uuid AND r.status='IMPORTED' AND r.target_type='SKU'
      ORDER BY s.id LIMIT 1`, [batchId])).rows;
    let skuBasis: "CUTOFF_MEMBER" | "POST_CUTOFF_CREATED" = "CUTOFF_MEMBER", skuOperationId: string | null = null;
    if (witness.length === 0) {
      // This only locates a native candidate. The original public helper below
      // must prove its exact key, batch, basis and the same creation operation.
      witness = (await query(`/* inventory:native-admission-witness */ SELECT s.id,s.created_operation_id
        FROM naijue_erp.sku s WHERE s.created_operation_id IS NOT NULL ORDER BY s.id LIMIT 1`)).rows;
      skuBasis = "POST_CUTOFF_CREATED";
    }
    requireDomain(witness.length > 0, "INVENTORY_NOT_READY", "No retained native SKU witness is available for warehouse qualification"); integrity(witness.length === 1, "Invalid warehouse qualification witness");
    if (skuBasis === "POST_CUTOFF_CREATED") skuOperationId = id("operation", witness[0]!.created_operation_id);
    const skuId = id("sku", witness[0]!.id), decisions = await readInventoryKeyAdmissions({ query }, additional.map(warehouseId => ({ warehouseId, skuId })));
    for (const decision of decisions) { requireDomain(decision.admitted, "INVENTORY_NOT_READY", "New warehouse creation is not qualified"); integrity(decision.publishedBatchId === batchId && decision.warehouseBasis === "POST_CUTOFF_CREATED" && decision.skuBasis === skuBasis
      && (skuBasis === "CUTOFF_MEMBER" || decision.skuCreatedOperationId === skuOperationId), "New warehouse admission differs from its cutoff/creation witness"); }
  }
}

/** Fixed positions keep every warehouse/hall/filter/batch value parameterized across all set queries.
 * Catalogues have no hall ownership column: warehouse/hall intersection bounds the stock relation,
 * while the native product catalogue is shared. No stock-presence predicate hides zero-stock products. */
const catalog = (seasonArray: boolean) => `WITH published_scope AS (
  SELECT id FROM naijue_erp.import_batch WHERE id = $8::uuid AND status = 'IMPORTED' AND inventory_mode = 'CUTOFF_STOCK_BASELINE'
), authorized_warehouses AS (
  SELECT w.id,w.hall_id FROM naijue_erp.warehouse w WHERE w.id = ANY($1::uuid[]) AND w.hall_id = ANY($2::uuid[]) AND EXISTS (SELECT 1 FROM published_scope)
), matched_products AS (
  SELECT p.id, p.size_group_id FROM naijue_erp.product p WHERE EXISTS (SELECT 1 FROM authorized_warehouses)
    AND (cardinality($3::uuid[]) = 0 OR p.id = ANY($3::uuid[])) AND (cardinality($4::uuid[]) = 0 OR p.category_id = ANY($4::uuid[]) OR EXISTS (
      SELECT 1 FROM naijue_erp.product_category category WHERE category.id = p.category_id AND category.parent_id = ANY($4::uuid[])))
    AND (cardinality($5::uuid[]) = 0 OR p.supplier_id = ANY($5::uuid[]))
    AND (cardinality($7::uuid[]) = 0 OR ${seasonArray ? "p.season_ids && $7::uuid[]" : "p.season_id = ANY($7::uuid[])"})
    AND (cardinality($6::uuid[]) = 0 OR EXISTS (SELECT 1 FROM naijue_erp.sku sf WHERE sf.product_id = p.id AND sf.fit_id = ANY($6::uuid[])))
), filtered_skus AS (
  SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id, p.size_group_id FROM naijue_erp.sku s JOIN matched_products p ON p.id = s.product_id
    WHERE cardinality($6::uuid[]) = 0 OR s.fit_id = ANY($6::uuid[])
)`;
// The native runtime lease checks that import_batch and import_record have
// only the uniform publication policy. After readiness, that role can see
// every explicit key in the approved baseline, including malformed proofs
// that still have to go through the original native routine.
const cutoffProofSets = (warehouses: "authorized_warehouses" | "page_warehouses", skus: "stock_skus" | "page_skus", batch: "$5" | "$8", batchProof = false) => `
  , cutoff_baseline AS MATERIALIZED (
    SELECT id FROM naijue_erp.import_batch WHERE status='IMPORTED'
      AND inventory_mode='CUTOFF_STOCK_BASELINE' AND mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1'
      AND naijue_erp.standard_business_ready()
  ), sealed_cutoff AS MATERIALIZED (
    SELECT b.id FROM cutoff_baseline b WHERE b.id=${batch}::uuid AND (SELECT count(*) FROM cutoff_baseline)=1
      AND EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id=b.id AND r.target_id=b.id
        AND r.status='IMPORTED' AND r.target_type='IMPORT_BATCH'
        AND r.source_entity_type='STANDARD_BASELINE_APPROVAL' AND r.source_key='FINAL_BASELINE_SCOPE_V1')
  ), cutoff_warehouses AS MATERIALIZED (
    SELECT w.id FROM ${warehouses} w JOIN naijue_erp.hall h ON h.id=w.hall_id CROSS JOIN sealed_cutoff b
      WHERE EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id=b.id AND r.target_id=w.id
        AND r.status='IMPORTED' AND r.target_type='WAREHOUSE')
  ), cutoff_skus AS MATERIALIZED (
    SELECT s.id FROM ${skus} s JOIN naijue_erp.product p ON p.id=s.product_id
      JOIN naijue_erp.color c ON c.id=s.color_id JOIN naijue_erp.fit f ON f.id=s.fit_id JOIN naijue_erp.size z ON z.id=s.size_id
      JOIN naijue_erp.size_group_member m ON m.size_group_id=p.size_group_id AND m.size_id=s.size_id
      CROSS JOIN sealed_cutoff b WHERE EXISTS (SELECT 1 FROM naijue_erp.import_record r
        WHERE r.import_batch_id=b.id AND r.target_id=s.id AND r.status='IMPORTED' AND r.target_type='SKU')
  ), explicit_cutoff_keys AS MATERIALIZED (
    SELECT ${batchProof ? "DISTINCT " : ""}r.target_id FROM naijue_erp.import_record r JOIN ${batchProof ? "cutoff_baseline" : "sealed_cutoff"} b ON b.id=r.import_batch_id
    WHERE r.target_id IS NOT NULL AND r.status='IMPORTED' AND r.target_type='INVENTORY_KEY'
  )`;
// Hide only products whose applicable coordinates are all known zero. Leave
// the full original catalogue in scope for the separate integrity check.
const visibleStockProducts = `, candidate_zero_products AS MATERIALIZED (
  SELECT p.id FROM matched_products p
  WHERE EXISTS (SELECT 1 FROM filtered_skus s WHERE s.product_id=p.id)
    AND NOT EXISTS (
      SELECT 1 FROM filtered_skus s JOIN naijue_erp.inventory_balance b ON b.sku_id=s.id
      JOIN authorized_warehouses w ON w.id=b.warehouse_id
      WHERE s.product_id=p.id AND b.quantity IS DISTINCT FROM 0
    )
), stock_skus AS MATERIALIZED (
  SELECT s.* FROM filtered_skus s JOIN candidate_zero_products p ON p.id=s.product_id
) ${cutoffProofSets("authorized_warehouses", "stock_skus", "$8")},
unproven_products AS MATERIALIZED (
  SELECT DISTINCT s.product_id FROM stock_skus s CROSS JOIN authorized_warehouses w
  LEFT JOIN cutoff_warehouses cw ON cw.id=w.id LEFT JOIN cutoff_skus cs ON cs.id=s.id
  LEFT JOIN naijue_erp.inventory_balance b ON b.warehouse_id=w.id AND b.sku_id=s.id
  WHERE b.warehouse_id IS NULL AND CASE
    WHEN cw.id IS NOT NULL AND cs.id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM explicit_cutoff_keys k
                         WHERE k.target_id=naijue_erp.standard_inventory_key_id(w.id,s.id))
      THEN false
    ELSE naijue_erp.standard_inventory_key_proof(w.id,s.id)->>'state' IS DISTINCT FROM 'EXPLICIT_ZERO'
  END
), visible_products AS MATERIALIZED (
  SELECT p.id FROM matched_products p
  WHERE NOT EXISTS (SELECT 1 FROM candidate_zero_products z WHERE z.id=p.id)
    OR EXISTS (SELECT 1 FROM unproven_products u WHERE u.product_id=p.id)
)`;
function parameters(scope: InventoryReadScope, filter: InventoryQuery["filter"], batchId: string): unknown[] {
  return [scope.warehouses.map(row => row.id), scope.hallIds, filter.productIds, filter.categoryIds, filter.supplierIds, filter.fitIds, filter.seasonIds, batchId];
}
async function verifyAdditionalSkus(query: Query, prefix: string, values: unknown[], relation: "filtered_skus" | "candidate_skus"): Promise<void> {
  const warehouseId = (values[0] as readonly string[])[0]!, warehouseParameter = values.length + 1;
  // Keep the original SQL admission function authoritative over the WHOLE
  // requested scope. Return constant-size evidence, never ship1000 IDs back to
  // the process and query them again. No cross-account/snapshot cache is used.
  const row = one(await query(`/* inventory:additional-sku-qualification */ ${prefix}, uncovered_skus AS MATERIALIZED (
      SELECT s.id FROM ${relation} s WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.import_record r
        WHERE r.import_batch_id=$8::uuid AND r.status='IMPORTED' AND r.target_type='SKU' AND r.target_id=s.id)
    ), admission_decisions AS MATERIALIZED (
      SELECT a.* FROM uncovered_skus s LEFT JOIN LATERAL naijue_erp.inventory_key_admission($${warehouseParameter}::uuid,s.id) a ON true
    ) SELECT (SELECT count(*)::text FROM uncovered_skus) AS sku_count,
      (SELECT count(*)::text FROM admission_decisions) AS decision_count,
      coalesce((SELECT bool_and((a.admitted IS TRUE AND a.published_batch_id=$8::uuid
        AND a.warehouse_basis IN ('CUTOFF_MEMBER','POST_CUTOFF_CREATED')
        AND a.sku_basis='POST_CUTOFF_CREATED' AND a.sku_created_operation_id IS NOT NULL
        AND (a.warehouse_basis='CUTOFF_MEMBER' OR a.warehouse_created_operation_id IS NOT NULL)) IS TRUE)
        FROM admission_decisions a),false) AS all_admitted`, [...values, warehouseId]));
  const expected = count(row.sku_count), decisions = count(row.decision_count);
  integrity(expected > 0 && decisions === expected, "Uncovered SKU qualification returned incomplete decisions");
  requireDomain(booleanValue(row.all_admitted), "INVENTORY_NOT_READY", "New SKU creation is not qualified for the complete requested scope");
}

type CatalogStatus = { exactTotal: number; allMatchesTotal: InventoryStockTotal };
const NATIVE_STOCK_WAREHOUSE_BATCH = 18;
async function catalogStatus(query: Query, values: unknown[], seasonArray: boolean, runtime26?: NativeRuntime26Capability, retainedDelete = false, runtime27 = false, pageSkuIds: readonly string[] = [], maintained = false): Promise<CatalogStatus> {
  // The certificate covers all explicit keys, balances and ledger markers. Count
  // implicit sealed zeros algebraically, then subtract known keys outside that
  // seal; never expand the off-page warehouse × SKU matrix to count unknowns.
  if (maintained) return (await catalogStatusGroup(query, values, seasonArray, runtime26, retainedDelete, runtime27, pageSkuIds, false, true))!;
  const warehouses = values[0] as readonly string[];
  if (!runtime27 || warehouses.length <= NATIVE_STOCK_WAREHOUSE_BATCH) {
    return (await catalogStatusGroup(query, values, seasonArray, runtime26, retainedDelete, runtime27, pageSkuIds))!;
  }
  // Sum existing balances directly only if this snapshot proves there is
  // no explicit baseline key without a current balance and the requested
  // dimensions are fully sealed. No out-of-scope balances are consulted.
  const sealed = await catalogStatusGroup(query, values, seasonArray, runtime26, retainedDelete, runtime27, pageSkuIds, true);
  if (sealed) return sealed;
  // Spread disjoint warehouse groups over statements on the same RR client.
  // Each group covers the same filtered catalogue; only its stock totals add.
  let exactTotal: number | undefined, quantity = 0n, unknown = 0;
  for (let offset = 0; offset < warehouses.length; offset += NATIVE_STOCK_WAREHOUSE_BATCH) {
    const group = warehouses.slice(offset, offset + NATIVE_STOCK_WAREHOUSE_BATCH);
    const result = (await catalogStatusGroup(query, [group, ...values.slice(1)], seasonArray, runtime26, retainedDelete, runtime27, pageSkuIds))!;
    exactTotal ??= result.exactTotal;
    integrity(result.exactTotal === exactTotal, "Filtered catalogue changed between warehouse groups");
    quantity += aggregate(result.allMatchesTotal.knownQuantity);
    unknown += result.allMatchesTotal.unknownCells;
  }
  integrity(exactTotal !== undefined && Number.isSafeInteger(unknown), "Inventory totals cannot be represented by the native DTO");
  return { exactTotal, allMatchesTotal: total(quantity, unknown) };
}
async function catalogStatusGroup(query: Query, values: unknown[], seasonArray: boolean, runtime26: NativeRuntime26Capability | undefined, retainedDelete: boolean, runtime27: boolean, pageSkuIds: readonly string[], sealedOnly = false, maintained = false, batchProof = false): Promise<CatalogStatus | undefined> {
  const excludePage = runtime27 && pageSkuIds.length > 0;
  const row = one(await query(`/* inventory:${sealedOnly ? "catalog-sealed-status" : "catalog-status"} */ ${catalog(seasonArray)}${runtime27 ? `, stock_skus AS MATERIALIZED (
      SELECT s.* FROM filtered_skus s ${excludePage ? "WHERE NOT (s.id = ANY($9::uuid[]))" : ""}
    ) ${cutoffProofSets("authorized_warehouses", "stock_skus", "$8", batchProof)}${maintained ? `, maintained_facts AS (
      SELECT coalesce(bool_or(
        (k.balance_present AND (k.ledger_entries<=0 OR k.quantity IS NULL OR k.version IS NULL OR k.version<=0 OR k.last_operation_id IS NULL))
        OR (NOT k.balance_present AND (k.ledger_entries<>0 OR k.quantity IS NOT NULL OR k.version IS NOT NULL OR k.last_operation_id IS NOT NULL OR k.proof_state='NONZERO'))
      ),false) AS invalid_balance,
        count(*) FILTER(WHERE (k.balance_present OR k.proof_state='EXPLICIT_ZERO') AND (cw.id IS NULL OR cs.id IS NULL)) AS known_outside_seal,
        coalesce(sum(k.quantity) FILTER(WHERE k.balance_present),0)::text AS quantity
      FROM naijue_erp.inventory_maintained_key_v1 k
      JOIN authorized_warehouses w ON w.id=k.warehouse_id JOIN stock_skus s ON s.id=k.sku_id
      LEFT JOIN cutoff_warehouses cw ON cw.id=w.id LEFT JOIN cutoff_skus cs ON cs.id=s.id
    ), stock_summary AS (
      SELECT invalid_balance,quantity,(
        (SELECT count(*) FROM authorized_warehouses)*(SELECT count(*) FROM stock_skus)
        - (SELECT count(*) FROM cutoff_warehouses)*(SELECT count(*) FROM cutoff_skus)
        - known_outside_seal
      )::text AS unknown_count FROM maintained_facts
    )` : `${sealedOnly ? `, current_key_ids AS MATERIALIZED (
      SELECT naijue_erp.standard_inventory_key_id(b.warehouse_id,b.sku_id) AS id
      FROM naijue_erp.inventory_balance b JOIN authorized_warehouses w ON w.id=b.warehouse_id
    ), sealed_coverage AS MATERIALIZED (
      SELECT CASE WHEN EXISTS (SELECT 1 FROM sealed_cutoff)
        AND (SELECT count(*) FROM cutoff_warehouses) = (SELECT count(*) FROM authorized_warehouses)
        AND (SELECT count(*) FROM cutoff_skus) = (SELECT count(*) FROM stock_skus)
      THEN NOT EXISTS (
        SELECT target_id FROM explicit_cutoff_keys
        EXCEPT SELECT id FROM current_key_ids
      ) ELSE false END AS complete
    )` : ""}, stored AS MATERIALIZED (
      SELECT b.warehouse_id,b.sku_id,b.quantity,b.version,b.last_operation_id
      FROM naijue_erp.inventory_balance b JOIN authorized_warehouses w ON w.id=b.warehouse_id JOIN stock_skus s ON s.id=b.sku_id
    ), posted AS MATERIALIZED (
      SELECT DISTINCT l.warehouse_id,l.sku_id FROM naijue_erp.inventory_ledger l
      JOIN authorized_warehouses w ON w.id=l.warehouse_id JOIN stock_skus s ON s.id=l.sku_id
    )${sealedOnly ? "" : `, missing AS MATERIALIZED (
      SELECT w.id warehouse_id,s.id sku_id,${batchProof ? "cw.id IS NOT NULL AND cs.id IS NOT NULL AS sealed, naijue_erp.standard_inventory_key_id(w.id,s.id)" : "CASE WHEN cw.id IS NOT NULL AND cs.id IS NOT NULL THEN naijue_erp.standard_inventory_key_id(w.id,s.id) END"} explicit_id
      FROM authorized_warehouses w CROSS JOIN stock_skus s
      LEFT JOIN cutoff_warehouses cw ON cw.id=w.id LEFT JOIN cutoff_skus cs ON cs.id=s.id
      WHERE NOT EXISTS (SELECT 1 FROM stored b WHERE b.warehouse_id=w.id AND b.sku_id=s.id)
    ), missing_states AS MATERIALIZED (
      ${batchProof ? `SELECT CASE WHEN k.target_id IS NOT NULL THEN naijue_erp.standard_inventory_key_proof(m.warehouse_id,m.sku_id)->>'state'
        WHEN m.sealed THEN 'EXPLICIT_ZERO' ELSE 'UNKNOWN' END AS state
      FROM missing m LEFT JOIN explicit_cutoff_keys k ON k.target_id=m.explicit_id` : `SELECT CASE WHEN explicit_id IS NOT NULL AND explicit_id NOT IN (SELECT target_id FROM explicit_cutoff_keys)
        THEN 'EXPLICIT_ZERO' ELSE naijue_erp.standard_inventory_key_proof(warehouse_id,sku_id)->>'state' END AS state FROM missing`}
    )`}, stock_summary AS (
      SELECT ${sealedOnly ? `
        EXISTS (SELECT 1 FROM stored b WHERE b.quantity IS NULL OR b.version IS NULL OR b.version<=0 OR b.last_operation_id IS NULL)
        OR EXISTS (
          (SELECT warehouse_id,sku_id FROM stored EXCEPT SELECT warehouse_id,sku_id FROM posted)
          UNION ALL
          (SELECT warehouse_id,sku_id FROM posted EXCEPT SELECT warehouse_id,sku_id FROM stored)
        )` : `EXISTS (SELECT 1 FROM missing_states WHERE state IS NULL OR state NOT IN ('UNKNOWN','EXPLICIT_ZERO'))
        OR EXISTS (SELECT 1 FROM stored b WHERE b.quantity IS NULL OR b.version IS NULL OR b.version<=0 OR b.last_operation_id IS NULL)
        OR EXISTS ((SELECT warehouse_id,sku_id FROM stored EXCEPT SELECT warehouse_id,sku_id FROM posted)
          UNION ALL (SELECT warehouse_id,sku_id FROM posted EXCEPT SELECT warehouse_id,sku_id FROM stored))`} AS invalid_balance,
        ${sealedOnly ? "'0'::text" : "(SELECT count(*)::text FROM missing_states WHERE state IS DISTINCT FROM 'EXPLICIT_ZERO')"} AS unknown_count,
        (SELECT coalesce(sum(quantity),0)::text FROM stored) AS quantity
    )`}` : ''}
    SELECT ${sealedOnly ? "(SELECT complete FROM sealed_coverage) AS sealed_coverage," : ""} (SELECT count(*)::text FROM matched_products) AS exact_total,
    ${retainedDelete ? `EXISTS (SELECT 1 FROM naijue_erp.product_category child LEFT JOIN naijue_erp.product_category parent ON parent.id = child.parent_id
      WHERE child.parent_id IS NOT NULL AND child.deleted_at IS NULL
        AND (parent.id IS NULL OR parent.deleted_at IS NOT NULL OR parent.parent_id IS NOT NULL)) AS invalid_category_tree` : `EXISTS (SELECT 1 FROM naijue_erp.product_category child JOIN naijue_erp.product_category parent ON parent.id = child.parent_id
      WHERE parent.parent_id IS NOT NULL) AS invalid_category_tree`},
    EXISTS (SELECT 1 FROM matched_products p WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id)) AS missing_sizes,
    ${runtime27 ? 'false' : `EXISTS (SELECT 1 FROM filtered_skus s WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.import_record r
      WHERE r.import_batch_id = $8::uuid AND r.status = 'IMPORTED' AND r.target_type = 'SKU' AND r.target_id = s.id))`} AS uncovered_sku,
    EXISTS (SELECT 1 FROM filtered_skus s WHERE NOT EXISTS (
      SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = s.size_group_id AND m.size_id = s.size_id)) AS invalid_sku_size,
    ${runtime27 ? `(SELECT invalid_balance FROM stock_summary)` : `EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b JOIN filtered_skus s ON s.id = b.sku_id
      JOIN authorized_warehouses w ON w.id = b.warehouse_id WHERE b.version <= 0 OR b.last_operation_id IS NULL)`} AS invalid_balance,
    ${runtime27 ? `(SELECT unknown_count FROM stock_summary)` : "'0'::text"} AS unknown_count,
    ${runtime27 ? '(SELECT quantity FROM stock_summary)' : `(SELECT coalesce(sum(b.quantity), 0)::text FROM naijue_erp.inventory_balance b
      JOIN filtered_skus s ON s.id = b.sku_id JOIN authorized_warehouses w ON w.id = b.warehouse_id)`} AS quantity`, excludePage ? [...values, pageSkuIds] : values));
  if (sealedOnly && !booleanValue(row.sealed_coverage)) return;
  // This is over the WHOLE requested filter, never just the visible product IDs.
  if (booleanValue(row.uncovered_sku)) {
    requireDomain(runtime26 !== undefined, "INVENTORY_NOT_READY", "Filtered catalogue contains SKU identities outside the published complete scope");
    await verifyAdditionalSkus(query, catalog(seasonArray), values, "filtered_skus");
  }
  integrity(!booleanValue(row.invalid_category_tree) && !booleanValue(row.missing_sizes) && !booleanValue(row.invalid_sku_size) && !booleanValue(row.invalid_balance), "Filtered native inventory facts are inconsistent");
  return { exactTotal: count(row.exact_total), allMatchesTotal: total(aggregate(row.quantity), runtime27 ? count(row.unknown_count) : 0) };
}
/** Candidate options do not return stock or infer any absent balance. Validate only the returned
 * native IDs and the catalogue relationships they denote, never broad off-search stock readiness. */
async function verifyCandidateMembership(query: Query, values: unknown[], kind: InventoryCandidateQuery["kind"], ids: readonly string[], seasonArray: boolean, runtime26?: NativeRuntime26Capability, runtime27 = false): Promise<void> {
  if (ids.length === 0 || kind === "warehouse" || kind === "category") return;
  const target = { product: "p.id = ANY($9::uuid[])",
    supplier: "native.supplier_id = ANY($9::uuid[])", season: seasonArray ? "native.season_ids && $9::uuid[]" : "native.season_id = ANY($9::uuid[])",
    fit: "EXISTS (SELECT 1 FROM naijue_erp.sku actual WHERE actual.product_id = p.id AND actual.fit_id = ANY($9::uuid[]))" }[kind];
  const fit = kind === "fit" ? "WHERE s.fit_id = ANY($9::uuid[])" : "";
  const candidateScope = `${catalog(seasonArray)}, candidate_products AS (
    SELECT p.id, p.size_group_id FROM matched_products p JOIN naijue_erp.product native ON native.id = p.id WHERE ${target}
  ), candidate_skus AS (
    SELECT s.id, s.product_id, s.size_id FROM naijue_erp.sku s JOIN candidate_products p ON p.id = s.product_id ${fit}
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
  if (booleanValue(row.uncovered_sku)) {
    requireDomain(runtime26 !== undefined, "INVENTORY_NOT_READY", "Returned candidate denotes SKU identities outside the published scope");
    await verifyAdditionalSkus(query, candidateScope, [...values, ids], "candidate_skus");
  }
  integrity(!booleanValue(row.missing_sizes) && !booleanValue(row.invalid_category_tree) && !booleanValue(row.invalid_sku_size), "Returned native candidate catalogue relationships are inconsistent");
}

interface ProductFacts { readonly row: Row; readonly id: string; readonly groupId: string; readonly sizes: InventorySelection[]; readonly sizeIds: Set<string>; readonly skus: SkuFacts[] }
interface SkuFacts { readonly id: string; readonly color: InventorySelection; readonly fit: InventorySelection; readonly sizeId: string }
function pageProducts(productRows: readonly Row[], sizeRows: readonly Row[], skuRows: readonly Row[], balanceRows: readonly Row[], scope: InventoryReadScope, runtime27 = false): InventoryQueryProduct[] {
  const products = new Map<string, ProductFacts>();
  for (const row of productRows) {
    const productId = id("product", row.id); integrity(!products.has(productId), "Repeated native product identity");
    products.set(productId, { row, id: productId, groupId: id("sizeGroup", row.size_group_id), sizes: [], sizeIds: new Set(), skus: [] });
  }
  for (const row of sizeRows) {
    const product = products.get(id("product", row.product_id)); const sizeId = id("size", row.size_id);
    integrity(product && product.groupId === id("sizeGroup", row.size_group_id) && !product.sizeIds.has(sizeId), "Invalid page size-group membership");
    integerValue(row.display_order); product.sizeIds.add(sizeId); product.sizes.push({ id: sizeId, label: label(row.size_name) });
  }
  const skuIds = new Set<string>(); const coordinates = new Set<string>();
  for (const row of skuRows) {
    const product = products.get(id("product", row.product_id)); const skuId = id("sku", row.id); const sizeId = id("size", row.size_id);
    const color = { id: id("color", row.color_id), label: label(row.color_name) }; const fit = { id: id("fit", row.fit_id), label: label(row.fit_name) };
    const coordinate = JSON.stringify([product?.id, color.id, fit.id, sizeId]);
    integrity(product && product.sizeIds.has(sizeId) && !skuIds.has(skuId) && !coordinates.has(coordinate), "Native SKU identity or coordinate is inconsistent");
    skuIds.add(skuId); coordinates.add(coordinate); product.skus.push({ id: skuId, color, fit, sizeId });
  }
  // Keep the exact value until the output cell needs its canonical decimal text.
  const balances = new Map<string, Map<string, bigint | null>>(scope.warehouses.map(warehouse => [warehouse.id, new Map<string, bigint | null>()] as const));
  for (const row of balanceRows) {
    const warehouseId = id("warehouse", row.warehouse_id); const skuId = id("sku", row.sku_id); const warehouseBalances = balances.get(warehouseId);
    pageIntegrity(warehouseBalances && skuIds.has(skuId) && !warehouseBalances.has(skuId), "KEY_IDENTITY", "Page balance is outside its requested formal key");
    if (runtime27) {
      pageIntegrity(typeof row.balance_present === "boolean" && typeof row.ledger_present === "boolean", "STOCK_PRESENCE", "Missing exact stock presence evidence");
      if (!row.balance_present) {
        pageIntegrity(row.ledger_present === false, "MISSING_BALANCE_LEDGER", "Native ledger exists without the expected stored balance");
        pageIntegrity(row.quantity === null && row.version === null && row.last_operation_id === null &&
          ["UNKNOWN", "EXPLICIT_ZERO"].includes(String(row.zero_proof_state)), "MISSING_BALANCE_PROOF", "Missing balance conflicts with its native key proof");
        warehouseBalances.set(skuId, row.zero_proof_state === "EXPLICIT_ZERO" ? 0n : null);
        continue;
      }
      pageIntegrity(row.ledger_present === true, "STORED_BALANCE_NO_LEDGER", "Stored balance has no native ledger");
    }
    try {
      versionFromSql(row.version); id("operation", row.last_operation_id);
      warehouseBalances.set(skuId, quantityFromSql(row.quantity));
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      throw new InventoryPageCheckError("STORED_BALANCE_VALUE", error.code, error.message);
    }
  }
  let units = 0;
  return [...products.values()].map(product => {
    integrity(product.sizes.length > 0, "Native product size columns are unavailable"); bounded(product.sizes, INVENTORY_PRODUCT_MAX_SIZES);
    const variants = new Map<string, { color: InventorySelection; fit: InventorySelection; skus: Map<string, string> }>();
    for (const sku of product.skus) {
      const key = `${sku.color.id}:${sku.fit.id}`; const previous = variants.get(key);
      if (previous) {
        integrity(previous.color.label === sku.color.label && previous.fit.label === sku.fit.label, "Native specification labels are inconsistent");
        previous.skus.set(sku.sizeId, sku.id);
      } else variants.set(key, { color: sku.color, fit: sku.fit, skus: new Map([[sku.sizeId, sku.id]]) });
    }
    bounded([...variants.keys()], INVENTORY_PRODUCT_MAX_VARIANTS);
    units += 1 + product.sizes.length + variants.size * (1 + scope.warehouses.length * (1 + product.sizes.length));
    bounded({ length: units }, INVENTORY_READ_MAX_MATRIX_UNITS);
    const productSizeSums = product.sizes.map(() => 0n), productSizeUnknown = product.sizes.map(() => 0); let productSum = 0n, productUnknown = 0;
    const colorFits: InventoryQueryColorFit[] = [...variants.values()].map(variant => {
      const variantSizeSums = product.sizes.map(() => 0n), variantSizeUnknown = product.sizes.map(() => 0); let variantSum = 0n, variantUnknown = 0;
      const rows = scope.warehouses.map(warehouse => {
        const warehouseBalances = balances.get(warehouse.id)!;
        const cells: Record<string, InventoryStockCell> = {}; let sum = 0n, unknown = 0;
        for (let sizeIndex = 0; sizeIndex < product.sizes.length; sizeIndex++) {
          const size = product.sizes[sizeIndex]!; const skuId = variant.skus.get(size.id);
          if (skuId === undefined) cells[size.id] = { state: "not-applicable" };
          else {
            // Runtime 27 adds only individually proven sparse zeros to this map.
            const stored = warehouseBalances.get(skuId);
            if (runtime27 && stored == null) { cells[size.id] = { state: "unknown", skuId }; unknown++; variantSizeUnknown[sizeIndex] = variantSizeUnknown[sizeIndex]! + 1; }
            else { const exact = stored ?? 0n; cells[size.id] = { state: "known", skuId, quantity: exact === 0n ? "0" : exact.toString() };
              sum += exact; variantSizeSums[sizeIndex] = variantSizeSums[sizeIndex]! + exact; }
          }
        }
        variantSum += sum; variantUnknown += unknown;
        return { warehouse: { id: warehouse.id, label: warehouse.label }, cells, total: total(sum, unknown) };
      });
      const sizeTotals = Object.fromEntries(product.sizes.map((size, index) => {
        const sum = variantSizeSums[index]!, unknown = variantSizeUnknown[index]!; productSizeSums[index] = productSizeSums[index]! + sum; productSizeUnknown[index] = productSizeUnknown[index]! + unknown;
        return [size.id, total(sum, unknown)];
      }));
      productSum += variantSum; productUnknown += variantUnknown;
      return { color: variant.color, fit: variant.fit, rows, sizeTotals, total: total(variantSum, variantUnknown) };
    });
    return { id: product.id, code: label(product.row.product_code), name: label(product.row.name), categoryLabel: label(product.row.category_name),
      supplierLabel: product.row.supplier_name === null ? "" : label(product.row.supplier_name), seasonLabel: product.row.season_name === null ? "" : label(product.row.season_name),
      sizeGroup: { id: product.groupId, label: label(product.row.size_group_name) }, sizes: product.sizes, colorFits,
      sizeTotals: Object.fromEntries(product.sizes.map((size, index) => [size.id, total(productSizeSums[index]!, productSizeUnknown[index]!)])), total: total(productSum, productUnknown) };
  });
}

const productSelection = (seasonArray: boolean) => `SELECT p.id, p.product_code, p.name, p.size_group_id, g.name AS size_group_name, c.name AS category_name,
          su.name AS supplier_name, se.name AS season_name FROM matched_products mp JOIN naijue_erp.product p ON p.id = mp.id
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
  observeCoverage?: (progress: InventoryPageCoverage) => void, useMaintainedPage = false, batchProof = false): Promise<{ matrices: InventoryQueryProduct[]; skuIds: string[]; maintained: boolean }> {
  bounded(products, input.pageSize); const pageIds = products.map(row => id("product", row.id));
  let sizes: Row[] = []; let skus: Row[] = []; let balances: Row[] = []; let skuIds: string[] = []; let maintained = false;
  if (pageIds.length) {
    sizes = (await query(`/* inventory:sizes */ SELECT p.id AS product_id, p.size_group_id, m.size_id, s.name AS size_name, m.display_order
      FROM naijue_erp.product p JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id
      JOIN naijue_erp.size s ON s.id = m.size_id WHERE p.id = ANY($1::uuid[])
      ORDER BY p.id, m.display_order, s.id LIMIT $2`, [pageIds, INVENTORY_READ_MAX_PAGE_SIZES + 1])).rows;
    bounded(sizes, INVENTORY_READ_MAX_PAGE_SIZES);
    skus = (await query(`/* inventory:skus */ SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id, c.name AS color_name, f.name AS fit_name
      FROM naijue_erp.sku s JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id
      JOIN naijue_erp.product p ON p.id = s.product_id LEFT JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = s.size_id
      WHERE s.product_id = ANY($1::uuid[]) AND (cardinality($2::uuid[]) = 0 OR s.fit_id = ANY($2::uuid[]))
      ORDER BY p.id, c.code COLLATE "C", c.id, f.code COLLATE "C", f.id, m.display_order, s.size_id, s.id LIMIT $3`,
    [pageIds, input.filter.fitIds, INVENTORY_READ_MAX_PAGE_SKUS + 1])).rows;
    bounded(skus, INVENTORY_READ_MAX_PAGE_SKUS); skuIds = skus.map(row => id("sku", row.id));
    maintained = useMaintainedPage && runtime27 && skuIds.length > 0 && scope.warehouses.length > 0
      && await maintainedInventoryAvailable(query, batchId);
    // Resolve the RLS-visible warehouses and current-page SKU identities once in the RR snapshot.
    // Otherwise PostgreSQL may rescan sku (including its readiness policy) for each warehouse.
    // Keep balance and ledger probes on the pair indexes instead of scanning unrelated stock.
    // OFFSET 0 keeps the balance probe correlated without truncating inconsistent rows.
    // A scalar NOT IN can rescan the entire explicit-key set for every qualifying
    // missing pair when its subplan cannot be hashed. Join the deduplicated set
    // instead, so PostgreSQL can use a spillable hash join or a merge join.
    // Keep the original zero-proof fallback and exact per-pair coverage.
    balances = (await query(runtime27 ? `/* inventory:balances */
      WITH page_warehouses AS MATERIALIZED (
        SELECT id,hall_id FROM naijue_erp.warehouse WHERE id=ANY($1::uuid[]) AND hall_id=ANY($2::uuid[])
      ), page_skus AS MATERIALIZED (
        SELECT id,product_id,color_id,fit_id,size_id FROM naijue_erp.sku WHERE id=ANY($3::uuid[])
      ) ${cutoffProofSets("page_warehouses", "page_skus", "$5", batchProof)}, page_explicit_cutoff_keys AS MATERIALIZED (
        SELECT DISTINCT target_id FROM explicit_cutoff_keys
      )
      SELECT w.id warehouse_id,s.id sku_id,b.quantity::text,b.version,b.last_operation_id,
        ${maintained ? "coalesce(b.balance_present,false)" : "b.warehouse_id IS NOT NULL"} balance_present,
        CASE WHEN ${maintained ? "b.balance_present" : "b.warehouse_id IS NOT NULL"} THEN NULL
          ${maintained ? "WHEN b.proof_state IS NOT NULL THEN b.proof_state" : ""}
          ${batchProof ? "WHEN explicit.target_id IS NULL THEN CASE WHEN cw.id IS NOT NULL AND cs.id IS NOT NULL THEN 'EXPLICIT_ZERO' ELSE 'UNKNOWN' END" : "WHEN cw.id IS NOT NULL AND cs.id IS NOT NULL AND explicit.target_id IS NULL THEN 'EXPLICIT_ZERO'"}
          ELSE naijue_erp.standard_inventory_key_proof(w.id,s.id)->>'state' END zero_proof_state,
        ${maintained ? "coalesce(b.ledger_entries,0)>0" : "coalesce(ledger.present,false)"} ledger_present
      FROM page_warehouses w CROSS JOIN page_skus s
      LEFT JOIN cutoff_warehouses cw ON cw.id=w.id LEFT JOIN cutoff_skus cs ON cs.id=s.id
      ${maintained ? "LEFT JOIN naijue_erp.inventory_maintained_key_v1 b ON b.warehouse_id=w.id AND b.sku_id=s.id" : `LEFT JOIN LATERAL (
        SELECT x.warehouse_id,x.quantity,x.version,x.last_operation_id FROM naijue_erp.inventory_balance x
        WHERE x.warehouse_id=w.id AND x.sku_id=s.id OFFSET 0
      ) b ON true
      LEFT JOIN LATERAL (
        SELECT true present FROM naijue_erp.inventory_ledger l
        WHERE l.warehouse_id=w.id AND l.sku_id=s.id LIMIT 1
      ) ledger ON true`}
      LEFT JOIN page_explicit_cutoff_keys explicit ON explicit.target_id=CASE
        WHEN ${maintained ? "NOT coalesce(b.balance_present,false) AND b.proof_state IS NULL" : "b.warehouse_id IS NULL"} ${batchProof ? "" : "AND cw.id IS NOT NULL AND cs.id IS NOT NULL"}
        THEN naijue_erp.standard_inventory_key_id(w.id,s.id) END
      ORDER BY w.id,s.id LIMIT $4` : `/* inventory:balances */
      SELECT b.warehouse_id, b.sku_id, b.quantity::text, b.version, b.last_operation_id FROM naijue_erp.inventory_balance b
      JOIN naijue_erp.warehouse w ON w.id = b.warehouse_id
      WHERE w.id = ANY($1::uuid[]) AND w.hall_id = ANY($2::uuid[]) AND b.sku_id = ANY($3::uuid[])
      ORDER BY b.warehouse_id, b.sku_id LIMIT $4`,
    [scope.warehouses.map(warehouse => warehouse.id), scope.hallIds, skuIds, INVENTORY_READ_MAX_PAGE_BALANCES + 1, ...(runtime27 ? [batchId] : [])])).rows;
    if (observeCoverage) observeCoverage(pageCoverage(scope.warehouses, skuIds, balances));
    bounded(balances, INVENTORY_READ_MAX_PAGE_BALANCES);
    if (runtime27) pageIntegrity(balances.length === skuIds.length * scope.warehouses.length, "KEY_COVERAGE", "Page stock evidence does not cover every exact warehouse/SKU");
  }
  if (!pageIds.length && observeCoverage) observeCoverage(pageCoverage(scope.warehouses, skuIds, balances));
  try {
    return { matrices: pageProducts(products, sizes, skus, balances, scope, runtime27), skuIds, maintained };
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
  private readonly runtime26: NativeRuntime26Capability | undefined;
  private readonly runtime27: OrdinaryDocumentRuntime27Capability | undefined;
  private readonly observePageCheck: ((error: InventoryPageCheckError) => void) | undefined;
  private readonly observeProgress: ((progress: InventoryQueryProgress) => void) | undefined;
  constructor(pool: PgInventoryQueryPool, seasonArray: ProductSeasonArrayCapability | null = null, runtime26?: NativeRuntime26Capability, retainedDelete: CatalogueRetainedDeleteCapability | null = null, runtime27?: OrdinaryDocumentRuntime27Capability, observePageCheck?: (error: InventoryPageCheckError) => void, observeProgress?: (progress: InventoryQueryProgress) => void) {
    this.observePageCheck = observePageCheck;
    this.observeProgress = observeProgress;
    if (typeof pool?.connect !== "function") throw new TypeError("Inventory query reader requires an explicit PostgreSQL pool");
    if (runtime26 && runtime27) throw new TypeError("Conflicting inventory runtime profiles");
    this.runtime27 = runtime27 ? checkedOrdinaryDocumentListOptions({profile:"source-confirmed-unified-native-v1",runtime27}).runtime27 : undefined;
    this.retainedDelete = catalogueRetainedDeleteEnabled(pool, retainedDelete);
    this.pool = pool; this.seasonArray = productSeasonArrayEnabled(pool, seasonArray); this.runtime26 = checkedNativeRuntime26Capability(runtime26);
  }
  private async snapshot<T>(signal: AbortSignal, work: (query: Query) => Promise<T>): Promise<T> {
    active(signal); const client = await this.pool.connect(); let began = false; let committing = false; let committed = false; let discard: Error | undefined;
    const query: Query = (sql, values = []) => { active(signal); return client.query(sql, values); };
    try {
      active(signal); await query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); began = true;
      if (this.runtime26) { await this.runtime26.assertReady(client, "INVENTORY_ADMISSION"); active(signal); }
      if (this.runtime27) { await this.runtime27.assertReady(client, "ORDINARY_DOCUMENT_READ"); active(signal); }
      const result = await work(query); active(signal); committing = true; await query("COMMIT"); committed = true; active(signal); return result;
    } catch (error) {
      if (error instanceof InventoryPageCheckError) {
        try { this.observePageCheck?.(error); } catch { /* Diagnostics must not alter rollback or response behavior. */ }
      }
      if (!committed && (!began || committing)) discard = error instanceof Error ? error : new Error("Inventory snapshot failed");
      // An attempted COMMIT has an unknown outcome; discard it, never issue a second transaction-ending command.
      // A confirmed COMMIT followed by cancellation only suppresses the response; the connection is healthy.
      if (began && !committing) try { await client.query("ROLLBACK"); } catch (rollbackError) {
        discard = rollbackError instanceof Error ? rollbackError : new Error("Inventory rollback failed");
        throw new AggregateError([error, rollbackError], "Inventory read and rollback failed; connection discarded");
      }
      throw error;
    } finally { client.release(discard); }
  }
  private async *streamSnapshot<T>(signal: AbortSignal, work: (query: Query) => AsyncIterable<T>): AsyncIterable<T> {
    active(signal); const client = await this.pool.connect(); let began = false, committing = false, committed = false;
    let discard: Error | undefined, failure: unknown;
    const query: Query = (sql, values = []) => { active(signal); return client.query(sql, values); };
    try {
      active(signal); await query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); began = true;
      if (this.runtime26) { await this.runtime26.assertReady(client, "INVENTORY_ADMISSION"); active(signal); }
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
    let completion: Extract<InventoryOutputFrame, { kind: "complete" }> | undefined; const runtime26 = this.runtime26, retainedDelete = this.retainedDelete, runtime27 = !!this.runtime27;
    yield* this.streamSnapshot<InventoryOutputFrame>(read.signal, async function* (query) {
      const batchId = await publishedBatch(query, runtime27); await verifyWarehouses(query, scope, batchId, runtime26, runtime27);
      const values = parameters(scope, input.filter, batchId);
      const full = await catalogStatus(query, values, seasonArray, runtime26, retainedDelete, runtime27);
      const visibility = runtime27 ? visibleStockProducts : "";
      const exactTotal = runtime27
        ? count(one(await query(`/* inventory:output-visible-count */ ${catalog(seasonArray)}${visibility}
            SELECT count(*)::text AS exact_total FROM visible_products`, values)).exact_total)
        : full.exactTotal;
      integrity(exactTotal <= full.exactTotal, "Visible inventory exceeds the matched catalogue");
      const status = { exactTotal, allMatchesTotal: full.allMatchesTotal }, readReference = `inventory:${randomUUID()}`;
      const warehouseLabels = scope.warehouses.map(w => w.label);
      yield { kind: "summary", readReference, exactTotalProducts: status.exactTotal, warehouseLabels, allMatchesTotal: status.allMatchesTotal };
      let countProducts = 0, sum = 0n, unknown = 0, lastCode: Buffer | null = null, lastId: string | null = null;
      const pageSource = `${catalog(seasonArray)}${visibility} ${productSelection(seasonArray)}
        ${runtime27 ? "JOIN visible_products visible ON visible.id=p.id" : ""} ORDER BY p.product_code COLLATE "C",p.id`;
      const cursor = status.exactTotal > 100;
      // For multi-batch output, let PostgreSQL reuse the ordered catalogue plan in
      // this transaction. The non-holdable cursor is closed by COMMIT or ROLLBACK.
      if (cursor) await query(`/* inventory:output-cursor */ DECLARE inventory_output_products NO SCROLL CURSOR FOR ${pageSource}`, values);
      while (countProducts < status.exactTotal) {
        const products = (await (cursor
          ? query("/* inventory:output-products */ FETCH FORWARD 100 FROM inventory_output_products")
          : query(`/* inventory:output-products */ ${pageSource} LIMIT $9`, [...values, 100]))).rows;
        const pageInput = { ...input, page: countProducts / 100 + 1 }, { matrices } = await productMatrices(query, products, input, scope, batchId, runtime27);
        const page = checkedInventorySnapshot({ readReference, readiness: "ready", data: { page: pageInput.page, pageSize: 100, exactTotalProducts: status.exactTotal,
          products: matrices, warehouseLabels, allMatchesTotal: status.allMatchesTotal, readReference } }, pageInput, scope).data;
        for (const product of page.products) {
          const code = Buffer.from(product.code);
          if (lastCode !== null) { const order = Buffer.compare(lastCode, code); integrity(order < 0 || order === 0 && lastId! < product.id, "Inventory output product order did not advance"); }
          lastCode = code; lastId = product.id; countProducts++; sum += BigInt(product.total.knownQuantity); unknown += product.total.unknownCells;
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
    return this.runtime27 ? this.inventoryPage(read, true) : this.readInventory(read);
  }
  private inventoryPage(read: InventoryScopedRead<InventoryQuery>, pageOnly: false): Promise<InventoryReadSnapshot<InventoryQueryPage>>;
  private inventoryPage(read: InventoryScopedRead<InventoryQuery>, pageOnly: true): Promise<InventoryReadSnapshot<InventoryPageRows>>;
  private async inventoryPage(read: InventoryScopedRead<InventoryQuery>, pageOnly: boolean): Promise<InventoryReadSnapshot<InventoryPageRows>> {
    checkedInventoryActor(read.actor); const input = checkedParameters(read.parameters); const scope = inventoryScope(read.scope, input);
    const progress = this.observeProgress;
    const observe = progress && ((sample: InventoryQueryProgress) => {
      try { progress(sample); } catch { /* Operational diagnostics must not affect the inventory read. */ }
    });
    observe?.(false);
    return this.snapshot(read.signal, async query => {
      const batchId = await publishedBatch(query, !!this.runtime27); await verifyWarehouses(query, scope, batchId, this.runtime26, !!this.runtime27);
      const values = parameters(scope, input.filter, batchId);
      const totalsQuery: Query = observe ? (sql, parameters) => {
        active(read.signal);
        observe(true);
        return query(sql, parameters);
      } : query;
      let status = this.runtime27 ? undefined : await catalogStatus(totalsQuery, values, this.seasonArray, this.runtime26, this.retainedDelete);
      const pageParameters = [...values, input.pageSize, String((input.page - 1) * input.pageSize)];
      let products: Row[], visibleTotal: number | undefined;
      if (this.runtime27) {
        const page = one(await query(`/* inventory:products */ ${catalog(this.seasonArray)}${visibleStockProducts},
          page_products AS (
            ${productSelection(this.seasonArray)} JOIN visible_products visible ON visible.id=p.id
            ORDER BY p.product_code COLLATE "C", p.id LIMIT $9 OFFSET $10::bigint
          )
          SELECT (SELECT count(*)::text FROM visible_products) AS exact_total,
            coalesce(jsonb_agg(page_products ORDER BY product_code COLLATE "C", id),'[]'::jsonb) AS page_rows
          FROM page_products`, pageParameters));
        visibleTotal = count(page.exact_total);
        integrity(Array.isArray(page.page_rows), "Invalid visible inventory page");
        products = page.page_rows as Row[];
      } else {
        products = (await query(`/* inventory:products */ ${catalog(this.seasonArray)}
          ${productSelection(this.seasonArray)}
          ORDER BY p.product_code COLLATE "C", p.id LIMIT $9 OFFSET $10::bigint`, pageParameters)).rows;
      }
      const { matrices, skuIds, maintained } = await productMatrices(query, products, input, scope, batchId, !!this.runtime27, observe, true, pageOnly);
      if (pageOnly) {
        const readReference = `inventory:${randomUUID()}`;
        return checkedInventorySnapshot({ readReference, readiness: "ready", data: { page: input.page, pageSize: input.pageSize,
          exactTotalProducts: visibleTotal, products: matrices, warehouseLabels: scope.warehouses.map(w => w.label), readReference } }, input, scope, true);
      }
      if (!status) {
        // Both partitions are read and qualified within one RR snapshot. The
        // global catalogue checks still cover all matched products and SKUs.
        const rest = await catalogStatus(totalsQuery, values, this.seasonArray, this.runtime26, this.retainedDelete, true, skuIds, maintained);
        let sum = aggregate(rest.allMatchesTotal.knownQuantity), unknown = rest.allMatchesTotal.unknownCells;
        for (const product of matrices) { sum += aggregate(product.total.knownQuantity); unknown += product.total.unknownCells; }
        integrity(Number.isSafeInteger(unknown), "Inventory count cannot be represented by the native DTO");
        status = { exactTotal: rest.exactTotal, allMatchesTotal: total(sum, unknown) };
      }
      const readReference = `inventory:${randomUUID()}`;
      return checkedInventorySnapshot({ readReference, readiness: "ready", data: { page: input.page, pageSize: input.pageSize, exactTotalProducts: visibleTotal ?? status.exactTotal,
        products: matrices, warehouseLabels: scope.warehouses.map(row => row.label), allMatchesTotal: status.allMatchesTotal, readReference } }, input, scope);
    });
  }
  async readTotal(read: InventoryScopedRead<InventoryQuery>): Promise<InventoryReadSnapshot<InventoryFilterTotal>> {
    checkedInventoryActor(read.actor); const input = checkedParameters(read.parameters); const scope = inventoryScope(read.scope, input);
    return this.snapshot(read.signal, async query => {
      const native = !!this.runtime27;
      const batchId = await publishedBatch(query, native);
      await verifyWarehouses(query, scope, batchId, this.runtime26, native);
      const values = parameters(scope, input.filter, batchId);
      const readReference = `inventory-total:${randomUUID()}`;
      let allMatchesTotal: InventoryStockTotal;
      if (!native) {
        allMatchesTotal = (await catalogStatus(query, values, this.seasonArray, this.runtime26, this.retainedDelete)).allMatchesTotal;
      } else {
        // Bound per-statement work and reuse one RR snapshot and one pool slot.
        let sum = 0n, unknown = 0;
        for (let i = 0; i < scope.warehouses.length; i += NATIVE_STOCK_WAREHOUSE_BATCH) {
          const warehouses = scope.warehouses.slice(i, i + NATIVE_STOCK_WAREHOUSE_BATCH).map(w => w.id);
          const group = (await catalogStatusGroup(query, [warehouses, ...values.slice(1)],
            this.seasonArray, this.runtime26, this.retainedDelete, true, [], false, false, true))!;
          sum += aggregate(group.allMatchesTotal.knownQuantity); unknown += group.allMatchesTotal.unknownCells;
        }
        integrity(Number.isSafeInteger(unknown), "Inventory count cannot be represented by the native DTO");
        allMatchesTotal = total(sum, unknown);
      }
      return checkedInventoryTotalSnapshot({ readReference, readiness: "ready", data: { allMatchesTotal } });
    });
  }
  async readCandidates(read: InventoryScopedRead<InventoryCandidateQuery>): Promise<InventoryReadSnapshot<InventoryCandidatePage>> {
    checkedInventoryActor(read.actor); const input = parseInventoryCandidateQuery(read.parameters); const scope = checkedInventoryScope(read.scope);
    if (input.kind === "warehouse") requireDomain(input.selectedIds.every(id => scope.warehouses.some(warehouse => warehouse.id === id)), "FORBIDDEN", "Selected warehouse is outside authorized inventory scope");
    return this.snapshot(read.signal, async query => {
      const batchId = await publishedBatch(query, !!this.runtime27); await verifyWarehouses(query, scope, batchId, this.runtime26, !!this.runtime27);
      const filter: InventoryQuery["filter"] = { productIds: [], categoryIds: input.kind === "category" || input.kind === "warehouse" ? [] : input.categoryIds,
        warehouseIds: [], supplierIds: [], fitIds: [], seasonIds: [] };
      const values = parameters(scope, filter, batchId);
      const source = candidateSource(input.kind, this.seasonArray, this.retainedDelete); values.push(input.search);
      const pageValues = [...values, 20, String((input.page - 1) * 20)];
      let exactTotal: number, rows: Row[];
      if (this.runtime27) {
        // Share the qualified candidate IDs, while leaving label hydration and
        // relationship checks bounded to the same twenty rows as before.
        const page = one(await query(`/* inventory:candidates-with-count */ ${catalog(this.seasonArray)},
          qualified_candidates AS MATERIALIZED (SELECT r.id ${source.from} WHERE ${source.where})
          SELECT (SELECT count(*)::text FROM qualified_candidates) AS exact_total,
            ARRAY(SELECT to_jsonb(candidate_page) FROM (
              SELECT ${source.columns} ${source.from}
              JOIN qualified_candidates q ON q.id=r.id
              ORDER BY ${source.order} LIMIT $10 OFFSET $11::bigint
            ) candidate_page) AS candidate_rows`, pageValues));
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
      const items: InventoryQueryCandidate[] = rows.map(row => ({ id: id(input.kind, row.id), label: label(row.label),
        ...(row.disabled === null ? {} : { disabled: booleanValue(row.disabled) }),
        ...(row.parent_label === null ? {} : { parentLabel: label(row.parent_label) }),
        ...(row.depth === undefined ? {} : { depth: integerValue(row.depth) as 0 | 1 }),
        ...(input.kind === "product" ? { code: label(row.code), name: label(row.name) } : {}),
        ...(input.kind === "category" ? { parentId: row.parent_id === null ? null : id("category", row.parent_id) } : {}) }));
      await verifyCandidateMembership(query, values.slice(0, 8), input.kind, items.map(item => item.id), this.seasonArray, this.runtime26, !!this.runtime27);
      return checkedCandidateSnapshot({ readReference: `inventory:${randomUUID()}`, readiness: "ready", data: { items, exactTotal, page: input.page } }, input, scope);
    });
  }
}
interface CandidateSource { readonly columns: string; readonly from: string; readonly where: string; readonly order: string }
function candidateSource(kind: InventoryCandidateQuery["kind"], seasonArray: boolean, retainedDelete: boolean): CandidateSource {
  switch (kind) {
    case "warehouse": return { columns: "r.id, r.name AS label, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.warehouse r JOIN authorized_warehouses w ON w.id = r.id",
      where: "strpos(r.name, $9::text) > 0", order: "array_position($1::uuid[], r.id), r.id" };
    case "product": return { columns: "r.id, r.product_code || ' ' || r.name AS label, r.product_code AS code, r.name, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.product r JOIN matched_products p ON p.id = r.id",
      where: "(strpos(r.product_code, $9::text) > 0 OR strpos(r.name, $9::text) > 0 OR strpos(r.system_item_code, $9::text) > 0)", order: 'r.product_code COLLATE "C", r.id' };
    case "category": return { columns: `r.id, r.name AS label, r.parent_id, NULL::boolean AS disabled, parent.name AS parent_label, CASE WHEN r.parent_id IS NULL THEN 0 ELSE 1 END AS depth, (r.parent_id IS NULL OR (parent.id IS NOT NULL AND parent.parent_id IS NULL${retainedDelete ? " AND parent.deleted_at IS NULL" : ""})) AS category_valid`, from: "FROM naijue_erp.product_category r LEFT JOIN naijue_erp.product_category parent ON parent.id = r.parent_id",
      where: `${retainedDelete ? "r.deleted_at IS NULL AND " : ""}EXISTS (SELECT 1 FROM authorized_warehouses) AND strpos(r.name, $9::text) > 0`, order: 'r.display_order, r.name COLLATE "C", r.id' };
    case "fit": return { columns: "r.id, r.name AS label, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.fit r",
      where: "EXISTS (SELECT 1 FROM filtered_skus s WHERE s.fit_id = r.id) AND (strpos(r.code, $9::text) > 0 OR strpos(r.name, $9::text) > 0)", order: 'r.code COLLATE "C", r.id' };
    case "supplier": return { columns: "r.id, r.name AS label, NOT r.enabled AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.supplier r",
      where: "EXISTS (SELECT 1 FROM matched_products p JOIN naijue_erp.product native ON native.id = p.id WHERE native.supplier_id = r.id) AND (strpos(r.code, $9::text) > 0 OR strpos(r.name, $9::text) > 0)", order: 'r.code COLLATE "C", r.id' };
    case "season": return { columns: "r.id, r.name AS label, NULL::boolean AS disabled, NULL::text AS parent_label", from: "FROM naijue_erp.season r",
      where: `EXISTS (SELECT 1 FROM matched_products p JOIN naijue_erp.product native ON native.id = p.id WHERE ${seasonArray ? "r.id = ANY(native.season_ids)" : "native.season_id = r.id"}) AND (strpos(r.code, $9::text) > 0 OR strpos(r.name, $9::text) > 0)`, order: 'r.display_order, r.code COLLATE "C", r.id' };
    default: throw new DomainError("INVALID_INVENTORY_INPUT", "Unsupported inventory candidate kind");
  }
}
