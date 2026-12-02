import { statfs } from 'node:fs/promises';
import path from 'node:path';
import { CapacityAdmissionRejected } from './capacity-admission.ts';
import type { CapacityAdmission, CapacityAdmissionLease, CapacityWriteKind } from './capacity-admission.ts';

export interface LocalDiskCapacityOptions {
  readonly paths: readonly string[];
  readonly minimumFreeBytes?: bigint;
  readonly maxConcurrent?: number;
  readonly cacheTtlMillis?: number;
  readonly retryAfterSeconds?: number;
}

const DEFAULT_MIN_FREE_BYTES = 2n * 1024n * 1024n * 1024n; // 2 GiB
const DEFAULT_MAX_CONCURRENT = 64;
const DEFAULT_CACHE_TTL_MILLIS = 5_000;
const DEFAULT_RETRY_AFTER_SECONDS = 5;

/** Lightweight real disk free-space admission using Node's built-in statfs. */
export function createLocalDiskCapacityAdmission(options: LocalDiskCapacityOptions): CapacityAdmission {
  const paths = [...new Set(options?.paths ?? [])];
  if (paths.length === 0 || paths.some(p => typeof p !== 'string' || !path.isAbsolute(p))) {
    throw new TypeError('At least one absolute filesystem path is required for disk capacity checks');
  }
  const minimumFreeBytes = options.minimumFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const cacheTtlMillis = options.cacheTtlMillis ?? DEFAULT_CACHE_TTL_MILLIS;
  const retryAfterSeconds = options.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS;
  if (typeof minimumFreeBytes !== 'bigint' || minimumFreeBytes < 0n
    || !Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1
    || !Number.isSafeInteger(cacheTtlMillis) || cacheTtlMillis < 0
    || !Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds < 1) {
    throw new TypeError('Invalid local disk capacity admission thresholds');
  }

  let closed = false;
  let active = 0;
  let cached: { ok: boolean; expiresAt: number } | undefined;
  let inflight: Promise<boolean> | undefined;

  async function checkFreeSpace(): Promise<boolean> {
    const now = Date.now();
    if (cached && now < cached.expiresAt) return cached.ok;
    if (!inflight) {
      inflight = (async () => {
        try {
          for (const target of paths) {
            const info = await statfs(target);
            const freeBytes = BigInt(info.bavail) * BigInt(info.bsize);
            if (freeBytes < minimumFreeBytes) return false;
          }
          return true;
        } catch {
          return false;
        }
      })().then(ok => {
        cached = { ok, expiresAt: Date.now() + cacheTtlMillis };
        return ok;
      }).finally(() => {
        inflight = undefined;
      });
    }
    return inflight;
  }

  return Object.freeze({
    async acquire(kind: CapacityWriteKind, signal?: AbortSignal): Promise<CapacityAdmissionLease> {
      if (kind !== 'session' && kind !== 'upload') {
        throw new TypeError('Only new session or upload admission is supported');
      }
      if (signal?.aborted) {
        throw Object.assign(new Error('Capacity admission was cancelled'), { name: 'AbortError' });
      }
      if (closed) throw new CapacityAdmissionRejected('CLOSED', retryAfterSeconds);
      if (active >= maxConcurrent) throw new CapacityAdmissionRejected('IN_FLIGHT_LIMIT', retryAfterSeconds);

      const ok = await checkFreeSpace();
      if (signal?.aborted) {
        throw Object.assign(new Error('Capacity admission was cancelled'), { name: 'AbortError' });
      }
      if (closed) throw new CapacityAdmissionRejected('CLOSED', retryAfterSeconds);
      if (!ok) throw new CapacityAdmissionRejected('LOW_WATER', retryAfterSeconds);
      if (active >= maxConcurrent) throw new CapacityAdmissionRejected('IN_FLIGHT_LIMIT', retryAfterSeconds);

      active++;
      let released = false;
      return Object.freeze({
        assertValid() {
          if (closed) throw new CapacityAdmissionRejected('CLOSED', retryAfterSeconds);
          if (released) throw new CapacityAdmissionRejected('LEASE_RELEASED', retryAfterSeconds);
        },
        release() {
          if (!released) {
            released = true;
            active--;
          }
        },
      });
    },
    close() {
      closed = true;
      cached = undefined;
    },
  });
}
