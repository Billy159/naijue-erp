import { createHash, randomBytes } from "node:crypto";
import { entityId } from "../../domain/src/values.ts";
import { primaryStaffRole, tryNormalizeStaffRoles } from "../../domain/src/roles.ts";
import type { AuthenticationAccount, AuthenticationDependencies, AuthenticationLoginSnapshot, AuthenticationPrincipal, AuthenticationSession, AuthenticationTransaction, AuthenticationLoginTransaction } from "./ports.ts";
import { assertAuthenticationActive } from './password-work-gate.ts';
export class AuthenticationError extends Error {
  readonly code: "INVALID_AUTH_INPUT" | "INVALID_CREDENTIALS" | "UNAUTHENTICATED" | "PASSWORD_REJECTED" | "DEFAULT_PASSWORD_FORBIDDEN" | "PASSWORD_UNCHANGED";
  constructor(code: AuthenticationError["code"]) {
    super(code === "DEFAULT_PASSWORD_FORBIDDEN" ? "新密码不能使用默认初始密码 12345678" : code === "PASSWORD_UNCHANGED" ? "新密码不能与原密码相同" : code === "INVALID_AUTH_INPUT" ? "Authentication input is invalid" : code === "PASSWORD_REJECTED" ? "Password change was rejected" : "Authentication required");
    this.name = "AuthenticationError"; this.code = code;
  }
}
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export function sessionTokenHash(token: string): string | null {
  if (typeof token !== "string" || !TOKEN.test(token) || Buffer.from(token, "base64url").toString("base64url") !== token) return null;
  return createHash("sha256").update("naijue-erp:session:v1:").update(token).digest("hex");
}
function passwordInput(value: string): void {
  if (typeof value !== "string" || value.length === 0 || Buffer.byteLength(value, "utf8") > 1024) throw new AuthenticationError("INVALID_AUTH_INPUT");
}
function timestamp(value: string): number {
  const parsed = Date.parse(value);
  if (typeof value !== "string" || !Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) throw new Error("Trusted authentication clock/storage returned an invalid timestamp");
  return parsed;
}
export interface AuthenticationService {
  login(loginName: string, password: string, signal?: AbortSignal): Promise<{ readonly token: string; readonly principal: AuthenticationPrincipal; readonly expiresAt: string }>;
  resolve(token: string): Promise<AuthenticationPrincipal | null>;
  logout(token: string): Promise<void>;
  changeOwnPassword(token: string, currentPassword: string | undefined, newPassword: string, signal?: AbortSignal): Promise<LoginResult | void>;
}
export function createAuthenticationService(dependencies: AuthenticationDependencies): AuthenticationService {
  const service=buildAuthenticationService(dependencies);
  return Object.freeze({login:service.login,resolve:service.resolve,logout:service.logout,changeOwnPassword:service.changeOwnPassword});
}
type LoginResult = { readonly token: string; readonly principal: AuthenticationPrincipal; readonly expiresAt: string };
interface LoginPorts {
  readSnapshot(loginName: string): Promise<AuthenticationLoginSnapshot | undefined>;
  locked<T>(work: (tx: AuthenticationLoginTransaction) => Promise<T>): Promise<T>;
  admitted(work: (assertValid: () => void) => Promise<LoginResult>, signal?: AbortSignal): Promise<LoginResult>;
  expected?(principal: AuthenticationPrincipal, account: AuthenticationAccount): boolean;
}
async function loginWithPorts(dependencies: Pick<AuthenticationDependencies,'passwords'>, rules: ReturnType<typeof authenticationRules>,
  ports: LoginPorts, loginName: string, password: string, signal?: AbortSignal): Promise<LoginResult> {
  if (typeof loginName !== "string" || !loginName || Buffer.byteLength(loginName, "utf8") > 256) throw new AuthenticationError("INVALID_AUTH_INPUT");
  passwordInput(password);
  assertAuthenticationActive(signal);
  const snapshot=await ports.readSnapshot(loginName);
  assertAuthenticationActive(signal);
  const verified=await dependencies.passwords.verify(password,snapshot?.passwordHash,'login',signal);
  if (!snapshot || snapshot.loginName!==loginName || !verified) throw new AuthenticationError('INVALID_CREDENTIALS');
  assertAuthenticationActive(signal);
  return ports.admitted(async assertValid=>{
    assertAuthenticationActive(signal);assertValid();
    return ports.locked(async tx=>{
      assertAuthenticationActive(signal);
      const account=await tx.getAccount(snapshot.accountId);
      const identity=account&&account.loginName===loginName?rules.principal(account):null;
      if (!account || !identity || !rules.sameCredential(account,snapshot) || ports.expected&&!ports.expected(identity,account)) throw new AuthenticationError("INVALID_CREDENTIALS");
      assertAuthenticationActive(signal);
      const time=rules.clock(),expiresAt=new Date(time.milliseconds+rules.ttlMilliseconds).toISOString();
      const token=randomBytes(32).toString("base64url");
      const row:AuthenticationSession={tokenHash:sessionTokenHash(token)!,accountId:identity.accountId,authVersion:identity.authVersion,
        createdAt:time.text,expiresAt,revokedAt:null};
      assertValid();await tx.insertSession(row);assertAuthenticationActive(signal);assertValid();
      return {token,principal:identity,expiresAt};
    });
  },signal);
}
function authenticationRules(dependencies: Pick<AuthenticationDependencies, "now" | "policy" | "passwords">) {
  const policy = dependencies?.policy;
  if (typeof dependencies?.now !== "function"
    || typeof dependencies?.passwords?.hash !== "function" || typeof dependencies?.passwords?.verify !== "function"
    || typeof policy?.assertNewPassword !== "function" || !Number.isSafeInteger(policy?.sessionTtlSeconds) || policy.sessionTtlSeconds <= 0
    || !Array.isArray(policy.activeEmploymentStatuses) || policy.activeEmploymentStatuses.length === 0
    || policy.activeEmploymentStatuses.some(status => typeof status !== "string" || !status)
    || !policy.roleHallScopes || typeof policy.roleHallScopes !== "object" || Object.keys(policy.roleHallScopes).length === 0
    || Object.entries(policy.roleHallScopes).some(([role, scope]) => !role || !["OPTIONAL_HALL", "REQUIRED_HALL"].includes(scope))) {
    throw new TypeError("Authentication requires explicit trusted storage, clock, password codec, and complete policy");
  }
  const employmentStatuses = new Set(policy.activeEmploymentStatuses);
  const roleHallScopes = new Map(Object.entries(policy.roleHallScopes));
  const ttlMilliseconds = policy.sessionTtlSeconds * 1000;
  if (!Number.isSafeInteger(ttlMilliseconds)) throw new TypeError("Authentication session lifetime is invalid");
  const assertNewPassword = policy.assertNewPassword;
  const {now} = dependencies;
  const clock = (): { text: string; milliseconds: number } => { const text = now(); return { text, milliseconds: timestamp(text) }; };
  const sameCredential = (current: AuthenticationAccount, snapshot: AuthenticationLoginSnapshot): boolean => current.accountId === snapshot.accountId
    && current.loginName === snapshot.loginName && current.passwordHash === snapshot.passwordHash && current.authVersion === snapshot.authVersion;
  const sessionCurrent = (session: AuthenticationSession, account: Pick<AuthenticationAccount, "accountId" | "authVersion">, hash: string): boolean => {
    const {milliseconds} = clock();
    return session.tokenHash === hash && session.accountId === account.accountId && session.revokedAt === null
      && session.authVersion === account.authVersion && timestamp(session.createdAt) <= milliseconds
      && timestamp(session.expiresAt) > milliseconds && timestamp(session.expiresAt) > timestamp(session.createdAt);
  };
  function principal(account: Omit<AuthenticationAccount, 'passwordHash'>): AuthenticationPrincipal | null {
    if (account.loginEnabled !== true || !employmentStatuses.has(account.employmentStatus) || !Number.isSafeInteger(account.authVersion) || account.authVersion < 1) return null;
    const rawRoles = Array.isArray(account.roles) && account.roles.length > 0 ? account.roles : [account.role];
    const normalized = tryNormalizeStaffRoles(rawRoles);
    const roles: readonly string[] = normalized ?? (rawRoles.length > 0 && rawRoles.every(r => typeof r === "string" && r.length > 0) ? Object.freeze([...new Set(rawRoles)]) : []);
    if (roles.length === 0) return null;
    let requiresHall = false;
    for (const r of roles) {
      const scope = roleHallScopes.get(r);
      if (!scope) return null;
      if (scope === "REQUIRED_HALL") requiresHall = true;
    }
    if ((requiresHall && account.hallId === null)
      || (account.hallId !== null && account.hallEnabled !== true)
      || (account.hallId === null && account.hallEnabled !== null)) return null;
    try {
      if (typeof account.loginName !== "string" || !account.loginName) return null;
      const hasStaffName = Object.hasOwn(account, "staffName"), staffName = account.staffName;
      if (hasStaffName && (typeof staffName !== "string" || !staffName.trim() || staffName.includes("\0"))) return null;
      const hasMultiRoles = roles.length > 1;
      const primary = normalized ? primaryStaffRole(normalized) : account.role;
      return Object.freeze({ accountId: entityId("account", account.accountId), staffId: entityId("staff", account.staffId), loginName: account.loginName,
        role: primary, ...(hasMultiRoles ? { roles } : {}), hallId: account.hallId === null ? null : entityId("hall", account.hallId), authVersion: account.authVersion,
        ...(account.mustChangePassword === true ? { mustChangePassword: true } : {}),
        ...(hasStaffName && typeof staffName === "string" ? { staffName } : {}) });
    } catch { return null; }
  }
  return {clock,sameCredential,sessionCurrent,principal,assertNewPassword,ttlMilliseconds};
}
function buildAuthenticationService(dependencies: AuthenticationDependencies): AuthenticationService {
  if (typeof dependencies?.store?.transaction !== "function" || typeof dependencies?.store?.readLoginSnapshot !== 'function'
    || typeof dependencies?.store?.readSessionSnapshot !== 'function'
    || typeof dependencies?.store?.readPasswordChangeSnapshot !== 'function') throw new TypeError("Authentication requires explicit trusted storage, clock, password codec, and complete policy");
  const rules=authenticationRules(dependencies);
  const {clock,sameCredential,sessionCurrent,principal,assertNewPassword}=rules;
  const {store,passwords}=dependencies;
  const admission=dependencies.sessionAdmission;
  if (admission !== undefined && typeof admission.acquire !== 'function') throw new TypeError('Explicit session capacity admission required');
  const sessionAdmission=admission===undefined?undefined:{acquire:admission.acquire.bind(admission)};
  async function sessionAccount(tx: AuthenticationTransaction, hash: string): Promise<{ account: AuthenticationAccount; principal: AuthenticationPrincipal } | null> {
    const initial = await tx.getSession(hash);
    if (!initial || initial.tokenHash !== hash || initial.revokedAt !== null) return null;
    const account = await tx.getAccount(initial.accountId);
    if (!account || account.accountId !== initial.accountId) return null;
    const session = await tx.lockSession(hash, account.accountId);
    if (!session || session.tokenHash !== hash || session.accountId !== account.accountId || session.revokedAt !== null) return null;
    const { milliseconds } = clock();
    if (timestamp(session.createdAt) > milliseconds || timestamp(session.expiresAt) <= milliseconds
      || timestamp(session.expiresAt) <= timestamp(session.createdAt)) return null;
    if (account.authVersion !== session.authVersion) return null;
    const identity = principal(account);
    return identity ? { account, principal: identity } : null;
  }
  return Object.freeze({
    login(loginName: string, password: string, signal?: AbortSignal) {
      let knownOutcome = true, trackOutcome = false;
      return loginWithPorts({passwords},rules,{
        readSnapshot: name=>store.readLoginSnapshot(name),
        locked: work=>trackOutcome
          ? store.transaction(tx=>{ knownOutcome=false; return work(tx); },known=>{ knownOutcome=known; })
          : store.transaction(work),
        async admitted(work,signal) {
          const capacity=await sessionAdmission?.acquire(signal).catch(error=>{assertAuthenticationActive(signal);throw error;});
          trackOutcome = typeof capacity?.complete === 'function';
          try {
            if(capacity?.assertOperational)await capacity.assertOperational();
            const result=await work(()=>capacity?.assertValid());
            knownOutcome=true;
            return result;
          } finally {
            if(capacity?.complete)await capacity.complete(knownOutcome);
            else capacity?.release();
          }
        }
      },loginName,password,signal);
    },
    async resolve(token: string) {
      const hash = sessionTokenHash(token);
      if (!hash) return null;
      const snapshot = await store.readSessionSnapshot(hash);
      if (!snapshot || !sessionCurrent(snapshot.session, snapshot.account, hash)) return null;
      return principal(snapshot.account);
    },
    async logout(token: string) {
      const hash = sessionTokenHash(token);
      if (!hash) return;
      const time = clock();
      await store.transaction(tx => tx.revokeSession(hash, time.text));
    },
    async changeOwnPassword(token: string, currentPassword: string | undefined, newPassword: string, signal?: AbortSignal) {
      passwordInput(newPassword);
      const hash = sessionTokenHash(token);
      if (!hash) throw new AuthenticationError("UNAUTHENTICATED");
      assertAuthenticationActive(signal);
      const snapshot = await store.readPasswordChangeSnapshot(hash);
      assertAuthenticationActive(signal);
      if (!snapshot || !sessionCurrent(snapshot.session, snapshot.account, hash) || !principal(snapshot.account)) throw new AuthenticationError('UNAUTHENTICATED');
      const forced = snapshot.account.mustChangePassword === true;
      if (!forced || currentPassword !== undefined && currentPassword !== '') {
        passwordInput(currentPassword!);
        if (!await passwords.verify(currentPassword!, snapshot.account.passwordHash, 'authenticated', signal)) throw new AuthenticationError('INVALID_CREDENTIALS');
      }
      if (newPassword === '12345678') throw new AuthenticationError('DEFAULT_PASSWORD_FORBIDDEN');
      if (forced && await passwords.verify(newPassword, snapshot.account.passwordHash, 'authenticated', signal)) throw new AuthenticationError('PASSWORD_UNCHANGED');
      try { await assertNewPassword(newPassword); }
      catch { throw new AuthenticationError('PASSWORD_REJECTED'); }
      assertAuthenticationActive(signal);
      const passwordHash = await passwords.hash(newPassword, signal);
      assertAuthenticationActive(signal);
      const capacity = forced ? await sessionAdmission?.acquire(signal) : undefined;
      let knownOutcome = true;
      try {
        if (capacity?.assertOperational) await capacity.assertOperational();
        return await store.transaction(async tx => {
          knownOutcome = false; capacity?.assertValid();
          assertAuthenticationActive(signal);
          const found = await sessionAccount(tx, hash);
          if (!found || found.account.mustChangePassword !== snapshot.account.mustChangePassword || !sameCredential(found.account, snapshot.account)
            || found.account.staffId !== snapshot.account.staffId || found.account.role !== snapshot.account.role
            || found.account.hallId !== snapshot.account.hallId || found.account.hallEnabled !== snapshot.account.hallEnabled
            || found.account.employmentStatus !== snapshot.account.employmentStatus || found.account.loginEnabled !== snapshot.account.loginEnabled) throw new AuthenticationError("UNAUTHENTICATED");
          assertAuthenticationActive(signal);
          const time = clock();
          if (!await tx.changePassword(found.account.accountId, found.account.authVersion, found.account.passwordHash, passwordHash, time.text, newPassword)) throw new AuthenticationError("UNAUTHENTICATED");
          assertAuthenticationActive(signal);
          if (forced) {
            const identity = principal({...found.account, authVersion: found.account.authVersion + 1, mustChangePassword: false})!;
            const token = randomBytes(32).toString('base64url'), expiresAt = new Date(time.milliseconds + rules.ttlMilliseconds).toISOString();
            capacity?.assertValid();
            await tx.insertSession({tokenHash: sessionTokenHash(token)!, accountId: identity.accountId, authVersion: identity.authVersion, createdAt: time.text, expiresAt, revokedAt: null});
            assertAuthenticationActive(signal); capacity?.assertValid();
            return {token, principal: identity, expiresAt};
          }
        }, known => { knownOutcome = known; }).then(result => { knownOutcome = true; return result; });
      } finally { if (capacity?.complete) await capacity.complete(knownOutcome); else capacity?.release(); }
    }
  });
}
