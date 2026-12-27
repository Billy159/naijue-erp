import { entityId } from '../../../../packages/domain/src/values.ts';
import {
  boundedResourceOption,
  cancelBody,
  createDeadlineContext,
  readBoundedResponseJson,
  resolveSameOriginBase,
  waitForResponse,
} from '../transport/http-stream.ts';
import { AuthClientError, validLoginInput, validPasswordInput, type AuthClient, type AuthenticationPrincipal, type LoginResult } from './contracts.ts';
interface AuthHttpOptions {
  readonly origin: string;
  readonly basePath: string;
  readonly fetch: (input: string, init: RequestInit) => Promise<Response>;
  readonly timeoutMs?: number;
}
const MAX_RESPONSE_BYTES = 16_384;
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) throw new AuthClientError('invalid-response');
  return value as Record<string, unknown>;
}
function principal(value: unknown): AuthenticationPrincipal {
  const hasMustChangePassword = value !== null && typeof value === 'object' && Object.hasOwn(value, 'mustChangePassword');
  const hasStaffName = value !== null && typeof value === 'object' && Object.hasOwn(value, 'staffName');
  const hasRoles = value !== null && typeof value === 'object' && Object.hasOwn(value, 'roles');
  const keys = [...(hasMustChangePassword ? ['mustChangePassword'] : []), 'accountId', 'staffId', 'loginName', 'role', 'hallId', 'authVersion', ...(hasStaffName ? ['staffName'] : []), ...(hasRoles ? ['roles'] : [])];
  const row = record(value, keys);
  if (typeof row.accountId !== 'string' || typeof row.staffId !== 'string' || typeof row.loginName !== 'string' || !row.loginName
    || new TextEncoder().encode(row.loginName).byteLength > 256 || typeof row.role !== 'string' || !row.role || row.role.length > 1024
    || !Number.isSafeInteger(row.authVersion) || (row.authVersion as number) < 1 || (row.hallId !== null && typeof row.hallId !== 'string')
    || hasMustChangePassword && typeof row.mustChangePassword !== 'boolean'
    || hasStaffName && typeof row.staffName !== 'string'
    || hasRoles && (!Array.isArray(row.roles) || row.roles.length === 0 || row.roles.some(item => typeof item !== 'string' || !item || item.length > 1024))) throw new AuthClientError('invalid-response');
  try {
    return Object.freeze({ ...(hasMustChangePassword ? {mustChangePassword: row.mustChangePassword as boolean} : {}), accountId: entityId('account', row.accountId), staffId: entityId('staff', row.staffId), loginName: row.loginName,
      role: row.role, ...(hasRoles ? { roles: Object.freeze([...(row.roles as string[])]) } : {}),
      hallId: row.hallId === null ? null : entityId('hall', row.hallId), authVersion: row.authVersion as number,
      ...(hasStaffName ? { staffName: row.staffName as string } : {}) });
  } catch { throw new AuthClientError('invalid-response'); }
}
function loginResult(value: unknown): LoginResult {
  const row = record(value, ['principal', 'expiresAt']);
  if (typeof row.expiresAt !== 'string' || !Number.isFinite(Date.parse(row.expiresAt)) || new Date(row.expiresAt).toISOString() !== row.expiresAt) throw new AuthClientError('invalid-response');
  return Object.freeze({ principal: principal(row.principal), expiresAt: row.expiresAt });
}
function errorKind(status: number, body: unknown): AuthClientError {
  let code: unknown;
  if (body && typeof body === 'object' && 'error' in body && body.error && typeof body.error === 'object' && 'code' in body.error) code = body.error.code;
  if (status === 401) return new AuthClientError(code === 'INVALID_CREDENTIALS' ? 'credentials' : 'unauthenticated');
  if (status === 422 && code === 'DEFAULT_PASSWORD_FORBIDDEN') return new AuthClientError('default-password');
  if (status === 422 && code === 'PASSWORD_UNCHANGED') return new AuthClientError('same-password');
  if (status === 422 && code === 'PASSWORD_REJECTED') return new AuthClientError('password-rejected');
  if (status === 403) return new AuthClientError('forbidden');
  if (status === 429 || status === 503) return new AuthClientError('busy');
  if ([400, 413, 415].includes(status)) return new AuthClientError('invalid-input');
  return new AuthClientError('server');
}
export function createAuthHttpClient(options: AuthHttpOptions): AuthClient {
  if (typeof options?.fetch !== 'function') throw new TypeError('An explicit same-origin HTTPS authentication client is required.');
  const base = resolveSameOriginBase(options.origin, options.basePath, {
    httpsOnly: true,
    originMessage: 'An explicit HTTPS application origin is required.',
    clientMessage: 'An explicit same-origin HTTPS authentication client is required.',
  });
  const fetch = options.fetch;
  const timeoutMs = boundedResourceOption(options.timeoutMs, 30_000, 120_000, 'Invalid authentication timeout.');
  async function request<T>(path: '/auth/login' | '/auth/session' | '/auth/logout' | '/auth/password', body: unknown, callerSignal: AbortSignal, validate: (value: unknown) => T): Promise<T> {
    if (callerSignal.aborted) throw new AuthClientError('aborted');
    let deadline: ReturnType<typeof createDeadlineContext> | null = null;
    let response: Response | null = null;
    let fetchStarted = false;
    const url = `${base}${path}`;
    try {
      deadline = createDeadlineContext(callerSignal, timeoutMs, timedOut => new AuthClientError(timedOut ? 'timeout' : 'aborted'));
      const { signal, checkpoint, interrupted } = deadline;
      const readJson = (res: Response) =>
        readBoundedResponseJson(res, {
          signal,
          limit: MAX_RESPONSE_BYTES,
          maxChunks: MAX_RESPONSE_BYTES,
          checkpoint,
          interrupted,
          invalidError: () => new AuthClientError('invalid-response'),
          tooLargeError: () => new AuthClientError('invalid-response'),
        });
      const init: RequestInit = { method: path === '/auth/session' ? 'GET' : 'POST', mode: 'same-origin', credentials: 'same-origin',
        cache: 'no-store', redirect: 'error', headers: path === '/auth/session' ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' }, signal };
      if (path !== '/auth/session') init.body = JSON.stringify(body);
      checkpoint();
      const pending = Promise.resolve().then(() => { checkpoint(); fetchStarted = true; return fetch(url, init); });
      void pending.then(res => { if (signal.aborted) cancelBody(res); }, () => {});
      response = await waitForResponse(pending, signal, interrupted);
      checkpoint();
      if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url)) {
        cancelBody(response); throw new AuthClientError('invalid-response');
      }
      if (!response.ok) {
        let data: unknown = null;
        try { data = await readJson(response); } catch { checkpoint(); }
        checkpoint();
        throw errorKind(response.status, data);
      }
      if (path === '/auth/logout' || path === '/auth/password' && response.status === 204) {
        cancelBody(response);
        if (response.status !== 204) throw new AuthClientError('invalid-response');
        const result = validate(undefined); checkpoint(); return result;
      }
      if (response.status !== 200) { cancelBody(response); throw new AuthClientError('invalid-response'); }
      const data = await readJson(response);
      checkpoint();
      const result = validate(data);
      checkpoint(); return result;
    } catch (error: unknown) {
      try { deadline?.checkpoint(); } catch (interruption: unknown) { if (response) cancelBody(response); throw interruption; }
      if (error instanceof AuthClientError) throw error;
      throw new AuthClientError(fetchStarted ? 'network' : 'client');
    } finally { deadline?.cleanup(); }
  }
  return Object.freeze({
    async login(input, signal) {
      if (!validLoginInput(input)) throw new AuthClientError('invalid-input');
      return request('/auth/login', { loginName: input.loginName, password: input.password }, signal, loginResult);
    },
    session: signal => request('/auth/session', undefined, signal, value => {
      if (value && typeof value === 'object' && Object.keys(value).length === 1 && 'authenticated' in value && value.authenticated === false) return null;
      const row = record(value, ['principal']); return row.principal === null ? null : principal(row.principal);
    }),
    logout: signal => request('/auth/logout', {}, signal, () => undefined),
    async changeOwnPassword(input, signal) {
      if (input?.currentPassword !== undefined && input.currentPassword !== '' && !validPasswordInput(input.currentPassword) || !validPasswordInput(input?.newPassword)) throw new AuthClientError('invalid-input');
      return request('/auth/password', { currentPassword: input.currentPassword, newPassword: input.newPassword }, signal, value => value === undefined ? undefined : loginResult(value));
    },
  } satisfies AuthClient);
}
