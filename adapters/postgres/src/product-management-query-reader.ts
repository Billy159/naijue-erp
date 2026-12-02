import { acquireReadClient, awaitRead } from './cancellable-read.ts';
import type { ProductManagementCandidate, ProductManagementCandidateKind, ProductManagementCandidatePage, ProductManagementCandidateQuery,
  ProductManagementListPage, ProductManagementListQuery, ProductManagementReadGrant, ProductManagementScopedRead,
  TrustedProductManagementSnapshotReader } from "../../../packages/application/src/product-management-query-ports.ts";
import { activeProductManagementRead, checkedProductManagementCandidatePage, checkedProductManagementGrant, checkedProductManagementListPage,
  parseProductManagementCandidateQuery, parseProductManagementListQuery } from "../../../packages/application/src/product-management-query-validation.ts";
import { checkedProductActor } from "../../../packages/application/src/product-query-validation.ts";
import { COMPLETE_SCOPE_DECISION } from "../../../packages/application/src/inventory-cutoff-import.ts";
import { checkedNativeRuntime26Capability, type NativeRuntime26Capability } from "../../../packages/application/src/native-import-schema-contract.ts";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import { booleanValue, integerValue, nullableString, stringValue } from "./codec.ts";
import { decodeImportCheckpoint } from "./inventory-cutoff-import-store.ts";
import { GUARD_CAPABILITY } from "./inventory-publication-guards.ts";
import type { PgProductQueryClient, PgProductQueryPool, PgProductQueryResult } from "./product-query-reader.ts";
import { catalogueRetainedDeleteEnabled, productSeasonArrayEnabled, productSeasonLabelJoin, type ProductSeasonArrayCapability, type CatalogueRetainedDeleteCapability } from "./product-query-reader.ts";
import { checkedOrdinaryDocumentListOptions, type OrdinaryDocumentRuntime27Capability } from "./ordinary-document-list-reader.ts";

export type PgProductManagementQueryPool = PgProductQueryPool;
type Query = (sql: string, values?: unknown[]) => Promise<PgProductQueryResult>;
type Row = Record<string, unknown>;
function integrity(condition: unknown, message: string): asserts condition { requireDomain(condition, "PRODUCT_MANAGEMENT_INTEGRITY_FAILED", message); }
function one(rows: readonly Row[]): Row { integrity(rows.length === 1, "Expected one product management evidence row"); return rows[0]!; }
function count(value: unknown): number {
  const text = stringValue(value); integrity(/^(?:0|[1-9]\d*)$/.test(text) && BigInt(text) <= BigInt(Number.MAX_SAFE_INTEGER), "Invalid exact product count"); return Number(text);
}
function scopeValues(grant: ProductManagementReadGrant): unknown[] { return [grant.kind === "all", grant.kind === "products" ? grant.productIds : []]; }
const scope = (retainedDelete: boolean) => `WITH authorized_products AS (SELECT p.* FROM naijue_erp.product p WHERE ${retainedDelete ? "p.deleted_at IS NULL AND " : ""}($1::boolean OR p.id = ANY($2::uuid[])))`;
const matched = (retainedDelete: boolean, seasonArray: boolean) => `${scope(retainedDelete)}, matched_products AS (SELECT p.* FROM authorized_products p
  WHERE (cardinality($3::uuid[]) = 0 OR p.id = ANY($3::uuid[]))
  AND (cardinality($4::uuid[]) = 0 OR p.category_id = ANY($4::uuid[]) OR EXISTS (
    SELECT 1 FROM naijue_erp.product_category c WHERE c.id = p.category_id AND c.parent_id = ANY($4::uuid[])))
  AND (cardinality($5::integer[]) = 0 OR p.year = ANY($5::integer[]))
  AND (cardinality($6::uuid[]) = 0 OR ${seasonArray ? "p.season_ids && $6::uuid[]" : "p.season_id = ANY($6::uuid[])"})
  AND (cardinality($7::uuid[]) = 0 OR p.supplier_id = ANY($7::uuid[]))
  AND (cardinality($8::uuid[]) = 0 OR EXISTS (SELECT 1 FROM naijue_erp.sku s WHERE s.product_id = p.id AND s.fit_id = ANY($8::uuid[])))
  AND (cardinality($9::text[]) = 0 OR p.thickness = ANY($9::text[]))
  AND (cardinality($10::text[]) = 0 OR p.collar_pants_type = ANY($10::text[])))`;
function listValues(grant: ProductManagementReadGrant, parameters: ProductManagementListQuery): unknown[] {
  const f = parameters.filter; return [...scopeValues(grant), f.productIds, f.categoryIds, f.years, f.seasonIds, f.supplierIds, f.fitIds, f.thicknesses, f.shapeCodes];
}
/** Reuses the existing complete cutoff publication contract, not a new readiness flag or fixture.
 * Checks the ENTIRE matched product scope and ALL native warehouses before any absence becomes 0.
 * A catalogue-only read never executes this inventory path. */
async function stockReadiness(query: Query, values: unknown[], matchedSql: string, runtime26?: NativeRuntime26Capability): Promise<void> {
  const rows = (await query(`/* product-management:publication */ SELECT b.id, b.checkpoint, b.completed_at IS NOT NULL AS completed,
    EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = b.id AND r.status = 'IMPORTED'
      AND r.target_type = 'IMPORT_BATCH' AND r.target_id = b.id AND r.source_entity_type = 'INVENTORY_SCOPE_APPROVAL'
      AND r.source_key = 'FINAL_COMPLETE_SCOPE' AND r.decision_reason = $1 AND r.source_record_hash = b.source_hash
      AND r.source_file_ref = b.source_manifest_ref) AS final_approval
    FROM naijue_erp.import_batch b WHERE b.status = 'IMPORTED' AND b.inventory_mode = 'CUTOFF_STOCK_BASELINE' ORDER BY b.id LIMIT 2`, [COMPLETE_SCOPE_DECISION])).rows;
  requireDomain(rows.length > 0, "PRODUCT_MANAGEMENT_STOCK_NOT_READY", "Complete all-warehouse inventory publication is unavailable");
  integrity(rows.length === 1, "Multiple published inventory scopes");
  const publication = rows[0]!, batchId = entityId("operation", stringValue(publication.id));
  integrity(booleanValue(publication.completed) && booleanValue(publication.final_approval), "Final complete inventory approval is unavailable");
  const checkpoint = decodeImportCheckpoint(publication.checkpoint);
  integrity(checkpoint.sequence > 0 && Object.entries(checkpoint.expected).every(([key, expected]) => checkpoint.counts[key as keyof typeof checkpoint.counts] === expected)
    && checkpoint.cursor === Object.values(checkpoint.counts).reduce((sum, amount) => sum + amount, 0), "Published inventory checkpoint is incomplete");
  integrity(booleanValue(one((await query(GUARD_CAPABILITY)).rows).integrity_guards_present), "Sparse inventory guards are unavailable");
  const row = one((await query(`/* product-management:stock-coverage */ ${matchedSql}
    SELECT EXISTS (SELECT 1 FROM naijue_erp.warehouse w WHERE NOT EXISTS (
      SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = $11::uuid AND r.status = 'IMPORTED' AND r.target_type = 'WAREHOUSE' AND r.target_id = w.id)) AS uncovered_warehouse,
    EXISTS (SELECT 1 FROM naijue_erp.sku s JOIN matched_products p ON p.id = s.product_id WHERE NOT EXISTS (
      SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = $11::uuid AND r.status = 'IMPORTED' AND r.target_type = 'SKU' AND r.target_id = s.id)) AS uncovered_sku,
    EXISTS (SELECT 1 FROM naijue_erp.sku s JOIN matched_products p ON p.id = s.product_id WHERE NOT EXISTS (
      SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id)) AS invalid_size,
    EXISTS (SELECT 1 FROM matched_products p WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id)) AS missing_sizes,
    EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b JOIN naijue_erp.sku s ON s.id = b.sku_id JOIN matched_products p ON p.id = s.product_id
      WHERE b.version <= 0 OR b.last_operation_id IS NULL) AS invalid_balance`, [...values, batchId])).rows);
  const additionalWarehouses = booleanValue(row.uncovered_warehouse), additionalSkus = booleanValue(row.uncovered_sku);
  if (additionalWarehouses || additionalSkus) {
    requireDomain(runtime26 !== undefined, "PRODUCT_MANAGEMENT_STOCK_NOT_READY", "Requested all-warehouse stock is outside the complete published scope");
    await stockAdditions(query, values, matchedSql, batchId, additionalWarehouses, additionalSkus);
  }
  integrity(!booleanValue(row.invalid_size) && !booleanValue(row.missing_sizes) && !booleanValue(row.invalid_balance), "Native inventory facts are inconsistent");
}
/** Ordinary V27 treats absent balance rows as unknown, never as zero. Check
 * native consistency for the authorized rows just selected in this snapshot. */
async function ordinaryStockIntegrity(query: Query, ids: readonly string[]): Promise<void> {
  const row = one((await query(`/* product-management:ordinary-stock-coverage */
    WITH page_products AS (SELECT p.id, p.size_group_id FROM naijue_erp.product p WHERE p.id = ANY($1::uuid[]))
    SELECT EXISTS (SELECT 1 FROM naijue_erp.sku s JOIN page_products p ON p.id=s.product_id WHERE NOT EXISTS (
      SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id=p.size_group_id AND m.size_id=s.size_id)) AS invalid_size,
    EXISTS (SELECT 1 FROM page_products p WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id=p.size_group_id)) AS missing_sizes,
    EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b JOIN naijue_erp.sku s ON s.id=b.sku_id JOIN page_products p ON p.id=s.product_id
      WHERE b.version <= 0 OR b.last_operation_id IS NULL) AS invalid_balance`, [ids])).rows);
  integrity(!booleanValue(row.invalid_size) && !booleanValue(row.missing_sizes) && !booleanValue(row.invalid_balance), "Native inventory facts are inconsistent");
}
/** SQL return columns are typed UUID/boolean/text. Preserve the original admission DTO's
 * nullable basis and native-operation checks before accepting any success decision. */
const admissionShape = `a.admitted IS NOT NULL
  AND (a.warehouse_basis IS NULL OR a.warehouse_basis IN ('CUTOFF_MEMBER','POST_CUTOFF_CREATED'))
  AND (a.sku_basis IS NULL OR a.sku_basis IN ('CUTOFF_MEMBER','POST_CUTOFF_CREATED'))
  AND (a.warehouse_basis IS DISTINCT FROM 'POST_CUTOFF_CREATED' OR a.warehouse_created_operation_id IS NOT NULL)
  AND (a.sku_basis IS DISTINCT FROM 'POST_CUTOFF_CREATED' OR a.sku_created_operation_id IS NOT NULL)
  AND (NOT a.admitted OR (a.published_batch_id IS NOT NULL AND a.warehouse_basis IS NOT NULL AND a.sku_basis IS NOT NULL))`;
function stockAdditionEvidence(rows: readonly Row[]): void {
  const row = one(rows);
  integrity(typeof row.identity_count === "string" && (row.first_issue === null || row.first_issue === "INTEGRITY" || row.first_issue === "NOT_READY"), "Malformed native inventory admission aggregate");
  integrity(/^[1-9]\d*$/.test(row.identity_count), "A nonempty exact uncovered native identity set is required");
  integrity(row.first_issue !== "INTEGRITY", "Native admission evidence, creation basis or witness is inconsistent");
  requireDomain(row.first_issue !== "NOT_READY", "PRODUCT_MANAGEMENT_STOCK_NOT_READY", "New native inventory creation is not qualified");
}
/** Qualify the same complete non-cutoff dimensions through the original public SQL decision.
 * One real opposite-dimension witness avoids a warehouses × SKUs expansion. SQL aggregates
 * exact per-key evidence; no uncovered identity batches are transferred to the application.
 * The first returned evidence issue preserves the old 1000-key batch/shape/key order.
 * All SQL keys may still be evaluated: a later SQL exception can preempt an earlier
 * returned denial, unlike old early-stop batches. Both reject, never publish zero.
 * This bounds roundtrips, not per-key PostgreSQL work or measured query latency. */
async function stockAdditions(query: Query, values: unknown[], matchedSql: string, batchId: string, warehouses: boolean, skus: boolean): Promise<void> {
  if (warehouses) {
    let witness = (await query(`/* product-management:stock-sku-witness */ SELECT s.id FROM naijue_erp.import_record r
      JOIN naijue_erp.sku s ON s.id=r.target_id WHERE r.import_batch_id=$1::uuid AND r.status='IMPORTED' AND r.target_type='SKU'
      ORDER BY s.id LIMIT 1`, [batchId])).rows;
    let basis: "CUTOFF_MEMBER" | "POST_CUTOFF_CREATED" = "CUTOFF_MEMBER", operationId: string | null = null;
    if (!witness.length) {
      witness = (await query(`/* product-management:stock-native-sku-witness */ SELECT s.id,s.created_operation_id
        FROM naijue_erp.sku s WHERE s.created_operation_id IS NOT NULL ORDER BY s.id LIMIT 1`)).rows;
      basis = "POST_CUTOFF_CREATED";
    }
    requireDomain(witness.length > 0, "PRODUCT_MANAGEMENT_STOCK_NOT_READY", "No retained native SKU witness is available for warehouse qualification");
    const sku = one(witness), skuId = entityId("sku", stringValue(sku.id));
    if (basis === "POST_CUTOFF_CREATED") operationId = entityId("operation", stringValue(sku.created_operation_id));
    stockAdditionEvidence((await query(`/* product-management:stock-additional-warehouse-proof */ WITH uncovered AS MATERIALIZED (
      SELECT w.id,row_number() OVER (ORDER BY w.id) AS ordinal FROM naijue_erp.warehouse w WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.import_record r
        WHERE r.import_batch_id=$1::uuid AND r.status='IMPORTED' AND r.target_type='WAREHOUSE' AND r.target_id=w.id)
    ), decisions AS MATERIALIZED (
      SELECT u.ordinal,(u.ordinal-1)/1000 AS legacy_batch,d.* FROM uncovered u CROSS JOIN LATERAL (
        SELECT count(*) AS decision_count,coalesce(bool_and((${admissionShape}) IS TRUE),false) AS shape_ok,
          coalesce(bool_and(a.admitted IS TRUE),false) AS admitted,
          coalesce(bool_and((a.published_batch_id=$1::uuid AND a.warehouse_basis='POST_CUTOFF_CREATED'
            AND a.sku_basis=$3::text AND ($3::text='CUTOFF_MEMBER' OR a.sku_created_operation_id=$4::uuid)) IS TRUE),false) AS scope_ok
        FROM naijue_erp.inventory_key_admission(u.id,$2::uuid) a
      ) d
    ), issues AS (
      SELECT ordinal,legacy_batch,CASE WHEN decision_count<>1 OR shape_ok IS NOT TRUE THEN 0 ELSE 1 END AS shape_priority,
        CASE WHEN decision_count<>1 OR shape_ok IS NOT TRUE THEN 'INTEGRITY'
          WHEN admitted IS NOT TRUE THEN 'NOT_READY' WHEN scope_ok IS NOT TRUE THEN 'INTEGRITY' END AS issue FROM decisions
    ) SELECT (SELECT count(*)::text FROM uncovered) AS identity_count,
      (SELECT issue FROM issues WHERE issue IS NOT NULL ORDER BY legacy_batch,shape_priority,ordinal LIMIT 1) AS first_issue`, [batchId, skuId, basis, operationId])).rows);
  }
  if (skus) {
    const warehouseId = entityId("warehouse", stringValue(one((await query(`/* product-management:stock-warehouse-witness */ SELECT id FROM naijue_erp.warehouse ORDER BY id LIMIT 1`)).rows).id));
    stockAdditionEvidence((await query(`/* product-management:stock-additional-sku-proof */ ${matchedSql}, uncovered AS MATERIALIZED (
      SELECT s.id,row_number() OVER (ORDER BY s.id) AS ordinal FROM naijue_erp.sku s JOIN matched_products p ON p.id=s.product_id WHERE NOT EXISTS (
        SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id=$11::uuid AND r.status='IMPORTED' AND r.target_type='SKU' AND r.target_id=s.id)
    ), decisions AS MATERIALIZED (
      SELECT u.ordinal,(u.ordinal-1)/1000 AS legacy_batch,d.* FROM uncovered u CROSS JOIN LATERAL (
        SELECT count(*) AS decision_count,coalesce(bool_and((${admissionShape}) IS TRUE),false) AS shape_ok,
          coalesce(bool_and(a.admitted IS TRUE),false) AS admitted,
          coalesce(bool_and((a.published_batch_id=$11::uuid AND a.sku_basis='POST_CUTOFF_CREATED') IS TRUE),false) AS scope_ok
        FROM naijue_erp.inventory_key_admission($12::uuid,u.id) a
      ) d
    ), issues AS (
      SELECT ordinal,legacy_batch,CASE WHEN decision_count<>1 OR shape_ok IS NOT TRUE THEN 0 ELSE 1 END AS shape_priority,
        CASE WHEN decision_count<>1 OR shape_ok IS NOT TRUE THEN 'INTEGRITY'
          WHEN admitted IS NOT TRUE THEN 'NOT_READY' WHEN scope_ok IS NOT TRUE THEN 'INTEGRITY' END AS issue FROM decisions
    ) SELECT (SELECT count(*)::text FROM uncovered) AS identity_count,
      (SELECT issue FROM issues WHERE issue IS NOT NULL ORDER BY legacy_batch,shape_priority,ordinal LIMIT 1) AS first_issue`, [...values, batchId, warehouseId])).rows);
  }
}
/** Native schema has no product created_at. Ordering is explicitly product_code COLLATE C,id;
 * original Demo's created-time ordering is not invented. Construction performs no I/O.
 * Abort checks stop subsequent work; pool acquisition/in-flight SQL require host driver timeouts. */
export class PostgresProductManagementQueryReader implements TrustedProductManagementSnapshotReader {
  private readonly pool: PgProductManagementQueryPool;
  private readonly retainedDelete: boolean; private readonly seasonArray: boolean;
  private readonly runtime26: NativeRuntime26Capability | undefined;
  private readonly runtime27: OrdinaryDocumentRuntime27Capability | undefined;
  constructor(pool: PgProductManagementQueryPool, capability: CatalogueRetainedDeleteCapability | null = null, seasonCapability: ProductSeasonArrayCapability | null = null, runtime26?: NativeRuntime26Capability, runtime27?: OrdinaryDocumentRuntime27Capability) {
    if (runtime26 && runtime27) throw new TypeError("Conflicting product management runtime profiles");
    if (typeof pool?.connect !== "function") throw new TypeError("Product management reader requires an explicit PostgreSQL pool");
    this.pool = pool; this.runtime27 = runtime27 ? checkedOrdinaryDocumentListOptions({profile:"source-confirmed-unified-native-v1",runtime27}).runtime27 : undefined;
    this.retainedDelete = this.runtime27 ? true : catalogueRetainedDeleteEnabled(pool, capability); this.seasonArray = this.runtime27 ? true : productSeasonArrayEnabled(pool, seasonCapability);
    this.runtime26 = checkedNativeRuntime26Capability(runtime26);
  }
  private async snapshot<T>(signal: AbortSignal, work: (query: Query, client: PgProductQueryClient) => Promise<T>): Promise<T> {
    activeProductManagementRead(signal);
    const cancelled = () => new DomainError("PRODUCT_MANAGEMENT_READ_ABORTED", "Product management read cancelled");
    const client = await acquireReadClient(this.pool, signal, cancelled); let began = false, committing = false, released = false; let discard: Error | undefined;
    const release = (error?: Error) => { if (!released) { released = true; client.release(error); } };
    const query: Query = (sql, values = []) => {
      activeProductManagementRead(signal);
      return awaitRead(client.query(sql, values), signal, cancelled, () => release(cancelled()));
    };
    try {
      activeProductManagementRead(signal); await query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); began = true;
      if (this.runtime27) { await this.runtime27.assertReady(client, "ORDINARY_DOCUMENT_READ"); activeProductManagementRead(signal); }
      const result = await work(query, client); activeProductManagementRead(signal); committing = true; await query("COMMIT"); began = false;
      activeProductManagementRead(signal); return result;
    } catch (error) {
      if (signal.aborted) { release(cancelled()); throw cancelled(); }
      if (!began || committing) discard = error instanceof Error ? error : new Error("Product management snapshot failed");
      if (began) try { await client.query("ROLLBACK"); } catch (rollbackError) {
        discard = rollbackError instanceof Error ? rollbackError : new Error("Product management rollback failed");
        throw new AggregateError([error, rollbackError], "Product management read and rollback failed; client discarded");
      }
      throw error;
    } finally { release(discard); }
  }
  async readList(read: ProductManagementScopedRead<ProductManagementListQuery>): Promise<ProductManagementListPage> {
    checkedProductActor(read.actor); const grant = checkedProductManagementGrant(read.grant), parameters = parseProductManagementListQuery(read.parameters);
    return this.snapshot(read.signal, async (query, client) => {
      if (grant.totalStock === "all-warehouses" && this.runtime26) { await this.runtime26.assertReady(client, "INVENTORY_ADMISSION"); activeProductManagementRead(read.signal); }
      const values = listValues(grant, parameters), matchedSql = matched(this.retainedDelete, this.seasonArray);
      const status = one((await query(`/* product-management:count */ ${matchedSql} SELECT count(*)::text AS exact_total,
        EXISTS (SELECT 1 FROM matched_products p JOIN naijue_erp.product_category c ON c.id = p.category_id
          JOIN naijue_erp.product_category parent ON parent.id = c.parent_id WHERE parent.parent_id IS NOT NULL) AS invalid_category_tree FROM matched_products`, values)).rows);
      integrity(!booleanValue(status.invalid_category_tree), "Native categories exceed the two-level contract");
      const total = count(status.exact_total);
      if (grant.totalStock === "all-warehouses" && !this.runtime27) await stockReadiness(query, values, matchedSql, this.runtime26);
      const rows = (await query(`/* product-management:page */ ${matchedSql}
        SELECT p.id, p.product_code, p.name, c.name AS category_name, p.year, se.name AS season_name, su.name AS supplier_name,
          p.thickness, p.retail_price::text FROM matched_products p JOIN naijue_erp.product_category c ON c.id = p.category_id
        ${productSeasonLabelJoin(this.seasonArray)} LEFT JOIN naijue_erp.supplier su ON su.id = p.supplier_id
        ORDER BY p.product_code COLLATE "C", p.id LIMIT $11 OFFSET $12`, [...values, parameters.pageSize, (parameters.page - 1) * parameters.pageSize])).rows;
      integrity(rows.length <= parameters.pageSize, "Unbounded product page");
      const ids = rows.map(row => entityId("product", stringValue(row.id)));
      if (grant.totalStock === "all-warehouses" && this.runtime27) await ordinaryStockIntegrity(query, ids);
      const fitRows = ids.length ? (await query(`/* product-management:fits */ SELECT DISTINCT s.product_id, f.id, f.name, f.code COLLATE "C" AS code
        FROM naijue_erp.sku s JOIN naijue_erp.fit f ON f.id = s.fit_id WHERE s.product_id = ANY($1::uuid[])
        ORDER BY s.product_id, f.code COLLATE "C", f.id LIMIT 50001`, [ids])).rows : [];
      requireDomain(fitRows.length <= 50_000, "PRODUCT_MANAGEMENT_READ_TOO_LARGE", "Product page specifications exceed response bound");
      const fits = new Map<string, { id: string; label: string }[]>();
      for (const row of fitRows) {
        const productId = entityId("product", stringValue(row.product_id)); integrity(ids.includes(productId), "Fit belongs to another product page");
        const fit = { id: entityId("fit", stringValue(row.id)), label: stringValue(row.name) };
        const productFits = fits.get(productId) ?? []; integrity(!productFits.some(value => value.id === fit.id), "Repeated product fit");
        productFits.push(fit); fits.set(productId, productFits);
      }
      const stockSql = this.runtime27 ? `/* product-management:stock */ SELECT p.id,
        CASE WHEN (SELECT count(*)::numeric FROM naijue_erp.warehouse) * count(DISTINCT s.id)::numeric = count(w.id)::numeric
          THEN coalesce(sum(b.quantity) FILTER (WHERE w.id IS NOT NULL),0)::text ELSE NULL END AS quantity
        FROM naijue_erp.product p LEFT JOIN naijue_erp.sku s ON s.product_id=p.id
        LEFT JOIN naijue_erp.inventory_balance b ON b.sku_id=s.id LEFT JOIN naijue_erp.warehouse w ON w.id=b.warehouse_id
        WHERE p.id=ANY($1::uuid[]) GROUP BY p.id ORDER BY p.id` : `/* product-management:stock */ SELECT p.id,
        coalesce(sum(b.quantity), 0)::text AS quantity FROM naijue_erp.product p LEFT JOIN naijue_erp.sku s ON s.product_id = p.id
        LEFT JOIN naijue_erp.inventory_balance b ON b.sku_id = s.id WHERE p.id = ANY($1::uuid[]) GROUP BY p.id ORDER BY p.id`;
      const stockRows = grant.totalStock === "all-warehouses" && ids.length ? (await query(stockSql, [ids])).rows : [];
      const totals = new Map<string, string | null>();
      for (const row of stockRows) { const id = entityId("product", stringValue(row.id)); integrity(ids.includes(id) && !totals.has(id), "Mismatched total stock target");
        integrity(this.runtime27 !== undefined || row.quantity !== null, "Legacy stock requires complete totals"); totals.set(id, nullableString(row.quantity)); }
      integrity(grant.totalStock !== "all-warehouses" || totals.size === ids.length, "Missing exact all-warehouse stock result");
      const result = { page: parameters.page, pageSize: parameters.pageSize, exactTotal: total, items: rows.map(row => {
        const id = entityId("product", stringValue(row.id));
        return { id, code: stringValue(row.product_code), name: stringValue(row.name), categoryLabel: nullableString(row.category_name), year: row.year === null ? null : integerValue(row.year),
          seasonLabel: nullableString(row.season_name), supplierLabel: nullableString(row.supplier_name), fits: fits.get(id) ?? [], thickness: nullableString(row.thickness),
          retailPrice: nullableString(row.retail_price), totalStock: grant.totalStock === "all-warehouses" ? totals.get(id)! : null };
      }) };
      try { return checkedProductManagementListPage(result); } catch { throw new Error("Invalid native product management list response"); }
    });
  }
  async readCandidates(read: ProductManagementScopedRead<ProductManagementCandidateQuery>): Promise<ProductManagementCandidatePage> {
    checkedProductActor(read.actor); const grant = checkedProductManagementGrant(read.grant), parameters = parseProductManagementCandidateQuery(read.parameters);
    return this.snapshot(read.signal, async query => {
      const candidates = candidateSource(parameters.kind, this.seasonArray, this.retainedDelete);
      // Broad whole-catalogue product reads benefit from independent count/top-N
      // plans rather than storing every matching product label in a shared spool.
      const broadProduct = parameters.kind === "product" && grant.kind === "all" && parameters.search === "" && parameters.selectedIds.length === 0;
      const sql = `${scope(this.retainedDelete)}, native_candidates AS (${candidates}),
        matched_candidates AS ${broadProduct ? "NOT MATERIALIZED" : "MATERIALIZED"} (SELECT * FROM native_candidates
        WHERE (cardinality($3::text[]) = 0 OR id = ANY($3::text[])) AND ($4::text = '' OR strpos(lower(search_text), lower($4::text)) > 0))`;
      const values = [...scopeValues(grant), parameters.selectedIds, parameters.search];
      // Return only the exact count plus the requested 20 rows in one request.
      // LEFT JOIN keeps the count on an empty page.
      const packet = (await query(`/* product-management:candidate-slice */ ${sql},
        slice AS (SELECT * FROM matched_candidates ORDER BY sort_text COLLATE "C", id LIMIT $5 OFFSET $6)
        SELECT counts.exact_total, slice.* FROM (SELECT count(*)::text AS exact_total FROM matched_candidates) counts
        LEFT JOIN slice ON true ORDER BY slice.sort_text COLLATE "C", slice.id`,
        [...values, parameters.pageSize, (parameters.page - 1) * parameters.pageSize])).rows;
      integrity(packet.length >= 1 && packet.length <= parameters.pageSize, "Invalid product candidate page packet");
      const exact = packet[0]!.exact_total, total = count(exact);
      integrity(packet.every(row => row.exact_total === exact), "Inconsistent exact candidate count");
      const empty = packet[0]!.id === null;
      integrity(!empty || packet.length === 1, "Repeated empty product candidate page");
      const rows = empty ? [] : packet;
      const items: ProductManagementCandidate[] = rows.map(row => {
        if (parameters.kind === "category") integrity(row.parent_parent_id === null, "Native categories exceed the two-level contract");
        return { id: stringValue(row.id), label: stringValue(row.label),
        ...(parameters.kind === "product" ? { code: stringValue(row.code), name: stringValue(row.name) } : {}),
        ...(parameters.kind === "category" ? { parentId: nullableString(row.parent_id), depth: row.parent_id === null ? 0 as const : 1 as const,
          ...(row.parent_name === null ? {} : { parentLabel: stringValue(row.parent_name) }) } : {}) };
      });
      try { return checkedProductManagementCandidatePage({ page: parameters.page, pageSize: 20, exactTotal: total, items }, parameters.kind); }
      catch { throw new Error("Invalid native product management candidates response"); }
    });
  }
}
/** Only fixed trusted SQL fragments are selected by validated enum. No client field becomes SQL.
 * Dictionary options are native values related to authorized products, not all-account enumeration. */
function candidateSource(kind: ProductManagementCandidateKind, seasonArray: boolean, retainedDelete: boolean): string {
  switch (kind) {
    case "product": return `SELECT p.id::text, p.product_code || ' ' || p.name AS label, p.product_code AS code, p.name,
      p.product_code || ' ' || p.name || ' ' || coalesce(p.system_item_code, '') AS search_text, p.product_code AS sort_text FROM authorized_products p`;
    case "category": return `SELECT c.id::text, c.name AS label, c.parent_id::text, parent.name AS parent_name, parent.parent_id::text AS parent_parent_id,
      coalesce(parent.name || ' / ', '') || c.name AS search_text, coalesce(parent.name || ' / ', '') || c.name AS sort_text
      FROM naijue_erp.product_category c
      LEFT JOIN naijue_erp.product_category parent ON parent.id = c.parent_id
      WHERE ${retainedDelete ? "c.deleted_at IS NULL AND (parent.id IS NULL OR parent.deleted_at IS NULL)" : "true"}`;
    case "year": return `SELECT y.year::text AS id, y.year::text || '年' AS label, y.year::text AS search_text, lpad((9999 - y.year)::text, 4, '0') AS sort_text
      FROM (SELECT generate_series(2015, EXTRACT(YEAR FROM CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::integer + 1) AS year
        UNION SELECT DISTINCT p.year FROM authorized_products p WHERE p.year IS NOT NULL) y`;
    case "season": return `SELECT d.id::text, d.name AS label, d.code || ' ' || d.name AS search_text, lpad(d.display_order::text, 8, '0') || ':' || d.code AS sort_text
      FROM naijue_erp.season d`;
    case "supplier": return `SELECT DISTINCT d.id::text, d.name AS label, d.code || ' ' || d.name AS search_text, d.code AS sort_text FROM authorized_products p JOIN naijue_erp.supplier d ON d.id = p.supplier_id WHERE d.enabled = true`;
    case "fit": return `SELECT d.id::text, d.name AS label, d.code || ' ' || d.name AS search_text, d.code AS sort_text
      FROM naijue_erp.fit d WHERE d.enabled = true${retainedDelete ? " AND d.deleted_at IS NULL" : ""}`;
    case "thickness": return `SELECT t.id, t.label, t.label AS search_text, t.sort_text FROM (
      VALUES ('薄款','薄款','1'), ('常规','常规','2'), ('厚款','厚款','3')
      UNION
      SELECT DISTINCT p.thickness, p.thickness, '9:' || p.thickness FROM authorized_products p
      WHERE p.thickness IS NOT NULL AND p.thickness NOT IN ('薄款','常规','厚款')
    ) AS t(id, label, sort_text)`;
    case "shape": return `SELECT s.id, s.label, s.id || ' ' || s.label AS search_text, s.sort_text FROM (
      VALUES
        ('01','圆领','01'),('02','中领','02'),('03','高领','03'),('15','西装领','04'),('16','翻领','05'),
        ('17','立领','06'),('18','立翻领','07'),('19','棒球领','08'),('20','带帽','09'),('21','交叉领','10'),
        ('22','正常裤脚','11'),('23','裤脚偏小','12'),('24','裤脚偏大','13'),('26','大版裤','14'),('27','小脚裤','15')
      UNION
      SELECT DISTINCT p.collar_pants_type, p.collar_pants_type, '99:' || p.collar_pants_type FROM authorized_products p
      WHERE p.collar_pants_type IS NOT NULL AND p.collar_pants_type NOT IN ('01','02','03','15','16','17','18','19','20','21','22','23','24','26','27')
    ) AS s(id, label, sort_text)`;
  }
}
