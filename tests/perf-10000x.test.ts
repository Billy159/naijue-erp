import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { brotliDecompressSync } from "node:zlib";
import Fastify from "fastify";
import { MvccDomainCache } from "../adapters/postgres/src/mvcc-domain-cache.ts";
import type { PgQuery } from "../adapters/postgres/src/pg-transactions.ts";
import { installDynamicCompression, type PostgresApplicationApi } from "../apps/api/src/create-app.ts";
import { createProductionRequestHandler } from "../apps/api/src/production-application-host.ts";
import { PRODUCTION_PUBLIC_ORIGIN, type ProductionRuntimeConfiguration } from "../apps/api/src/production-provider-composition.ts";

const REPO_ROOT = process.cwd();

test("MvccDomainCache enforces zero-drift MVCC stamp invalidation and bounded per-bucket LRU", async () => {
  let salesRev = 1;
  const query = (async (sql: string) => {
    if (sql.includes("to_regclass")) return { rows: [{ has_touch: true, has_perf: true }], rowCount: 1 };
    return { rows: [{ ready: true, snap: "100:105:", stamp: `CATALOG:1:99|SALES:${salesRev}:102` }], rowCount: 1 };
  }) as unknown as PgQuery;

  const cache = new MvccDomainCache(2);
  let computes = 0;
  const r1 = await cache.getOrCompute(query, ["CATALOG", "SALES"], "perf", "2026", async probe => {
    computes++;
    assert.equal(probe?.hasPerfSummary, true);
    return { netMinor: "880000" };
  });
  const r2 = await cache.getOrCompute(query, ["SALES", "CATALOG"], "perf", "2026", async () => {
    computes++;
    return { netMinor: "wrong" };
  });
  assert.equal(computes, 1);
  assert.deepEqual(r2, r1);

  salesRev = 2;
  const r3 = await cache.getOrCompute(query, ["CATALOG", "SALES"], "perf", "2026", async () => {
    computes++;
    return { netMinor: "990000" };
  });
  assert.equal(computes, 2);
  assert.equal(r3.netMinor, "990000");

  await cache.getOrCompute(query, ["CATALOG", "SALES"], "perf", "k2", async () => 2);
  await cache.getOrCompute(query, ["CATALOG", "SALES"], "perf", "k3", async () => 3);
  assert.equal(cache.size, 2);
});

test("0027 migration enforces RLS, deferred triggers, bidirectional IMPORTED checks, and unbounded numeric totals", () => {
  const sql = fs.readFileSync(path.join(REPO_ROOT, "adapters/postgres/migrations/0027_perf_10000x_summaries_and_indexes.sql"), "utf8");
  for (const tbl of ["system_domain_touch", "hall_daily_performance_summary", "hall_daily_unpriced_sales_summary"]) {
    assert.ok(sql.includes(`'${tbl}'`), `0027 RLS loop must cover ${tbl}`);
  }
  assert.ok(sql.includes("ALTER TABLE naijue_erp.%I ENABLE ROW LEVEL SECURITY"));
  assert.ok(sql.includes("ALTER TABLE naijue_erp.%I NO FORCE ROW LEVEL SECURITY"));
  assert.ok(sql.includes("DEFERRABLE INITIALLY DEFERRED"), "Summary maintenance triggers must be deferred to commit boundaries");
  assert.ok(sql.includes("numeric NOT NULL DEFAULT 0"), "Summary money/quantity totals must use unbounded numeric");
  assert.ok(sql.includes("gin_trgm_ops"), "0027 must install pg_trgm GIN search indexes");

  const cfSrc = fs.readFileSync(path.join(REPO_ROOT, "adapters/postgres/src/current-form-reader.ts"), "utf8");
  assert.doesNotMatch(cfSrc, /ESCAPE\s*'\\\\\\\\'/, "SQL ESCAPE clause must evaluate to single-char ESCAPE '\\', never two backslashes");
  assert.ok(cfSrc.includes("ESCAPE '\\\\'"), "current-form trigram ILIKE must use single-backslash SQL ESCAPE");
});

test("installDynamicCompression caches content-addressed Brotli buffers identically without cross-payload collision", async () => {
  const app = Fastify();
  installDynamicCompression(app);
  let variant = "A";
  app.get("/payload", async () => ({ variant, rows: Array.from({ length: 120 }, (_, i) => ({ i, code: `NJ-${variant}-${i}` })) }));
  try {
    const res1 = await app.inject({ method: "GET", url: "/payload", headers: { "accept-encoding": "br" } });
    const res2 = await app.inject({ method: "GET", url: "/payload", headers: { "accept-encoding": "br" } });
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.headers["content-encoding"], "br");
    const body1 = brotliDecompressSync(res1.rawPayload).toString("utf8");
    const body2 = brotliDecompressSync(res2.rawPayload).toString("utf8");
    assert.equal(body1, body2);

    variant = "B";
    const res3 = await app.inject({ method: "GET", url: "/payload", headers: { "accept-encoding": "br" } });
    const body3 = brotliDecompressSync(res3.rawPayload).toString("utf8");
    assert.notEqual(body3, body1);
    assert.equal(JSON.parse(body3).variant, "B");
  } finally {
    await app.close();
  }
});

test("V2 production build splits route chunks, trims Arco CSS, preflights auth, emits standalone <60KB mobile replenish, and serves 100% of chunks", async () => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), "nj-perf-10000x-")));
  try {
    const outdir = path.join(temp, "web");
    const cfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "config/public-host.json"), "utf8")) as Record<string, unknown>;
    cfg.assets = { basePath: "/assets/perf-test/" };
    const { buildProductionHost } = (await import(
      pathToFileURL(path.join(REPO_ROOT, "apps/web/build-production-host.mjs")).href
    )) as {
      buildProductionHost: (input: { configuration: Record<string, unknown>; outdir: string; sourceCheckpoint: string }) => Promise<{ outputs: readonly { path: string; bytes?: number }[] }>;
    };
    const built = await buildProductionHost({ configuration: cfg, outdir, sourceCheckpoint: "0".repeat(40) });
    const v2Js = fs.statSync(path.join(outdir, "v2.js")).size;
    const v2Css = fs.statSync(path.join(outdir, "v2.css")).size;
    const v2Html = fs.readFileSync(path.join(outdir, "v2.html"), "utf8");
    const replenishMobileJs = fs.statSync(path.join(outdir, "replenish-mobile.js")).size;
    const replenishMobileHtml = fs.readFileSync(path.join(outdir, "replenish-mobile.html"), "utf8");
    // Core V2 shell (React + ConfigProvider + V2App + route-specs) is unified into a single <= 350KB entry (0 multi-wave chunk waterfall) while keeping all route & drawer chunks split.
    assert.ok(v2Js <= 350 * 1024, `Expected unified core v2.js <= 350KB, got ${v2Js} bytes`);
    assert.ok(v2Css < 650 * 1024, `Expected trimmed v2.css < 650KB, got ${v2Css} bytes`);
    assert.ok(v2Html.includes("__njSessionPrefetch"), "Expected v2.html to start parallel /auth/session preflight");
    assert.ok(replenishMobileJs < 60 * 1024, `Expected zero-framework replenish-mobile.js < 60KB, got ${replenishMobileJs} bytes`);
    assert.ok(replenishMobileHtml.includes("__njReplenishPrefetch") && !replenishMobileHtml.includes("nj-startup-card"), "Expected replenish-mobile.html to prefetch without PC splash card");

    const hostCfg: ProductionRuntimeConfiguration = {
      schemaVersion: 1, profile: "source-confirmed-native-v1", documentCommands: "DISABLED", publicOrigin: PRODUCTION_PUBLIC_ORIGIN,
      http: { host: "0.0.0.0", port: 3000, acceptedHosts: ["1n5635n614.goho.co"] }, assets: { root: outdir, entry: "index.html" },
      build: { sourceCommit: "0".repeat(40), buildId: "perf-test" },
      authentication: { sessionTtlSeconds: 900, policy: "source-confirmed-v1", passwordWork: { maxConcurrent: 1, maxAnonymous: 1, retryAfterSeconds: 1 }, loginAdmission: { global: { burst: 10, tokens: 10, intervalMillis: 1000 }, source: { burst: 10, tokens: 10, intervalMillis: 1000 }, sourceAccount: { burst: 10, tokens: 10, intervalMillis: 1000 }, entryTtlMillis: 1000, maxEntries: 100, maxRetryAfterSeconds: 1 } },
      postgres: { target: { host: "never.invalid", port: 5432, database: "X", user: "X", password: "X", ssl: false }, max: 1, maxPendingAcquisitions: 1, connectionTimeoutMillis: 1000, acquisitionTimeoutMillis: 1000, queryTimeoutMillis: 1100, statementTimeoutMillis: 900, lockTimeoutMillis: 800, idleInTransactionTimeoutMillis: 1000, idlePoolTimeoutMillis: 1000, disposeGraceMillis: 0, disposeTimeoutMillis: 1000 },
    };
    const fakeApi = {
      trustedOrigin: PRODUCTION_PUBLIC_ORIGIN,
      app: { server: { listening: false }, routing(_req: IncomingMessage, res: ServerResponse) { res.writeHead(404); res.end(); } },
      async close() {},
      postgresBackgroundFailureCount: 0,
    } as unknown as PostgresApplicationApi;
    const handle = await createProductionRequestHandler({ api: fakeApi, configuration: hostCfg });
    const chunks = built.outputs.filter(o => o.path.startsWith("chunks/"));
    assert.ok(chunks.length >= 20, "Expected code-split route chunks");
    for (const chunk of chunks) {
      let status = 0;
      handle(
        { url: `/assets/perf-test/${chunk.path}`, method: "GET", headers: { host: "1n5635n614.goho.co", "accept-encoding": "br" } } as unknown as IncomingMessage,
        { writeHead(code: number) { status = code; }, end() {} } as unknown as ServerResponse,
      );
      assert.equal(status, 200, `Chunk ${chunk.path} was rejected by production host`);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
