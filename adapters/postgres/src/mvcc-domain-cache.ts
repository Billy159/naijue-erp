import type { PgQuery } from "./pg-transactions.ts";

export type SystemDomain = "CATALOG" | "FINANCE" | "INVENTORY" | "LABELS" | "PHOTOS" | "PURCHASES" | "REPLENISH" | "SALES" | "TRANSFERS";
export interface MvccStampProbe { readonly ready: boolean; readonly snapshot: string; readonly stamp: string; readonly hasPerfSummary: boolean; }

export class MvccDomainCache {
  readonly #buckets = new Map<string, Map<string, unknown>>();
  readonly #maxPerBucket: number;
  #hasTouch: boolean | null = null;
  #hasPerfSummary = false;

  constructor(maxPerBucket = 128) { this.#maxPerBucket = Math.max(2, maxPerBucket); }

  async probe(query: PgQuery, domains: readonly SystemDomain[]): Promise<MvccStampProbe | null> {
    if (this.#hasTouch !== true) {
      const reg = (await query(`/* perf-v3:regclass */ SELECT (pg_catalog.to_regclass('naijue_erp.system_domain_touch') IS NOT NULL) AS has_touch, (pg_catalog.to_regclass('naijue_erp.hall_daily_performance_summary') IS NOT NULL) AS has_perf`)).rows[0];
      if (reg?.has_touch !== true) return null;
      this.#hasTouch = true;
      this.#hasPerfSummary = reg?.has_perf === true;
    }
    const uniq = [...new Set(domains)];
    const row = (await query(
      `/* perf-v3:mvcc-stamp */ SELECT naijue_erp.standard_business_ready() AS ready, pg_catalog.pg_current_snapshot()::text AS snap,
        COALESCE((SELECT pg_catalog.string_agg(t.domain_key || ':' || t.rev::text || ':' || t.xid::text, '|' ORDER BY t.domain_key COLLATE "C")
          FROM naijue_erp.system_domain_touch t WHERE t.domain_key = ANY($1::text[]) HAVING COUNT(*) = pg_catalog.cardinality($1::text[])), '') AS stamp`,
      [uniq],
    )).rows[0];
    if (row?.ready !== true || typeof row.snap !== "string" || typeof row.stamp !== "string" || row.stamp.length === 0) return null;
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
  clear(): void { this.#buckets.clear(); }
}
