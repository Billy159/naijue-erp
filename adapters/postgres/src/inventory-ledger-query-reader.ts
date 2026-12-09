import { runRepeatableReadSnapshot, type PgClient, type PgPool, type PgQueryResult } from "./pg-transactions.ts";
import { randomUUID } from "node:crypto";
import { DomainError, requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { EntityId, EntityKind } from "../../../packages/domain/src/values.ts";
import type { InventoryLedgerEntry, InventoryLedgerScopedRead, InventoryLedgerSnapshot, InventoryLedgerSource, TrustedInventoryLedgerSnapshotReader } from "../../../packages/application/src/inventory-ledger-query-contracts.ts";
import { activeInventoryLedgerRead, checkedInventoryLedgerSnapshot, parseInventoryLedgerQuery } from "../../../packages/application/src/inventory-ledger-query-validation.ts";
import { checkedInventoryActor } from "../../../packages/application/src/inventory-query-service.ts";
import { checkedInventoryScope } from "../../../packages/application/src/inventory-query-validation.ts";
import { GUARD_CAPABILITY } from "./inventory-publication-guards.ts";
import { booleanValue, COMPLETE_SCOPE_DECISION, decodeImportCheckpoint, stringValue } from "./codec.ts";
import { decodeInventoryLedgerBalancePair } from "../../../packages/application/src/inventory-ledger-balance-transition.ts";
import type { InventoryLedgerBalanceTransition } from "../../../packages/application/src/inventory-ledger-balance-transition.ts";
import { checkedOrdinaryDocumentListOptions, type OrdinaryDocumentRuntime27Capability } from "./ordinary-document-list-reader.ts";

export type PgInventoryLedgerQueryResult = PgQueryResult;
export type PgInventoryLedgerQueryClient = PgClient;
export type PgInventoryLedgerQueryPool = PgPool;
type Query = (sql: string, values?: unknown[]) => Promise<PgInventoryLedgerQueryResult>;
type Row = Record<string, unknown>;
function integrity(condition: unknown, message: string): asserts condition { requireDomain(condition, "INVENTORY_INTEGRITY_FAILED", message); }
function one(result: PgInventoryLedgerQueryResult): Row { integrity(result.rows.length === 1, "Expected one exact native inventory ledger fact"); return result.rows[0]!; }
const id = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> => entityId(kind, stringValue(value));
const stamp = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Only constant-size publication evidence and exact key membership, not a history/source reconciliation. */
async function publishedKey(query: Query, warehouseId: string, skuId: string): Promise<string> {
  const rows = (await query(`/* inventory-ledger:publication */ SELECT b.id, b.checkpoint, b.completed_at IS NOT NULL AS completed,
    EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = b.id AND r.status = 'IMPORTED'
      AND r.target_type = 'IMPORT_BATCH' AND r.target_id = b.id AND r.source_entity_type = 'INVENTORY_SCOPE_APPROVAL'
      AND r.source_key = 'FINAL_COMPLETE_SCOPE' AND r.decision_reason = $3 AND r.source_record_hash = b.source_hash
      AND r.source_file_ref = b.source_manifest_ref) AS final_approval,
    EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = b.id AND r.status = 'IMPORTED'
      AND r.target_type = 'WAREHOUSE' AND r.target_id = $1::uuid) AS warehouse_published,
    EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = b.id AND r.status = 'IMPORTED'
      AND r.target_type = 'SKU' AND r.target_id = $2::uuid) AS sku_published
    FROM naijue_erp.import_batch b WHERE b.status = 'IMPORTED' AND b.inventory_mode = 'CUTOFF_STOCK_BASELINE'
    ORDER BY b.id LIMIT 2`, [warehouseId, skuId, COMPLETE_SCOPE_DECISION])).rows;
  requireDomain(rows.length > 0, "INVENTORY_NOT_READY", "Published inventory facts are unavailable");
  integrity(rows.length === 1, "Multiple published cutoffs are not legal"); const row = rows[0]!;
  integrity(booleanValue(row.completed) && booleanValue(row.final_approval), "Published inventory final approval is unavailable");
  const checkpoint = decodeImportCheckpoint(row.checkpoint);
  integrity(checkpoint.sequence > 0 && Object.entries(checkpoint.expected).every(([kind, expected]) => checkpoint.counts[kind as keyof typeof checkpoint.counts] === expected)
    && checkpoint.cursor === Object.values(checkpoint.counts).reduce((sum, value) => sum + value, 0), "Published inventory checkpoint is incomplete");
  requireDomain(booleanValue(row.warehouse_published) && booleanValue(row.sku_published), "INVENTORY_NOT_READY", "Exact inventory key publication is unavailable");
  integrity(booleanValue(one(await query(GUARD_CAPABILITY)).integrity_guards_present), "Native inventory publication guards are unavailable");
  return id("operation", row.id);
}
function decodeEntry(row: Row, publishedBatchId: string): InventoryLedgerEntry {
  let source: InventoryLedgerSource;
  if (row.event_kind === "HISTORY_REVISION") {
    integrity(row.source_sales_line_id === null && row.source_transfer_line_id === null && row.source_import_batch_id === null && row.source_sales_id === null && row.source_transfer_id === null,
      "Historical revision cannot use live or baseline provenance");
    integrity(row.source_history_revision_id !== null && row.history_revision_id === row.source_history_revision_id && row.history_revision_operation_id === row.operation_id
      && row.history_revision_version === row.source_document_version && Number.isInteger(row.history_revision_version) && Number(row.history_revision_version) > 1,
      "Exact historical revision operation/version is unavailable");
    const revisionId = id("operation", row.source_history_revision_id);
    if (row.history_document_kind === "SALES") {
      integrity(row.source_history_sales_line_id !== null && row.source_history_transfer_line_id === null && row.history_transfer_id === null && row.history_revision_transfer_id === null
        && row.history_sales_id === row.history_revision_sales_id && row.history_sales_batch_id === publishedBatchId, "Exact historical sales line/revision/batch is unavailable");
      source = { kind: "HISTORY_REVISION", documentKind: "SALES", revisionId, salesId: id("sales", row.history_sales_id), salesLineId: id("salesLine", row.source_history_sales_line_id), endpoint: row.endpoint as "SALES_WAREHOUSE" };
    } else {
      integrity(row.history_document_kind === "TRANSFER" && row.source_history_sales_line_id === null && row.source_history_transfer_line_id !== null && row.history_sales_id === null && row.history_revision_sales_id === null
        && row.history_transfer_id === row.history_revision_transfer_id && row.history_transfer_batch_id === publishedBatchId, "Exact historical transfer line/revision/batch is unavailable");
      source = { kind: "HISTORY_REVISION", documentKind: "TRANSFER", revisionId, transferId: id("transfer", row.history_transfer_id), transferLineId: id("transferLine", row.source_history_transfer_line_id), endpoint: row.endpoint as "FROM" | "TO" };
    }
  } else if (row.source_sales_line_id !== null) {
    integrity(row.source_transfer_line_id === null && (row.source_purchase_line_id ?? null) === null && (row.source_stocktake_line_id ?? null) === null && row.source_import_batch_id === null && row.source_transfer_id === null && (row.source_purchase_id ?? null) === null, "Native ledger source is not a closed sales variant");
    source = { kind: "SALES", salesId: id("sales", row.source_sales_id), salesLineId: id("salesLine", row.source_sales_line_id), endpoint: row.endpoint as "SALES_WAREHOUSE" };
  } else if (row.source_transfer_line_id !== null) {
    integrity((row.source_purchase_line_id ?? null) === null && (row.source_stocktake_line_id ?? null) === null && row.source_import_batch_id === null && row.source_sales_id === null && (row.source_purchase_id ?? null) === null, "Native ledger source is not a closed transfer variant");
    source = { kind: "TRANSFER", transferId: id("transfer", row.source_transfer_id), transferLineId: id("transferLine", row.source_transfer_line_id), endpoint: row.endpoint as "FROM" | "TO" };
  } else if (row.source_purchase_line_id != null) {
    integrity((row.source_stocktake_line_id ?? null) === null && row.source_import_batch_id === null && row.source_sales_id === null && row.source_transfer_id === null, "Native ledger source is not a closed purchase variant");
    source = { kind: "PURCHASE", purchaseId: id("purchase", row.source_purchase_id), purchaseLineId: id("purchaseLine", row.source_purchase_line_id), endpoint: row.endpoint as "PURCHASE_WAREHOUSE" };
  } else if (row.source_stocktake_line_id != null) {
    integrity(row.source_import_batch_id === null && row.source_sales_id === null && row.source_transfer_id === null && (row.source_purchase_id ?? null) === null, "Native ledger source is not a closed stocktake variant");
    source = { kind: "STOCKTAKE", stocktakeId: id("stocktake", row.source_stocktake_id), stocktakeLineId: id("stocktakeLine", row.source_stocktake_line_id), endpoint: row.endpoint as "STOCKTAKE_WAREHOUSE" };
  } else {
    integrity(row.source_sales_id === null && row.source_transfer_id === null && (row.source_purchase_id ?? null) === null && row.source_import_batch_id === publishedBatchId, "Baseline source is not the published native cutoff");
    source = { kind: "CUTOFF_BASELINE", importBatchId: publishedBatchId, endpoint: row.endpoint as "IMPORT_BASELINE" };
  }
  if (row.event_kind !== "HISTORY_REVISION") integrity(row.source_history_revision_id === null && row.source_history_sales_line_id === null && row.source_history_transfer_line_id === null, "Nonrevision ledger has historical provenance");
  // The application response checker independently validates exact enums, quantity, timestamp and closed-source invariants.
  return { id: id("ledger", row.id), operationId: id("operation", row.operation_id), eventKind: row.event_kind as InventoryLedgerEntry["eventKind"],
    quantityDelta: stringValue(row.quantity_delta), source, sourceDocumentVersion: row.source_document_version as number | null,
    reversesEntryId: row.reverses_entry_id === null ? null : id("ledger", row.reverses_entry_id),
    ...(row.baseline_anchor_operation_id != null ? { baselineAnchorOperationId: id("operation", row.baseline_anchor_operation_id) } : {}),
    businessDate: row.business_date as InventoryLedgerEntry["businessDate"], postedAt: stringValue(row.posted_at) };
}
function maskLedgerSource(source: InventoryLedgerSource): InventoryLedgerSource {
  if (source.kind === "SALES") return { kind: "SALES", salesId: null, salesLineId: null, endpoint: source.endpoint };
  if (source.kind === "TRANSFER") return { kind: "TRANSFER", transferId: null, transferLineId: null, endpoint: source.endpoint };
  if (source.kind === "PURCHASE") return { kind: "PURCHASE", purchaseId: null, purchaseLineId: null, endpoint: source.endpoint };
  if (source.kind === "STOCKTAKE") return { kind: "STOCKTAKE", stocktakeId: null, stocktakeLineId: null, endpoint: source.endpoint };
  if (source.kind === "HISTORY_REVISION") {
    return source.documentKind === "SALES"
      ? { kind: "HISTORY_REVISION", documentKind: "SALES", revisionId: null, salesId: null, salesLineId: null, endpoint: source.endpoint }
      : { kind: "HISTORY_REVISION", documentKind: "TRANSFER", revisionId: null, transferId: null, transferLineId: null, endpoint: source.endpoint };
  }
  return source;
}
/** Inert injected driver seam. No pool construction, listener, migrations or database connection on construction. */
function displayEntry(row: Row, balanceTransition: InventoryLedgerBalanceTransition, maskSourceNumber = false, maskOperator = maskSourceNumber): NonNullable<InventoryLedgerEntry["display"]> {
  return {
    date: stringValue(row.display_date), businessType: stringValue(row.display_business_type) as NonNullable<InventoryLedgerEntry["display"]>["businessType"],
    sourceNumber: maskSourceNumber || row.display_source_number === null ? null : stringValue(row.display_source_number),
    operator: { accountId: maskOperator || row.display_operator_account_id === null ? null : id("account", row.display_operator_account_id),
      name: maskOperator || row.display_operator_name === null ? null : stringValue(row.display_operator_name), labelBasis: "CURRENT_REFERENCE" },
    balanceTransition, navigation: "NOT_CHECKED"
  };
}

export class PostgresInventoryLedgerQueryReader implements TrustedInventoryLedgerSnapshotReader {
  private readonly pool: PgInventoryLedgerQueryPool;
  private readonly runtime27: OrdinaryDocumentRuntime27Capability | undefined;
  constructor(pool: PgInventoryLedgerQueryPool, runtime27?: OrdinaryDocumentRuntime27Capability) {
    if (typeof pool?.connect !== "function") throw new TypeError("Inventory ledger reader requires an explicit PostgreSQL pool");
    this.pool = pool;
    this.runtime27 = runtime27 ? checkedOrdinaryDocumentListOptions({ profile: "source-confirmed-unified-native-v1", runtime27 }).runtime27 : undefined;
  }
  private snapshot<T>(signal: AbortSignal, work: (query: Query, client: PgInventoryLedgerQueryClient) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, {
      assertActive: () => activeInventoryLedgerRead(signal),
      label: "Inventory ledger",
    }, work);
  }
  async readLedger(read: InventoryLedgerScopedRead): Promise<InventoryLedgerSnapshot> {
    checkedInventoryActor(read.actor); const parameters = parseInventoryLedgerQuery(read.parameters); const supplied = checkedInventoryScope(read.scope);
    const warehouse = supplied.warehouses.find(item => item.id === parameters.warehouseId);
    requireDomain(warehouse, "FORBIDDEN", "Requested warehouse is outside authorized inventory scope");
    const hideSupplyChain = supplied.hideSupplier === true;
    const restrictSalespersonHall = hideSupplyChain && supplied.allowCrossHallSales !== true;
    const maskCrossHall = restrictSalespersonHall && warehouse.hallId !== read.actor.hallId;
    const canSeeStocktake = !hideSupplyChain;
    const scope = checkedInventoryScope({
      hallIds: [warehouse.hallId],
      warehouses: [warehouse],
      ...(hideSupplyChain ? { hideSupplier: true as const } : {}),
      ...(supplied.allowCrossHallSales === true ? { allowCrossHallSales: true as const } : {}),
    });
    return this.snapshot(read.signal, async (query, client) => {
      if (this.runtime27) { await this.runtime27.assertReady(client, "ORDINARY_DOCUMENT_READ"); activeInventoryLedgerRead(read.signal); }
      const warehouses = await query(`/* inventory-ledger:warehouse */ SELECT w.id, w.hall_id, w.name FROM naijue_erp.warehouse w
        JOIN naijue_erp.hall h ON h.id = w.hall_id WHERE w.id = $1::uuid AND w.hall_id = $2::uuid LIMIT 2`, [parameters.warehouseId, warehouse.hallId]);
      requireDomain(warehouses.rows.length > 0, "FORBIDDEN", "Authorized inventory warehouse is unavailable");
      const w = one(warehouses); integrity(w.id === warehouse.id && w.hall_id === warehouse.hallId && w.name === warehouse.label, "Trusted warehouse/hall facts are stale");
      const skus = await query(`/* inventory-ledger:sku */ SELECT s.id, s.sku_code, p.id AS product_id, p.product_code, p.name AS product_name,
        s.color_id, c.name AS color_name, s.fit_id, f.code AS fit_code, f.name AS fit_name,
        p.size_group_id, g.name AS size_group_name, s.size_id, z.code AS size_code, z.name AS size_name,
        EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id) AS size_member
        FROM naijue_erp.sku s LEFT JOIN naijue_erp.product p ON p.id = s.product_id
        LEFT JOIN naijue_erp.color c ON c.id = s.color_id LEFT JOIN naijue_erp.fit f ON f.id = s.fit_id
        LEFT JOIN naijue_erp.size_group g ON g.id = p.size_group_id LEFT JOIN naijue_erp.size z ON z.id = s.size_id
        WHERE s.id = $1::uuid LIMIT 2`, [parameters.skuId]);
      requireDomain(skus.rows.length > 0, "SKU_NOT_FOUND", "Exact inventory SKU is unavailable");
      const s = one(skus); integrity(s.id === parameters.skuId && booleanValue(s.size_member), "Invalid canonical SKU/size-group identity");
      let batchId: string;
      if (this.runtime27) {
        const publication = (await query(`/* inventory-ledger:publication */ SELECT id, naijue_erp.standard_business_ready() AS ready
          FROM naijue_erp.import_batch WHERE status='IMPORTED' AND inventory_mode='CUTOFF_STOCK_BASELINE'
          AND mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1' AND completed_at IS NOT NULL ORDER BY id LIMIT 2`)).rows;
        requireDomain(publication.length === 1 && publication[0]!.ready === true, "INVENTORY_NOT_READY", "One completely published standard baseline is required");
        batchId = id("operation", publication[0]!.id);
      } else batchId = await publishedKey(query, parameters.warehouseId, parameters.skuId);
      const columns = `l.id, l.operation_id, l.event_kind, l.warehouse_id, l.sku_id,
        l.quantity_delta::text AS quantity_delta, l.quantity_before::text AS quantity_before, l.quantity_after::text AS quantity_after, l.source_sales_line_id, sl.sales_id AS source_sales_id,
        l.source_transfer_line_id, tl.transfer_id AS source_transfer_id, l.source_purchase_line_id, pl.purchase_id AS source_purchase_id, l.source_stocktake_line_id, kl.stocktake_id AS source_stocktake_id, l.source_import_batch_id, l.endpoint,
        l.source_history_revision_id, l.source_history_sales_line_id, l.source_history_transfer_line_id,
        ${this.runtime27 ? `NULL::uuid AS history_revision_id, NULL::text AS history_document_kind, NULL::uuid AS history_revision_operation_id,
        NULL::integer AS history_revision_version, NULL::uuid AS history_revision_sales_id, NULL::uuid AS history_revision_transfer_id,
        NULL::uuid AS history_sales_id, NULL::uuid AS history_sales_batch_id, NULL::uuid AS history_sales_hall_id, NULL::uuid AS history_transfer_id, NULL::uuid AS history_transfer_batch_id` : `
        hr.id AS history_revision_id, hr.document_kind AS history_document_kind, hr.operation_id AS history_revision_operation_id,
        hr.to_version AS history_revision_version, hr.sales_id AS history_revision_sales_id, hr.transfer_id AS history_revision_transfer_id,
        hsl.header_id AS history_sales_id, hsh.batch_id AS history_sales_batch_id, hsh.hall_id AS history_sales_hall_id,
        htl.header_id AS history_transfer_id, hth.batch_id AS history_transfer_batch_id`},
        l.source_document_version, l.reverses_entry_id, l.baseline_anchor_operation_id, to_char(l.business_date, 'YYYY-MM-DD') AS business_date, ${stamp("l.posted_at")} AS posted_at`;
      const source = `FROM naijue_erp.inventory_ledger l JOIN naijue_erp.warehouse w ON w.id = l.warehouse_id
        LEFT JOIN naijue_erp.sales_line sl ON sl.id = l.source_sales_line_id
        LEFT JOIN naijue_erp.transfer_line tl ON tl.id = l.source_transfer_line_id
        LEFT JOIN naijue_erp.purchase_line pl ON pl.id = l.source_purchase_line_id
        LEFT JOIN naijue_erp.stocktake_line kl ON kl.id = l.source_stocktake_line_id
        ${this.runtime27 ? "" : `LEFT JOIN naijue_erp.history_revision hr ON hr.id = l.source_history_revision_id
        LEFT JOIN naijue_erp.history_sales_line hsl ON hsl.id = l.source_history_sales_line_id
        LEFT JOIN naijue_erp.history_sales_header hsh ON hsh.id = hsl.header_id
        LEFT JOIN naijue_erp.history_transfer_line htl ON htl.id = l.source_history_transfer_line_id
        LEFT JOIN naijue_erp.history_transfer_header hth ON hth.id = htl.header_id`}`;
      const exactKey = "l.warehouse_id = $1::uuid AND w.hall_id = $2::uuid AND l.sku_id = $3::uuid";
      let rows: Row[], filteredTotal: string | undefined;
      if (parameters.page !== undefined) {
        const f = parameters.filter!;
        // A reversal is a distinct business action. For other entries, align with document business_date.
        const displayDate = `CASE WHEN l.event_kind='UNAPPROVE' THEN to_char(l.posted_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD')
            ELSE to_char(l.business_date,'YYYY-MM-DD') END`;
        const displayBusinessType = `CASE WHEN l.event_kind='CUTOFF_BASELINE' THEN 'BASELINE'
            WHEN l.event_kind='UNAPPROVE' THEN 'UNAPPROVE'
            WHEN pl.id IS NOT NULL AND l.quantity_delta > 0 THEN 'PURCHASE_IN'
            WHEN pl.id IS NOT NULL AND l.quantity_delta < 0 THEN 'PURCHASE_RETURN'
            WHEN kl.id IS NOT NULL THEN CASE WHEN l.quantity_delta > 0 THEN 'STOCKTAKE_IN' ELSE 'STOCKTAKE_OUT' END
            WHEN (tl.id IS NOT NULL ${this.runtime27 ? '' : 'OR htl.id IS NOT NULL'}) AND l.endpoint='TO' THEN 'TRANSFER_IN'
            WHEN (tl.id IS NOT NULL ${this.runtime27 ? '' : 'OR htl.id IS NOT NULL'}) AND l.endpoint='FROM' THEN 'TRANSFER_OUT'
            WHEN ${this.runtime27 ? 'sh.business_type' : 'coalesce(sh.business_type,hsh.business_type)'} IN ('SALE','RETURN','EXCHANGE') THEN ${this.runtime27 ? 'sh.business_type' : 'coalesce(sh.business_type,hsh.business_type)'}
            ELSE 'UNKNOWN' END`;
        const liveNums = canSeeStocktake ? 'sh.number,th.number,ph.number,kh.number' : 'sh.number,th.number,ph.number';
        const rawSourceNumber = this.runtime27 ? `coalesce(${liveNums})` : `CASE WHEN l.event_kind='HISTORY_REVISION' THEN coalesce(hsh.number,hth.number) ELSE coalesce(${liveNums}) END`;
        const displaySourceNumber = maskCrossHall
          ? 'CASE WHEN pl.id IS NOT NULL THEN ph.number ELSE NULL END'
          : restrictSalespersonHall
            ? (this.runtime27
              ? `CASE WHEN sl.id IS NOT NULL AND sh.hall_id IS DISTINCT FROM $2::uuid THEN NULL ELSE ${rawSourceNumber} END`
              : `CASE WHEN sl.id IS NOT NULL AND sh.hall_id IS DISTINCT FROM $2::uuid THEN NULL WHEN l.event_kind='HISTORY_REVISION' AND hsh.id IS NOT NULL AND hsh.hall_id IS DISTINCT FROM $2::uuid THEN NULL ELSE ${rawSourceNumber} END`)
            : rawSourceNumber;
        const headers = `LEFT JOIN naijue_erp.sales_header sh ON sh.id=sl.sales_id
          LEFT JOIN naijue_erp.transfer_header th ON th.id=tl.transfer_id
          LEFT JOIN naijue_erp.purchase_header ph ON ph.id=pl.purchase_id
          LEFT JOIN naijue_erp.stocktake_header kh ON kh.id=kl.stocktake_id`;
        const display = `SELECT ${columns}, sh.hall_id AS source_sales_hall_id, ${displayDate} AS display_date, ${displayBusinessType} AS display_business_type,
          ${displaySourceNumber} AS display_source_number,
          receipt.actor_account_id AS display_operator_account_id, operator_staff.name AS display_operator_name
          ${source} ${headers}
          LEFT JOIN naijue_erp.operation_receipt receipt ON receipt.id=l.operation_id AND receipt.status='COMMITTED'
          LEFT JOIN naijue_erp.user_account operator_account ON operator_account.id=receipt.actor_account_id
          LEFT JOIN naijue_erp.staff operator_staff ON operator_staff.id=operator_account.staff_id`;
        const predicate = `($4::date IS NULL OR display_date >= to_char($4::date,'YYYY-MM-DD'))
          AND ($5::date IS NULL OR display_date <= to_char($5::date,'YYYY-MM-DD'))
          AND ($6::text IS NULL OR display_business_type=$6::text)
          AND ($7::text='' OR strpos(lower(coalesce(display_source_number,'')),lower($7::text))>0)`;
        const values = [parameters.warehouseId, warehouse.hallId, parameters.skuId, f.dateFrom, f.dateTo, f.businessType, f.source];
        const pageValues = [...values, parameters.pageSize, ((BigInt(parameters.page)-1n)*20n).toString()];
        let total: unknown;
        if (this.runtime27) {
          // Exact total and page share narrow, just-qualified facts in this RR
          // statement. Operator and display provenance join only page IDs.
          const needsDocuments = f.businessType !== null || f.source !== "";
          const matchingSource = needsDocuments ? `${source} ${headers}` :
            "FROM naijue_erp.inventory_ledger l JOIN naijue_erp.warehouse w ON w.id=l.warehouse_id";
          const result = (await query(`/* inventory-ledger:numbered-with-count */
            WITH filter_facts AS (
              SELECT l.id, l.posted_at, ${displayDate} AS display_date,
                ${needsDocuments ? displayBusinessType : "NULL::text"} AS display_business_type,
                ${needsDocuments ? displaySourceNumber : "NULL::text"} AS display_source_number
              ${matchingSource} WHERE ${exactKey}
            ), matching AS MATERIALIZED (
              SELECT id, posted_at FROM filter_facts WHERE ${predicate}
            ), page_keys AS MATERIALIZED (
              SELECT id,posted_at FROM matching ORDER BY posted_at DESC,id DESC LIMIT $8 OFFSET $9::bigint
            ), page_rows AS (
              SELECT page_row.* FROM page_keys keys CROSS JOIN LATERAL (
                ${display} WHERE ${exactKey} AND l.id=keys.id OFFSET 0
              ) page_row
            )
            SELECT page_rows.*, totals.total FROM
              (SELECT count(*)::text AS total FROM matching) totals
              LEFT JOIN page_rows ON true ORDER BY page_rows.posted_at DESC, page_rows.id DESC`, pageValues)).rows;
          total = result[0]?.total;
          rows = result.filter(row => row.id !== null);
        } else {
          const scoped = `WITH ledger_display AS (${display} WHERE ${exactKey})`;
          total = one(await query(`/* inventory-ledger:filtered-count */ ${scoped} SELECT count(*)::text AS total FROM ledger_display WHERE ${predicate}`, values)).total;
          rows = (await query(`/* inventory-ledger:numbered-entries */ ${scoped} SELECT * FROM ledger_display WHERE ${predicate}
          ORDER BY posted_at DESC, id DESC LIMIT $8 OFFSET $9::bigint`, pageValues)).rows;
        }
        integrity(typeof total === "string" && /^(0|[1-9]\d{0,127})$/.test(total), "Exact filtered inventory ledger total is unavailable"); filteredTotal = total;

      } else {
        rows = (await query(`/* inventory-ledger:entries */ SELECT ${columns}${restrictSalespersonHall ? ", sh.hall_id AS source_sales_hall_id" : ""} ${source}${restrictSalespersonHall ? " LEFT JOIN naijue_erp.sales_header sh ON sh.id = sl.sales_id" : ""}
        WHERE ${exactKey}
          AND ($4::timestamptz IS NULL OR (l.posted_at, l.id) < ($4::timestamptz, $5::uuid))
        ORDER BY l.posted_at DESC, l.id DESC LIMIT $6`, [parameters.warehouseId, warehouse.hallId, parameters.skuId,
        parameters.after?.postedAt ?? null, parameters.after?.entryId ?? null, parameters.pageSize + 1])).rows;
      }
      integrity(rows.length <= parameters.pageSize + 1, "Inventory ledger driver exceeded bounded page");
      // Validate the look-ahead row too: malformed/unpublished facts cannot become a mere hasMore hint.
      integrity(rows.every(row => row.warehouse_id === parameters.warehouseId && row.sku_id === parameters.skuId), "Ledger facts escaped their exact key");
      const entries = rows.map(row => {
        const entry = decodeEntry(row, batchId);
        // Explicit stored NULL/NULL alone means unknown. Missing projection,
        // partial values or a driver numeric coercion are integrity failures.
        // Validate keyset lookahead too, without adding display to legacy wire.
        const balanceTransition = decodeInventoryLedgerBalancePair(row.quantity_before, row.quantity_after,
          { eventKind: entry.eventKind, sourceKind: entry.source.kind, quantityDelta: entry.quantityDelta },
          () => { throw new DomainError("INVENTORY_INTEGRITY_FAILED", "Invalid recorded native inventory balance pair"); });
        const maskPurchaseIdentity = hideSupplyChain && entry.source.kind === "PURCHASE";
        const maskRow = (!canSeeStocktake && entry.source.kind === "STOCKTAKE") || (restrictSalespersonHall && !maskPurchaseIdentity && (
          maskCrossHall
          || (entry.source.kind === "SALES" && (read.actor.hallId === null || row.source_sales_hall_id !== read.actor.hallId))
          || (entry.source.kind === "HISTORY_REVISION" && entry.source.documentKind === "SALES" && (read.actor.hallId === null || row.history_sales_hall_id !== read.actor.hallId))
        ));
        return {
          ...entry,
          ...(maskRow || maskPurchaseIdentity ? { source: maskLedgerSource(entry.source) } : {}),
          ...(parameters.page !== undefined ? { display: displayEntry(row, balanceTransition, maskRow, maskRow || maskPurchaseIdentity) } : {}),
        };
      });
      const all = checkedInventoryLedgerSnapshot({ readReference: randomUUID(), readiness: "ready", data: {
        pageSize: parameters.page !== undefined ? parameters.pageSize : parameters.pageSize + 1, labelBasis: "CURRENT_REFERENCE", warehouse: { id: w.id, hallId: w.hall_id, label: w.name },
        sku: { id: s.id, code: s.sku_code, product: { id: s.product_id, code: s.product_code, name: s.product_name }, color: { id: s.color_id, label: s.color_name },
          fit: { id: s.fit_id, code: s.fit_code, label: s.fit_name }, sizeGroup: { id: s.size_group_id, label: s.size_group_name }, size: { id: s.size_id, code: s.size_code, label: s.size_name } },
        entries, nextCursor: null, ...(parameters.page !== undefined ? { page: parameters.page, filteredTotal: filteredTotal! } : {})
      } }, parameters.page !== undefined ? parameters : { ...parameters, pageSize: parameters.pageSize + 1 }, scope);
      if (parameters.page !== undefined) return all;
      const visible = all.data.entries.slice(0, parameters.pageSize); const last = visible.at(-1);
      return checkedInventoryLedgerSnapshot({ ...all, data: { ...all.data, pageSize: parameters.pageSize, entries: visible,
        nextCursor: entries.length > parameters.pageSize && last ? { postedAt: last.postedAt, entryId: last.id } : null } }, parameters, scope);
    });
  }
}
