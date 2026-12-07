import { entityId, type EntityId } from '../../domain/src/index.ts';
import { createHmac, randomBytes, scrypt, timingSafeEqual, pbkdf2, createHash } from 'node:crypto';

export interface AuthenticationAccount {
  readonly accountId: EntityId<"account">; readonly staffId: EntityId<"staff">; readonly loginName: string; readonly staffName?: string;
  readonly passwordHash: string; readonly loginEnabled: boolean; readonly authVersion: number; readonly role: string;
  readonly employmentStatus: string; readonly hallId: EntityId<"hall"> | null; readonly hallEnabled: boolean | null;
}
export interface AuthenticationSession { readonly tokenHash: string; readonly accountId: EntityId<"account">; readonly authVersion: number; readonly createdAt: string; readonly expiresAt: string; readonly revokedAt: string | null }
export interface AuthenticationLoginSnapshot { readonly accountId: EntityId<"account">; readonly loginName: string; readonly passwordHash: string; readonly authVersion: number }
export interface AuthenticationPasswordChangeSnapshot { readonly account: AuthenticationAccount; readonly session: AuthenticationSession }
export interface AuthenticationTransaction {
  findAccountByLogin(loginName: string): Promise<AuthenticationAccount | undefined>;
  getAccount(accountId: EntityId<"account">): Promise<AuthenticationAccount | undefined>;
  getSession(tokenHash: string): Promise<AuthenticationSession | undefined>;
  lockSession(tokenHash: string, accountId: EntityId<"account">): Promise<AuthenticationSession | undefined>;
  insertSession(session: AuthenticationSession): Promise<void>;
  revokeSession(tokenHash: string, revokedAt: string): Promise<void>;
  changePassword(accountId: EntityId<"account">, expectedAuthVersion: number, expectedPasswordHash: string, passwordHash: string, changedAt: string): Promise<boolean>;
}
export interface AuthenticationStore {
  readLoginSnapshot(loginName: string): Promise<AuthenticationLoginSnapshot | undefined>;
  readPasswordChangeSnapshot(tokenHash: string): Promise<AuthenticationPasswordChangeSnapshot | undefined>;
  transaction<T>(work: (tx: AuthenticationTransaction) => Promise<T>, onOutcome?: (known: boolean) => void): Promise<T>;
}
export type AuthenticationLoginTransaction = Pick<AuthenticationTransaction, "getAccount" | "insertSession">;
export interface PasswordCodec { hash(password: string): Promise<string>; verify(password: string, encoded: string): Promise<boolean> }
export type PasswordWorkKind = "login" | "authenticated";
export interface AuthenticationPasswordWork { verify(password: string, encoded: string | undefined, kind: PasswordWorkKind, signal?: AbortSignal): Promise<boolean>; hash(password: string, signal?: AbortSignal): Promise<string> }
export interface AuthenticationPolicy { readonly sessionTtlSeconds: number; readonly activeEmploymentStatuses: readonly string[]; readonly roleHallScopes: Readonly<Record<string, "OPTIONAL_HALL" | "REQUIRED_HALL">>; readonly assertNewPassword: (password: string) => void | Promise<void> }
export interface AuthenticationDependencies {
  readonly store: AuthenticationStore; readonly now: () => string; readonly policy: AuthenticationPolicy; readonly passwords: AuthenticationPasswordWork;
  readonly sessionAdmission?: { acquire(signal?: AbortSignal): Promise<{ assertValid(): void; release(): void; assertOperational?(): Promise<void>; complete?(known: boolean): Promise<void> }> };
}
export interface AuthenticationPrincipal { readonly accountId: EntityId<"account">; readonly staffId: EntityId<"staff">; readonly loginName: string; readonly staffName?: string; readonly role: string; readonly hallId: EntityId<"hall"> | null; readonly authVersion: number }
export function createSourceAuthenticationPolicy(sessionTtlSeconds: number): AuthenticationPolicy {
  return Object.freeze({
    sessionTtlSeconds,
    activeEmploymentStatuses: Object.freeze(["在职"]),
    roleHallScopes: Object.freeze({ ADMIN: "OPTIONAL_HALL", WAREHOUSE: "OPTIONAL_HALL", SALESPERSON: "REQUIRED_HALL" } as const),
    assertNewPassword(password: string): void {
      if (typeof password !== "string" || password.length < 8 || Buffer.byteLength(password, "utf8") > 1024) throw new Error("Password change rejected");
    }
  });
}
const PREFIX = "naijue:scrypt:1:32768:8:1:", FORMAT = /^naijue:scrypt:1:32768:8:1:([0-9a-f]{32}):([0-9a-f]{128})$/;
export const NODE_SCRYPT_DUMMY_HASH = PREFIX + "00000000000000000000000000000000:35b8d4df40dc10ca9506d2a4a8530d7f7f22bb9884793d4f81a0a1038d7c85104f02733bfe02db12f0b2d1d726d1914e41eb74a6d6e3250367e1faa77c417ed0";
export const isNodeScryptPasswordHash = (encoded: string): boolean => typeof encoded === "string" && FORMAT.exec(encoded)?.[0] === encoded;
export function createNodeCredentialRequestTag(secret: Uint8Array): (password: string) => string {
  if (!(secret instanceof Uint8Array) || secret.byteLength !== 32) throw new TypeError("Explicit 32-byte private credential request key required");
  const key = Buffer.from(secret);
  return (password: string): string => {
    if (typeof password !== "string" || !password.length || Buffer.byteLength(password, "utf8") > 1024) throw new TypeError("Bounded credential request input required");
    return createHmac("sha256", key).update("naijue:credential-request-tag:v1\0", "utf8").update(password, "utf8").digest("hex");
  };
}
const derive = (p: string, salt: Buffer): Promise<Buffer> => new Promise((res, rej) => scrypt(p, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, r) => e ? rej(e) : res(r)));
export const createNodeScryptPasswords = (): PasswordCodec => Object.freeze({
  async hash(password: string): Promise<string> {
    if (typeof password !== "string" || !password.length || Buffer.byteLength(password, "utf8") > 1024) throw new TypeError("Password input is unavailable");
    const salt = randomBytes(16), derived = await derive(password, salt);
    try { return `${PREFIX}${salt.toString("hex")}:${derived.toString("hex")}`; } finally { derived.fill(0); salt.fill(0); }
  },
  async verify(password: string, encoded: string): Promise<boolean> {
    if (typeof password !== "string" || !password.length || Buffer.byteLength(password, "utf8") > 1024 || typeof encoded !== "string") return false;
    const m = FORMAT.exec(encoded); if (!m || m[0] !== encoded) return false;
    const expected = Buffer.from(m[2]!, "hex"), actual = await derive(password, Buffer.from(m[1]!, "hex"));
    try { return timingSafeEqual(actual, expected); } finally { actual.fill(0); expected.fill(0); }
  },
});
const ENVELOPE = /^naijue:pbkdf2-sha256:1:(600000|210000):([0-9a-f]{48}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9a-f]{64})$/;
const SALT = /^(?:[0-9a-f]{48}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const isNodeMigratedPasswordHash = (encoded: string): boolean => isNodeScryptPasswordHash(encoded) || (typeof encoded === "string" && ENVELOPE.exec(encoded)?.[0] === encoded);
export function wrapTrustedLegacyCredential(input: { readonly salt: string; readonly hash: string }): string {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 2 || typeof input.salt !== "string" || ![36, 48].includes(input.salt.length) || !SALT.test(input.salt) || typeof input.hash !== "string") throw new TypeError("Unsupported source credential format");
  const modern = /^pbkdf2-sha256:600000:([0-9a-f]{64})$/.exec(input.hash), legacy = /^[0-9a-f]{64}$/.exec(input.hash);
  if (modern?.[0] === input.hash) return `naijue:pbkdf2-sha256:1:600000:${input.salt}:${modern[1]}`;
  if (legacy?.[0] === input.hash) return `naijue:pbkdf2-sha256:1:210000:${input.salt}:${input.hash}`;
  throw new TypeError("Unsupported source credential format");
}
export function createNodeMigratedLegacyPasswords(): PasswordCodec {
  const current = createNodeScryptPasswords();
  return Object.freeze({ hash: current.hash,
    async verify(password: string, encoded: string): Promise<boolean> {
      if (typeof password !== "string" || !password.length || Buffer.byteLength(password, "utf8") > 1024 || typeof encoded !== "string") return false;
      if (encoded.startsWith("naijue:scrypt:")) return current.verify(password, encoded);
      const m = ENVELOPE.exec(encoded); if (!m || m[0] !== encoded) return false;
      const expected = Buffer.from(m[3]!, "hex");
      const actual = await new Promise<Buffer>((res, rej) => pbkdf2(password, m[2]!, m[1] === "600000" ? 600000 : 210000, 32, "sha256", (e, b) => e ? rej(e) : res(b)));
      try { return timingSafeEqual(actual, expected); } finally { actual.fill(0); expected.fill(0); }
    },
  });
}
export class PasswordWorkRejected extends Error {
  readonly code: "PASSWORD_WORK_BUSY" | "AUTHENTICATION_CANCELLED"; readonly retryAfterSeconds: number;
  constructor(code: PasswordWorkRejected["code"], retryAfterSeconds: number) {
    super(code === "PASSWORD_WORK_BUSY" ? "Password work capacity is exhausted" : "Authentication was cancelled");
    this.name = "PasswordWorkRejected"; this.code = code; this.retryAfterSeconds = retryAfterSeconds;
  }
}
export const assertAuthenticationActive = (signal?: AbortSignal): void => { if (signal?.aborted) throw new PasswordWorkRejected("AUTHENTICATION_CANCELLED", 0); };
export interface PasswordWorkGate { run<T>(kind: PasswordWorkKind, work: () => Promise<T>, signal?: AbortSignal): Promise<T> }
export function createPasswordWorkGate(options: { readonly maxConcurrent: number; readonly maxAnonymous: number; readonly retryAfterSeconds: number; readonly maxQueue?: number; readonly queueTimeoutMillis?: number }): PasswordWorkGate {
  const maxQueue = options?.maxQueue ?? 0, queueTimeoutMillis = options?.queueTimeoutMillis ?? 2000;
  if (![options?.maxConcurrent, options?.maxAnonymous, options?.retryAfterSeconds].every(v => Number.isSafeInteger(v) && v > 0) || options.maxAnonymous > options.maxConcurrent || !Number.isSafeInteger(maxQueue) || maxQueue < 0 || !Number.isSafeInteger(queueTimeoutMillis) || queueTimeoutMillis <= 0) throw new TypeError("Explicit finite password work budgets required");
  const { maxConcurrent, maxAnonymous, retryAfterSeconds } = options; let active = 0, anonymous = 0;
  type Waiter = { readonly kind: PasswordWorkKind; readonly grant: () => void; readonly cleanup: () => void };
  const waiters: Waiter[] = [];
  const canStart = (kind: PasswordWorkKind) => active < maxConcurrent && (kind !== "login" || anonymous < maxAnonymous);
  const acquire = (kind: PasswordWorkKind) => { active++; if (kind === "login") anonymous++; };
  const drain = () => {
    for (let i = 0; i < waiters.length;) {
      const w = waiters[i]!;
      if (canStart(w.kind)) { waiters.splice(i, 1); w.cleanup(); acquire(w.kind); w.grant(); continue; }
      i++;
    }
  };
  const wait = (kind: PasswordWorkKind, signal?: AbortSignal): Promise<void> => {
    if (maxQueue === 0 || waiters.length >= maxQueue) return Promise.reject(new PasswordWorkRejected("PASSWORD_WORK_BUSY", retryAfterSeconds));
    return new Promise<void>((resolve, reject) => {
      const remove = () => { const idx = waiters.indexOf(entry); if (idx < 0) return false; waiters.splice(idx, 1); return true; };
      const onAbort = () => { if (!remove()) return; entry.cleanup(); reject(new PasswordWorkRejected("AUTHENTICATION_CANCELLED", 0)); };
      const timer = setTimeout(() => { if (!remove()) return; entry.cleanup(); reject(new PasswordWorkRejected("PASSWORD_WORK_BUSY", retryAfterSeconds)); }, queueTimeoutMillis);
      timer.unref?.();
      const entry: Waiter = { kind, grant: resolve, cleanup() { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); } };
      signal?.addEventListener("abort", onAbort, { once: true }); waiters.push(entry);
    });
  };
  return Object.freeze({ async run<T>(kind: PasswordWorkKind, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!["login", "authenticated"].includes(kind) || typeof work !== "function") throw new TypeError("Explicit password work category required");
    assertAuthenticationActive(signal);
    if (canStart(kind)) acquire(kind); else await wait(kind, signal);
    try { const r = await work(); assertAuthenticationActive(signal); return r; } finally { active--; if (kind === "login") anonymous--; drain(); }
  } });
}
export function createAuthenticationPasswordWork(raw: PasswordCodec, gate: PasswordWorkGate, options: { readonly supports: (encoded: string) => boolean; readonly dummyHash: string }): AuthenticationPasswordWork {
  if (typeof raw?.hash !== "function" || typeof raw?.verify !== "function" || typeof gate?.run !== "function" || typeof options?.supports !== "function" || !options.supports(options.dummyHash)) throw new TypeError("Explicit codec, shared work gate and supported fixed dummy required");
  return Object.freeze({
    async verify(password: string, encoded: string | undefined, kind: PasswordWorkKind, signal?: AbortSignal) {
      const supported = typeof encoded === "string" && options.supports(encoded);
      return (await gate.run(kind, () => raw.verify(password, supported ? encoded : options.dummyHash), signal)) && supported;
    },
    hash: (password: string, signal?: AbortSignal) => gate.run("authenticated", () => raw.hash(password), signal),
  });
}
export const gatePasswordCodec = (raw: PasswordCodec, gate: PasswordWorkGate, kind: PasswordWorkKind): PasswordCodec => Object.freeze({
  hash: (password: string) => gate.run(kind, () => raw.hash(password)),
  verify: (password: string, encoded: string) => gate.run(kind, () => raw.verify(password, encoded)),
});
export class AuthenticationError extends Error {
  readonly code: "INVALID_AUTH_INPUT" | "INVALID_CREDENTIALS" | "UNAUTHENTICATED" | "PASSWORD_REJECTED";
  constructor(code: AuthenticationError["code"]) {
    super(code === "INVALID_AUTH_INPUT" ? "Authentication input is invalid" : code === "PASSWORD_REJECTED" ? "Password change was rejected" : "Authentication required");
    this.name = "AuthenticationError"; this.code = code;
  }
}
export function sessionTokenHash(token: string): string | null {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token) || Buffer.from(token, "base64url").toString("base64url") !== token) return null;
  return createHash("sha256").update("naijue-erp:session:v1:").update(token).digest("hex");
}
const passwordInput = (v: string): void => { if (typeof v !== "string" || v.length === 0 || Buffer.byteLength(v, "utf8") > 1024) throw new AuthenticationError("INVALID_AUTH_INPUT"); };
const timestamp = (v: string): number => { const ms = Date.parse(v); if (typeof v !== "string" || !Number.isFinite(ms) || new Date(ms).toISOString() !== v) throw new Error("Trusted authentication clock/storage returned an invalid timestamp"); return ms; };

export interface AuthenticationService {
  login(loginName: string, password: string, signal?: AbortSignal): Promise<{ readonly token: string; readonly principal: AuthenticationPrincipal; readonly expiresAt: string }>;
  resolve(token: string): Promise<AuthenticationPrincipal | null>;
  logout(token: string): Promise<void>;
  changeOwnPassword(token: string, currentPassword: string, newPassword: string, signal?: AbortSignal): Promise<void>;
}

export function createAuthenticationService(dependencies: AuthenticationDependencies): AuthenticationService {
  const { store, now, policy, passwords, sessionAdmission } = dependencies ?? {};
  if (typeof store?.transaction !== "function" || typeof store?.readLoginSnapshot !== "function" || typeof store?.readPasswordChangeSnapshot !== "function"
    || typeof now !== "function" || typeof passwords?.hash !== "function" || typeof passwords?.verify !== "function"
    || typeof policy?.assertNewPassword !== "function" || !Number.isSafeInteger(policy?.sessionTtlSeconds) || policy.sessionTtlSeconds <= 0
    || !Array.isArray(policy.activeEmploymentStatuses) || policy.activeEmploymentStatuses.length === 0 || policy.activeEmploymentStatuses.some(s => typeof s !== "string" || !s)
    || !policy.roleHallScopes || typeof policy.roleHallScopes !== "object" || Object.keys(policy.roleHallScopes).length === 0
    || Object.entries(policy.roleHallScopes).some(([r, s]) => !r || !["OPTIONAL_HALL", "REQUIRED_HALL"].includes(s)))
    throw new TypeError("Authentication requires explicit trusted storage, clock, password codec, and complete policy");
  const ttlMs = policy.sessionTtlSeconds * 1000;
  if (!Number.isSafeInteger(ttlMs)) throw new TypeError("Authentication session lifetime is invalid");
  if (sessionAdmission !== undefined && typeof sessionAdmission.acquire !== "function") throw new TypeError("Explicit session capacity admission required");
  const statuses = new Set(policy.activeEmploymentStatuses), scopes = new Map(Object.entries(policy.roleHallScopes));
  const clock = () => { const text = now(); return { text, milliseconds: timestamp(text) }; };
  const sameCred = (cur: AuthenticationAccount, snap: AuthenticationLoginSnapshot) => cur.accountId === snap.accountId && cur.loginName === snap.loginName && cur.passwordHash === snap.passwordHash && cur.authVersion === snap.authVersion;
  const principal = (a: Omit<AuthenticationAccount, "passwordHash">): AuthenticationPrincipal | null => {
    const scope = scopes.get(a.role);
    if (a.loginEnabled !== true || !statuses.has(a.employmentStatus) || !Number.isSafeInteger(a.authVersion) || a.authVersion < 1 || !scope || (scope === "REQUIRED_HALL" && a.hallId === null) || (a.hallId !== null ? a.hallEnabled !== true : a.hallEnabled !== null) || typeof a.loginName !== "string" || !a.loginName) return null;
    try {
      const hasStaff = Object.hasOwn(a, "staffName"), staffName = a.staffName;
      if (hasStaff && (typeof staffName !== "string" || !staffName.trim() || staffName.includes("\0"))) return null;
      return Object.freeze({ accountId: entityId("account", a.accountId), staffId: entityId("staff", a.staffId), loginName: a.loginName, role: a.role, hallId: a.hallId === null ? null : entityId("hall", a.hallId), authVersion: a.authVersion, ...(hasStaff && typeof staffName === "string" ? { staffName } : {}) });
    } catch { return null; }
  };
  const validSession = (s: AuthenticationSession, a: Pick<AuthenticationAccount, "accountId" | "authVersion">, hash: string) => {
    const { milliseconds } = clock();
    return s.tokenHash === hash && s.accountId === a.accountId && s.revokedAt === null && s.authVersion === a.authVersion && timestamp(s.createdAt) <= milliseconds && timestamp(s.expiresAt) > milliseconds && timestamp(s.expiresAt) > timestamp(s.createdAt);
  };
  async function sessionAccount(tx: AuthenticationTransaction, hash: string): Promise<{ account: AuthenticationAccount; principal: AuthenticationPrincipal } | null> {
    const initial = await tx.getSession(hash); if (!initial || initial.tokenHash !== hash || initial.revokedAt !== null) return null;
    const account = await tx.getAccount(initial.accountId); if (!account || account.accountId !== initial.accountId) return null;
    const session = await tx.lockSession(hash, account.accountId);
    if (!session || !validSession(session, account, hash)) return null;
    const identity = principal(account); return identity ? { account, principal: identity } : null;
  }
  return Object.freeze({
    async login(loginName: string, password: string, signal?: AbortSignal) {
      if (typeof loginName !== "string" || !loginName || Buffer.byteLength(loginName, "utf8") > 256) throw new AuthenticationError("INVALID_AUTH_INPUT");
      passwordInput(password); assertAuthenticationActive(signal);
      const snapshot = await store.readLoginSnapshot(loginName); assertAuthenticationActive(signal);
      const verified = await passwords.verify(password, snapshot?.passwordHash, "login", signal);
      if (!snapshot || snapshot.loginName !== loginName || !verified) throw new AuthenticationError("INVALID_CREDENTIALS");
      assertAuthenticationActive(signal);
      let knownOutcome = true, trackOutcome = false;
      const capacity = await sessionAdmission?.acquire(signal).catch(e => { assertAuthenticationActive(signal); throw e; });
      trackOutcome = typeof capacity?.complete === "function";
      try {
        if (capacity?.assertOperational) await capacity.assertOperational();
        assertAuthenticationActive(signal); capacity?.assertValid();
        const runTx = <T>(w: (tx: AuthenticationTransaction) => Promise<T>) => trackOutcome ? store.transaction(tx => { knownOutcome = false; return w(tx); }, k => { knownOutcome = k; }) : store.transaction(w);
        const result = await runTx(async tx => {
          assertAuthenticationActive(signal);
          const account = await tx.getAccount(snapshot.accountId), identity = account && account.loginName === loginName ? principal(account) : null;
          if (!account || !identity || !sameCred(account, snapshot)) throw new AuthenticationError("INVALID_CREDENTIALS");
          assertAuthenticationActive(signal);
          const time = clock(), expiresAt = new Date(time.milliseconds + ttlMs).toISOString(), token = randomBytes(32).toString("base64url");
          capacity?.assertValid();
          await tx.insertSession({ tokenHash: sessionTokenHash(token)!, accountId: identity.accountId, authVersion: identity.authVersion, createdAt: time.text, expiresAt, revokedAt: null });
          assertAuthenticationActive(signal); capacity?.assertValid();
          return { token, principal: identity, expiresAt };
        });
        knownOutcome = true; return result;
      } finally { if (capacity?.complete) await capacity.complete(knownOutcome); else capacity?.release(); }
    },
    async resolve(token: string) { const h = sessionTokenHash(token); return h ? store.transaction(async tx => (await sessionAccount(tx, h))?.principal ?? null) : null; },
    async logout(token: string) { const h = sessionTokenHash(token); if (!h) return; const t = clock(); await store.transaction(tx => tx.revokeSession(h, t.text)); },
    async changeOwnPassword(token: string, currentPassword: string, newPassword: string, signal?: AbortSignal) {
      passwordInput(currentPassword); passwordInput(newPassword);
      const hash = sessionTokenHash(token); if (!hash) throw new AuthenticationError("UNAUTHENTICATED");
      assertAuthenticationActive(signal);
      const snapshot = await store.readPasswordChangeSnapshot(hash); assertAuthenticationActive(signal);
      if (!snapshot || !validSession(snapshot.session, snapshot.account, hash) || !principal(snapshot.account)) throw new AuthenticationError("UNAUTHENTICATED");
      if (!await passwords.verify(currentPassword, snapshot.account.passwordHash, "authenticated", signal)) throw new AuthenticationError("INVALID_CREDENTIALS");
      try { await policy.assertNewPassword(newPassword); } catch { throw new AuthenticationError("PASSWORD_REJECTED"); }
      assertAuthenticationActive(signal);
      const passwordHash = await passwords.hash(newPassword, signal); assertAuthenticationActive(signal);
      await store.transaction(async tx => {
        assertAuthenticationActive(signal);
        const found = await sessionAccount(tx, hash);
        if (!found || !sameCred(found.account, snapshot.account) || found.account.staffId !== snapshot.account.staffId || found.account.role !== snapshot.account.role || found.account.hallId !== snapshot.account.hallId || found.account.hallEnabled !== snapshot.account.hallEnabled || found.account.employmentStatus !== snapshot.account.employmentStatus || found.account.loginEnabled !== snapshot.account.loginEnabled) throw new AuthenticationError("UNAUTHENTICATED");
        assertAuthenticationActive(signal);
        if (!await tx.changePassword(found.account.accountId, found.account.authVersion, found.account.passwordHash, passwordHash, clock().text)) throw new AuthenticationError("UNAUTHENTICATED");
        assertAuthenticationActive(signal);
      });
    },
  });
}
