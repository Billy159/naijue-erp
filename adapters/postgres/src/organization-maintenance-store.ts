import { historicalCustomerExclusionEnabled, EXACT_HISTORICAL_CUSTOMER_EXCLUSION, type HistoricalCustomerExclusionCapability } from "./party-read-reader.ts";
import type { MaintenancePgContext, MaintenancePgUnitOfWork } from "./maintenance-command-unit-of-work.ts";
import type { OrganizationWriteKind, OrganizationWriteRecord, OrganizationWriteTransaction, OrganizationWriteUnitOfWork } from "../../../packages/application/src/organization-maintenance-ports.ts";
import { booleanValue, sqlUtcTimestamp, stringValue, versionFromSql } from "./codec.ts";
import type { OrganizationReadListQuery, OrganizationMaintenanceKind, OrganizationMaintenancePage, OrganizationMaintenanceRecord, OrganizationReadTransaction, OrganizationReadUnitOfWork } from "../../../packages/application/src/organization-maintenance-ports.ts";
import { organizationKind, parseOrganizationListQuery, projectOrganizationRecord } from "../../../packages/application/src/organization-maintenance-validation.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import type { ActorContext } from "../../../packages/application/src/ports.ts";
interface OrganizationCoreReadScope {
  readonly ids: readonly string[]; readonly hallIds: readonly string[]; readonly warehouseIds: readonly string[];
  readonly customerIds: readonly string[]; readonly staffIds: readonly string[]; readonly accountIds: readonly string[];
}
interface OrganizationCoreReadCapability {
  readonly profile: "COMMITTED_CORE_SETTINGS_V14";
  assertReady(context: MaintenancePgContext, actor: ActorContext, kind: OrganizationMaintenanceKind): Promise<OrganizationCoreReadScope>;
}
const object = (fields: Readonly<Record<string, string>>) => `jsonb_build_object(${Object.entries(fields).flatMap(([key, expression]) => [`'${key}'`, expression]).join(",")})`;
const reference = (id: string, name: string, enabled: string) => object({ id, name, enabled });
const nativeUuid = (value: unknown): string => entityId("hall", stringValue(value));
const organizationTable = (kind: OrganizationWriteKind): "hall" | "warehouse" => kind === "HALL" ? "hall" : "warehouse";
export class PostgresOrganizationMaintenanceUnitOfWork implements OrganizationWriteUnitOfWork {
  private readonly driver: MaintenancePgUnitOfWork; private readonly excludeHistorical: boolean;
  constructor(driver: MaintenancePgUnitOfWork, capability: HistoricalCustomerExclusionCapability | null = null) { if (typeof driver?.transaction !== "function") throw new TypeError("Hall/warehouse writes require shared driver"); this.driver = driver; this.excludeHistorical = historicalCustomerExclusionEnabled(driver, capability); }
  transaction<T>(work: (tx: OrganizationWriteTransaction) => Promise<T>): Promise<T> {
    return this.driver.transaction(async context => { const tx = new OrganizationWriteSqlTransaction(context, this.excludeHistorical); try { return await work(tx); } finally { tx.close(); } });
  }
}
class OrganizationWriteSqlTransaction implements OrganizationWriteTransaction {
  readonly evidence: MaintenancePgContext["evidence"]; private readonly context: MaintenancePgContext;
  private readonly excludeHistorical: boolean;
  private active = true; private topology = false; private loaded: { readonly kind: OrganizationWriteKind; readonly id: string } | undefined;
  constructor(context: MaintenancePgContext, excludeHistorical: boolean) { this.excludeHistorical = excludeHistorical; this.context = context; this.evidence = context.evidence; }
  close() { this.active = false; }
  private query(sql: string, values: unknown[] = []) { requireDomain(this.active, "TRANSACTION_CLOSED", "Organization transaction closed"); return this.context.client.query(sql, values); }
  async lockTopology() {
    requireDomain(!this.loaded, "TRANSACTION_SCOPE", "Topology lock precedes native roots");
    if (!this.topology) { await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["naijue:organization-topology"]); this.topology = true; }
  }
  async load(kind: OrganizationWriteKind, id: string): Promise<OrganizationWriteRecord | undefined> {
    requireDomain(this.topology && this.loaded === undefined, "TRANSACTION_SCOPE", "One locked organization root"); entityId("hall", id); this.loaded = { kind, id };
    const rows = (await this.query(`SELECT id,name,enabled,version,${kind === "HALL" ? "default_customer_id,default_sales_warehouse_id,cashier_mode,allow_negative_stock" : "hall_id,created_operation_id"} FROM naijue_erp.${organizationTable(kind)} WHERE id=$1::uuid FOR UPDATE`, [id])).rows;
    requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Organization identity not unique"); if (!rows[0]) return undefined;
    const row = rows[0], base = { id: nativeUuid(row.id), name: stringValue(row.name), enabled: booleanValue(row.enabled), version: versionFromSql(row.version) };
    requireDomain(base.id === id, "INVALID_DATABASE_VALUE", "Organization identity mismatch");
    if (kind === "HALL") {
      const cashierMode = row.cashier_mode === undefined ? undefined : stringValue(row.cashier_mode);
      if (cashierMode !== undefined) requireDomain(cashierMode === "MALL" || cashierMode === "SELF", "INVALID_DATABASE_VALUE", "Invalid hall cashier mode");
      const allowNegativeStock = row.allow_negative_stock === undefined ? undefined : booleanValue(row.allow_negative_stock);
      return {
        ...base,
        kind,
        defaultCustomerId: row.default_customer_id === null ? null : nativeUuid(row.default_customer_id),
        defaultSalesWarehouseId: row.default_sales_warehouse_id === null ? null : nativeUuid(row.default_sales_warehouse_id),
        ...(cashierMode !== undefined ? { cashierMode } : {}),
        ...(allowNegativeStock !== undefined ? { allowNegativeStock } : {}),
      };
    }
    return { ...base, kind, hallId: nativeUuid(row.hall_id), createdOperationId: row.created_operation_id === null ? null : nativeUuid(row.created_operation_id) };
  }
  private assertRoot(next: OrganizationWriteRecord) { requireDomain(this.loaded?.kind === next.kind && this.loaded.id === next.id, "TRANSACTION_SCOPE", "Change only the locked hall/warehouse"); }
  async validateChange(previous: OrganizationWriteRecord | undefined, next: OrganizationWriteRecord, actor?: ActorContext): Promise<void> {
    this.assertRoot(next);
    if (next.kind === "HALL") {
      if (next.defaultCustomerId !== null) {
        const rows = (await this.query(`SELECT id,enabled FROM naijue_erp.customer WHERE id=$1::uuid${this.excludeHistorical ? ` AND ${EXACT_HISTORICAL_CUSTOMER_EXCLUSION}` : ""} FOR SHARE`, [next.defaultCustomerId])).rows;
        requireDomain(rows.length === 1 && rows[0]!.id === next.defaultCustomerId && (!next.enabled || rows[0]!.enabled === true), "ORGANIZATION_REFERENCE_UNAVAILABLE", "Enabled hall requires a real enabled default customer");
      }
      if (next.defaultSalesWarehouseId !== null) {
        const rows = (await this.query("SELECT id,hall_id,enabled FROM naijue_erp.warehouse WHERE id=$1::uuid FOR SHARE", [next.defaultSalesWarehouseId])).rows;
        requireDomain(rows.length === 1 && rows[0]!.id === next.defaultSalesWarehouseId && rows[0]!.hall_id === next.id && (!next.enabled || rows[0]!.enabled === true), "ORGANIZATION_REFERENCE_UNAVAILABLE", "Default sales warehouse must belong to this hall and be enabled for an enabled hall");
      }
      if (!next.enabled && previous?.enabled === true) {
        requireDomain(actor?.hallId !== next.id, "CANNOT_DISABLE_CURRENT_HALL", "不能停用当前账号所属营业厅");
        const remaining = (await this.query(`SELECT EXISTS(
          SELECT 1 FROM naijue_erp.user_account a
          JOIN naijue_erp.staff s ON s.id=a.staff_id
          LEFT JOIN naijue_erp.hall h ON h.id=s.hall_id
          WHERE a.login_enabled AND s.employment_status='在职' AND 'ADMIN' = ANY(s.roles)
            AND (s.hall_id IS NULL OR (s.hall_id<>$1::uuid AND h.enabled))
        ) AS available`, [next.id])).rows;
        requireDomain(remaining.length === 1 && remaining[0]!.available === true, "LAST_AVAILABLE_ADMIN", "至少保留一名可用管理员");
      }
    } else {
      const rows = (await this.query("SELECT id,enabled FROM naijue_erp.hall WHERE id=$1::uuid FOR SHARE", [next.hallId])).rows;
      const newSelection = previous === undefined || previous.kind !== "WAREHOUSE" || previous.hallId !== next.hallId || !previous.enabled && next.enabled;
      requireDomain(rows.length === 1 && rows[0]!.id === next.hallId && (!newSelection || rows[0]!.enabled === true), "ORGANIZATION_REFERENCE_UNAVAILABLE", "Explicit warehouse hall selection requires one enabled native hall");
      const defaults = (await this.query("SELECT id,enabled FROM naijue_erp.hall WHERE default_sales_warehouse_id=$1::uuid ORDER BY id FOR SHARE", [next.id])).rows;
      requireDomain(defaults.every(h => h.id === next.hallId && (next.enabled || h.enabled === false)), "WAREHOUSE_DEFAULT_IN_USE", "Warehouse move or disable conflicts with a real hall default");
    }
  }
  async put(previous: OrganizationWriteRecord | undefined, next: OrganizationWriteRecord): Promise<void> {
    this.assertRoot(next); requireDomain(next.version === (previous?.version ?? 0) + 1, "TRANSACTION_SCOPE", "Organization version advances once");
    if (previous?.kind === "WAREHOUSE" && next.kind === "WAREHOUSE") requireDomain(previous.createdOperationId === next.createdOperationId, "TRANSACTION_SCOPE", "Historical warehouse creation proof is immutable");
    let written;
    if (next.kind === "HALL") {
      const hasPolicyFields = next.cashierMode !== undefined || next.allowNegativeStock !== undefined;
      if (hasPolicyFields) {
        const cashierMode = next.cashierMode ?? "MALL";
        const allowNegativeStock = next.allowNegativeStock ?? false;
        written = previous
          ? await this.query(
              "UPDATE naijue_erp.hall SET name=$2,enabled=$3,version=$4,default_customer_id=$5,default_sales_warehouse_id=$6,cashier_mode=$7,allow_negative_stock=$8 WHERE id=$1::uuid AND version=$9",
              [next.id, next.name, next.enabled, next.version, next.defaultCustomerId, next.defaultSalesWarehouseId, cashierMode, allowNegativeStock, previous.version],
            )
          : await this.query(
              "INSERT INTO naijue_erp.hall(id,name,enabled,version,default_customer_id,default_sales_warehouse_id,cashier_mode,allow_negative_stock) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
              [next.id, next.name, next.enabled, next.version, next.defaultCustomerId, next.defaultSalesWarehouseId, cashierMode, allowNegativeStock],
            );
      } else {
        const values = [next.id, next.name, next.enabled, next.version, next.defaultCustomerId, next.defaultSalesWarehouseId];
        written = previous
          ? await this.query("UPDATE naijue_erp.hall SET name=$2,enabled=$3,version=$4,default_customer_id=$5,default_sales_warehouse_id=$6 WHERE id=$1::uuid AND version=$7", [...values, previous.version])
          : await this.query("INSERT INTO naijue_erp.hall(id,name,enabled,version,default_customer_id,default_sales_warehouse_id) VALUES($1,$2,$3,$4,$5,$6)", values);
      }
    } else {
      const values = [next.id, next.name, next.enabled, next.version, next.hallId, next.createdOperationId];
      written = previous
        ? await this.query("UPDATE naijue_erp.warehouse SET name=$2,enabled=$3,version=$4,hall_id=$5 WHERE id=$1::uuid AND version=$7 AND created_operation_id IS NOT DISTINCT FROM $6::uuid", [...values, previous.version])
        : await this.query("INSERT INTO naijue_erp.warehouse(id,name,enabled,version,hall_id,created_operation_id) VALUES($1,$2,$3,$4,$5,$6)", values);
    }
    requireDomain(written.rowCount === 1, "VERSION_CONFLICT", "Hall/warehouse save did not match exact version");
  }
}
interface Specification { readonly from: string; readonly columns: string; readonly display: string; readonly normal: string; readonly disabled: string; readonly hallFilter: string; readonly record: string }
function specification(kind: OrganizationMaintenanceKind): Specification {
  const base = { kind: `'${kind}'`, id: "m.id", version: "m.version", createdAt: "m.created_at_value", updatedAt: "m.updated_at_value" };
  const common = "m.id,m.version", named = `${common},m.name,m.enabled`;
  const states = { normal: "m.enabled", disabled: "NOT m.enabled" };
  switch (kind) {
    case "HALL": return {
      from: "naijue_erp.hall m LEFT JOIN naijue_erp.customer c ON c.id=m.default_customer_id LEFT JOIN naijue_erp.warehouse w ON w.id=m.default_sales_warehouse_id",
      columns: `${named},m.default_customer_id,m.default_sales_warehouse_id,m.cashier_mode,m.allow_negative_stock,c.name AS customer_name,c.enabled AS customer_enabled,w.name AS warehouse_name,w.enabled AS warehouse_enabled,w.hall_id AS warehouse_hall_id`,
      display: "m.name", ...states, hallFilter: "m.id=$3::uuid", record: object({ ...base, name: "m.name", enabled: "m.enabled",
        cashierMode: "m.cashier_mode", allowNegativeStock: "m.allow_negative_stock",
        defaultCustomer: `CASE WHEN m.default_customer_id IS NULL THEN NULL ELSE ${reference("m.default_customer_id", "m.customer_name", "m.customer_enabled")} END`,
        defaultSalesWarehouse: `CASE WHEN m.default_sales_warehouse_id IS NULL THEN NULL ELSE ${object({ id: "m.default_sales_warehouse_id", name: "m.warehouse_name", enabled: "m.warehouse_enabled", hallId: "m.warehouse_hall_id" })} END` })
    };
    case "WAREHOUSE": return {
      from: "naijue_erp.warehouse m JOIN naijue_erp.hall h ON h.id=m.hall_id", columns: `${named},m.hall_id,h.name AS hall_name,h.enabled AS hall_enabled`,
      display: "m.name", ...states, hallFilter: "m.hall_id=$3::uuid", record: object({ ...base, name: "m.name", enabled: "m.enabled", hall: reference("m.hall_id", "m.hall_name", "m.hall_enabled") })
    };
    case "STAFF": return {
      from: "naijue_erp.staff m LEFT JOIN naijue_erp.hall h ON h.id=m.hall_id LEFT JOIN naijue_erp.user_account a ON a.staff_id=m.id",
      columns: `${common},m.name,m.hall_id,m.role,m.roles,m.contact,m.employment_status,to_jsonb(m)->>'departure_date' AS departure_date,h.name AS hall_name,h.enabled AS hall_enabled,a.id AS account_id,a.login_name AS account_login_name,a.login_enabled AS account_login_enabled,a.auth_version AS account_auth_version,a.version AS account_version,a.login_password AS account_login_password`,
      display: "m.name", normal: "m.employment_status='在职'", disabled: "m.employment_status='离职'", hallFilter: "m.hall_id=$3::uuid",
      record: object({ ...base, name: "m.name", role: "m.role", roles: "m.roles", contact: "m.contact", employmentStatus: "m.employment_status", departureDate: "m.departure_date",
        hall: `CASE WHEN m.hall_id IS NULL THEN NULL ELSE ${reference("m.hall_id", "m.hall_name", "m.hall_enabled")} END`,
        account: `CASE WHEN m.account_id IS NULL THEN NULL ELSE ${object({ id: "m.account_id", loginName: "m.account_login_name", loginEnabled: "m.account_login_enabled", authVersion: "m.account_auth_version", version: "m.account_version", loginPassword: "m.account_login_password" })} END` })
    };
    case "ACCOUNT": return {
      from: "naijue_erp.user_account m JOIN naijue_erp.staff s ON s.id=m.staff_id",
      columns: `${common},m.login_name,m.login_enabled,m.auth_version,m.login_password,m.staff_id,s.name AS staff_name,s.role AS staff_role,s.roles AS staff_roles,s.employment_status AS staff_employment_status,s.hall_id AS staff_hall_id`,
      display: "m.login_name", normal: "m.login_enabled", disabled: "NOT m.login_enabled", hallFilter: "s.hall_id=$3::uuid",
      record: object({ ...base, loginName: "m.login_name", loginEnabled: "m.login_enabled", authVersion: "m.auth_version", loginPassword: "m.login_password",
        staff: object({ id: "m.staff_id", name: "m.staff_name", role: "m.staff_role", roles: "m.staff_roles", employmentStatus: "m.staff_employment_status", hallId: "m.staff_hall_id" }) })
    };
    case "PAYMENT_METHOD": return { from: "naijue_erp.payment_method m", columns: named, display: "m.name", ...states, hallFilter: "false", record: object({ ...base, name: "m.name", enabled: "m.enabled" }) };
    case "PAYMENT_ACCOUNT": return {
      from: "naijue_erp.payment_account m JOIN naijue_erp.payment_method pm ON pm.id=m.payment_method_id",
      columns: `${named},m.payment_method_id,m.bank_name,m.bank_account_name,m.bank_card_number,m.note,pm.name AS method_name,pm.enabled AS method_enabled`, display: "m.name", ...states,
      hallFilter: "EXISTS(SELECT 1 FROM naijue_erp.payment_account_hall link WHERE link.payment_account_id=m.id AND link.hall_id=$3::uuid)",
      record: object({ ...base, name: "m.name", enabled: "m.enabled", bankName: "m.bank_name", bankAccountName: "m.bank_account_name",
        bankCardNumber: "m.bank_card_number", note: "m.note", paymentMethod: reference("m.payment_method_id", "m.method_name", "m.method_enabled"),
        halls: `COALESCE((SELECT jsonb_agg(${reference("h.id", "h.name", "h.enabled")} ORDER BY h.id) FROM
          (SELECT hh.id,hh.name,hh.enabled FROM naijue_erp.payment_account_hall link JOIN naijue_erp.hall hh ON hh.id=link.hall_id
          WHERE link.payment_account_id=m.id ORDER BY hh.id LIMIT 5001) h),'[]'::jsonb)` })
    };
  }
}
async function page(context: MaintenancePgContext, kind: OrganizationMaintenanceKind, q: OrganizationReadListQuery, targetId: string | null, scope: OrganizationCoreReadScope | null = null): Promise<OrganizationMaintenancePage> {
  organizationKind(kind); const checked = parseOrganizationListQuery(q, kind); if (targetId !== null) entityId("hall", targetId);
  const role = "role" in checked ? checked.role : undefined;
  const loginStatus = "loginStatus" in checked ? checked.loginStatus : undefined;
  const loginParameter = role === undefined ? 7 : 8;
  const paymentMethodId = "paymentMethodId" in checked ? checked.paymentMethodId : undefined;
  const s = specification(kind);
  const search = kind === "STAFF"
    ? "(strpos(lower(m.name),lower($1::text))>0 OR strpos(lower(COALESCE(a.login_name,'')),lower($1::text))>0)"
    : `strpos(lower(${s.display}),lower($1::text))>0`;
  const timestamp = (column: "created_at" | "updated_at") => kind === "ACCOUNT" ? sqlUtcTimestamp(`m.${column}`) : "NULL::text";
  const values: unknown[] = [q.search, q.status, q.hallId, q.pageSize, (q.page - 1) * q.pageSize, targetId, ...(role === undefined ? [] : [role]), ...(loginStatus === undefined ? [] : [loginStatus]), ...(paymentMethodId === undefined ? [] : [paymentMethodId])];
  let corePredicate = "";
  if (scope !== null) {
    const member = (column: string, ids: readonly string[]) => { values.push(ids); return `${column}=ANY($${values.length}::uuid[])`; };
    const root = member("m.id", scope.ids);
    // Joined reference data follows the same birth scope; it cannot expose staged references.
    const references = kind === "HALL" ? `(m.default_customer_id IS NULL OR ${member("m.default_customer_id", scope.customerIds)}) AND (m.default_sales_warehouse_id IS NULL OR ${member("m.default_sales_warehouse_id", scope.warehouseIds)})`
      : kind === "WAREHOUSE" ? member("m.hall_id", scope.hallIds)
      : kind === "STAFF" ? `(m.hall_id IS NULL OR ${member("m.hall_id", scope.hallIds)}) AND (a.id IS NULL OR ${member("a.id", scope.accountIds)})`
      : kind === "ACCOUNT" ? `${member("m.staff_id", scope.staffIds)} AND (s.hall_id IS NULL OR ${member("s.hall_id", scope.hallIds)})` : "false";
    corePredicate = ` AND ${root} AND ${references}`;
  }
  // Explicit column whitelist: account reads never select password_hash or tokens.
  const rows = (await context.client.query(`WITH matched AS (SELECT ${s.columns},${s.display} AS display_name,
    ${timestamp("created_at")} AS created_at_value,${timestamp("updated_at")} AS updated_at_value FROM ${s.from}
    WHERE ${search} AND ($2::text='all' OR ($2='normal' AND ${s.normal}) OR ($2='disabled' AND ${s.disabled}))
    AND ($3::uuid IS NULL OR ${s.hallFilter}) AND ($6::uuid IS NULL OR m.id=$6::uuid)${role === undefined ? "" : " AND ($7::text='' OR $7::text = ANY(m.roles))"}${loginStatus === undefined ? "" : ` AND ($${loginParameter}::text='' OR ($${loginParameter}='open' AND a.login_enabled IS TRUE) OR ($${loginParameter}='closed' AND a.login_enabled IS FALSE))`}${paymentMethodId === undefined ? "" : " AND ($7::uuid IS NULL OR m.payment_method_id=$7::uuid)"}${corePredicate}),
    page AS (SELECT * FROM matched ORDER BY display_name COLLATE "C",id LIMIT $4 OFFSET $5)
    SELECT (SELECT count(*)::text FROM matched) AS total,COALESCE((SELECT jsonb_agg(${s.record} ORDER BY m.display_name COLLATE "C",m.id) FROM page m),'[]'::jsonb) AS items`,
  values)).rows;
  requireDomain(rows.length === 1 && typeof rows[0]!.total === "string" && /^(?:0|[1-9]\d*)$/.test(rows[0]!.total)
    && BigInt(rows[0]!.total) <= BigInt(Number.MAX_SAFE_INTEGER) && Array.isArray(rows[0]!.items), "INVALID_DATABASE_VALUE", "Invalid native settings page");
  const total = Number(rows[0]!.total), items = (rows[0]!.items as unknown[]).map(row => projectOrganizationRecord(row, kind));
  requireDomain(items.length === Math.min(q.pageSize, Math.max(0, total - (q.page - 1) * q.pageSize)), "INVALID_DATABASE_VALUE", "Inconsistent native settings count");
  return { kind, page: q.page, pageSize: q.pageSize, total, items };
}
/** Current D1 identity/role gate plus one target/count/page SQL; no pool, writer or fake timestamps. */
export class PostgresOrganizationMaintenanceReadUnitOfWork implements OrganizationReadUnitOfWork {
  private readonly coreRead: OrganizationCoreReadCapability | null;
  private readonly driver: MaintenancePgUnitOfWork;
  constructor(driver: MaintenancePgUnitOfWork, coreRead: OrganizationCoreReadCapability | null = null) { this.coreRead = coreRead; if (typeof driver?.transaction !== "function") throw new TypeError("Settings reads require the explicit D1 transaction driver"); this.driver = driver; }
  transaction<T>(work: (tx: OrganizationReadTransaction) => Promise<T>): Promise<T> {
    return this.driver.transaction(async context => {
      let allowed: { kind: OrganizationMaintenanceKind; scope: OrganizationCoreReadScope } | null = null;
      const original = context.evidence, coreRead = this.coreRead;
      const evidence = coreRead === null ? original : {
        async assertAllowed(actor: ActorContext, kind: Parameters<typeof original.assertAllowed>[1], action: string) {
          allowed = null;
          await original.assertAllowed(actor, kind, action);
          requireDomain(["HALL", "WAREHOUSE", "STAFF", "ACCOUNT"].includes(kind) && (action === "LIST" || action === "DETAIL"), "FORBIDDEN", "CORE directory read family required");
          const selected = kind as OrganizationMaintenanceKind;
          allowed = { kind: selected, scope: await coreRead.assertReady(context, actor, selected) };
        },
        getReceipt: original.getReceipt.bind(original), complete: original.complete.bind(original),
        ...(original.prepare === undefined ? {} : { prepare: original.prepare.bind(original) })
      };
      const scopeFor = (kind: OrganizationMaintenanceKind) => {
        if (coreRead === null) return null;
        requireDomain(allowed !== null && allowed.kind === kind, "FORBIDDEN", "Original CORE directory authorization required");
        return allowed!.scope;
      };
      return work({ evidence,
        readList: (kind, query) => page(context, kind, query, null, scopeFor(kind)),
        async readDetail(kind, id): Promise<OrganizationMaintenanceRecord | null> {
          const result = await page(context, kind, { search: "", status: "all", hallId: null, page: 1, pageSize: 20 }, id, scopeFor(kind));
          requireDomain(result.total <= 1, "INVALID_DATABASE_VALUE", "Settings identity is not unique"); return result.items[0] ?? null;
        }
      });
    });
  }
}
