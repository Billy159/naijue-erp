import type { HttpQueryOptions } from './http-query.ts';
import {
  boundedResourceOption,
  cancelBody,
  createDeadlineContext,
  readBoundedResponseJson,
  resolveSameOriginBase,
  waitForResponse,
} from './http-stream.ts';

export type CommandErrorKind = 'invalid-request' | 'unauthenticated' | 'forbidden' | 'not-found' | 'conflict'
  | 'network' | 'timeout' | 'aborted' | 'malformed-response' | 'server';
export type CommandOutcome = 'not-sent' | 'rejected' | 'uncertain' | 'read';

interface CommandHttpTransportConfig<E extends Error> {
  readonly label: string;
  readonly defaultMaxResponseBytes: number;
  readonly maxMaxResponseBytes: number;
  readonly maxRequestBytes: number;
  readonly invalidInputCode: string;
  readonly abortedCode: string;
  readonly timeoutCode: string;
  readonly earlyAuthFail?: boolean;
  readonly commandCodes: Readonly<Record<number, readonly string[]>>;
  readonly receiptCodes?: Readonly<Record<number, readonly string[]>>;
  readonly createError: (kind: CommandErrorKind, code: string, outcome: CommandOutcome, status: number | null, errorBody?: unknown) => E;
  readonly isError: (error: unknown) => error is E;
  readonly statusKind?: (status: number) => CommandErrorKind;
  readonly isRejected?: (status: number, code: string, write: boolean) => boolean;
  readonly allowErrorPayload?: (status: number, error: Record<string, unknown>, write: boolean) => boolean;
}

interface CommandRequestExtra {
  readonly rawBody?: Blob;
  readonly headers?: Readonly<Record<string, string>>;
  readonly errorCodes?: Readonly<Record<number, readonly string[]>>;
}

interface CommandHttpTransport {
  readonly base: string;
  checked<T>(read: () => T, write?: boolean): T;
  request<T>(path: string, callerSignal: AbortSignal, validate: (value: unknown) => T, body?: unknown, extra?: CommandRequestExtra): Promise<T>;
}

export function defaultCommandStatusKind(status: number): CommandErrorKind {
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not-found';
  if (status === 409) return 'conflict';
  if ([400, 413, 415, 422].includes(status)) return 'invalid-request';
  return 'server';
}

function matchKnownError(
  status: number,
  value: unknown,
  codes: Readonly<Record<number, readonly string[]>>,
  write: boolean,
  allowErrorPayload?: (status: number, error: Record<string, unknown>, write: boolean) => boolean,
): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'error')) return;
  const error = (value as { error: unknown }).error;
  if (!error || typeof error !== 'object' || Array.isArray(error) || !Object.hasOwn(error, 'code') || !Object.hasOwn(error, 'message')) return;
  const row = error as Record<string, unknown>;
  if (Object.keys(row).length !== 2 && !allowErrorPayload?.(status, row, write)) return;
  if (typeof row.code === 'string' && typeof row.message === 'string' && codes[status]?.includes(row.code)) return row.code;
}

export function createCommandHttpTransport<E extends Error>(
  options: HttpQueryOptions,
  config: CommandHttpTransportConfig<E>,
): CommandHttpTransport {
  if (typeof options?.fetch !== 'function') throw new TypeError(`An explicit same-origin ${config.label} HTTP client is required.`);
  const base = resolveSameOriginBase(options.origin, options.basePath, {
    originMessage: 'An explicit HTTP application origin is required.',
    clientMessage: `An explicit same-origin ${config.label} HTTP client is required.`,
  });
  const fetch = options.fetch;
  const limit = boundedResourceOption(options.maxResponseBytes, config.defaultMaxResponseBytes, config.maxMaxResponseBytes, `Invalid ${config.label} HTTP resource limit.`);
  const timeoutMs = boundedResourceOption(options.timeoutMs, 30_000, 120_000, `Invalid ${config.label} HTTP resource limit.`);
  const resolveStatusKind = config.statusKind ?? defaultCommandStatusKind;
  const isRejected = config.isRejected ?? ((status: number) => status >= 400 && status < 500);

  function checked<T>(read: () => T, write = false): T {
    try { return read(); }
    catch { throw config.createError('invalid-request', config.invalidInputCode, write ? 'not-sent' : 'read', null); }
  }

  async function request<T>(
    path: string,
    callerSignal: AbortSignal,
    validate: (value: unknown) => T,
    body?: unknown,
    extra?: CommandRequestExtra,
  ): Promise<T> {
    const write = body !== undefined || extra?.rawBody !== undefined;
    let dispatched = false, status: number | null = null;
    const outcome = (): CommandOutcome => write ? (dispatched ? 'uncertain' : 'not-sent') : 'read';
    const fail = (kind: CommandErrorKind, code: string) => config.earlyAuthFail && (status === 401 || status === 403)
      ? config.createError(status === 401 ? 'unauthenticated' : 'forbidden', status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN', outcome(), status)
      : config.createError(kind, code, outcome(), status);
    if (callerSignal.aborted) throw fail('aborted', config.abortedCode);
    let payload: string | Blob | undefined;
    if (extra?.rawBody !== undefined) {
      payload = extra.rawBody;
    } else if (write) {
      try { payload = JSON.stringify(body); if (typeof payload !== 'string') throw new Error(); }
      catch { throw fail('invalid-request', config.invalidInputCode); }
      if (new TextEncoder().encode(payload).byteLength > config.maxRequestBytes) throw fail('invalid-request', 'REQUEST_TOO_LARGE');
    }
    const deadline = createDeadlineContext(callerSignal, timeoutMs, timedOut =>
      fail(timedOut ? 'timeout' : 'aborted', timedOut ? config.timeoutCode : config.abortedCode),
    );
    const { signal, checkpoint, interrupted } = deadline;
    let response: Response | null = null;
    const json = (res: Response, maximum: number) =>
      readBoundedResponseJson(res, {
        signal,
        limit: maximum,
        checkpoint,
        interrupted,
        invalidError: () => fail('malformed-response', 'INVALID_RESPONSE'),
        tooLargeError: () => fail('malformed-response', 'RESPONSE_TOO_LARGE'),
      });

    const url = `${base}${path}`;
    try {
      const headers = extra?.headers ?? (write ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' });
      const init: RequestInit = { method: write ? 'POST' : 'GET', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers, signal };
      if (payload !== undefined) init.body = payload;
      const pending = Promise.resolve().then(() => {
        checkpoint();
        if ('dispatchCommand' in fetch && typeof fetch.dispatchCommand === 'function') {
          return fetch.dispatchCommand(url, init, () => { dispatched = true; }) as Promise<Response>;
        }
        dispatched = true;
        return fetch(url, init);
      });
      void pending.then(late => { if (signal.aborted) cancelBody(late); }, () => {});
      response = await waitForResponse(pending, signal, interrupted);
      status = response.status;
      if (config.earlyAuthFail && (status === 401 || status === 403)) {
        cancelBody(response);
        throw fail(status === 401 ? 'unauthenticated' : 'forbidden', status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN');
      }
      try { checkpoint(); } catch (error) { cancelBody(response); throw error; }
      if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url)) {
        cancelBody(response); throw fail('malformed-response', 'UNEXPECTED_REDIRECT');
      }
      if (!response.ok) {
        let code: string | undefined, errorBody: unknown;
        const activeCodes = extra?.errorCodes ?? (write || !config.receiptCodes ? config.commandCodes : config.receiptCodes);
        try {
          errorBody = await json(response, Math.min(limit, 16_384));
          code = matchKnownError(response.status, errorBody, activeCodes, write, config.allowErrorPayload);
        } catch { checkpoint(); }
        checkpoint();
        if (!code) {
          if (response.status === 401 || response.status === 403) throw fail(resolveStatusKind(response.status), response.status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN');
          throw fail('malformed-response', 'INVALID_ERROR_RESPONSE');
        }
        const rejected = isRejected(response.status, code, write);
        throw config.createError(resolveStatusKind(response.status), code, write ? (rejected ? 'rejected' : 'uncertain') : 'read', response.status, errorBody);
      }
      if (response.status !== 200) { cancelBody(response); throw fail('malformed-response', 'INVALID_RESPONSE'); }
      const data = await json(response, limit);
      checkpoint();
      let result: T;
      try { result = validate(data); }
      catch { checkpoint(); throw fail('malformed-response', 'INVALID_RESPONSE'); }
      checkpoint(); return result;
    } catch (error: unknown) {
      try { checkpoint(); } catch (interruption: unknown) { if (response) cancelBody(response); throw interruption; }
      if (config.isError(error)) throw error;
      throw fail('network', 'NETWORK_ERROR');
    } finally { deadline.cleanup(); }
  }

  return { base, checked, request };
}
