import { sqlColumns } from "./sql-columns.ts";
import { checkedDbRuntimeCapability, type DbRuntimeCapability } from './db-runtime-capability.ts';
import type { InventoryBalanceRow, InventoryLedgerRow } from "../../../packages/domain/src/inventory.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { EntityId } from "../../../packages/domain/src/values.ts";
import { booleanValue, COMPLETE_SCOPE_DECISION, decodeImportCheckpoint, quantityFromSql, sqlUtcTimestamp, stringValue, versionFromSql, versionToSql } from "./codec.ts";
import type { PgSalesResult, PgSalesClient } from "./sales-unit-of-work.ts";
import { addQuantity, quantity, version, nextVersion } from "../../../packages/domain/src/values.ts";

type Query = (sql: string, values?: unknown[]) => Promise<PgSalesResult>;
type PostingProof = Pick<InventoryLedgerRow, "warehouseId" | "skuId" | "quantityDelta" | "operationId" | "postedAt" | "reversesEntryId" | "baselineAnchorOperationId">
  & { readonly eventKind: InventoryLedgerRow["eventKind"] };
interface Key { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }
interface PreparedLiveLedgerAppend {
  readonly quantityBefore: InventoryBalanceRow["quantity"];
  readonly quantityAfter: InventoryBalanceRow["quantity"];
}
interface PendingLiveLedgerAppend {
  readonly row: InventoryLedgerRow; readonly expected: InventoryBalanceRow;
  readonly token: PreparedLiveLedgerAppend; appended: boolean;
}
const key = (warehouse: string, sku: string): string => JSON.stringify([warehouse, sku]);
const integrity = (condition: unknown, message: string): void => requireDomain(condition, "INVENTORY_INTEGRITY_FAILED", message);
/** One command transaction owns this object. No proof/cache survives COMMIT, rollback or callback close. */
export class PostgresPostingBalances {
  private readonly query: Query;
  private locked: Set<string> | undefined;
  private readonly balances = new Map<string, InventoryBalanceRow>();
  private readonly missing = new Map<string, Key>();
  private readonly provenZero = new Set<string>();
  private readonly firstEffects = new Map<string, PostingProof>();
  private readonly liveByKey = new Map<string, PendingLiveLedgerAppend>();
  private liveWriteFailed = false;
  private batchId: string | undefined;
  private runtime27: { readonly client: PgSalesClient; readonly capability: DbRuntimeCapability } | undefined;
  constructor(query: Query) {
    this.query = query;
  }
  static forRuntime27(client: PgSalesClient, capability: DbRuntimeCapability, assertActive: () => void): PostgresPostingBalances {
    const checked = checkedDbRuntimeCapability(capability);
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
    if (unique.length === 0) return;
    await this.query("SELECT naijue_erp.inventory_key_lock_batch($1::uuid[], $2::uuid[])",
      [unique.map(([, row]) => row.warehouseId), unique.map(([, row]) => row.skuId)]);
    const rows = (await this.query(`SELECT b.warehouse_id, b.sku_id, b.quantity::text, b.version, b.last_operation_id, ${sqlUtcTimestamp("b.updated_at")} AS updated_at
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
    for (const [id, row] of unique) if (!this.balances.has(id)) this.missing.set(id, row);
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
    this.batchId = entityId("operation", stringValue(row.id));
    return this.batchId;
  }
  async assertZero(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<void> {
    const identity = key(warehouseId, skuId);
    requireDomain(this.locked?.has(identity) && !this.balances.has(identity), "TRANSACTION_SCOPE", "Only an absent locked posting key can acquire a zero proof");
    if (this.provenZero.has(identity)) return;
    if (this.missing.size > 1) return this.proveMissing();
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
  private async proveMissing(): Promise<void> {
    const params = sqlColumns([...this.missing.values()].map(k => [k.warehouseId, k.skuId]));
    if (this.runtime27) await this.runtime27.capability.assertReady(this.runtime27.client, "INVENTORY_ADMISSION");
    const result = this.runtime27
      ? await this.query(`/* runtime27:baseline-scope-zero */ SELECT k.wid AS warehouse_id, k.sid AS sku_id,
          naijue_erp.standard_inventory_key_proof(k.wid,k.sid)->>'state' AS state,
          NOT EXISTS(SELECT FROM naijue_erp.inventory_balance WHERE warehouse_id=k.wid AND sku_id=k.sid) AS balance_absent,
          NOT EXISTS(SELECT FROM naijue_erp.inventory_ledger WHERE warehouse_id=k.wid AND sku_id=k.sid) AS ledger_absent
          FROM unnest($1::uuid[], $2::uuid[]) k(wid,sid)`, params)
      : await this.query(`/* posting:zero-key */ SELECT w.id AS warehouse_id, s.id AS sku_id,
      EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = $3::uuid AND r.status = 'IMPORTED'
        AND r.target_type = 'WAREHOUSE' AND r.target_id = w.id) AS warehouse_published,
      EXISTS (SELECT 1 FROM naijue_erp.import_record r WHERE r.import_batch_id = $3::uuid AND r.status = 'IMPORTED'
        AND r.target_type = 'SKU' AND r.target_id = s.id) AS sku_published,
      NOT EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b WHERE b.warehouse_id = w.id AND b.sku_id = s.id) AS balance_absent,
      NOT EXISTS (SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id = w.id AND l.sku_id = s.id) AS ledger_absent,
      m.size_id IS NOT NULL AS valid_size
      FROM unnest($1::uuid[], $2::uuid[]) k(wid,sid) JOIN naijue_erp.warehouse w ON w.id=k.wid JOIN naijue_erp.hall h ON h.id = w.hall_id
      JOIN naijue_erp.sku s ON s.id = k.sid JOIN naijue_erp.product p ON p.id = s.product_id
      JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id
      JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = s.size_id
      ORDER BY w.id,s.id FOR SHARE OF w, h, s, p, c, f, m`, [...params, await this.publication()]);
    const verified = new Set<string>();
    for (const row of result.rows) {
      const id = key(stringValue(row.warehouse_id), stringValue(row.sku_id));
      requireDomain(this.missing.has(id) && !verified.has(id) && (this.runtime27
        ? row.state === "EXPLICIT_ZERO" : row.warehouse_published === true && row.sku_published === true),
        "INVENTORY_NOT_READY", "Missing or ambiguous baseline proof");
      requireDomain(row.balance_absent === true && row.ledger_absent === true && (this.runtime27 || row.valid_size === true),
        this.runtime27 ? "INVENTORY_NOT_READY" : "INVENTORY_INTEGRITY_FAILED", "Expected unused baseline key");
      verified.add(id);
    }
    requireDomain(verified.size === this.missing.size, "INVENTORY_NOT_READY", "Incomplete baseline proofs");
    for (const id of verified) this.provenZero.add(id);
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
    requireDomain(this.locked && this.provenZero.size === this.missing.size,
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
  /** A ledger BEFORE trigger reads the preceding balance. Repeated keys therefore
   * advance in successive rounds, with one CAS per key in each round. */
  async postBatch(input: readonly InventoryLedgerRow[]): Promise<void> {
    this.assertLiveComplete();
    requireDomain(!this.firstEffects.size, "TRANSACTION_SCOPE", "Complete any pending first effect before posting a batch");
    const rounds: InventoryLedgerRow[][] = [], depth = new Map<string, number>();
    for (const row of structuredClone(input)) {
      const id = key(row.warehouseId, row.skuId), i = depth.get(id) ?? 0;
      (rounds[i] ??= []).push(row);
      depth.set(id, i + 1);
    }
    try {
      for (const rows of rounds) {
        const kind = rows[0]!.source.kind;
        const sourceColumn = { SALES: "source_sales_line_id", TRANSFER: "source_transfer_line_id",
          PURCHASE: "source_purchase_line_id", STOCKTAKE: "source_stocktake_line_id" }[kind];
        const ledger = rows.map(row => {
          const source = row.source;
          integrity(source.kind === kind, "Mixed inventory source");
          const lineId = source.kind === "SALES" ? source.salesLineId : source.kind === "TRANSFER" ? source.transferLineId
            : source.kind === "PURCHASE" ? source.purchaseLineId : source.stocktakeLineId;
          const token = this.prepareLiveAppend(row);
          return [row.id,row.operationId,row.eventKind,row.warehouseId,row.skuId,row.quantityDelta.toString(),lineId,
            source.endpoint,versionToSql(row.sourceDocumentVersion),row.reversesEntryId,row.businessDate,row.postedAt,
            token.quantityBefore.toString(),token.quantityAfter.toString(),row.baselineAnchorOperationId ?? null];
        });
        const written = await this.query(`INSERT INTO naijue_erp.inventory_ledger (id, operation_id, event_kind, warehouse_id, sku_id, quantity_delta,
          ${sourceColumn}, endpoint, source_document_version, reverses_entry_id, business_date, posted_at, quantity_before, quantity_after, baseline_anchor_operation_id)
          SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::uuid[], $5::uuid[], $6::bigint[], $7::uuid[],
            $8::text[], $9::integer[], $10::uuid[], $11::date[], $12::timestamptz[], $13::bigint[], $14::bigint[], $15::uuid[])`, sqlColumns(ledger));
        integrity(written.rowCount === rows.length, "Incomplete inventory ledger batch");
        const inserts: unknown[][] = [], updates: unknown[][] = [];
        for (const [id, { expected: b }] of this.liveByKey) {
          const prev = this.balances.get(id);
          const values = [b.warehouseId,b.skuId,b.quantity.toString(),versionToSql(b.version),b.lastOperationId,b.updatedAt];
          if (prev) updates.push([...values, versionToSql(prev.version)]);
          else inserts.push(values);
        }
        if (inserts.length) {
          const result = await this.query(`INSERT INTO naijue_erp.inventory_balance (warehouse_id, sku_id, quantity, version, last_operation_id, updated_at)
            SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::bigint[], $4::integer[], $5::uuid[], $6::timestamptz[])
            ON CONFLICT (warehouse_id, sku_id) DO NOTHING`, sqlColumns(inserts));
          requireDomain(result.rowCount === inserts.length, "VERSION_CONFLICT", "Inventory first-insert failed");
        }
        if (updates.length) {
          const result = await this.query(`UPDATE naijue_erp.inventory_balance b SET quantity=u.qty, version=u.ver, last_operation_id=u.op, updated_at=u.ts
            FROM unnest($1::uuid[], $2::uuid[], $3::bigint[], $4::integer[], $5::uuid[], $6::timestamptz[], $7::integer[]) u(wid,sid,qty,ver,op,ts,prior)
            WHERE b.warehouse_id=u.wid AND b.sku_id=u.sid AND b.version=u.prior`, sqlColumns(updates));
          requireDomain(result.rowCount === updates.length, "VERSION_CONFLICT", "Inventory compare-and-swap failed");
        }
        integrity(this.liveByKey.size === rows.length, "Unexpected pending inventory effects");
        for (const [id, pending] of this.liveByKey) this.balances.set(id, pending.expected);
        this.liveByKey.clear();
      }
    } catch (error) {
      this.liveWriteFailed = true;
      throw error;
    }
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
