import { DEFAULT_CUSTOMER_PRICE_TIER, isCustomerPriceTier } from "../../../packages/application/src/customer-pricing.ts";
import type { PartyPage, PartyRecord, PartyReadReader, PartyScopedRead } from "../../../packages/application/src/party-read-service.ts";
import { activePartyRead, checkedPartyReadScope, checkedPartyReadRecord } from "../../../packages/application/src/party-read-service.ts";
import { requireDomain } from "../../../packages/domain/src/errors.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import { runRepeatableReadSnapshot, type PgClient, type PgPool, type PgQueryResult } from "./pg-transactions.ts";
import { booleanValue, nullableString, stringValue, versionFromSql } from "./codec.ts";
export interface HistoricalCustomerExclusionCapability {
  readonly profile: "historical-customer-exact2-v26";
  readonly assertVerified: (target: object) => void;
}
export const EXACT_HISTORICAL_CUSTOMER_EXCLUSION = "NOT naijue_erp.is_exact_historical_customer_only(customer.id)";
export function historicalCustomerExclusionEnabled(target: object, capability: HistoricalCustomerExclusionCapability | null): boolean {
  if (capability === null) return false;
  if (typeof capability !== "object" || Array.isArray(capability) || Object.getPrototypeOf(capability) !== Object.prototype
    || Object.keys(capability).length !== 2 || capability.profile !== "historical-customer-exact2-v26" || typeof capability.assertVerified !== "function"
    || Object.prototype.toString.call(capability.assertVerified) === "[object AsyncFunction]") throw new TypeError("Synchronous exact2 source proof required");
  const result: unknown = capability.assertVerified(target);
  if (result !== undefined) { if (result instanceof Promise) void result.catch(() => {}); throw new TypeError("Synchronous exact2 source proof required"); }
  return true;
}
export interface PartyCoreReadCapability {
  readonly profile: "COMMITTED_CORE_SETTINGS_V14";
  assertReady(client: PgClient, read: PartyScopedRead): Promise<readonly string[]>;
}
type Query = (text: string, values?: unknown[]) => Promise<PgQueryResult>;
const stamp = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const columnsFor = (kind: "CUSTOMER" | "SUPPLIER") => kind === "CUSTOMER"
  ? `id, code, name, enabled, version, ${stamp("created_at")} AS created_at, ${stamp("updated_at")} AS updated_at, price_tier, credit_limit::text AS credit_limit`
  : `id, code, name, enabled, version, ${stamp("created_at")} AS created_at, ${stamp("updated_at")} AS updated_at`;
/** Real read-only adapter. Abort checks are between bounded queries/acquisition; not in-flight PG cancellation. */
export class PostgresPartyReadReader implements PartyReadReader {
  private readonly coreRead: PartyCoreReadCapability | null;
  private readonly pool: PgPool; private readonly excludeHistorical: boolean;
  constructor(pool: PgPool, capability: HistoricalCustomerExclusionCapability | null = null, coreRead: PartyCoreReadCapability | null = null) { this.coreRead = coreRead; if (typeof pool?.connect !== "function") throw TypeError("Explicit party read pool required"); this.pool = pool; this.excludeHistorical = historicalCustomerExclusionEnabled(pool, capability); }
  private snapshot<T>(signal: AbortSignal, work: (query: Query, client: PgClient) => Promise<T>): Promise<T> {
    return runRepeatableReadSnapshot(this.pool, {
      assertActive: () => activePartyRead(signal),
      label: "Party",
    }, work);
  }
  private record(row: Record<string, unknown>, read: PartyScopedRead): PartyRecord {
    const kind = read.intent.kind;
    const values = { code: stringValue(row.code), name: stringValue(row.name), enabled: booleanValue(row.enabled), version: versionFromSql(row.version),
      createdAt: nullableString(row.created_at), updatedAt: nullableString(row.updated_at) };
    if (kind !== "CUSTOMER") return checkedPartyReadRecord({ id: entityId("supplier", stringValue(row.id)), ...values }, kind);
    const priceTier = row.price_tier === undefined ? DEFAULT_CUSTOMER_PRICE_TIER : row.price_tier;
    requireDomain(isCustomerPriceTier(priceTier), "INVALID_DATABASE_VALUE", "Invalid customer price_tier");
    const creditLimit = row.credit_limit === undefined || row.credit_limit === null ? null : stringValue(row.credit_limit);
    return checkedPartyReadRecord({ id: entityId("customer", stringValue(row.id)), ...values, priceTier, creditLimit }, kind);
  }
  async search(input: PartyScopedRead): Promise<PartyPage<PartyRecord>> {
    const read = checkedPartyReadScope(input), intent = read.intent;
    requireDomain(intent.operation !== "DETAIL", "FORBIDDEN", "Party list grant required");
    const table = intent.kind === "CUSTOMER" ? "customer" : "supplier", p = intent.query;
    const basePredicate = "($1::text = '' OR strpos(code, $1) > 0 OR strpos(name, $1) > 0) AND ($2::boolean IS NULL OR enabled = $2)" + (this.excludeHistorical && intent.kind === "CUSTOMER" ? ` AND ${EXACT_HISTORICAL_CUSTOMER_EXCLUSION}` : "");
    return this.snapshot(read.signal, async (query, client) => {
      const scopeIds = this.coreRead === null ? null : await this.coreRead.assertReady(client, read);
      const predicate = basePredicate + (scopeIds === null ? "" : " AND id=ANY($3::uuid[])");
      const parameters: unknown[] = [p.search, p.enabled === "ALL" ? null : p.enabled === "ENABLED", ...(scopeIds === null ? [] : [scopeIds])];
      if (intent.kind === "CUSTOMER") {
        // One guarded dispatch. Keep separate plans so the bounded page can still use the name-order index.
        const rows = (await query(`/* party-read:customer-page */ WITH counted AS (
          SELECT count(*)::text AS total FROM naijue_erp.customer WHERE ${predicate}
        ), paged AS (
          SELECT ${columnsFor("CUSTOMER")} FROM naijue_erp.customer WHERE ${predicate}
          ORDER BY name COLLATE "C", id LIMIT $${parameters.length + 1} OFFSET $${parameters.length + 2}
        ) SELECT counted.total, paged.* FROM counted LEFT JOIN paged ON true
          ORDER BY paged.name COLLATE "C", paged.id`, [...parameters, p.pageSize, (p.page - 1) * p.pageSize])).rows;
        const text = rows[0]?.total;
        requireDomain(typeof text === "string" && /^(0|[1-9]\d*)$/.test(text) && Number.isSafeInteger(Number(text)), "PARTY_READ_TOO_LARGE", "Invalid party count");
        const total = Number(text);
        const expected = Math.min(p.pageSize, Math.max(0, total - (p.page - 1) * p.pageSize));
        requireDomain(rows.length === Math.max(1, expected) && rows.every(row => row.total === text && (expected === 0 ? row.id === null : row.id !== null)), "INVALID_DATABASE_VALUE", "Invalid bounded customer page");
        return { total, items: expected === 0 ? [] : rows.map(row => this.record(row, read)), page: p.page, pageSize: p.pageSize };
      }
      const counts = (await query(`SELECT count(*)::text AS total FROM naijue_erp.${table} WHERE ${predicate}`, parameters)).rows;
      const text = counts.length === 1 ? counts[0]!.total : undefined;
      requireDomain(typeof text === "string" && /^(0|[1-9]\d*)$/.test(text) && Number.isSafeInteger(Number(text)), "PARTY_READ_TOO_LARGE", "Invalid party count");
      const rows = (await query(`SELECT ${columnsFor("SUPPLIER")} FROM naijue_erp.${table} WHERE ${predicate} ORDER BY name COLLATE "C", id LIMIT $${parameters.length + 1} OFFSET $${parameters.length + 2}`,
        [...parameters, p.pageSize, (p.page - 1) * p.pageSize])).rows;
      requireDomain(rows.length <= p.pageSize, "INVALID_DATABASE_VALUE", "Party page exceeded bound");
      return { total: Number(text), items: rows.map(row => this.record(row, read)), page: p.page, pageSize: p.pageSize };
    });
  }
  async detail(input: PartyScopedRead): Promise<PartyRecord | undefined> {
    const read = checkedPartyReadScope(input), intent = read.intent;
    requireDomain(intent.operation === "DETAIL", "FORBIDDEN", "Exact party detail grant required");
    if (intent.operation !== "DETAIL") throw Error("Invalid trusted party detail intent");
    const table = intent.kind === "CUSTOMER" ? "customer" : "supplier";
    return this.snapshot(read.signal, async (query, client) => {
      const scopeIds = this.coreRead === null ? null : await this.coreRead.assertReady(client, read);
      const rows = (await query(`SELECT ${columnsFor(intent.kind)} FROM naijue_erp.${table} WHERE id=$1${scopeIds === null ? "" : " AND id=ANY($2::uuid[])"}${this.excludeHistorical && intent.kind === "CUSTOMER" ? ` AND ${EXACT_HISTORICAL_CUSTOMER_EXCLUSION}` : ""}`, [intent.id, ...(scopeIds === null ? [] : [scopeIds])])).rows;
      requireDomain(rows.length <= 1, "INVALID_DATABASE_VALUE", "Repeated party identity"); return rows[0] ? this.record(rows[0], read) : undefined;
    });
  }
}
