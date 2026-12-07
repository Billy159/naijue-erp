import type { MaintenancePgContext, MaintenancePgUnitOfWork } from './maintenance-command-unit-of-work.ts';
import type { ActorContext } from '../../../packages/application/src/sales-service.ts';
import { organizationKind, parseOrganizationListQuery, projectOrganizationRecord, type OrganizationMaintenanceKind, type OrganizationMaintenancePage, type OrganizationMaintenanceRecord, type OrganizationReadListQuery, type OrganizationReadTransaction, type OrganizationReadUnitOfWork, type OrganizationWriteKind, type OrganizationWriteRecord, type OrganizationWriteTransaction, type OrganizationWriteUnitOfWork } from '../../../packages/application/src/organization-maintenance-service.ts';
import { requireDomain, entityId, type EntityId } from '../../../packages/domain/src/index.ts';
import { booleanValue, stringValue, versionFromSql, pgStamp, nullableString, auditJson, jsonObject, versionToSql, integerValue } from './pg-core.ts';
import type { PaymentMaintenanceKind, PaymentMaintenanceTransaction, PaymentMaintenanceUnitOfWork, PaymentRecord } from '../../../packages/application/src/payment-maintenance-service.ts';
import type { StaffMaintenanceAggregate, StaffMaintenanceRecord, StaffMaintenanceTransaction, StaffMaintenanceUnitOfWork, AccountMaintenanceRecord } from '../../../packages/application/src/staff-maintenance-service.ts';
import { assertAllocatedPartyCode, partyKind, partyName, partyRequestKey, formatApprovedPartyCode, nextApprovedPartyNumber, type CustomerRecord, type PartyAudit, type PartyKind, type PartyPage, type PartyReceipt, type PartyRecord, type PartyResult, type PartySearch, type PartyTransaction, type PartyUnitOfWork, type SupplierRecord } from '../../../packages/application/src/party-maintenance-service.ts';
import type { PgSalesClient, PgSalesPool, PgSalesResult } from './sales-unit-of-work.ts';
import { checkedCategoryOrderEvidence, checkedCategoryOrderResult, type CatalogueMaintenanceKind, type CatalogueMaintenanceTransaction, type CatalogueMaintenanceUnitOfWork, type CatalogueWriteRecord, type CategoryOrderOriginal, type CategoryOrderTransaction, type CategoryWriteRecord } from '../../../packages/application/src/catalogue-maintenance-service.ts';
import { CATALOGUE_SETTINGS_MAX_CATEGORIES } from '../../../packages/application/src/settings-read-services.ts';
import { requestHash } from '../../../packages/application/src/shared-primitives.ts';

const object = (fields: Readonly<Record<string, string>>) => `jsonb_build_object(${Object.entries(fields).flatMap(([k, e]) => [`'${k}'`, e]).join(",")})`;
const reference = (id: string, name: string, enabled: string) => object({ id, name, enabled });
const nativeUuid = (v: unknown): string => entityId("hall", stringValue(v));
const orgTable = (kind: OrganizationWriteKind): "hall" | "warehouse" => kind === "HALL" ? "hall" : "warehouse";

export class PostgresOrganizationMaintenanceUnitOfWork implements OrganizationWriteUnitOfWork {
  private readonly driver: MaintenancePgUnitOfWork;
  constructor(driver: MaintenancePgUnitOfWork) { if (typeof driver?.transaction !== "function") throw new TypeError("Hall/warehouse writes require shared driver"); this.driver = driver; }
  transaction<T>(work: (tx: OrganizationWriteTransaction) => Promise<T>): Promise<T> {
    return this.driver.transaction(async context => { const tx = new OrganizationWriteSqlTransaction(context); try { return await work(tx); } finally { tx.close(); } });
  }
}
class OrganizationWriteSqlTransaction implements OrganizationWriteTransaction {
  readonly evidence: MaintenancePgContext["evidence"]; private readonly context: MaintenancePgContext;
  private active = true; private topology = false; private loaded: { readonly kind: OrganizationWriteKind; readonly id: string } | undefined;
  constructor(context: MaintenancePgContext) { this.context = context; this.evidence = context.evidence; }
  close() { this.active = false; }
  private query(sql: string, values: unknown[] = []) { requireDomain(this.active, "TRANSACTION_CLOSED", "Organization transaction closed"); return this.context.client.query(sql, values); }
  async lockTopology() { requireDomain(!this.loaded, "TRANSACTION_SCOPE", "Topology lock precedes roots"); if (!this.topology) { await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["naijue:organization-topology"]); this.topology = true; } }
  async load(kind: OrganizationWriteKind, id: string): Promise<OrganizationWriteRecord | undefined> {
    requireDomain(this.topology && this.loaded === undefined, "TRANSACTION_SCOPE", "One locked organization root"); entityId("hall", id); this.loaded = { kind, id };
    const rows = (await this.query(`SELECT id,name,enabled,version,${kind === "HALL" ? "default_customer_id,default_sales_warehouse_id" : "hall_id,created_operation_id"} FROM naijue_erp.${orgTable(kind)} WHERE id=$1::uuid FOR UPDATE`, [id])).rows;
    requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Organization identity not unique"); if (!rows[0]) return undefined;
    const r = rows[0], base = { id: nativeUuid(r.id), name: stringValue(r.name), enabled: booleanValue(r.enabled), version: versionFromSql(r.version) };
    return kind === "HALL" ? { ...base, kind, defaultCustomerId: r.default_customer_id === null ? null : nativeUuid(r.default_customer_id), defaultSalesWarehouseId: r.default_sales_warehouse_id === null ? null : nativeUuid(r.default_sales_warehouse_id) }
      : { ...base, kind, hallId: nativeUuid(r.hall_id), createdOperationId: r.created_operation_id === null ? null : nativeUuid(r.created_operation_id) };
  }
  private assertRoot(next: OrganizationWriteRecord) { requireDomain(this.loaded?.kind === next.kind && this.loaded.id === next.id, "TRANSACTION_SCOPE", "Change only locked hall/warehouse"); }
  async validateChange(previous: OrganizationWriteRecord | undefined, next: OrganizationWriteRecord, actor?: ActorContext): Promise<void> {
    this.assertRoot(next);
    if (next.kind === "HALL") {
      if (next.defaultCustomerId !== null) { const rows = (await this.query("SELECT id,enabled FROM naijue_erp.customer WHERE id=$1::uuid FOR SHARE", [next.defaultCustomerId])).rows; requireDomain(rows.length === 1 && (!next.enabled || rows[0]!.enabled === true), "ORGANIZATION_REFERENCE_UNAVAILABLE", "Enabled hall requires enabled default customer"); }
      if (next.defaultSalesWarehouseId !== null) { const rows = (await this.query("SELECT id,hall_id,enabled FROM naijue_erp.warehouse WHERE id=$1::uuid FOR SHARE", [next.defaultSalesWarehouseId])).rows; requireDomain(rows.length === 1 && rows[0]!.hall_id === next.id && (!next.enabled || rows[0]!.enabled === true), "ORGANIZATION_REFERENCE_UNAVAILABLE", "Default sales warehouse must belong to hall and be enabled"); }
      if (!next.enabled && previous?.enabled === true) {
        requireDomain(actor?.hallId !== next.id, "CANNOT_DISABLE_CURRENT_HALL", "不能停用当前账号所属营业厅");
        const remaining = (await this.query(`SELECT EXISTS(SELECT 1 FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id=a.staff_id LEFT JOIN naijue_erp.hall h ON h.id=s.hall_id WHERE a.login_enabled AND s.employment_status='在职' AND s.role='ADMIN' AND (s.hall_id IS NULL OR (s.hall_id<>$1::uuid AND h.enabled))) AS available`, [next.id])).rows;
        requireDomain(remaining.length === 1 && remaining[0]!.available === true, "LAST_AVAILABLE_ADMIN", "至少保留一名可用管理员");
      }
    } else {
      const rows = (await this.query("SELECT id,enabled FROM naijue_erp.hall WHERE id=$1::uuid FOR SHARE", [next.hallId])).rows;
      const newSelection = previous === undefined || previous.kind !== "WAREHOUSE" || previous.hallId !== next.hallId || !previous.enabled && next.enabled;
      requireDomain(rows.length === 1 && (!newSelection || rows[0]!.enabled === true), "ORGANIZATION_REFERENCE_UNAVAILABLE", "Warehouse hall selection requires enabled hall");
      const defaults = (await this.query("SELECT id,enabled FROM naijue_erp.hall WHERE default_sales_warehouse_id=$1::uuid ORDER BY id FOR SHARE", [next.id])).rows;
      requireDomain(defaults.every(h => h.id === next.hallId && (next.enabled || h.enabled === false)), "WAREHOUSE_DEFAULT_IN_USE", "Warehouse move or disable conflicts with hall default");
    }
  }
  async put(previous: OrganizationWriteRecord | undefined, next: OrganizationWriteRecord): Promise<void> {
    this.assertRoot(next); requireDomain(next.version === (previous?.version ?? 0) + 1, "TRANSACTION_SCOPE", "Organization version advances once");
    const extra = next.kind === "HALL" ? [next.defaultCustomerId, next.defaultSalesWarehouseId] : [next.hallId, next.createdOperationId];
    const names = next.kind === "HALL" ? ["default_customer_id", "default_sales_warehouse_id"] : ["hall_id", "created_operation_id"];
    if (previous?.kind === "WAREHOUSE" && next.kind === "WAREHOUSE") requireDomain(previous.createdOperationId === next.createdOperationId, "TRANSACTION_SCOPE", "Warehouse creation proof is immutable");
    const values = [next.id, next.name, next.enabled, next.version, ...extra];
    const written = previous ? await this.query(`UPDATE naijue_erp.${orgTable(next.kind)} SET name=$2,enabled=$3,version=$4,${names[0]}=$5${next.kind === "HALL" ? ",default_sales_warehouse_id=$6" : ""} WHERE id=$1::uuid AND version=$7${next.kind === "WAREHOUSE" ? " AND created_operation_id IS NOT DISTINCT FROM $6::uuid" : ""}`, [...values, previous.version])
      : await this.query(`INSERT INTO naijue_erp.${orgTable(next.kind)}(id,name,enabled,version,${names.join(",")}) VALUES($1,$2,$3,$4,$5,$6)`, values);
    requireDomain(written.rowCount === 1, "VERSION_CONFLICT", "Hall/warehouse save did not match exact version");
  }
}

function specification(kind: OrganizationMaintenanceKind) {
  const base = { kind: `'${kind}'`, id: "m.id", version: "m.version", createdAt: "m.created_at_value", updatedAt: "m.updated_at_value" };
  const common = "m.id,m.version", named = `${common},m.name,m.enabled`, states = { normal: "m.enabled", disabled: "NOT m.enabled" };
  switch (kind) {
    case "HALL": return { from: "naijue_erp.hall m LEFT JOIN naijue_erp.customer c ON c.id=m.default_customer_id LEFT JOIN naijue_erp.warehouse w ON w.id=m.default_sales_warehouse_id", columns: `${named},m.default_customer_id,m.default_sales_warehouse_id,c.name AS customer_name,c.enabled AS customer_enabled,w.name AS warehouse_name,w.enabled AS warehouse_enabled,w.hall_id AS warehouse_hall_id`, display: "m.name", ...states, hallFilter: "m.id=$3::uuid", record: object({ ...base, name: "m.name", enabled: "m.enabled", defaultCustomer: `CASE WHEN m.default_customer_id IS NULL THEN NULL ELSE ${reference("m.default_customer_id", "m.customer_name", "m.customer_enabled")} END`, defaultSalesWarehouse: `CASE WHEN m.default_sales_warehouse_id IS NULL THEN NULL ELSE ${object({ id: "m.default_sales_warehouse_id", name: "m.warehouse_name", enabled: "m.warehouse_enabled", hallId: "m.warehouse_hall_id" })} END` }) };
    case "WAREHOUSE": return { from: "naijue_erp.warehouse m JOIN naijue_erp.hall h ON h.id=m.hall_id", columns: `${named},m.hall_id,h.name AS hall_name,h.enabled AS hall_enabled`, display: "m.name", ...states, hallFilter: "m.hall_id=$3::uuid", record: object({ ...base, name: "m.name", enabled: "m.enabled", hall: reference("m.hall_id", "m.hall_name", "m.hall_enabled") }) };
    case "STAFF": return { from: "naijue_erp.staff m LEFT JOIN naijue_erp.hall h ON h.id=m.hall_id LEFT JOIN naijue_erp.user_account a ON a.staff_id=m.id", columns: `${common},m.name,m.hall_id,m.role,m.contact,m.employment_status,to_jsonb(m)->>'departure_date' AS departure_date,h.name AS hall_name,h.enabled AS hall_enabled,a.id AS account_id,a.login_name AS account_login_name,a.login_enabled AS account_login_enabled,a.auth_version AS account_auth_version,a.version AS account_version`, display: "m.name", normal: "m.employment_status='在职'", disabled: "m.employment_status='离职'", hallFilter: "m.hall_id=$3::uuid", record: object({ ...base, name: "m.name", role: "m.role", contact: "m.contact", employmentStatus: "m.employment_status", departureDate: "m.departure_date", hall: `CASE WHEN m.hall_id IS NULL THEN NULL ELSE ${reference("m.hall_id", "m.hall_name", "m.hall_enabled")} END`, account: `CASE WHEN m.account_id IS NULL THEN NULL ELSE ${object({ id: "m.account_id", loginName: "m.account_login_name", loginEnabled: "m.account_login_enabled", authVersion: "m.account_auth_version", version: "m.account_version" })} END` }) };
    case "ACCOUNT": return { from: "naijue_erp.user_account m JOIN naijue_erp.staff s ON s.id=m.staff_id", columns: `${common},m.login_name,m.login_enabled,m.auth_version,m.staff_id,s.name AS staff_name,s.role AS staff_role,s.employment_status AS staff_employment_status,s.hall_id AS staff_hall_id`, display: "m.login_name", normal: "m.login_enabled", disabled: "NOT m.login_enabled", hallFilter: "s.hall_id=$3::uuid", record: object({ ...base, loginName: "m.login_name", loginEnabled: "m.login_enabled", authVersion: "m.auth_version", staff: object({ id: "m.staff_id", name: "m.staff_name", role: "m.staff_role", employmentStatus: "m.staff_employment_status", hallId: "m.staff_hall_id" }) }) };
    case "PAYMENT_METHOD": return { from: "naijue_erp.payment_method m", columns: named, display: "m.name", ...states, hallFilter: "false", record: object({ ...base, name: "m.name", enabled: "m.enabled" }) };
    case "PAYMENT_ACCOUNT": return { from: "naijue_erp.payment_account m JOIN naijue_erp.payment_method pm ON pm.id=m.payment_method_id", columns: `${named},m.payment_method_id,pm.name AS method_name,pm.enabled AS method_enabled`, display: "m.name", ...states, hallFilter: "EXISTS(SELECT 1 FROM naijue_erp.payment_account_hall link WHERE link.payment_account_id=m.id AND link.hall_id=$3::uuid)", record: object({ ...base, name: "m.name", enabled: "m.enabled", paymentMethod: reference("m.payment_method_id", "m.method_name", "m.method_enabled"), halls: `COALESCE((SELECT jsonb_agg(${reference("h.id", "h.name", "h.enabled")} ORDER BY h.id) FROM (SELECT hh.id,hh.name,hh.enabled FROM naijue_erp.payment_account_hall link JOIN naijue_erp.hall hh ON hh.id=link.hall_id WHERE link.payment_account_id=m.id ORDER BY hh.id LIMIT 5001) h),'[]'::jsonb)` }) };
  }
}
async function page(context: MaintenancePgContext, kind: OrganizationMaintenanceKind, q: OrganizationReadListQuery, targetId: string | null): Promise<OrganizationMaintenancePage> {
  organizationKind(kind); const checked = parseOrganizationListQuery(q, kind); if (targetId !== null) entityId("hall", targetId);
  const role = "role" in checked ? checked.role : undefined, loginStatus = "loginStatus" in checked ? checked.loginStatus : undefined, loginParameter = role === undefined ? 7 : 8, paymentMethodId = "paymentMethodId" in checked ? checked.paymentMethodId : undefined;
  const s = specification(kind), search = kind === "STAFF" ? "(strpos(lower(m.name),lower($1::text))>0 OR strpos(lower(COALESCE(a.login_name,'')),lower($1::text))>0)" : `strpos(lower(${s.display}),lower($1::text))>0`;
  const ts = (c: "created_at" | "updated_at") => kind === "ACCOUNT" ? `to_char(m.${c} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` : "NULL::text";
  const values: unknown[] = [q.search, q.status, q.hallId, q.pageSize, (q.page - 1) * q.pageSize, targetId, ...(role === undefined ? [] : [role]), ...(loginStatus === undefined ? [] : [loginStatus]), ...(paymentMethodId === undefined ? [] : [paymentMethodId])];
  const rows = (await context.client.query(`WITH matched AS (SELECT ${s.columns},${s.display} AS display_name,${ts("created_at")} AS created_at_value,${ts("updated_at")} AS updated_at_value FROM ${s.from} WHERE ${search} AND ($2::text='all' OR ($2='normal' AND ${s.normal}) OR ($2='disabled' AND ${s.disabled})) AND ($3::uuid IS NULL OR ${s.hallFilter}) AND ($6::uuid IS NULL OR m.id=$6::uuid)${role === undefined ? "" : " AND ($7::text='' OR m.role=$7::text)"}${loginStatus === undefined ? "" : ` AND ($${loginParameter}::text='' OR ($${loginParameter}='open' AND a.login_enabled IS TRUE) OR ($${loginParameter}='closed' AND a.login_enabled IS FALSE))`}${paymentMethodId === undefined ? "" : " AND ($7::uuid IS NULL OR m.payment_method_id=$7::uuid)"}), page AS (SELECT * FROM matched ORDER BY display_name COLLATE "C",id LIMIT $4 OFFSET $5) SELECT (SELECT count(*)::text FROM matched) AS total,COALESCE((SELECT jsonb_agg(${s.record} ORDER BY m.display_name COLLATE "C",m.id) FROM page m),'[]'::jsonb) AS items`, values)).rows;
  requireDomain(rows.length === 1 && typeof rows[0]!.total === "string" && /^(?:0|[1-9]\d*)$/.test(rows[0]!.total) && Array.isArray(rows[0]!.items), "INVALID_DATABASE_VALUE", "Invalid native settings page");
  const total = Number(rows[0]!.total), items = (rows[0]!.items as unknown[]).map(row => projectOrganizationRecord(row, kind));
  return { kind, page: q.page, pageSize: q.pageSize, total, items };
}

export class PostgresOrganizationMaintenanceReadUnitOfWork implements OrganizationReadUnitOfWork {
  private readonly driver: MaintenancePgUnitOfWork;
  constructor(driver: MaintenancePgUnitOfWork) { if (typeof driver?.transaction !== "function") throw new TypeError("Settings reads require shared driver"); this.driver = driver; }
  transaction<T>(work: (tx: OrganizationReadTransaction) => Promise<T>): Promise<T> {
    return this.driver.transaction(context => work({
      evidence: context.evidence,
      readList: (kind, query) => page(context, kind, query, null),
      async readDetail(kind, id): Promise<OrganizationMaintenanceRecord | null> { const r = await page(context, kind, { search: "", status: "all", hallId: null, page: 1, pageSize: 20 }, id); requireDomain(r.total <= 1, "INVALID_DATABASE_VALUE", "Settings identity not unique"); return r.items[0] ?? null; },
    }));
  }
}
const payTable = (kind: PaymentMaintenanceKind): "payment_method" | "payment_account" => kind === "PAYMENT_METHOD" ? "payment_method" : "payment_account";
const payUuid = (value: unknown): string => entityId("paymentAccount", stringValue(value));
export class PostgresPaymentMaintenanceUnitOfWork implements PaymentMaintenanceUnitOfWork {
  private readonly driver: MaintenancePgUnitOfWork;
  constructor(driver: MaintenancePgUnitOfWork) {
    if (typeof driver?.transaction !== "function") throw new TypeError("Payment maintenance requires the shared transaction driver"); this.driver = driver;
  }
  transaction<T>(work: (tx: PaymentMaintenanceTransaction) => Promise<T>): Promise<T> {
    return this.driver.transaction(async context => { const tx = new PaymentTransaction(context); try { return await work(tx); } finally { tx.close(); } });
  }
}
class PaymentTransaction implements PaymentMaintenanceTransaction {
  readonly evidence: MaintenancePgContext["evidence"]; private readonly context: MaintenancePgContext;
  private active = true; private loaded: { readonly kind: PaymentMaintenanceKind; readonly id: string } | undefined;
  constructor(context: MaintenancePgContext) { this.context = context; this.evidence = context.evidence; }
  close() { this.active = false; }
  private query(sql: string, values: unknown[] = []) { requireDomain(this.active, "TRANSACTION_CLOSED", "Payment transaction closed"); return this.context.client.query(sql, values); }
  async load(kind: PaymentMaintenanceKind, id: string): Promise<PaymentRecord | undefined> {
    requireDomain(this.loaded === undefined, "TRANSACTION_SCOPE", "Load exactly one payment root"); entityId("paymentAccount", id); this.loaded = { kind, id };
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`naijue:${payTable(kind)}:${id}`]);
    const rows = (await this.query(`SELECT id,name,enabled,version${kind === "PAYMENT_ACCOUNT" ? ",payment_method_id" : ""} FROM naijue_erp.${payTable(kind)} WHERE id=$1::uuid FOR UPDATE`, [id])).rows;
    requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Nonunique payment identity"); if (!rows[0]) return undefined;
    const r = rows[0], base = { id: payUuid(r.id), name: stringValue(r.name), enabled: booleanValue(r.enabled), version: versionFromSql(r.version) };
    requireDomain(base.id === id, "INVALID_DATABASE_VALUE", "Payment identity mismatch"); if (kind === "PAYMENT_METHOD") return { ...base, kind };
    const links = (await this.query("SELECT hall_id FROM naijue_erp.payment_account_hall WHERE payment_account_id=$1::uuid ORDER BY hall_id LIMIT 5001 FOR UPDATE", [id])).rows;
    requireDomain(links.length <= 5000, "PAYMENT_RELATION_TOO_LARGE", "Stored hall associations exceed edit bound"); const hallIds = links.map(r => payUuid(r.hall_id));
    requireDomain(new Set(hallIds).size === hallIds.length, "INVALID_DATABASE_VALUE", "Duplicate native hall relation");
    return { ...base, kind, paymentMethodId: payUuid(r.payment_method_id), hallIds };
  }
  private assertRoot(next: PaymentRecord) {
    requireDomain(this.loaded?.id === next.id && this.loaded.kind === next.kind, "TRANSACTION_SCOPE", "Change only the locked payment root");
  }
  async validateChange(previous: PaymentRecord | undefined, next: PaymentRecord): Promise<void> {
    this.assertRoot(next);
    if (next.kind === "PAYMENT_METHOD") {
      if (!next.enabled) {
        const rows = (await this.query("SELECT EXISTS(SELECT 1 FROM naijue_erp.payment_account WHERE payment_method_id=$1::uuid AND enabled) AS referenced", [next.id])).rows;
        requireDomain(rows.length === 1 && rows[0]!.referenced === false, "PAYMENT_METHOD_IN_USE", "Disable active payment accounts first");
      }
      return;
    }
    const method = (await this.query("SELECT id,enabled FROM naijue_erp.payment_method WHERE id=$1::uuid FOR SHARE", [next.paymentMethodId])).rows;
    requireDomain(method.length === 1 && method[0]!.id === next.paymentMethodId && (!next.enabled || method[0]!.enabled === true), "PAYMENT_REFERENCE_UNAVAILABLE", "Active account requires an active real payment method");
    if (next.hallIds.length) {
      const halls = (await this.query("SELECT id,enabled FROM naijue_erp.hall WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE", [[...next.hallIds]])).rows;
      const prior = new Set(previous?.kind === "PAYMENT_ACCOUNT" ? previous.hallIds : []), byId = new Map(halls.map(r => [payUuid(r.id), booleanValue(r.enabled)]));
      requireDomain(byId.size === next.hallIds.length && next.hallIds.every(h => byId.has(h) && (prior.has(h) || byId.get(h) === true)), "PAYMENT_REFERENCE_UNAVAILABLE", "New hall associations require enabled native halls");
    }
  }
  async put(previous: PaymentRecord | undefined, next: PaymentRecord): Promise<void> {
    this.assertRoot(next); requireDomain(next.version === (previous?.version ?? 0) + 1, "TRANSACTION_SCOPE", "Payment version must advance once");
    if (next.kind === "PAYMENT_ACCOUNT") requireDomain(previous === undefined || previous.kind === next.kind && previous.paymentMethodId === next.paymentMethodId, "IMMUTABLE_PAYMENT_METHOD", "Account method is immutable");
    try {
      const root = previous
        ? await this.query(`UPDATE naijue_erp.${payTable(next.kind)} SET name=$2,enabled=$3,version=$4 WHERE id=$1::uuid AND version=$5${next.kind === "PAYMENT_ACCOUNT" ? " AND payment_method_id=$6::uuid" : ""}`,
          [next.id, next.name, next.enabled, next.version, previous.version, ...(next.kind === "PAYMENT_ACCOUNT" ? [next.paymentMethodId] : [])])
        : await this.query(`INSERT INTO naijue_erp.${payTable(next.kind)}(id,name,enabled,version${next.kind === "PAYMENT_ACCOUNT" ? ",payment_method_id" : ""}) VALUES($1,$2,$3,$4${next.kind === "PAYMENT_ACCOUNT" ? ",$5" : ""})`,
          [next.id, next.name, next.enabled, next.version, ...(next.kind === "PAYMENT_ACCOUNT" ? [next.paymentMethodId] : [])]);
      requireDomain(root.rowCount === 1, "VERSION_CONFLICT", "Payment write did not match exact root version");
      if (next.kind === "PAYMENT_ACCOUNT") {
        const before = new Set(previous?.kind === "PAYMENT_ACCOUNT" ? previous.hallIds : []), after = new Set(next.hallIds);
        const removed = [...before].filter(h => !after.has(h)), added = [...after].filter(h => !before.has(h));
        if (removed.length) {
          const result = await this.query("DELETE FROM naijue_erp.payment_account_hall WHERE payment_account_id=$1::uuid AND hall_id=ANY($2::uuid[])", [next.id, removed]);
          requireDomain(result.rowCount === removed.length, "VERSION_CONFLICT", "Hall association changed");
        }
        if (added.length) {
          const result = await this.query("INSERT INTO naijue_erp.payment_account_hall(payment_account_id,hall_id) SELECT $1::uuid,h.hall_id FROM unnest($2::uuid[]) AS h(hall_id)", [next.id, added]);
          requireDomain(result.rowCount === added.length, "VERSION_CONFLICT", "Hall association write incomplete");
        }
      }
    } catch (error) {
      if ((error as { code?: string }).code === "23503") requireDomain(false, "PAYMENT_RELATION_IN_USE", "Retained source or business reference prevents association removal");
      if ((error as { code?: string }).code === "23505") requireDomain(false, "VERSION_CONFLICT", "Payment identity or association already exists"); throw error;
    }
  }
}
const staffUuid = (v: unknown): string => entityId("staff", stringValue(v));
const nullableId = (v: unknown): string | null => v === null ? null : staffUuid(v);
function accountRecord(r: Record<string, unknown>): AccountMaintenanceRecord {
  const createdAt = stringValue(r.created_at), updatedAt = stringValue(r.updated_at);
  requireDomain(Number.isFinite(Date.parse(createdAt)) && Number.isFinite(Date.parse(updatedAt)), "INVALID_DATABASE_VALUE", "Actual account timestamps required");
  return { id: staffUuid(r.id), staffId: staffUuid(r.staff_id), loginName: stringValue(r.login_name), loginEnabled: booleanValue(r.login_enabled), authVersion: versionFromSql(r.auth_version), version: versionFromSql(r.version), createdAt, updatedAt };
}
function staffRecord(r: Record<string, unknown>): StaffMaintenanceRecord {
  return { id: staffUuid(r.id), name: stringValue(r.name), role: stringValue(r.role), hallId: nullableId(r.hall_id), contact: nullableString(r.contact), employmentStatus: stringValue(r.employment_status), version: versionFromSql(r.version) };
}
export class PostgresStaffMaintenanceUnitOfWork implements StaffMaintenanceUnitOfWork {
  private readonly driver: MaintenancePgUnitOfWork;
  constructor(driver: MaintenancePgUnitOfWork) { if (typeof driver?.transaction !== "function") throw new TypeError("Staff writes require shared driver"); this.driver = driver; }
  transaction<T>(work: (tx: StaffMaintenanceTransaction) => Promise<T>): Promise<T> {
    return this.driver.transaction(async context => { const tx = new StaffSqlTransaction(context); try { return await work(tx); } finally { tx.close(); } });
  }
}
class StaffSqlTransaction implements StaffMaintenanceTransaction {
  readonly evidence: MaintenancePgContext["evidence"]; private readonly context: MaintenancePgContext;
  private active = true; private loaded: string | undefined; private staffWritten = false;
  constructor(context: MaintenancePgContext) { this.context = context; this.evidence = context.evidence; }
  close() { this.active = false; }
  private query(sql: string, values: unknown[] = []) { requireDomain(this.active, "TRANSACTION_CLOSED", "Staff transaction closed"); return this.context.client.query(sql, values); }
  async load(id: string): Promise<StaffMaintenanceAggregate | undefined> {
    requireDomain(this.loaded === undefined, "TRANSACTION_SCOPE", "One staff root per command"); entityId("staff", id); this.loaded = id;
    // The shared administrator mutex is already held. Account -> staff matches
    // standalone account maintenance; a linked account cannot be rebound here.
    const accounts = (await this.query(`SELECT id,staff_id,login_name,login_enabled,auth_version,version,${pgStamp("created_at")},${pgStamp("updated_at")}
      FROM naijue_erp.user_account WHERE staff_id=ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [[id]])).rows;
    const staff = (await this.query("SELECT id,name,role,hall_id,contact,employment_status,version FROM naijue_erp.staff WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE", [[id]])).rows;
    requireDomain(accounts.length <= 1 && staff.length <= 1 && (staff.length === 1 || accounts.length === 0), "INVALID_DATABASE_VALUE", "Actual staff/account ownership must be unique");
    if (!staff[0]) return undefined;
    const row = staffRecord(staff[0]), account = accounts[0] ? accountRecord(accounts[0]) : null;
    requireDomain(row.id === id && (account === null || account.staffId === id), "INVALID_DATABASE_VALUE", "Actual staff/account ownership differs");
    return { staff: row, account };
  }
  async validateChange(previous: StaffMaintenanceAggregate | undefined, next: StaffMaintenanceAggregate): Promise<void> {
    requireDomain(next.staff.id === this.loaded && (!previous || previous.staff.id === next.staff.id) && (next.account === null || next.account.staffId === next.staff.id)
      && (!previous?.account || next.account?.id === previous.account.id), "TRANSACTION_SCOPE", "Staff/account identities cannot be rebound or removed");
    const ids = [...new Set([previous?.staff.hallId ?? null, next.staff.hallId].filter((v): v is string => v !== null))].sort();
    const halls = ids.length ? (await this.query("SELECT id,enabled FROM naijue_erp.hall WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE", [ids])).rows : [];
    requireDomain(halls.length === ids.length && halls.every(h => ids.includes(staffUuid(h.id)) && typeof h.enabled === "boolean"), "STAFF_REFERENCE_UNAVAILABLE", "Actual selected halls must exist");
    const enabled = (id: string | null) => id === null || halls.some(h => h.id === id && h.enabled === true);
    const hallSelectionChanged = previous === undefined || previous.staff.hallId !== next.staff.hallId;
    const reinstating = previous !== undefined && previous.staff.employmentStatus !== "在职" && next.staff.employmentStatus === "在职";
    requireDomain(!(hallSelectionChanged || reinstating) || enabled(next.staff.hallId), "STAFF_REFERENCE_UNAVAILABLE", "New or reinstated hall must be enabled");
    const supportedRole = next.staff.role === "ADMIN" || next.staff.role === "WAREHOUSE" || next.staff.role === "SALESPERSON" && next.staff.hallId !== null;
    requireDomain(!next.account?.loginEnabled || next.staff.employmentStatus === "在职" && supportedRole && enabled(next.staff.hallId), "STAFF_REFERENCE_UNAVAILABLE", "Login requires active staff and an actual supported enabled scope");
    const wasAdmin = previous?.staff.role === "ADMIN" && previous.staff.employmentStatus === "在职" && previous.account?.loginEnabled === true && enabled(previous.staff.hallId);
    const remainsAdmin = next.staff.role === "ADMIN" && next.staff.employmentStatus === "在职" && next.account?.loginEnabled === true && enabled(next.staff.hallId);
    if (wasAdmin && !remainsAdmin) {
      const others = (await this.query(`/* staff-maintenance:other-admin */ SELECT EXISTS(SELECT 1 FROM naijue_erp.user_account a
        JOIN naijue_erp.staff s ON s.id=a.staff_id LEFT JOIN naijue_erp.hall h ON h.id=s.hall_id
        WHERE a.id<>$1::uuid AND a.login_enabled AND s.employment_status='在职' AND s.role='ADMIN' AND (s.hall_id IS NULL OR h.enabled)) AS available`, [previous!.account!.id])).rows;
      requireDomain(others.length === 1 && others[0]!.available === true, "LAST_AVAILABLE_ADMIN", "At least one usable administrator must remain");
    }
  }
  async putStaff(previous: StaffMaintenanceRecord | undefined, next: StaffMaintenanceRecord): Promise<void> {
    requireDomain(!this.staffWritten && next.id === this.loaded && next.version === (previous?.version ?? 0) + 1, "TRANSACTION_SCOPE", "One actual staff version increment required");
    const values = [next.id, next.name, next.role, next.hallId, next.contact, next.employmentStatus, next.version];
    const result = previous ? await this.query("UPDATE naijue_erp.staff SET name=$2,role=$3,hall_id=$4::uuid,contact=$5,employment_status=$6,version=$7 WHERE id=$1::uuid AND version=$8", [...values, previous.version])
      : await this.query("INSERT INTO naijue_erp.staff(id,name,role,hall_id,contact,employment_status,version) VALUES($1::uuid,$2,$3,$4::uuid,$5,$6,$7)", values);
    requireDomain(result.rowCount === 1, "VERSION_CONFLICT", "Staff save did not match actual version"); this.staffWritten = true;
  }
  async putAccount(previous: AccountMaintenanceRecord | null, next: AccountMaintenanceRecord, passwordHash: string | null): Promise<void> {
    requireDomain(this.staffWritten && next.staffId === this.loaded && (!previous || previous.id === next.id && previous.staffId === next.staffId && previous.createdAt === next.createdAt)
      && next.version === (previous?.version ?? 0) + 1 && next.authVersion === (previous?.authVersion ?? 0) + 1, "TRANSACTION_SCOPE", "Same staff/account identity and exact version changes required");
    requireDomain(previous !== null || passwordHash !== null, "INVALID_CREDENTIAL_PROVIDER", "New account requires a current password encoding");
    if (passwordHash !== null) requireDomain(/^naijue:scrypt:1:32768:8:1:[0-9a-f]{32}:[0-9a-f]{128}$/.test(passwordHash), "INVALID_CREDENTIAL_PROVIDER", "Supported password encoding required");
    try {
      const result = previous ? await this.query(`UPDATE naijue_erp.user_account SET login_name=$3,login_enabled=$4,auth_version=$5,version=$6,updated_at=$8::timestamptz${passwordHash !== null ? ",password_hash=$11" : ""}
        WHERE id=$1::uuid AND staff_id=$2::uuid AND auth_version=$9 AND version=$10 AND created_at=$7::timestamptz`,
      [next.id, next.staffId, next.loginName, next.loginEnabled, next.authVersion, next.version, next.createdAt, next.updatedAt, previous.authVersion, previous.version, ...(passwordHash !== null ? [passwordHash] : [])])
        : await this.query("INSERT INTO naijue_erp.user_account(id,staff_id,login_name,login_enabled,auth_version,version,created_at,updated_at,password_hash) VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz,$8::timestamptz,$9)",
          [next.id, next.staffId, next.loginName, next.loginEnabled, next.authVersion, next.version, next.createdAt, next.updatedAt, passwordHash]);
      requireDomain(result.rowCount === 1, "VERSION_CONFLICT", "Linked account changed");
      if (previous) await this.query("UPDATE naijue_erp.auth_session SET revoked_at=$2::timestamptz WHERE account_id=$1::uuid AND revoked_at IS NULL", [next.id, next.updatedAt]);
    } catch (error) { if ((error as { code?: string }).code === "23505") requireDomain(false, "ACCOUNT_LOGIN_CONFLICT", "Login or staff already owns an account"); throw error; }
  }
}
const columns = `id, code, name, enabled, version, ${pgStamp("created_at")} AS created_at, ${pgStamp("updated_at")} AS updated_at`;
const partyTable = (kind: PartyKind): "customer" | "supplier" => kind === "CUSTOMER" ? "customer" : "supplier";
const record = (kind: PartyKind, row: Record<string, unknown>): PartyRecord => {
  const values = { code: stringValue(row.code), name: stringValue(row.name), enabled: booleanValue(row.enabled), version: versionFromSql(row.version), createdAt: nullableString(row.created_at), updatedAt: nullableString(row.updated_at) };
  return kind === "CUSTOMER" ? { id: entityId("customer", stringValue(row.id)), ...values } : { id: entityId("supplier", stringValue(row.id)), ...values };
};
function result(input: unknown, kind: PartyKind, targetId: string, operationId: string): PartyResult {
  const row = jsonObject(input); assertAllocatedPartyCode(row.code);
  requireDomain(row.kind === kind && row.partyId === targetId && row.operationId === operationId, "INVALID_DATABASE_VALUE", "Persisted party result mismatch");
  return { operationId: entityId("operation", operationId), kind, partyId: entityId(kind === "CUSTOMER" ? "customer" : "supplier", targetId), version: versionFromSql(row.version), code: row.code, enabled: booleanValue(row.enabled) };
}

export class PostgresPartyUnitOfWork implements PartyUnitOfWork {
  private readonly pool: PgSalesPool;
  constructor(pool: PgSalesPool) { if (typeof pool?.connect !== "function") throw new TypeError("Party storage requires PostgreSQL pool"); this.pool = pool; }
  async transaction<T>(work: (tx: PartyTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect(), tx = new PostgresPartyTransaction(client);
    let began = false, committing = false, discard: Error | undefined;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); began = true;
      const value = await work(tx); tx.close(); committing = true; await client.query("COMMIT"); return value;
    } catch (error) {
      tx.close(); if (!began || committing) discard = error instanceof Error ? error : new Error("Party transaction failed");
      if (began && !committing) try { await client.query("ROLLBACK"); } catch (e) { discard = e instanceof Error ? e : new Error("Party rollback failed"); throw new AggregateError([error, e], "Party transaction and rollback failed; connection discarded"); }
      throw error;
    } finally { client.release(discard); }
  }
}

class PostgresPartyTransaction implements PartyTransaction {
  private active = true; private loaded: { kind: PartyKind; id: string; previous: PartyRecord | undefined } | undefined;
  private receiptIdentity: string | undefined; private written = false; private codeReserved = false;
  private readonly client: PgSalesClient;
  constructor(client: PgSalesClient) { this.client = client; }
  close(): void { this.active = false; }
  private query(sql: string, values: unknown[] = []): Promise<PgSalesResult> { requireDomain(this.active, "TRANSACTION_CLOSED", "Party transaction closed"); return this.client.query(sql, values); }
  async getReceipt(actor: EntityId<"account">, requestKey: string, kind: PartyKind): Promise<PartyReceipt | undefined> {
    partyKind(kind); partyRequestKey(requestKey); entityId("account", actor);
    const identity = JSON.stringify([actor, requestKey]);
    requireDomain(this.receiptIdentity === undefined || this.receiptIdentity === identity, "TRANSACTION_SCOPE", "One actor/request key per transaction"); this.receiptIdentity = identity;
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:receipt:${identity}`]);
    const row = (await this.query(`SELECT id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, ${pgStamp("completed_at")} AS completed_at FROM naijue_erp.operation_receipt WHERE actor_account_id = $1 AND request_key = $2`, [actor, requestKey])).rows[0];
    if (!row) return undefined;
    requireDomain(row.target_type === kind, "IDEMPOTENCY_CONFLICT", "Original actor/key belongs to another operation kind");
    requireDomain(["CREATE", "EDIT", "DISABLE", "RESTORE"].includes(stringValue(row.action)) && row.status === "COMMITTED", "INVALID_DATABASE_VALUE", "Invalid persisted party receipt");
    const targetId = stringValue(row.target_id), operationId = stringValue(row.id);
    return { id: entityId("operation", operationId), actorAccountId: entityId("account", stringValue(row.actor_account_id)), requestKey: stringValue(row.request_key), requestHash: stringValue(row.request_hash), kind, action: row.action as PartyReceipt["action"], targetId, result: result(row.result_data, kind, targetId, operationId), completedAt: stringValue(row.completed_at) };
  }
  private async get(kind: PartyKind, id: string): Promise<PartyRecord | undefined> {
    requireDomain(this.loaded === undefined, "TRANSACTION_SCOPE", "Load one party per command");
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:${partyTable(kind)}:${id}`]);
    const row = (await this.query(`SELECT ${columns} FROM naijue_erp.${partyTable(kind)} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    const previous = row ? record(kind, row) : undefined; this.loaded = { kind, id, previous: structuredClone(previous) }; return previous;
  }
  getCustomer(id: EntityId<"customer">): Promise<CustomerRecord | undefined> { entityId("customer", id); return this.get("CUSTOMER", id) as Promise<CustomerRecord | undefined>; }
  getSupplier(id: EntityId<"supplier">): Promise<SupplierRecord | undefined> { entityId("supplier", id); return this.get("SUPPLIER", id) as Promise<SupplierRecord | undefined>; }
  private async reserveCode(kind: PartyKind): Promise<string> {
    requireDomain(this.loaded?.kind === kind && this.loaded.previous === undefined && this.receiptIdentity !== undefined && !this.written && !this.codeReserved, "TRANSACTION_SCOPE", "Reserve one code for new party");
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:party-code:${kind}`]);
    const seq = kind === "CUSTOMER" ? "customer_code_sequence" : "supplier_code_sequence", prefix = kind === "CUSTOMER" ? "KH" : "GYS", start = kind === "CUSTOMER" ? 3 : 4;
    const state = (await this.query(`SELECT last_value::text AS last_value, is_called FROM naijue_erp.${seq}`)).rows[0];
    requireDomain(state, "INVALID_DATABASE_VALUE", "Missing party sequence state");
    const highest = (await this.query(`SELECT code FROM naijue_erp.${partyTable(kind)} WHERE code ~ '^${prefix}[0-9]+$' ORDER BY length(ltrim(substring(code FROM ${start}), '0')) DESC, ltrim(substring(code FROM ${start}), '0') COLLATE "C" DESC, code COLLATE "C" DESC LIMIT 1`)).rows[0];
    const next = nextApprovedPartyNumber(kind, stringValue(state.last_value), booleanValue(state.is_called), highest ? stringValue(highest.code) : null);
    const reserved = (await this.query(`SELECT setval('naijue_erp.${seq}'::regclass, $1::bigint, true)::text AS allocated`, [next.toString()])).rows[0];
    requireDomain(reserved?.allocated === next.toString(), "INVALID_DATABASE_VALUE", "Sequence reservation mismatch");
    this.codeReserved = true; return formatApprovedPartyCode(kind, next);
  }
  reserveCustomerCode(): Promise<string> { return this.reserveCode("CUSTOMER"); }
  reserveSupplierCode(): Promise<string> { return this.reserveCode("SUPPLIER"); }
  private async put(kind: PartyKind, row: PartyRecord): Promise<void> {
    const loaded = this.loaded; requireDomain(loaded?.kind === kind && loaded.id === row.id && !this.written, "TRANSACTION_SCOPE", "Read and write one party version");
    const previous = loaded.previous; assertAllocatedPartyCode(row.code); partyName(row.name);
    requireDomain(row.version === (previous ? previous.version + 1 : 1), "VERSION_CONFLICT", "Party version must advance once");
    requireDomain(!previous || row.code === previous.code && row.createdAt === previous.createdAt, "IMMUTABLE_PARTY_CODE", "Code and creation time are immutable");
    const params: unknown[] = [row.id, row.code, row.name, row.enabled, versionToSql(row.version), row.createdAt, row.updatedAt];
    try {
      const written = previous ? await this.query(`UPDATE naijue_erp.${partyTable(kind)} SET name = $3, enabled = $4, version = $5, updated_at = $7 WHERE id = $1 AND version = $8 AND code = $2 AND created_at IS NOT DISTINCT FROM $6::timestamptz`, [...params, versionToSql(previous.version)])
        : await this.query(`INSERT INTO naijue_erp.${partyTable(kind)} (id, code, name, enabled, version, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`, params);
      requireDomain(written.rowCount === 1, "VERSION_CONFLICT", "Party compare-and-swap failed"); this.written = true;
    } catch (error) {
      const pg = error as { code?: string; constraint?: string };
      if (pg.code === "23505" && pg.constraint === `${partyTable(kind)}_code_key`) requireDomain(false, "PARTY_CODE_CONFLICT", "Allocated code already exists");
      throw error;
    }
  }
  putCustomer(row: CustomerRecord): Promise<void> { return this.put("CUSTOMER", row); }
  putSupplier(row: SupplierRecord): Promise<void> { return this.put("SUPPLIER", row); }
  async customerIsEnabledHallDefault(id: EntityId<"customer">): Promise<boolean> {
    requireDomain(this.loaded?.kind === "CUSTOMER" && this.loaded.id === id, "TRANSACTION_SCOPE", "Lock customer before hall check");
    const row = (await this.query("SELECT EXISTS (SELECT 1 FROM naijue_erp.hall WHERE enabled AND default_customer_id = $1) AS used", [id])).rows[0];
    requireDomain(row, "INVALID_DATABASE_VALUE", "Missing default-customer check result"); return booleanValue(row.used);
  }
  private async search(kind: PartyKind, query: PartySearch): Promise<PartyPage<PartyRecord>> {
    const filter = "($1::text = '' OR strpos(code, $1) > 0 OR strpos(name, $1) > 0) AND ($2::boolean IS NULL OR enabled = $2)";
    const rows = (await this.query(`SELECT page.*, totals.total::text FROM (SELECT COUNT(*) AS total FROM naijue_erp.${partyTable(kind)} WHERE ${filter}) totals LEFT JOIN LATERAL (SELECT ${columns} FROM naijue_erp.${partyTable(kind)} WHERE ${filter} ORDER BY name COLLATE "C", id LIMIT $3 OFFSET $4) page ON true`, [query.search, query.enabled === "ALL" ? null : query.enabled === "ENABLED", query.pageSize, (query.page - 1) * query.pageSize])).rows;
    const totalText = rows[0]?.total;
    requireDomain(typeof totalText === "string" && /^(0|[1-9]\d*)$/.test(totalText) && Number.isSafeInteger(Number(totalText)), "PARTY_READ_TOO_LARGE", "Invalid or excessive count");
    const items = rows.filter(r => r.id !== null).map(r => record(kind, r));
    return { items, total: Number(totalText), page: query.page, pageSize: query.pageSize };
  }
  searchCustomers(query: PartySearch): Promise<PartyPage<CustomerRecord>> { return this.search("CUSTOMER", query) as Promise<PartyPage<CustomerRecord>>; }
  searchSuppliers(query: PartySearch): Promise<PartyPage<SupplierRecord>> { return this.search("SUPPLIER", query) as Promise<PartyPage<SupplierRecord>>; }
  async appendAudit(row: PartyAudit): Promise<void> {
    requireDomain(this.written && this.loaded?.kind === row.kind && this.loaded.id === row.targetId, "TRANSACTION_SCOPE", "Audit must match written party");
    await this.query(`INSERT INTO naijue_erp.audit_change (id, operation_id, actor_account_id, object_type, object_id, action, old_version, new_version, before_values, after_values, occurred_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11)`, [row.id, row.operationId, row.actorAccountId, row.kind, row.targetId, row.action, row.before?.version ?? null, versionToSql(row.after.version), row.before === null ? null : auditJson(row.before), auditJson(row.after), row.occurredAt]);
  }
  async insertReceipt(row: PartyReceipt): Promise<void> {
    requireDomain(this.written && this.loaded?.kind === row.kind && this.loaded.id === row.targetId && this.receiptIdentity === JSON.stringify([row.actorAccountId, row.requestKey]), "TRANSACTION_SCOPE", "Receipt must match locked key and written party");
    await this.query(`INSERT INTO naijue_erp.operation_receipt (id, actor_account_id, request_key, request_hash, action, target_type, target_id, status, result_data, completed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,'COMMITTED',$8::jsonb,$9)`, [row.id, row.actorAccountId, row.requestKey, row.requestHash, row.action, row.kind, row.targetId, auditJson(row.result), row.completedAt]);
  }
}
const catTable = (kind: CatalogueMaintenanceKind): "product_category" | "color" | "fit" => kind === "CATEGORY" ? "product_category" : kind === "COLOR" ? "color" : "fit";
const catUuid = (v: unknown): string => entityId("category", stringValue(v));
export interface CategoryOrderWriteCapability { readonly profile: "CATEGORY_ORDER_UNDO_V15"; readonly assertReady: (context: MaintenancePgContext) => Promise<void> }

export class PostgresCatalogueMaintenanceUnitOfWork implements CatalogueMaintenanceUnitOfWork {
  private readonly driver: MaintenancePgUnitOfWork; private readonly orderCapability: CategoryOrderWriteCapability | undefined;
  constructor(driver: MaintenancePgUnitOfWork, orderCapability?: CategoryOrderWriteCapability) {
    if (typeof driver?.transaction !== "function") throw new TypeError("Catalogue writes require shared driver");
    this.driver = driver;
    if (orderCapability !== undefined) {
      if (orderCapability.profile !== "CATEGORY_ORDER_UNDO_V15" || typeof orderCapability.assertReady !== "function") throw new TypeError("Exact category order write capability required");
      this.orderCapability = { profile: "CATEGORY_ORDER_UNDO_V15", assertReady: orderCapability.assertReady.bind(orderCapability) };
    }
  }
  transaction<T>(work: (tx: CatalogueMaintenanceTransaction) => Promise<T>): Promise<T> {
    return this.driver.transaction(async context => { const tx = new CatalogueSqlTransaction(context, this.orderCapability); try { return await work(tx); } finally { tx.close(); } });
  }
}

class CatalogueSqlTransaction implements CatalogueMaintenanceTransaction {
  readonly evidence: MaintenancePgContext["evidence"]; readonly categoryOrder?: CategoryOrderTransaction;
  private readonly context: MaintenancePgContext; private active = true; private directory = false;
  private loaded: { readonly kind: CatalogueMaintenanceKind; readonly id: string } | undefined;
  private orderReady = false; private siblings: Map<string, CategoryWriteRecord> | undefined; private readonly orderWrites = new Set<string>();
  constructor(context: MaintenancePgContext, orderCapability?: CategoryOrderWriteCapability) {
    this.context = context; this.evidence = context.evidence;
    if (orderCapability) this.categoryOrder = {
      assertReady: async () => { requireDomain(this.active && this.directory && !this.loaded, "TRANSACTION_SCOPE", "Locked catalogue context required"); requireDomain(await orderCapability.assertReady(this.context) === undefined, "CATALOGUE_ORDER_NOT_READY", "Category order guard proof required"); this.orderReady = true; },
      loadSiblings: p => this.loadSiblings(p), loadOriginal: (op, act) => this.loadOriginal(op, act), put: (prev, next) => this.putOrder(prev, next),
    };
  }
  close() { this.active = false; }
  private query(sql: string, values: unknown[] = []) { requireDomain(this.active, "TRANSACTION_CLOSED", "Catalogue transaction closed"); return this.context.client.query(sql, values); }
  async lockDirectory() { if (!this.directory) { requireDomain(!this.loaded, "TRANSACTION_SCOPE", "Lock directory first"); await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["naijue:catalogue-maintenance"]); this.directory = true; } }
  async load(kind: CatalogueMaintenanceKind, id: string): Promise<CatalogueWriteRecord | undefined> {
    requireDomain(this.directory && !this.loaded && !this.siblings, "TRANSACTION_SCOPE", "One catalogue root per command"); entityId("category", id); this.loaded = { kind, id };
    const rows = (await this.query(`SELECT id,name,version,to_char(deleted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS deleted_at,${kind === "CATEGORY" ? "parent_id,display_order" : "code,enabled"} FROM naijue_erp.${catTable(kind)} WHERE id=$1::uuid FOR UPDATE`, [id])).rows;
    requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Catalogue identity not unique"); if (!rows[0]) return undefined;
    const r = rows[0], base = { id: catUuid(r.id), name: stringValue(r.name), version: versionFromSql(r.version), deletedAt: nullableString(r.deleted_at) };
    return kind === "CATEGORY" ? { ...base, kind, parentId: r.parent_id === null ? null : catUuid(r.parent_id), displayOrder: integerValue(r.display_order) } : { ...base, kind, code: stringValue(r.code), enabled: booleanValue(r.enabled) };
  }
  private async loadSiblings(parentId: string | null): Promise<readonly CategoryWriteRecord[]> {
    requireDomain(this.orderReady && this.directory && !this.loaded && !this.siblings, "TRANSACTION_SCOPE", "One sibling scope per command");
    if (parentId !== null) requireDomain((await this.query("/* category-order:parent */ SELECT id FROM naijue_erp.product_category WHERE id=$1::uuid AND deleted_at IS NULL FOR SHARE", [parentId])).rows.length === 1, "CATALOGUE_NOT_FOUND", "Category parent unavailable");
    const rows = (await this.query(`/* category-order:siblings */ SELECT id,name,version,parent_id,display_order FROM naijue_erp.product_category WHERE parent_id IS NOT DISTINCT FROM $1::uuid AND deleted_at IS NULL ORDER BY id LIMIT $2 FOR UPDATE`, [parentId, CATALOGUE_SETTINGS_MAX_CATEGORIES + 1])).rows;
    requireDomain(rows.length <= CATALOGUE_SETTINGS_MAX_CATEGORIES, "CATEGORY_ORDER_CONFLICT", "Sibling scope exceeds tree bound");
    const siblings: CategoryWriteRecord[] = rows.map(r => ({ kind: "CATEGORY", id: catUuid(r.id), name: stringValue(r.name), version: versionFromSql(r.version), parentId: r.parent_id === null ? null : catUuid(r.parent_id), displayOrder: integerValue(r.display_order), deletedAt: null }));
    this.siblings = new Map(siblings.map(r => [r.id, r])); return structuredClone(siblings);
  }
  private async loadOriginal(operationId: string, actorAccountId: string): Promise<CategoryOrderOriginal | undefined> {
    requireDomain(this.orderReady && this.directory && !this.loaded && !this.siblings, "TRANSACTION_SCOPE", "Read original reorder first");
    const rows = (await this.query(`/* category-order:original */ SELECT r.actor_account_id,r.result_data,a.before_values,a.after_values FROM naijue_erp.operation_receipt r JOIN naijue_erp.audit_change a ON a.operation_id=r.id AND a.object_type=r.target_type AND a.object_id=r.target_id AND a.actor_account_id=r.actor_account_id AND a.action=r.action WHERE r.id=$1::uuid AND r.actor_account_id=$2::uuid AND r.target_type='CATEGORY' AND r.action='REORDER' AND r.status='COMMITTED'`, [operationId, actorAccountId])).rows;
    if (!rows[0]) return undefined; const r = rows[0], result = checkedCategoryOrderResult(jsonObject(r.result_data));
    requireDomain(rows.length === 1 && r.actor_account_id === actorAccountId && result.operationId === operationId, "INVALID_DATABASE_VALUE", "Original reorder mismatch");
    return { actorAccountId, result, before: checkedCategoryOrderEvidence(jsonObject(r.before_values).category_order), after: checkedCategoryOrderEvidence(jsonObject(r.after_values).category_order) };
  }
  private async putOrder(previous: CategoryWriteRecord, next: CategoryWriteRecord): Promise<void> {
    const locked = this.siblings?.get(previous.id);
    requireDomain(this.orderReady && locked && !this.loaded && !this.orderWrites.has(previous.id) && requestHash(locked) === requestHash(previous) && requestHash({ ...next, displayOrder: previous.displayOrder, version: previous.version }) === requestHash(previous) && next.version === previous.version + 1 && next.displayOrder !== previous.displayOrder, "TRANSACTION_SCOPE", "Invalid category order mutation");
    requireDomain((await this.query(`/* category-order:update */ UPDATE naijue_erp.product_category SET display_order=$2,version=$3 WHERE id=$1::uuid AND version=$4 AND parent_id IS NOT DISTINCT FROM $5::uuid AND display_order=$6 AND deleted_at IS NULL`, [next.id, next.displayOrder, next.version, previous.version, previous.parentId, previous.displayOrder])).rowCount === 1, "CATEGORY_ORDER_CONFLICT", "Category order CAS failed");
    this.orderWrites.add(previous.id);
  }
  private assertRoot(row: CatalogueWriteRecord) { requireDomain(this.loaded?.id === row.id && this.loaded.kind === row.kind, "TRANSACTION_SCOPE", "Change only locked catalogue root"); }
  async validateChange(previous: CatalogueWriteRecord | undefined, next: CatalogueWriteRecord): Promise<void> {
    this.assertRoot(next); if (next.deletedAt !== null) return;
    if (next.kind === "CATEGORY") {
      requireDomain(next.parentId !== next.id, "CATEGORY_CYCLE", "Category cannot parent itself");
      const moved = previous === undefined || previous.kind !== "CATEGORY" || previous.parentId !== next.parentId; let ancestorDepth = 0;
      if (next.parentId !== null) {
        const chain = (await this.query(`WITH RECURSIVE ancestors AS (SELECT id,parent_id,deleted_at,ARRAY[id] AS trail,false AS cyclic,0 AS depth FROM naijue_erp.product_category WHERE id=$1::uuid UNION ALL SELECT c.id,c.parent_id,c.deleted_at,a.trail||c.id,c.id=ANY(a.trail),a.depth+1 FROM ancestors a JOIN naijue_erp.product_category c ON c.id=a.parent_id WHERE NOT a.cyclic AND a.depth<4999) SELECT id,parent_id,deleted_at IS NULL AS retained,cyclic FROM ancestors ORDER BY depth`, [next.parentId])).rows;
        requireDomain(chain.length > 0 && chain.length <= 5000 && chain.at(-1)!.parent_id === null && chain.every(c => c.retained === true && c.cyclic === false && c.id !== next.id), "CATEGORY_CYCLE", "Category parent path invalid");
        ancestorDepth = chain.length; requireDomain(!moved || chain.length === 1, "CATEGORY_DEPTH", "New category parent must be first-level");
        await this.query("SELECT id FROM naijue_erp.product_category WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE", [chain.map(c => catUuid(c.id))]);
      }
      if (moved && previous !== undefined) {
        const subtree = (await this.query(`/* category-depth:subtree */ WITH RECURSIVE descendants AS (SELECT id,ARRAY[id] AS trail,false AS cyclic,0 AS depth FROM naijue_erp.product_category WHERE id=$1::uuid AND deleted_at IS NULL UNION ALL SELECT c.id,d.trail||c.id,c.id=ANY(d.trail),d.depth+1 FROM descendants d JOIN naijue_erp.product_category c ON c.parent_id=d.id AND c.deleted_at IS NULL WHERE NOT d.cyclic AND d.depth<2) SELECT id,depth,cyclic FROM descendants ORDER BY depth,id LIMIT 5001`, [next.id])).rows;
        requireDomain(subtree.length > 0 && subtree.length <= 5000 && subtree.every(r => r.cyclic === false && r.id !== next.parentId), "CATEGORY_CYCLE", "Moving category subtree invalid");
        requireDomain(ancestorDepth + Math.max(...subtree.map(r => integerValue(r.depth))) + 1 <= 2, "CATEGORY_DEPTH", "Category depth exceeds two levels");
      }
      requireDomain((await this.query("SELECT EXISTS(SELECT 1 FROM naijue_erp.product_category WHERE id<>$1::uuid AND parent_id IS NOT DISTINCT FROM $2::uuid AND name=$3 AND deleted_at IS NULL) AS duplicate", [next.id, next.parentId, next.name])).rows[0]?.duplicate === false, "CATALOGUE_NAME_CONFLICT", "Sibling category name exists");
    } else {
      requireDomain((await this.query(`SELECT EXISTS(SELECT 1 FROM naijue_erp.${catTable(next.kind)} WHERE id<>$1::uuid AND deleted_at IS NULL AND (name=$2 OR code=$3)) AS duplicate`, [next.id, next.name, next.code])).rows[0]?.duplicate === false, "CATALOGUE_NAME_CONFLICT", "Catalogue name/code exists");
    }
  }
  async assertUnreferenced(row: CatalogueWriteRecord): Promise<void> {
    this.assertRoot(row);
    const pred = row.kind === "CATEGORY" ? "EXISTS(SELECT 1 FROM naijue_erp.product_category WHERE parent_id=$1::uuid AND deleted_at IS NULL) OR EXISTS(SELECT 1 FROM naijue_erp.product WHERE category_id=$1::uuid)"
      : `EXISTS(SELECT 1 FROM naijue_erp.sku WHERE ${row.kind === "COLOR" ? "color_id" : "fit_id"}=$1::uuid)${row.kind === "COLOR" ? " OR EXISTS(SELECT 1 FROM naijue_erp.product_image WHERE color_id=$1::uuid)" : ""}`;
    requireDomain((await this.query(`SELECT (${pred}) AS referenced`, [row.id])).rows[0]?.referenced === false, "CATALOGUE_IN_USE", "Catalogue identity is referenced");
  }
  async put(previous: CatalogueWriteRecord | undefined, next: CatalogueWriteRecord): Promise<void> {
    this.assertRoot(next); requireDomain(next.version === (previous?.version ?? 0) + 1, "TRANSACTION_SCOPE", "Catalogue version advances once");
    const fields = next.kind === "CATEGORY" ? ["parent_id", "display_order"] : ["code", "enabled"], extra = next.kind === "CATEGORY" ? [next.parentId, next.displayOrder] : [next.code, next.enabled];
    const params = [next.id, next.name, next.version, next.deletedAt, ...extra];
    try {
      const written = previous ? await this.query(`UPDATE naijue_erp.${catTable(next.kind)} SET name=$2,version=$3,deleted_at=$4::timestamptz,${fields[0]}=$5,${fields[1]}=$6 WHERE id=$1::uuid AND version=$7 AND deleted_at IS NULL`, [...params, previous.version])
        : await this.query(`INSERT INTO naijue_erp.${catTable(next.kind)}(id,name,version,deleted_at,${fields.join(",")}) VALUES($1,$2,$3,$4::timestamptz,$5,$6)`, params);
      requireDomain(written.rowCount === 1, "VERSION_CONFLICT", "Catalogue save version conflict");
    } catch (error) { if ((error as { code?: string }).code === "23505") requireDomain(false, "CATALOGUE_NAME_CONFLICT", "Catalogue code already exists"); throw error; }
  }
}
