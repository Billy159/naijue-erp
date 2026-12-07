import { maintenanceActions, maintenanceKinds, maintenanceReadIntents, type MaintenanceCompletion, type MaintenanceEvidenceSession, type MaintenanceKind, type MaintenanceReceipt, type MaintenanceResult } from "../../../packages/application/src/shared-primitives.ts";
import type { ActorContext } from "../../../packages/application/src/sales-service.ts";
import { entityId } from "../../../packages/domain/src/index.ts";
import { requireDomain } from "../../../packages/domain/src/index.ts";
import { requestHash } from "../../../packages/application/src/shared-primitives.ts";
import { canonicalValuesEqual } from "../../../packages/application/src/shared-primitives.ts";
import { checkedCategoryOrderEvidence, checkedCategoryOrderResult } from "../../../packages/application/src/catalogue-maintenance-service.ts";
import type { CategoryOrderResult } from "../../../packages/application/src/catalogue-maintenance-service.ts";
import type { DocumentSpecificationSaveScope } from "../../../packages/application/src/shared-primitives.ts";
import { checkedRuntime27CommandCapability, runCommandTransaction, type PgClient, type PgPool, type PgQueryResult, type Runtime27CommandCapability } from "./pg-core.ts";

export interface MaintenancePgContext { readonly client: { query(sql: string, values?: unknown[]): Promise<PgQueryResult> }; readonly evidence: MaintenanceEvidenceSession }
export interface MaintenancePgUnitOfWork { transaction<T>(work: (context: MaintenancePgContext) => Promise<T>): Promise<T> }
export interface DocumentAppendEvidence { readonly purpose: 'DOCUMENT_SKU_APPEND_V1' }
type Query = MaintenancePgContext["client"]["query"];
type Identity = { readonly accountId: string; readonly hallId: string | null; readonly role: "ADMIN" | "WAREHOUSE" | "SALESPERSON" };
interface DocumentAppendScope { readonly parent: DocumentSpecificationSaveScope; readonly productId: string; readonly operationId: string; readonly requestKey: string; readonly expectedVersion: number; readonly skuFacts: readonly Record<string, string | number | boolean>[] }

const ownedDrivers = new WeakMap<object, PgPool>();
const ownedContexts = new WeakMap<object, { pool: PgPool; client: PgClient; evidence: Evidence; assertActive: () => void; categoryOrderGuard?: () => Promise<void>; productGuard?: () => Promise<void> }>();
const documentAppends = new WeakMap<object, { client: PgClient; completion: MaintenanceCompletion; parent: DocumentSpecificationSaveScope; active: () => void }>();

export function readDocumentAppendEvidence(token: DocumentAppendEvidence, client: PgClient): Readonly<{ completion: MaintenanceCompletion; parent: DocumentSpecificationSaveScope }> {
  const actual = documentAppends.get(token); requireDomain(actual?.client === client, 'TRANSACTION_SCOPE', 'Original same-client document append proof required');
  actual.active(); return { completion: structuredClone(actual.completion), parent: structuredClone(actual.parent) };
}
export const assertMaintenanceDriverPool = (driver: object, pool: PgPool): void => requireDomain(ownedDrivers.get(driver) === pool, "NATIVE_RUNTIME26_NOT_READY", "Actual maintenance driver must own verified pool");
export function maintenanceContextClient(context: object, pool: PgPool): PgClient {
  const owned = ownedContexts.get(context); requireDomain(owned !== undefined && owned.pool === pool, "NATIVE_RUNTIME26_NOT_READY", "Original active maintenance context required");
  owned.assertActive(); return owned.client;
}
export function bindMaintenanceCategoryOrderGuard(context: object, pool: PgPool, guard: () => Promise<void>): void {
  maintenanceContextClient(context, pool); const owned = ownedContexts.get(context)!; owned.categoryOrderGuard ??= guard; owned.evidence.enableCategoryOrder();
}
export function bindMaintenanceProductGuard(context: object, pool: PgPool, guard: () => Promise<void>): void {
  maintenanceContextClient(context, pool); const owned = ownedContexts.get(context)!; requireDomain(!owned.productGuard, "TRANSACTION_SCOPE", "One original product guard required"); owned.productGuard = guard;
}
export const assertMaintenanceProductCompletion = (context: object, pool: PgPool, fp: string): void => { maintenanceContextClient(context, pool); ownedContexts.get(context)!.evidence.assertProductCompletion(fp); };
export const assertMaintenanceProductImagesPrepared = (context: object, pool: PgPool, completion: MaintenanceCompletion): void => { maintenanceContextClient(context, pool); ownedContexts.get(context)!.evidence.assertProductImagesPrepared(completion); };

const uuid = (v: string): string => entityId("product", v);
const kind = (v: MaintenanceKind): void => requireDomain(maintenanceKinds.includes(v), "FORBIDDEN", "Unknown maintenance family");
const key = (v: string): string => { requireDomain(typeof v === "string" && v.length > 0 && v.length <= 200 && !/[\x00-\x1f\x7f]/.test(v), "INVALID_REQUEST_KEY", "Bounded request key required"); return v; };
const posInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 2147483647;
const categoryOrder = (k: MaintenanceKind, action: string): boolean => k === "CATEGORY" && (action === "REORDER" || action === "UNDO_REORDER");

function checkedResult(value: unknown, expectedKind: MaintenanceKind, action: string): MaintenanceResult {
  if (categoryOrder(expectedKind, action)) {
    const r = checkedCategoryOrderResult(value);
    requireDomain((action === "REORDER") === (r.order.undoOfOperationId === null), "INVALID_DATABASE_VALUE", "Category order receipt mismatch"); return r;
  }
  const r = value as Record<string, unknown>;
  requireDomain(value !== null && typeof value === "object" && !Array.isArray(value) && typeof r.operationId === "string" && r.kind === expectedKind && typeof r.targetId === "string" && posInt(r.version), "INVALID_DATABASE_VALUE", "Invalid maintenance receipt");
  return { operationId: uuid(r.operationId), kind: expectedKind, targetId: uuid(r.targetId), version: r.version };
}
function categoryOrderResult(value: MaintenanceCompletion): CategoryOrderResult {
  const beforeRoot = value.beforeValues, afterRoot = value.afterValues;
  const exactRoot = (root: unknown): boolean => root !== null && typeof root === "object" && !Array.isArray(root) && Object.keys(root).length === 3 && ["version", "display_order", "category_order"].every(k => Object.hasOwn(root, k));
  requireDomain(exactRoot(beforeRoot) && exactRoot(afterRoot), "INVALID_MAINTENANCE_EVIDENCE", "Exact category anchor evidence required");
  const before = checkedCategoryOrderEvidence(beforeRoot!.category_order), after = checkedCategoryOrderEvidence(afterRoot.category_order);
  requireDomain(before.parent_id === after.parent_id && before.moved_id === after.moved_id && before.undo_of_operation_id === after.undo_of_operation_id && before.rows.length === after.rows.length
    && before.rows.every((r, i) => r.id === after.rows[i]!.id && after.rows[i]!.version === r.version + (r.display_order === after.rows[i]!.display_order ? 0 : 1))
    && (value.action === "REORDER" ? after.undo_of_operation_id === null : after.undo_of_operation_id !== null && after.undo_of_operation_id !== value.operationId), "INVALID_MAINTENANCE_EVIDENCE", "Category order versions/identities invalid");
  const changed = after.rows.filter((r, i) => r.display_order !== before.rows[i]!.display_order), idx = before.rows.findIndex(r => r.id === value.targetId), old = before.rows[idx], next = after.rows[idx];
  requireDomain(changed.length > 0 && old && next && changed.some(r => r.id === value.targetId) && old.version === value.oldVersion && next.version === value.newVersion && old.display_order === beforeRoot!.display_order && next.display_order === afterRoot.display_order && (value.action !== "REORDER" || changed[0]!.id === value.targetId), "INVALID_MAINTENANCE_EVIDENCE", "Category order anchor invalid");
  const byOrder = (a: { id: string; display_order: number }, b: { id: string; display_order: number }) => a.display_order - b.display_order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ordered = [...after.rows].sort(byOrder);
  if (value.action === "REORDER") {
    const orig = [...before.rows].sort(byOrder).map(r => r.id), fin = ordered.map(r => r.id);
    requireDomain(ordered.every((r, i) => r.display_order === i) && !canonicalValuesEqual(orig, fin) && canonicalValuesEqual(orig.filter(i => i !== before.moved_id), fin.filter(i => i !== after.moved_id)), "INVALID_MAINTENANCE_EVIDENCE", "Invalid contiguous reorder");
  }
  return checkedCategoryOrderResult({ operationId: value.operationId, kind: "CATEGORY", targetId: value.targetId, version: value.newVersion, order: { parentId: after.parent_id, undoOfOperationId: after.undo_of_operation_id, members: ordered.map(r => ({ id: r.id, version: r.version, displayOrder: r.display_order })) } });
}
function boundedEvidence(value: unknown): void {
  const serialized = JSON.stringify(value);
  requireDomain(serialized !== undefined && Buffer.byteLength(serialized, "utf8") <= 16 * 1024 * 1024, "INVALID_MAINTENANCE_EVIDENCE", "Bounded evidence required");
  let entries = 0;
  const visit = (node: unknown, depth: number): void => {
    requireDomain(depth <= 16 && ++entries <= 500_000, "INVALID_MAINTENANCE_EVIDENCE", "Evidence exceeds limit");
    if (node === null || typeof node === "string" || typeof node === "boolean") return;
    if (typeof node === "number") { requireDomain(Number.isSafeInteger(node), "INVALID_MAINTENANCE_EVIDENCE", "Safe integer required"); return; }
    requireDomain(typeof node === "object", "INVALID_MAINTENANCE_EVIDENCE", "JSON data required");
    if (Array.isArray(node)) { for (const c of node) visit(c, depth + 1); return; }
    for (const [n, c] of Object.entries(node)) { requireDomain(!/^(?:password|password_hash|passwordHash|currentPassword|newPassword|token|token_hash|tokenHash|cookie|authorization|secret)$/i.test(n), "INVALID_MAINTENANCE_EVIDENCE", "Credentials forbidden in audit"); visit(c, depth + 1); }
  };
  visit(value, 0);
}

class Evidence implements MaintenanceEvidenceSession {
  private actor: string | undefined; private receipt: { key: string; kind: MaintenanceKind } | undefined;
  private identity: Identity | undefined; private readonly allowed = new Set<string>();
  private completed = false; private administratorLock = false; private preparationAttempted = false;
  private preparedFingerprint: string | undefined; private completion: MaintenanceCompletion | undefined; private categoryOrderReady = false;
  private readonly query: Query; private readonly assertActive: () => void; private readonly document: DocumentAppendScope | undefined;
  constructor(query: Query, assertActive: () => void, document?: DocumentAppendScope) { this.query = query; this.assertActive = assertActive; this.document = document; }
  enableCategoryOrder(): void { this.assertActive(); this.categoryOrderReady = true; }
  assertProductCompletion(fp: string): void { this.assertActive(); requireDomain(this.completed && this.completion?.kind === "PRODUCT" && requestHash(this.completion) === fp, "PRODUCT_EVIDENCE_CAPACITY_NOT_READY", "Admitted product completion required"); }
  hasCategoryOrderCompletion(): boolean { return this.completion !== undefined && categoryOrder(this.completion.kind, this.completion.action); }
  documentCompletion(): MaintenanceCompletion { this.assertActive(); requireDomain(this.document && this.completed && this.completion, 'TRANSACTION_SCOPE', 'Document append must complete'); return structuredClone(this.completion); }
  private bind(actor: string): void { uuid(actor); requireDomain(this.actor === undefined || this.actor === actor, "TRANSACTION_SCOPE", "One actor per maintenance transaction"); this.actor = actor; }
  private async prepareIdentity(family: MaintenanceKind): Promise<void> {
    kind(family); if (family !== "STAFF" && family !== "ACCOUNT" && family !== "HALL") return;
    requireDomain(this.identity === undefined || this.administratorLock, "TRANSACTION_SCOPE", "Admin lock must precede identity lock");
    if (!this.administratorLock) { await this.query("/* maintenance:administrator-lock */ SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["naijue:maintenance:available-admin:v1"]); this.administratorLock = true; }
  }
  private async current(actor: string, lockRows = true): Promise<Identity> {
    this.assertActive(); this.bind(actor); if (this.identity) return this.identity;
    const rows = (await this.query(`/* maintenance:identity */ SELECT a.id AS account_id,a.login_enabled,s.id AS staff_id,s.role,s.employment_status,s.hall_id FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id=a.staff_id WHERE a.id=$1::uuid${lockRows ? " FOR SHARE OF a,s" : ""}`, [actor])).rows;
    const row = rows[0];
    requireDomain(rows.length === 1 && row!.account_id === actor && typeof row!.staff_id === "string" && row!.login_enabled === true && row!.employment_status === "在职" && (row!.role === "ADMIN" || row!.role === "WAREHOUSE" || row!.role === "SALESPERSON"), "FORBIDDEN", "Current maintenance identity unavailable");
    uuid(row!.staff_id);
    const hallId = row!.hall_id === null ? null : typeof row!.hall_id === "string" ? uuid(row!.hall_id) : undefined;
    requireDomain(hallId !== undefined && (row!.role !== "SALESPERSON" || hallId !== null), "FORBIDDEN", "Current maintenance hall unavailable");
    if (hallId !== null) {
      const halls = (await this.query(`/* maintenance:hall */ SELECT id,enabled FROM naijue_erp.hall WHERE id=$1::uuid${lockRows ? " FOR SHARE" : ""}`, [hallId])).rows;
      requireDomain(halls.length === 1 && halls[0]!.id === hallId && halls[0]!.enabled === true, "FORBIDDEN", "Current maintenance hall unavailable");
    }
    return this.identity = { accountId: actor, hallId, role: row!.role };
  }
  private role(identity: Identity, family: MaintenanceKind): void {
    if (this.document) { const a = this.document.parent.actor; requireDomain(family === 'PRODUCT' && identity.accountId === a.accountId && identity.hallId === a.hallId, 'FORBIDDEN', 'Delegated append actor mismatch'); return; }
    kind(family); requireDomain(identity.role === "ADMIN" || (identity.role === "WAREHOUSE" && family !== "STAFF" && family !== "ACCOUNT"), "FORBIDDEN", "Current role cannot maintain this family");
  }
  async assertAllowed(actor: ActorContext, family: MaintenanceKind, action: string): Promise<void> {
    this.assertActive(); kind(family); const write = maintenanceActions[family].includes(action);
    if (write) await this.prepareIdentity(family);
    const identity = await this.current(actor.accountId, write); this.role(identity, family);
    if (this.document) requireDomain(action === 'EDIT', 'FORBIDDEN', 'Document delegation authorizes EDIT only');
    requireDomain(identity.hallId === actor.hallId && (write || maintenanceReadIntents.some(i => i === action)), "FORBIDDEN", "Maintenance scope/action unavailable");
    if (write) this.allowed.add(`${family}:${action}`);
  }
  async getReceipt(actorAccountId: string, requestKey: string, family: MaintenanceKind): Promise<MaintenanceReceipt | undefined> {
    this.assertActive(); kind(family); const originalKey = key(requestKey); this.bind(actorAccountId);
    if (this.document) requireDomain(originalKey === this.document.requestKey && family === 'PRODUCT', 'TRANSACTION_SCOPE', 'Exact internal append key required');
    requireDomain(this.receipt === undefined || (this.receipt.key === originalKey && this.receipt.kind === family), "TRANSACTION_SCOPE", "One actor/key/family per transaction");
    this.receipt = { key: originalKey, kind: family }; await this.prepareIdentity(family);
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:receipt:${JSON.stringify([actorAccountId, originalKey])}`]);
    const identity = await this.current(actorAccountId); this.role(identity, family);
    const rows = (await this.query(`/* maintenance:receipt */ SELECT id,request_hash,action,target_type,target_id,result_data,to_char(completed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at FROM naijue_erp.operation_receipt WHERE actor_account_id=$1::uuid AND request_key=$2`, [actorAccountId, originalKey])).rows;
    requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Duplicate receipt"); if (!rows.length) return undefined;
    const row = rows[0]!; requireDomain(row.target_type === family, "IDEMPOTENCY_CONFLICT", "Key belongs to another family");
    requireDomain(typeof row.action === "string" && maintenanceActions[family].includes(row.action), "INVALID_DATABASE_VALUE", "Invalid maintenance action");
    const result = checkedResult(row.result_data, family, row.action);
    requireDomain(row.id === result.operationId && row.target_id === result.targetId && typeof row.request_hash === "string" && /^[0-9a-f]{64}$/.test(row.request_hash) && typeof row.completed_at === "string", "INVALID_DATABASE_VALUE", "Incoherent receipt");
    return { result, requestHash: row.request_hash, action: row.action, completedAt: row.completed_at };
  }
  private checkedCompletion(input: MaintenanceCompletion): { value: MaintenanceCompletion; result: MaintenanceResult } {
    this.assertActive(); const value = structuredClone(input); kind(value.kind); this.bind(value.actorAccountId);
    requireDomain(!this.completed && this.receipt?.key === value.requestKey && this.receipt.kind === value.kind && this.allowed.has(`${value.kind}:${value.action}`) && maintenanceActions[value.kind].includes(value.action), "TRANSACTION_SCOPE", "Completion requires locked authorized command");
    requireDomain(/^[0-9a-f]{64}$/.test(value.requestHash) && (value.oldVersion === null || posInt(value.oldVersion)) && value.newVersion === (value.oldVersion ?? 0) + 1 && typeof value.completedAt === "string" && !Number.isNaN(Date.parse(value.completedAt)) && value.afterValues?.version === value.newVersion && (value.oldVersion === null ? value.beforeValues === null : value.beforeValues?.version === value.oldVersion), "INVALID_MAINTENANCE_EVIDENCE", "Invalid version or completion time");
    boundedEvidence(value.beforeValues); boundedEvidence(value.afterValues);
    requireDomain(!categoryOrder(value.kind, value.action) || this.categoryOrderReady, "CATALOGUE_ORDER_NOT_READY", "Verified category context required");
    const result: MaintenanceResult = categoryOrder(value.kind, value.action) ? categoryOrderResult(value) : checkedResult({ operationId: value.operationId, kind: value.kind, targetId: value.targetId, version: value.newVersion }, value.kind, value.action);
    if (this.document) {
      const d = this.document, barcodes = value.afterValues.barcodes, hasBarcodes = Object.hasOwn(value.afterValues, 'barcodes');
      if (hasBarcodes) {
        requireDomain(Array.isArray(barcodes) && barcodes.length > 0 && barcodes.length <= d.skuFacts.length, 'TRANSACTION_SCOPE', 'Invalid document SKU barcodes');
        const usedSkus = new Set<string>(), usedIds = new Set<string>(), usedCodes = new Set<string>();
        for (const raw of barcodes) {
          const b = raw as Record<string, unknown>;
          requireDomain(b && typeof b === 'object' && Object.keys(b).sort().join(',') === 'barcode,barcode_kind,enabled,id,scheme_id,sku_id' && typeof b.id === 'string' && typeof b.sku_id === 'string' && typeof b.scheme_id === 'string' && typeof b.barcode === 'string' && b.barcode.length > 0 && b.barcode.length <= 512 && b.barcode_kind === 'MAIN' && b.enabled === true && d.skuFacts.some(s => s.id === b.sku_id) && !usedSkus.has(b.sku_id) && !usedIds.has(b.id) && !usedCodes.has(b.barcode), 'TRANSACTION_SCOPE', 'Invalid MAIN barcode binding');
          uuid(b.id); uuid(b.sku_id); uuid(b.scheme_id); usedSkus.add(b.sku_id); usedIds.add(b.id); usedCodes.add(b.barcode);
        }
      }
      requireDomain(value.kind === 'PRODUCT' && value.action === 'EDIT' && value.targetId === d.productId && value.operationId === d.operationId && value.actorAccountId === d.parent.actor.accountId && value.requestKey === d.requestKey && value.completedAt === d.parent.completedAt && value.oldVersion === d.expectedVersion && value.newVersion === d.expectedVersion + 1 && canonicalValuesEqual(value.beforeValues, { version: d.expectedVersion, skus: [], ...(hasBarcodes ? { barcodes: [] } : {}) }) && canonicalValuesEqual(value.afterValues, { version: d.expectedVersion + 1, skus: d.skuFacts, ...(hasBarcodes ? { barcodes } : {}) }), 'TRANSACTION_SCOPE', 'Document append cannot mutate retained facts');
    }
    return { value, result };
  }
  async prepare(input: MaintenanceCompletion): Promise<void> {
    const { value } = this.checkedCompletion(input); requireDomain(!this.preparationAttempted, "TRANSACTION_SCOPE", "Prepare audit once"); this.preparationAttempted = true;
    const audit = await this.query(`/* maintenance:audit */ INSERT INTO naijue_erp.audit_change (id,operation_id,actor_account_id,object_type,object_id,action,old_version,new_version,before_values,after_values,occurred_at) VALUES($1::uuid,$1::uuid,$2::uuid,$3,$4::uuid,$5,$6,$7,$8::jsonb,$9::jsonb,$10::timestamptz)`,
      [value.operationId, value.actorAccountId, value.kind, value.targetId, value.action, value.oldVersion, value.newVersion, value.beforeValues === null ? null : JSON.stringify(value.beforeValues), JSON.stringify(value.afterValues), value.completedAt]);
    requireDomain(audit.rowCount === 1, "INVALID_DATABASE_VALUE", "Audit insert required"); this.preparedFingerprint = requestHash(value);
  }
  async complete(input: MaintenanceCompletion): Promise<MaintenanceResult> {
    const { value, result } = this.checkedCompletion(input);
    requireDomain(!categoryOrder(value.kind, value.action) || this.preparationAttempted, "TRANSACTION_SCOPE", "Prepare category audit first");
    if (!this.preparationAttempted) await this.prepare(value);
    requireDomain(this.preparedFingerprint === requestHash(value), "INVALID_MAINTENANCE_EVIDENCE", "Completion changed prepared audit");
    const rows = (await this.query(`/* maintenance:complete */ INSERT INTO naijue_erp.operation_receipt (id,actor_account_id,request_key,request_hash,action,target_type,target_id,status,result_data,completed_at) VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7::uuid,'COMMITTED',$8::jsonb,$9::timestamptz) RETURNING result_data`,
      [value.operationId, value.actorAccountId, value.requestKey, value.requestHash, value.action, value.kind, value.targetId, JSON.stringify(result), value.completedAt])).rows;
    requireDomain(rows.length === 1, "INVALID_DATABASE_VALUE", "Receipt insert required");
    const persisted = checkedResult(rows[0]!.result_data, value.kind, value.action);
    requireDomain(JSON.stringify(persisted) === JSON.stringify(result), "INVALID_DATABASE_VALUE", "Receipt mismatch");
    this.completed = true; this.completion = structuredClone(value); return persisted;
  }
  assertProductImagesPrepared(input: MaintenanceCompletion): void {
    const { value } = this.checkedCompletion(input);
    requireDomain(value.kind === "PRODUCT" && this.preparedFingerprint === requestHash(value), "PRODUCT_MEDIA_NOT_READY", "PRODUCT audit must be prepared");
    const before = value.beforeValues?.images, after = value.afterValues.images;
    requireDomain((before === undefined && after === undefined) || (Array.isArray(after) && (value.beforeValues === null ? before === undefined : Array.isArray(before))), "PRODUCT_MEDIA_NOT_READY", "Image sets must be in prepared audit");
  }
}

export async function withDocumentSpecificationMaintenanceContext<T>(input: { readonly pool: PgPool; readonly client: PgClient; readonly runtime: Runtime27CommandCapability; readonly assertBound: () => void; readonly append: DocumentAppendScope }, work: (context: MaintenancePgContext) => Promise<T>): Promise<Readonly<{ value: T; proof: DocumentAppendEvidence }>> {
  const append = structuredClone(input.append); input.assertBound();
  uuid(append.productId); uuid(append.operationId); uuid(append.parent.documentId); uuid(append.parent.operationId); key(append.requestKey);
  requireDomain(append.operationId !== append.parent.operationId && append.requestKey === `doc-spec:${append.parent.operationId}:${append.productId}` && posInt(append.expectedVersion) && append.skuFacts.length > 0, "TRANSACTION_SCOPE", "Exact document append scope required");
  const checkRuntime = async () => { await input.runtime.assertReady(input.client, "DOCUMENT_COMMAND"); await input.runtime.assertReady(input.client, "CATALOGUE_READ"); input.assertBound(); };
  await checkRuntime(); let open = true;
  const active = () => { requireDomain(open, 'TRANSACTION_CLOSED', 'Borrowed append context closed'); input.assertBound(); };
  const query: Query = async (sql, values = []) => { active(); const r = await input.client.query(sql, values); active(); return r; };
  const evidence = new Evidence(query, active, append), context = { client: { query }, evidence };
  ownedContexts.set(context, { pool: input.pool, client: input.client, evidence, assertActive: active });
  try {
    const value = await work(context), completion = evidence.documentCompletion(); await checkRuntime();
    const proof: DocumentAppendEvidence = { purpose: 'DOCUMENT_SKU_APPEND_V1' };
    documentAppends.set(proof, { client: input.client, completion, parent: append.parent, active: input.assertBound });
    return { value, proof };
  } finally { open = false; ownedContexts.delete(context); }
}

export class PostgresMaintenanceCommandUnitOfWork implements MaintenancePgUnitOfWork {
  private readonly pool: PgPool; private readonly runtime27: Runtime27CommandCapability | undefined;
  constructor(pool: PgPool, runtime27?: Runtime27CommandCapability) {
    if (typeof pool?.connect !== "function") throw new TypeError("Explicit shared PostgreSQL pool required");
    this.pool = pool; this.runtime27 = runtime27 === undefined ? undefined : checkedRuntime27CommandCapability(runtime27); ownedDrivers.set(this, pool);
  }
  async transaction<T>(work: (context: MaintenancePgContext) => Promise<T>): Promise<T> {
    let active = true, ctx: MaintenancePgContext | undefined;
    const assertActive = () => requireDomain(active, "TRANSACTION_CLOSED", "Maintenance context closed");
    return runCommandTransaction(this.pool, this.runtime27, async client => {
      const query: Query = (sql, values = []) => { assertActive(); return client.query(sql, values); };
      const evidence = new Evidence(query, assertActive), context = ctx = { client: { query }, evidence };
      ownedContexts.set(context, { pool: this.pool, client, evidence, assertActive });
      const result = await work(context);
      if (this.runtime27) await this.runtime27.assertReady(client, "DOCUMENT_COMMAND");
      if (evidence.hasCategoryOrderCompletion()) { const g = ownedContexts.get(context)?.categoryOrderGuard; requireDomain(g, "CATALOGUE_ORDER_NOT_READY", "Category precommit guard required"); await g(); assertActive(); }
      const pg = ownedContexts.get(context)?.productGuard; if (pg) { await pg(); assertActive(); }
      active = false; return result;
    }, { onError: () => { active = false; }, onFinally: () => { active = false; if (ctx) ownedContexts.delete(ctx); }, errorLabel: "Maintenance" });
  }
}
