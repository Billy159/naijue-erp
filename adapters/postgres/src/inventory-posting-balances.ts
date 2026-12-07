import { checkedRuntime27CommandCapability, type Runtime27CommandCapability } from './runtime27-command-capability.ts';
import type { InventoryBalanceRow, InventoryLedgerRow } from "../../../packages/domain/src/inventory.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { EntityId } from "../../../packages/domain/src/values.ts";
import { booleanValue, COMPLETE_SCOPE_DECISION, decodeImportCheckpoint, quantityFromSql, stringValue, versionFromSql, versionToSql } from "./codec.ts";
import type { PgSalesResult, PgSalesClient } from "./sales-unit-of-work.ts";
import { addQuantity, quantity, version, nextVersion } from "../../../packages/domain/src/values.ts";

type Query = (sql: string, values?: unknown[]) => Promise<PgSalesResult>;
type PostingProof = Pick<InventoryLedgerRow, "warehouseId" | "skuId" | "quantityDelta" | "operationId" | "postedAt" | "reversesEntryId" | "baselineAnchorOperationId">
  & { readonly eventKind: InventoryLedgerRow["eventKind"] };
interface Key { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }
export interface PreparedLiveLedgerAppend {
  readonly quantityBefore: InventoryBalanceRow["quantity"];
  readonly quantityAfter: InventoryBalanceRow["quantity"];
}
interface PendingLiveLedgerAppend {
  readonly row: InventoryLedgerRow; readonly expected: InventoryBalanceRow;
  readonly token: PreparedLiveLedgerAppend; appended: boolean;
}
const key = (warehouse: string, sku: string): string => JSON.stringify([warehouse, sku]);
const stamp = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const integrity = (condition: unknown, message: string): void => requireDomain(condition, "INVENTORY_INTEGRITY_FAILED", message);
/** Constant-size native capability proof, exact table/trigger pairs. Not protection against a privileged owner bypassing guards. */
const GUARDS = `/* posting:guards */ SELECT
  EXISTS (SELECT 1 FROM naijue_erp.schema_migration WHERE version = 8)
  AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = 'naijue_erp.inventory_ledger'::regclass
    AND confrelid = 'naijue_erp.inventory_balance'::regclass AND conname = 'ledger_retains_balance'
    AND contype = 'f' AND convalidated AND condeferrable AND confdeltype = 'a')
  AND (NOT EXISTS(SELECT 1 FROM naijue_erp.schema_migration WHERE version=27) OR NOT EXISTS(
    SELECT 1 FROM (VALUES ('sales_header','sales_cutoff_freeze','guard_unified_document'),
      ('transfer_header','transfer_header_provenance','guard_unified_document'),
      ('inventory_ledger','baseline_reversal_source','validate_unified_baseline_reversal'),
      ('operation_receipt','unified_ordinary_operation_consistency','validate_unified_ordinary_operation')) required(table_name,trigger_name,function_name)
    WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
      JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE t.tgrelid=to_regclass('naijue_erp.'||required.table_name)
        AND t.tgname=required.trigger_name AND t.tgenabled='O' AND n.nspname='naijue_erp' AND p.proname=required.function_name)))
  AND NOT EXISTS (SELECT 1 FROM (VALUES
    ('inventory_ledger', 'immutable_ledger'), ('import_record', 'immutable_import_record'),
    ('audit_change', 'immutable_audit'), ('operation_receipt', 'immutable_receipt'),
    ('import_batch', 'import_batch_transition'), ('import_batch', 'import_batch_command_consistency'),
    ('inventory_balance', 'inventory_balance_identity'), ('inventory_balance', 'sparse_balance_final_consistency'),
    ('inventory_ledger', 'cutoff_ledger_guard'), ('import_record', 'import_record_identity'),
    ('warehouse', 'warehouse_import_identity'), ('sku', 'sku_import_identity'),
    ('import_record', 'import_source_final_consistency'), ('inventory_ledger', 'baseline_source_final_consistency'),
    ('operation_receipt', 'import_operation_consistency'), ('inventory_ledger', 'cutoff_ledger_no_truncate'),
    ('inventory_balance', 'cutoff_balance_no_truncate'), ('import_record', 'cutoff_sources_no_truncate'),
    ('import_batch', 'cutoff_batch_no_truncate'), ('operation_receipt', 'cutoff_receipts_no_truncate'),
    ('audit_change', 'cutoff_audits_no_truncate'), ('warehouse', 'cutoff_warehouse_no_truncate'), ('sku', 'cutoff_sku_no_truncate'),
    ('inventory_ledger', 'validate_sales_ledger_source'), ('inventory_ledger', 'validate_transfer_ledger_source'),
    ('inventory_ledger', 'ledger_receipt_source_coherence'), ('operation_receipt', 'sales_receipt_final_consistency'),
    ('operation_receipt', 'transfer_receipt_final_consistency')
  ) AS required(table_name, trigger_name) WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp'
      AND c.relname = required.table_name AND t.tgname = required.trigger_name AND t.tgenabled = 'O'))
  AND NOT EXISTS (SELECT 1 FROM (VALUES ('import_batch', 'import_one_published_cutoff'), ('import_record',
    CASE WHEN EXISTS(SELECT 1 FROM naijue_erp.schema_migration WHERE version=27)
      THEN 'import_document_target_once' ELSE 'import_scope_target_once' END))
    AS required(table_name, index_name) WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class c ON c.oid = i.indrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_class x ON x.oid = i.indexrelid WHERE n.nspname = 'naijue_erp' AND c.relname = required.table_name
      AND x.relname = required.index_name AND i.indisunique AND i.indisvalid AND i.indisready)) AS integrity_guards_present`;

/** One command transaction owns this object. No proof/cache survives COMMIT, rollback or callback close. */
export class PostgresPostingBalances {
  private readonly query: Query;
  private locked: Set<string> | undefined;
  private readonly balances = new Map<string, InventoryBalanceRow>();
  private readonly provenZero = new Set<string>();
  private readonly firstEffects = new Map<string, PostingProof>();
  private readonly liveByKey = new Map<string, PendingLiveLedgerAppend>();
  private liveWriteFailed = false;
  private batchId: string | undefined;
  private runtime27: { readonly client: PgSalesClient; readonly capability: Runtime27CommandCapability } | undefined;
  constructor(query: Query) {
    this.query = query;
  }
  static forRuntime27(client: PgSalesClient, capability: Runtime27CommandCapability, assertActive: () => void): PostgresPostingBalances {
    const checked = checkedRuntime27CommandCapability(capability);
    if (typeof client?.query !== "function" || typeof assertActive !== "function") throw new TypeError("Original active runtime27 client required");
    const active = () => { const result: unknown = assertActive(); if (result !== undefined) throw new TypeError("Active transaction guard cannot return a substitute"); };
    const balances = new PostgresPostingBalances(async (sql, values) => { active(); const result = await client.query(sql, values); active(); return result; });
    balances.runtime27 = Object.freeze({ client, capability: checked });
    return balances;
  }
  async lock(keys: readonly Key[]): Promise<void> {
    requireDomain(this.locked === undefined, "TRANSACTION_SCOPE", "Lock the complete posting set exactly once");
    const unique = [...new Map(keys.map(row => {
      const warehouseId = entityId("warehouse", row.warehouseId), skuId = entityId("sku", row.skuId);
      return [key(warehouseId, skuId), { warehouseId, skuId }] as const;
    })).entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    if (this.runtime27) await this.runtime27.capability.assertReady(this.runtime27.client, "INVENTORY_ADMISSION");
    this.locked = new Set(unique.map(([identity]) => identity));
    // Separate awaited calls make evaluation order explicit, independent of a SQL planner's target-list evaluation.
    for (const [, row] of unique) await this.query("SELECT naijue_erp.inventory_key_lock($1::uuid, $2::uuid)", [row.warehouseId, row.skuId]);
    if (unique.length === 0) return;
    const rows = (await this.query(`SELECT b.warehouse_id, b.sku_id, b.quantity::text, b.version, b.last_operation_id, ${stamp("b.updated_at")} AS updated_at
      FROM naijue_erp.inventory_balance b JOIN unnest($1::uuid[], $2::uuid[]) AS k(warehouse_id, sku_id)
      ON k.warehouse_id = b.warehouse_id AND k.sku_id = b.sku_id ORDER BY b.warehouse_id, b.sku_id FOR UPDATE OF b`,
    [unique.map(([, row]) => row.warehouseId), unique.map(([, row]) => row.skuId)])).rows;
    for (const row of rows) {
      const balance: InventoryBalanceRow = { warehouseId: entityId("warehouse", stringValue(row.warehouse_id)), skuId: entityId("sku", stringValue(row.sku_id)),
        quantity: quantityFromSql(row.quantity), version: versionFromSql(row.version), lastOperationId: row.last_operation_id === null ? null : entityId("operation", stringValue(row.last_operation_id)), updatedAt: stringValue(row.updated_at) };
      const identity = key(balance.warehouseId, balance.skuId);
      integrity(this.locked.has(identity) && !this.balances.has(identity), "Unexpected or duplicate locked balance");
      this.balances.set(identity, balance);
    }
  }
  get(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): InventoryBalanceRow | undefined {
    requireDomain(this.locked?.has(key(warehouseId, skuId)), "TRANSACTION_SCOPE", "Balance must belong to the complete locked posting set");
    return structuredClone(this.balances.get(key(warehouseId, skuId)));
  }
  private async publication(): Promise<string> {
    if (this.batchId !== undefined) return this.batchId;
    if(this.runtime27){
      await this.runtime27.capability.assertReady(this.runtime27.client,'INVENTORY_ADMISSION');
      const rows=(await this.query(`/* runtime27:publication */ SELECT id, naijue_erp.standard_business_ready() AS ready
        FROM naijue_erp.import_batch WHERE status='IMPORTED' AND inventory_mode='CUTOFF_STOCK_BASELINE'
        AND mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1' AND completed_at IS NOT NULL ORDER BY id LIMIT 2`)).rows;
      requireDomain(rows.length===1&&rows[0]!.ready===true,'INVENTORY_NOT_READY','One completely published standard baseline and document publication required');
      this.batchId=entityId('operation',stringValue(rows[0]!.id));return this.batchId;
    }
    const rows = (await this.query(`/* posting:publication */ SELECT b.id, b.checkpoint, b.completed_at IS NOT NULL AS completed,
      EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = b.id AND r.status = 'IMPORTED'
        AND r.target_type = 'IMPORT_BATCH' AND r.target_id = b.id AND r.source_entity_type = 'INVENTORY_SCOPE_APPROVAL'
        AND r.source_key = 'FINAL_COMPLETE_SCOPE' AND r.decision_reason = $1 AND r.source_record_hash = b.source_hash
        AND r.source_file_ref = b.source_manifest_ref) AS final_approval
      FROM naijue_erp.import_batch b WHERE b.status = 'IMPORTED' AND b.inventory_mode = 'CUTOFF_STOCK_BASELINE' ORDER BY b.id LIMIT 2`, [COMPLETE_SCOPE_DECISION])).rows;
    requireDomain(rows.length > 0, "INVENTORY_NOT_READY", "No completely published inventory takeover is available");
    integrity(rows.length === 1, "Multiple published initial scopes are not legal");
    const row = rows[0]!;
    integrity(booleanValue(row.completed) && booleanValue(row.final_approval), "Complete immutable scope approval is unavailable");
    const checkpoint = decodeImportCheckpoint(row.checkpoint);
    integrity(checkpoint.sequence > 0 && checkpoint.expected.IMPORT_BATCH === 1
      && Object.entries(checkpoint.expected).every(([kind, expected]) => checkpoint.counts[kind as keyof typeof checkpoint.counts] === expected)
      && checkpoint.cursor === Object.values(checkpoint.counts).reduce((sum, value) => sum + value, 0), "Published checkpoint is incomplete");
    const guards = (await this.query(GUARDS)).rows;
    integrity(guards.length === 1 && booleanValue(guards[0]!.integrity_guards_present), "Native runtime sparse first-use guards are unavailable");
    this.batchId = entityId("operation", stringValue(row.id));
    return this.batchId;
  }
  async assertZero(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<void> {
    const identity = key(warehouseId, skuId);
    requireDomain(this.locked?.has(identity) && !this.balances.has(identity), "TRANSACTION_SCOPE", "Only an absent locked posting key can acquire a zero proof");
    if (this.provenZero.has(identity)) return;
    if (this.runtime27) {
      await this.runtime27.capability.assertReady(this.runtime27.client, "INVENTORY_ADMISSION");
      const rows = (await this.query(`/* runtime27:baseline-scope-zero */ SELECT naijue_erp.standard_inventory_key_proof($1::uuid,$2::uuid)->>'state' AS state,
        NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_balance WHERE warehouse_id=$1::uuid AND sku_id=$2::uuid) AS balance_absent,
        NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger WHERE warehouse_id=$1::uuid AND sku_id=$2::uuid) AS ledger_absent`, [warehouseId, skuId])).rows;
      requireDomain(rows.length === 1 && rows[0]!.state === "EXPLICIT_ZERO" && rows[0]!.balance_absent === true && rows[0]!.ledger_absent === true,
        "INVENTORY_NOT_READY", "First stock posting requires a published complete baseline scope and an unused locked key");
      this.provenZero.add(identity); return;
    }
    const batchId = await this.publication();
    const rows = (await this.query(`/* posting:zero-key */ SELECT w.id AS warehouse_id, s.id AS sku_id,
      EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = $3::uuid AND r.status = 'IMPORTED'
        AND r.target_type = 'WAREHOUSE' AND r.target_id = w.id) AS warehouse_published,
      EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = $3::uuid AND r.status = 'IMPORTED'
        AND r.target_type = 'SKU' AND r.target_id = s.id) AS sku_published,
      NOT EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b WHERE b.warehouse_id = w.id AND b.sku_id = s.id) AS balance_absent,
      NOT EXISTS (SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id = w.id AND l.sku_id = s.id) AS ledger_absent,
      m.size_id IS NOT NULL AS valid_size
      FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id = w.hall_id
      JOIN naijue_erp.sku s ON s.id = $2::uuid JOIN naijue_erp.product p ON p.id = s.product_id
      JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id
      JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = s.size_id
      WHERE w.id = $1::uuid FOR SHARE OF w, h, s, p, c, f, m`, [warehouseId, skuId, batchId])).rows;
    requireDomain(rows.length === 1 && rows[0]!.warehouse_id === warehouseId && rows[0]!.sku_id === skuId
      && booleanValue(rows[0]!.warehouse_published) && booleanValue(rows[0]!.sku_published), "INVENTORY_NOT_READY", "Exact native posting key is outside the proven published scope");
    const row = rows[0]!;
    integrity(booleanValue(row.balance_absent) && booleanValue(row.ledger_absent) && booleanValue(row.valid_size), "Missing balance is not a previously unused valid native key");
    this.provenZero.add(identity);
  }
  assertCanAppend(row: PostingProof): void {
    const identity = key(row.warehouseId, row.skuId);
    requireDomain(this.locked?.has(identity), "TRANSACTION_SCOPE", "Ledger key must belong to the complete locked posting set");
    requireDomain(this.balances.has(identity) || (this.provenZero.has(identity)
      && (row.eventKind === "APPROVE" || (row.eventKind === "UNAPPROVE" && row.baselineAnchorOperationId != null)) && row.reversesEntryId === null),
      "INVENTORY_NOT_READY", "Ledger requires an existing balance or explicit published-zero first approval/baseline reversal proof");
    requireDomain(!this.firstEffects.has(identity), "TRANSACTION_SCOPE", "Persist the first actual balance before another same-key effect");
    requireDomain(!this.liveByKey.has(identity), "TRANSACTION_SCOPE", "Persist the prepared live effect before another same-key append");
  }
  prepareLiveAppend(input: InventoryLedgerRow): PreparedLiveLedgerAppend {
    const row = structuredClone(input);
    requireDomain((row.eventKind === "APPROVE" || row.eventKind === "UNAPPROVE")
      && (row.source.kind === "SALES" || row.source.kind === "TRANSFER" || row.source.kind === "PURCHASE" || row.source.kind === "STOCKTAKE")
      && ((row.eventKind === "UNAPPROVE" && ((row.reversesEntryId !== null) !== (row.baselineAnchorOperationId != null)))
        || (row.eventKind === "APPROVE" && row.reversesEntryId === null && row.baselineAnchorOperationId == null))
      && row.quantityDelta !== 0n, "TRANSACTION_SCOPE", "Only exact native live effects may prepare recorded balances");
    requireDomain(this.locked && [...this.locked].every(identity => this.balances.has(identity) || this.provenZero.has(identity)),
      "INVENTORY_NOT_READY", "Every locked ordinary posting key requires known stock or its own explicit published-zero proof before any append");
    this.assertCanAppend(row);
    requireDomain(!this.liveWriteFailed, "TRANSACTION_SCOPE", "A failed live write requires transaction abandonment");
    const previous = this.get(row.warehouseId, row.skuId);
    const before = previous === undefined ? quantity("0") : previous.quantity;
    const after = addQuantity(before, row.quantityDelta);
    const expected: InventoryBalanceRow = { warehouseId: row.warehouseId, skuId: row.skuId,
      quantity: after, version: previous === undefined ? version(1) : nextVersion(previous.version),
      lastOperationId: row.operationId, updatedAt: row.postedAt };
    versionToSql(expected.version);
    const token = Object.freeze({ quantityBefore: before, quantityAfter: after });
    const pending: PendingLiveLedgerAppend = { row, expected: Object.freeze(expected), token, appended: false };
    this.liveByKey.set(key(row.warehouseId, row.skuId), pending);
    return token;
  }
  didAppendLive(token: PreparedLiveLedgerAppend): void {
    let pending: PendingLiveLedgerAppend | undefined;
    for (const candidate of this.liveByKey.values()) { if (candidate.token === token) { pending = candidate; break; } }
    requireDomain(pending && !pending.appended, "TRANSACTION_SCOPE", "An unacknowledged token from this exact manager is required");
    pending.appended = true;
    if (!this.balances.has(key(pending.row.warehouseId, pending.row.skuId)))
      this.firstEffects.set(key(pending.row.warehouseId, pending.row.skuId), structuredClone(pending.row));
  }
  didAppend(row: PostingProof): void {
    requireDomain(!this.liveByKey.has(key(row.warehouseId, row.skuId)), "TRANSACTION_SCOPE", "Prepared live append requires its exact token acknowledgement");
    if (!this.balances.has(key(row.warehouseId, row.skuId))) this.firstEffects.set(key(row.warehouseId, row.skuId), structuredClone(row));
  }
  /** Success boundary only: close/rollback must remain unconditional and nonthrowing.
   * Neither a prepared-only nor an acknowledged-but-unpersisted effect may commit. */
  assertLiveComplete(): void {
    integrity(!this.liveWriteFailed && this.liveByKey.size === 0, "Unfinished or failed live inventory posting cannot commit");
  }
  async put(input: InventoryBalanceRow): Promise<void> {
    // Bind validation, SQL parameters and post-await cache to the same private
    // value snapshot. TypeScript readonly does not freeze caller-owned aliases.
    const row: InventoryBalanceRow = structuredClone(input);
    integrity(!this.liveWriteFailed, "A failed live write requires transaction abandonment");
    const identity = key(row.warehouseId, row.skuId); const previous = this.get(row.warehouseId, row.skuId);
    const live = this.liveByKey.get(identity);
    if (live) requireDomain(live.appended && row.quantity === live.expected.quantity
      && row.version === live.expected.version && row.lastOperationId === live.expected.lastOperationId
      && row.updatedAt === live.expected.updatedAt,
    "INVENTORY_INTEGRITY_FAILED", "Balance must persist this exact acknowledged live transition");
    let result: PgSalesResult;
    let attempted = false;
    try {
      if (previous === undefined) {
        const first = this.firstEffects.get(identity);
        requireDomain(this.provenZero.has(identity) && first && row.version === 1 && row.quantity === first.quantityDelta
          && row.lastOperationId === first.operationId && row.updatedAt === first.postedAt,
          "INVENTORY_NOT_READY", "First balance must be the exact appended ordinary event, never a zero placeholder");
        attempted = true;
        result = await this.query(`INSERT INTO naijue_erp.inventory_balance (warehouse_id, sku_id, quantity, version, last_operation_id, updated_at)
          VALUES ($1, $2, $3::bigint, $4, $5, $6::timestamptz) ON CONFLICT (warehouse_id, sku_id) DO NOTHING`,
        [row.warehouseId, row.skuId, row.quantity.toString(), versionToSql(row.version), row.lastOperationId, row.updatedAt]);
      } else {
        requireDomain(row.version === previous.version + 1, "VERSION_CONFLICT", "Balance must advance exactly once per effect");
        attempted = true;
        result = await this.query(`UPDATE naijue_erp.inventory_balance SET quantity = $3, version = $4, last_operation_id = $5, updated_at = $6
          WHERE warehouse_id = $1 AND sku_id = $2 AND version = $7`,
        [row.warehouseId, row.skuId, row.quantity.toString(), versionToSql(row.version), row.lastOperationId, row.updatedAt, versionToSql(previous.version)]);
      }
      requireDomain(result.rowCount === 1, "VERSION_CONFLICT", "Inventory first-insert or compare-and-swap failed");
    } catch (error) {
      // A caller catching a failed/uncertain live CAS may not retry and clear the
      // pending token. The original unit of work must roll this transaction back.
      if (live && attempted) this.liveWriteFailed = true;
      throw error;
    }
    this.balances.set(identity, structuredClone(row)); this.firstEffects.delete(identity);
    if (live) this.liveByKey.delete(identity);
  }
}
