import type { AuthenticationPrincipal } from '../../../../packages/authentication/src/index.ts';
import { entityId } from '../../../../packages/domain/src/index.ts';
import { boundedResourceOption, cancelBody, createDeadlineContext, readBoundedResponseJson, resolveSameOriginBase, waitForResponse } from '../transport/index.ts';
import type { ReadContext, ReadIdentity } from '../loading/index.ts';

export type { AuthenticationPrincipal };
export interface LoginInput { readonly loginName: string; readonly password: string }
export interface PasswordChangeInput { readonly currentPassword: string; readonly newPassword: string }
export interface LoginResult { readonly principal: AuthenticationPrincipal; readonly expiresAt: string }
export interface AuthClient {
  login(input: LoginInput, signal: AbortSignal): Promise<LoginResult>;
  session(signal: AbortSignal): Promise<AuthenticationPrincipal | null>;
  logout(signal: AbortSignal): Promise<void>;
  changeOwnPassword(input: PasswordChangeInput, signal: AbortSignal): Promise<void>;
}
export type AuthErrorKind = 'invalid-input' | 'credentials' | 'unauthenticated' | 'password-rejected' | 'forbidden' | 'busy' | 'network' | 'aborted' | 'timeout' | 'invalid-response' | 'server';
const messages: Readonly<Record<AuthErrorKind, string>> = {
  'invalid-input': '请检查登录账号和密码。', credentials: '账号或密码不正确，请重新输入。', unauthenticated: '登录已失效，请重新登录。',
  'password-rejected': '新密码未通过校验，请重新输入。', forbidden: '请求来源未通过安全校验。', busy: '当前操作人数较多，请稍后再试。',
  network: '无法连接服务器，请稍后重试。', aborted: '请求已取消。', timeout: '网络响应较慢，正在核对登录状态。',
  'invalid-response': '服务器返回无效，请稍后重试。', server: '服务器未能完成请求，请稍后重试。',
};
export class AuthClientError extends Error {
  readonly kind: AuthErrorKind;
  constructor(kind: AuthErrorKind) { super(messages[kind]); this.name = kind === 'aborted' ? 'AbortError' : 'AuthClientError'; this.kind = kind; }
}
export const passwordByteLength = (value: string): number => new TextEncoder().encode(value).byteLength;
export const validPasswordInput = (value: string): boolean => typeof value === 'string' && value.length > 0 && passwordByteLength(value) <= 1024;
export const validLoginInput = (input: LoginInput): boolean => typeof input?.loginName === 'string' && input.loginName.length > 0 && passwordByteLength(input.loginName) <= 256 && validPasswordInput(input.password);
export interface AuthHttpOptions { readonly origin: string; readonly basePath: string; readonly fetch: (input: string, init: RequestInit) => Promise<Response>; readonly timeoutMs?: number }
const MAX_RESPONSE_BYTES = 16_384;
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || !keys.every(k => Object.hasOwn(value, k))) throw new AuthClientError('invalid-response');
  return value as Record<string, unknown>;
}
function principal(value: unknown): AuthenticationPrincipal {
  const hasStaffName = value !== null && typeof value === 'object' && Object.hasOwn(value, 'staffName');
  const row = record(value, ['accountId', 'staffId', 'loginName', 'role', 'hallId', 'authVersion', ...(hasStaffName ? ['staffName'] : [])]);
  if (typeof row.accountId !== 'string' || typeof row.staffId !== 'string' || typeof row.loginName !== 'string' || !row.loginName || new TextEncoder().encode(row.loginName).byteLength > 256 || typeof row.role !== 'string' || !row.role || row.role.length > 1024 || !Number.isSafeInteger(row.authVersion) || (row.authVersion as number) < 1 || (row.hallId !== null && typeof row.hallId !== 'string') || (hasStaffName && typeof row.staffName !== 'string')) throw new AuthClientError('invalid-response');
  try {
    return Object.freeze({ accountId: entityId('account', row.accountId), staffId: entityId('staff', row.staffId), loginName: row.loginName, role: row.role, hallId: row.hallId === null ? null : entityId('hall', row.hallId), authVersion: row.authVersion as number, ...(hasStaffName ? { staffName: row.staffName as string } : {}) });
  } catch { throw new AuthClientError('invalid-response'); }
}
function loginResult(value: unknown): LoginResult {
  const row = record(value, ['principal', 'expiresAt']);
  if (typeof row.expiresAt !== 'string' || !Number.isFinite(Date.parse(row.expiresAt)) || new Date(row.expiresAt).toISOString() !== row.expiresAt) throw new AuthClientError('invalid-response');
  return Object.freeze({ principal: principal(row.principal), expiresAt: row.expiresAt });
}
function errorKind(status: number, body: unknown): AuthClientError {
  const code = body && typeof body === 'object' && 'error' in body && body.error && typeof body.error === 'object' && 'code' in body.error ? body.error.code : undefined;
  if (status === 401) return new AuthClientError(code === 'INVALID_CREDENTIALS' ? 'credentials' : 'unauthenticated');
  if (status === 422 && code === 'PASSWORD_REJECTED') return new AuthClientError('password-rejected');
  if (status === 403) return new AuthClientError('forbidden');
  if (status === 429 || status === 503) return new AuthClientError('busy');
  return new AuthClientError([400, 413, 415].includes(status) ? 'invalid-input' : 'server');
}
export function createAuthHttpClient(options: AuthHttpOptions): AuthClient {
  if (typeof options?.fetch !== 'function') throw new TypeError('An explicit same-origin HTTPS authentication client is required.');
  const base = resolveSameOriginBase(options.origin, options.basePath, { httpsOnly: true, originMessage: 'An explicit HTTPS application origin is required.', clientMessage: 'An explicit same-origin HTTPS authentication client is required.' });
  const fetch = options.fetch, timeoutMs = boundedResourceOption(options.timeoutMs, 30_000, 120_000, 'Invalid authentication timeout.');
  async function request<T>(path: '/auth/login' | '/auth/session' | '/auth/logout' | '/auth/password', body: unknown, callerSignal: AbortSignal, validate: (value: unknown) => T): Promise<T> {
    if (callerSignal.aborted) throw new AuthClientError('aborted');
    const deadline = createDeadlineContext(callerSignal, timeoutMs, timedOut => new AuthClientError(timedOut ? 'timeout' : 'aborted'));
    const { signal, checkpoint, interrupted } = deadline;
    const readJson = (res: Response) => readBoundedResponseJson(res, { signal, limit: MAX_RESPONSE_BYTES, maxChunks: MAX_RESPONSE_BYTES, checkpoint, interrupted, invalidError: () => new AuthClientError('invalid-response'), tooLargeError: () => new AuthClientError('invalid-response') });
    let response: Response | null = null;
    const url = `${base}${path}`;
    try {
      const init: RequestInit = { method: path === '/auth/session' ? 'GET' : 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: path === '/auth/session' ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' }, signal, ...(path !== '/auth/session' ? { body: JSON.stringify(body) } : {}) };
      checkpoint();
      const pending = Promise.resolve().then(() => { checkpoint(); return fetch(url, init); });
      void pending.then(r => { if (signal.aborted) cancelBody(r); }, () => {});
      response = await waitForResponse(pending, signal, interrupted); checkpoint();
      if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url)) { cancelBody(response); throw new AuthClientError('invalid-response'); }
      if (!response.ok) { let data: unknown = null; try { data = await readJson(response); } catch { checkpoint(); } checkpoint(); throw errorKind(response.status, data); }
      if (path === '/auth/logout' || path === '/auth/password') { cancelBody(response); if (response.status !== 204) throw new AuthClientError('invalid-response'); const res = validate(undefined); checkpoint(); return res; }
      if (response.status !== 200) { cancelBody(response); throw new AuthClientError('invalid-response'); }
      const data = await readJson(response); checkpoint();
      const res = validate(data); checkpoint(); return res;
    } catch (error: unknown) {
      try { checkpoint(); } catch (interruption: unknown) { if (response) cancelBody(response); throw interruption; }
      if (error instanceof AuthClientError) throw error;
      throw new AuthClientError('network');
    } finally { deadline.cleanup(); }
  }
  return Object.freeze({
    async login(input, signal) { if (!validLoginInput(input)) throw new AuthClientError('invalid-input'); return request('/auth/login', { loginName: input.loginName, password: input.password }, signal, loginResult); },
    session: signal => request('/auth/session', undefined, signal, v => { const row = record(v, ['principal']); return row.principal === null ? null : principal(row.principal); }),
    logout: signal => request('/auth/logout', {}, signal, () => undefined),
    async changeOwnPassword(input, signal) { if (!validPasswordInput(input?.currentPassword) || !validPasswordInput(input?.newPassword)) throw new AuthClientError('invalid-input'); return request('/auth/password', { currentPassword: input.currentPassword, newPassword: input.newPassword }, signal, () => undefined); },
  } satisfies AuthClient);
}
export type AuthenticationOperation = 'resolve' | 'login' | 'logout' | 'password';
export type IdentityChangeReason = 'initial' | 'verification' | 'login' | 'identity' | 'logout' | 'expired' | 'password-changed' | 'cancelled' | 'uncertain' | 'disposed';
export interface IdentityChange { readonly principal: AuthenticationPrincipal | null; readonly sessionRevision: string; readonly reason: IdentityChangeReason }
export interface AuthenticationSnapshot {
  readonly phase: 'unresolved' | 'resolving' | 'anonymous' | 'authenticated' | 'logging-in' | 'logging-out' | 'changing-password' | 'error' | 'cancelled';
  readonly principal: AuthenticationPrincipal | null; readonly operation: AuthenticationOperation | null; readonly error: AuthClientError | null;
  readonly notice: 'password-changed' | 'logged-out' | 'expired' | 'cancelled' | 'uncertain' | null;
}
export interface AuthenticationControllerOptions { readonly client: AuthClient; readonly onIdentityChange: (change: IdentityChange) => void; readonly now?: () => number }
const idle: AuthenticationSnapshot = Object.freeze({ phase: 'unresolved', principal: null, operation: null, error: null, notice: null });
const phases = { resolve: 'resolving', login: 'logging-in', logout: 'logging-out', password: 'changing-password' } as const;

export class AuthenticationController {
  readonly #client: AuthClient; readonly #lifecycle: (change: IdentityChange) => void; readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #state = idle; #generation = 0; #identityRevision = 0; #request: AbortController | null = null; #expiry: ReturnType<typeof setTimeout> | null = null; #disposed = false;
  constructor(options: AuthenticationControllerOptions) {
    if (typeof options?.onIdentityChange !== 'function' || typeof options.client?.login !== 'function' || typeof options.client.session !== 'function' || typeof options.client.logout !== 'function' || typeof options.client.changeOwnPassword !== 'function')
      throw new TypeError('An explicit authentication client and host identity lifecycle callback are required.');
    this.#client = options.client; this.#lifecycle = options.onIdentityChange; this.#now = options.now ?? Date.now; this.#identity('initial');
  }
  readonly getSnapshot = (): AuthenticationSnapshot => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => { if (this.#disposed) return () => {}; this.#listeners.add(listener); return () => this.#listeners.delete(listener); };
  get busy(): boolean { return this.#request !== null; }
  #publish(next: AuthenticationSnapshot): void { this.#state = Object.freeze(next); for (const l of [...this.#listeners]) l(); }
  #identity(reason: IdentityChangeReason, principal: AuthenticationPrincipal | null = null): void {
    if (this.#expiry !== null) clearTimeout(this.#expiry); this.#expiry = null; this.#identityRevision++;
    this.#lifecycle(Object.freeze({ principal, reason, sessionRevision: String(this.#identityRevision) }));
  }
  #begin(op: AuthenticationOperation) {
    this.#generation++; this.#request?.abort(); const controller = new AbortController(); this.#request = controller;
    this.#publish({ ...this.#state, phase: phases[op], operation: op, error: null, notice: null });
    return { controller, generation: this.#generation };
  }
  #done(req: { controller: AbortController; generation: number }): boolean {
    if (this.#disposed || req.generation !== this.#generation || req.controller !== this.#request || req.controller.signal.aborted) return false;
    this.#request = null; return true;
  }
  #authenticated(principal: AuthenticationPrincipal, expiresAt?: string): void {
    this.#identity('identity', principal); this.#publish({ phase: 'authenticated', principal, operation: null, error: null, notice: null });
    if (expiresAt !== undefined) {
      const expiry = Date.parse(expiresAt);
      const schedule = () => {
        if (this.#disposed || this.#state.principal !== principal) return;
        const rem = expiry - this.#now(); if (rem <= 0) { this.expire(); return; }
        this.#expiry = setTimeout(schedule, Math.min(rem, 2_147_483_647)); this.#expiry.unref?.();
      };
      schedule();
    }
  }
  #failure(op: AuthenticationOperation, error: unknown): void {
    const safe = error instanceof AuthClientError ? error : new AuthClientError('server');
    if (safe.kind === 'unauthenticated') { this.#identity('expired'); this.#publish({ phase: 'error', principal: null, operation: op, error: safe, notice: 'expired' }); return; }
    const uncertain = (op === 'password' || op === 'logout' || op === 'login') && !['invalid-input', 'credentials', 'password-rejected', 'forbidden', 'busy'].includes(safe.kind);
    if (uncertain) this.#identity('uncertain');
    this.#publish({ phase: safe.kind === 'aborted' ? 'cancelled' : 'error', principal: uncertain ? null : this.#state.principal, operation: op, error: safe, notice: uncertain ? 'uncertain' : null });
  }
  async resolveSession(): Promise<boolean> {
    if (this.#disposed || this.busy) return false;
    this.#identity('verification'); this.#publish({ ...idle, principal: null });
    const req = this.#begin('resolve');
    try {
      const p = await this.#client.session(req.controller.signal); if (!this.#done(req)) return false;
      if (p) this.#authenticated(p); else this.#publish({ phase: 'anonymous', principal: null, operation: null, error: null, notice: null });
      return true;
    } catch (e: unknown) { if (!this.#done(req)) return false; this.#failure('resolve', e); return false; }
  }
  async login(input: LoginInput): Promise<boolean> {
    if (this.#disposed || this.busy) return false;
    if (!validLoginInput(input)) { this.#publish({ ...this.#state, phase: 'error', operation: 'login', error: new AuthClientError('invalid-input'), notice: null }); return false; }
    this.#identity('login'); this.#publish({ ...idle, principal: null });
    const req = this.#begin('login');
    try {
      const res = await this.#client.login(input, req.controller.signal); if (!this.#done(req)) return false;
      if (!Number.isFinite(Date.parse(res.expiresAt)) || Date.parse(res.expiresAt) <= this.#now()) { this.#failure('login', new AuthClientError('unauthenticated')); return false; }
      this.#authenticated(res.principal, res.expiresAt); return true;
    } catch (e: unknown) { if (!this.#done(req)) return false; this.#failure('login', e); return false; }
  }
  async logout(): Promise<boolean> {
    if (this.#disposed || (this.#state.operation === 'logout' && this.busy)) return false;
    this.#identity('logout'); this.#publish({ ...idle, principal: null });
    const req = this.#begin('logout');
    try { await this.#client.logout(req.controller.signal); if (!this.#done(req)) return false; this.#publish({ phase: 'anonymous', principal: null, operation: null, error: null, notice: 'logged-out' }); return true; }
    catch (e: unknown) { if (!this.#done(req)) return false; this.#failure('logout', e); return false; }
  }
  async changeOwnPassword(input: PasswordChangeInput): Promise<boolean> {
    if (this.#disposed || this.busy || !this.#state.principal) return false;
    if (!validPasswordInput(input?.currentPassword) || !validPasswordInput(input?.newPassword)) { this.#publish({ ...this.#state, phase: 'error', operation: 'password', error: new AuthClientError('invalid-input'), notice: null }); return false; }
    const req = this.#begin('password');
    try { await this.#client.changeOwnPassword(input, req.controller.signal); if (!this.#done(req)) return false; this.#identity('password-changed'); this.#publish({ phase: 'anonymous', principal: null, operation: null, error: null, notice: 'password-changed' }); return true; }
    catch (e: unknown) { if (!this.#done(req)) return false; this.#failure('password', e); return false; }
  }
  cancel(): void { if (this.#disposed || !this.busy) return; const op = this.#state.operation; this.#generation++; this.#request?.abort(); this.#request = null; this.#identity('cancelled'); this.#publish({ phase: 'cancelled', principal: null, operation: op, error: null, notice: 'cancelled' }); }
  expire(): void { if (this.#disposed) return; this.#generation++; this.#request?.abort(); this.#request = null; this.#identity('expired'); this.#publish({ phase: 'anonymous', principal: null, operation: null, error: null, notice: 'expired' }); }
  dispose(): void { if (this.#disposed) return; this.#disposed = true; this.#generation++; this.#request?.abort(); this.#request = null; this.#identity('disposed'); this.#state = idle; this.#listeners.clear(); }
}
export function readContextAuthenticationLifecycle(context: ReadContext): (change: IdentityChange) => void {
  return change => {
    const p = change.principal;
    const identity: ReadIdentity | null = p ? { accountId: p.accountId, sessionRevision: change.sessionRevision, permissionRevision: JSON.stringify([p.authVersion, p.staffId, p.role, p.hallId]), role: p.role } : null;
    context.replaceIdentity(identity);
  };
}
