/**
 * Runtime compatibility shims for legacy desktop browsers still used in retail stores
 * (e.g. Windows 7 Chrome/Edge 109, Chromium 86+ based 360/QQ browsers, Safari 14-17.3).
 *
 * Every polyfill is strictly guarded so native implementations on modern browsers run untouched.
 */

function createNamedError(name: string, message: string): Error {
  if (typeof DOMException === 'function') {
    try { return new DOMException(message, name); } catch { /* Fallback below for older DOMException constructors. */ }
  }
  const error = new Error(message);
  error.name = name;
  return error;
}
const createAbortError = (message = 'The operation was aborted.'): Error => createNamedError('AbortError', message);
const createTimeoutError = (): Error => createNamedError('TimeoutError', 'The operation timed out.');

const fallbackAbortReasons = new WeakMap<AbortSignal, unknown>();
const wrappedAbortMethods = new WeakSet<Function>();

function signalReason(signal: AbortSignal): unknown {
  if (signal && typeof signal === 'object' && 'reason' in signal && signal.reason !== undefined) return signal.reason;
  if (signal && typeof signal === 'object' && fallbackAbortReasons.has(signal)) return fallbackAbortReasons.get(signal);
  return createAbortError();
}

function abortControllerWithReason(controller: AbortController, reason: unknown): void {
  const effectiveReason = reason !== undefined ? reason : createAbortError();
  if (!controller.signal.aborted && !fallbackAbortReasons.has(controller.signal)) {
    fallbackAbortReasons.set(controller.signal, effectiveReason);
  }
  try { controller.abort(effectiveReason); } catch { controller.abort(); }
}

function createAbortSignalAbortFallback(ControllerCtor?: typeof AbortController): (reason?: unknown) => AbortSignal {
  return function abort(reason?: unknown): AbortSignal {
    const Ctor = ControllerCtor ?? (typeof AbortController === 'function' ? AbortController : undefined);
    if (typeof Ctor !== 'function') throw new TypeError('AbortController is not available.');
    const controller = new Ctor();
    abortControllerWithReason(controller, reason);
    return controller.signal;
  };
}

type CleanupEntry = {
  readonly sources: readonly AbortSignal[];
  readonly onAbort: () => void;
};

const fallbackControllers = new WeakMap<AbortSignal, AbortController>();

function detachAbortListeners(sources: readonly AbortSignal[], listener: () => void): void {
  for (const source of sources) {
    try {
      source.removeEventListener('abort', listener);
    } catch {
      /* Ignore detached targets. */
    }
  }
}

const cleanupRegistry = typeof FinalizationRegistry === 'function'
  ? new FinalizationRegistry<CleanupEntry>(entry => {
      detachAbortListeners(entry.sources, entry.onAbort);
    })
  : null;

function createWeakAbortListener(
  sources: readonly AbortSignal[],
  controllerRef: WeakRef<AbortController>,
  unregisterToken: object | null,
): { readonly onAbort: (this: AbortSignal) => void; readonly dispose: () => void } {
  let settled = false;
  const dispose = () => {
    if (settled) return;
    settled = true;
    detachAbortListeners(sources, onAbort);
    if (cleanupRegistry && unregisterToken) {
      try {
        cleanupRegistry.unregister(unregisterToken);
      } catch {
        /* Ignore already unregistered tokens. */
      }
    }
  };
  const onAbort = function (this: AbortSignal) {
    if (settled) return;
    dispose();
    const target = controllerRef.deref();
    if (target && !target.signal.aborted) {
      abortControllerWithReason(target, signalReason(this));
    }
  };
  return { onAbort, dispose };
}

function createStrongAbortListener(
  sources: readonly AbortSignal[],
  controller: AbortController,
): { readonly onAbort: (this: AbortSignal) => void; readonly dispose: () => void } {
  let settled = false;
  const dispose = () => {
    if (settled) return;
    settled = true;
    detachAbortListeners(sources, onAbort);
  };
  const onAbort = function (this: AbortSignal) {
    if (settled) return;
    dispose();
    if (!controller.signal.aborted) {
      abortControllerWithReason(controller, signalReason(this));
    }
  };
  return { onAbort, dispose };
}

function combineAbortSignalsFallbackInternal(signals: Iterable<AbortSignal>): {
  readonly signal: AbortSignal;
  readonly dispose: () => void;
} {
  if (signals === null || signals === undefined || typeof signals[Symbol.iterator] !== 'function') {
    throw new TypeError('AbortSignal.any requires an iterable of AbortSignal objects.');
  }
  const list = Array.from(signals);
  const unique: AbortSignal[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || typeof item.aborted !== 'boolean' || typeof item.addEventListener !== 'function') {
      throw new TypeError('AbortSignal.any received a non-AbortSignal element.');
    }
    if (item.aborted) {
      const controller = new AbortController();
      abortControllerWithReason(controller, signalReason(item));
      return { signal: controller.signal, dispose: () => {} };
    }
    if (!unique.includes(item)) unique.push(item);
  }

  const controller = new AbortController();
  const signal = controller.signal;
  if (unique.length === 0) return { signal, dispose: () => {} };

  let onAbort: (this: AbortSignal) => void;
  let dispose: () => void;
  if (typeof WeakRef === 'function') {
    fallbackControllers.set(signal, controller);
    const unregisterToken = cleanupRegistry ? {} : null;
    ({ onAbort, dispose } = createWeakAbortListener(unique, new WeakRef(controller), unregisterToken));
    if (cleanupRegistry && unregisterToken) {
      cleanupRegistry.register(signal, { sources: unique, onAbort }, unregisterToken);
    }
  } else {
    ({ onAbort, dispose } = createStrongAbortListener(unique, controller));
  }

  for (const source of unique) {
    source.addEventListener('abort', onAbort, { once: true });
  }
  return { signal, dispose };
}

/**
 * Combines multiple AbortSignals and returns an explicit dispose handle so callers can detach
 * fallback listeners deterministically when an operation completes without waiting for GC.
 */
export function combineAbortSignalsWithCleanup(signals: Iterable<AbortSignal>): {
  readonly signal: AbortSignal;
  readonly dispose: () => void;
} {
  const currentAny = typeof AbortSignal === 'function'
    ? (AbortSignal as unknown as { any?: (input: Iterable<AbortSignal>) => AbortSignal }).any
    : undefined;
  if (typeof currentAny === 'function' && currentAny !== combineAbortSignalsFallback) {
    return { signal: currentAny.call(AbortSignal, signals), dispose: () => {} };
  }
  return combineAbortSignalsFallbackInternal(signals);
}

/**
 * Combines multiple AbortSignals into one that aborts as soon as any input aborts.
 * Uses native AbortSignal.any when available; otherwise uses a leak-free fallback.
 */
export function combineAbortSignals(signals: Iterable<AbortSignal>): AbortSignal {
  return combineAbortSignalsWithCleanup(signals).signal;
}

export function combineAbortSignalsFallback(signals: Iterable<AbortSignal>): AbortSignal {
  return combineAbortSignalsFallbackInternal(signals).signal;
}

function timeoutAbortSignalFallback(milliseconds: number): AbortSignal {
  const ms = Number(milliseconds);
  if (!Number.isFinite(ms) || ms < 0) {
    throw new TypeError('AbortSignal.timeout requires a non-negative finite number of milliseconds.');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    abortControllerWithReason(controller, createTimeoutError());
  }, ms);
  const maybeTimer = timer as unknown as { unref?: () => void };
  maybeTimer.unref?.();
  return controller.signal;
}

function defineMethod(target: object, name: PropertyKey, value: unknown): void {
  try {
    Object.defineProperty(target, name, { value, writable: true, enumerable: false, configurable: true });
  } catch { /* Ignore read-only or non-extensible targets on locked-down environments. */ }
}

function structuredCloneFallback<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'symbol') {
      throw new TypeError('Cannot clone function or symbol.');
    }
    return value;
  }
  const objectValue = value as unknown as object;
  if (seen.has(objectValue)) return seen.get(objectValue) as T;

  if (value instanceof Date) return new Date(value.getTime()) as unknown as T;
  if (value instanceof RegExp) return new RegExp(value.source, value.flags) as unknown as T;
  if (value instanceof ArrayBuffer) return value.slice(0) as unknown as T;
  if (ArrayBuffer.isView(value)) {
    const view = value as ArrayBufferView;
    const copiedBytes = new Uint8Array(view.byteLength);
    copiedBytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    const bufferCopy = copiedBytes.buffer;
    if (view instanceof DataView) return new DataView(bufferCopy) as unknown as T;
    const Ctor = (view as unknown as { constructor: new (buf: ArrayBuffer) => ArrayBufferView }).constructor;
    return new Ctor(bufferCopy) as unknown as T;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    seen.set(objectValue, out);
    for (let i = 0; i < value.length; i++) {
      if (i in value) out[i] = structuredCloneFallback(value[i], seen);
    }
    return out as unknown as T;
  }
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(objectValue, out);
    value.forEach((v, k) => {
      out.set(structuredCloneFallback(k, seen), structuredCloneFallback(v, seen));
    });
    return out as unknown as T;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    seen.set(objectValue, out);
    value.forEach(v => {
      out.add(structuredCloneFallback(v, seen));
    });
    return out as unknown as T;
  }

  const out: Record<string, unknown> = Object.getPrototypeOf(objectValue) === null ? Object.create(null) : {};
  seen.set(objectValue, out);
  for (const key of Object.keys(objectValue as Record<string, unknown>)) {
    Object.defineProperty(out, key, {
      value: structuredCloneFallback((objectValue as Record<string, unknown>)[key], seen),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out as unknown as T;
}

function randomUuidFallback(getRandomValues: (array: Uint8Array) => Uint8Array): `${string}-${string}-${string}-${string}-${string}` {
  const bytes = getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex: string[] = [];
  for (let i = 0; i < 16; i++) {
    hex.push(bytes[i]!.toString(16).padStart(2, '0'));
  }
  return `${hex[0]}${hex[1]}${hex[2]}${hex[3]}-${hex[4]}${hex[5]}-${hex[6]}${hex[7]}-${hex[8]}${hex[9]}-${hex[10]}${hex[11]}${hex[12]}${hex[13]}${hex[14]}${hex[15]}`;
}

export interface BrowserCompatEnvironment {
  AbortController?: typeof AbortController;
  AbortSignal?: typeof AbortSignal;
  Object?: typeof Object;
  Array?: typeof Array;
  String?: typeof String;
  structuredClone?: typeof structuredClone;
  crypto?: {
    getRandomValues?: (array: Uint8Array) => Uint8Array;
    randomUUID?: () => string;
  };
}

/**
 * Installs missing modern JS/Web APIs on the given environment (defaults to globalThis).
 * Safe to call repeatedly; existing native implementations are never overwritten.
 */
export function installBrowserCompat(env: BrowserCompatEnvironment = globalThis as unknown as BrowserCompatEnvironment): void {
  const SignalCtor = env.AbortSignal as (typeof AbortSignal & { any?: unknown; timeout?: unknown; abort?: unknown }) | undefined;
  if (typeof SignalCtor === 'function') {
    if (typeof SignalCtor.any !== 'function') defineMethod(SignalCtor, 'any', combineAbortSignalsFallback);
    if (typeof SignalCtor.timeout !== 'function') defineMethod(SignalCtor, 'timeout', timeoutAbortSignalFallback);
    if (typeof SignalCtor.abort !== 'function') defineMethod(SignalCtor, 'abort', createAbortSignalAbortFallback(env.AbortController));

    const SignalProto = SignalCtor.prototype as (AbortSignal & Record<string, unknown>) | undefined;
    if (SignalProto && !('reason' in SignalProto)) {
      try {
        Object.defineProperty(SignalProto, 'reason', {
          get(this: AbortSignal): unknown {
            if (!this.aborted) return undefined;
            if (fallbackAbortReasons.has(this)) return fallbackAbortReasons.get(this);
            const fallback = createAbortError();
            fallbackAbortReasons.set(this, fallback);
            return fallback;
          },
          enumerable: true,
          configurable: true,
        });
      } catch { /* Ignore read-only prototypes. */ }

      const abortProto = env.AbortController?.prototype as (AbortController & { abort: (...args: unknown[]) => void }) | undefined;
      if (abortProto && typeof abortProto.abort === 'function' && !wrappedAbortMethods.has(abortProto.abort)) {
        const originalAbort = abortProto.abort;
        const wrappedAbort = function (this: AbortController, ...args: unknown[]): void {
          if (this?.signal && !this.signal.aborted && !fallbackAbortReasons.has(this.signal)) {
            fallbackAbortReasons.set(this.signal, args.length > 0 && args[0] !== undefined ? args[0] : createAbortError());
          }
          originalAbort.apply(this, args);
        };
        wrappedAbortMethods.add(wrappedAbort);
        defineMethod(abortProto, 'abort', wrappedAbort);
      }
    }
    if (SignalProto && typeof SignalProto.throwIfAborted !== 'function') {
      defineMethod(SignalProto, 'throwIfAborted', function throwIfAborted(this: AbortSignal): void {
        if (this.aborted) throw signalReason(this);
      });
    }
  }

  const ObjectCtor = env.Object as (typeof Object & { hasOwn?: unknown }) | undefined;
  if (typeof ObjectCtor === 'function' && typeof ObjectCtor.hasOwn !== 'function') {
    defineMethod(ObjectCtor, 'hasOwn', function hasOwn(target: object, property: PropertyKey): boolean {
      if (target === null || target === undefined) {
        throw new TypeError('Cannot convert undefined or null to object');
      }
      return Object.prototype.hasOwnProperty.call(Object(target), property);
    });
  }

  const ArrayProto = env.Array?.prototype as (unknown[] & Record<string, unknown>) | undefined;
  if (ArrayProto) {
    if (typeof ArrayProto.at !== 'function') {
      defineMethod(ArrayProto, 'at', function at<T>(this: readonly T[], index: number): T | undefined {
        const len = this.length >>> 0;
        const n = Math.trunc(Number(index)) || 0;
        const k = n < 0 ? len + n : n;
        if (k < 0 || k >= len) return undefined;
        return this[k];
      });
    }
    if (typeof ArrayProto.findLast !== 'function') {
      defineMethod(ArrayProto, 'findLast', function findLast<T>(
        this: readonly T[],
        predicate: (value: T, index: number, obj: readonly T[]) => unknown,
        thisArg?: unknown,
      ): T | undefined {
        for (let i = (this.length >>> 0) - 1; i >= 0; i--) {
          const val = this[i]!;
          if (predicate.call(thisArg, val, i, this)) return val;
        }
        return undefined;
      });
    }
    if (typeof ArrayProto.findLastIndex !== 'function') {
      defineMethod(ArrayProto, 'findLastIndex', function findLastIndex<T>(
        this: readonly T[],
        predicate: (value: T, index: number, obj: readonly T[]) => unknown,
        thisArg?: unknown,
      ): number {
        for (let i = (this.length >>> 0) - 1; i >= 0; i--) {
          if (predicate.call(thisArg, this[i]!, i, this)) return i;
        }
        return -1;
      });
    }
    if (typeof ArrayProto.toSorted !== 'function') {
      defineMethod(ArrayProto, 'toSorted', function toSorted<T>(this: readonly T[], compareFn?: (a: T, b: T) => number): T[] {
        if (compareFn !== undefined && typeof compareFn !== 'function') {
          throw new TypeError('The comparison function must be either a function or undefined.');
        }
        return Array.from(this).sort(compareFn);
      });
    }
    if (typeof ArrayProto.toReversed !== 'function') {
      defineMethod(ArrayProto, 'toReversed', function toReversed<T>(this: readonly T[]): T[] {
        return Array.from(this).reverse();
      });
    }
    if (typeof ArrayProto.toSpliced !== 'function') {
      defineMethod(ArrayProto, 'toSpliced', function toSpliced<T>(
        this: readonly T[],
        start?: number,
        deleteCount?: number,
        ...items: T[]
      ): T[] {
        const copy = Array.from(this);
        if (arguments.length === 0) return copy;
        if (arguments.length === 1) {
          copy.splice(start!);
        } else {
          copy.splice(start!, deleteCount!, ...items);
        }
        return copy;
      });
    }
    if (typeof ArrayProto.with !== 'function') {
      defineMethod(ArrayProto, 'with', function arrayWith<T>(this: readonly T[], index: number, value: T): T[] {
        const copy = Array.from(this);
        const len = copy.length;
        const n = Math.trunc(Number(index)) || 0;
        const actual = n < 0 ? len + n : n;
        if (actual < 0 || actual >= len) {
          throw new RangeError(`Invalid index : ${index}`);
        }
        copy[actual] = value;
        return copy;
      });
    }
  }

  const StringProto = env.String?.prototype as (string & Record<string, unknown>) | undefined;
  if (StringProto) {
    if (typeof StringProto.at !== 'function') {
      defineMethod(StringProto, 'at', function at(this: string, index: number): string | undefined {
        const s = String(this);
        const n = Math.trunc(Number(index)) || 0;
        const k = n < 0 ? s.length + n : n;
        if (k < 0 || k >= s.length) return undefined;
        return s.charAt(k);
      });
    }
    if (typeof StringProto.replaceAll !== 'function') {
      defineMethod(StringProto, 'replaceAll', function replaceAll(
        this: string,
        searchValue: string | RegExp,
        replaceValue: string | ((substring: string, ...args: unknown[]) => string),
      ): string {
        if (this === null || this === undefined) {
          throw new TypeError('String.prototype.replaceAll called on null or undefined');
        }
        const str = String(this);
        if (searchValue instanceof RegExp) {
          if (!searchValue.global) {
            throw new TypeError('String.prototype.replaceAll called with a non-global RegExp argument');
          }
          return str.replace(searchValue, replaceValue as never);
        }
        const search = String(searchValue);
        if (search.length === 0) {
          const chars = Array.from(str);
          if (typeof replaceValue === 'function') {
            let out = replaceValue('', 0, str);
            let offset = 0;
            for (const ch of chars) {
              offset += ch.length;
              out += ch + replaceValue('', offset, str);
            }
            return out;
          }
          const rep = String(replaceValue);
          return rep + chars.join(rep) + rep;
        }
        if (typeof replaceValue === 'function') {
          let out = '';
          let pos = 0;
          while (true) {
            const idx = str.indexOf(search, pos);
            if (idx < 0) return out + str.slice(pos);
            out += str.slice(pos, idx) + String(replaceValue(search, idx, str));
            pos = idx + search.length;
          }
        }
        const rep = String(replaceValue);
        return str.split(search).join(rep);
      });
    }
  }

  if (typeof env.structuredClone !== 'function') {
    env.structuredClone = structuredCloneFallback as typeof structuredClone;
  }

  const cryptoObj = env.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function' && typeof cryptoObj.randomUUID !== 'function') {
    try {
      defineMethod(cryptoObj, 'randomUUID', () => randomUuidFallback(arr => cryptoObj.getRandomValues!(arr)));
    } catch {
      /* Ignore read-only crypto objects on locked-down environments. */
    }
  }
}

installBrowserCompat();
