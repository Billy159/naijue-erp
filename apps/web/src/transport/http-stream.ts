import { combineAbortSignalsWithCleanup } from '../browser-compat.ts';

const DEFAULT_MAX_RESPONSE_CHUNKS = 65_536;

export function boundedResourceOption(
  value: number | undefined,
  fallback: number,
  maximum: number,
  message: string,
): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) throw new TypeError(message);
  return result;
}

export function resolveSameOriginBase(
  origin: unknown,
  basePath: unknown,
  options?: { readonly httpsOnly?: boolean; readonly originMessage?: string; readonly clientMessage?: string },
): string {
  const originMessage = options?.originMessage ?? 'An explicit HTTP application origin is required.';
  const clientMessage = options?.clientMessage ?? 'A same-origin deployment basePath is required.';
  if (typeof origin !== 'string') throw new TypeError(originMessage);
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new TypeError(originMessage);
  }
  const protocolOk = options?.httpsOnly ? parsed.protocol === 'https:' : parsed.protocol === 'http:' || parsed.protocol === 'https:';
  if (!protocolOk || parsed.origin !== origin || parsed.username || parsed.password) {
    throw new TypeError(clientMessage);
  }
  if (typeof basePath !== 'string' || (basePath !== '' && !/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/.test(basePath))) {
    throw new TypeError(clientMessage);
  }
  return `${parsed.origin}${basePath.replace(/\/$/, '')}`;
}

export function waitForResponse<T>(pending: Promise<T>, signal: AbortSignal, interruption: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      cleanup();
      reject(interruption());
    };
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    // Install handlers even on an already-aborted read so late rejection is always consumed.
    pending.then(
      value => {
        cleanup();
        resolve(value);
      },
      error => {
        cleanup();
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}

export function cancelBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => {});
  } catch {
    /* Cleanup must not mask the safe error. */
  }
}

export function isJsonContentType(response: Response): boolean {
  return response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
}

export interface DeadlineContext {
  readonly signal: AbortSignal;
  readonly isTimedOut: () => boolean;
  readonly interrupted: () => Error;
  readonly checkpoint: () => void;
  readonly cleanup: () => void;
}

export function createDeadlineContext(
  callerSignal: AbortSignal,
  timeoutMs: number,
  createInterrupted: (timedOut: boolean) => Error,
): DeadlineContext {
  const controller = new AbortController();
  const deadline = performance.now() + timeoutMs;
  const { signal, dispose } = combineAbortSignalsWithCleanup([callerSignal, controller.signal]);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const isTimedOut = () => timedOut && !callerSignal.aborted;
  const interrupted = () => createInterrupted(isTimedOut());
  // Immediate stream promises can starve the timer's task queue. Check the same
  // monotonic budget synchronously as well; timers still detach stalled promises.
  const checkpoint = () => {
    if (callerSignal.aborted) throw interrupted();
    if (timedOut || performance.now() >= deadline) {
      timedOut = true;
      controller.abort();
      throw interrupted();
    }
    if (signal.aborted) throw interrupted();
  };
  return {
    signal,
    isTimedOut,
    interrupted,
    checkpoint,
    cleanup: () => {
      clearTimeout(timer);
      dispose();
    },
  };
}

export interface BoundedJsonReadOptions {
  readonly signal: AbortSignal;
  readonly limit: number;
  readonly maxChunks?: number;
  readonly checkpoint: () => void;
  readonly interrupted: () => Error;
  readonly invalidError: () => Error;
  readonly tooLargeError: () => Error;
}

export async function readBoundedResponseJson(response: Response, options: BoundedJsonReadOptions): Promise<unknown> {
  const { signal, limit, checkpoint, interrupted, invalidError, tooLargeError } = options;
  const maxChunks = options.maxChunks ?? DEFAULT_MAX_RESPONSE_CHUNKS;
  try {
    checkpoint();
  } catch (error) {
    cancelBody(response);
    throw error;
  }
  if (!isJsonContentType(response) || !response.body) {
    cancelBody(response);
    throw invalidError();
  }
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) {
    cancelBody(response);
    throw invalidError();
  }
  if (declared !== null && Number(declared) > limit) {
    cancelBody(response);
    throw tooLargeError();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let finished = false;
  const abort = () => {
    try {
      void reader.cancel().catch(() => {});
    } catch {
      /* Best-effort detach. */
    }
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      checkpoint();
      const part = await waitForResponse(reader.read(), signal, interrupted);
      checkpoint();
      if (part.done) {
        finished = true;
        break;
      }
      length += part.value.byteLength;
      if (length > limit || chunks.length >= maxChunks) throw tooLargeError();
      chunks.push(part.value);
    }
    checkpoint();
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      checkpoint();
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    let text: string;
    let data: unknown;
    checkpoint();
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      checkpoint();
      throw invalidError();
    }
    checkpoint();
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      checkpoint();
      throw invalidError();
    }
    checkpoint();
    return data;
  } finally {
    signal.removeEventListener('abort', abort);
    if (!finished) abort();
    try {
      reader.releaseLock();
    } catch {
      /* A broken/aborted stream must not retain the call. */
    }
  }
}
