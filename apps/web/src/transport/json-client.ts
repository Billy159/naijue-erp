import { httpErrorMessage, readTransport } from './http-error-message.ts';
import type { HttpQueryOptions } from './http-query.ts';
import { resolveSameOriginBase } from './http-stream.ts';

type Send = HttpQueryOptions['fetch'];
// Keep the final generation check and dispatch in the same turn, including after a superseding tab event.
export function guardBusinessFetch(send: Send, base: string, current: () => boolean, pending: () => Promise<void> | null) {
  const dispatch = async (url: string, init: RequestInit, started?: () => void) => {
    const path = new URL(url, base + '/').pathname;
    const root = new URL(base).pathname.replace(/\/$/, '');
    const route = path.startsWith(root + '/') ? path.slice(root.length) : '';
    if (!/^\/(?:auth\/(?:session|login|logout)$|(?:mobile-photos|replenishment|buying-scout)\/public\/)/.test(route)) {
      for (;;) {
        init.signal?.throwIfAborted();
        if (!current()) throw new Error('账号已变更，请重新核对单据。');
        const check = pending();
        if (!check) break;
        await check;
      }
    }
    started?.();
    return send(url, init);
  };
  return Object.assign((url: string, init: RequestInit) => dispatch(url, init), { dispatchCommand: dispatch });
}

// The standalone label and color-photo clients do not receive HttpQueryOptions.
let browserSend: (() => Send) | undefined;
export function bindBrowserSend(get: () => Send) {
  browserSend = get;
  return () => { if (browserSend === get) browserSend = undefined; };
}
export function browserBusinessFetch(): Send {
  return browserSend?.() ?? ((url, init) => fetch(url, init));
}

type JsonRequest = { method: 'GET' } | { method: 'POST'; body: unknown };

export function createJsonRequest(http: HttpQueryOptions) {
  const base = resolveSameOriginBase(http.origin.replace(/\/$/, ''), http.basePath);
  return async (path: string, request: JsonRequest, signal?: AbortSignal) => {
    if (!path.startsWith('/')) throw new TypeError('请求地址无效，请检查配置。');
    return readTransport(() => http.fetch(base + path, {
      method: request.method,
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json', ...(request.method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      ...(request.method === 'POST' ? { body: JSON.stringify(request.body ?? {}) } : {}),
      ...(signal ? { signal } : {}),
    }));
  };
}

type CommonKind = 'unauthenticated' | 'forbidden' | 'invalid' | 'network' | 'aborted' | 'server';
const statusKinds: Partial<Record<number, CommonKind>> = {
  401: 'unauthenticated', 403: 'forbidden', 400: 'invalid', 422: 'invalid',
};

export function createJsonClient<K extends string = never>(http: HttpQueryOptions, options: {
  ErrorType: new (kind: CommonKind | K, code: string, message: string, status?: number) => Error;
  kinds?: Partial<Record<number, K>>;
  messages: Partial<Record<number, string>>;
  malformedMessage: string;
}) {
  const send = createJsonRequest(http);
  const { ErrorType } = options;
  async function request<T>(path: string, init: JsonRequest, signal?: AbortSignal): Promise<T> {
    let response: Response | undefined;
    let payload: unknown = null;
    try {
      response = await send(path, init, signal);
      payload = await response.json();
    } catch (err) {
      if ((!response || response.ok) && (signal?.aborted || (err as { name?: unknown } | null)?.name === 'AbortError')) {
        throw new ErrorType('aborted', 'ABORTED', '请求已取消');
      }
      // A non-JSON error response still carries a meaningful HTTP status.
      if (!response) throw new ErrorType('network', 'NETWORK_ERROR', '网络连接中断，请检查网络后重试');
    }
    const { status } = response;
    if (!response.ok) {
      const error = (payload as { error?: { code?: unknown; message?: unknown } } | null)?.error;
      const code = typeof error?.code === 'string' ? error.code : `HTTP_${status}`;
      const message = httpErrorMessage(status, payload, options.messages[status] ??
        (status === 401 ? '登录已失效，请重新登录' : status === 503 || status === 429 ? undefined : '操作失败，请稍后重试'));
      throw new ErrorType(options.kinds?.[status] ?? statusKinds[status] ?? 'server', code, message, status);
    }
    if (payload == null) throw new ErrorType('network', 'MALFORMED_RESPONSE', options.malformedMessage, status);
    return payload as T;
  }
  return {
    get: <T>(path: string, signal?: AbortSignal) => request<T>(path, { method: 'GET' }, signal),
    post: <T>(path: string, body: unknown, signal?: AbortSignal) => request<T>(path, { method: 'POST', body }, signal),
  };
}
