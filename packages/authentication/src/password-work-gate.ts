import type { AuthenticationPasswordWork, PasswordCodec, PasswordWorkKind } from './ports.ts';

export class PasswordWorkRejected extends Error {
  readonly code: 'PASSWORD_WORK_BUSY' | 'AUTHENTICATION_CANCELLED';
  readonly retryAfterSeconds: number;
  constructor(code: PasswordWorkRejected['code'], retryAfterSeconds: number) {
    super(code === 'PASSWORD_WORK_BUSY' ? 'Password work capacity is exhausted' : 'Authentication was cancelled');
    this.name = 'PasswordWorkRejected'; this.code = code; this.retryAfterSeconds = retryAfterSeconds;
  }
}
export function assertAuthenticationActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PasswordWorkRejected('AUTHENTICATION_CANCELLED', 0);
}
export interface PasswordWorkGate {
  run<T>(kind: PasswordWorkKind, work: () => Promise<T>, signal?: AbortSignal): Promise<T>;
}
export function createPasswordWorkGate(options: {
  readonly maxConcurrent: number; readonly maxAnonymous: number; readonly retryAfterSeconds: number;
  readonly maxQueue?: number; readonly queueTimeoutMillis?: number;
}): PasswordWorkGate {
  const maxQueue = options?.maxQueue ?? 0;
  const queueTimeoutMillis = options?.queueTimeoutMillis ?? 2000;
  if (![options?.maxConcurrent, options?.maxAnonymous, options?.retryAfterSeconds].every(value => Number.isSafeInteger(value) && value > 0)
    || options.maxAnonymous > options.maxConcurrent
    || !Number.isSafeInteger(maxQueue) || maxQueue < 0
    || !Number.isSafeInteger(queueTimeoutMillis) || queueTimeoutMillis <= 0) {
    throw new TypeError('Explicit finite password work budgets required');
  }
  const {maxConcurrent, maxAnonymous, retryAfterSeconds} = options;
  let active = 0, anonymous = 0;
  type Waiter = {
    readonly kind: PasswordWorkKind;
    readonly grant: () => void;
    readonly reject: (error: Error) => void;
    readonly cleanup: () => void;
  };
  const waiters: Waiter[] = [];
  const canStart = (kind: PasswordWorkKind): boolean => active < maxConcurrent && (kind !== 'login' || anonymous < maxAnonymous);
  const acquireSlot = (kind: PasswordWorkKind): void => { active++; if (kind === 'login') anonymous++; };
  const drain = (): void => {
    for (let i = 0; i < waiters.length; ) {
      const waiter = waiters[i]!;
      if (canStart(waiter.kind)) {
        waiters.splice(i, 1);
        waiter.cleanup();
        acquireSlot(waiter.kind);
        waiter.grant();
        continue;
      }
      i++;
    }
  };
  const waitForSlot = (kind: PasswordWorkKind, signal?: AbortSignal): Promise<void> => {
    if (maxQueue === 0 || waiters.length >= maxQueue) {
      return Promise.reject(new PasswordWorkRejected('PASSWORD_WORK_BUSY', retryAfterSeconds));
    }
    return new Promise<void>((resolve, reject) => {
      const remove = (): boolean => {
        const index = waiters.indexOf(entry);
        if (index < 0) return false;
        waiters.splice(index, 1);
        return true;
      };
      const onAbort = (): void => {
        if (!remove()) return;
        entry.cleanup();
        reject(new PasswordWorkRejected('AUTHENTICATION_CANCELLED', 0));
      };
      const timer = setTimeout(() => {
        if (!remove()) return;
        entry.cleanup();
        reject(new PasswordWorkRejected('PASSWORD_WORK_BUSY', retryAfterSeconds));
      }, queueTimeoutMillis);
      timer.unref?.();
      const entry: Waiter = {
        kind,
        grant: resolve,
        reject,
        cleanup() {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      waiters.push(entry);
    });
  };
  return Object.freeze({async run<T>(kind: PasswordWorkKind, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!['login', 'authenticated'].includes(kind) || typeof work !== 'function') throw new TypeError('Explicit password work category required');
    assertAuthenticationActive(signal);
    if (canStart(kind)) acquireSlot(kind);
    else await waitForSlot(kind, signal);
    try {
      const result = await work(); // Do not race this promise with abort: the native worker still owns the slot.
      assertAuthenticationActive(signal); return result;
    } finally { active--; if (kind === 'login') anonymous--; drain(); }
  }});
}
export function createAuthenticationPasswordWork(raw: PasswordCodec, gate: PasswordWorkGate, options: {
  readonly supports: (encoded: string) => boolean; readonly dummyHash: string;
}): AuthenticationPasswordWork {
  if (typeof raw?.hash !== 'function' || typeof raw?.verify !== 'function' || typeof gate?.run !== 'function'
    || typeof options?.supports !== 'function' || !options.supports(options.dummyHash)) throw new TypeError('Explicit codec, shared work gate and supported fixed dummy required');
  const {supports, dummyHash} = options;
  return Object.freeze({
    async verify(password: string, encoded: string | undefined, kind: PasswordWorkKind, signal?: AbortSignal) {
      const supported = typeof encoded === 'string' && supports(encoded);
      const matches = await gate.run(kind, () => raw.verify(password, supported ? encoded : dummyHash), signal);
      return supported && matches;
    },
    hash(password: string, signal?: AbortSignal) { return gate.run('authenticated', () => raw.hash(password), signal); }
  });
}
export function gatePasswordCodec(raw: PasswordCodec, gate: PasswordWorkGate, kind: PasswordWorkKind): PasswordCodec {
  return Object.freeze({hash: (password: string) => gate.run(kind, () => raw.hash(password)),
    verify: (password: string, encoded: string) => gate.run(kind, () => raw.verify(password, encoded))});
}
