import path from 'node:path';
import { createHash } from 'node:crypto';
import { statfs, lstat, realpath, open } from 'node:fs/promises';
import { constants } from 'node:fs';

export type CapacityWriteKind = "session" | "upload";
export interface CapacityAdmissionLease extends ReturnType<LoginAdmission["acquire"]> { assertValid(): void; assertOperational?(): Promise<void>; complete?(knownOutcome: boolean): Promise<void> }
export interface CapacityAdmission { acquire(kind: CapacityWriteKind, signal?: AbortSignal): Promise<CapacityAdmissionLease>; close(): void }
export class CapacityAdmissionRejected extends Error {
  readonly code = "CAPACITY_ADMISSION_UNAVAILABLE"; readonly statusCode = 503; readonly reason: string; readonly retryAfterSeconds: number;
  constructor(reason: string, retryAfterSeconds: number) { super("New session or upload capacity is temporarily unavailable"); this.name = "CapacityAdmissionRejected"; this.reason = reason; this.retryAfterSeconds = retryAfterSeconds; }
}
export interface LoginRateBudget { readonly burst: number; readonly tokens: number; readonly intervalMillis: number }
export interface LoginAdmission { acquire(source: string, loginName: string): { release(): void } }
export class LoginAdmissionRejected extends Error {
  readonly code = 'LOGIN_ADMISSION_BUSY'; readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) { super('Login capacity is exhausted'); this.name = 'LoginAdmissionRejected'; this.retryAfterSeconds = retryAfterSeconds; }
}
type Bucket = { tokens: number; at: number; expiresAt: number };
export function createLoginAdmission(options: { readonly global: LoginRateBudget; readonly source: LoginRateBudget; readonly sourceAccount: LoginRateBudget; readonly entryTtlMillis: number; readonly maxEntries: number; readonly maxRetryAfterSeconds: number; readonly maxInFlightPerAccount?: number; readonly now: () => number }): LoginAdmission {
  const maxInFlightPerAccount = options?.maxInFlightPerAccount ?? 1, rates = [options?.global, options?.source, options?.sourceAccount];
  if (rates.some(r => !r || ![r.burst, r.tokens, r.intervalMillis].every(v => Number.isSafeInteger(v) && v > 0)) || ![options?.entryTtlMillis, options?.maxEntries, options?.maxRetryAfterSeconds, maxInFlightPerAccount].every(v => Number.isSafeInteger(v) && v > 0) || options.maxEntries < 3 || typeof options.now !== 'function' || rates.some(r => options.entryTtlMillis < r.burst / r.tokens * r.intervalMillis)) throw new TypeError('Explicit bounded login admission budgets and clock required');
  const [globalRate, sourceRate, pairRate] = rates.map(r => Object.freeze({ ...r })) as [LoginRateBudget, LoginRateBudget, LoginRateBudget];
  const { entryTtlMillis, maxEntries, maxRetryAfterSeconds, now } = options, buckets = new Map<string, Bucket>(), inFlight = new Map<string, number>();
  let global: Bucket | undefined, last = -Infinity;
  const key = (kind: string, value: unknown): string => createHash('sha256').update(kind).update('\0').update(JSON.stringify(value)).digest('hex');
  const time = (): number => { const v = now(); if (!Number.isFinite(v) || v < last) throw new TypeError('Monotonic login admission clock required'); last = v; return v; };
  const fresh = (r: LoginRateBudget, at: number): Bucket => ({ tokens: r.burst, at, expiresAt: at + entryTtlMillis });
  const refill = (b: Bucket, r: LoginRateBudget, at: number): void => { b.tokens = Math.min(r.burst, b.tokens + (at - b.at) * r.tokens / r.intervalMillis); b.at = at; b.expiresAt = at + entryTtlMillis; };
  const reject = (ms: number): never => { throw new LoginAdmissionRejected(Math.min(maxRetryAfterSeconds, Math.max(1, Math.ceil(ms / 1000)))); };
  return Object.freeze({ acquire(source: string, loginName: string) {
    if (typeof source !== 'string' || !source.length || source.length > 256 || typeof loginName !== 'string' || !loginName.length || Buffer.byteLength(loginName, 'utf8') > 256) throw new TypeError('Bounded socket source and exact login name required');
    const at = time(), sourceKey = key('source', source), pairKey = key('source-account', [source, loginName]), accountKey = key('account', loginName);
    for (const [id, b] of buckets) if (b.expiresAt <= at) buckets.delete(id);
    if (buckets.size + Number(!buckets.has(sourceKey)) + Number(!buckets.has(pairKey)) + inFlight.size + Number(!inFlight.has(accountKey)) > maxEntries) return reject(entryTtlMillis);
    global ??= fresh(globalRate, at);
    const a = buckets.get(sourceKey) ?? fresh(sourceRate, at), b = buckets.get(pairKey) ?? fresh(pairRate, at);
    refill(global, globalRate, at); refill(a, sourceRate, at); refill(b, pairRate, at);
    const cur = inFlight.get(accountKey) ?? 0;
    if (cur >= maxInFlightPerAccount) return reject(1);
    const wait = Math.max(...([[global, globalRate], [a, sourceRate], [b, pairRate]] as const).map(([s, r]) => s.tokens >= 1 ? 0 : (1 - s.tokens) * r.intervalMillis / r.tokens));
    if (wait > 0) return reject(wait);
    global.tokens--; a.tokens--; b.tokens--; buckets.set(sourceKey, a); buckets.set(pairKey, b); inFlight.set(accountKey, cur + 1);
    let released = false;
    return Object.freeze({ release() { if (!released) { released = true; const c = inFlight.get(accountKey) ?? 0; if (c <= 1) inFlight.delete(accountKey); else inFlight.set(accountKey, c - 1); } } });
  } });
}
export interface LocalDiskCapacityOptions { readonly paths: readonly string[]; readonly minimumFreeBytes?: bigint; readonly maxConcurrent?: number; readonly cacheTtlMillis?: number; readonly retryAfterSeconds?: number }
export function createLocalDiskCapacityAdmission(options: LocalDiskCapacityOptions): CapacityAdmission {
  const paths = [...new Set(options?.paths ?? [])];
  if (!paths.length || paths.some(p => typeof p !== "string" || !path.isAbsolute(p))) throw new TypeError("At least one absolute filesystem path is required for disk capacity checks");
  const minFree = options.minimumFreeBytes ?? 2n * 1024n * 1024n * 1024n, maxConc = options.maxConcurrent ?? 64, ttl = options.cacheTtlMillis ?? 5_000, retry = options.retryAfterSeconds ?? 5;
  if (typeof minFree !== "bigint" || minFree < 0n || !Number.isSafeInteger(maxConc) || maxConc < 1 || !Number.isSafeInteger(ttl) || ttl < 0 || !Number.isSafeInteger(retry) || retry < 1) throw new TypeError("Invalid local disk capacity admission thresholds");
  let closed = false, active = 0, cached: { ok: boolean; expiresAt: number } | undefined, inflight: Promise<boolean> | undefined;
  const checkFree = (): Promise<boolean> => cached && Date.now() < cached.expiresAt ? Promise.resolve(cached.ok) : inflight ??= (async () => { try { for (const t of paths) { const i = await statfs(t); if (BigInt(i.bavail) * BigInt(i.bsize) < minFree) return false; } return true; } catch { return false; } })().then(ok => { cached = { ok, expiresAt: Date.now() + ttl }; return ok; }).finally(() => { inflight = undefined; });
  return Object.freeze({
    async acquire(kind: CapacityWriteKind, signal?: AbortSignal): Promise<CapacityAdmissionLease> {
      if (kind !== "session" && kind !== "upload") throw new TypeError("Only new session or upload admission is supported");
      const checkGate = () => { if (signal?.aborted) throw Object.assign(new Error("Capacity admission was cancelled"), { name: "AbortError" }); if (closed) throw new CapacityAdmissionRejected("CLOSED", retry); if (active >= maxConc) throw new CapacityAdmissionRejected("IN_FLIGHT_LIMIT", retry); };
      checkGate(); const ok = await checkFree(); checkGate(); if (!ok) throw new CapacityAdmissionRejected("LOW_WATER", retry);
      active++; let released = false;
      return Object.freeze({ assertValid() { if (closed) throw new CapacityAdmissionRejected("CLOSED", retry); if (released) throw new CapacityAdmissionRejected("LEASE_RELEASED", retry); }, release() { if (!released) { released = true; active--; } } });
    },
    close() { closed = true; cached = undefined; },
  });
}
export function createReadinessProbe(work: (signal: AbortSignal) => Promise<boolean>, closing: () => boolean, options: { timeoutMs: number; maxWaiters: number } = { timeoutMs: 2000, maxWaiters: 32 }) {
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || !Number.isSafeInteger(options.maxWaiters) || options.maxWaiters < 1) throw new TypeError('Bounded readiness budgets required');
  type Waiter = { finish: (ready: boolean) => void };
  let pending: { controller: AbortController; waiters: Set<Waiter>; timer: ReturnType<typeof setTimeout> | undefined } | undefined;
  return (signal?: AbortSignal): Promise<boolean> => {
    if (closing() || signal?.aborted || pending?.controller.signal.aborted || pending && pending.waiters.size >= options.maxWaiters) return Promise.resolve(false);
    const start = !pending; pending ??= { controller: new AbortController(), waiters: new Set(), timer: undefined }; const flight = pending;
    const result = new Promise<boolean>(resolve => {
      const waiter: Waiter = { finish: ready => { flight.waiters.delete(waiter); signal?.removeEventListener('abort', abort); resolve(ready && !closing() && !signal?.aborted && !flight.controller.signal.aborted); } };
      const abort = () => { waiter.finish(false); if (flight.waiters.size === 0) flight.controller.abort(); };
      flight.waiters.add(waiter); signal?.addEventListener('abort', abort, { once: true });
    });
    if (start) {
      flight.timer = setTimeout(() => { flight.controller.abort(); for (const w of [...flight.waiters]) w.finish(false); }, options.timeoutMs);
      void Promise.resolve().then(() => work(flight.controller.signal)).catch(() => false).then(ready => { if (flight.timer) clearTimeout(flight.timer); if (pending === flight) pending = undefined; for (const w of [...flight.waiters]) w.finish(ready); });
    }
    return result;
  };
}
export async function readProductionCredentialRequestKey(filename: string): Promise<Buffer> {
  try {
    if (typeof filename !== 'string' || !path.isAbsolute(filename) || path.resolve(filename) !== filename || await realpath(filename) !== filename) throw Error();
    const parent = await lstat(path.dirname(filename)), before = await lstat(filename), uid = process.getuid?.();
    if (!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode & 0o022) !== 0 || !before.isFile() || before.isSymbolicLink() || (before.mode & 0o777) !== 0o600 || uid === undefined || before.uid !== uid || before.size !== 32) throw Error();
    const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const first = await file.stat(); if (first.dev !== before.dev || first.ino !== before.ino || first.uid !== uid || !first.isFile() || (first.mode & 0o777) !== 0o600 || first.size !== 32) throw Error();
      const bytes = Buffer.alloc(33), { bytesRead } = await file.read(bytes, 0, 33, 0), after = await file.stat();
      if (bytesRead !== 32 || after.dev !== first.dev || after.ino !== first.ino || after.size !== 32 || after.mode !== first.mode || after.uid !== first.uid || after.mtimeMs !== first.mtimeMs || after.ctimeMs !== first.ctimeMs) throw Error();
      return Buffer.from(bytes.subarray(0, 32));
    } finally { await file.close(); }
  } catch { throw new TypeError('Private credential request key is unavailable or invalid'); }
}
