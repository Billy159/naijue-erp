import { cancelBody, waitForResponse, type HttpQueryOptions } from './http-query.ts';

export type CommandErrorKind = 'invalid-request' | 'unauthenticated' | 'forbidden' | 'not-found' | 'conflict'
  | 'network' | 'timeout' | 'aborted' | 'malformed-response' | 'server';
export type CommandOutcome = 'not-sent' | 'rejected' | 'uncertain' | 'read';

export interface CommandHttpTransportConfig<E extends Error> {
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

export interface CommandRequestExtra {
  readonly rawBody?: Blob;
  readonly headers?: Readonly<Record<string, string>>;
  readonly errorCodes?: Readonly<Record<number, readonly string[]>>;
}

export interface CommandHttpTransport {
  readonly base: string;
  checked<T>(read: () => T, write?: boolean): T;
  request<T>(path: string, callerSignal: AbortSignal, validate: (value: unknown) => T, body?: unknown, extra?: CommandRequestExtra): Promise<T>;
}

const MAX_RESPONSE_CHUNKS = 65_536;

export function defaultCommandStatusKind(status: number): CommandErrorKind {
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not-found';
  if (status === 409) return 'conflict';
  if ([400, 413, 415, 422].includes(status)) return 'invalid-request';
  return 'server';
}

function resourceLimit(value: number | undefined, fallback: number, maximum: number, label: string): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) throw new TypeError(`Invalid ${label} HTTP resource limit.`);
  return result;
}

function endpointBase(options: HttpQueryOptions, label: string): string {
  let origin: URL;
  try { origin = new URL(options?.origin); } catch { throw new TypeError('An explicit HTTP application origin is required.'); }
  if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== options.origin || origin.username || origin.password
    || typeof options.fetch !== 'function' || typeof options.basePath !== 'string'
    || (options.basePath !== '' && !/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/.test(options.basePath))) {
    throw new TypeError(`An explicit same-origin ${label} HTTP client is required.`);
  }
  return `${origin.origin}${options.basePath.replace(/\/$/, '')}`;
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
  const base = endpointBase(options, config.label), fetch = options.fetch;
  const limit = resourceLimit(options.maxResponseBytes, config.defaultMaxResponseBytes, config.maxMaxResponseBytes, config.label);
  const timeoutMs = resourceLimit(options.timeoutMs, 30_000, 120_000, config.label);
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
    const controller = new AbortController();
    const signal = AbortSignal.any([callerSignal, controller.signal]);
    const deadline = performance.now() + timeoutMs;
    let timedOut = false;
    const interrupted = () => fail(timedOut && !callerSignal.aborted ? 'timeout' : 'aborted', timedOut && !callerSignal.aborted ? config.timeoutCode : config.abortedCode);
    const checkpoint = () => {
      if (callerSignal.aborted) throw interrupted();
      if (timedOut || performance.now() >= deadline) { timedOut = true; controller.abort(); throw interrupted(); }
      if (signal.aborted) throw interrupted();
    };
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    let response: Response | null = null;

    async function json(res: Response, maximum: number): Promise<unknown> {
      try { checkpoint(); } catch (error) { cancelBody(res); throw error; }
      if (res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json' || !res.body) {
        cancelBody(res); throw fail('malformed-response', 'INVALID_RESPONSE');
      }
      const declared = res.headers.get('content-length');
      if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) {
        cancelBody(res); throw fail('malformed-response', 'INVALID_RESPONSE');
      }
      if (declared !== null && Number(declared) > maximum) { cancelBody(res); throw fail('malformed-response', 'RESPONSE_TOO_LARGE'); }
      const reader = res.body.getReader(), chunks: Uint8Array[] = [];
      let length = 0, finished = false;
      const abort = () => { try { void reader.cancel().catch(() => {}); } catch { /* Best effort detach. */ } };
      signal.addEventListener('abort', abort, { once: true });
      try {
        while (true) {
          checkpoint();
          const part = await waitForResponse(reader.read(), signal, interrupted);
          checkpoint();
          if (part.done) { finished = true; break; }
          length += part.value.byteLength;
          if (length > maximum || chunks.length >= MAX_RESPONSE_CHUNKS) throw fail('malformed-response', 'RESPONSE_TOO_LARGE');
          chunks.push(part.value);
        }
        checkpoint();
        const bytes = new Uint8Array(length); let offset = 0;
        for (const chunk of chunks) { checkpoint(); bytes.set(chunk, offset); offset += chunk.byteLength; }
        let decoded: string, parsed: unknown;
        try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { checkpoint(); throw fail('malformed-response', 'INVALID_RESPONSE'); }
        checkpoint();
        try { parsed = JSON.parse(decoded) as unknown; }
        catch { checkpoint(); throw fail('malformed-response', 'INVALID_RESPONSE'); }
        checkpoint(); return parsed;
      } finally {
        signal.removeEventListener('abort', abort);
        if (!finished) abort();
        try { reader.releaseLock(); } catch { /* A broken stream cannot retain a call. */ }
      }
    }

    const url = `${base}${path}`;
    try {
      const headers = extra?.headers ?? (write ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' });
      const init: RequestInit = { method: write ? 'POST' : 'GET', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers, signal };
      if (payload !== undefined) init.body = payload;
      const pending = Promise.resolve().then(() => {
        checkpoint();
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
    } finally { clearTimeout(timer); }
  }

  return { base, checked, request };
}
