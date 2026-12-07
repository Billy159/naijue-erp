import { runRepeatableReadSnapshot, booleanValue, integerValue, nullableString, stringValue, versionFromSql, checkedOrdinaryDocumentListOptions, type OrdinaryDocumentRuntime27Capability, type PgClient, type PgPool, type PgQuery, type PgQueryResult } from './pg-core.ts';
import { acquireReadClient, awaitRead, checkedActor, maintenanceKinds, type MaintenanceKind } from '../../../packages/application/src/shared-primitives.ts';
import type { ActorContext } from '../../../packages/application/src/sales-service.ts';
import { checkedInventoryActor, checkedInventoryScope, type InventoryQueryAuthorization, type InventoryReadScope } from '../../../packages/application/src/inventory-services.ts';
import { activeSalesRead, type SalesQueryAuthorization } from '../../../packages/application/src/sales-query-service.ts';
import { activeProductRead, parseProductImageQuery, parseProductQuery, type ProductQueryAuthorization, type ProductManagementQueryAuthorization, type ProductDetailsQueryAuthorization } from '../../../packages/application/src/product-read-services.ts';
import { activeStoreSettingsRead, checkedStoreSettingsActor, checkedStoreSettingsGrant, checkedStoreSettingsIntent, storeSettingsId, CATALOGUE_SETTINGS_MAX_CATEGORIES, activeCatalogueSettingsRead, catalogueSettingsId, checkedCatalogueSettingsActor, checkedCatalogueSettingsGrant, checkedCatalogueSettingsIntent, activeDictionaryRead, checkedDictionaryActor, checkedDictionaryGrant, checkedDictionaryIntent, dictionaryId, activePartyRead, checkedPartyReadRecord, checkedPartyReadScope, SETTINGS_AUDIT_FIELDS, activeSettingsAudit, parseSettingsAuditQuery, settingsAuditModulesFor, type StoreSettingsReadAuthorization, type CatalogueSettingsReadAuthorization, type DictionaryReadAuthorization, type PartyReadAuthorization, type StoreSettingsDetail, type StoreSettingsEntry, type StoreSettingsKind, type StoreSettingsPage, type StoreSettingsReadGrant, type StoreSettingsReader, type StoreSettingsScopedRead, type CatalogueSettingsByIdQuery, type CatalogueSettingsCategory, type CatalogueSettingsEntry, type CatalogueSettingsKind, type CatalogueSettingsPage, type CatalogueSettingsReader, type CatalogueSettingsScopedRead, type CatalogueSettingsTree, type DictionaryBarcodeScheme, type DictionaryKind, type DictionaryPage, type DictionaryReader, type DictionaryScopedRead, type DictionarySeason, type DictionarySize, type DictionarySizeGroup, type PartyPage, type PartyReadReader, type PartyRecord, type PartyScopedRead, type SettingsAuditModule, type SettingsAuditQuery, type SettingsAuditRawPage, type SettingsAuditReader } from '../../../packages/application/src/settings-read-services.ts';
import { DomainError, requireDomain, entityId, type EntityId } from '../../../packages/domain/src/index.ts';
import type { MaintenancePgUnitOfWork } from './maintenance-command-unit-of-work.ts';

export type PgReadAuthorizationResult = PgQueryResult;
export type PgReadAuthorizationClient = PgClient;
export type PgReadAuthorizationPool = PgPool;
export interface SourceConfirmedPostgresReadAuthorization { readonly inventory: InventoryQueryAuthorization; readonly sales: SalesQueryAuthorization; readonly products: ProductQueryAuthorization }
export interface SourceConfirmedApplicationReadAuthorization { readonly settings: StoreSettingsReadAuthorization; readonly productManagement: ProductManagementQueryAuthorization; readonly catalogueSettings: CatalogueSettingsReadAuthorization; readonly dictionary: DictionaryReadAuthorization; readonly party: PartyReadAuthorization; readonly productDetails: ProductDetailsQueryAuthorization }
export const NATIVE_READ_MAX_AUTHORIZED_WAREHOUSES = 1000;
type Role = "ADMIN" | "WAREHOUSE" | "SALESPERSON";
export interface CurrentIdentity { readonly role: Role; readonly hallId: EntityId<"hall"> | null }

function denied(): never { throw new DomainError("FORBIDDEN", "Current account is not authorized for business reads"); }
const activeInventoryRead = (s: AbortSignal): void => { if (s.aborted) throw new DomainError("INVENTORY_READ_ABORTED", "Inventory read no longer active"); };
const nativeId = <K extends "account" | "staff" | "hall" | "warehouse">(kind: K, value: unknown): EntityId<K> => { if (typeof value !== "string") denied(); try { return entityId(kind, value); } catch { return denied(); } };

export async function readActiveAccountIdentity(query: PgQuery, actor: ActorContext, tag = "read-authorization:identity"): Promise<CurrentIdentity> {
  const rows = (await query(`/* ${tag} */ SELECT a.id AS account_id, a.staff_id, a.login_enabled, s.role, s.employment_status, s.hall_id, h.id AS native_hall_id, h.enabled AS hall_enabled FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id LEFT JOIN naijue_erp.hall h ON h.id = s.hall_id WHERE a.id = $1::uuid LIMIT 2`, [actor.accountId])).rows;
  if (rows.length !== 1) denied(); const row = rows[0]!;
  if (nativeId("account", row.account_id) !== actor.accountId || row.login_enabled !== true || row.employment_status !== "在职" || (row.role !== "ADMIN" && row.role !== "WAREHOUSE" && row.role !== "SALESPERSON")) denied();
  nativeId("staff", row.staff_id);
  const hallId = row.hall_id === null ? null : nativeId("hall", row.hall_id);
  if (hallId !== actor.hallId || (row.role === "SALESPERSON" && hallId === null) || (hallId === null && (row.native_hall_id !== null || row.hall_enabled !== null)) || (hallId !== null && (nativeId("hall", row.native_hall_id) !== hallId || row.hall_enabled !== true))) denied();
  return { role: row.role, hallId };
}
export async function sourceConfirmedReadIdentityOn(client: Pick<PgReadAuthorizationClient, "query">, actor: ActorContext, signal: AbortSignal): Promise<CurrentIdentity> {
  if (signal.aborted) denied();
  const identity = await readActiveAccountIdentity((sql, values) => client.query(sql, values), checkedInventoryActor(actor));
  if (signal.aborted || ("role" in actor && actor.role !== identity.role)) denied();
  return identity;
}
async function allInventoryWarehouses(query: PgQuery): Promise<InventoryReadScope> {
  const rows = (await query(`/* read-authorization:warehouses */ SELECT w.id, w.hall_id, w.name, h.id AS native_hall_id FROM naijue_erp.warehouse w LEFT JOIN naijue_erp.hall h ON h.id = w.hall_id ORDER BY w.name COLLATE "C", w.id LIMIT $1`, [NATIVE_READ_MAX_AUTHORIZED_WAREHOUSES + 1])).rows;
  requireDomain(rows.length <= NATIVE_READ_MAX_AUTHORIZED_WAREHOUSES, "INVENTORY_READ_TOO_LARGE", "Authorized warehouse scope exceeds read bound");
  const warehouses = rows.map(row => { const id = nativeId("warehouse", row.id), hallId = nativeId("hall", row.hall_id); if (nativeId("hall", row.native_hall_id) !== hallId || typeof row.name !== "string" || !row.name.trim()) denied(); return { id, hallId, label: row.name }; });
  return checkedInventoryScope({ hallIds: [...new Set(warehouses.map(r => r.hallId))], warehouses });
}

export function createSourceConfirmedPostgresReadAuthorization(pool: PgReadAuthorizationPool): SourceConfirmedPostgresReadAuthorization {
  if (typeof pool?.connect !== "function") throw new TypeError("Native read authorization requires PostgreSQL pool");
  const snapshot = <T>(actor: ActorContext, signal: AbortSignal, active: (s: AbortSignal) => void, work: (id: CurrentIdentity, q: PgQuery) => Promise<T>) =>
    runRepeatableReadSnapshot(pool, { assertActive: () => active(signal), label: "Native read authorization", checkAfterQuery: true }, async q => work(await readActiveAccountIdentity(q, actor), q));
  return {
    inventory: { async authorize(actor, intent, signal) { const trusted = checkedInventoryActor(actor); if (intent?.kind !== "inventory" && intent?.kind !== "candidates") throw new TypeError("Unsupported inventory read intent"); return snapshot(trusted, signal, activeInventoryRead, async (id, q) => { const scope = await allInventoryWarehouses(q); return id.role === "SALESPERSON" ? { ...scope, hideSupplier: true as const } : scope; }); } },
    sales: { async authorize(actor, intent, signal) { const trusted = checkedInventoryActor(actor); if (!["list", "detail", "history"].includes(intent?.kind)) throw new TypeError("Unsupported sales read intent"); return snapshot(trusted, signal, activeSalesRead, async id => id.role !== "SALESPERSON" ? { kind: "all" as const } : id.hallId ? { kind: "restricted" as const, clauses: [{ hallId: id.hallId }] } : denied()); } },
    products: { async authorize(actor, intent, signal) { const trusted = checkedInventoryActor(actor); if (!["basics", "specifications", "images", "image"].includes(intent?.kind)) throw new TypeError("Unsupported product read intent"); const target = intent.kind === "image" ? parseProductImageQuery(intent.parameters) : parseProductQuery(intent.parameters); return snapshot(trusted, signal, activeProductRead, async id => ({ productId: target.productId, ...(intent.kind === "basics" && id.role === "SALESPERSON" ? { hideSupplier: true as const, hideYear: true as const } : {}) })); } },
  };
}

export function createSourceConfirmedApplicationReadAuthorization(pool: PgReadAuthorizationPool): SourceConfirmedApplicationReadAuthorization {
  if (typeof pool?.connect !== "function") throw new TypeError("Shared native read pool required");
  const allowed = (c: unknown): void => requireDomain(c, "FORBIDDEN", "Current native read authority unavailable");
  async function current(actor: ActorContext, signal: AbortSignal): Promise<Role> {
    allowed(!signal.aborted); entityId("account", actor.accountId); if (actor.hallId !== null) entityId("hall", actor.hallId);
    const cancelled = () => new Error("Read authority check cancelled"), client = await acquireReadClient(pool, signal, cancelled);
    let released = false; const release = (err?: Error) => { if (!released) { released = true; client.release(err); } };
    try {
      allowed(!signal.aborted);
      const id = await readActiveAccountIdentity((s, v) => awaitRead(client.query(s, v), signal, cancelled, () => release(cancelled())), actor, "application-read:identity");
      allowed(!signal.aborted && (!("role" in actor) || actor.role === id.role)); return id.role;
    } finally { release(); }
  }
  return {
    settings: { async authorize(a, i, s) { allowed((i.kind === "stores" || i.kind === "warehouses") && (i.operation === "list" || i.operation === "detail") && await current(a, s) !== "SALESPERSON"); return { kind: i.kind, operation: i.operation, scope: { kind: "ALL" }, references: "REFERENCES", targetId: i.operation === "detail" ? i.parameters.id : null }; } },
    productManagement: { async authorize(a, i, s) { allowed(i.kind === "list" || i.kind === "candidates"); const role = await current(a, s); return { kind: "all", totalStock: "all-warehouses", ...(role === "SALESPERSON" ? { hideSupplier: true as const, hideYear: true as const } : {}) }; } },
    catalogueSettings: { async authorize(a, i, s) { allowed(i.kind === "categories" ? i.operation === "tree" : (i.kind === "colors" || i.kind === "fits") && i.operation === "list"); await current(a, s); return i.kind === "categories" ? { kind: "categories", operation: "tree", productCounts: "ALL" } : { kind: i.kind, operation: "list" }; } },
    dictionary: { async authorize(a, i, s) { allowed((i.kind === "size-groups" || i.kind === "seasons" || i.kind === "barcode-schemes") && (i.operation === "list" || (i.kind === "barcode-schemes" && i.operation === "detail"))); await current(a, s); return { kind: i.kind, targetId: i.operation === "detail" ? i.parameters.schemeId : null }; } },
    party: { async authorize(a, i, s) { allowed((i.kind === "CUSTOMER" || i.kind === "SUPPLIER") && ["LIST", "DETAIL", "CANDIDATES"].includes(i.operation)); const role = await current(a, s); allowed(role !== "SALESPERSON" || (i.kind === "CUSTOMER" && i.operation === "CANDIDATES")); return { kind: i.kind, operation: i.operation, targetId: i.operation === "DETAIL" ? i.id : null }; } },
    productDetails: { async authorize(a, i, s) { allowed(["prices", "barcodes", "stock"].includes(i.kind)); const role = await current(a, s); return { kind: i.kind, productId: entityId("product", i.parameters.productId), ...(i.kind === "prices" && role === "SALESPERSON" ? { hideConfidentialPrices: true as const } : {}) }; } },
  };
}
export type PgStoreSettingsResult = PgQueryResult;
export type PgStoreSettingsClient = PgClient;
export type PgStoreSettingsPool = PgPool;
type StoreQuery = (sql: string, values?: unknown[]) => Promise<PgStoreSettingsResult>;
const storeNativeId = (v: unknown): string => { try { return storeSettingsId(v); } catch { throw new DomainError('INVALID_DATABASE_VALUE', 'Invalid native store identity'); } };
const storeTotal = (rows: readonly Record<string, unknown>[]): number => { requireDomain(rows.length === 1, 'INVALID_DATABASE_VALUE', 'Missing native store total'); const v = stringValue(rows[0]!.total); requireDomain(/^(0|[1-9]\d*)$/.test(v) && Number.isSafeInteger(Number(v)), 'INVALID_DATABASE_VALUE', 'Invalid native store total'); return Number(v); };
function entry(row: Record<string, unknown>, kind: StoreSettingsKind): StoreSettingsEntry {
  const base = { id: storeNativeId(row.id), name: stringValue(row.name), enabled: booleanValue(row.enabled), version: integerValue(row.version), createdAt: null, updatedAt: null } as const;
  const ref = (id: unknown, name: unknown) => id === null ? null : { id: storeNativeId(id), name: nullableString(name) };
  return kind === 'stores' ? { ...base, kind: 'stores', defaultCustomer: ref(row.default_customer_id, row.default_customer_name), defaultWarehouse: ref(row.default_sales_warehouse_id, row.default_warehouse_name) }
    : { ...base, kind: 'warehouses', hall: { id: storeNativeId(row.hall_id), name: nullableString(row.hall_name) }, stockFacts: null };
}

export class PostgresStoreSettingsReadReader implements StoreSettingsReader {
  private readonly pool: PgStoreSettingsPool;
  constructor(pool: PgStoreSettingsPool) { if (typeof pool?.connect !== 'function') throw new TypeError('Store settings reader requires an explicit PostgreSQL pool'); this.pool = pool; }
  private validate(read: StoreSettingsScopedRead, operation: 'list' | 'detail') {
    const intent = checkedStoreSettingsIntent(read.intent); checkedStoreSettingsActor(read.actor);
    const grant = checkedStoreSettingsGrant(read.grant, intent); activeStoreSettingsRead(read.signal);
    requireDomain(intent.operation === operation, 'STORE_SETTINGS_FORBIDDEN', 'Unsupported store settings reader operation or scope');
    return { intent, grant };
  }
  private snapshot<T>(signal: AbortSignal, work: (query: StoreQuery) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => activeStoreSettingsRead(signal), label: 'Store settings' }, work);
  }
  private sql(kind: StoreSettingsKind, grant: StoreSettingsReadGrant) {
    const names = grant.references === 'REFERENCES';
    return kind === 'stores'
      ? { from: 'naijue_erp.hall n', scope: 'n.id', select: `n.id, n.name, n.enabled, n.version, n.default_customer_id, n.default_sales_warehouse_id, ${names ? 'c.name' : 'NULL::text'} AS default_customer_name, ${names ? 'w.name' : 'NULL::text'} AS default_warehouse_name`, joins: names ? ' LEFT JOIN naijue_erp.customer c ON c.id = n.default_customer_id LEFT JOIN naijue_erp.warehouse w ON w.id = n.default_sales_warehouse_id' : '' }
      : { from: 'naijue_erp.warehouse n', scope: 'n.hall_id', select: `n.id, n.name, n.enabled, n.version, n.hall_id, ${names ? 'h.name' : 'NULL::text'} AS hall_name`, joins: names ? ' LEFT JOIN naijue_erp.hall h ON h.id = n.hall_id' : '' };
  }
  private scopeValues = (grant: StoreSettingsReadGrant): unknown[] => [grant.scope.kind === 'ALL', grant.scope.kind === 'HALL_IDS' ? [...grant.scope.hallIds] : []];
  async readList(read: StoreSettingsScopedRead): Promise<StoreSettingsPage> {
    const { intent, grant } = this.validate(read, 'list'); if (intent.operation !== 'list') throw new Error('Expected store list'); const p = intent.parameters;
    return this.snapshot(read.signal, async query => {
      const s = this.sql(intent.kind, grant);
      const pred = `($1::boolean OR ${s.scope} = ANY($2::uuid[])) AND ($3::text = 'all' OR n.enabled = ($3::text = 'normal')) AND strpos(lower(n.name), lower($4::text)) > 0${intent.kind === 'warehouses' ? ' AND ($5::uuid IS NULL OR n.hall_id = $5::uuid)' : ''}`;
      const values = [...this.scopeValues(grant), p.status, p.search, ...(intent.kind === 'warehouses' ? [p.hallId] : [])];
      const n = storeTotal((await query(`SELECT count(*)::text AS total FROM ${s.from} WHERE ${pred}`, values)).rows);
      const rows = (await query(`SELECT ${s.select} FROM ${s.from}${s.joins} WHERE ${pred} ORDER BY n.name COLLATE "C", n.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, p.pageSize, (p.page - 1) * p.pageSize])).rows;
      requireDomain(rows.length <= p.pageSize, 'INVALID_DATABASE_VALUE', 'Store settings page exceeded requested bound');
      return { page: p.page, pageSize: p.pageSize, total: n, items: rows.map(row => entry(row, intent.kind)) };
    });
  }
  async readDetail(read: StoreSettingsScopedRead): Promise<StoreSettingsDetail> {
    const { intent, grant } = this.validate(read, 'detail'); if (intent.operation !== 'detail') throw new Error('Expected store detail');
    return this.snapshot(read.signal, async query => {
      const s = this.sql(intent.kind, grant);
      const rows = (await query(`SELECT ${s.select} FROM ${s.from}${s.joins} WHERE ($1::boolean OR ${s.scope} = ANY($2::uuid[])) AND n.id = $3::uuid LIMIT 2`, [...this.scopeValues(grant), intent.parameters.id])).rows;
      requireDomain(rows.length <= 1, 'INVALID_DATABASE_VALUE', 'Repeated native store detail identity');
      return { item: rows.length ? entry(rows[0]!, intent.kind) : null };
    });
  }
}
export type PgCatalogueSettingsResult = PgQueryResult;
export type PgCatalogueSettingsClient = PgClient;
export type PgCatalogueSettingsPool = PgPool;
type CatQuery = (sql: string, values?: unknown[]) => Promise<PgCatalogueSettingsResult>;
const catNativeId = (v: unknown): string => { try { return catalogueSettingsId(v); } catch { throw new DomainError('INVALID_DATABASE_VALUE', 'Invalid persisted catalogue identity'); } };
const count = (v: unknown): number => { const t = stringValue(v); requireDomain(/^(0|[1-9]\d*)$/.test(t) && Number.isSafeInteger(Number(t)), 'INVALID_DATABASE_VALUE', 'Invalid persisted catalogue count'); return Number(t); };
const mapEntry = (row: Record<string, unknown>): CatalogueSettingsEntry => ({ id: catNativeId(row.id), code: stringValue(row.code), name: stringValue(row.name), enabled: booleanValue(row.enabled), version: integerValue(row.version) });

export class PostgresCatalogueSettingsReadReader implements CatalogueSettingsReader {
  private readonly pool: PgCatalogueSettingsPool;
  private readonly ordinaryRead: OrdinaryDocumentRuntime27Capability | undefined;
  constructor(pool: PgCatalogueSettingsPool, ordinaryRead?: OrdinaryDocumentRuntime27Capability) {
    if (typeof pool?.connect !== 'function') throw new TypeError('Catalogue settings reader requires an explicit PostgreSQL pool');
    this.pool = pool;
    this.ordinaryRead = ordinaryRead ? checkedOrdinaryDocumentListOptions({ profile: 'source-confirmed-unified-native-v1', runtime27: ordinaryRead }).runtime27 : undefined;
  }
  private validate(read: CatalogueSettingsScopedRead, kind: CatalogueSettingsKind) {
    const intent = checkedCatalogueSettingsIntent(read.intent); checkedCatalogueSettingsActor(read.actor);
    const grant = checkedCatalogueSettingsGrant(read.grant, intent); activeCatalogueSettingsRead(read.signal);
    requireDomain(intent.kind === kind, 'CATALOGUE_SETTINGS_FORBIDDEN', 'Mismatched catalogue reader kind'); return { intent, grant };
  }
  private snapshot<T>(signal: AbortSignal, work: (query: CatQuery) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, {
      assertActive: () => activeCatalogueSettingsRead(signal), label: 'Catalogue',
      ...(this.ordinaryRead ? { beforeWork: client => this.ordinaryRead!.assertReady(client, 'ORDINARY_DOCUMENT_READ') } : {}),
    }, work);
  }
  private async list(read: CatalogueSettingsScopedRead, kind: 'colors' | 'fits'): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>> {
    const { intent } = this.validate(read, kind); if (intent.operation !== 'list') throw new Error('Expected catalogue list'); const p = intent.parameters;
    return this.snapshot(read.signal, async query => {
      const table = kind === 'colors' ? 'color' : 'fit';
      const statusFilter = p.status === 'normal' ? 'enabled = true AND ' : p.status === 'disabled' ? 'enabled = false AND ' : '';
      const pred = `deleted_at IS NULL AND ${statusFilter}strpos(lower(name || ' ' || code), lower($1::text)) > 0`;
      const totalRows = (await query(`SELECT count(*)::text AS total FROM naijue_erp.${table} WHERE ${pred}`, [p.search])).rows;
      requireDomain(totalRows.length === 1, 'INVALID_DATABASE_VALUE', 'Missing catalogue total');
      const rows = (await query(`SELECT id, code, name, enabled, version FROM naijue_erp.${table} WHERE ${pred} ORDER BY code COLLATE "C", id LIMIT $2 OFFSET $3`, [p.search, p.pageSize, (p.page - 1) * p.pageSize])).rows;
      requireDomain(rows.length <= p.pageSize, 'INVALID_DATABASE_VALUE', 'Catalogue page exceeded requested bound');
      return { page: p.page, pageSize: p.pageSize, total: count(totalRows[0]!.total), items: rows.map(mapEntry) };
    });
  }
  async readById(read: CatalogueSettingsScopedRead, target: CatalogueSettingsByIdQuery) {
    const { intent } = this.validate(read, target.kind); if (intent.operation !== 'list') throw new Error('Expected authorized catalogue directory');
    const id = catNativeId(target.id);
    return this.snapshot(read.signal, async query => {
      const table = target.kind === 'colors' ? 'color' : 'fit';
      const { rows } = await query(`SELECT id, code, name, enabled, version FROM naijue_erp.${table} WHERE deleted_at IS NULL AND id=$1::uuid`, [id]);
      requireDomain(rows.length <= 1, 'INVALID_DATABASE_VALUE', 'Catalogue ID read returned multiple rows');
      return { item: rows[0] ? mapEntry(rows[0]) : null };
    });
  }
  readColors(read: CatalogueSettingsScopedRead): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>> { return this.list(read, 'colors'); }
  readFits(read: CatalogueSettingsScopedRead): Promise<CatalogueSettingsPage<CatalogueSettingsEntry>> { return this.list(read, 'fits'); }
  async readCategories(read: CatalogueSettingsScopedRead): Promise<CatalogueSettingsTree> {
    const { intent, grant } = this.validate(read, 'categories'); if (intent.kind !== 'categories' || grant.kind !== 'categories') throw new Error('Expected category tree');
    return this.snapshot(read.signal, async query => {
      const rows = (await query(`SELECT id, parent_id, name, display_order, version FROM naijue_erp.product_category WHERE deleted_at IS NULL ORDER BY display_order, id LIMIT $1`, [CATALOGUE_SETTINGS_MAX_CATEGORIES + 1])).rows;
      requireDomain(rows.length <= CATALOGUE_SETTINGS_MAX_CATEGORIES, 'CATALOGUE_SETTINGS_READ_TOO_LARGE', 'Category tree exceeds technical response bound');
      const items: CatalogueSettingsCategory[] = rows.map(row => ({ id: catNativeId(row.id), parentId: row.parent_id === null ? null : catNativeId(row.parent_id), name: stringValue(row.name), displayOrder: integerValue(row.display_order), version: integerValue(row.version), code: null, productCount: null, childCount: 0 }));
      const childCounts = new Map<string, number>();
      for (const item of items) if (item.parentId !== null) childCounts.set(item.parentId, (childCounts.get(item.parentId) ?? 0) + 1);
      const productCounts = new Map<string, number>();
      if (grant.productCounts === 'ALL') {
        for (const row of (await query(`SELECT category_id, count(*)::text AS product_count FROM naijue_erp.product WHERE deleted_at IS NULL GROUP BY category_id`)).rows) productCounts.set(catNativeId(row.category_id), count(row.product_count));
      }
      return { total: rows.length, items: items.map(item => ({ ...item, childCount: childCounts.get(item.id) ?? 0, productCount: grant.productCounts === 'ALL' ? (productCounts.get(item.id) ?? 0) : null })) };
    });
  }
}
export type PgDictionaryResult = PgQueryResult;
export type PgDictionaryClient = PgClient;
export type PgDictionaryPool = PgPool;
export const DICTIONARY_MAX_GROUP_MEMBERS = 1000;
type DictQuery = (sql: string, values?: unknown[]) => Promise<PgDictionaryResult>;
const TABLES = { 'size-groups': 'size_group', seasons: 'season', 'barcode-schemes': 'barcode_scheme' } as const;
const SCHEME_COLUMNS = 'id, name, barcode_type, rule_description, code_length, rule_version, status';
const dictNativeId = (v: unknown): string => { try { return dictionaryId(v); } catch { throw new DomainError('INVALID_DATABASE_VALUE', 'Invalid persisted dictionary identity'); } };
const scheme = (row: Record<string, unknown>): DictionaryBarcodeScheme => ({
  id: dictNativeId(row.id), name: stringValue(row.name), barcodeType: stringValue(row.barcode_type), ruleDescription: stringValue(row.rule_description),
  codeLength: row.code_length === null ? null : integerValue(row.code_length), ruleVersion: stringValue(row.rule_version),
  status: stringValue(row.status) as DictionaryBarcodeScheme['status'], applicability: null,
});
const dictTotal = (rows: readonly Record<string, unknown>[]): number => { requireDomain(rows.length === 1, 'INVALID_DATABASE_VALUE', 'Missing dictionary total'); const v = stringValue(rows[0]!.total); requireDomain(/^(0|[1-9]\d*)$/.test(v) && Number.isSafeInteger(Number(v)), 'INVALID_DATABASE_VALUE', 'Invalid dictionary total'); return Number(v); };

export class PostgresDictionaryReadReader implements DictionaryReader {
  private readonly pool: PgDictionaryPool;
  constructor(pool: PgDictionaryPool) { if (typeof pool?.connect !== 'function') throw new TypeError('Dictionary reader requires an explicit PostgreSQL pool'); this.pool = pool; }
  private validate(read: DictionaryScopedRead, kind: DictionaryKind, operation: 'list' | 'detail') {
    const intent = checkedDictionaryIntent(read.intent); checkedDictionaryActor(read.actor); checkedDictionaryGrant(read.grant, intent); activeDictionaryRead(read.signal);
    requireDomain(intent.kind === kind && intent.operation === operation, 'FORBIDDEN', 'Mismatched dictionary reader target'); return intent;
  }
  private snapshot<T>(signal: AbortSignal, work: (query: DictQuery) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => activeDictionaryRead(signal), label: 'Dictionary' }, work);
  }
  private async list<T extends { readonly id: string }>(read: DictionaryScopedRead, kind: DictionaryKind, work: (query: DictQuery, rows: readonly Record<string, unknown>[]) => Promise<readonly T[]>): Promise<DictionaryPage<T>> {
    const intent = this.validate(read, kind, 'list'); if (intent.operation !== 'list') throw new Error('Expected dictionary list'); const p = intent.parameters;
    return this.snapshot(read.signal, async query => {
      const table = TABLES[kind], pred = kind === 'barcode-schemes' ? "strpos(lower(name), lower($1::text)) > 0" : "strpos(lower(name || ' ' || code), lower($1::text)) > 0";
      const order = kind === 'seasons' ? 'display_order, id' : kind === 'size-groups' ? 'code COLLATE "C", id' : "CASE status WHEN 'CURRENT' THEN 0 ELSE 1 END, name COLLATE \"C\", id";
      const count = dictTotal((await query(`SELECT count(*)::text AS total FROM naijue_erp.${table} WHERE ${pred}`, [p.search])).rows);
      const rows = (await query(`SELECT ${kind === 'barcode-schemes' ? SCHEME_COLUMNS : 'id, name'} FROM naijue_erp.${table} WHERE ${pred} ORDER BY ${order} LIMIT $2 OFFSET $3`, [p.search, p.pageSize, (p.page - 1) * p.pageSize])).rows;
      return { page: p.page, pageSize: p.pageSize, total: count, items: await work(query, rows) };
    });
  }
  readSizeGroups(read: DictionaryScopedRead): Promise<DictionaryPage<DictionarySizeGroup>> {
    return this.list(read, 'size-groups', async (query, rows) => {
      const groups = rows.map(row => ({ id: dictNativeId(row.id), name: stringValue(row.name), sizes: [] as DictionarySize[] }));
      if (!groups.length) return groups;
      const byId = new Map(groups.map(g => [g.id, g]));
      const members = (await query(`SELECT m.size_group_id, s.id, s.name, m.display_order FROM naijue_erp.size_group_member m JOIN naijue_erp.size s ON s.id = m.size_id WHERE m.size_group_id = ANY($1::uuid[]) ORDER BY m.size_group_id, m.display_order, s.id LIMIT $2`, [groups.map(g => g.id), groups.length * DICTIONARY_MAX_GROUP_MEMBERS + 1])).rows;
      requireDomain(members.length <= groups.length * DICTIONARY_MAX_GROUP_MEMBERS, 'DICTIONARY_READ_TOO_LARGE', 'Dictionary members exceed technical response bound');
      for (const row of members) {
        const group = byId.get(dictNativeId(row.size_group_id)); requireDomain(group, 'INVALID_DATABASE_VALUE', 'Member outside the requested group page');
        group.sizes.push({ id: dictNativeId(row.id), name: stringValue(row.name), displayOrder: integerValue(row.display_order) });
        requireDomain(group.sizes.length <= DICTIONARY_MAX_GROUP_MEMBERS, 'DICTIONARY_READ_TOO_LARGE', 'Group exceeds technical response bound');
      }
      return groups;
    });
  }
  readSeasons(read: DictionaryScopedRead): Promise<DictionaryPage<DictionarySeason>> { return this.list(read, 'seasons', async (_q, rows) => rows.map(r => ({ id: dictNativeId(r.id), name: stringValue(r.name) }))); }
  readBarcodeSchemes(read: DictionaryScopedRead): Promise<DictionaryPage<DictionaryBarcodeScheme>> { return this.list(read, 'barcode-schemes', async (_q, rows) => rows.map(scheme)); }
  async readBarcodeScheme(read: DictionaryScopedRead): Promise<DictionaryBarcodeScheme | null> {
    const intent = this.validate(read, 'barcode-schemes', 'detail'); if (intent.operation !== 'detail') throw new Error('Expected scheme target');
    return this.snapshot(read.signal, async query => {
      const rows = (await query(`SELECT ${SCHEME_COLUMNS} FROM naijue_erp.barcode_scheme WHERE id = $1::uuid`, [intent.parameters.schemeId])).rows;
      requireDomain(rows.length <= 1, 'INVALID_DATABASE_VALUE', 'Repeated scheme identity'); if (!rows.length) return null;
      const result = scheme(rows[0]!); requireDomain(result.id === intent.parameters.schemeId, 'INVALID_DATABASE_VALUE', 'Mismatched scheme target'); return result;
    });
  }
}
const stamp = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const columns = `id, code, name, enabled, version, ${stamp("created_at")} AS created_at, ${stamp("updated_at")} AS updated_at`;

export class PostgresPartyReadReader implements PartyReadReader {
  private readonly pool: PgPool;
  constructor(pool: PgPool) { if (typeof pool?.connect !== "function") throw TypeError("Explicit party read pool required"); this.pool = pool; }
  private record(row: Record<string, unknown>, read: PartyScopedRead): PartyRecord {
    const kind = read.intent.kind, values = { code: stringValue(row.code), name: stringValue(row.name), enabled: booleanValue(row.enabled), version: versionFromSql(row.version), createdAt: nullableString(row.created_at), updatedAt: nullableString(row.updated_at) };
    return checkedPartyReadRecord(kind === "CUSTOMER" ? { id: entityId("customer", stringValue(row.id)), ...values } : { id: entityId("supplier", stringValue(row.id)), ...values }, kind);
  }
  async search(input: PartyScopedRead): Promise<PartyPage<PartyRecord>> {
    const read = checkedPartyReadScope(input), intent = read.intent;
    requireDomain(intent.operation !== "DETAIL", "FORBIDDEN", "Party list grant required");
    const table = intent.kind === "CUSTOMER" ? "customer" : "supplier", p = intent.query;
    const pred = "($1::text = '' OR strpos(code, $1) > 0 OR strpos(name, $1) > 0) AND ($2::boolean IS NULL OR enabled = $2)";
    const params: unknown[] = [p.search, p.enabled === "ALL" ? null : p.enabled === "ENABLED"];
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => activePartyRead(read.signal), label: "Party" }, async query => {
      const rows = (await query(`/* party-read:page */ WITH counted AS (SELECT count(*)::text AS total FROM naijue_erp.${table} WHERE ${pred}), paged AS (SELECT ${columns} FROM naijue_erp.${table} WHERE ${pred} ORDER BY name COLLATE "C", id LIMIT $3 OFFSET $4) SELECT counted.total, paged.* FROM counted LEFT JOIN paged ON true ORDER BY paged.name COLLATE "C", paged.id`, [...params, p.pageSize, (p.page - 1) * p.pageSize])).rows;
      const text = rows[0]?.total;
      requireDomain(typeof text === "string" && /^(0|[1-9]\d*)$/.test(text) && Number.isSafeInteger(Number(text)), "PARTY_READ_TOO_LARGE", "Invalid party count");
      const total = Number(text), expected = Math.min(p.pageSize, Math.max(0, total - (p.page - 1) * p.pageSize));
      return { total, items: expected === 0 ? [] : rows.map(row => this.record(row, read)), page: p.page, pageSize: p.pageSize };
    });
  }
  async detail(input: PartyScopedRead): Promise<PartyRecord | undefined> {
    const read = checkedPartyReadScope(input), intent = read.intent;
    requireDomain(intent.operation === "DETAIL", "FORBIDDEN", "Exact party detail grant required");
    if (intent.operation !== "DETAIL") throw Error("Invalid party detail intent");
    const table = intent.kind === "CUSTOMER" ? "customer" : "supplier";
    return runRepeatableReadSnapshot(this.pool, { assertActive: () => activePartyRead(read.signal), label: "Party" }, async query => {
      const rows = (await query(`SELECT ${columns} FROM naijue_erp.${table} WHERE id=$1`, [intent.id])).rows;
      requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Repeated party identity"); return rows[0] ? this.record(rows[0], read) : undefined;
    });
  }
}
const objects: Readonly<Record<SettingsAuditModule, readonly [string, string, string]>> = {
  PRODUCT: ["product", "name", "product_code"], CATEGORY: ["product_category", "name", "NULL::text"],
  COLOR: ["color", "name", "code"], FIT: ["fit", "name", "code"], HALL: ["hall", "name", "NULL::text"],
  WAREHOUSE: ["warehouse", "name", "NULL::text"], STAFF: ["staff", "name", "NULL::text"],
  ACCOUNT: ["user_account", "login_name", "NULL::text"], PAYMENT_METHOD: ["payment_method", "name", "NULL::text"],
  PAYMENT_ACCOUNT: ["payment_account", "name", "NULL::text"], CUSTOMER: ["customer", "name", "code"], SUPPLIER: ["supplier", "name", "code"],
};
function projection(column: "before_values" | "after_values", modules: readonly SettingsAuditModule[]): string {
  return `CASE ${column === "before_values" ? "WHEN a.before_values IS NULL THEN NULL" : ""} WHEN jsonb_typeof(a.${column}) IS DISTINCT FROM 'object' THEN '{"invalid":true}'::jsonb ELSE CASE m.module ${modules.map(module => {
    const keys = SETTINGS_AUDIT_FIELDS[module].map(f => `'${f.key}'`).join(","), rows = SETTINGS_AUDIT_FIELDS[module].filter(f => f.format === "rows").map(f => `'${f.key}'`);
    return `WHEN '${module}' THEN (SELECT COALESCE(jsonb_object_agg(k, CASE ${rows.length ? `WHEN k IN (${rows.join(",")}) THEN CASE WHEN a.${column}->k='null'::jsonb THEN 'null'::jsonb WHEN jsonb_typeof(a.${column}->k)='array' THEN jsonb_build_object('rowCount',jsonb_array_length(a.${column}->k)) ELSE '{"invalid":true}'::jsonb END` : ""} WHEN octet_length((a.${column}->k)::text)>131072 THEN '{"invalid":true}'::jsonb ELSE a.${column}->k END), '{}'::jsonb) FROM unnest(ARRAY[${keys}]::text[]) AS f(k) WHERE a.${column} ? k)`;
  }).join(" ")} ELSE '{"invalid":true}'::jsonb END END`;
}
function statement(modules: readonly SettingsAuditModule[], filterActor: boolean): string {
  const nativeObjects = modules.map(m => { const [table, name, code] = objects[m]; return `SELECT '${m}'::text AS module,id,${name} AS name,${code} AS code FROM naijue_erp.${table}`; }).join(" UNION ALL ");
  const actors = "LEFT JOIN naijue_erp.user_account u ON u.id=", staff = "LEFT JOIN naijue_erp.staff s ON s.id=u.staff_id";
  return `/* settings-audit:page */ WITH objects AS (${nativeObjects}), matched AS MATERIALIZED (
    SELECT a.id,a.operation_id,a.object_type AS module,a.object_id,o.name AS object_name,o.code AS object_code,a.actor_account_id,${filterActor ? "s.id AS actor_staff_id,s.name AS actor_name,u.login_name AS actor_login_name," : ""}a.action,a.old_version,a.new_version,a.occurred_at
    FROM naijue_erp.audit_change a JOIN naijue_erp.operation_receipt r ON r.id=a.operation_id AND r.actor_account_id=a.actor_account_id AND r.target_type=a.object_type AND r.target_id=a.object_id AND r.action=a.action AND r.status='COMMITTED' AND r.result_data->>'version'=a.new_version::text
    JOIN objects o ON o.module=a.object_type AND o.id=a.object_id ${filterActor ? `${actors}a.actor_account_id ${staff}` : ""}
    WHERE a.object_type=ANY($1::text[]) AND ($2::uuid IS NULL OR a.object_id=$2::uuid) AND ($3::text='' OR strpos(lower(COALESCE(o.name,'')),lower($3))>0 OR strpos(lower(COALESCE(o.code,'')),lower($3))>0)
      AND ${filterActor ? "(strpos(lower(COALESCE(s.name,'')),lower($4::text))>0 OR strpos(lower(COALESCE(u.login_name,'')),lower($4::text))>0)" : "$4::text=''"}
      AND ($5::text IS NULL OR a.action=$5) AND ($6::date IS NULL OR a.occurred_at >= ($6::date::timestamp AT TIME ZONE 'Asia/Shanghai')) AND ($7::date IS NULL OR a.occurred_at < (($7::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai'))
  ), page AS (SELECT * FROM matched ORDER BY occurred_at DESC NULLS LAST,id DESC LIMIT $8 OFFSET $9),
  projected AS (SELECT m.id,m.occurred_at,jsonb_build_object('id',m.id,'operation_id',m.operation_id,'module',m.module,'object_id',m.object_id,'object_name',m.object_name,'object_code',m.object_code,'actor_account_id',m.actor_account_id,'actor_staff_id',${filterActor ? "m.actor_staff_id" : "s.id"},'actor_name',${filterActor ? "m.actor_name" : "s.name"},'actor_login_name',${filterActor ? "m.actor_login_name" : "u.login_name"},'action',m.action,'old_version',m.old_version,'new_version',m.new_version,'occurred_at',to_char(m.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'before_values',${projection("before_values", modules)},'after_values',${projection("after_values", modules)},'credential_actions',CASE WHEN m.module NOT IN ('STAFF','ACCOUNT') OR NOT (a.after_values ? 'account_credentials') THEN '[]'::jsonb WHEN jsonb_typeof(a.after_values->'account_credentials')='array' THEN CASE WHEN jsonb_array_length(a.after_values->'account_credentials')<=1000 THEN (SELECT COALESCE(jsonb_agg(c->'action' ORDER BY n),'[]'::jsonb) FROM jsonb_array_elements(a.after_values->'account_credentials') WITH ORDINALITY AS credentials(c,n)) ELSE 'null'::jsonb END ELSE 'null'::jsonb END) AS item
    FROM page m JOIN naijue_erp.audit_change a ON a.id=m.id ${filterActor ? "" : `${actors}m.actor_account_id ${staff}`}
  ), packed AS (SELECT COALESCE(jsonb_agg(item ORDER BY occurred_at DESC NULLS LAST,id DESC),'[]'::jsonb) AS items FROM projected)
  SELECT (SELECT count(*)::text FROM matched) AS total, CASE WHEN octet_length(items::text)<=4194304 THEN items ELSE NULL END AS items, octet_length(items::text)>4194304 AS too_large FROM packed`;
}

export class PostgresSettingsAuditUnitOfWork implements SettingsAuditReader {
  private readonly driver: MaintenancePgUnitOfWork;
  constructor(driver: MaintenancePgUnitOfWork) { if (typeof driver?.transaction !== "function") throw TypeError("Settings logs require shared driver"); this.driver = driver; }
  async read(actorInput: ActorContext, input: SettingsAuditQuery, signal: AbortSignal): Promise<SettingsAuditRawPage> {
    const actor = checkedActor(actorInput, "Invalid trusted settings audit actor"), query = parseSettingsAuditQuery(input); activeSettingsAudit(signal);
    const result = await this.driver.transaction(async ({ client, evidence }) => {
      await evidence.assertAllowed(actor, "HALL", "LIST"); activeSettingsAudit(signal);
      const roles = (await client.query(`/* settings-audit:role */ SELECT a.id AS account_id,s.role FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id=a.staff_id WHERE a.id=$1::uuid`, [actor.accountId])).rows;
      requireDomain(roles.length === 1 && roles[0]!.account_id === actor.accountId && (roles[0]!.role === "ADMIN" || roles[0]!.role === "WAREHOUSE"), "FORBIDDEN", "Current log identity unavailable");
      const role = roles[0]!.role as "ADMIN" | "WAREHOUSE", modules = settingsAuditModulesFor(role, query);
      for (const module of modules) if (maintenanceKinds.includes(module as MaintenanceKind)) await evidence.assertAllowed(actor, module as MaintenanceKind, "LIST");
      activeSettingsAudit(signal);
      const rows = (await client.query(statement(modules, query.actorSearch !== ""), [modules, query.objectId, query.objectSearch, query.actorSearch, query.action === "ALL" ? null : query.action, query.dateFrom, query.dateTo, query.pageSize, (query.page - 1) * query.pageSize])).rows;
      activeSettingsAudit(signal);
      requireDomain(rows.length === 1 && rows[0]!.too_large === false && Array.isArray(rows[0]!.items), "INVALID_SETTINGS_AUDIT_DATA", "Bounded operation log page unavailable");
      return { role, total: rows[0]!.total, items: rows[0]!.items as readonly unknown[] };
    });
    activeSettingsAudit(signal); return result;
  }
}
