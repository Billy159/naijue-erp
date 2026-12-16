import type { PgQuery } from "./pg-transactions.ts";

export type SystemDomain = "CATALOG" | "FINANCE" | "INVENTORY" | "LABELS" | "PHOTOS" | "PURCHASES" | "REPLENISH" | "SALES" | "TRANSFERS";
export interface MvccStampProbe { readonly ready: boolean; readonly snapshot: string; readonly stamp: string; readonly hasPerfSummary: boolean; }

const ALL_SYSTEM_DOMAINS: readonly SystemDomain[] = ["CATALOG", "FINANCE", "INVENTORY", "LABELS", "PHOTOS", "PURCHASES", "REPLENISH", "SALES", "TRANSFERS"];

export class MvccDomainCache {
  readonly #buckets = new Map<string, Map<string, unknown>>();
  readonly #ephemeral = new Map<string, { readonly expiresAt: number; readonly value: unknown }>();
  readonly #maxPerBucket: number;
  readonly #fastStampTtlMs: number;
  #hasTouch: boolean | null = null;
  #hasPerfSummary = false;
  #fastEpoch = 0;
  #fastSnapshot: { readonly expiresAt: number; readonly snapshot: string; readonly byDomain: ReadonlyMap<string, string> } | null = null;

  constructor(maxPerBucket = 128, fastStampTtlMs = 0) {
    this.#maxPerBucket = Math.max(2, maxPerBucket);
    this.#fastStampTtlMs = Math.max(0, fastStampTtlMs);
  }

  #composeFastProbe(domains: readonly SystemDomain[]): MvccStampProbe | null {
    const fast = this.#fastSnapshot;
    if (!fast || this.#fastStampTtlMs <= 0 || performance.now() >= fast.expiresAt) return null;
    const uniq = [...new Set(domains)].sort();
    const parts: string[] = [];
    for (const d of uniq) {
      const part = fast.byDomain.get(d);
      if (!part) return null;
      parts.push(part);
    }
    if (parts.length === 0) return null;
    return { ready: true, snapshot: fast.snapshot, stamp: parts.join("|"), hasPerfSummary: this.#hasPerfSummary };
  }

  invalidateFastStamps(): void {
    this.#fastEpoch++;
    this.#fastSnapshot = null;
    this.#ephemeral.clear();
  }

  tryGetFast<T>(domains: readonly SystemDomain[], bucket: string, cacheKey: string): { readonly value: T; readonly stamp: string } | null {
    const probe = this.#composeFastProbe(domains);
    if (!probe) return null;
    const map = this.#buckets.get(bucket);
    const fullKey = `${probe.stamp}\0${cacheKey}`;
    if (!map || !map.has(fullKey)) return null;
    const hit = map.get(fullKey) as T;
    map.delete(fullKey);
    map.set(fullKey, hit);
    return { value: hit, stamp: probe.stamp };
  }

  async memoizeEphemeral<T>(key: string, compute: () => Promise<T>, ttlMs = this.#fastStampTtlMs): Promise<T> {
    if (ttlMs <= 0) return compute();
    const now = performance.now();
    const hit = this.#ephemeral.get(key);
    if (hit && now < hit.expiresAt) return hit.value as T;
    const epoch = this.#fastEpoch;
    const value = await compute();
    if (this.#fastEpoch === epoch) {
      if (this.#ephemeral.size >= 512) {
        const first = this.#ephemeral.keys().next().value;
        if (first !== undefined) this.#ephemeral.delete(first);
      }
      this.#ephemeral.set(key, { expiresAt: performance.now() + ttlMs, value });
    }
    return value;
  }

  async probe(query: PgQuery, domains: readonly SystemDomain[]): Promise<MvccStampProbe | null> {
    const fast = this.#composeFastProbe(domains);
    if (fast) return fast;
    const epoch = this.#fastEpoch;
    if (this.#hasTouch !== true) {
      const reg = (await query(`/* perf-v3:regclass */ SELECT (pg_catalog.to_regclass('naijue_erp.system_domain_touch') IS NOT NULL) AS has_touch, (pg_catalog.to_regclass('naijue_erp.hall_daily_performance_summary') IS NOT NULL) AS has_perf`)).rows[0];
      if (reg?.has_touch !== true) return null;
      this.#hasTouch = true;
      this.#hasPerfSummary = reg?.has_perf === true;
    }
    const queryDomains = this.#fastStampTtlMs > 0 ? [...ALL_SYSTEM_DOMAINS] : [...new Set(domains)];
    const row = (await query(
      `/* perf-v3:mvcc-stamp */ SELECT naijue_erp.standard_business_ready() AS ready, pg_catalog.pg_current_snapshot()::text AS snap,
        COALESCE((SELECT pg_catalog.string_agg(t.domain_key || ':' || t.rev::text || ':' || t.xid::text, '|' ORDER BY t.domain_key COLLATE "C")
          FROM naijue_erp.system_domain_touch t WHERE t.domain_key = ANY($1::text[]) HAVING COUNT(*) = pg_catalog.cardinality($1::text[])), '') AS stamp`,
      [queryDomains],
    )).rows[0];
    if (row?.ready !== true || typeof row.snap !== "string" || typeof row.stamp !== "string" || row.stamp.length === 0) return null;
    if (this.#fastStampTtlMs > 0) {
      const byDomain = new Map<string, string>();
      for (const piece of row.stamp.split("|")) {
        const idx = piece.indexOf(":");
        if (idx > 0) byDomain.set(piece.slice(0, idx), piece);
      }
      const snapshotObj = { expiresAt: performance.now() + this.#fastStampTtlMs, snapshot: row.snap, byDomain };
      if (this.#fastEpoch === epoch) this.#fastSnapshot = snapshotObj;
      const uniq = [...new Set(domains)].sort();
      const parts = uniq.map(d => byDomain.get(d)).filter((p): p is string => Boolean(p));
      if (parts.length !== uniq.length) return null;
      return { ready: true, snapshot: row.snap, stamp: parts.join("|"), hasPerfSummary: this.#hasPerfSummary };
    }
    return { ready: true, snapshot: row.snap, stamp: row.stamp, hasPerfSummary: this.#hasPerfSummary };
  }

  async getOrCompute<T>(query: PgQuery, domains: readonly SystemDomain[], bucket: string, cacheKey: string, compute: (probe: MvccStampProbe | null) => Promise<T>, maxEntries = this.#maxPerBucket): Promise<T> {
    const probe = await this.probe(query, domains);
    if (!probe) return compute(null);
    const fullKey = `${probe.stamp}\0${cacheKey}`;
    let map = this.#buckets.get(bucket);
    if (map && map.has(fullKey)) { const hit = map.get(fullKey) as T; map.delete(fullKey); map.set(fullKey, hit); return hit; }
    const value = await compute(probe);
    if (!map) { map = new Map<string, unknown>(); this.#buckets.set(bucket, map); }
    map.delete(fullKey); map.set(fullKey, value);
    const cap = Math.max(2, maxEntries);
    while (map.size > cap) { const oldest = map.keys().next().value; if (oldest === undefined) break; map.delete(oldest); }
    return value;
  }

  get size(): number { let n = 0; for (const m of this.#buckets.values()) n += m.size; return n; }
  clear(): void { this.#buckets.clear(); this.invalidateFastStamps(); }
}
