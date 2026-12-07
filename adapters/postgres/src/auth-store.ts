import type { AuthenticationAccount, AuthenticationLoginSnapshot, AuthenticationPasswordChangeSnapshot, AuthenticationSession, AuthenticationStore, AuthenticationTransaction } from "../../../packages/authentication/src/index.ts";
import { entityId, type EntityId } from "../../../packages/domain/src/index.ts";
import { requireDomain } from "../../../packages/domain/src/index.ts";
import { PostgresCommitNotDispatched } from "./pg-core.ts";
import { booleanValue, integerValue, nullableString, stringValue } from "./pg-core.ts";
import type { PgClient, PgPool, PgQueryResult } from "./pg-core.ts";

export type PgAuthenticationResult = PgQueryResult;
export type PgAuthenticationClient = PgClient;
export type PgAuthenticationPool = PgPool;
const stamp = (c: string): string => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const ACCOUNT = `SELECT a.id AS account_id, a.staff_id, a.login_name, a.password_hash, a.login_enabled, a.auth_version, s.role, s.employment_status, s.hall_id, s.name AS staff_name FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id`;
const decodeLoginSnapshot = (r: Record<string, unknown>): AuthenticationLoginSnapshot => ({ accountId: entityId('account', stringValue(r.account_id)), loginName: stringValue(r.login_name), passwordHash: stringValue(r.password_hash), authVersion: integerValue(r.auth_version) });
function decodeAccount(r: Record<string, unknown>): AuthenticationAccount {
  const staffName = Object.hasOwn(r, "staff_name") ? stringValue(r.staff_name) : undefined;
  requireDomain(staffName === undefined || (staffName.trim().length > 0 && !staffName.includes("\0")), "INVALID_DATABASE_VALUE", "Employee display name required");
  return { accountId: entityId("account", stringValue(r.account_id)), staffId: entityId("staff", stringValue(r.staff_id)), loginName: stringValue(r.login_name), passwordHash: stringValue(r.password_hash), loginEnabled: booleanValue(r.login_enabled), authVersion: integerValue(r.auth_version), role: stringValue(r.role), employmentStatus: stringValue(r.employment_status), hallId: r.hall_id === null ? null : entityId("hall", stringValue(r.hall_id)), hallEnabled: r.hall_enabled === null ? null : booleanValue(r.hall_enabled), ...(staffName === undefined ? {} : { staffName }) };
}
const decodeSession = (r: Record<string, unknown>): AuthenticationSession => ({ tokenHash: stringValue(r.token_hash), accountId: entityId("account", stringValue(r.account_id)), authVersion: integerValue(r.auth_version), createdAt: stringValue(r.created_at), expiresAt: stringValue(r.expires_at), revokedAt: nullableString(r.revoked_at) });

export class PostgresAuthenticationStore implements AuthenticationStore {
  private readonly pool: PgAuthenticationPool;
  constructor(pool: PgAuthenticationPool) { if (typeof pool?.connect !== "function") throw new TypeError("Authentication requires PostgreSQL pool"); this.pool = pool; }
  private async snapshot<T>(sql: string, values: unknown[], decode: (row: Record<string, unknown>) => T): Promise<T | undefined> {
    const client = await this.pool.connect(); let discard: Error | undefined;
    try { const r = await client.query(sql, values); requireDomain(r.rows.length <= 1, 'INVALID_DATABASE_VALUE', 'Unique authentication snapshot required'); return r.rows[0] ? decode(r.rows[0]) : undefined; }
    catch (error) { discard = error instanceof Error ? error : Error('Auth snapshot failed'); throw error; }
    finally { client.release(discard); }
  }
  readLoginSnapshot(loginName: string): Promise<AuthenticationLoginSnapshot | undefined> {
    return this.snapshot(`/* auth:login-snapshot */ SELECT id AS account_id,login_name,password_hash,auth_version FROM naijue_erp.user_account WHERE login_name=$1`, [loginName], decodeLoginSnapshot);
  }
  readPasswordChangeSnapshot(tokenHash: string): Promise<AuthenticationPasswordChangeSnapshot | undefined> {
    return this.snapshot(`/* auth:password-snapshot */ SELECT a.id AS account_id,a.staff_id,a.login_name,a.password_hash,a.login_enabled,a.auth_version,s.role,s.employment_status,s.hall_id,s.name AS staff_name,h.enabled AS hall_enabled,se.token_hash,se.account_id AS session_account_id,se.auth_version AS session_auth_version,${stamp('se.created_at')} AS created_at,${stamp('se.expires_at')} AS expires_at,${stamp('se.revoked_at')} AS revoked_at FROM naijue_erp.auth_session se JOIN naijue_erp.user_account a ON a.id=se.account_id JOIN naijue_erp.staff s ON s.id=a.staff_id LEFT JOIN naijue_erp.hall h ON h.id=s.hall_id WHERE se.token_hash=$1`, [tokenHash], r => ({ account: decodeAccount({ ...r, hall_enabled: r.hall_id === null ? null : r.hall_enabled ?? false }), session: decodeSession({ ...r, account_id: r.session_account_id, auth_version: r.session_auth_version }) }));
  }
  async transaction<T>(work: (tx: AuthenticationTransaction) => Promise<T>, onOutcome?: (known: boolean) => void): Promise<T> {
    const client = await this.pool.connect(), tx = new PostgresAuthenticationTransaction(client);
    let began = false, commitAttempted = false, known = true, discard: Error | undefined, refusedBeforeDispatch = false;
    try {
      await client.query("BEGIN ISOLATION LEVEL READ COMMITTED"); began = true;
      const result = await work(tx); tx.close(); commitAttempted = true; known = false;
      await client.query("COMMIT"); known = true; return result;
    } catch (error) {
      tx.close(); refusedBeforeDispatch = commitAttempted && error instanceof PostgresCommitNotDispatched;
      if (!began || commitAttempted) discard = error instanceof Error ? error : new Error("Auth transaction failed");
      if (began && (!commitAttempted || refusedBeforeDispatch)) try { await client.query("ROLLBACK"); known = true; } catch (e) { known = false; discard = e instanceof Error ? e : new Error("Auth rollback failed"); throw new AggregateError([error, e], "Auth transaction and rollback failed"); }
      throw error;
    } finally { try { client.release(discard); if (refusedBeforeDispatch && discard) known = true; } finally { onOutcome?.(known); } }
  }
}

class PostgresAuthenticationTransaction implements AuthenticationTransaction {
  private active = true; private readonly client: Pick<PgAuthenticationClient, 'query'>; private readonly loaded = new Map<string, AuthenticationAccount>();
  constructor(client: Pick<PgAuthenticationClient, 'query'>) { this.client = client; }
  close(): void { this.active = false; }
  private query(text: string, values: unknown[] = []): Promise<PgAuthenticationResult> { if (!this.active) throw new Error("Auth transaction closed"); return this.client.query(text, values); }
  private async account(where: string, value: string): Promise<AuthenticationAccount | undefined> {
    const row = (await this.query(`${ACCOUNT} WHERE ${where} = $1 FOR UPDATE OF a, s`, [value])).rows[0]; if (!row) return undefined;
    const hall = row.hall_id === null ? undefined : (await this.query("SELECT enabled FROM naijue_erp.hall WHERE id = $1 FOR SHARE", [row.hall_id])).rows[0];
    const account = decodeAccount({ ...row, hall_enabled: row.hall_id === null ? null : hall?.enabled ?? false });
    this.loaded.set(account.accountId, account); return account;
  }
  findAccountByLogin(loginName: string): Promise<AuthenticationAccount | undefined> { return this.account("a.login_name", loginName); }
  getAccount(accountId: EntityId<"account">): Promise<AuthenticationAccount | undefined> { return this.account("a.id", accountId); }
  async getSession(tokenHash: string): Promise<AuthenticationSession | undefined> {
    const row = (await this.query(`SELECT token_hash, account_id, auth_version, ${stamp("created_at")} AS created_at, ${stamp("expires_at")} AS expires_at, ${stamp("revoked_at")} AS revoked_at FROM naijue_erp.auth_session WHERE token_hash = $1`, [tokenHash])).rows[0];
    return row ? decodeSession(row) : undefined;
  }
  async lockSession(tokenHash: string, accountId: EntityId<"account">): Promise<AuthenticationSession | undefined> {
    if (!this.loaded.has(accountId)) throw new Error("Lock owning account first");
    const row = (await this.query(`SELECT token_hash, account_id, auth_version, ${stamp("created_at")} AS created_at, ${stamp("expires_at")} AS expires_at, ${stamp("revoked_at")} AS revoked_at FROM naijue_erp.auth_session WHERE token_hash = $1 AND account_id = $2 FOR UPDATE`, [tokenHash, accountId])).rows[0];
    return row ? decodeSession(row) : undefined;
  }
  async insertSession(s: AuthenticationSession): Promise<void> {
    if (this.loaded.get(s.accountId)?.authVersion !== s.authVersion) throw new Error("Locked current account required");
    if ((await this.query(`INSERT INTO naijue_erp.auth_session (token_hash, account_id, auth_version, created_at, expires_at, revoked_at) VALUES ($1,$2,$3,$4,$5,$6)`, [s.tokenHash, s.accountId, s.authVersion, s.createdAt, s.expiresAt, s.revokedAt])).rowCount !== 1) throw new Error("Session insert failed");
  }
  async revokeSession(tokenHash: string, revokedAt: string): Promise<void> {
    await this.query("UPDATE naijue_erp.auth_session SET revoked_at = COALESCE(revoked_at, $2) WHERE token_hash = $1", [tokenHash, revokedAt]);
  }
  async changePassword(accountId: EntityId<"account">, expectedAuthVersion: number, expectedPasswordHash: string, passwordHash: string, changedAt: string): Promise<boolean> {
    const account = this.loaded.get(accountId);
    if (!account || account.authVersion !== expectedAuthVersion || account.passwordHash !== expectedPasswordHash) throw new Error("Locked current account required");
    const r = await this.query(`UPDATE naijue_erp.user_account SET password_hash = $4, auth_version = auth_version + 1, version = version + 1, updated_at = $5 WHERE id = $1 AND auth_version = $2 AND password_hash = $3`, [accountId, expectedAuthVersion, expectedPasswordHash, passwordHash, changedAt]);
    if (r.rowCount !== 1) return false;
    await this.query("UPDATE naijue_erp.auth_session SET revoked_at = COALESCE(revoked_at, $2) WHERE account_id = $1", [accountId, changedAt]);
    this.loaded.delete(accountId); return true;
  }
}
