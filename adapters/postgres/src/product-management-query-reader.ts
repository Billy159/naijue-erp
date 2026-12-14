import { acquireReadClient, awaitRead } from '../../../packages/application/src/read-resource.ts';
import type { ProductManagementCandidate, ProductManagementCandidateKind, ProductManagementCandidatePage, ProductManagementCandidateQuery,
  ProductManagementListPage, ProductManagementListQuery, ProductManagementReadGrant, ProductManagementScopedRead,
  TrustedProductManagementSnapshotReader } from "../../../packages/application/src/product-management-query-ports.ts";
import { activeProductManagementRead, checkedProductManagementCandidatePage, checkedProductManagementGrant, checkedProductManagementListPage,
  parseProductManagementCandidateQuery, parseProductManagementListQuery } from "../../../packages/application/src/product-management-query-validation.ts";
import { checkedProductActor } from "../../../packages/application/src/product-query-validation.ts";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import { booleanValue, COMPLETE_SCOPE_DECISION, decodeImportCheckpoint, integerValue, nullableString, stringValue } from "./codec.ts";
import { GUARD_CAPABILITY, maintainedInventoryMode } from "./inventory-publication-guards.ts";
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
async function stockReadiness(query: Query, values: unknown[], matchedSql: string): Promise<void> {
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
  requireDomain(!booleanValue(row.uncovered_warehouse) && !booleanValue(row.uncovered_sku), "PRODUCT_MANAGEMENT_STOCK_NOT_READY", "Requested all-warehouse stock is outside the complete published scope");
  integrity(!booleanValue(row.invalid_size) && !booleanValue(row.missing_sizes) && !booleanValue(row.invalid_balance), "Native inventory facts are inconsistent");
}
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
export class PostgresProductManagementQueryReader implements TrustedProductManagementSnapshotReader {
  private readonly pool: PgProductManagementQueryPool;
  private readonly retainedDelete: boolean; private readonly seasonArray: boolean;
  private readonly runtime27: OrdinaryDocumentRuntime27Capability | undefined;
  constructor(pool: PgProductManagementQueryPool, capability: CatalogueRetainedDeleteCapability | null = null, seasonCapability: ProductSeasonArrayCapability | null = null, runtime27?: OrdinaryDocumentRuntime27Capability) {
    if (typeof pool?.connect !== "function") throw new TypeError("Product management reader requires an explicit PostgreSQL pool");
    this.pool = pool; this.runtime27 = runtime27 ? checkedOrdinaryDocumentListOptions({ profile: "source-confirmed-unified-native-v1", runtime27 }).runtime27 : undefined;
    this.retainedDelete = this.runtime27 ? true : catalogueRetainedDeleteEnabled(pool, capability); this.seasonArray = this.runtime27 ? true : productSeasonArrayEnabled(pool, seasonCapability);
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
    return this.snapshot(read.signal, async query => {
      const values = listValues(grant, parameters), matchedSql = matched(this.retainedDelete, this.seasonArray);
      const status = one((await query(`/* product-management:count */ ${matchedSql} SELECT count(*)::text AS exact_total,
        EXISTS (SELECT 1 FROM matched_products p JOIN naijue_erp.product_category c ON c.id = p.category_id
          JOIN naijue_erp.product_category parent ON parent.id = c.parent_id WHERE parent.parent_id IS NOT NULL) AS invalid_category_tree FROM matched_products`, values)).rows);
      integrity(!booleanValue(status.invalid_category_tree), "Native categories exceed the two-level contract");
      const total = count(status.exact_total);
      if (grant.totalStock === "all-warehouses" && !this.runtime27) await stockReadiness(query, values, matchedSql);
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
      let stockRows: Row[] = [];
      if (grant.totalStock === "all-warehouses" && ids.length) {
        let stockSql: string;
        if (this.runtime27) {
          const mode = await maintainedInventoryMode(query);
          stockSql = mode === "maintained" ? `/* product-management:stock */
        WITH page_products AS (SELECT id FROM naijue_erp.product WHERE id = ANY($1::uuid[])),
        product_skus AS (SELECT id, product_id FROM naijue_erp.sku WHERE product_id = ANY($1::uuid[])),
        sku_counts AS (SELECT product_id, count(*)::numeric AS sku_count FROM product_skus GROUP BY product_id),
        wh_count AS (SELECT count(*)::numeric AS n FROM naijue_erp.warehouse),
        facts AS (
          SELECT s.product_id,
            count(*) FILTER (WHERE k.balance_present OR k.proof_state = 'EXPLICIT_ZERO')::numeric AS accounted_keys,
            coalesce(sum(k.quantity) FILTER (WHERE k.balance_present), 0) AS known_quantity
          FROM product_skus s
          JOIN naijue_erp.inventory_maintained_key_v1 k ON k.sku_id = s.id
          JOIN naijue_erp.warehouse w ON w.id = k.warehouse_id
          GROUP BY s.product_id
        )
        SELECT p.id,
          CASE WHEN coalesce(sc.sku_count, 0) * (SELECT n FROM wh_count) = coalesce(f.accounted_keys, 0)
            THEN coalesce(f.known_quantity, 0)::text ELSE NULL END AS quantity
        FROM page_products p
        LEFT JOIN sku_counts sc ON sc.product_id = p.id
        LEFT JOIN facts f ON f.product_id = p.id
        ORDER BY p.id` : mode === "zero-admission" ? `/* product-management:stock */
        WITH page_products AS (SELECT id FROM naijue_erp.product WHERE id = ANY($1::uuid[])),
        wh_count AS (SELECT count(*)::integer AS n FROM naijue_erp.warehouse),
        sku_bal AS (
          SELECT s.id AS sku_id, s.product_id, coalesce(sza.admitted, false) AS admitted,
            count(b.warehouse_id)::integer AS bal_count, coalesce(sum(b.quantity), 0) AS qty_sum
          FROM naijue_erp.sku s
          LEFT JOIN naijue_erp.sku_zero_admission sza ON sza.sku_id = s.id
          LEFT JOIN naijue_erp.inventory_balance b ON b.sku_id = s.id
          WHERE s.product_id = ANY($1::uuid[])
          GROUP BY s.id, s.product_id, sza.admitted
        ),
        facts AS (
          SELECT sb.product_id,
            bool_and(sb.admitted OR sb.bal_count = (SELECT n FROM wh_count)) AS all_known,
            coalesce(sum(sb.qty_sum), 0) AS known_quantity
          FROM sku_bal sb GROUP BY sb.product_id
        )
        SELECT p.id, CASE WHEN coalesce(f.all_known, true) THEN coalesce(f.known_quantity, 0)::text ELSE NULL END AS quantity
        FROM page_products p LEFT JOIN facts f ON f.product_id = p.id ORDER BY p.id` : `/* product-management:stock */
        WITH page_products AS (SELECT id FROM naijue_erp.product WHERE id = ANY($1::uuid[])),
        warehouses AS MATERIALIZED (SELECT id FROM naijue_erp.warehouse ORDER BY id),
        wh_meta AS (SELECT count(*)::integer AS wh_count, (SELECT id FROM warehouses LIMIT 1) AS anchor_wh FROM warehouses),
        product_skus AS MATERIALIZED (SELECT id, product_id FROM naijue_erp.sku WHERE product_id = ANY($1::uuid[])),
        sku_bal AS MATERIALIZED (
          SELECT s.id AS sku_id, s.product_id,
            count(b.warehouse_id)::integer AS bal_count,
            coalesce(sum(b.quantity), 0) AS qty_sum
          FROM product_skus s
          LEFT JOIN naijue_erp.inventory_balance b ON b.sku_id = s.id
          GROUP BY s.id, s.product_id
        ),
        sku_scope AS MATERIALIZED (
          SELECT sb.sku_id, sb.product_id, sb.bal_count, sb.qty_sum,
            CASE
              WHEN (SELECT wh_count FROM wh_meta) = 0 OR sb.bal_count = (SELECT wh_count FROM wh_meta) THEN true
              ELSE coalesce((
                SELECT naijue_erp.standard_inventory_key_proof(w.id, sb.sku_id)->>'basis' = 'PUBLISHED_BASELINE_SCOPE_OR_NATIVE_CREATION'
                FROM warehouses w
                WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b WHERE b.warehouse_id = w.id AND b.sku_id = sb.sku_id)
                LIMIT 1
              ), false)
            END AS scope_ok
          FROM sku_bal sb
        ),
        wh_all_scope_ok AS MATERIALIZED (
          SELECT CASE
            WHEN (SELECT wh_count FROM wh_meta) = 0 THEN true
            WHEN NOT EXISTS (SELECT 1 FROM sku_scope WHERE scope_ok AND bal_count < (SELECT wh_count FROM wh_meta)) THEN false
            ELSE coalesce((
              SELECT bool_and(coalesce((
                SELECT naijue_erp.standard_inventory_key_proof(w.id, ss.sku_id)->>'basis' = 'PUBLISHED_BASELINE_SCOPE_OR_NATIVE_CREATION'
                FROM sku_scope ss
                WHERE ss.scope_ok AND ss.bal_count < (SELECT wh_count FROM wh_meta)
                  AND NOT EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b WHERE b.warehouse_id = w.id AND b.sku_id = ss.sku_id)
                LIMIT 1
              ), false))
              FROM warehouses w
            ), false)
          END AS ok
        ),
        sku_verified AS (
          SELECT ss.product_id, ss.qty_sum,
            CASE
              WHEN ss.bal_count = (SELECT wh_count FROM wh_meta) THEN true
              WHEN (SELECT ok FROM wh_all_scope_ok) AND ss.scope_ok THEN true
              ELSE coalesce((
                SELECT bool_and(
                  CASE WHEN b.warehouse_id IS NOT NULL THEN true
                    ELSE naijue_erp.standard_inventory_key_proof(w.id, ss.sku_id)->>'state' = 'EXPLICIT_ZERO'
                  END
                )
                FROM warehouses w
                LEFT JOIN naijue_erp.inventory_balance b ON b.warehouse_id = w.id AND b.sku_id = ss.sku_id
              ), false)
            END AS sku_known
          FROM sku_scope ss
        ),
        facts AS (
          SELECT sv.product_id,
            bool_and(sv.sku_known) AS all_known,
            coalesce(sum(sv.qty_sum), 0) AS known_quantity
          FROM sku_verified sv
          GROUP BY sv.product_id
        )
        SELECT p.id,
          CASE WHEN coalesce(f.all_known, true)
            THEN coalesce(f.known_quantity, 0)::text ELSE NULL END AS quantity
        FROM page_products p
        LEFT JOIN facts f ON f.product_id = p.id
        ORDER BY p.id`;
        } else {
          stockSql = `/* product-management:stock */ SELECT p.id,
        coalesce(sum(b.quantity), 0)::text AS quantity FROM naijue_erp.product p LEFT JOIN naijue_erp.sku s ON s.product_id = p.id
        LEFT JOIN naijue_erp.inventory_balance b ON b.sku_id = s.id WHERE p.id = ANY($1::uuid[]) GROUP BY p.id ORDER BY p.id`;
        }
        stockRows = (await query(stockSql, [ids])).rows;
      }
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
    case "shape": return `SELECT s.id, s.label, s.label AS search_text, s.sort_text FROM (
      VALUES
        ('圆领','圆领','01'),('中领','中领','02'),('高领','高领','03'),('西装领','西装领','04'),('翻领','翻领','05'),
        ('立领','立领','06'),('立翻领','立翻领','07'),('棒球领','棒球领','08'),('带帽','带帽','09'),('交叉领','交叉领','10'),
        ('平驳头','平驳头','11'),('枪驳头','枪驳头','12'),
        ('正常裤脚','正常裤脚','21'),('裤脚偏小','裤脚偏小','22'),('裤脚偏大','裤脚偏大','23'),('大版裤','大版裤','24'),('小脚裤','小脚裤','25'),('直筒','直筒','26')
      UNION
      SELECT DISTINCT p.collar_pants_type, p.collar_pants_type, '99:' || p.collar_pants_type FROM authorized_products p
      WHERE p.collar_pants_type IS NOT NULL AND p.collar_pants_type NOT IN ('圆领','中领','高领','西装领','翻领','立领','立翻领','棒球领','带帽','交叉领','平驳头','枪驳头','正常裤脚','裤脚偏小','裤脚偏大','大版裤','小脚裤','直筒')
    ) AS s(id, label, sort_text)`;
  }
}
