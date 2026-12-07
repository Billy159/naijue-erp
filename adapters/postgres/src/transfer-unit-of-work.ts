import { canonicalDocumentInventorySnapshot, planPublishedDocumentInventoryAnchor, type DocumentInventoryAnchor, type DocumentInventorySnapshot } from '../../../packages/domain/src/document-inventory-effects.ts';
import { requireDomain } from '../../../packages/domain/src/index.ts';
import { businessDate, entityId, type EntityId, type EntityKind, type Version } from '../../../packages/domain/src/index.ts';
import { booleanValue, integerValue, jsonObject, quantityFromSql, stringValue, versionFromSql, nullableString, versionToSql } from './pg-core.ts';
import type { PgSalesResult } from './sales-unit-of-work.ts';
import { checkedRuntime27CommandCapability, type Runtime27CommandCapability } from './document-command-helpers.ts';
import { assertRuntimeDocumentNumber, createStandardCatalogue27TransactionProof, createStandardTransferSnapshotReader, insertDocumentAudit, insertDocumentReceipt, loadDocumentActorIdentity, loadDocumentReceiptRow, pgChoice, pgId, pgNullableId, pgStamp, reserveRuntimeDocumentNumber } from './document-command-helpers.ts';
import { PostgresPostingBalances } from './document-command-helpers.ts';
import { resolveNativeDocumentSpecifications } from './document-command-helpers.ts';
import type { RuntimeDocumentNumberInput } from '../../../packages/application/src/shared-primitives.ts';
import type { DocumentSpecificationResolution } from '../../../packages/application/src/shared-primitives.ts';
import { requestHash } from '../../../packages/application/src/shared-primitives.ts';
import type { RuntimeTransferHeader, StoredTransfer, TransferAuditRow, TransferCurrentIdentity, TransferDocument, TransferReceiptRow, TransferResult, TransferSkuFact, TransferTransaction, TransferUnitOfWork, TransferWarehouseFact } from '../../../packages/application/src/transfer-service.ts';
import type { TransferLineRow } from '../../../packages/domain/src/index.ts';
import type { InventoryBalanceRow, InventoryLedgerRow } from '../../../packages/domain/src/index.ts';
import { runCommandTransaction, type PgClient, type PgPool, type PgQueryResult } from './pg-core.ts';

type Query = (sql: string, values?: unknown[]) => Promise<PgSalesResult>;
export type PublishedDocumentAnchorProfile = 'EXACT27' | 'EXACT35';
const id = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> => entityId(kind, stringValue(value));
const stamp = (c: string): string => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const choice = <T extends string>(v: unknown, choices: readonly T[]): T => { requireDomain(typeof v === 'string' && choices.includes(v as T), 'INVALID_BASELINE_ANCHOR', 'Unexpected sealed migration enum'); return v as T; };

function decodeInventorySnapshot(value: unknown, kind: 'SALES' | 'TRANSFER', documentId: EntityId<'sales'> | EntityId<'transfer'>): DocumentInventorySnapshot {
  const snapshot = jsonObject(value), header = jsonObject(snapshot.header);
  requireDomain(Array.isArray(snapshot.lines) && Array.isArray(snapshot.settlements) && header.id === documentId, 'INVALID_BASELINE_ANCHOR', 'Complete original ordinary snapshot required');
  const shared = { businessDate: businessDate(stringValue(header.business_date)), status: choice(header.status, ['DRAFT', 'APPROVED', 'VOID']), version: versionFromSql(header.version) };
  const ids = new Set<string>(), positions = new Set<number>();
  const lines = snapshot.lines.map(item => {
    const line = jsonObject(item), lineNo = integerValue(line.line_no), lineId = stringValue(line.id);
    requireDomain(lineNo > 0 && !ids.has(lineId) && (!booleanValue(line.is_current) || !positions.has(lineNo)) && (kind === 'SALES' ? line.sales_id : line.transfer_id) === documentId, 'INVALID_BASELINE_ANCHOR', 'Sealed line identity/owner invalid');
    ids.add(lineId); if (line.is_current) positions.add(lineNo); return { line, lineNo, lineId };
  });
  if (kind === 'SALES') return { kind, header: { ...shared, id: id('sales', header.id), businessType: choice(header.business_type, ['SALE', 'RETURN', 'EXCHANGE']), warehouseId: id('warehouse', header.warehouse_id) },
    lines: lines.map(({ line, lineNo, lineId }) => ({ id: id('salesLine', lineId), salesId: id('sales', line.sales_id), lineNo, skuId: id('sku', line.sku_id), quantity: quantityFromSql(line.quantity), isCurrent: booleanValue(line.is_current) })) };
  requireDomain(snapshot.settlements.length === 0, 'INVALID_BASELINE_ANCHOR', 'Transfer migration cannot contain sales settlements');
  return { kind, header: { ...shared, id: id('transfer', header.id), fromWarehouseId: id('warehouse', header.from_warehouse_id), toWarehouseId: id('warehouse', header.to_warehouse_id) },
    lines: lines.map(({ line, lineNo, lineId }) => ({ id: id('transferLine', lineId), transferId: id('transfer', line.transfer_id), lineNo, skuId: id('sku', line.sku_id), quantity: quantityFromSql(line.quantity), isCurrent: booleanValue(line.is_current) })) };
}

const ANCHOR_SQL = `/* document-inventory:anchor */ WITH current_document AS (SELECT to_jsonb(h) AS h FROM naijue_erp.sales_header h WHERE $1::text='SALES' AND h.id=$2::uuid UNION ALL SELECT to_jsonb(h) FROM naijue_erp.transfer_header h WHERE $1::text='TRANSFER' AND h.id=$2::uuid), sealed AS (SELECT r.*, a.operation_id AS audit_operation_id, a.actor_account_id AS audit_actor, a.occurred_at, a.old_version, a.new_version, a.object_type, a.object_id, a.action AS audit_action, a.before_values, a.after_values, a.after_values-ARRAY['baseline','sourceRecordId'] AS snapshot, a.after_values->'baseline' AS coverage, c.h AS current_header FROM naijue_erp.operation_receipt r JOIN naijue_erp.audit_change a ON a.operation_id=r.id CROSS JOIN current_document c WHERE r.target_type=$1::text AND r.target_id=$2::uuid AND r.action='MIGRATE_DOCUMENT') SELECT r.id, r.target_type, r.target_id, r.actor_account_id, r.new_version AS target_version, ${stamp('r.completed_at')} AS completed_at, ${stamp('r.occurred_at')} AS occurred_at, r.audit_operation_id, r.audit_actor, r.old_version, r.new_version, r.snapshot, jsonb_build_object('header',r.snapshot->'header'||jsonb_build_object('gross_amount',r.snapshot->'header'->>'gross_amount','order_discount',r.snapshot->'header'->>'order_discount','net_due',r.snapshot->'header'->>'net_due'),'lines',(SELECT COALESCE(jsonb_agg(item||jsonb_build_object('quantity',item->>'quantity','reference_price',item->>'reference_price','deal_price',item->>'deal_price','line_amount',item->>'line_amount','allocated_discount',item->>'allocated_discount')),'[]'::jsonb) FROM jsonb_array_elements(r.snapshot->'lines') item),'settlements',(SELECT COALESCE(jsonb_agg(item||jsonb_build_object('amount',item->>'amount')),'[]'::jsonb) FROM jsonb_array_elements(r.snapshot->'settlements') item)) AS financial_snapshot, b.id AS batch_id, baseline.id AS baseline_batch_id, baseline.source_hash AS baseline_manifest_sha256, ${stamp('baseline.cutoff_at')} AS cutoff_at, EXISTS(SELECT 1 FROM naijue_erp.schema_migration WHERE version=27) AS schema_ready, ((r.status='COMMITTED' AND r.target_type=$1::text AND r.target_id=$2::uuid AND r.current_header->>'id'=$2::text AND r.current_header->>'stock_basis'='CUTOFF_HISTORY' AND r.current_header->>'import_batch_id'=b.id::text AND r.snapshot->'header'->>'id'=$2::text AND r.snapshot->'header'->>'stock_basis'='CUTOFF_HISTORY' AND r.snapshot->'header'->>'import_batch_id'=b.id::text AND r.result_data->>'operationId'=r.id::text AND r.result_data->>CASE $1::text WHEN 'SALES' THEN 'salesId' ELSE 'transferId' END=$2::text AND r.result_data->>'batchId'=b.id::text AND r.result_data->'baseline'=r.coverage AND r.result_data->'ledgerEntryIds'='[]'::jsonb AND r.result_data->>'version'=r.new_version::text AND r.snapshot->'header'->>'version'=r.new_version::text AND r.result_data->>'status'=r.snapshot->'header'->>'status' AND r.audit_operation_id=r.id AND r.audit_actor=r.actor_account_id AND r.occurred_at=r.completed_at AND r.object_type=r.target_type AND r.object_id=r.target_id AND r.audit_action=r.action AND r.old_version IS NULL AND r.before_values IS NULL AND r.result_data->>'exposureDigest'=encode(sha256(convert_to(r.snapshot::text,'UTF8')),'hex') AND jsonb_typeof(r.snapshot->'header')='object' AND jsonb_typeof(r.snapshot->'lines')='array' AND jsonb_typeof(r.snapshot->'settlements')='array' AND (r.snapshot-ARRAY['header','lines','settlements'])='{}'::jsonb AND b.inventory_mode='DOCUMENT_CONVERSION' AND b.mapping_version='DOCUMENT_CONVERSION_V1' AND b.status='IMPORTED' AND baseline.inventory_mode='CUTOFF_STOCK_BASELINE' AND baseline.status='IMPORTED' AND baseline.completed_at IS NOT NULL AND baseline.cutoff_at=b.cutoff_at AND r.coverage->>'state'='CONFIRMED' AND r.coverage->>'baselineBatchId'=baseline.id::text AND r.coverage->>'baselineManifestSha256'=baseline.source_hash AND (r.coverage->>'cutoffAt')::timestamptz=baseline.cutoff_at AND r.coverage->>'coverageDigest' ~ '^[0-9a-f]{64}$' AND (r.coverage-ARRAY['state','baselineBatchId','baselineManifestSha256','cutoffAt','coverageDigest'])='{}'::jsonb AND NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.operation_id=r.id) AND NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_balance balance WHERE balance.last_operation_id=r.id)) IS TRUE) AS anchor_valid FROM sealed r JOIN naijue_erp.import_batch b ON b.id=(r.snapshot->'header'->>'import_batch_id')::uuid JOIN naijue_erp.import_batch baseline ON baseline.id=(r.coverage->>'baselineBatchId')::uuid`;

export async function readVerifiedPublishedDocumentMigration(query: Query, kind: 'SALES' | 'TRANSFER', documentId: EntityId<'sales'> | EntityId<'transfer'>): Promise<{ readonly anchor: DocumentInventoryAnchor; readonly snapshot: Record<string, unknown> } | undefined> {
  const rows = (await query(ANCHOR_SQL, [kind, documentId])).rows;
  requireDomain(rows.length <= 1, 'INVALID_BASELINE_ANCHOR', 'One immutable migration anchor per ordinary document is required');
  const row = rows[0]; if (!row) return undefined;
  requireDomain(row.schema_ready === true && row.anchor_valid === true && row.target_type === kind && row.target_id === documentId && row.old_version === null, 'INVALID_BASELINE_ANCHOR', 'Sealed ordinary migration, baseline and PostgreSQL snapshot digest must all verify');
  const snapshot = decodeInventorySnapshot(row.snapshot, kind, documentId);
  const anchor = planPublishedDocumentInventoryAnchor({ snapshot,
    receipt: { id: id('operation', row.id), action: 'MIGRATE_DOCUMENT', status: 'COMMITTED', targetKind: kind, targetId: documentId, targetVersion: versionFromSql(row.target_version), actorAccountId: id('account', row.actor_account_id), completedAt: stringValue(row.completed_at) },
    audit: { operationId: id('operation', row.audit_operation_id), actorAccountId: id('account', row.audit_actor), occurredAt: stringValue(row.occurred_at), oldVersion: null, newVersion: versionFromSql(row.new_version) },
    coverage: { state: 'CONFIRMED', baselineBatchId: stringValue(row.baseline_batch_id), baselineManifestSha256: stringValue(row.baseline_manifest_sha256), cutoffAt: stringValue(row.cutoff_at), snapshotKey: canonicalDocumentInventorySnapshot(snapshot) },
  });
  return { anchor, snapshot: jsonObject(row.financial_snapshot ?? row.snapshot) };
}
export async function readPublishedDocumentInventoryAnchor(query: Query, kind: 'SALES' | 'TRANSFER', documentId: EntityId<'sales'> | EntityId<'transfer'>): Promise<DocumentInventoryAnchor | undefined> { return (await readVerifiedPublishedDocumentMigration(query, kind, documentId))?.anchor; }
const header = (r: Record<string, unknown>): RuntimeTransferHeader => ({
  id: pgId("transfer", r.id), number: stringValue(r.number), businessDate: businessDate(stringValue(r.business_date)), fromWarehouseId: pgId("warehouse", r.from_warehouse_id), toWarehouseId: pgId("warehouse", r.to_warehouse_id),
  status: pgChoice(r.status, ["DRAFT", "APPROVED", "VOID"]), version: versionFromSql(r.version), note: nullableString(r.note), responsibleStaffId: pgNullableId("staff", r.responsible_staff_id),
  createdByAccountId: pgNullableId("account", r.created_by_account_id), createdHallId: pgNullableId("hall", r.created_hall_id), createdRole: r.created_role === null ? null : pgChoice(r.created_role, ["ADMIN", "WAREHOUSE", "SALESPERSON"] as const),
  createdAt: nullableString(r.created_at), updatedAt: nullableString(r.updated_at), approvedByAccountId: pgNullableId("account", r.approved_by_account_id), approvedAt: nullableString(r.approved_at),
  ...(r.unified_staff_columns === true ? { createdByStaffId: pgNullableId("staff", r.created_by_staff_id), approvedByStaffId: pgNullableId("staff", r.approved_by_staff_id) } : {}),
});
const line = (r: Record<string, unknown>): TransferLineRow => ({
  id: pgId("transferLine", r.id), transferId: pgId("transfer", r.transfer_id), lineNo: integerValue(r.line_no), skuId: pgId("sku", r.sku_id), quantity: quantityFromSql(r.quantity), isCurrent: booleanValue(r.is_current),
  snapshot: { productCode: nullableString(r.product_code_snapshot), productName: nullableString(r.product_name_snapshot), colorName: nullableString(r.color_name_snapshot), fitName: nullableString(r.fit_name_snapshot), sizeName: nullableString(r.size_name_snapshot), barcode: nullableString(r.barcode_snapshot) },
});
function result(value: unknown): TransferResult {
  const row = jsonObject(value); requireDomain(Array.isArray(row.ledgerEntryIds), "INVALID_DATABASE_VALUE", "Receipt ledger identities must be an array");
  return { operationId: pgId("operation", row.operationId), transferId: pgId("transfer", row.transferId), version: versionFromSql(row.version), status: pgChoice(row.status, ["DRAFT", "APPROVED", "VOID"]), ledgerEntryIds: row.ledgerEntryIds.map(v => pgId("ledger", v)) };
}

export class PostgresTransferUnitOfWork implements TransferUnitOfWork {
  private readonly pool: PgPool; private readonly runtime27: Runtime27CommandCapability;
  constructor(pool: PgPool, options: { readonly runtime27: Runtime27CommandCapability }) {
    this.pool = pool; this.runtime27 = checkedRuntime27CommandCapability(options.runtime27);
  }
  async transaction<T>(work: (tx: TransferTransaction) => Promise<T>): Promise<T> {
    let tx: PostgresTransferTransaction | undefined;
    return runCommandTransaction(this.pool, this.runtime27, async client => {
      tx = new PostgresTransferTransaction(client, this.pool, this.runtime27);
      const value = await work(tx); tx.assertPostingComplete(); tx.close(); return value;
    }, { onError: () => tx?.close() });
  }
}

class PostgresTransferTransaction implements TransferTransaction {
  private active = true; private anchorRead = false; private anchor: DocumentInventoryAnchor | undefined;
  private receiptKey: string | undefined; private receiptActor: EntityId<"account"> | undefined;
  private identityLoaded = false; private identity: TransferCurrentIdentity | undefined; private balancesLocked = false;
  private standardSnapshots: ReturnType<typeof createStandardTransferSnapshotReader> | undefined;
  private loaded: { readonly id: EntityId<"transfer">; readonly version: Version | null; readonly stockBasis: StoredTransfer["stockBasis"]; readonly creation?: Pick<RuntimeTransferHeader, "createdByAccountId" | "createdByStaffId" | "createdHallId" | "createdRole" | "createdAt"> } | undefined;
  private readonly previousLines = new Map<EntityId<"transferLine">, TransferLineRow>();
  private readonly warehouseFacts = new Map<string, TransferWarehouseFact | undefined>();
  private readonly skuFacts = new Map<string, TransferSkuFact | undefined>();
  private readonly client: PgClient; private readonly pool: PgPool; private readonly runtime27: Runtime27CommandCapability;
  private readonly balances: PostgresPostingBalances; private readonly standardCatalogue: ReturnType<typeof createStandardCatalogue27TransactionProof>;

  constructor(client: PgClient, pool: PgPool, runtime27: Runtime27CommandCapability) {
    this.client = client; this.pool = pool; this.runtime27 = runtime27;
    const assertActive = () => requireDomain(this.active, 'TRANSACTION_CLOSED', 'Transaction closed');
    this.standardCatalogue = createStandardCatalogue27TransactionProof(client, runtime27, assertActive);
    this.balances = PostgresPostingBalances.forRuntime27(client, runtime27, assertActive);
  }
  assertPostingComplete(): void { requireDomain(this.active, "TRANSACTION_CLOSED", "Transaction closed"); this.balances.assertLiveComplete(); }
  close(): void { this.active = false; }
  private query(sql: string, values: unknown[] = []): Promise<PgQueryResult> { requireDomain(this.active, "TRANSACTION_CLOSED", "Transaction closed"); return this.client.query(sql, values); }

  async getCurrentTransferSnapshots(skuIds: readonly EntityId<"sku">[]) {
    requireDomain(this.loaded !== undefined, "TRANSACTION_SCOPE", "Load target transfer first");
    await this.standardCatalogue.assertExistingSkus(skuIds);
    this.standardSnapshots ??= createStandardTransferSnapshotReader((s, v) => this.query(s, v));
    return this.standardSnapshots(skuIds);
  }
  async resolveDocumentSkus(input: DocumentSpecificationResolution): Promise<readonly EntityId<'sku'>[]> {
    await this.assertOrdinaryOrigin();
    const bound = () => requireDomain(this.active && input.scope.kind === 'TRANSFER' && input.scope.actor.accountId === this.receiptActor && input.scope.documentId === this.loaded?.id, 'TRANSACTION_SCOPE', 'Specification append requires original bound transfer SAVE');
    bound(); await this.getCurrentTransferIdentity(input.scope.actor.accountId);
    if (input.selections.every(s => typeof s.skuId === 'string' && s.spec === undefined)) {
      requireDomain(input.selections.length > 0 && input.selections.length <= 20000, 'INVALID_LINES', 'Bounded SKU selections required');
      const ids = input.selections.map(s => entityId('sku', s.skuId!)); await this.standardCatalogue.assertExistingSkus(ids); bound(); return ids;
    }
    this.standardSnapshots = undefined;
    return resolveNativeDocumentSpecifications({ pool: this.pool, client: this.client, runtime: this.runtime27, catalogue: this.standardCatalogue, assertBound: bound }, input);
  }
  private assertNumberScope(input: RuntimeDocumentNumberInput): void { requireDomain(this.active && input.kind === "TRANSFER" && input.actorAccountId === this.receiptActor && this.loaded?.id === input.documentId && this.loaded.version === null, "TRANSACTION_SCOPE", "Number allocation requires new transfer target"); }
  async reserveRuntimeDocumentNumber(input: RuntimeDocumentNumberInput): Promise<string> { this.assertNumberScope(input); const n = await reserveRuntimeDocumentNumber((s, v) => this.query(s, v), input); this.assertNumberScope(input); return n; }
  async assertRuntimeDocumentNumber(input: RuntimeDocumentNumberInput & { readonly number: string }): Promise<void> { this.assertNumberScope(input); await assertRuntimeDocumentNumber((s, v) => this.query(s, v), input); this.assertNumberScope(input); }

  async getCurrentTransferIdentity(accountId: EntityId<"account">): Promise<TransferCurrentIdentity | undefined> {
    const check = () => requireDomain(this.active && this.receiptActor === accountId && this.loaded !== undefined, "TRANSACTION_SCOPE", "Bind receipt actor and transfer target first");
    check(); if (this.identityLoaded) return this.identity;
    this.identity = await loadDocumentActorIdentity((s, v) => this.query(s, v), "transfer-authorization", accountId, check);
    this.identityLoaded = true; return this.identity;
  }
  async getReceipt(actor: EntityId<"account">, requestKey: string): Promise<TransferReceiptRow | undefined> {
    const identity = JSON.stringify([actor, requestKey]);
    requireDomain(this.receiptKey === undefined || this.receiptKey === identity, "TRANSACTION_SCOPE", "One command key per transaction");
    this.receiptKey = identity; this.receiptActor = actor;
    const row = await loadDocumentReceiptRow((s, v) => this.query(s, v), actor, requestKey, "TRANSFER");
    if (!row) return undefined;
    return { id: pgId("operation", row.id), actorAccountId: pgId("account", row.actor_account_id), requestKey: stringValue(row.request_key), requestHash: stringValue(row.request_hash), action: pgChoice(row.action, ["SAVE", "APPROVE", "UNAPPROVE", "VOID"]), targetTransferId: pgId("transfer", row.target_id), status: pgChoice(row.status, ["COMMITTED"]), result: result(row.result_data), completedAt: stringValue(row.completed_at) };
  }
  async getTransfer(transferId: EntityId<"transfer">): Promise<StoredTransfer | undefined> {
    requireDomain(this.loaded === undefined, "TRANSACTION_SCOPE", "Load exactly one transfer per command");
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:transfer:${transferId}`]);
    const row = (await this.query(`SELECT id, number, to_char(business_date, 'YYYY-MM-DD') AS business_date, from_warehouse_id, to_warehouse_id, status, version, note, responsible_staff_id, created_by_account_id, created_hall_id, created_role, ${pgStamp("created_at")} AS created_at, ${pgStamp("updated_at")} AS updated_at, approved_by_account_id, ${pgStamp("approved_at")} AS approved_at, stock_basis, to_jsonb(transfer_header) ? 'created_by_staff_id' AS unified_staff_columns, to_jsonb(transfer_header)->>'created_by_staff_id' AS created_by_staff_id, to_jsonb(transfer_header)->>'approved_by_staff_id' AS approved_by_staff_id FROM naijue_erp.transfer_header WHERE id = $1 FOR UPDATE`, [transferId])).rows[0];
    if (!row) { this.loaded = { id: transferId, version: null, stockBasis: "RUNTIME_LEDGER" }; return undefined; }
    const h = header(row), stockBasis = pgChoice(row.stock_basis, ["RUNTIME_LEDGER", "CUTOFF_HISTORY"]);
    this.loaded = { id: transferId, version: h.version, stockBasis, creation: { createdByAccountId: h.createdByAccountId, ...(h.createdByStaffId === undefined ? {} : { createdByStaffId: h.createdByStaffId }), createdHallId: h.createdHallId, createdRole: h.createdRole, createdAt: h.createdAt } };
    const lines = (await this.query(`SELECT id, transfer_id, line_no, sku_id, quantity::text, product_code_snapshot, product_name_snapshot, color_name_snapshot, fit_name_snapshot, size_name_snapshot, barcode_snapshot, is_current FROM naijue_erp.transfer_line WHERE transfer_id = $1 ORDER BY line_no, id`, [transferId])).rows.map(line);
    for (const v of lines) this.previousLines.set(v.id, structuredClone(v));
    return { document: { header: h, lines }, stockBasis };
  }
  async getWarehouseFact(warehouseId: EntityId<"warehouse">): Promise<TransferWarehouseFact | undefined> {
    requireDomain(this.active && this.loaded, "TRANSACTION_SCOPE", "Load transfer before reference facts");
    if (this.warehouseFacts.has(warehouseId)) return structuredClone(this.warehouseFacts.get(warehouseId));
    const row = (await this.query(`SELECT w.id, w.hall_id, w.enabled, h.enabled AS hall_enabled, EXISTS (SELECT 1 FROM naijue_erp.inventory_balance b WHERE b.warehouse_id = w.id AND b.quantity <> 0) AS has_nonzero_inventory FROM naijue_erp.warehouse w JOIN naijue_erp.hall h ON h.id = w.hall_id WHERE w.id = $1 FOR SHARE OF w, h`, [warehouseId])).rows[0];
    const fact = row ? { id: pgId("warehouse", row.id), hallId: pgId("hall", row.hall_id), enabled: booleanValue(row.enabled), hallEnabled: booleanValue(row.hall_enabled), hasNonzeroInventory: booleanValue(row.has_nonzero_inventory) } : undefined;
    this.warehouseFacts.set(warehouseId, fact); return structuredClone(fact);
  }
  async getWarehouseSkuQuantities(warehouseId: EntityId<"warehouse">, skuIds: readonly EntityId<"sku">[]): Promise<ReadonlyMap<EntityId<"sku">, bigint>> {
    requireDomain(this.active && this.loaded, "TRANSACTION_SCOPE", "Load transfer before warehouse inventory lookup");
    const unique = [...new Set(skuIds)]; if (!unique.length) return new Map();
    const rows = (await this.query(`SELECT sku_id, quantity::text AS quantity FROM naijue_erp.inventory_balance WHERE warehouse_id = $1::uuid AND sku_id = ANY($2::uuid[])`, [warehouseId, unique])).rows;
    return new Map(rows.map(r => [pgId("sku", r.sku_id), quantityFromSql(r.quantity)]));
  }
  async getSkuFact(skuId: EntityId<"sku">): Promise<TransferSkuFact | undefined> {
    requireDomain(this.active && this.loaded, "TRANSACTION_SCOPE", "Load transfer before reference facts");
    await this.standardCatalogue.assertExistingSkus([skuId]);
    if (this.skuFacts.has(skuId)) return structuredClone(this.skuFacts.get(skuId));
    const row = (await this.query(`SELECT s.id, (s.enabled AND p.enabled AND c.enabled AND f.enabled AND EXISTS (SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id)) AS enabled FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id = s.product_id JOIN naijue_erp.color c ON c.id = s.color_id JOIN naijue_erp.fit f ON f.id = s.fit_id WHERE s.id = $1 FOR SHARE OF s, p, c, f`, [skuId])).rows[0];
    const fact = row ? { id: pgId("sku", row.id), enabled: booleanValue(row.enabled) } : undefined;
    this.skuFacts.set(skuId, fact); return structuredClone(fact);
  }
  async getDocumentInventoryAnchor(kind: 'SALES' | 'TRANSFER', documentId: EntityId<'sales'> | EntityId<'transfer'>): Promise<DocumentInventoryAnchor | undefined> {
    requireDomain(this.active && kind === 'TRANSFER' && this.loaded?.id === documentId, 'TRANSACTION_SCOPE', 'Anchor must belong to loaded transfer');
    if (!this.anchorRead) { this.anchor = await readPublishedDocumentInventoryAnchor((s, v) => this.query(s, v), kind, documentId); requireDomain(this.active, 'TRANSACTION_CLOSED', 'Transaction closed'); this.anchorRead = true; }
    return structuredClone(this.anchor);
  }
  private async assertOrdinaryOrigin(): Promise<void> {
    requireDomain(this.active && this.loaded, 'TRANSACTION_SCOPE', 'Load ordinary transfer first');
    if (this.loaded.stockBasis === 'CUTOFF_HISTORY') requireDomain(await this.getDocumentInventoryAnchor('TRANSFER', this.loaded.id), 'MISSING_POSTING_PROVENANCE', 'Converted ordinary transfers require sealed migration anchor');
  }
  async lockBalances(keys: readonly { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }[]): Promise<void> { requireDomain(this.loaded && !this.balancesLocked && keys.length > 0, "TRANSACTION_SCOPE", "Lock posting set once"); this.balancesLocked = true; await this.assertOrdinaryOrigin(); await this.balances.lock(keys); }
  async getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<InventoryBalanceRow | undefined> { requireDomain(this.active && this.balancesLocked, "TRANSACTION_SCOPE", "Lock posting set first"); return this.balances.get(warehouseId, skuId); }
  async assertAbsentBalanceIsPublishedZero(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<void> { requireDomain(this.active && this.loaded && this.balancesLocked, "TRANSACTION_SCOPE", "Lock posting set first"); await this.assertOrdinaryOrigin(); await this.balances.assertZero(warehouseId, skuId); }
  async putBalance(row: InventoryBalanceRow): Promise<void> { await this.balances.put(row); }
  async listTransferLedger(transferId: EntityId<"transfer">): Promise<readonly InventoryLedgerRow[]> {
    requireDomain(this.loaded?.id === transferId, "TRANSACTION_SCOPE", "Ledger must match loaded transfer");
    return (await this.query(`SELECT l.id, l.operation_id, l.event_kind, l.warehouse_id, l.sku_id, l.quantity_delta::text, tl.transfer_id, l.source_transfer_line_id, l.endpoint, l.source_document_version, l.reverses_entry_id, to_jsonb(l)->>'baseline_anchor_operation_id' AS baseline_anchor_operation_id, to_char(l.business_date, 'YYYY-MM-DD') AS business_date, ${pgStamp("l.posted_at")} AS posted_at FROM naijue_erp.inventory_ledger l JOIN naijue_erp.transfer_line tl ON tl.id = l.source_transfer_line_id WHERE tl.transfer_id = $1 ORDER BY l.source_document_version, l.id`, [transferId])).rows.map(row => ({
      id: pgId("ledger", row.id), operationId: pgId("operation", row.operation_id), eventKind: pgChoice(row.event_kind, ["APPROVE", "UNAPPROVE"]), warehouseId: pgId("warehouse", row.warehouse_id), skuId: pgId("sku", row.sku_id), quantityDelta: quantityFromSql(row.quantity_delta),
      source: { kind: "TRANSFER", transferId: pgId("transfer", row.transfer_id), transferLineId: pgId("transferLine", row.source_transfer_line_id), endpoint: pgChoice(row.endpoint, ["FROM", "TO"]) }, sourceDocumentVersion: versionFromSql(row.source_document_version), reversesEntryId: pgNullableId("ledger", row.reverses_entry_id),
      ...(row.baseline_anchor_operation_id === undefined ? {} : { baselineAnchorOperationId: pgNullableId("operation", row.baseline_anchor_operation_id) }), businessDate: businessDate(stringValue(row.business_date)), postedAt: stringValue(row.posted_at),
    }));
  }
  async appendLedger(input: InventoryLedgerRow): Promise<void> {
    const row = structuredClone(input); requireDomain(row.source.kind === "TRANSFER" && row.source.transferId === this.loaded?.id, "TRANSACTION_SCOPE", "Only loaded runtime transfer may post");
    await this.assertOrdinaryOrigin();
    if (row.baselineAnchorOperationId != null) requireDomain(this.anchor?.receipt.id === row.baselineAnchorOperationId, 'INVALID_BASELINE_ANCHOR', 'First reversal must reference migration anchor');
    const t = this.balances.prepareLiveAppend(row);
    const written = await this.query(`INSERT INTO naijue_erp.inventory_ledger (id, operation_id, event_kind, warehouse_id, sku_id, quantity_delta, source_transfer_line_id, endpoint, source_document_version, reverses_entry_id, business_date, posted_at, quantity_before, quantity_after${row.baselineAnchorOperationId == null ? '' : ', baseline_anchor_operation_id'}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::bigint,$14::bigint${row.baselineAnchorOperationId == null ? '' : ',$15::uuid'})`,
      [row.id, row.operationId, row.eventKind, row.warehouseId, row.skuId, row.quantityDelta.toString(), row.source.transferLineId, row.source.endpoint, versionToSql(row.sourceDocumentVersion), row.reversesEntryId, row.businessDate, row.postedAt, t.quantityBefore.toString(), t.quantityAfter.toString(), ...(row.baselineAnchorOperationId == null ? [] : [row.baselineAnchorOperationId])]);
    requireDomain(written.rowCount === 1, "INVENTORY_INTEGRITY_FAILED", "Exact native inventory effect was not appended");
    this.balances.didAppendLive(t);
  }
  async putRuntimeTransfer(document: TransferDocument): Promise<void> {
    const h = document.header, loaded = this.loaded; requireDomain(loaded?.id === h.id, "TRANSACTION_SCOPE", "Transfer must be read before writing");
    await this.assertOrdinaryOrigin();
    requireDomain(loaded.creation ? h.createdByAccountId === loaded.creation.createdByAccountId && (h.createdByStaffId ?? null) === (loaded.creation.createdByStaffId ?? null) && h.createdHallId === loaded.creation.createdHallId && h.createdRole === loaded.creation.createdRole && h.createdAt === loaded.creation.createdAt : this.receiptActor !== undefined && h.createdByAccountId === this.receiptActor, 'IMMUTABLE_CREATION_FACTS', 'Transfer creation facts invalid');
    requireDomain(h.version === (loaded.version === null ? 1 : loaded.version + 1), "VERSION_CONFLICT", "Transfer version must advance once");
    if (h.responsibleStaffId !== null) requireDomain((await this.query("/* document:responsible-staff */ SELECT id FROM naijue_erp.staff WHERE id=$1::uuid FOR SHARE", [h.responsibleStaffId])).rows.length === 1, "RESPONSIBLE_STAFF_UNAVAILABLE", "Responsible employee does not exist");
    const values: unknown[] = [h.id, h.number, h.businessDate, h.fromWarehouseId, h.toWarehouseId, h.status, versionToSql(h.version), h.note, h.createdByAccountId, h.createdHallId, h.createdRole, h.createdAt, h.updatedAt, h.approvedByAccountId, h.approvedAt, h.responsibleStaffId];
    const columns = "id, number, business_date, from_warehouse_id, to_warehouse_id, status, version, note, created_by_account_id, created_hall_id, created_role, created_at, updated_at, approved_by_account_id, approved_at, responsible_staff_id";
    const written = loaded.version === null
      ? await this.query(`INSERT INTO naijue_erp.transfer_header (${columns}, stock_basis) VALUES (${values.map((_, i) => `$${i + 1}`).join(",")}, 'RUNTIME_LEDGER') ON CONFLICT (id) DO NOTHING`, values)
      : await this.query(`UPDATE naijue_erp.transfer_header SET ${columns.split(", ").slice(1).map((f, i) => `${f} = $${i + 2}`).join(", ")} WHERE id = $1 AND version = $17 AND stock_basis = '${loaded.stockBasis}'`, [...values, versionToSql(loaded.version)]);
    requireDomain(written.rowCount === 1, "VERSION_CONFLICT", "Transfer compare-and-swap failed");
    for (const l of document.lines) {
      const prev = this.previousLines.get(l.id); if (prev && requestHash(prev) === requestHash(l)) continue;
      requireDomain(l.transferId === h.id, "FOREIGN_LINE_ID", "Transfer line cannot move across owners"); const s = l.snapshot;
      const row = await this.query(`INSERT INTO naijue_erp.transfer_line (id,transfer_id,line_no,sku_id,quantity,product_code_snapshot,product_name_snapshot,color_name_snapshot,fit_name_snapshot,size_name_snapshot,barcode_snapshot,is_current) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (id) DO UPDATE SET line_no=EXCLUDED.line_no, sku_id=EXCLUDED.sku_id, quantity=EXCLUDED.quantity, product_code_snapshot=EXCLUDED.product_code_snapshot, product_name_snapshot=EXCLUDED.product_name_snapshot, color_name_snapshot=EXCLUDED.color_name_snapshot, fit_name_snapshot=EXCLUDED.fit_name_snapshot, size_name_snapshot=EXCLUDED.size_name_snapshot, barcode_snapshot=EXCLUDED.barcode_snapshot, is_current=EXCLUDED.is_current WHERE transfer_line.transfer_id = EXCLUDED.transfer_id`,
        [l.id, l.transferId, l.lineNo, l.skuId, l.quantity.toString(), s.productCode, s.productName, s.colorName, s.fitName, s.sizeName, s.barcode, l.isCurrent]);
      requireDomain(row.rowCount === 1, "FOREIGN_LINE_ID", "Transfer line identity belongs to another document");
    }
  }
  async appendAudit(row: TransferAuditRow): Promise<void> {
    requireDomain(row.transferId === this.loaded?.id, "TRANSACTION_SCOPE", "Audit must match transfer");
    await insertDocumentAudit((s, v) => this.query(s, v), "TRANSFER", row.transferId, row);
  }
  async insertReceipt(row: TransferReceiptRow): Promise<void> {
    requireDomain(this.receiptKey === JSON.stringify([row.actorAccountId, row.requestKey]) && row.targetTransferId === this.loaded?.id, "TRANSACTION_SCOPE", "Receipt must match locked key and transfer");
    await insertDocumentReceipt((s, v) => this.query(s, v), "TRANSFER", row.targetTransferId, row);
  }
}
