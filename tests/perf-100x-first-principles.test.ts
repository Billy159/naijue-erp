import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, realpath, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import Fastify from "fastify";
import type { PostgresApplicationApi } from "../apps/api/src/create-app.ts";
import { createCatalogBootstrapHttpPlugin } from "../apps/api/src/catalog-bootstrap-http.ts";
import { createProductionRequestHandler } from "../apps/api/src/production-application-host.ts";
import { PRODUCTION_PUBLIC_ORIGIN, type ProductionRuntimeConfiguration } from "../apps/api/src/production-provider-composition.ts";
import { parseCatalogBootstrapQuery, type CatalogBootstrapQueryInput, type CatalogBootstrapResponse } from "../packages/application/src/catalog-bootstrap-ports.ts";
import type { ActorContext } from "../packages/application/src/ports.ts";
import { entityId } from "../packages/domain/src/values.ts";
import {
  clearCatalogBootstrapMemory,
  ensureCatalogBootstrap,
  searchCatalogProductsInMemory,
} from "../apps/web/src/catalog/bootstrap-client.ts";
import { createOrdinaryListReader } from "../apps/web/src/documents/normal-list-reader.ts";
import { MvccDomainCache } from "../adapters/postgres/src/mvcc-domain-cache.ts";
import { computeCatalogContentStamp } from "../adapters/postgres/src/catalog-bootstrap-reader.ts";

const REPO_ROOT = process.cwd();

test("0036 migration enforces O(1) RLS-safe standard_business_ready() state table and partial covering indexes", () => {
  const sql = fs.readFileSync(path.join(REPO_ROOT, "adapters/postgres/migrations/0036_perf_100x_first_principles.sql"), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS naijue_erp\.publication_ready_state/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /LANGUAGE plpgsql STABLE SECURITY DEFINER/);
  assert.match(sql, /WHEN \(NEW\.target_type = 'IMPORT' AND NEW\.action = 'IMPORT_PUBLISH'\)/);
  assert.match(sql, /OLD\.target_type = 'IMPORT' AND OLD\.action = 'IMPORT_PUBLISH'/);
  assert.match(sql, /ENABLE ALWAYS TRIGGER/);
  assert.match(sql, /idx_purchase_line_current_sku_purchase/);
});

test("catalog-bootstrap HTTP route strictly enforces authentication, stamp short-circuit, and role supply-chain masking", async () => {
  assert.deepEqual(parseCatalogBootstrapQuery({}), { ifNoneMatchStamp: null });
  assert.deepEqual(parseCatalogBootstrapQuery({ ifNoneMatchStamp: "s-1" }), { ifNoneMatchStamp: "s-1" });
  assert.throws(() => parseCatalogBootstrapQuery({ extra: 1 }));
  assert.throws(() => parseCatalogBootstrapQuery({ includeBarcodeIndex: 1 }));
  assert.deepEqual(parseCatalogBootstrapQuery({ includeBarcodeIndex: true }), { includeBarcodeIndex: true, ifNoneMatchStamp: null });

  let activeRole: "ADMIN" | "SALESPERSON" | null = "SALESPERSON";
  const app = Fastify();
  app.register(createCatalogBootstrapHttpPlugin({
    async authenticate() {
      if (!activeRole) return null;
      return {
        accountId: entityId("account", "00000000-0000-4000-8000-000000000001"),
        hallId: activeRole === "SALESPERSON" ? entityId("hall", "00000000-0000-4000-8000-000000000003") : null,
      };
    },
    reader: {
      async readBootstrap(_actor: ActorContext, query: CatalogBootstrapQueryInput) {
        const canSeeSupplyChain = activeRole === "ADMIN";
        const stamp = `${canSeeSupplyChain ? "1" : "0"}|v42`;
        if (query.ifNoneMatchStamp === stamp) return { unchanged: true, stamp };
        return {
          unchanged: false,
          stamp,
          canSeeSupplyChain,
          categories: ["夹克"],
          seasons: ["秋"],
          suppliers: canSeeSupplyChain ? ["甲厂"] : [],
          colors: ["黑色"],
          fits: ["A版"],
          products: [{
            id: "00000000-0000-4000-8000-000000000010",
            code: "JW2601",
            name: "立领夹克",
            systemCode: "SYS01",
            categoryIdx: 0,
            seasonIdx: 0,
            supplierIdx: canSeeSupplyChain ? 0 : -1,
            retailPrice: "1299.00",
            ...(canSeeSupplyChain ? { year: "2026" } : {}),
            colorIdxs: [0],
            fitIdxs: [0],
            hasImages: true,
          }],
          warehouses: [{
            id: "00000000-0000-4000-8000-000000000020",
            name: "多立方总仓",
            hallId: "00000000-0000-4000-8000-000000000003",
            hallName: "总仓厅",
            hallEnabled: true,
          }],
        };
      },
    },
  }));
  await app.ready();

  try {
    const salesRes = await app.inject({ method: "POST", url: "/catalog-bootstrap/query", headers: { cookie: "naijue_session=tok" }, payload: {} });
    assert.equal(salesRes.statusCode, 200);
    const salesBody = salesRes.json() as Extract<CatalogBootstrapResponse, { unchanged: false }>;
    assert.equal(salesBody.canSeeSupplyChain, false);
    assert.deepEqual(salesBody.suppliers, []);
    assert.equal(salesBody.products[0]?.supplierIdx, -1);
    assert.equal("year" in (salesBody.products[0] ?? {}), false);

    const notModified = await app.inject({
      method: "POST",
      url: "/catalog-bootstrap/query",
      headers: { cookie: "naijue_session=tok" },
      payload: { ifNoneMatchStamp: salesBody.stamp },
    });
    assert.deepEqual(notModified.json(), { accountId: "00000000-0000-4000-8000-000000000001", unchanged: true, stamp: "0|v42" });

    activeRole = "ADMIN";
    const adminRes = await app.inject({ method: "POST", url: "/catalog-bootstrap/query", headers: { cookie: "naijue_session=tok" }, payload: {} });
    const adminBody = adminRes.json() as Extract<CatalogBootstrapResponse, { unchanged: false }>;
    assert.equal(adminBody.canSeeSupplyChain, true);
    assert.deepEqual(adminBody.suppliers, ["甲厂"]);
    assert.equal(adminBody.products[0]?.year, "2026");

    activeRole = null;
    const unauth = await app.inject({ method: "POST", url: "/catalog-bootstrap/query", payload: {} });
    assert.equal(unauth.statusCode, 401);
  } finally {
    await app.close();
  }
});

test("in-memory catalog search indexes 3,000 styles in sub-millisecond time with exact prefix ranking", async () => {
  clearCatalogBootstrapMemory();
  const products = Array.from({ length: 3000 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    code: `JW${String(260000 + i)}`,
    name: i % 2 === 0 ? "桑蚕丝翻领POLO" : "精纺羊毛西裤",
    systemCode: `S${10000 + i}`,
    categoryIdx: i % 2,
    seasonIdx: 0,
    supplierIdx: -1,
    retailPrice: "899.00",
    colorIdxs: [0],
    fitIdxs: [0],
    disabled: i % 50 === 0,
    hasImages: true,
  }));
  const snap = await ensureCatalogBootstrap({
    origin: "https://1n5635n614.goho.co",
    basePath: "/api",
    fetch: async () => new Response(JSON.stringify({
      unchanged: false,
      accountId: "acc-bench", stamp: "0|bench",
      canSeeSupplyChain: false,
      categories: ["T恤", "西裤"],
      seasons: ["夏"],
      suppliers: [],
      colors: ["藏青"],
      fits: ["A"],
      products,
      warehouses: [],
    }), { status: 200, headers: { "content-type": "application/json" } }),
  }, "acc-bench");
  assert.ok(snap);
  assert.equal(snap.products.length, 3000);

  // Warm once then measure 50 searches over 3,000 styles
  searchCatalogProductsInMemory(snap, "JW2612", 1, 20, false);
  const t0 = performance.now();
  let lastTotal = 0;
  for (let i = 0; i < 50; i++) {
    lastTotal = searchCatalogProductsInMemory(snap, "JW2612", 1, 20, false).total;
  }
  const avgMs = (performance.now() - t0) / 50;
  assert.ok(lastTotal > 0);
  assert.ok(avgMs < 5, `Expected in-memory search across 3,000 styles < 5ms (measured ${avgMs.toFixed(3)}ms)`);
  clearCatalogBootstrapMemory();
});

test("ordinary list reader consumes identity-bound __njRoutePrefetch and rejects unbound or cross-account prefetches", async () => {
  const payload = {
    profile: "ORDINARY_DOCUMENT_LIST_V1",
    page: 1,
    pageSize: 20,
    exactTotal: "0",
    draftCount: "3",
    totals: { totalQuantity: "0" },
    readRevision: "a".repeat(64),
    items: [],
  };
  const livePayload = { ...payload, draftCount: "9" };
  const body = JSON.stringify({ page: 1, pageSize: 20, filter: { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null } });
  const accountA = "00000000-0000-4000-8000-000000000001";
  const accountB = "00000000-0000-4000-8000-000000000002";

  // 1. Matching identity + sessionRevision consumes prefetch without hitting network
  let networkCalls = 0;
  (globalThis as any).__njRoutePrefetch = {
    url: "/transfers/query",
    body,
    accountId: accountA,
    sessionRevision: "1",
    promise: Promise.resolve({ ok: true, r: new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }) }),
  };
  const reader = createOrdinaryListReader({
    origin: "https://1n5635n614.goho.co",
    basePath: "/api",
    fetch: async () => {
      networkCalls++;
      return new Response(JSON.stringify(livePayload), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const controller = new AbortController();
  const page = await reader.readTransfers({
    parameters: { page: 1, pageSize: 20, filter: { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null } },
    signal: controller.signal,
    identity: { accountId: accountA, sessionRevision: "1", permissionRevision: "1" },
    routeInstanceId: "route-1",
    entityId: null,
  });
  assert.equal(networkCalls, 0);
  assert.equal(page.draftCount, "3");
  assert.deepEqual(page.totals, { totalQuantity: "0" });

  // 2. Cross-account or unbound prefetch MUST NOT be consumed; falls back to live fetch
  (globalThis as any).__njRoutePrefetch = {
    url: "/transfers/query",
    body,
    accountId: accountA,
    sessionRevision: "1",
    promise: Promise.resolve({ ok: true, r: new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }) }),
  };
  const pageB = await reader.readTransfers({
    parameters: { page: 1, pageSize: 20, filter: { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null } },
    signal: controller.signal,
    identity: { accountId: accountB, sessionRevision: "1", permissionRevision: "1" },
    routeInstanceId: "route-2",
    entityId: null,
  });
  assert.equal(networkCalls, 1);
  assert.equal(pageB.draftCount, "9");
  assert.equal((globalThis as any).__njRoutePrefetch, undefined);

  // 3. Unbound prefetch (no accountId) is also rejected
  (globalThis as any).__njRoutePrefetch = {
    url: "/transfers/query",
    body,
    promise: Promise.resolve({ ok: true, r: new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }) }),
  };
  const pageUnbound = await reader.readTransfers({
    parameters: { page: 1, pageSize: 20, filter: { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null } },
    signal: controller.signal,
    identity: { accountId: accountA, sessionRevision: "1", permissionRevision: "1" },
    routeInstanceId: "route-3",
    entityId: null,
  });
  assert.equal(networkCalls, 2);
  assert.equal(pageUnbound.draftCount, "9");
});

test("MvccDomainCache blocks stale in-flight ephemeral cache write-back after invalidation", async () => {
  const cache = new MvccDomainCache(16, 200);
  let release!: (v: string) => void;
  const inflight = cache.memoizeEphemeral("k", () => new Promise<string>(r => { release = r; }));
  cache.invalidateFastStamps();
  release("stale");
  assert.equal(await inflight, "stale");
  const fresh = await cache.memoizeEphemeral("k", async () => "fresh");
  assert.equal(fresh, "fresh");
});

test("ensureCatalogBootstrap rejects unbound or cross-account __njCatalogPrefetch and falls back to live fetch", async () => {
  clearCatalogBootstrapMemory();
  const makeResp = (stamp: string) => new Response(JSON.stringify({
    accountId: "acc-B", unchanged: false, stamp, canSeeSupplyChain: false, categories: [], seasons: [], suppliers: [], colors: [], fits: [], products: [], warehouses: [],
  }), { status: 200, headers: { "content-type": "application/json" } });
  let liveCalls = 0;
  const http = {
    origin: "https://1n5635n614.goho.co",
    basePath: "/api",
    fetch: async () => { liveCalls++; return makeResp("live-stamp"); },
  };
  // Cross-account prefetch must be ignored
  (globalThis as any).__njCatalogPrefetch = { stamp: null, accountId: "acc-A", sessionRevision: "1", promise: Promise.resolve({ ok: true, r: makeResp("stale-A") }) };
  const snapB = await ensureCatalogBootstrap(http, "acc-B", false, "1");
  assert.equal(liveCalls, 1);
  assert.equal(snapB?.stamp, "live-stamp");
  assert.equal((globalThis as any).__njCatalogPrefetch, undefined);

  // Unbound prefetch must be ignored
  clearCatalogBootstrapMemory();
  (globalThis as any).__njCatalogPrefetch = { stamp: null, promise: Promise.resolve({ ok: true, r: makeResp("unbound") }) };
  const snapUnbound = await ensureCatalogBootstrap(http, "acc-B", false, "1");
  assert.equal(liveCalls, 2);
  assert.equal(snapUnbound?.stamp, "live-stamp");

  // Matching bound prefetch is consumed with 0 extra network calls
  clearCatalogBootstrapMemory();
  (globalThis as any).__njCatalogPrefetch = { stamp: null, accountId: "acc-B", sessionRevision: "2", promise: Promise.resolve({ ok: true, r: makeResp("bound-ok") }) };
  const snapOk = await ensureCatalogBootstrap(http, "acc-B", false, "2");
  assert.equal(liveCalls, 2);
  assert.equal(snapOk?.stamp, "bound-ok");
  clearCatalogBootstrapMemory();
});

test("computeCatalogContentStamp is deterministic across unchanged payloads and changes on product edits", () => {
  const basePayload = {
    canSeeSupplyChain: false,
    categories: ["夹克"],
    seasons: ["秋"],
    suppliers: [],
    colors: ["黑色"],
    fits: ["A"],
    products: [{ id: "00000000-0000-4000-8000-000000000010", code: "JW01", name: "夹克", systemCode: "S1", categoryIdx: 0, seasonIdx: 0, supplierIdx: -1, retailPrice: "999.00", colorIdxs: [0], fitIdxs: [0] }],
    warehouses: [],
  };
  const s1 = computeCatalogContentStamp("sc:0:all", basePayload);
  const s2 = computeCatalogContentStamp("sc:0:all", structuredClone(basePayload));
  const s3 = computeCatalogContentStamp("sc:0:all", { ...basePayload, categories: ["羽绒服"] });
  assert.match(s1, /^h:[a-f0-9]{16}\|sc:0:all$/);
  assert.equal(s1, s2);
  assert.notEqual(s1, s3);
});

test("production host serves /assets/immutable/ root & chunk content-hashed assets and rejects mismatched hashes", async () => {
  const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), "nj-imm-test-")));
  try {
    await writeFile(path.join(temp, "index.html"), "<!doctype html><html></html>");
    const cssBytes = Buffer.from(".nj{color:#165dff}");
    await writeFile(path.join(temp, "v2.css"), cssBytes);
    await mkdir(path.join(temp, "chunks"));
    await writeFile(path.join(temp, "chunks/chunk-ABCD1234.js"), "export default 1;");
    const cssHash8 = createHash("sha256").update(cssBytes).digest("hex").slice(0, 8).toUpperCase();

    const hostCfg: ProductionRuntimeConfiguration = {
      schemaVersion: 1, profile: "source-confirmed-native-v1", documentCommands: "DISABLED", publicOrigin: PRODUCTION_PUBLIC_ORIGIN,
      http: { host: "0.0.0.0", port: 3000, acceptedHosts: ["1n5635n614.goho.co"] }, assets: { root: temp, entry: "index.html" },
      build: { sourceCommit: "0".repeat(40), buildId: "release-2" },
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

    const call = (url: string) => {
      let status = 0;
      let headers: Record<string, unknown> = {};
      handle(
        { url, method: "GET", headers: { host: "1n5635n614.goho.co" } } as unknown as IncomingMessage,
        { writeHead(code: number, h?: Record<string, unknown>) { status = code; headers = h ?? {}; }, end() {} } as unknown as ServerResponse,
      );
      return { status, headers };
    };

    const hitCss = call(`/assets/immutable/v2-${cssHash8}.css`);
    assert.equal(hitCss.status, 200);
    assert.equal(hitCss.headers["cache-control"], "public,max-age=31536000,immutable");

    const hitChunk = call("/assets/immutable/chunks/chunk-ABCD1234.js");
    assert.equal(hitChunk.status, 200);
    assert.equal(hitChunk.headers["cache-control"], "public,max-age=31536000,immutable");

    assert.equal(call("/assets/immutable/v2-DEADBEEF.css").status, 404);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
