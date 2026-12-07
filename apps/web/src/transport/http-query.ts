import {
  boundedResourceOption,
  cancelBody,
  createDeadlineContext,
  readBoundedResponseJson,
  resolveSameOriginBase,
  waitForResponse,
} from './http-stream.ts';
export { cancelBody, waitForResponse };

export type QueryFetch = (input: string, init: RequestInit) => Promise<Response>;
export interface HttpQueryOptions {
  readonly fetch: QueryFetch;
  readonly origin: string;
  readonly basePath: string;
  readonly maxResponseBytes?: number;
  readonly timeoutMs?: number;
}
export type HttpQueryErrorKind = 'unauthenticated' | 'forbidden' | 'conflict' | 'unavailable'
  | 'not-found' | 'not-implemented' | 'invalid-request' | 'too-large' | 'network'
  | 'aborted' | 'timeout' | 'malformed-response' | 'http';
const messages: Readonly<Record<HttpQueryErrorKind, string>> = {
  unauthenticated: 'Authentication is required for this read.', forbidden: 'This read is not authorized.',
  conflict: 'This read conflicts with the current server state.', unavailable: 'The requested facts are not available yet.',
  'not-found': 'The requested read target was not found.', 'not-implemented': 'This read capability is not configured.',
  'invalid-request': 'The read parameters were rejected.', 'too-large': 'The read exceeds a technical size limit.',
  network: 'The read could not reach the server.', aborted: 'The read was cancelled.', timeout: 'The read timed out.',
  'malformed-response': 'The server did not return a valid read response.', http: 'The server could not complete this read.',
};
export class HttpQueryError extends Error {
  readonly kind: HttpQueryErrorKind;
  readonly code: string;
  readonly status: number | null;
  constructor(kind: HttpQueryErrorKind, code: string, status: number | null = null) {
    super(messages[kind]); this.name = kind === 'aborted' ? 'AbortError' : 'HttpQueryError';
    this.kind = kind; this.code = code; this.status = status;
  }
}
const MAX_REQUEST_BYTES = 65_536;
const serverCodes: Readonly<Record<number, readonly string[]>> = {
  400: ['INVALID_INVENTORY_INPUT', 'INVALID_PRODUCT_QUERY', 'INVALID_JSON'], 401: ['UNAUTHENTICATED'],
  403: ['FORBIDDEN'], 404: ['PRODUCT_IMAGE_NOT_FOUND'], 408: ['INVENTORY_READ_ABORTED', 'PRODUCT_READ_ABORTED'],
  409: ['CONFLICT'], 413: ['BODY_TOO_LARGE', 'PRODUCT_READ_TOO_LARGE'], 415: ['UNSUPPORTED_MEDIA_TYPE'],
  500: ['INTERNAL_ERROR'], 501: ['PRODUCT_MEDIA_NOT_IMPLEMENTED'], 503: ['INVENTORY_NOT_READY', 'PRODUCT_MEDIA_NOT_READY', 'SERVICE_NOT_READY', 'SERVICE_UNAVAILABLE'],
};
function statusError(status: number, code?: string): HttpQueryError {
  const kinds: Readonly<Record<number, HttpQueryErrorKind>> = { 400: 'invalid-request', 401: 'unauthenticated',
    403: 'forbidden', 404: 'not-found', 408: 'aborted', 409: 'conflict', 413: 'too-large', 415: 'invalid-request',
    422: 'invalid-request', 501: 'not-implemented', 503: 'unavailable' };
  const fallback: Readonly<Record<number, string>> = { 400: 'INVALID_QUERY', 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN',
    404: 'NOT_FOUND', 408: 'READ_ABORTED', 409: 'CONFLICT', 413: 'READ_TOO_LARGE', 415: 'UNSUPPORTED_MEDIA_TYPE',
    422: 'UNPROCESSABLE_ENTITY', 500: 'INTERNAL_ERROR', 501: 'NOT_IMPLEMENTED', 503: 'SERVICE_UNAVAILABLE' };
  return new HttpQueryError(kinds[status] ?? 'http', code ?? fallback[status] ?? 'HTTP_ERROR', status);
}
export interface HttpJsonQuery {
  post<T>(path: string, body: unknown, signal: AbortSignal, validate: (value: unknown) => T, inventoryView?: 'page' | 'total'): Promise<T>;
}
/** Construction is inert. One explicit call makes at most one structured JSON POST.
 * An endpoint may explicitly pass its shared server request budget; defaults stay 64 KiB. */
export function createHttpJsonQuery(options: HttpQueryOptions, requestBudgetBytes?: number, extraServerCodes?: Readonly<Record<number, readonly string[]>>): HttpJsonQuery {
  if (typeof options?.fetch !== 'function') throw new TypeError('An injected fetch implementation is required.');
  const fetch = options.fetch;
  const base = resolveSameOriginBase(options.origin, options.basePath, {
    originMessage: 'An explicit HTTP application origin is required.',
    clientMessage: 'An explicit same-origin HTTP application origin and basePath are required.',
  });
  const limit = boundedResourceOption(options.maxResponseBytes, 8 * 1024 * 1024, 32 * 1024 * 1024, 'Invalid HTTP query resource limit.');
  const timeoutMs = boundedResourceOption(options.timeoutMs, 30_000, 120_000, 'Invalid HTTP query resource limit.');
  const requestLimit = boundedResourceOption(requestBudgetBytes, MAX_REQUEST_BYTES, 32 * 1024 * 1024, 'Invalid HTTP query resource limit.');
  return Object.freeze({ async post<T>(path: string, body: unknown, callerSignal: AbortSignal, validate: (value: unknown) => T, inventoryView?: 'page' | 'total'): Promise<T> {
    // Fixed local route segments also include explicit API versions such as v2.
    if (!/^\/(?:[a-z0-9-]+\/)*[a-z0-9-]+$/.test(path) || /[\r\n]/.test(path)) throw new HttpQueryError('invalid-request', 'INVALID_QUERY_ROUTE');
    if (callerSignal.aborted) throw new HttpQueryError('aborted', 'QUERY_ABORTED');
    let payload: string;
    try {
      const serialized = JSON.stringify(body);
      if (typeof serialized !== 'string') throw new Error();
      payload = serialized;
    } catch { throw new HttpQueryError('invalid-request', 'INVALID_QUERY_BODY'); }
    if (new TextEncoder().encode(payload).byteLength > requestLimit) throw new HttpQueryError('too-large', 'REQUEST_TOO_LARGE');
    const deadline = createDeadlineContext(callerSignal, timeoutMs, timedOut =>
      timedOut ? new HttpQueryError('timeout', 'QUERY_TIMEOUT') : new HttpQueryError('aborted', 'QUERY_ABORTED'),
    );
    const { signal, checkpoint: ensureActive, interrupted } = deadline;
    const readJson = (response: Response, maxBytes: number) =>
      readBoundedResponseJson(response, {
        signal,
        limit: maxBytes,
        checkpoint: ensureActive,
        interrupted,
        invalidError: () => new HttpQueryError('malformed-response', 'INVALID_RESPONSE'),
        tooLargeError: () => new HttpQueryError('too-large', 'RESPONSE_TOO_LARGE'),
      });
    const url = `${base}${path}`;
    try {
      const pending = Promise.resolve().then(() => {
        ensureActive();
        return fetch(url, { method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
          redirect: 'error', headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(inventoryView ? { 'X-Naijue-Inventory-View': inventoryView } : {}) }, body: payload, signal });
      });
      void pending.then(response => { if (signal.aborted) cancelBody(response); }, () => {});
      const response = await waitForResponse(pending, signal, interrupted);
      try { ensureActive(); } catch (error) { cancelBody(response); throw error; }
      if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url)) {
        cancelBody(response); throw new HttpQueryError('malformed-response', 'UNEXPECTED_REDIRECT');
      }
      if (!response.ok) {
        let code: string | undefined;
        try {
          const data = await readJson(response, Math.min(limit, 16_384));
          if (data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 1 && 'error' in data) {
            const error = data.error;
            if (error && typeof error === 'object' && !Array.isArray(error) && Object.keys(error).length === 2
              && 'code' in error && typeof error.code === 'string' && 'message' in error && typeof error.message === 'string'
              && (serverCodes[response.status]?.includes(error.code) || extraServerCodes?.[response.status]?.includes(error.code))) code = error.code;
          }
        } catch { ensureActive(); /* Status remains authoritative for malformed error bodies. */ }
        throw statusError(response.status, code);
      }
      if (response.status !== 200) { cancelBody(response); throw new HttpQueryError('malformed-response', 'INVALID_RESPONSE'); }
      const data = await readJson(response, limit);
      ensureActive();
      let result: T;
      try { result = validate(data); } catch { ensureActive(); throw new HttpQueryError('malformed-response', 'INVALID_RESPONSE'); }
      // Synchronous decode/validation cannot be preempted, but may never publish
      // a success after the elapsed budget has expired.
      ensureActive();
      return result;
    } catch (error: unknown) {
      ensureActive();
      if (error instanceof HttpQueryError) throw error;
      throw new HttpQueryError('network', 'NETWORK_ERROR');
    } finally { deadline.cleanup(); }
  } });
}
