import { types as utilTypes } from 'node:util';
import { requireDomain, DomainError, entityId, addQuantity, nextVersion, quantity, version, type SkuSnapshot, type EntityId, type EntityKind, type InventoryBalanceRow, type InventoryLedgerRow } from '../../../packages/domain/src/index.ts';
import { requestHash, checkedAllocatedDocumentNumber, checkedRuntimeDocumentNumberInput, documentCreatedSkuCode, parseDocumentSkuSelection, BARCODE_SCHEMES, CATALOGUE_PRICE_KEYS, type MaintenanceCompletion, type RuntimeDocumentNumberInput, type DocumentSpecification, type DocumentSpecificationResolution, type CataloguePriceKey } from '../../../packages/application/src/shared-primitives.ts';
import { SALES_NATIVE_FACT_MAX_LINES, SALES_NATIVE_FACT_QUERY_BATCH_SIZE } from '../../../packages/application/src/sales-domain-rules.ts';
import { auditJson, booleanValue, stringValue, versionToSql, integerValue, quantityFromSql, versionFromSql, checkedRuntime27CommandCapability, nullableString, pgId, pgNullableId, pgChoice, pgStamp, type PgClient, type PgQuery, type PgQueryResult, type Runtime27CommandCapability } from './pg-core.ts';
import { readDocumentAppendEvidence, withDocumentSpecificationMaintenanceContext, assertMaintenanceDriverPool, maintenanceContextClient, assertMaintenanceProductImagesPrepared, bindMaintenanceCategoryOrderGuard, assertMaintenanceProductCompletion, bindMaintenanceProductGuard, type DocumentAppendEvidence, type MaintenancePgUnitOfWork } from './maintenance-command-unit-of-work.ts';
import type { NativeCatalogueCompletenessVerifier, NativeSalesFactQuery } from './sales-unit-of-work.ts';
import { appendProductSkusInTransaction, PRODUCT_MAINTENANCE_MAX_SKUS, parseProductMaintenanceCandidates, parseProductSeasonIds, PRODUCT_MAINTENANCE_MAX_BARCODES, planProductImageWrites, type ProductSkuRecord, type ProductAggregate, type ProductBarcodeRecord, type ProductDetailReferences, type ProductMaintenanceCandidate, type ProductMaintenanceCandidatePage, type ProductMaintenanceCandidateQuery, type ProductMaintenanceEvidence, type ProductMaintenanceImageMetadata, type ProductMaintenanceImageSnapshot, type ProductMaintenanceTransaction, type ProductMaintenanceUnitOfWork, type ProductSkuSelection, type ProductStoredRecord } from '../../../packages/application/src/product-maintenance-service.ts';
import type { PgSalesClient, PgSalesPool } from './sales-unit-of-work.ts';
import type { OrdinaryDocumentRuntime27Capability } from './document-query-readers.ts';
import type { CategoryOrderWriteCapability } from './maintenance-stores.ts';
import type { PgProductQueryResult } from './product-query-reader.ts';

export const NATIVE_TRANSFER_SNAPSHOT_LIMIT = 200;
export type RuntimeDocumentNumberQuery = PgQuery;
export { pgId, pgNullableId, pgChoice, pgStamp };

export interface DocumentCurrentIdentity {
  readonly accountId: EntityId<"account">; readonly staffId: EntityId<"staff">; readonly loginEnabled: boolean;
  readonly role: string; readonly employmentStatus: string; readonly hallId: EntityId<"hall"> | null; readonly hallEnabled: boolean | null;
}
export async function loadDocumentActorIdentity(query: PgQuery, tag: string, accountId: EntityId<"account">, check: () => void): Promise<DocumentCurrentIdentity | undefined> {
  const rows = (await query(`/* ${tag}:identity */ SELECT a.id AS account_id, a.staff_id, a.login_enabled, s.role, s.employment_status, s.hall_id FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id WHERE a.id = $1::uuid FOR SHARE OF a, s`, [accountId])).rows;
  check(); requireDomain(rows.length <= 1, "FORBIDDEN", "Current document identity is ambiguous");
  const row = rows[0]; if (!row) return undefined;
  const nativeAccountId = pgId("account", row.account_id); requireDomain(nativeAccountId === accountId, "FORBIDDEN", "Current identity must match receipt account");
  const hallId = pgNullableId("hall", row.hall_id);
  const halls = hallId === null ? [] : (await query(`/* ${tag}:hall */ SELECT id, enabled FROM naijue_erp.hall WHERE id = $1::uuid FOR SHARE`, [hallId])).rows;
  check(); requireDomain(halls.length <= 1, "FORBIDDEN", "Current document hall is ambiguous");
  const hallEnabled = hallId === null ? null : !!halls[0] && pgId("hall", halls[0].id) === hallId && booleanValue(halls[0].enabled);
  return Object.freeze({ accountId: nativeAccountId, staffId: pgId("staff", row.staff_id), loginEnabled: booleanValue(row.login_enabled), role: stringValue(row.role), employmentStatus: stringValue(row.employment_status), hallId, hallEnabled });
}
export async function loadDocumentReceiptRow(query: PgQuery, actorId: EntityId<"account">, requestKey: string, expectedType: "SALES" | "TRANSFER"): Promise<Record<string, unknown> | undefined> {
  await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:receipt:${JSON.stringify([actorId, requestKey])}`]);
  const row = (await query(`SELECT id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, ${pgStamp("completed_at")} AS completed_at FROM naijue_erp.operation_receipt WHERE actor_account_id = $1 AND request_key = $2`, [actorId, requestKey])).rows[0];
  if (!row) return undefined;
  requireDomain(row.target_type === expectedType, "IDEMPOTENCY_CONFLICT", "Original actor/key belongs to another document kind");
  return row;
}
export async function insertDocumentAudit(query: PgQuery, type: "SALES" | "TRANSFER", targetId: string, row: { id: string; operationId: string; actorAccountId: string; action: string; occurredAt: string; before: { header: { version: number } } | null; after: { header: { version: number } } }): Promise<void> {
  await query(`INSERT INTO naijue_erp.audit_change (id,operation_id,actor_account_id,object_type,object_id,action,occurred_at,old_version,new_version,before_values,after_values) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb)`,
    [row.id, row.operationId, row.actorAccountId, type, targetId, row.action, row.occurredAt, row.before?.header.version ?? null, versionToSql(row.after.header.version as never), row.before === null ? null : auditJson(row.before), auditJson(row.after)]);
}
export async function insertDocumentReceipt(query: PgQuery, type: "SALES" | "TRANSFER", targetId: string, row: { id: string; actorAccountId: string; requestKey: string; requestHash: string; action: string; status: string; result: unknown; completedAt: string }): Promise<void> {
  await query(`INSERT INTO naijue_erp.operation_receipt (id,actor_account_id,request_key,request_hash,action,target_type,target_id,status,result_data,completed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
    [row.id, row.actorAccountId, row.requestKey, row.requestHash, row.action, type, targetId, row.status, JSON.stringify(row.result), row.completedAt]);
}

export function assertProductEvidencePendingCapacity(base: { count: number; bytes: number }, before: unknown, after: unknown): { count: number; bytes: number } {
  requireDomain(Number.isSafeInteger(base.count) && base.count >= 0 && Number.isSafeInteger(base.bytes) && base.bytes >= 0, "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Verified product evidence capacity required");
  const next = { count: base.count + 1, bytes: base.bytes + Buffer.byteLength(JSON.stringify([before, after])) };
  requireDomain(next.count <= 1024 && next.bytes <= 16 * 1024 * 1024, "PRODUCT_EVIDENCE_CAPACITY_EXCEEDED", "Product evidence capacity exceeded");
  return next;
}

export function safeStandard27CapacitySnapshot(value: unknown): unknown {
  let nodes = 0, rawBytes = 0;
  const add = (s: string) => { if ((rawBytes += Buffer.byteLength(s)) > 16 * 1024 * 1024) throw TypeError("Bounded evidence required"); };
  const visit = (v: unknown, depth: number): unknown => {
    if (++nodes > 50000 || depth > 32) throw TypeError("Bounded data evidence required");
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "string") { add(v); return v; }
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v !== "object" || utilTypes.isProxy(v)) throw TypeError("Data evidence required");
    const isArr = Array.isArray(v);
    if ((!isArr && Object.getPrototypeOf(v) !== Object.prototype) || Object.getOwnPropertySymbols(v).length > 0) throw TypeError("Plain string-keyed evidence required");
    if (isArr) return Array.from({ length: v.length }, (_, i) => { if (!Object.hasOwn(v, i)) throw TypeError("Own data required"); return visit((v as unknown[])[i], depth + 1); });
    const src = v as Record<string, unknown>, out: Record<string, unknown> = {};
    for (const k of Object.keys(src)) { add(k); if (["__proto__", "prototype", "constructor"].includes(k)) throw TypeError("Safe field required"); out[k] = visit(src[k], depth + 1); }
    return out;
  };
  const result = visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(result)) > 16 * 1024 * 1024) throw TypeError("Bounded evidence required");
  return result;
}

export async function reserveRuntimeDocumentNumber(query: RuntimeDocumentNumberQuery, input: RuntimeDocumentNumberInput): Promise<string> {
  const value = checkedRuntimeDocumentNumberInput(input);
  await query("/* document-number:lock */ SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`runtime-document-number:${value.kind}:${value.documentId}`]);
  const rows = (await query("/* document-number:existing */ SELECT number,actor_account_id FROM naijue_erp.runtime_document_number_allocation WHERE document_kind=$1 AND document_id=$2::uuid FOR SHARE", [value.kind, value.documentId])).rows;
  requireDomain(rows.length <= 1, "INVALID_DOCUMENT_NUMBER", "Unique persisted document allocation required");
  if (rows.length === 1) { requireDomain(rows[0]!.actor_account_id === value.actorAccountId, "FORBIDDEN", "Document allocation belongs to another account"); return checkedAllocatedDocumentNumber(value.kind, rows[0]!.number); }
  const ins = (await query("/* document-number:reserve */ INSERT INTO naijue_erp.runtime_document_number_allocation(document_kind,document_id,actor_account_id) VALUES($1,$2::uuid,$3::uuid) RETURNING number,actor_account_id", [value.kind, value.documentId, value.actorAccountId])).rows;
  requireDomain(ins.length === 1 && ins[0]!.actor_account_id === value.actorAccountId, "INVALID_DOCUMENT_NUMBER", "One actual database allocation required");
  return checkedAllocatedDocumentNumber(value.kind, ins[0]!.number);
}

export async function assertRuntimeDocumentNumber(query: RuntimeDocumentNumberQuery, input: RuntimeDocumentNumberInput & { readonly number: string }): Promise<void> {
  const value = checkedRuntimeDocumentNumberInput(input), number = checkedAllocatedDocumentNumber(value.kind, input.number);
  const rows = (await query("/* document-number:validate */ SELECT number,actor_account_id FROM naijue_erp.runtime_document_number_allocation WHERE document_kind=$1 AND document_id=$2::uuid FOR SHARE", [value.kind, value.documentId])).rows;
  requireDomain(rows.length === 1 && rows[0]!.number === number && rows[0]!.actor_account_id === value.actorAccountId, "DOCUMENT_NUMBER_MISMATCH", "Original actor/document/database number mapping required");
}

export function createStandardTransferSnapshotReader(query: RuntimeDocumentNumberQuery) {
  const lockedMains = new Map<EntityId<"sku">, string>();
  return (ids: readonly EntityId<"sku">[]) => readSnapshots(query, ids, lockedMains);
}
export const loadNativeTransferSnapshots = (query: RuntimeDocumentNumberQuery, requested: readonly EntityId<"sku">[]): Promise<ReadonlyMap<EntityId<"sku">, SkuSnapshot>> => readSnapshots(query, requested);

async function readSnapshots(query: RuntimeDocumentNumberQuery, requested: readonly EntityId<"sku">[], lockedMains?: Map<EntityId<"sku">, string>): Promise<ReadonlyMap<EntityId<"sku">, SkuSnapshot>> {
  const ids = [...new Set(requested.map(v => entityId("sku", v)))].sort();
  requireDomain(ids.length > 0 && ids.length <= NATIVE_TRANSFER_SNAPSHOT_LIMIT, "INVALID_LINES", "Bounded SKU selection required");
  const schema = await query("/* native-transfer-snapshots:schema */ SELECT EXISTS (SELECT 1 FROM naijue_erp.schema_migration WHERE version = 9) AS installed");
  requireDomain(schema.rows.length === 1 && schema.rows[0]!.installed === true, "NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE", "Native barcode authority is unavailable");
  const access = lockedMains?.size ? ", pg_catalog.has_table_privilege(current_user,'naijue_erp.sku_barcode','SELECT') AND pg_catalog.has_column_privilege(current_user,'naijue_erp.sku_barcode','id','UPDATE') AS main_access" : "";
  const result = await query(`/* native-transfer-snapshots:targets */ SELECT s.id, p.product_code, p.name AS product_name, c.name AS color_name, f.name AS fit_name, sz.name AS size_name${access}
    FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id=s.product_id JOIN naijue_erp.color c ON c.id=s.color_id JOIN naijue_erp.fit f ON f.id=s.fit_id JOIN naijue_erp.size sz ON sz.id=s.size_id
    JOIN naijue_erp.size_group_member m ON m.size_group_id = p.size_group_id AND m.size_id = s.size_id
    WHERE s.id = ANY($1::uuid[]) AND s.enabled AND p.enabled AND c.enabled AND f.enabled ORDER BY s.id FOR SHARE OF s, p, c, f, sz, m`, [ids]);
  requireDomain(result.rows.length === ids.length, "NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE", "Complete current SKU snapshots required");
  const snapshots = new Map<EntityId<"sku">, SkuSnapshot>();
  const reuseMains = lockedMains && ids.every(id => lockedMains.has(id)) && result.rows.every(row => row.main_access === true);
  const mains = reuseMains ? lockedMains : new Map<EntityId<"sku">, string>();
  if (!reuseMains) {
    for (const row of (await query("/* native-transfer-snapshots:main */ SELECT sku_id,barcode FROM naijue_erp.sku_barcode WHERE sku_id=ANY($1::uuid[]) AND enabled AND barcode_kind='MAIN' ORDER BY sku_id,id FOR SHARE", [ids])).rows) {
      const skuId = entityId("sku", row.sku_id as string);
      requireDomain(ids.includes(skuId) && !mains.has(skuId) && typeof row.barcode === "string" && row.barcode.length > 0, "NATIVE_TRANSFER_SNAPSHOT_UNAVAILABLE", "One exact enabled MAIN binding per actual SKU is required");
      mains.set(skuId, row.barcode);
    }
  }
  const label = (v: unknown): string => { requireDomain(typeof v === "string" && v.trim().length > 0, "INVALID_DATABASE_VALUE", "Native snapshot label unavailable"); return v; };
  for (const row of result.rows) {
    const skuId = entityId("sku", row.id as string);
    requireDomain(ids.includes(skuId) && !snapshots.has(skuId), "INVALID_DATABASE_VALUE", "Unexpected native snapshot target");
    snapshots.set(skuId, Object.freeze({ productCode: label(row.product_code), productName: label(row.product_name), colorName: label(row.color_name), fitName: label(row.fit_name), sizeName: label(row.size_name), barcode: mains.get(skuId) ?? null }));
  }
  if (lockedMains && !reuseMains) { lockedMains.clear(); for (const [id, barcode] of mains) lockedMains.set(id, barcode); }
  return snapshots;
}

export interface StandardCatalogue27TransactionProof {
  readonly query: NativeSalesFactQuery;
  readonly verifier: NativeCatalogueCompletenessVerifier;
  assertExistingSkus(skuIds: readonly string[]): Promise<void>;
  captureDocumentAppendBaseline(productIds: readonly string[]): Promise<void>;
  assertPendingCapacity(completion: MaintenanceCompletion): Promise<void>;
  registerDocumentAppend(proof: DocumentAppendEvidence): void;
}

export function createStandardCatalogue27TransactionProof(client: PgClient, capability: Runtime27CommandCapability, assertActive: () => void): Readonly<StandardCatalogue27TransactionProof> {
  const runtime = checkedRuntime27CommandCapability(capability);
  if (typeof client?.query !== "function" || typeof assertActive !== "function") throw new TypeError("Original client and transaction guard required");
  const complete = (cond: unknown, msg: string): void => requireDomain(cond, "NATIVE_CATALOGUE_FACTS_UNAVAILABLE", msg);
  const active = () => { if (assertActive() !== undefined) throw new TypeError("Transaction guard cannot return success substitute"); };
  const query: NativeSalesFactQuery = async (sql, values) => { active(); const r = await client.query(sql, values); active(); return r; };
  let reuseLocks = true, lockedProductIds: readonly string[] = [], lockedSkuIds: readonly string[] = [], lockedSkuProducts: readonly EntityId<"product">[] = [];
  const checkLocked = async (ids: readonly string[], locked: readonly string[], msg: string): Promise<boolean> => {
    const hit = reuseLocks && ids.length === locked.length && ids.every((id, i) => id === locked[i]);
    let visible: boolean | undefined;
    await runtime.assertReady(client, "CATALOGUE_READ", hit ? c => { visible = c; } : undefined);
    active(); complete(visible !== false, msg); return visible === true;
  };
  const verifier: NativeCatalogueCompletenessVerifier = Object.freeze({
    async assertComplete(ctx: Parameters<NativeCatalogueCompletenessVerifier["assertComplete"]>[0]) {
      active(); complete(ctx.query === query, "Business catalogue requires its original transaction query");
      const ids = [...new Set(ctx.productIds.map(v => entityId("product", v)))].sort();
      complete(ids.length > 0 && ids.length <= SALES_NATIVE_FACT_MAX_LINES, "Bounded nonempty product set required");
      if (await checkLocked(ids, lockedProductIds, "Visible retained product required")) return;
      for (let off = 0; off < ids.length; off += SALES_NATIVE_FACT_QUERY_BATCH_SIZE) {
        const batch = ids.slice(off, off + SALES_NATIVE_FACT_QUERY_BATCH_SIZE), found = new Set<string>();
        const rows = (await query("/* business-catalogue27:products */ SELECT p.id AS product_id FROM naijue_erp.product p WHERE p.id=ANY($1::uuid[]) AND p.deleted_at IS NULL ORDER BY p.id FOR SHARE OF p", [batch])).rows;
        for (const r of rows) { complete(typeof r.product_id === "string" && batch.includes(r.product_id as typeof batch[number]) && !found.has(r.product_id), "Missing, foreign or repeated product"); found.add(r.product_id as string); }
        complete(found.size === batch.length, "Visible retained product required");
      }
      if (reuseLocks && ids.length <= SALES_NATIVE_FACT_QUERY_BATCH_SIZE) lockedProductIds = ids;
    },
  });
  const assertExistingSkus = async (skuIds: readonly string[]): Promise<void> => {
    active(); const ids = [...new Set(skuIds.map(v => entityId("sku", v)))].sort();
    complete(ids.length > 0 && ids.length <= SALES_NATIVE_FACT_MAX_LINES, "Bounded nonempty SKU set required");
    if (await checkLocked(ids, lockedSkuIds, "Visible SKU and its actual product required")) { await verifier.assertComplete({ query, productIds: lockedSkuProducts }); active(); return; }
    const products = new Set<EntityId<"product">>();
    for (let off = 0; off < ids.length; off += SALES_NATIVE_FACT_QUERY_BATCH_SIZE) {
      const batch = ids.slice(off, off + SALES_NATIVE_FACT_QUERY_BATCH_SIZE), found = new Set<string>();
      const rows = (await query("/* business-catalogue27:skus */ SELECT s.id AS sku_id,p.id AS product_id FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id=s.product_id AND p.deleted_at IS NULL WHERE s.id=ANY($1::uuid[]) ORDER BY s.id FOR SHARE OF s,p", [batch])).rows;
      for (const r of rows) {
        complete(typeof r.sku_id === "string" && batch.includes(r.sku_id as typeof batch[number]) && !found.has(r.sku_id) && typeof r.product_id === "string", "Missing, foreign or repeated SKU");
        found.add(r.sku_id as string); products.add(entityId("product", r.product_id as string));
      }
      complete(found.size === batch.length, "Visible SKU and its actual product required");
    }
    const productIds = [...products];
    await verifier.assertComplete({ query, productIds }); active();
    if (reuseLocks && ids.length <= SALES_NATIVE_FACT_QUERY_BATCH_SIZE) { lockedSkuIds = ids; lockedSkuProducts = productIds; }
  };
  const baselines = new Map<string, number>(), admitted = new Map<string, string>(), appended = new Set<string>();
  const captureDocumentAppendBaseline = async (productIds: readonly string[]) => {
    reuseLocks = false; active(); const ids = [...new Set(productIds.map(id => entityId("product", id)))].sort();
    complete(ids.length > 0 && ids.length === productIds.length && ids.every(id => !baselines.has(id)), "Unique original product baseline required");
    await verifier.assertComplete({ query, productIds: ids });
    const rows = (await query("/* business-catalogue27:append-baseline */ SELECT id,version FROM naijue_erp.product WHERE id=ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE", [ids])).rows, found = new Set<string>();
    for (const r of rows) {
      complete(typeof r.id === "string" && ids.includes(r.id as typeof ids[number]) && !found.has(r.id) && typeof r.version === "number" && Number.isInteger(r.version) && r.version > 0 && r.version < 2147483647, "Exact original locked product version required");
      found.add(r.id as string); baselines.set(r.id as string, r.version as number);
    }
    complete(found.size === ids.length, "Complete locked product baseline required"); active();
  };
  const assertPendingCapacity = async (input: MaintenanceCompletion) => {
    active(); const p = safeStandard27CapacitySnapshot(input) as MaintenanceCompletion;
    complete(p.kind === "PRODUCT" && p.action === "EDIT" && p.oldVersion !== null && p.newVersion === p.oldVersion + 1 && baselines.get(p.targetId) === p.oldVersion && !appended.has(p.targetId), "Original locked product version required");
    const fp = requestHash(p), prior = admitted.get(p.operationId); complete(prior === undefined || prior === fp, "Pending append operation changed");
    assertProductEvidencePendingCapacity({ count: 0, bytes: 0 }, p.beforeValues, p.afterValues); admitted.set(p.operationId, fp); active();
  };
  const registerDocumentAppend = (proof: DocumentAppendEvidence) => {
    active(); const { completion } = readDocumentAppendEvidence(proof, client);
    complete(baselines.get(completion.targetId) === completion.oldVersion && !appended.has(completion.targetId) && admitted.get(completion.operationId) === requestHash(completion), "Original same-client admitted append required");
    appended.add(completion.targetId);
  };
  return Object.freeze({ query, verifier, assertExistingSkus, captureDocumentAppendBaseline, assertPendingCapacity, registerDocumentAppend });
}
const tuple = (s: DocumentSpecification) => JSON.stringify([s.productId, s.colorId, s.fitId, s.sizeId]);
export async function resolveNativeDocumentSpecifications(context: {
  readonly pool: PgSalesPool; readonly client: PgSalesClient; readonly runtime: Runtime27CommandCapability;
  readonly catalogue: StandardCatalogue27TransactionProof; readonly assertBound: () => void;
}, input: DocumentSpecificationResolution): Promise<readonly EntityId<'sku'>[]> {
  context.assertBound();
  const selections = input.selections.map(parseDocumentSkuSelection);
  requireDomain(selections.length > 0 && selections.length <= 200, 'INVALID_LINES', 'Only actual nonzero document rows may resolve specifications');
  const specifications = new Map<string, DocumentSpecification>();
  for (const selected of selections) if (selected.spec) specifications.set(tuple(selected.spec), selected.spec);
  if (!specifications.size) return selections.map(s => entityId('sku', s.skuId!));
  await context.runtime.assertReady(context.client, 'DOCUMENT_COMMAND');
  await context.runtime.assertReady(context.client, 'CATALOGUE_READ');
  context.assertBound();
  const query = async (sql: string, values: unknown[] = []) => { context.assertBound(); const r = await context.client.query(sql, values); context.assertBound(); return r; };
  const products = [...new Set([...specifications.values()].map(s => s.productId))].sort(), versions = new Map<string, number>();
  for (const productId of products) {
    await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`naijue:product:${productId}`]);
    const roots = (await query('/* document-specification:product */ SELECT id,size_group_id,version,enabled,deleted_at FROM naijue_erp.product WHERE id=$1::uuid FOR UPDATE', [productId])).rows;
    requireDomain(roots.length === 1 && roots[0]!.id === productId && roots[0]!.enabled === true && roots[0]!.deleted_at === null, 'PRODUCT_REFERENCE_UNAVAILABLE', 'Actual enabled product is required');
    versions.set(productId, integerValue(roots[0]!.version)); entityId('sizeGroup', roots[0]!.size_group_id as string);
  }
  const resolved = new Map<string, EntityId<'sku'>>(), missing = new Map<string, DocumentSpecification[]>();
  for (const [coordinate, s] of [...specifications].sort(([a], [b]) => a.localeCompare(b))) {
    const actual = (await query(`/* document-specification:member */ SELECT p.id FROM naijue_erp.product p JOIN naijue_erp.size_group_member m ON m.size_group_id=p.size_group_id AND m.size_id=$4::uuid JOIN naijue_erp.size z ON z.id=m.size_id JOIN naijue_erp.color c ON c.id=$2::uuid JOIN naijue_erp.fit f ON f.id=$3::uuid WHERE p.id=$1::uuid AND p.enabled AND p.deleted_at IS NULL AND c.enabled AND c.deleted_at IS NULL AND f.enabled AND f.deleted_at IS NULL FOR SHARE OF p,m,z,c,f`, [s.productId, s.colorId, s.fitId, s.sizeId])).rows;
    requireDomain(actual.length === 1 && actual[0]!.id === s.productId, 'PRODUCT_SIZE_GROUP_MISMATCH', 'Selection must belong to actual product group');
    const rows = (await query(`/* document-specification:tuple */ SELECT id,enabled FROM naijue_erp.sku WHERE product_id=$1::uuid AND color_id=$2::uuid AND fit_id=$3::uuid AND size_id=$4::uuid FOR UPDATE`, [s.productId, s.colorId, s.fitId, s.sizeId])).rows;
    requireDomain(rows.length <= 1, 'PRODUCT_SPEC_CONFLICT', 'Actual specification must be unique');
    if (rows.length) { requireDomain(rows[0]!.enabled === true, 'PRODUCT_REFERENCE_UNAVAILABLE', 'Disabled specification cannot be recreated'); resolved.set(coordinate, entityId('sku', rows[0]!.id as string)); }
    else { const list = missing.get(s.productId) ?? []; list.push(s); missing.set(s.productId, list); }
  }
  for (const productId of products) {
    const selected = missing.get(productId) ?? [], pairs = new Map([...specifications.values()].filter(s => s.productId === productId).map(s => [JSON.stringify([s.colorId, s.fitId]), s]));
    const rows = (await query(`/* document-specification:group-sizes */ SELECT m.size_id FROM naijue_erp.product p JOIN naijue_erp.size_group_member m ON m.size_group_id=p.size_group_id JOIN naijue_erp.size z ON z.id=m.size_id WHERE p.id=$1::uuid ORDER BY m.size_id LIMIT $2 FOR SHARE OF p,m,z`, [productId, PRODUCT_MAINTENANCE_MAX_SKUS + 1])).rows;
    requireDomain(rows.length > 0 && rows.length <= PRODUCT_MAINTENANCE_MAX_SKUS, 'PRODUCT_SPEC_REQUIRED', 'Complete bounded actual size group required');
    const sizes = rows.map(r => entityId('size', r.size_id as string)), sizeSet = new Set(sizes), selectedKeys = new Set(selected.map(tuple));
    for (const pair of pairs.values()) {
      const existing = (await query(`/* document-specification:existing-sizes */ SELECT id,size_id,enabled FROM naijue_erp.sku WHERE product_id=$1::uuid AND color_id=$2::uuid AND fit_id=$3::uuid AND size_id=ANY($4::uuid[]) ORDER BY id LIMIT $5 FOR UPDATE`, [productId, pair.colorId, pair.fitId, sizes, sizes.length + 1])).rows;
      const existingSizes = new Set(existing.map(r => entityId('size', r.size_id as string)));
      requireDomain(existing.length <= sizes.length && existingSizes.size === existing.length && [...existingSizes].every(sz => sizeSet.has(sz)), 'PRODUCT_SPEC_CONFLICT', 'Invalid existing specifications');
      for (const sizeId of sizes) {
        const spec = { ...pair, sizeId }, key = tuple(spec);
        if (resolved.has(key) || selectedKeys.has(key) || existingSizes.has(sizeId)) continue;
        selected.push(spec); selectedKeys.add(key); missing.set(productId, selected);
        requireDomain(selected.length <= PRODUCT_MAINTENANCE_MAX_SKUS, 'PRODUCT_MAINTENANCE_TOO_LARGE', 'Document append exceeds product SKU bound');
      }
    }
  }
  if (missing.size) await context.catalogue.captureDocumentAppendBaseline([...missing.keys()]);
  const generated = new Set<string>([input.scope.documentId, input.scope.operationId]);
  const fresh = (kind: 'sku' | 'operation' | 'barcode') => { const id = entityId(kind, input.newId(kind)); requireDomain(!generated.has(id), 'INVALID_ID', 'Distinct new entity identities required'); generated.add(id); return id; };
  const ready = async () => { context.assertBound(); await context.runtime.assertReady(context.client, 'DOCUMENT_COMMAND'); context.assertBound(); };
  for (const [productId, specs] of missing) {
    requireDomain(specs.length <= PRODUCT_MAINTENANCE_MAX_SKUS, 'PRODUCT_MAINTENANCE_TOO_LARGE', 'Document append exceeds product SKU bound');
    const operationId = fresh('operation'), requestKey = `doc-spec:${input.scope.operationId}:${productId}`;
    const skus: ProductSkuRecord[] = specs.map(s => { const id = fresh('sku'); resolved.set(tuple(s), entityId('sku', id)); return { id, productId, colorId: s.colorId, fitId: s.fitId, sizeId: s.sizeId, skuCode: documentCreatedSkuCode(id), enabled: true, version: 1, createdOperationId: operationId }; });
    const skuFacts = skus.map(s => ({ id: s.id, product_id: s.productId, color_id: s.colorId, fit_id: s.fitId, size_id: s.sizeId, sku_code: s.skuCode, enabled: true, version: 1, created_operation_id: operationId }));
    try {
      const appended = await withDocumentSpecificationMaintenanceContext({ ...context, append: { parent: input.scope, productId, operationId, requestKey, expectedVersion: versions.get(productId)!, skuFacts } },
        borrowed => withProductMaintenanceTransaction(borrowed, tx => appendProductSkusInTransaction(tx, { actor: input.scope.actor, productId, expectedVersion: versions.get(productId)!, operationId, requestKey, completedAt: input.scope.completedAt, skus },
          { newBarcodeId: () => fresh('barcode'), assertSkuWriteReady: ready, assertBarcodeWriteReady: ready }),
          { assertPendingCapacity: completion => context.catalogue.assertPendingCapacity(completion) }));
      context.catalogue.registerDocumentAppend(appended.proof);
    } catch (error) {
      if (error !== null && typeof error === 'object' && 'code' in error && error.code === '23505') throw new DomainError('PRODUCT_SPEC_CONFLICT', 'New specification conflicts; original SAVE must roll back');
      throw error;
    }
  }
  if (missing.size) await context.catalogue.verifier.assertComplete({ productIds: [...missing.keys()].map(id => entityId('product', id)), query: context.catalogue.query });
  context.assertBound();
  return selections.map(s => s.spec ? resolved.get(tuple(s.spec))! : entityId('sku', s.skuId));
}
type Query = PgQuery;
type PostingProof = Pick<InventoryLedgerRow, "warehouseId" | "skuId" | "quantityDelta" | "operationId" | "postedAt" | "reversesEntryId" | "baselineAnchorOperationId"> & { readonly eventKind: InventoryLedgerRow["eventKind"] };
interface Key { readonly warehouseId: EntityId<"warehouse">; readonly skuId: EntityId<"sku"> }
export interface PreparedLiveLedgerAppend { readonly quantityBefore: InventoryBalanceRow["quantity"]; readonly quantityAfter: InventoryBalanceRow["quantity"] }
interface PendingLiveLedgerAppend { readonly row: InventoryLedgerRow; readonly expected: InventoryBalanceRow; readonly token: PreparedLiveLedgerAppend; appended: boolean }
const key = (warehouse: string, sku: string): string => JSON.stringify([warehouse, sku]);
const stamp = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const integrity = (condition: unknown, message: string): void => requireDomain(condition, "INVENTORY_INTEGRITY_FAILED", message);

export class PostgresPostingBalances {
  private readonly query: Query;
  private readonly runtime27: { readonly client: PgClient; readonly capability: Runtime27CommandCapability };
  private locked: Set<string> | undefined;
  private readonly balances = new Map<string, InventoryBalanceRow>();
  private readonly provenZero = new Set<string>();
  private readonly firstEffects = new Map<string, PostingProof>();
  private readonly liveByKey = new Map<string, PendingLiveLedgerAppend>();
  private liveWriteFailed = false;
  private constructor(query: Query, client: PgClient, capability: Runtime27CommandCapability) {
    this.query = query; this.runtime27 = { client, capability };
  }
  static forRuntime27(client: PgClient, capability: Runtime27CommandCapability, assertActive: () => void): PostgresPostingBalances {
    const checked = checkedRuntime27CommandCapability(capability);
    if (typeof client?.query !== "function" || typeof assertActive !== "function") throw new TypeError("Original active runtime27 client required");
    const active = () => { if (assertActive() !== undefined) throw new TypeError("Active transaction guard cannot return a substitute"); };
    return new PostgresPostingBalances(async (sql, values) => { active(); const r = await client.query(sql, values); active(); return r; }, client, checked);
  }
  async lock(keys: readonly Key[]): Promise<void> {
    requireDomain(this.locked === undefined, "TRANSACTION_SCOPE", "Lock the complete posting set exactly once");
    const unique = [...new Map(keys.map(row => {
      const warehouseId = entityId("warehouse", row.warehouseId), skuId = entityId("sku", row.skuId);
      return [key(warehouseId, skuId), { warehouseId, skuId }] as const;
    })).entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    await this.runtime27.capability.assertReady(this.runtime27.client, "INVENTORY_ADMISSION");
    this.locked = new Set(unique.map(([identity]) => identity));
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
  async assertZero(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<void> {
    const identity = key(warehouseId, skuId);
    requireDomain(this.locked?.has(identity) && !this.balances.has(identity), "TRANSACTION_SCOPE", "Only an absent locked posting key can acquire a zero proof");
    if (this.provenZero.has(identity)) return;
    await this.runtime27.capability.assertReady(this.runtime27.client, "INVENTORY_ADMISSION");
    const rows = (await this.query(`/* runtime27:baseline-scope-zero */ SELECT naijue_erp.standard_inventory_key_proof($1::uuid,$2::uuid)->>'state' AS state,
      NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_balance WHERE warehouse_id=$1::uuid AND sku_id=$2::uuid) AS balance_absent,
      NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger WHERE warehouse_id=$1::uuid AND sku_id=$2::uuid) AS ledger_absent`, [warehouseId, skuId])).rows;
    requireDomain(rows.length === 1 && rows[0]!.state === "EXPLICIT_ZERO" && rows[0]!.balance_absent === true && rows[0]!.ledger_absent === true,
      "INVENTORY_NOT_READY", "First stock posting requires a published complete baseline scope and an unused locked key");
    this.provenZero.add(identity);
  }
  prepareLiveAppend(input: InventoryLedgerRow): PreparedLiveLedgerAppend {
    const row = structuredClone(input), identity = key(row.warehouseId, row.skuId);
    requireDomain((row.eventKind === "APPROVE" || row.eventKind === "UNAPPROVE") && (row.source.kind === "SALES" || row.source.kind === "TRANSFER")
      && ((row.eventKind === "UNAPPROVE" && ((row.reversesEntryId !== null) !== (row.baselineAnchorOperationId != null))) || (row.eventKind === "APPROVE" && row.reversesEntryId === null && row.baselineAnchorOperationId == null))
      && row.quantityDelta !== 0n && !this.liveWriteFailed, "TRANSACTION_SCOPE", "Only exact native live effects may prepare recorded balances");
    requireDomain(this.locked?.has(identity) && [...this.locked].every(k => this.balances.has(k) || this.provenZero.has(k)),
      "INVENTORY_NOT_READY", "Every locked ordinary posting key requires known stock or its own explicit published-zero proof");
    requireDomain((this.balances.has(identity) || (this.provenZero.has(identity) && (row.eventKind === "APPROVE" || (row.eventKind === "UNAPPROVE" && row.baselineAnchorOperationId != null)) && row.reversesEntryId === null))
      && !this.firstEffects.has(identity) && !this.liveByKey.has(identity), "TRANSACTION_SCOPE", "Persist the prior same-key effect before appending again");
    const previous = this.get(row.warehouseId, row.skuId), before = previous ? previous.quantity : quantity("0"), after = addQuantity(before, row.quantityDelta);
    const expected: InventoryBalanceRow = { warehouseId: row.warehouseId, skuId: row.skuId, quantity: after, version: previous ? nextVersion(previous.version) : version(1), lastOperationId: row.operationId, updatedAt: row.postedAt };
    versionToSql(expected.version);
    const token = Object.freeze({ quantityBefore: before, quantityAfter: after });
    this.liveByKey.set(identity, { row, expected, token, appended: false });
    return token;
  }
  didAppendLive(token: PreparedLiveLedgerAppend): void {
    const pending = [...this.liveByKey.values()].find(c => c.token === token);
    requireDomain(pending && !pending.appended, "TRANSACTION_SCOPE", "An unacknowledged token from this exact manager is required");
    pending.appended = true;
    const identity = key(pending.row.warehouseId, pending.row.skuId);
    if (!this.balances.has(identity)) this.firstEffects.set(identity, structuredClone(pending.row));
  }
  assertLiveComplete(): void { integrity(!this.liveWriteFailed && this.liveByKey.size === 0, "Unfinished or failed live inventory posting cannot commit"); }
  async put(input: InventoryBalanceRow): Promise<void> {
    const row = structuredClone(input), identity = key(row.warehouseId, row.skuId), previous = this.get(row.warehouseId, row.skuId), live = this.liveByKey.get(identity);
    integrity(!this.liveWriteFailed, "A failed live write requires transaction abandonment");
    if (live) requireDomain(live.appended && row.quantity === live.expected.quantity && row.version === live.expected.version && row.lastOperationId === live.expected.lastOperationId && row.updatedAt === live.expected.updatedAt, "INVENTORY_INTEGRITY_FAILED", "Balance must persist this exact acknowledged live transition");
    let attempted = false;
    try {
      let result: PgQueryResult;
      if (previous === undefined) {
        const first = this.firstEffects.get(identity);
        requireDomain(this.provenZero.has(identity) && first && row.version === 1 && row.quantity === first.quantityDelta && row.lastOperationId === first.operationId && row.updatedAt === first.postedAt, "INVENTORY_NOT_READY", "First balance must be the exact appended ordinary event");
        attempted = true;
        result = await this.query(`INSERT INTO naijue_erp.inventory_balance (warehouse_id, sku_id, quantity, version, last_operation_id, updated_at) VALUES ($1, $2, $3::bigint, $4, $5, $6::timestamptz) ON CONFLICT (warehouse_id, sku_id) DO NOTHING`,
          [row.warehouseId, row.skuId, row.quantity.toString(), versionToSql(row.version), row.lastOperationId, row.updatedAt]);
      } else {
        requireDomain(row.version === previous.version + 1, "VERSION_CONFLICT", "Balance must advance exactly once per effect");
        attempted = true;
        result = await this.query(`UPDATE naijue_erp.inventory_balance SET quantity = $3, version = $4, last_operation_id = $5, updated_at = $6 WHERE warehouse_id = $1 AND sku_id = $2 AND version = $7`,
          [row.warehouseId, row.skuId, row.quantity.toString(), versionToSql(row.version), row.lastOperationId, row.updatedAt, versionToSql(previous.version)]);
      }
      requireDomain(result.rowCount === 1, "VERSION_CONFLICT", "Inventory first-insert or compare-and-swap failed");
    } catch (error) { if (live && attempted) this.liveWriteFailed = true; throw error; }
    this.balances.set(identity, structuredClone(row)); this.firstEffects.delete(identity);
    if (live) this.liveByKey.delete(identity);
  }
}
export { checkedRuntime27CommandCapability, type Runtime27CommandCapability };

const RUNTIME_POOL = Symbol("naijue.runtime27Pool"), RUNTIME_ROLE = 'erp_unified27_runtime_2393dbc6db9581c2';
export function assertIssuedRuntime27Pool(runtime: object, pool: PgSalesPool): void { requireDomain((runtime as { [RUNTIME_POOL]?: PgSalesPool })[RUNTIME_POOL] === pool, "NATIVE_RUNTIME27_NOT_READY", "Actual runtime27 issuer and its original pool required"); }
export const REQUIRED_NAIJUE_TABLES: readonly string[] = Object.freeze(['audit_change', 'auth_session', 'barcode_scheme', 'color', 'customer', 'fit', 'hall', 'import_batch', 'import_record', 'inventory_balance', 'inventory_ledger', 'operation_receipt', 'payment_account', 'payment_account_hall', 'payment_method', 'product', 'product_category', 'product_image', 'runtime_document_number_allocation', 'sales_header', 'sales_line', 'sales_settlement', 'schema_migration', 'season', 'size', 'size_group', 'size_group_member', 'sku', 'sku_barcode', 'staff', 'supplier', 'transfer_header', 'transfer_line', 'user_account', 'warehouse']);

export async function verifyDatabaseSchemaReady(pool: PgSalesPool): Promise<void> {
  const client = await pool.connect();
  try {
    const result = await client.query(`/* startup:schema-ready */ SELECT ARRAY(SELECT c.relname::text FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp' AND c.relkind = 'r' ORDER BY c.relname) AS existing_tables, naijue_erp.standard_business_ready() AS business_ready`);
    const row = result.rows[0], existing = new Set(Array.isArray(row?.existing_tables) ? row.existing_tables.map(String) : []);
    const missing = REQUIRED_NAIJUE_TABLES.filter(name => !existing.has(name));
    requireDomain(result.rows.length === 1 && missing.length === 0 && typeof row?.business_ready === 'boolean', 'DATABASE_SCHEMA_NOT_READY', missing.length > 0 ? `Required naijue_erp tables missing at startup: ${missing.join(', ')}` : 'Database startup readiness check failed');
  } finally { client.release(); }
}

export type Runtime27CommandIssuer = ReturnType<typeof createRuntime27CommandIssuer>;
export type Runtime27MaintenanceCapabilities = ReturnType<typeof createRuntime27MaintenanceCapabilities>;

export function createRuntime27MaintenanceCapabilities(pool: PgSalesPool, runtime: Runtime27CommandCapability): { readonly productMediaWrite: ProductMediaWriteCapability; readonly imageColorSwap: ProductImageColorSwapCapability; readonly categoryOrderWrite: CategoryOrderWriteCapability } {
  assertIssuedRuntime27Pool(runtime, pool);
  const verify = async (context: Parameters<ProductMediaWriteCapability['assertReady']>[0], images: boolean): Promise<void> => {
    const client = maintenanceContextClient(context, pool);
    await runtime.assertReady(client, 'DOCUMENT_COMMAND');
    const result = await client.query(`/* ordinary27-maintenance:retained-guards */ SELECT NOT EXISTS(SELECT 1 FROM unnest(ARRAY['guard_maintenance_before_root()','guard_maintenance_child_write()','guard_product_image_color()','maintenance_check_category_order(naijue_erp.audit_change)','validate_maintenance_root_commit()','lock_category_tree_statement()']) needed(signature) WHERE pg_catalog.to_regprocedure('naijue_erp.'||needed.signature) IS NULL) AS guards, NOT EXISTS(SELECT 1 FROM (VALUES ('product_image','image_maintenance_write'),('product_image','product_image_color_membership'),('product','product_maintenance_before_root'),('product','product_maintenance_final_consistency'),('product_category','product_category_maintenance_final_consistency'),('product_category','category_tree_statement_lock')) needed(tbl,trg) WHERE NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=pg_catalog.to_regclass('naijue_erp.'||needed.tbl) AND t.tgname=needed.trg AND t.tgenabled='O' AND NOT t.tgisinternal)) AS triggers, CASE WHEN $1::boolean THEN pg_catalog.has_table_privilege(current_user,'naijue_erp.product_image','SELECT') AND (SELECT bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.product_image',name,'INSERT')) FROM unnest(ARRAY['id','product_id','file_ref','mime','byte_size','display_order','created_at','created_by_account_id','image_role','color_id','version']) name) AND (SELECT bool_and(pg_catalog.has_column_privilege(current_user,'naijue_erp.product_image',name,'UPDATE')) FROM unnest(ARRAY['file_ref','mime','byte_size','display_order','image_role','color_id','version']) name) AND pg_catalog.has_table_privilege(current_user,'naijue_erp.product_image','DELETE') ELSE pg_catalog.has_column_privilege(current_user,'naijue_erp.product_category','display_order','UPDATE') AND pg_catalog.has_column_privilege(current_user,'naijue_erp.product_category','version','UPDATE') END AS columns`, [images]);
    const row = result.rows[0];
    requireDomain(result.rows.length === 1 && row?.guards === true && row.triggers === true && row.columns === true, 'NATIVE_RUNTIME27_NOT_READY', 'Retained maintenance guards and native column permissions required');
    maintenanceContextClient(context, pool);
  };
  const productMediaWrite: ProductMediaWriteCapability = Object.freeze({
    profile: 'product-media-write-v22',
    assertVerified(driver: object) { assertIssuedRuntime27Pool(runtime, pool); assertMaintenanceDriverPool(driver, pool); },
    async assertReady(context: Parameters<ProductMediaWriteCapability['assertReady']>[0]) { await verify(context, true); },
    async assertPrepared(context: Parameters<ProductMediaWriteCapability['assertPrepared']>[0], completion: Parameters<ProductMediaWriteCapability['assertPrepared']>[1]) { assertMaintenanceProductImagesPrepared(context, pool, completion); await verify(context, true); assertMaintenanceProductImagesPrepared(context, pool, completion); },
  });
  return Object.freeze({
    productMediaWrite,
    imageColorSwap: Object.freeze({ profile: 'product-image-color-swap-v4', assertVerified: productMediaWrite.assertVerified, assertReady: productMediaWrite.assertPrepared }),
    categoryOrderWrite: Object.freeze({ profile: 'CATEGORY_ORDER_UNDO_V15', async assertReady(context: Parameters<CategoryOrderWriteCapability['assertReady']>[0]) { await verify(context, false); bindMaintenanceCategoryOrderGuard(context, pool, () => verify(context, false)); } }),
  });
}

const IDENTITY_SQL = `/* runtime27-command:identity */ SELECT current_database()::text AS database,current_user::text AS role,session_user::text AS session_user,inet_server_port() AS server_port,current_setting('row_security') AS row_security,current_setting('search_path') AS search_path,current_setting('session_replication_role') AS replication_role,r.rolsuper AS superuser,r.rolbypassrls AS bypass,sr.rolsuper AS session_superuser,sr.rolbypassrls AS session_bypass,r.rolinherit AS runtime_inherit,EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid) AS runtime_membership,(has_database_privilege(current_user,current_database(),'CREATE') OR has_schema_privilege(current_user,'naijue_erp','CREATE')) AS can_create,true AS version_ok,(pg_catalog.to_regprocedure('naijue_erp.standard_business_ready()') IS NOT NULL) AS gate_ok,current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation,true AS policies_ok FROM pg_catalog.pg_roles r JOIN pg_catalog.pg_roles sr ON sr.rolname=session_user WHERE r.rolname=current_user`;
const LOCKED_CATALOGUE_SQL = `WITH identity AS MATERIALIZED (${IDENTITY_SQL}) SELECT identity.*, CASE WHEN gate_ok AND policies_ok AND pg_catalog.has_schema_privilege(current_user,'naijue_erp','USAGE') AND pg_catalog.has_function_privilege(current_user,'naijue_erp.standard_business_ready()','EXECUTE') AND pg_catalog.has_table_privilege(current_user,'naijue_erp.sku','SELECT') AND pg_catalog.has_table_privilege(current_user,'naijue_erp.product','SELECT') AND pg_catalog.has_column_privilege(current_user,'naijue_erp.sku','id','UPDATE') AND pg_catalog.has_column_privilege(current_user,'naijue_erp.product','id','UPDATE') THEN naijue_erp.standard_business_ready() END AS locked_catalogue_visible FROM identity`;

export function createRuntime27CommandIssuer(pool: PgSalesPool, target: { readonly database: string; readonly user: string; readonly port: number }, policyProfile: 'STANDARD_V1' | 'WHOLE_V2' = 'STANDARD_V1'): Readonly<{ pool: PgSalesPool; runtime27: Runtime27CommandCapability; ordinaryRead: OrdinaryDocumentRuntime27Capability }> {
  if (!pool || typeof pool.connect !== 'function' || !target || typeof target.database !== 'string' || !target.database || typeof target.user !== 'string' || !target.user || !Number.isInteger(target.port) || target.port < 1 || target.port > 65535) throw TypeError('Explicit owned pool and target required');
  if (policyProfile !== 'STANDARD_V1' && policyProfile !== 'WHOLE_V2') throw TypeError('Exact runtime policy profile required');
  const fixed = Object.freeze({ ...target });
  const status = (c: PgSalesClient): string | null => { const f = (c as PgSalesClient & { getTransactionStatus?: () => string | null }).getTransactionStatus; return typeof f === 'function' ? f.call(c) : null; };
  const identityOk = (x: Record<string, unknown> | undefined) => x?.database === fixed.database && x.role === RUNTIME_ROLE && x.session_user === fixed.user && x.server_port === fixed.port && x.row_security === 'on' && x.search_path === 'pg_catalog' && x.replication_role === 'origin' && x.superuser === false && x.bypass === false && x.session_superuser === false && x.session_bypass === false && x.runtime_inherit === false && x.runtime_membership === false && x.can_create === false && x.version_ok === true && x.gate_ok === true && x.policies_ok === true;
  const initializedRaw = new WeakSet<object>();
  const leases = new WeakMap<object, { raw: PgSalesClient; active: boolean; busy: boolean; failed: boolean; roleSet: boolean; transaction: 'none' | 'readonly' | 'other' }>();
  const wrapped: PgSalesPool = Object.freeze({ async connect() {
    const raw = await pool.connect(), connKey = (raw as { readonly connectionIdentity?: object }).connectionIdentity ?? raw, state = { raw, active: true, busy: false, failed: false, roleSet: false, transaction: 'none' as 'none' | 'readonly' | 'other' };
    try {
      requireDomain(status(raw) === 'I', 'NATIVE_RUNTIME27_NOT_READY', 'Idle physical connection required');
      if (!initializedRaw.has(connKey)) {
        requireDomain((await raw.query(`SET ROLE ${RUNTIME_ROLE}`) as { command?: unknown }).command === 'SET', 'NATIVE_RUNTIME27_NOT_READY', 'Exact runtime role required');
        requireDomain((await raw.query('SET search_path TO pg_catalog') as { command?: unknown }).command === 'SET', 'NATIVE_RUNTIME27_NOT_READY', 'Fixed search path required');
        const r = await raw.query(IDENTITY_SQL);
        requireDomain(status(raw) === 'I' && r.rows.length === 1 && identityOk(r.rows[0]), 'NATIVE_RUNTIME27_NOT_READY', 'Authorized runtime target and RLS required');
        initializedRaw.add(connKey);
      }
    } catch (error) { initializedRaw.delete(connKey); raw.release(true); throw error; }
    const lease: PgSalesClient = {
      async query(sql, values) {
        if (state.active && state.busy) state.failed = true;
        const control = sql.trim().toUpperCase(), cleanup = control === 'ROLLBACK';
        requireDomain(state.active && !state.busy && (!state.failed || cleanup), 'NATIVE_RUNTIME27_NOT_READY', 'Original idle lease required');
        state.busy = true;
        try {
          const result = await raw.query(sql, values);
          requireDomain(state.active && (!state.failed || cleanup), 'NATIVE_RUNTIME27_NOT_READY', 'Lease closed or poisoned during query');
          const command = (result as { command?: unknown }).command;
          if (/^(BEGIN|COMMIT|ROLLBACK)(?:\s|$)/.test(control)) {
            const expected = control.split(/\s+/)[0];
            requireDomain(command === expected && status(raw) === (expected === 'BEGIN' ? 'T' : 'I'), 'NATIVE_RUNTIME27_NOT_READY', 'Unexpected transaction acknowledgement or native state');
            state.roleSet = false;
            state.transaction = control === 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' ? 'readonly' : control === 'BEGIN ISOLATION LEVEL READ COMMITTED' ? 'other' : 'none';
          }
          return result;
        } catch (error) { state.failed = true; throw error; } finally { state.busy = false; }
      },
      release(error?: Error | boolean) {
        if (!state.active) return;
        state.active = false;
        const destroy = Boolean(error) || state.failed || state.busy || status(raw) !== 'I';
        if (destroy) { initializedRaw.delete(connKey); raw.release(true); } else raw.release();
      },
    };
    leases.set(lease, state); return lease;
  } });
  const verifyTx = async (client: object, readonly: boolean, sql: string, observe?: (v: boolean) => void) => {
    const state = leases.get(client); if (state?.active && state.busy) state.failed = true;
    requireDomain(state && state.active && !state.busy && !state.failed && state.transaction === (readonly ? 'readonly' : 'other') && status(state.raw) === 'T', 'NATIVE_RUNTIME27_NOT_READY', 'Original authorized lease required');
    const assertLease = () => requireDomain(state.active && !state.failed && status(state.raw) === 'T', 'NATIVE_RUNTIME27_NOT_READY', 'Original active transaction required');
    state.busy = true;
    try {
      if (!state.roleSet) { assertLease(); const s = await state.raw.query(`SET LOCAL ROLE ${RUNTIME_ROLE}`); requireDomain(state.active && !state.failed && status(state.raw) === 'T' && (s as { command?: unknown }).command === 'SET', 'NATIVE_RUNTIME27_NOT_READY', 'Exact active runtime role required'); state.roleSet = true; }
      assertLease(); const r = await state.raw.query(sql), x = r.rows[0];
      requireDomain(state.active && !state.failed && status(state.raw) === 'T' && r.rows.length === 1 && identityOk(x) && x!.read_only === (readonly ? 'on' : 'off') && x!.isolation === (readonly ? 'repeatable read' : 'read committed'), 'NATIVE_RUNTIME27_NOT_READY', 'Runtime target, role and transaction settings required');
      if (observe && typeof x!.locked_catalogue_visible === 'boolean') observe(x!.locked_catalogue_visible);
    } catch (error) { state.failed = true; throw error; } finally { state.busy = false; }
  };
  const runtime27Target: Runtime27CommandCapability = {
    profile: 'EXACT27', contract: 'STANDARD_RUNTIME27_COMMAND_V1',
    async assertReady(client, purpose, observe) {
      requireDomain(['DOCUMENT_COMMAND', 'CATALOGUE_READ', 'INVENTORY_ADMISSION'].includes(purpose), 'NATIVE_RUNTIME27_NOT_READY', 'Original authorized lease required');
      await verifyTx(client, false, purpose === 'CATALOGUE_READ' && observe ? LOCKED_CATALOGUE_SQL : IDENTITY_SQL, observe);
    },
  };
  Object.defineProperty(runtime27Target, RUNTIME_POOL, { value: wrapped });
  const ordinaryRead: OrdinaryDocumentRuntime27Capability = Object.freeze({
    profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1',
    async assertReady(client: object, purpose: 'ORDINARY_DOCUMENT_READ') { requireDomain(purpose === 'ORDINARY_DOCUMENT_READ', 'NATIVE_RUNTIME27_NOT_READY', 'Original authorized read lease required'); await verifyTx(client, true, IDENTITY_SQL); },
  });
  return Object.freeze({ pool: wrapped, runtime27: Object.freeze(runtime27Target), ordinaryRead });
}
const FACTORY_META = Symbol("naijue.ordinary27ProductFactory");
type IssuedFactory = ProductCapacityFactory & { [FACTORY_META]?: { pool: PgSalesPool; runtime: Runtime27CommandCapability } };
function assertOrdinary27ProductDriver(driver: object, factory: ProductCapacityFactory): void {
  const issued = (factory as IssuedFactory)[FACTORY_META];
  requireDomain(issued, "NATIVE_RUNTIME27_NOT_READY", "Actual ordinary product factory required");
  assertMaintenanceDriverPool(driver, issued.pool);
}
async function assertOrdinary27ProductContext(factory: ProductCapacityFactory, context: object): Promise<void> {
  const issued = (factory as IssuedFactory)[FACTORY_META];
  requireDomain(issued, "NATIVE_RUNTIME27_NOT_READY", "Actual ordinary product factory required");
  await issued.runtime.assertReady(maintenanceContextClient(context, issued.pool), "CATALOGUE_READ");
  maintenanceContextClient(context, issued.pool);
}
export function createOrdinary27ProductCapacityFactory(pool: PgSalesPool, runtime: Runtime27CommandCapability): ProductCapacityFactory {
  assertIssuedRuntime27Pool(runtime, pool);
  const contexts = new WeakMap<object, (completion: MaintenanceCompletion) => Promise<void>>();
  const factory: ProductCapacityFactory = context => {
    const client = maintenanceContextClient(context, pool), prior = contexts.get(context); if (prior) return prior;
    let admitted: string | undefined, busy = false, failed = false;
    const ready = async () => { await assertOrdinary27ProductContext(factory, context); };
    const invoke = async (input: MaintenanceCompletion) => {
      requireDomain(!busy && !failed, "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Product admission scope busy or failed"); busy = true;
      try {
        const p = safeStandard27CapacitySnapshot(input) as MaintenanceCompletion; entityId("product", p.targetId);
        requireDomain(p.kind === "PRODUCT" && ["CREATE", "EDIT", "DISABLE", "RESTORE", "DELETE"].includes(p.action) && p.newVersion === (p.oldVersion ?? 0) + 1 && (p.action === "CREATE" ? p.oldVersion === null && p.beforeValues === null : p.oldVersion !== null && p.beforeValues !== null), "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Exact product maintenance completion required");
        const fp = requestHash(p); if (admitted) { requireDomain(admitted === fp, "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Admitted operation cannot change"); await ready(); return; }
        await ready();
        const result = await client.query(`/* ordinary27-product-history */ SELECT count(*)::text AS count, coalesce(sum(octet_length('[' || coalesce(before_values::text,'null') || ',' || coalesce(after_values::text,'null') || ']')),0)::text AS bytes FROM (SELECT before_values,after_values FROM naijue_erp.audit_change WHERE object_type='PRODUCT' AND object_id=$1::uuid LIMIT 1025) history`, [p.targetId]);
        const row = result.rows[0]; requireDomain(result.rows.length === 1 && typeof row?.count === "string" && /^\d+$/.test(row.count) && typeof row.bytes === "string" && /^\d+$/.test(row.bytes), "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Exact bounded audit summary required");
        const count = Number(row.count), bytes = Number(row.bytes); requireDomain(Number.isSafeInteger(count) && Number.isSafeInteger(bytes), "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Audit summary exceeds numeric bounds");
        assertProductEvidencePendingCapacity({ count, bytes }, p.beforeValues, p.afterValues);
        await ready(); admitted = fp;
        bindMaintenanceProductGuard(context, pool, async () => { requireDomain(!failed && !busy, "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Product admission scope failed"); assertMaintenanceProductCompletion(context, pool, fp); await ready(); });
      } catch (error) { failed = true; throw error; } finally { busy = false; }
    };
    contexts.set(context, invoke); return invoke;
  };
  Object.defineProperty(factory, FACTORY_META, { value: { pool, runtime } });
  return factory;
}

export interface PgProductMaintenanceContext {
  readonly client: { query(sql: string, values?: unknown[]): Promise<PgProductQueryResult> };
  readonly evidence: ProductMaintenanceEvidence;
}
export interface PgProductMaintenanceDriver { transaction<T>(work: (context: PgProductMaintenanceContext) => Promise<T>): Promise<T> }
export interface ProductMediaWriteCapability {
  readonly profile: "product-media-write-v22";
  readonly assertVerified: (driver: object) => void;
  readonly assertReady: (context: PgProductMaintenanceContext) => Promise<void>;
  readonly assertPrepared: (context: PgProductMaintenanceContext, completion: Parameters<ProductMaintenanceEvidence["complete"]>[0]) => Promise<void>;
}
export interface ProductImageColorSwapCapability {
  readonly profile: "product-image-color-swap-v4";
  readonly assertVerified: (driver: object) => void;
  readonly assertReady: (context: PgProductMaintenanceContext, completion: Parameters<ProductMaintenanceEvidence["complete"]>[0]) => Promise<void>;
}
export interface ProductDeletionGuard { assertCanDelete(context: PgProductMaintenanceContext, product: ProductAggregate): Promise<void> }
export type ProductCapacityFactory = (context: PgProductMaintenanceContext) => (completion: MaintenanceCompletion) => Promise<void>;
type SharedDriverCompatibility = MaintenancePgUnitOfWork extends PgProductMaintenanceDriver ? true : never;
const sharedDriverCompatible: SharedDriverCompatibility = true; void sharedDriverCompatible;

const uuid = (v: unknown): string => entityId("product", stringValue(v));
function verifyCap<T extends { readonly assertVerified: (d: object) => void }>(driver: object, proof: T | null): T | null {
  if (proof === null) return null;
  if (typeof proof !== "object" || typeof proof.assertVerified !== "function") throw TypeError("Verified capability required");
  const r: unknown = proof.assertVerified(driver);
  if (r !== undefined) { if (r instanceof Promise) void r.catch(() => {}); throw TypeError("Startup proof must be synchronous"); }
  return proof;
}
function imageFingerprint(i: ProductMaintenanceImageMetadata): string {
  const ms = Date.parse(i.createdAt), frac = i.createdAt.match(/\.(\d{1,6})(?:Z|[+-]\d\d:\d\d)$/)?.[1] ?? "";
  requireDomain(Number.isFinite(ms), "INVALID_DATABASE_VALUE", "Actual image creation time required");
  return requestHash({ ...i, createdAt: (BigInt(ms) * 1000n + BigInt(frac.padEnd(6, "0").slice(3))).toString(), byteSize: i.byteSize.toString() });
}
const storedPrice = (v: unknown): string | null => { if (v === null) return null; requireDomain(typeof v === "string" && /^(?:0|[1-9]\d{0,15})\.\d{2}$/.test(v), "INVALID_DATABASE_VALUE", "Invalid stored product price"); return v; };
const storedSeasons = (input: unknown): readonly string[] | null => { try { parseProductSeasonIds(input); } catch { requireDomain(false, "INVALID_DATABASE_VALUE", "Invalid stored season array"); } return input === null ? null : [...(input as string[])]; };
function productRow(r: Record<string, unknown>): ProductStoredRecord {
  const prices = {} as Record<CataloguePriceKey, string | null>; for (const k of CATALOGUE_PRICE_KEYS) prices[k] = storedPrice(r[k]);
  return { id: uuid(r.id), productCode: stringValue(r.product_code), name: stringValue(r.name), categoryId: uuid(r.category_id),
    supplierId: r.supplier_id === null ? null : uuid(r.supplier_id), seasonId: r.season_id === null ? null : uuid(r.season_id), sizeGroupId: uuid(r.size_group_id),
    year: r.year === null ? null : integerValue(r.year), systemItemCode: nullableString(r.system_item_code), thickness: nullableString(r.thickness),
    collarPantsType: nullableString(r.collar_pants_type), defaultBarcodeSchemeId: r.default_barcode_scheme_id === null ? null : uuid(r.default_barcode_scheme_id),
    enabled: booleanValue(r.enabled), version: versionFromSql(r.version), deletedAt: nullableString(r.deleted_at), prices, seasonIds: storedSeasons(r.season_ids) };
}
const skuRow = (r: Record<string, unknown>): ProductSkuRecord => ({ id: uuid(r.id), productId: uuid(r.product_id), skuCode: stringValue(r.sku_code), colorId: uuid(r.color_id), fitId: uuid(r.fit_id), sizeId: uuid(r.size_id), enabled: booleanValue(r.enabled), version: versionFromSql(r.version), createdOperationId: r.created_operation_id === null ? null : uuid(r.created_operation_id) });
function barcodeRow(r: Record<string, unknown>): ProductBarcodeRecord {
  requireDomain(r.barcode_kind === "MAIN" || r.barcode_kind === "CONFIRMED_OLD", "INVALID_DATABASE_VALUE", "Invalid barcode kind");
  return { id: uuid(r.id), barcode: stringValue(r.barcode), skuId: uuid(r.sku_id), kind: r.barcode_kind, schemeId: r.scheme_id === null ? null : uuid(r.scheme_id), enabled: booleanValue(r.enabled) };
}
const ROOT_COLUMNS = ["id", "product_code", "name", "category_id", "supplier_id", "season_id", "size_group_id", "year", "system_item_code", "thickness", "collar_pants_type", "default_barcode_scheme_id", "enabled", "version", "deleted_at", ...CATALOGUE_PRICE_KEYS] as const;
const rootValues = (p: ProductStoredRecord): unknown[] => [p.id, p.productCode, p.name, p.categoryId, p.supplierId, p.seasonId, p.sizeGroupId, p.year, p.systemItemCode, p.thickness, p.collarPantsType, p.defaultBarcodeSchemeId, p.enabled, p.version, p.deletedAt, ...CATALOGUE_PRICE_KEYS.map(k => p.prices[k])];

export class PostgresProductMaintenanceUnitOfWork implements ProductMaintenanceUnitOfWork {
  readonly seasonContract = "product-season-array-v1" as const;
  private readonly capacity: ProductCapacityFactory | undefined;
  private readonly driver: PgProductMaintenanceDriver;
  private readonly imageCapability: ProductMediaWriteCapability | null;
  private readonly swapCapability: ProductImageColorSwapCapability | null;
  constructor(driver: PgProductMaintenanceDriver, options: { readonly ordinary27Capacity?: ProductCapacityFactory; readonly deletionGuard?: ProductDeletionGuard | null; readonly mediaWriteCapability?: ProductMediaWriteCapability | null; readonly imageColorSwapCapability?: ProductImageColorSwapCapability | null }) {
    if (typeof driver?.transaction !== "function" || !options) throw new TypeError("Product maintenance requires D1 driver and options");
    if (options.ordinary27Capacity) assertOrdinary27ProductDriver(driver, options.ordinary27Capacity);
    this.driver = driver; this.capacity = options.ordinary27Capacity;
    this.imageCapability = verifyCap(driver, options.mediaWriteCapability ?? null);
    this.swapCapability = verifyCap(driver, options.imageColorSwapCapability ?? null);
  }
  transaction<T>(work: (tx: ProductMaintenanceTransaction) => Promise<T>): Promise<T> {
    return this.driver.transaction(async context => {
      if (this.capacity) await assertOrdinary27ProductContext(this.capacity, context);
      const tx = new ProductTransaction(context, this.imageCapability, this.swapCapability, this.capacity?.(context));
      try { return await work(tx); } finally { tx.close(); }
    });
  }
}
export async function withProductMaintenanceTransaction<T>(context: PgProductMaintenanceContext, work: (tx: ProductMaintenanceTransaction) => Promise<T>, options: { readonly assertPendingCapacity?: (completion: MaintenanceCompletion) => Promise<void> }): Promise<T> {
  if (typeof context?.client?.query !== "function" || typeof context?.evidence?.assertAllowed !== "function") throw new TypeError("Original borrowed product context required");
  const tx = new ProductTransaction(context, null, null, options.assertPendingCapacity);
  try { return await work(tx); } finally { tx.close(); }
}

class ProductTransaction implements ProductMaintenanceTransaction {
  readonly evidence: ProductMaintenanceEvidence; private active = true; private loadedId: string | undefined; private loadedAggregateHash: string | undefined;
  private ordinaryDeleteRootHash: string | undefined; private ordinaryDeleteSnapshotChanged = false; private ordinaryDeleteStarted = false;
  private imagesReady = false; private loadedImages: readonly ProductMaintenanceImageMetadata[] | undefined; private imagesWritten = false; private imagesPrepared = false; private preparedImagesHash: string | undefined; private swapReady = false;
  private readonly context: PgProductMaintenanceContext; private readonly imageCapability: ProductMediaWriteCapability | null; private readonly swapCapability: ProductImageColorSwapCapability | null; private readonly capacity: ((completion: MaintenanceCompletion) => Promise<void>) | undefined;
  constructor(context: PgProductMaintenanceContext, imageCapability: ProductMediaWriteCapability | null, swapCapability: ProductImageColorSwapCapability | null, capacity?: (completion: MaintenanceCompletion) => Promise<void>) {
    this.context = context; this.evidence = context.evidence; this.imageCapability = imageCapability; this.swapCapability = swapCapability; this.capacity = capacity;
  }
  close(): void { this.active = false; }
  private query(sql: string, values: unknown[] = []) { requireDomain(this.active, "TRANSACTION_CLOSED", "Product transaction is closed"); return this.context.client.query(sql, values); }
  async assertPendingCapacity(completion: MaintenanceCompletion): Promise<void> {
    requireDomain(this.active && this.loadedId === completion.targetId && typeof this.capacity === "function", "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Original locked transaction capacity proof required");
    await this.capacity(completion); requireDomain(this.active, "TRANSACTION_CLOSED", "Product transaction closed");
  }
  async assertImageWriteReady(): Promise<void> {
    requireDomain(this.active && this.imageCapability !== null && typeof this.evidence.prepare === "function", "PRODUCT_MEDIA_NOT_READY", "Verified prepared image-write capability unavailable");
    if (this.imagesReady) return;
    requireDomain(await this.imageCapability.assertReady(this.context) === undefined && this.active, "PRODUCT_MEDIA_NOT_READY", "Same-client image proof failed");
    this.imagesReady = true;
  }
  async assertImagesPrepared(completion: Parameters<ProductMaintenanceEvidence["complete"]>[0]): Promise<void> {
    requireDomain(this.active && this.imagesReady && !this.imagesPrepared && this.imageCapability !== null, "PRODUCT_MEDIA_NOT_READY", "Original image preflight context required");
    requireDomain(await this.imageCapability.assertPrepared(this.context, completion) === undefined && this.active, "PRODUCT_MEDIA_NOT_READY", "Actual prepared image proof failed");
    this.imagesPrepared = true; this.preparedImagesHash = requestHash(completion);
  }
  async assertImageColorSwapReady(completion: Parameters<ProductMaintenanceEvidence["complete"]>[0]): Promise<void> {
    requireDomain(this.active && this.imagesPrepared && !this.swapReady && this.swapCapability !== null && this.preparedImagesHash === requestHash(completion), "PRODUCT_MEDIA_NOT_READY", "Actual prepared context and approved color-swap guard required");
    requireDomain(await this.swapCapability.assertReady(this.context, completion) === undefined && this.active, "PRODUCT_MEDIA_NOT_READY", "Actual color-swap guard proof failed");
    this.swapReady = true;
  }
  async loadImages(productId: string): Promise<readonly ProductMaintenanceImageMetadata[]> {
    requireDomain(this.imagesReady && productId === this.loadedId && this.loadedImages === undefined, "TRANSACTION_SCOPE", "Load images once under the original product lock");
    const rows = (await this.query(`/* product-maintenance:locked-images */ SELECT id,product_id,file_ref,mime,byte_size::text AS byte_size,display_order,version,image_role,color_id,
      to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,created_by_account_id FROM naijue_erp.product_image WHERE product_id=$1::uuid ORDER BY id LIMIT 1001 FOR UPDATE`, [productId])).rows;
    requireDomain(rows.length <= 1000, "PRODUCT_MAINTENANCE_TOO_LARGE", "Actual image edit bound exceeded");
    const images = rows.map(r => {
      const role = r.image_role, colorId = r.color_id === null ? null : uuid(r.color_id), mime = stringValue(r.mime), size = stringValue(r.byte_size), order = integerValue(r.display_order), createdAt = stringValue(r.created_at);
      requireDomain(uuid(r.product_id) === productId && (role === null || ["MAIN", "WHITE_BACKGROUND", "HANG_TAG", "DETAIL", "COLOR"].includes(role as string)) && (role === "COLOR") === (colorId !== null) && ["image/png", "image/jpeg", "image/webp"].includes(mime) && /^[1-9]\d{0,6}$/.test(size) && BigInt(size) <= 8388608n && Number.isFinite(Date.parse(createdAt)), "INVALID_DATABASE_VALUE", "Invalid actual image row");
      return { id: uuid(r.id), productId, fileRef: stringValue(r.file_ref), mime: mime as ProductMaintenanceImageMetadata["mime"], byteSize: BigInt(size), displayOrder: order, version: versionFromSql(r.version), role: role as ProductMaintenanceImageMetadata["role"], colorId, createdAt, createdByAccountId: r.created_by_account_id === null ? null : uuid(r.created_by_account_id) };
    });
    requireDomain(new Set(images.map(i => i.id)).size === images.length, "INVALID_DATABASE_VALUE", "Duplicate actual image identity");
    this.loadedImages = images; return images;
  }
  async writeImages(before: readonly ProductMaintenanceImageMetadata[], after: readonly ProductMaintenanceImageMetadata[]): Promise<void> {
    requireDomain(this.imagesReady && this.imagesPrepared && this.loadedImages !== undefined && !this.imagesWritten, "TRANSACTION_SCOPE", "Verified prepared and locked image snapshot required"); this.imagesWritten = true;
    const expectedFinal = new Map(this.loadedImages.map(i => [i.id, i])), old = new Map(before.map(i => [i.id, i])), following = new Map(after.map(i => [i.id, i]));
    requireDomain(old.size === before.length && following.size === after.length && before.every(i => this.loadedImages!.some(a => a.id === i.id && imageFingerprint(a) === imageFingerprint(i))), "TRANSACTION_SCOPE", "Image before facts differ from locked rows");
    const plan = planProductImageWrites(before, after), reinsert = new Set(plan.reinsertIds);
    requireDomain(reinsert.size === 0 || this.swapReady, "PRODUCT_MEDIA_NOT_READY", "Cycle writes require the actual approved guard");
    try {
      for (const i of before) if (!following.has(i.id) || reinsert.has(i.id)) { const r = await this.query("DELETE FROM naijue_erp.product_image WHERE id=$1::uuid AND product_id=$2::uuid AND version=$3", [i.id, this.loadedId, i.version]); requireDomain(r.rowCount === 1, "VERSION_CONFLICT", "Image removal did not match original version"); }
      for (const i of plan.ordered) {
        const prev = old.get(i.id);
        requireDomain(i.productId === this.loadedId && i.version === (prev?.version ?? 0) + 1 && (!prev || i.createdAt === prev.createdAt && i.createdByAccountId === prev.createdByAccountId), "TRANSACTION_SCOPE", "Image identity/version/provenance changed");
        const values = [i.id, i.productId, i.fileRef, i.mime, i.byteSize.toString(), i.displayOrder, i.createdAt, i.createdByAccountId, i.version, i.role, i.colorId];
        const r = prev && !reinsert.has(i.id) ? await this.query(`UPDATE naijue_erp.product_image SET file_ref=$3,mime=$4,byte_size=$5::bigint,display_order=$6,version=$9,image_role=$10,color_id=$11::uuid WHERE id=$1::uuid AND product_id=$2::uuid AND created_at=$7::timestamptz AND created_by_account_id IS NOT DISTINCT FROM $8::uuid AND version=$12`, [...values, prev.version])
          : await this.query("INSERT INTO naijue_erp.product_image(id,product_id,file_ref,mime,byte_size,display_order,created_at,created_by_account_id,version,image_role,color_id) VALUES($1::uuid,$2::uuid,$3,$4,$5::bigint,$6,$7::timestamptz,$8::uuid,$9,$10,$11::uuid)", values);
        requireDomain(r.rowCount === 1, "VERSION_CONFLICT", "Image write did not match original version");
      }
      for (const i of before) expectedFinal.delete(i.id); for (const i of after) expectedFinal.set(i.id, i);
      this.loadedImages = undefined; const actual = await this.loadImages(this.loadedId!);
      requireDomain(actual.length === expectedFinal.size && actual.every(i => { const e = expectedFinal.get(i.id); return e && imageFingerprint(i) === imageFingerprint(e); }), "INVALID_DATABASE_VALUE", "Actual final image snapshot differs from prepared rows");
    } catch (error) { if ((error as { code?: string }).code === "23505") requireDomain(false, "COLOR_IMAGE_CONFLICT", "Color image already exists"); throw error; }
  }
  async readImageSnapshot(productId: string): Promise<ProductMaintenanceImageSnapshot | null> {
    uuid(productId);
    const rows = (await this.query(`/* product-maintenance:images */ SELECT p.id,p.version,COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.display_order,i.id)
      FROM (SELECT i.id,i.product_id,i.file_ref,i.mime,i.byte_size::text AS byte_size,i.display_order,i.version,i.image_role,i.color_id,
        to_char(i.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,i.created_by_account_id,
        (i.image_role IS DISTINCT FROM 'COLOR' OR EXISTS(SELECT 1 FROM naijue_erp.sku s WHERE s.product_id=p.id AND s.color_id=i.color_id)) AS valid_color
        FROM naijue_erp.product_image i WHERE i.product_id=p.id ORDER BY i.display_order,i.id LIMIT 1001) i),'[]'::jsonb) AS images
      FROM naijue_erp.product p WHERE p.id=$1::uuid AND p.deleted_at IS NULL`, [productId])).rows;
    requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Unique product metadata required"); if (!rows.length) return null;
    const root = rows[0]!; requireDomain(uuid(root.id) === productId && Array.isArray(root.images) && root.images.length <= 1000, "INVALID_DATABASE_VALUE", "Bounded actual image snapshot required");
    const ids = new Set<string>(), colors = new Set<string>();
    const images = root.images.map((input): ProductMaintenanceImageMetadata => {
      const r = input as Record<string, unknown>, id = uuid(r.id), role = r.image_role, colorId = r.color_id === null ? null : uuid(r.color_id), displayOrder = integerValue(r.display_order), mime = stringValue(r.mime), bytes = stringValue(r.byte_size), createdAt = stringValue(r.created_at), fileRef = stringValue(r.file_ref);
      requireDomain(!ids.has(id) && uuid(r.product_id) === productId && fileRef.length > 0 && fileRef.length <= 4096 && (role === null || ["MAIN", "WHITE_BACKGROUND", "HANG_TAG", "DETAIL", "COLOR"].includes(role as string)) && (role === "COLOR" ? colorId !== null && !colors.has(colorId) && r.valid_color === true : colorId === null) && ["image/png", "image/jpeg", "image/webp"].includes(mime) && /^[1-9]\d{0,6}$/.test(bytes) && BigInt(bytes) <= 8388608n, "INVALID_DATABASE_VALUE", "Invalid actual image facts");
      ids.add(id); if (colorId !== null) colors.add(colorId);
      return { id, productId, fileRef, mime: mime as ProductMaintenanceImageMetadata["mime"], byteSize: BigInt(bytes), displayOrder, version: versionFromSql(r.version), role: role as ProductMaintenanceImageMetadata["role"], colorId, createdAt, createdByAccountId: r.created_by_account_id === null ? null : uuid(r.created_by_account_id) };
    });
    return { productId, version: versionFromSql(root.version), images };
  }
  async readReferences(p: ProductStoredRecord): Promise<ProductDetailReferences> {
    requireDomain(p.id === this.loadedId, "TRANSACTION_SCOPE", "Read references for the locked product only");
    const rows = (await this.query(`SELECT su.id AS supplier_id,su.name AS supplier_name,su.enabled AS supplier_enabled,se.id AS season_id,se.name AS season_name,g.id AS size_group_id,g.name AS size_group_name,b.id AS scheme_id,b.name AS scheme_name,b.rule_version,b.status AS scheme_status
      FROM naijue_erp.product p LEFT JOIN naijue_erp.supplier su ON su.id=p.supplier_id LEFT JOIN naijue_erp.season se ON se.id=p.season_id JOIN naijue_erp.size_group g ON g.id=p.size_group_id LEFT JOIN naijue_erp.barcode_scheme b ON b.id=p.default_barcode_scheme_id WHERE p.id=$1::uuid`, [p.id])).rows;
    requireDomain(rows.length === 1, "INVALID_DATABASE_VALUE", "Product references are unavailable"); const r = rows[0]!;
    const path = (await this.query(`WITH RECURSIVE category_path AS (SELECT c.id,c.parent_id,c.name,ARRAY[c.id] AS trail,false AS cyclic,0 AS depth FROM naijue_erp.product_category c WHERE c.id=$1::uuid UNION ALL SELECT c.id,c.parent_id,c.name,p.trail||c.id,c.id=ANY(p.trail),p.depth+1 FROM category_path p JOIN naijue_erp.product_category c ON c.id=p.parent_id WHERE NOT p.cyclic AND p.depth<4999) SELECT id,parent_id,name,cyclic FROM category_path ORDER BY depth DESC`, [p.categoryId])).rows;
    requireDomain(path.length > 0 && path.length <= 5000 && path[0]!.parent_id === null && path.every(c => c.cyclic === false), "PRODUCT_REFERENCE_UNAVAILABLE", "Category path is invalid");
    const schemeId = nullableString(r.scheme_id);
    requireDomain(schemeId === null || r.scheme_status === "CURRENT" || r.scheme_status === "HISTORICAL", "INVALID_DATABASE_VALUE", "Invalid descriptive scheme status");
    const seasons = (await this.query("SELECT id,name FROM naijue_erp.season WHERE id=ANY($1::uuid[]) ORDER BY display_order,id", [p.seasonIds])).rows.map(s => ({ id: uuid(s.id), name: stringValue(s.name) }));
    requireDomain(seasons.length === (p.seasonIds?.length ?? 0), "INVALID_DATABASE_VALUE", "Incomplete actual season references");
    return { seasons, categoryPath: path.map(c => ({ id: uuid(c.id), name: stringValue(c.name) })), sizeGroup: { id: uuid(r.size_group_id), name: stringValue(r.size_group_name) },
      supplier: r.supplier_id === null ? null : { id: uuid(r.supplier_id), name: stringValue(r.supplier_name), enabled: booleanValue(r.supplier_enabled) },
      season: r.season_id === null ? null : { id: uuid(r.season_id), name: stringValue(r.season_name) },
      defaultBarcodeScheme: schemeId === null ? null : { id: uuid(schemeId), name: stringValue(r.scheme_name), ruleVersion: stringValue(r.rule_version), status: r.scheme_status as "CURRENT" | "HISTORICAL" } };
  }
  async readCandidates(input: ProductMaintenanceCandidateQuery): Promise<ProductMaintenanceCandidatePage> {
    const q = parseProductMaintenanceCandidates(input);
    const simple = (table: string, where: string, code = "NULL::text", parent = "NULL::text", version = "NULL::integer") => ({ from: `naijue_erp.${table} m`, where, id: "m.id::text", name: "m.name", code, parent, version });
    const textList = (from: string, id = "m.value", name = "m.value", code = "NULL::text") => ({ from, where: "true", id, name, code, parent: "NULL::text", version: "NULL::integer" });
    const definitions = {
      categories: simple("product_category", "m.deleted_at IS NULL", "NULL::text", "m.parent_id::text", "m.version"),
      suppliers: simple("supplier", "m.enabled", "m.code", "NULL::text", "m.version"), seasons: simple("season", "true", "m.code"), "size-groups": simple("size_group", "true", "m.code"),
      colors: simple("color", "m.enabled AND m.deleted_at IS NULL", "m.code", "NULL::text", "m.version"), fits: simple("fit", "m.enabled AND m.deleted_at IS NULL", "m.code", "NULL::text", "m.version"),
      "barcode-schemes": simple("barcode_scheme", `(m.status = 'CURRENT' OR m.id = '${BARCODE_SCHEMES.y2023}'::uuid)`),
      years: textList(`(SELECT year::text AS value FROM (SELECT generate_series(2015,EXTRACT(YEAR FROM CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::integer + 1) AS year UNION SELECT year FROM naijue_erp.product WHERE deleted_at IS NULL AND year IS NOT NULL) years) m`),
      thicknesses: textList(`(SELECT value FROM (VALUES ('薄款'), ('常规'), ('厚款') UNION SELECT DISTINCT thickness::text FROM naijue_erp.product WHERE deleted_at IS NULL AND thickness IS NOT NULL) t(value)) m`),
      "collar-pants-types": textList(`(SELECT id, name, code FROM (VALUES ('01','圆领','01'),('02','中领','02'),('03','高领','03'),('15','西装领','15'),('16','翻领','16'),('17','立领','17'),('18','立翻领','18'),('19','棒球领','19'),('20','带帽','20'),('21','交叉领','21'),('22','正常裤脚','22'),('23','裤脚偏小','23'),('24','裤脚偏大','24'),('26','大版裤','26'),('27','小脚裤','27') UNION SELECT DISTINCT collar_pants_type::text, collar_pants_type::text, NULL::text FROM naijue_erp.product WHERE deleted_at IS NULL AND collar_pants_type IS NOT NULL AND collar_pants_type NOT IN ('01','02','03','15','16','17','18','19','20','21','22','23','24','26','27')) s(id, name, code)) m`, "m.id", "m.name", "m.code"),
    };
    const d = definitions[q.kind], order = q.kind === "years" ? 'name::integer DESC,id COLLATE "C"' : 'name COLLATE "C",id COLLATE "C"';
    const rows = (await this.query(`WITH matched AS (SELECT ${d.id} AS id,${d.name} AS name,${d.code} AS code,${d.parent} AS parent_id,${d.version} AS version FROM ${d.from} WHERE ${d.where} AND (strpos(lower(${d.name}),lower($1::text))>0 OR strpos(lower(COALESCE(${d.code},'')),lower($1::text))>0)), page AS (SELECT * FROM matched ORDER BY ${order} LIMIT $2 OFFSET $3) SELECT (SELECT count(*)::text FROM matched) AS total,COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY ${order}) FROM page),'[]'::jsonb) AS items`, [q.search, q.pageSize, (q.page - 1) * q.pageSize])).rows;
    requireDomain(rows.length === 1 && typeof rows[0]!.total === "string" && /^(?:0|[1-9]\d*)$/.test(rows[0]!.total) && Array.isArray(rows[0]!.items), "INVALID_DATABASE_VALUE", "Invalid maintenance candidate page");
    const total = Number(rows[0]!.total), raw = rows[0]!.items as unknown[], seen = new Set<string>();
    const items = raw.map((value): ProductMaintenanceCandidate => {
      const r = value as Record<string, unknown>, id = stringValue(r.id), name = stringValue(r.name);
      requireDomain(id.length > 0 && name.length > 0 && !seen.has(id), "INVALID_DATABASE_VALUE", "Invalid duplicate/empty candidate identity"); seen.add(id);
      if (!["years", "thicknesses", "collar-pants-types"].includes(q.kind)) uuid(id);
      return { id, name, code: nullableString(r.code), parentId: r.parent_id === null ? null : uuid(r.parent_id), version: r.version === null ? null : versionFromSql(r.version) };
    });
    return { kind: q.kind, page: q.page, pageSize: q.pageSize, total, items };
  }
  async load(id: string): Promise<ProductAggregate | undefined> {
    entityId("product", id); requireDomain(this.loadedId === undefined, "TRANSACTION_SCOPE", "Load one product aggregate per command"); this.loadedId = id;
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`naijue:product:${id}`]);
    const rows = (await this.query(`SELECT ${[...ROOT_COLUMNS, "season_ids"].map(k => CATALOGUE_PRICE_KEYS.includes(k as CataloguePriceKey) ? `${k}::text AS ${k}` : k === "deleted_at" ? `to_char(deleted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS deleted_at` : k).join(", ")} FROM naijue_erp.product WHERE id=$1::uuid FOR UPDATE`, [id])).rows;
    requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Product identity is not unique"); if (!rows[0]) return undefined;
    const p = productRow(rows[0]); requireDomain(p.id === id, "INVALID_DATABASE_VALUE", "Mismatched product");
    const s = (await this.query(`SELECT id, product_id, sku_code, color_id, fit_id, size_id, enabled, version, created_operation_id FROM naijue_erp.sku WHERE product_id=$1::uuid ORDER BY id LIMIT $2 FOR UPDATE`, [id, PRODUCT_MAINTENANCE_MAX_SKUS + 1])).rows;
    requireDomain(s.length <= PRODUCT_MAINTENANCE_MAX_SKUS, "PRODUCT_MAINTENANCE_TOO_LARGE", "SKU edit bound exceeded");
    const skus = s.map(skuRow), skuIds = skus.map(r => r.id);
    const b = skuIds.length ? (await this.query(`SELECT bc.id,bc.barcode,bc.sku_id,bc.barcode_kind,bc.scheme_id,bc.enabled FROM naijue_erp.sku_barcode bc WHERE bc.sku_id=ANY($1::uuid[]) ORDER BY bc.id LIMIT $2 FOR UPDATE OF bc`, [skuIds, PRODUCT_MAINTENANCE_MAX_BARCODES + 1])).rows : [];
    requireDomain(b.length <= PRODUCT_MAINTENANCE_MAX_BARCODES, "PRODUCT_MAINTENANCE_TOO_LARGE", "Barcode edit bound exceeded");
    const barcodes = b.map(barcodeRow), ids = new Set(skuIds);
    requireDomain(ids.size === skus.length && skus.every(r => r.productId === id) && barcodes.every(r => ids.has(r.skuId)), "INVALID_DATABASE_VALUE", "Invalid aggregate child identity");
    const aggregate = { product: p, skus, barcodes }; this.loadedAggregateHash = requestHash(aggregate); return aggregate;
  }
  async readBarcodeGenerationReferences(productId: string, schemeId: string, skus: readonly ProductSkuRecord[]) {
    requireDomain(productId === this.loadedId && skus.length > 0 && skus.length <= PRODUCT_MAINTENANCE_MAX_SKUS && skus.every(s => s.productId === productId), "TRANSACTION_SCOPE", "Barcode codes require the original product context");
    const rows = (await this.query("/* product-barcode:scheme */ SELECT id,status,code_length FROM naijue_erp.barcode_scheme WHERE id=$1::uuid FOR SHARE", [schemeId])).rows;
    requireDomain(rows.length === 1 && rows[0]!.id === schemeId, "PRODUCT_REFERENCE_UNAVAILABLE", "Actual barcode scheme unavailable");
    const codes = async (table: "color" | "fit" | "size", ids: readonly string[]) => {
      const selected = [...new Set(ids)].sort();
      const rs = (await this.query(`/* product-barcode:codes */ SELECT id,code FROM naijue_erp.${table} WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE`, [selected])).rows;
      requireDomain(rs.length === selected.length && new Set(rs.map(r => uuid(r.id))).size === selected.length, "PRODUCT_REFERENCE_UNAVAILABLE", "Complete original SKU encoding references required");
      return rs.map(row => ({ id: uuid(row.id), code: nullableString(row.code) }));
    };
    return { scheme: { id: uuid(rows[0]!.id), status: stringValue(rows[0]!.status), codeLength: rows[0]!.code_length === null ? null : integerValue(rows[0]!.code_length) },
      colors: await codes("color", skus.map(s => s.colorId)), fits: await codes("fit", skus.map(s => s.fitId)), sizes: await codes("size", skus.map(s => s.sizeId)) };
  }
  async readDefaultHistoricalFit(): Promise<string | null> {
    requireDomain(this.active && this.loadedId !== undefined, "TRANSACTION_SCOPE", "Read default fit in the original product transaction");
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["naijue:catalogue-maintenance"]);
    const rows = (await this.query(`/* product-barcode:default-fit */ SELECT id,code FROM naijue_erp.fit WHERE code COLLATE "C" IN ('A','5') AND enabled=true AND deleted_at IS NULL ORDER BY id LIMIT 2 FOR SHARE`)).rows;
    requireDomain(this.active && rows.length <= 2, "INVALID_DATABASE_VALUE", "Invalid default fit result");
    return rows.length === 1 ? uuid(rows[0]!.id) : null;
  }
  async readExistingBarcodeValues(values: readonly string[]): Promise<readonly string[]> {
    requireDomain(this.active && this.loadedId !== undefined && Array.isArray(values) && values.length <= PRODUCT_MAINTENANCE_MAX_SKUS && values.every(v => typeof v === "string" && v.length > 0), "INVALID_PRODUCT_MAINTENANCE", "Exact barcode strings required");
    const selected = [...new Set(values)]; if (selected.length === 0) return [];
    const result = await this.query('/* product-barcode:existing-values */ SELECT barcode FROM naijue_erp.sku_barcode WHERE barcode = ANY($1::text[]) ORDER BY barcode COLLATE "C"', [selected]);
    requireDomain(this.active, "TRANSACTION_CLOSED", "Product transaction closed");
    return result.rows.map(row => stringValue(row.barcode));
  }
  async readSkuSelectionSizes(productId: string, sizeGroupId: string, selection: ProductSkuSelection): Promise<readonly string[]> {
    requireDomain(productId === this.loadedId, "TRANSACTION_SCOPE", "Selection must use the original locked product");
    const group = (await this.query("/* product-selection:group */ SELECT id FROM naijue_erp.size_group WHERE id=$1::uuid FOR SHARE", [sizeGroupId])).rows;
    requireDomain(group.length === 1 && group[0]!.id === sizeGroupId, "PRODUCT_REFERENCE_UNAVAILABLE", "Actual product size group unavailable");
    for (const [table, ids] of [["color", selection.colorIds], ["fit", selection.fitIds]] as const) {
      const rows = (await this.query(`/* product-selection:references */ SELECT id,enabled,deleted_at IS NULL AS retained FROM naijue_erp.${table} WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE`, [[...ids]])).rows;
      requireDomain(rows.length === ids.length && rows.every(r => ids.includes(uuid(r.id)) && r.enabled === true && r.retained === true), "PRODUCT_REFERENCE_UNAVAILABLE", "Selected color and fit must be enabled and retained");
    }
    const rows = (await this.query(`/* product-selection:members */ SELECT m.size_id FROM naijue_erp.size_group_member m JOIN naijue_erp.size z ON z.id=m.size_id WHERE m.size_group_id=$1::uuid ORDER BY m.size_id LIMIT $2 FOR SHARE OF m,z`, [sizeGroupId, PRODUCT_MAINTENANCE_MAX_SKUS + 1])).rows;
    requireDomain(rows.length > 0 && rows.length <= PRODUCT_MAINTENANCE_MAX_SKUS, "PRODUCT_SPEC_REQUIRED", "Complete bounded group required");
    const sizes = rows.map(r => uuid(r.size_id)); requireDomain(new Set(sizes).size === sizes.length, "PRODUCT_SPEC_REQUIRED", "Complete nonempty group required");
    return sizes;
  }
  async validateReferences(previous: ProductAggregate | undefined, next: ProductAggregate): Promise<void> {
    const p = next.product; requireDomain(p.id === this.loadedId, "TRANSACTION_SCOPE", "Reference check must match locked product");
    requireDomain((await this.query("SELECT id FROM naijue_erp.product_category WHERE id=$1::uuid AND deleted_at IS NULL FOR SHARE", [p.categoryId])).rows.length === 1, "PRODUCT_REFERENCE_UNAVAILABLE", "Product category is unavailable");
    if (p.supplierId !== null) {
      const rows = (await this.query("SELECT id,enabled FROM naijue_erp.supplier WHERE id=$1::uuid FOR SHARE", [p.supplierId])).rows;
      requireDomain(rows.length === 1 && (previous?.product.supplierId === p.supplierId || rows[0]!.enabled === true), "PRODUCT_REFERENCE_UNAVAILABLE", "New supplier selection must be enabled");
    }
    requireDomain((await this.query("SELECT id FROM naijue_erp.size_group WHERE id=$1::uuid FOR SHARE", [p.sizeGroupId])).rows.length === 1, "PRODUCT_REFERENCE_UNAVAILABLE", "Product size group is unavailable");
    if (p.seasonId !== null) requireDomain((await this.query("SELECT id FROM naijue_erp.season WHERE id=$1::uuid FOR SHARE", [p.seasonId])).rows.length === 1, "PRODUCT_REFERENCE_UNAVAILABLE", "Season is unavailable");
    requireDomain(Object.hasOwn(p, "seasonIds"), "INVALID_DATABASE_VALUE", "Actual season array required");
    const selected = storedSeasons(p.seasonIds);
    if (selected?.length) {
      const rows = (await this.query("SELECT id FROM naijue_erp.season WHERE id=ANY($1::uuid[]) ORDER BY id FOR KEY SHARE", [[...selected].sort()])).rows;
      requireDomain(rows.length === selected.length, "PRODUCT_REFERENCE_UNAVAILABLE", "Selected season is unavailable");
    }
    const schemes = [...new Set([p.defaultBarcodeSchemeId, ...next.barcodes.map(b => b.schemeId)].filter((v): v is string => v !== null))];
    if (schemes.length) requireDomain((await this.query("SELECT id FROM naijue_erp.barcode_scheme WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE", [schemes])).rows.length === schemes.length, "PRODUCT_REFERENCE_UNAVAILABLE", "Explicit barcode scheme is unavailable");
    const sizes = [...new Set(next.skus.map(s => s.sizeId))];
    if (sizes.length) requireDomain((await this.query("SELECT size_id FROM naijue_erp.size_group_member WHERE size_group_id=$1::uuid AND size_id=ANY($2::uuid[]) ORDER BY size_id FOR SHARE", [p.sizeGroupId, sizes])).rows.length === sizes.length, "PRODUCT_SIZE_GROUP_MISMATCH", "SKU size is outside product size group");
    const oldIds = new Set(previous?.skus.map(s => s.id) ?? []);
    for (const [table, key] of [["color", "colorId"], ["fit", "fitId"]] as const) {
      const ids = [...new Set(next.skus.map(s => s[key]))]; if (!ids.length) continue;
      const rows = (await this.query(`SELECT id,enabled,deleted_at IS NULL AS retained FROM naijue_erp.${table} WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE`, [ids])).rows;
      const byId = new Map(rows.map(r => [uuid(r.id), r]));
      requireDomain(byId.size === ids.length && next.skus.every(s => { const r = byId.get(s[key]); return r?.retained === true && (oldIds.has(s.id) || r.enabled === true); }), "PRODUCT_REFERENCE_UNAVAILABLE", "New SKU requires valid enabled color/fit");
    }
  }
  async assertCanDelete(previous: ProductAggregate): Promise<void> {
    this.ordinaryDeleteRootHash = undefined;
    requireDomain(this.active && !this.ordinaryDeleteSnapshotChanged && previous.product.id === this.loadedId && this.loadedAggregateHash === requestHash(previous), "TRANSACTION_SCOPE", "Original locked aggregate required");
    if (previous.skus.length > 0) {
      requireDomain(previous.skus.every(s => s.createdOperationId !== null), "PRODUCT_DELETE_NOT_READY", "Existing SKU stock and reference completeness cannot be inferred");
      requireDomain(previous.barcodes.length === 0, "PRODUCT_IN_USE", "Product has retained barcode bindings");
      const rows = (await this.query(`SELECT EXISTS(SELECT 1 FROM naijue_erp.sku s WHERE s.product_id=$1::uuid AND (s.created_operation_id IS NULL OR EXISTS(SELECT 1 FROM naijue_erp.import_record ir WHERE ir.target_type='SKU' AND ir.target_id=s.id))) AS cutoff_sku, EXISTS(SELECT 1 FROM naijue_erp.sku s WHERE s.product_id=$1::uuid AND (EXISTS(SELECT 1 FROM naijue_erp.sku_barcode sb WHERE sb.sku_id=s.id) OR EXISTS(SELECT 1 FROM naijue_erp.sales_line l WHERE l.sku_id=s.id) OR EXISTS(SELECT 1 FROM naijue_erp.transfer_line l WHERE l.sku_id=s.id) OR EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger il WHERE il.sku_id=s.id) OR EXISTS(SELECT 1 FROM naijue_erp.inventory_balance b WHERE b.sku_id=s.id AND b.quantity<>0))) AS referenced`, [previous.product.id])).rows;
      requireDomain(rows.length === 1 && rows[0]!.cutoff_sku === false, "PRODUCT_DELETE_NOT_READY", "Existing SKU stock and reference completeness cannot be inferred");
      requireDomain(rows[0]!.referenced === false, "PRODUCT_IN_USE", "Product has retained business references");
    }
    this.ordinaryDeleteRootHash = requestHash(previous.product);
  }
  async putProduct(next: ProductStoredRecord, previous: ProductStoredRecord | undefined): Promise<void> {
    if (next.deletedAt !== null) requireDomain(this.active && previous !== undefined && previous.deletedAt === null && this.ordinaryDeleteRootHash !== undefined && this.ordinaryDeleteRootHash === requestHash(previous), "PRODUCT_DELETE_NOT_READY", "Successful original deletion check required before soft deletion");
    requireDomain(!this.imagesReady || this.imagesPrepared, "PRODUCT_MEDIA_NOT_READY", "Actual same-client prepared image proof required before root mutation");
    requireDomain(next.id === this.loadedId && next.version === (previous?.version ?? 0) + 1, "TRANSACTION_SCOPE", "Write one locked product version");
    this.ordinaryDeleteRootHash = undefined; this.ordinaryDeleteSnapshotChanged = true;
    if (next.deletedAt !== null) this.ordinaryDeleteStarted = true;
    requireDomain(Object.hasOwn(next, "seasonIds") && (!previous || next.seasonId === previous.seasonId) && (previous !== undefined || next.seasonId === null), "INVALID_DATABASE_VALUE", "Array contract preserves legacy season provenance");
    storedSeasons(next.seasonIds);
    let columns: readonly string[] = [...ROOT_COLUMNS, "season_ids"], parameters = [...rootValues(next), next.seasonIds];
    if (previous) { const index = columns.indexOf("season_id"); columns = columns.filter((_, i) => i !== index); parameters = parameters.filter((_, i) => i !== index); }
    try {
      const written = previous ? await this.query(`UPDATE naijue_erp.product SET ${columns.slice(1).map((k, i) => `${k}=$${i + 2}`).join(",")} WHERE id=$1::uuid AND version=$${parameters.length + 1}`, [...parameters, previous.version])
        : await this.query(`INSERT INTO naijue_erp.product(${columns.join(",")}) VALUES(${parameters.map((_, i) => `$${i + 1}`).join(",")})`, parameters);
      requireDomain(written.rowCount === 1, "VERSION_CONFLICT", "Product write did not match exact version");
    } catch (error) { if ((error as { code?: string }).code === "23505") requireDomain(false, "PRODUCT_CODE_CONFLICT", "Product code already exists"); throw error; }
  }
  async putSku(next: ProductSkuRecord, previous: ProductSkuRecord | undefined): Promise<void> {
    requireDomain(!this.ordinaryDeleteStarted, "PRODUCT_DELETED", "Cannot write SKUs after product deletion starts");
    this.ordinaryDeleteRootHash = undefined; this.ordinaryDeleteSnapshotChanged = true;
    requireDomain(next.productId === this.loadedId, "TRANSACTION_SCOPE", "SKU belongs to locked product");
    const parameters = [next.id, next.productId, next.skuCode, next.colorId, next.fitId, next.sizeId, next.enabled, next.version, next.createdOperationId];
    try {
      const written = previous ? await this.query(`UPDATE naijue_erp.sku SET enabled=$7,version=$8 WHERE id=$1::uuid AND product_id=$2::uuid AND sku_code=$3 AND color_id=$4::uuid AND fit_id=$5::uuid AND size_id=$6::uuid AND created_operation_id IS NOT DISTINCT FROM $9::uuid AND version=$10`, [...parameters, previous.version])
        : await this.query("INSERT INTO naijue_erp.sku(id,product_id,sku_code,color_id,fit_id,size_id,enabled,version,created_operation_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", parameters);
      requireDomain(written.rowCount === 1, "VERSION_CONFLICT", "SKU write did not match exact version");
    } catch (error) { if ((error as { code?: string }).code === "23505") requireDomain(false, "PRODUCT_SPEC_CONFLICT", "SKU coordinate/code already exists"); throw error; }
  }
  async putBarcode(next: ProductBarcodeRecord, previous: ProductBarcodeRecord | undefined): Promise<void> {
    const parameters = [next.id, next.barcode, next.skuId, next.kind, next.schemeId, next.enabled];
    try {
      const written = previous ? await this.query(`UPDATE naijue_erp.sku_barcode SET enabled=$6 WHERE id=$1::uuid AND barcode=$2 AND sku_id=$3::uuid AND barcode_kind=$4 AND scheme_id IS NOT DISTINCT FROM $5::uuid AND enabled=$7`, [...parameters, previous.enabled])
        : await this.query("INSERT INTO naijue_erp.sku_barcode(id,barcode,sku_id,barcode_kind,scheme_id,enabled) VALUES($1,$2,$3,$4,$5,$6)", parameters);
      requireDomain(written.rowCount === 1, "VERSION_CONFLICT", "Barcode write did not match retained binding");
    } catch (error) { if ((error as { code?: string }).code === "23505") requireDomain(false, "BARCODE_CONFLICT", "Raw barcode/main binding already exists"); throw error; }
  }
}
