import { Pool, type PoolConfig } from 'pg';
import { requireDomain } from '../../../packages/domain/src/index.ts';
import { decimalToMinor, quantity, version, businessDate, entityId, type MinorAmount, type Quantity, type Version, type EntityId, type EntityKind } from '../../../packages/domain/src/index.ts';
import type { SalesHeaderRow, SalesLineRow, SalesSettlementRow } from '../../../packages/domain/src/index.ts';

export interface Runtime27CommandCapability {
  readonly profile: "EXACT27";
  readonly contract: "STANDARD_RUNTIME27_COMMAND_V1";
  readonly assertReady: (client: object, purpose: "DOCUMENT_COMMAND" | "INVENTORY_ADMISSION" | "CATALOGUE_READ", observeLockedCatalogueVisibility?: (visible: boolean) => void) => Promise<void>;
}
export interface OrdinaryDocumentRuntime27Capability {
  readonly profile: 'EXACT27'; readonly contract: 'UNIFIED_ORDINARY_RUNTIME27_V1';
  readonly assertReady: (client: object, purpose: 'ORDINARY_DOCUMENT_READ') => Promise<void>;
}
export interface NativeOrdinaryDocumentListOptions { readonly profile: 'source-confirmed-unified-native-v1'; readonly runtime27: OrdinaryDocumentRuntime27Capability }
export const ownBag = (v: unknown, fields: readonly string[]): v is Record<string, unknown> => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k));
export function checkedOrdinaryDocumentListOptions(options: NativeOrdinaryDocumentListOptions): NativeOrdinaryDocumentListOptions {
  if (!ownBag(options, ['profile', 'runtime27']) || options.profile !== 'source-confirmed-unified-native-v1') throw new TypeError('Actual native runtime27 read capability required');
  const r = options.runtime27;
  if (!ownBag(r, ['profile', 'contract', 'assertReady']) || r.profile !== 'EXACT27' || r.contract !== 'UNIFIED_ORDINARY_RUNTIME27_V1' || typeof r.assertReady !== 'function') throw new TypeError('Actual native runtime27 read capability required');
  const verify = r.assertReady;
  return Object.freeze({ profile: 'source-confirmed-unified-native-v1', runtime27: Object.freeze({ profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady(c: object, p: 'ORDINARY_DOCUMENT_READ') { if (await verify(c, p) !== undefined) throw new TypeError('Runtime27 proof must throw on failure'); } }) });
}
export function checkedRuntime27CommandCapability(value: Runtime27CommandCapability): Runtime27CommandCapability {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length !== 3 || value.profile !== "EXACT27" || value.contract !== "STANDARD_RUNTIME27_COMMAND_V1" || typeof value.assertReady !== "function")
    throw new TypeError("Closed runtime27 command capability required");
  const verify = value.assertReady;
  return Object.freeze({ profile: "EXACT27", contract: "STANDARD_RUNTIME27_COMMAND_V1", async assertReady(client: object, purpose: Parameters<Runtime27CommandCapability["assertReady"]>[1], observe?: (visible: boolean) => void) {
    if (!["DOCUMENT_COMMAND", "INVENTORY_ADMISSION", "CATALOGUE_READ"].includes(purpose)) throw new TypeError("Unreviewed runtime27 purpose");
    if ((observe === undefined ? await verify(client, purpose) : await verify(client, purpose, observe)) !== undefined) throw new TypeError("Runtime27 host verification must throw on failure, not return a substitute");
  } });
}

export interface PgQueryResult { readonly rows: Record<string, unknown>[]; readonly rowCount: number | null }
export interface PgClient { query(text: string, values?: unknown[]): Promise<PgQueryResult>; release(error?: Error | boolean): void }
export interface PgPool { connect(): Promise<PgClient> }
export type PgQuery = (sql: string, values?: unknown[]) => Promise<PgQueryResult>;
type PgPoolCompatibility = Pool extends PgPool ? true : never;
const pgPoolCompatibility: PgPoolCompatibility = true; void pgPoolCompatibility;

export async function runCommandTransaction<T>(
  pool: PgPool,
  runtime27: Runtime27CommandCapability | undefined,
  work: (client: PgClient) => Promise<T>,
  opts?: { readonly onError?: () => void; readonly onFinally?: () => void; readonly errorLabel?: string },
): Promise<T> {
  const client = await pool.connect();
  let began = false, commitAttempted = false, discard: Error | undefined;
  const label = opts?.errorLabel ?? "PostgreSQL";
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); began = true;
    if (runtime27) await runtime27.assertReady(client, "DOCUMENT_COMMAND");
    const result = await work(client);
    if (runtime27) await runtime27.assertReady(client, "DOCUMENT_COMMAND");
    commitAttempted = true; await client.query("COMMIT"); return result;
  } catch (error) {
    opts?.onError?.();
    if (!began || commitAttempted) discard = error instanceof Error ? error : new Error(`${label} transaction failed`);
    if (began && !commitAttempted) try { await client.query("ROLLBACK"); } catch (e) { discard = e instanceof Error ? e : new Error(`${label} rollback failed`); throw new AggregateError([error, e], `${label} transaction and rollback failed; connection discarded`); }
    throw error;
  } finally { opts?.onFinally?.(); client.release(discard); }
}

export interface RepeatableReadSnapshotOptions {
  readonly assertActive: () => void; readonly label?: string; readonly checkAfterQuery?: boolean;
  readonly checkAfterBegin?: boolean; readonly checkAfterCommit?: boolean;
  readonly beforeWork?: (client: PgClient, query: PgQuery) => Promise<void>; readonly onError?: (error: unknown) => void;
}
export async function runRepeatableReadSnapshot<T>(pool: PgPool, options: RepeatableReadSnapshotOptions, work: (query: PgQuery, client: PgClient) => Promise<T>): Promise<T> {
  const { assertActive, label = "Read", checkAfterQuery = false, checkAfterBegin = false, checkAfterCommit = true, beforeWork, onError } = options;
  assertActive(); const client = await pool.connect();
  let began = false, committing = false, committed = false, discard: Error | undefined;
  const query: PgQuery = checkAfterQuery ? async (sql, values = []) => { assertActive(); const r = await client.query(sql, values); assertActive(); return r; } : (sql, values = []) => { assertActive(); return client.query(sql, values); };
  try {
    assertActive(); await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); began = true;
    if (checkAfterBegin) assertActive();
    if (beforeWork) { await beforeWork(client, query); assertActive(); }
    const result = await work(query, client); assertActive(); committing = true; await client.query("COMMIT"); committed = true;
    if (checkAfterCommit) assertActive(); return result;
  } catch (error) {
    if (onError) try { onError(error); } catch {}
    if (!committed && (!began || committing)) discard = error instanceof Error ? error : new Error(`${label} snapshot failed`);
    if (began && !committing) try { await client.query("ROLLBACK"); } catch (e) { discard = e instanceof Error ? e : new Error(`${label} rollback failed`); throw new AggregateError([error, e], `${label} read and rollback failed`); }
    throw error;
  } finally { client.release(discard); }
}
export interface BoundedPostgresConfig {
  readonly target: { readonly host: string; readonly port: number; readonly database: string; readonly user: string; readonly password: string; readonly ssl: false | { readonly rejectUnauthorized: true; readonly ca?: string } };
  readonly max: number; readonly maxPendingAcquisitions: number; readonly connectionTimeoutMillis: number; readonly acquisitionTimeoutMillis: number;
  readonly queryTimeoutMillis: number; readonly statementTimeoutMillis: number; readonly lockTimeoutMillis: number; readonly idleInTransactionTimeoutMillis: number;
  readonly idlePoolTimeoutMillis: number; readonly disposeGraceMillis: number; readonly disposeTimeoutMillis: number;
}
export interface BoundedPostgresResult { readonly rows: Record<string, unknown>[]; readonly rowCount: number | null }
export interface BoundedPostgresClient { query(text: string, values?: unknown[]): Promise<BoundedPostgresResult>; getTransactionStatus?(): string | null; release(error?: Error | boolean): void; readonly connectionIdentity?: object }
export interface PostgresDriverClient extends BoundedPostgresClient { on(event: "error", listener: (error: Error) => void): unknown; removeListener(event: "error", listener: (error: Error) => void): unknown }
export interface PostgresPoolDriver { connect(): Promise<PostgresDriverClient>; end(): Promise<void>; on(event: "error", listener: (error: Error) => void): unknown }
export type BoundedPostgresDriverConfig = PoolConfig & { readonly replication: "false" };
export type PostgresPoolDriverFactory = (config: BoundedPostgresDriverConfig) => PostgresPoolDriver;

type ResourceCode = "PG_INVALID_CONFIG" | "PG_POOL_OVERLOADED" | "PG_POOL_CLOSED" | "PG_ACQUIRE_TIMEOUT" | "PG_ACQUIRE_FAILED" | "PG_CLIENT_CLOSED" | "PG_QUERY_IN_PROGRESS" | "PG_QUERY_FAILED" | "PG_RELEASE_FAILED" | "PG_DISPOSE_FAILED" | "PG_DISPOSE_TIMEOUT";
const messages: Record<ResourceCode, string> = {
  PG_INVALID_CONFIG: "Explicit valid PostgreSQL target and finite resource settings are required",
  PG_POOL_OVERLOADED: "PostgreSQL acquisition capacity is exhausted", PG_POOL_CLOSED: "PostgreSQL pool is closing or closed",
  PG_ACQUIRE_TIMEOUT: "PostgreSQL acquisition deadline exceeded", PG_ACQUIRE_FAILED: "PostgreSQL acquisition failed",
  PG_CLIENT_CLOSED: "PostgreSQL client is no longer available; an in-flight outcome may be unknown",
  PG_QUERY_IN_PROGRESS: "Only one query at a time is supported on a PostgreSQL lease",
  PG_QUERY_FAILED: "PostgreSQL query failed; a write or commit outcome may be unknown",
  PG_RELEASE_FAILED: "PostgreSQL client cleanup failed; capacity remains quarantined",
  PG_DISPOSE_FAILED: "PostgreSQL disposal failed; resource cleanup is not confirmed",
  PG_DISPOSE_TIMEOUT: "PostgreSQL disposal deadline exceeded; resource cleanup is not confirmed",
};
export class PostgresResourceError extends Error { readonly code: ResourceCode; constructor(code: ResourceCode) { super(messages[code]); this.name = "PostgresResourceError"; this.code = code; } }
export class PostgresCommitNotDispatched extends Error { constructor() { super("PostgreSQL commit was refused before dispatch"); this.name = "PostgresCommitNotDispatched"; } }
const sqlStateClasses = new Set("00 01 02 03 08 09 0A 0B 0F 0L 0P 0Z 10 20 21 22 23 24 25 26 27 28 2B 2D 2F 34 38 39 3B 3D 3F 40 42 44 53 54 55 57 58 72 F0 HV P0 XX".split(" "));
export class PostgresQueryError extends Error {
  readonly code: string | undefined; readonly constraint: "customer_code_key" | "supplier_code_key" | undefined;
  constructor(error: unknown) {
    super(messages.PG_QUERY_FAILED); this.name = "PostgresQueryError";
    const r = error && typeof error === "object" ? error as { code?: unknown; constraint?: unknown } : {};
    this.code = typeof r.code === "string" && /^[0-9A-Z]{5}$/.test(r.code) && sqlStateClasses.has(r.code.slice(0, 2)) ? r.code : undefined;
    this.constraint = r.constraint === "customer_code_key" || r.constraint === "supplier_code_key" ? r.constraint : undefined;
  }
}
const int = (v: unknown, min = 1, max = 2147483647): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && !v.includes("\0");
function checkedConfig(c: BoundedPostgresConfig): BoundedPostgresConfig {
  const t = c?.target;
  if (!t || ![t.host, t.database, t.user, t.password].every(nonempty) || !int(t.port, 1, 65535) || !int(c.max) || !int(c.maxPendingAcquisitions, 0)
    || ![c.connectionTimeoutMillis, c.acquisitionTimeoutMillis, c.queryTimeoutMillis, c.statementTimeoutMillis, c.lockTimeoutMillis, c.idleInTransactionTimeoutMillis, c.idlePoolTimeoutMillis, c.disposeTimeoutMillis].every(v => int(v))
    || !int(c.disposeGraceMillis, 0) || c.disposeGraceMillis >= c.disposeTimeoutMillis || c.queryTimeoutMillis <= c.statementTimeoutMillis
    || (t.ssl !== false && (!t.ssl || t.ssl.rejectUnauthorized !== true || (t.ssl.ca !== undefined && !nonempty(t.ssl.ca))))) throw new PostgresResourceError("PG_INVALID_CONFIG");
  return Object.freeze({ ...c, target: Object.freeze({ host: t.host, port: t.port, database: t.database, user: t.user, password: t.password, ssl: t.ssl === false ? false : Object.freeze({ rejectUnauthorized: true as const, ...(t.ssl.ca === undefined ? {} : { ca: t.ssl.ca }) }) }) });
}
const driverConfig = (c: BoundedPostgresConfig): BoundedPostgresDriverConfig => ({
  ...c.target, max: c.max, min: 0, connectionTimeoutMillis: c.connectionTimeoutMillis, idleTimeoutMillis: c.idlePoolTimeoutMillis, statement_timeout: c.statementTimeoutMillis,
  lock_timeout: c.lockTimeoutMillis, idle_in_transaction_session_timeout: c.idleInTransactionTimeoutMillis, query_timeout: c.queryTimeoutMillis, application_name: "naijue-erp",
  client_encoding: "UTF8", sslnegotiation: "postgres", replication: "false", allowExitOnIdle: true, keepAlive: true, pipeline: false,
  options: `-c statement_timeout=${c.statementTimeoutMillis} -c lock_timeout=${c.lockTimeoutMillis} -c idle_in_transaction_session_timeout=${c.idleInTransactionTimeoutMillis} -c jit=off`,
});

interface Acquisition { readonly resolve: (c: BoundedPostgresClient) => void; readonly reject: (e: PostgresResourceError) => void; readonly timer: ReturnType<typeof setTimeout>; settled: boolean }
interface Lease { close(error?: Error | boolean): void }
const queryPhases = { 'sales-detail:header': 'SH', 'sales-detail:header-proof': 'SP', 'sales-detail:lines': 'SL', 'sales-detail:settlements': 'SS', 'sales-origin:inactive-lines': 'SO', 'sales-retained-approval:history': 'SO', 'document-inventory:anchor': 'SO', 'ordinary-detail:ready': 'SD', 'inventory:publication': 'IP', 'inventory:warehouses': 'IW', 'inventory:admission-witness': 'IW', 'inventory:native-admission-witness': 'IW', 'inventory:additional-sku-qualification': 'IW', 'inventory:products': 'IC', 'inventory:sizes': 'IC', 'inventory:skus': 'IC', 'inventory:balances': 'IB', 'inventory:catalog-status': 'IT', 'inventory:catalog-sealed-status': 'IT', 'ordinary-document:revision': 'DR', 'ordinary-document:count:transfers': 'TC', 'ordinary-document:page:transfers': 'TP', 'ordinary-document:maintained-installed': 'TM', 'ordinary-document:maintained-certified': 'TM' } as const;
export type PostgresDiagnosticPhase = 'P' | 'Q' | typeof queryPhases[keyof typeof queryPhases];
export interface PostgresDiagnosticSample { readonly phase: PostgresDiagnosticPhase; readonly elapsedMs: number; readonly pressure?: readonly [activeSlots: number, queued: number, maxSlots: number, maxQueued: number] }
type PostgresObserver = (stage: "POOL_ACQUIRE" | "DB_QUERY", error?: unknown, sample?: PostgresDiagnosticSample) => void;
const queryPhase = (text: string): PostgresDiagnosticPhase => { const tag = /^\s{0,16}\/\* ([a-z:-]{1,63}) \*\//.exec(text.slice(0, 88))?.[1]; return tag && Object.hasOwn(queryPhases, tag) ? queryPhases[tag as keyof typeof queryPhases] : 'Q'; };
const elapsed = (start: number) => Math.min(2147483647, Math.max(0, Math.round(performance.now() - start)));

export class BoundedPostgresPool {
  readonly #config: BoundedPostgresConfig; readonly #driver: PostgresPoolDriver; readonly #queue: Acquisition[] = [];
  readonly #acquiring = new Set<Acquisition>(); readonly #leases = new Set<Lease>();
  #slots = 0; #closing = false; #backgroundFailures = 0; #dispose: Promise<void> | undefined; #checkDisposed: (() => void) | undefined;
  readonly #observer: PostgresObserver | undefined; readonly #rawIdentities = new WeakMap<PostgresDriverClient, object>();
  #observe(stage: "POOL_ACQUIRE" | "DB_QUERY", error?: unknown, sample?: PostgresDiagnosticSample): void { try { this.#observer?.(stage, error, sample); } catch {} }
  constructor(config: BoundedPostgresConfig, createDriver: PostgresPoolDriverFactory = o => new Pool(o), observer?: PostgresObserver) {
    this.#observer = observer; this.#config = checkedConfig(config);
    try { this.#driver = createDriver(driverConfig(this.#config)); this.#driver.on("error", () => { this.#backgroundFailures++; }); }
    catch { throw new PostgresResourceError("PG_INVALID_CONFIG"); }
  }
  get backgroundFailureCount(): number { return this.#backgroundFailures; }
  connect(): Promise<BoundedPostgresClient> {
    this.#observe("POOL_ACQUIRE"); const start = performance.now(), pressure = [this.#slots, this.#queue.length, this.#config.max, this.#config.maxPendingAcquisitions] as const;
    return this.#connect().then(c => { this.#observe("POOL_ACQUIRE", undefined, { phase: 'P', elapsedMs: elapsed(start) }); return c; },
      e => { this.#observe("POOL_ACQUIRE", e, { phase: 'P', elapsedMs: elapsed(start), ...(e instanceof PostgresResourceError && e.code === 'PG_POOL_OVERLOADED' ? { pressure } : {}) }); throw e; });
  }
  #connect(): Promise<BoundedPostgresClient> {
    if (this.#closing) return Promise.reject(new PostgresResourceError("PG_POOL_CLOSED"));
    if (this.#slots >= this.#config.max && this.#queue.length >= this.#config.maxPendingAcquisitions) return Promise.reject(new PostgresResourceError("PG_POOL_OVERLOADED"));
    return new Promise((resolve, reject) => {
      const req: Acquisition = { resolve, reject, settled: false, timer: setTimeout(() => { this.#reject(req, "PG_ACQUIRE_TIMEOUT"); const i = this.#queue.indexOf(req); if (i >= 0) this.#queue.splice(i, 1); }, this.#config.acquisitionTimeoutMillis) };
      if (this.#slots < this.#config.max) this.#acquire(req); else this.#queue.push(req);
    });
  }
  #reject(req: Acquisition, code: ResourceCode): void { if (req.settled) return; req.settled = true; clearTimeout(req.timer); req.reject(new PostgresResourceError(code)); }
  #acquire(req: Acquisition): void {
    this.#slots++; this.#acquiring.add(req);
    Promise.resolve().then(() => { if (this.#closing) throw new PostgresResourceError("PG_POOL_CLOSED"); return this.#driver.connect(); }).then(client => {
      this.#acquiring.delete(req); const lease = this.#lease(client);
      if (req.settled || this.#closing) { this.#reject(req, "PG_POOL_CLOSED"); try { lease.close(true); } catch { this.#backgroundFailures++; } }
      else { req.settled = true; clearTimeout(req.timer); req.resolve(lease.client); }
      this.#checkDisposed?.();
    }, () => { this.#acquiring.delete(req); this.#slots--; this.#reject(req, this.#closing ? "PG_POOL_CLOSED" : "PG_ACQUIRE_FAILED"); this.#pump(); this.#checkDisposed?.(); });
  }
  #pump(): void { while (!this.#closing && this.#slots < this.#config.max && this.#queue.length) { const next = this.#queue.shift()!; if (!next.settled) this.#acquire(next); } }
  #lease(raw: PostgresDriverClient): Lease & { readonly client: BoundedPostgresClient } {
    let identity = this.#rawIdentities.get(raw); if (!identity) { identity = Object.freeze({}); this.#rawIdentities.set(raw, identity); }
    let closed = false, tainted = false, releaseFailure: PostgresResourceError | undefined, rejectQuery: ((e: Error) => void) | undefined;
    const onError = () => { this.#backgroundFailures++; try { lease.close(true); } catch { this.#backgroundFailures++; } };
    const lease = {
      close: (error?: Error | boolean): void => {
        if (closed) { if (releaseFailure) throw releaseFailure; return; }
        closed = true; const inFlight = rejectQuery !== undefined; rejectQuery?.(new PostgresResourceError("PG_CLIENT_CLOSED")); rejectQuery = undefined;
        const discard = Boolean(error) || tainted || inFlight; if (discard) this.#rawIdentities.delete(raw);
        try { raw.release(discard ? true : undefined); }
        catch { releaseFailure = new PostgresResourceError("PG_RELEASE_FAILED"); throw releaseFailure; }
        raw.removeListener("error", onError); this.#leases.delete(lease); this.#slots--; this.#pump(); this.#checkDisposed?.();
      },
      client: {
        query: (text: string, values?: unknown[]): Promise<BoundedPostgresResult> => {
          this.#observe("DB_QUERY");
          if (closed) return Promise.reject(new PostgresResourceError("PG_CLIENT_CLOSED"));
          if (rejectQuery) return Promise.reject(new PostgresResourceError("PG_QUERY_IN_PROGRESS"));
          const phase = queryPhase(text), start = performance.now();
          return new Promise((resolve, reject) => {
            rejectQuery = reject;
            Promise.resolve().then(() => { if (closed) throw new PostgresResourceError("PG_CLIENT_CLOSED"); return raw.query(text, values); }).then(
              r => { if (closed) return; rejectQuery = undefined; this.#observe("DB_QUERY", undefined, { phase, elapsedMs: elapsed(start) }); resolve(r); },
              err => { if (closed) return; rejectQuery = undefined; tainted = true; const safe = new PostgresQueryError(err); this.#observe("DB_QUERY", safe, { phase, elapsedMs: elapsed(start) }); if (!safe.code) try { lease.close(true); } catch { this.#backgroundFailures++; } reject(safe); },
            );
          });
        },
        getTransactionStatus: () => {
          if (closed || rejectQuery !== undefined) return null;
          const src = raw as PostgresDriverClient & { readyForQuery?: unknown; getTransactionStatus?: () => unknown };
          if (src.readyForQuery !== true || typeof src.getTransactionStatus !== 'function') return null;
          const s = src.getTransactionStatus(); return s === 'I' || s === 'T' || s === 'E' ? s : null;
        },
        release: (error?: Error | boolean) => lease.close(error),
        connectionIdentity: identity,
      },
    };
    this.#leases.add(lease); raw.on("error", onError); return lease;
  }
  dispose(): Promise<void> {
    if (this.#dispose) return this.#dispose;
    this.#closing = true; for (const r of [...this.#queue, ...this.#acquiring]) this.#reject(r, "PG_POOL_CLOSED"); this.#queue.length = 0;
    return this.#dispose = new Promise((resolve, reject) => {
      let endDone = false, finished = false;
      const finish = (err?: PostgresResourceError) => { if (finished) return; finished = true; clearTimeout(grace); clearTimeout(deadline); this.#checkDisposed = undefined; if (err) reject(err); else resolve(); };
      const grace = setTimeout(() => { for (const l of this.#leases) try { l.close(true); } catch { this.#backgroundFailures++; } }, this.#config.disposeGraceMillis);
      const deadline = setTimeout(() => finish(new PostgresResourceError("PG_DISPOSE_TIMEOUT")), this.#config.disposeTimeoutMillis);
      this.#checkDisposed = () => { if (endDone && this.#slots === 0) finish(); };
      Promise.resolve().then(() => this.#driver.end()).then(() => { endDone = true; this.#checkDisposed?.(); }, () => { for (const l of this.#leases) try { l.close(true); } catch { this.#backgroundFailures++; } finish(new PostgresResourceError("PG_DISPOSE_FAILED")); });
    });
  }
}
export function moneyToSql(value: MinorAmount): string {
  const magnitude = value < 0n ? -value : value;
  requireDomain(magnitude <= 999999999999999999n, "MONEY_STORAGE_OVERFLOW", "Value exceeds approved decimal(18,2) storage; it must not be rounded or truncated");
  const digits = magnitude.toString().padStart(3, "0");
  return `${value < 0n ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
export function moneyFromSql(value: unknown): MinorAmount {
  requireDomain(typeof value === "string", "INVALID_DATABASE_VALUE", "Exact SQL numeric text is required");
  const amount = decimalToMinor(value, { scale: 2 }); moneyToSql(amount); return amount;
}
export function quantityFromSql(value: unknown): Quantity {
  requireDomain(typeof value === "string", "INVALID_DATABASE_VALUE", "Exact SQL bigint text is required");
  return quantity(value);
}
export function versionToSql(value: Version): number {
  requireDomain(value <= 2147483647, "VERSION_STORAGE_OVERFLOW", "Version exceeds PostgreSQL integer boundary"); return value;
}
export function versionFromSql(value: unknown): Version {
  requireDomain(typeof value === "number", "INVALID_DATABASE_VALUE", "SQL integer version is required");
  return version(versionToSql(version(value)));
}
export const auditJson = (value: unknown): string => JSON.stringify(value, (_k, v: unknown) => typeof v === "bigint" ? v.toString() : v);
export function jsonObject(value: unknown): Record<string, unknown> {
  const decoded: unknown = typeof value === "string" ? JSON.parse(value) : value;
  requireDomain(typeof decoded === "object" && decoded !== null && !Array.isArray(decoded), "INVALID_DATABASE_VALUE", "Expected a JSON object");
  return decoded as Record<string, unknown>;
}
export function stringValue(value: unknown): string { requireDomain(typeof value === "string", "INVALID_DATABASE_VALUE", "Expected database text"); return value; }
export const nullableString = (value: unknown): string | null => value === null ? null : stringValue(value);
export function booleanValue(value: unknown): boolean { requireDomain(typeof value === "boolean", "INVALID_DATABASE_VALUE", "Expected database boolean"); return value; }
export function integerValue(value: unknown): number { requireDomain(typeof value === "number" && Number.isSafeInteger(value), "INVALID_DATABASE_VALUE", "Expected database integer"); return value; }
export const pgId = <K extends EntityKind>(kind: K, v: unknown): EntityId<K> => entityId(kind, stringValue(v));
export const pgNullableId = <K extends EntityKind>(kind: K, v: unknown): EntityId<K> | null => v === null ? null : pgId(kind, v);
export const pgChoice = <T extends string>(v: unknown, choices: readonly T[]): T => { requireDomain(typeof v === "string" && choices.includes(v as T), "INVALID_DATABASE_VALUE", "Unexpected persisted enum value"); return v as T; };
export const pgStamp = (c: string): string => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
export const pgBigCount = (v: unknown): bigint => { requireDomain(typeof v === "string" && /^(0|[1-9]\d*)$/.test(v), "INVALID_DATABASE_VALUE", "Expected integer count"); return BigInt(v); };
const id = pgId, nullableId = pgNullableId, choice = pgChoice;

export const decodeSalesHeader = (r: Record<string, unknown>): SalesHeaderRow => ({
  id: id("sales", r.id), number: stringValue(r.number), businessType: choice(r.business_type, ["SALE", "RETURN", "EXCHANGE"]), businessDate: businessDate(stringValue(r.business_date)),
  hallId: nullableId("hall", r.hall_id), customerId: id("customer", r.customer_id), salespersonId: nullableId("staff", r.salesperson_id), warehouseId: id("warehouse", r.warehouse_id),
  status: choice(r.status, ["DRAFT", "APPROVED", "VOID"]), version: versionFromSql(r.version), grossAmount: moneyFromSql(r.gross_amount), orderDiscount: moneyFromSql(r.order_discount),
  netDue: moneyFromSql(r.net_due), note: nullableString(r.note), responsibleStaffId: nullableId("staff", r.responsible_staff_id), createdByAccountId: nullableId("account", r.created_by_account_id),
  createdHallId: nullableId("hall", r.created_hall_id), createdAt: nullableString(r.created_at), updatedAt: nullableString(r.updated_at), approvedByAccountId: nullableId("account", r.approved_by_account_id), approvedAt: nullableString(r.approved_at),
  ...(r.unified_staff_columns === true ? { createdByStaffId: nullableId("staff", r.created_by_staff_id), approvedByStaffId: nullableId("staff", r.approved_by_staff_id) } : {}),
});
export const decodeSalesLine = (r: Record<string, unknown>): SalesLineRow => ({
  id: id("salesLine", r.id), salesId: id("sales", r.sales_id), lineNo: integerValue(r.line_no), skuId: id("sku", r.sku_id), quantity: quantityFromSql(r.quantity),
  referencePrice: r.reference_price === null ? null : moneyFromSql(r.reference_price), dealPrice: moneyFromSql(r.deal_price),
  pricingRule: r.pricing_rule === null ? null : choice(r.pricing_rule, ["UNIT_PRICE", "DISCOUNT"] as const),
  discountTenths: r.discount_tenths === null ? null : integerValue(r.discount_tenths), zeroConfirmed: r.zero_confirmed === null ? null : booleanValue(r.zero_confirmed),
  lineAmount: moneyFromSql(r.line_amount), allocatedDiscount: r.allocated_discount === null ? null : moneyFromSql(r.allocated_discount),
  isGift: r.is_gift === null ? null : booleanValue(r.is_gift), isCurrent: booleanValue(r.is_current),
  snapshot: { productCode: nullableString(r.product_code_snapshot), productName: nullableString(r.product_name_snapshot), colorName: nullableString(r.color_name_snapshot), fitName: nullableString(r.fit_name_snapshot), sizeName: nullableString(r.size_name_snapshot), barcode: nullableString(r.barcode_snapshot) },
});
export const decodeSalesSettlement = (r: Record<string, unknown>): SalesSettlementRow => ({
  id: id("settlement", r.id), salesId: id("sales", r.sales_id), lineNo: integerValue(r.line_no), paymentAccountId: id("paymentAccount", r.payment_account_id),
  paymentMethodId: nullableId("paymentMethod", r.payment_method_id_snapshot), direction: choice(r.direction, ["RECEIVE", "REFUND"]), amount: moneyFromSql(r.amount),
});
