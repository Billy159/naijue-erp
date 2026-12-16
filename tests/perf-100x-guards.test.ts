import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import Fastify from "fastify";
import { PostgresAuthenticationStore } from "../adapters/postgres/src/auth-store.ts";
import { PostgresCurrentFormReader } from "../adapters/postgres/src/current-form-reader.ts";
import { PostgresDispatchReferenceStore } from "../adapters/postgres/src/dispatch-reference-store.ts";
import { MerchandiseIncrementalReadModel } from "../adapters/postgres/src/merchandise-read-model.ts";
import { PostgresSalesPerformanceStore } from "../adapters/postgres/src/sales-performance-store.ts";
import { createAuthenticationService, sessionTokenHash } from "../packages/authentication/src/service.ts";
import { createSourceAuthenticationPolicy } from "../packages/authentication/src/source-policy.ts";
import { createSalesSessionAuthenticator } from "../apps/api/src/authentication.ts";
import { createTransferSessionAuthenticator } from "../apps/api/src/transfer-authentication.ts";
import { createSalesHttpPlugin, exactJson } from "../apps/api/src/sales-http.ts";
import { executeBatchApprove } from "../apps/api/src/batch-approve.ts";
import { installDynamicCompression } from "../apps/api/src/create-app.ts";
import type { AnalysisListFilter } from "../packages/application/src/merchandise-analysis-contracts.ts";
import { entityId, quantity, version } from "../packages/domain/src/values.ts";
import { fixture, ids, SYNTHETIC_RULES, sid, syntheticDraft, syntheticSalesIdentity } from "./support/synthetic-fixtures.ts";

const REPO_ROOT = process.cwd();

test("perf-100x guard: session resolve runs 1 unlocked atomic SQL without BEGIN/COMMIT/FOR UPDATE or password_hash", async () => {
  const token = Buffer.alloc(32, 1).toString("base64url");
  const hash = sessionTokenHash(token)!;
  const accountId = entityId("account", "00000000-0000-4000-8000-000000000101");
  const staffId = entityId("staff", "00000000-0000-4000-8000-000000000102");
  const sqlCalls: string[] = [];
  let connects = 0;
  let releases = 0;

  const store = new PostgresAuthenticationStore({
    async connect() {
      connects += 1;
      return {
        async query(sql: string) {
          sqlCalls.push(sql);
          return {
            rows: [{
              account_id: accountId,
              staff_id: staffId,
              login_name: "admin_perf",
              login_enabled: true,
              auth_version: 3,
              role: "ADMIN",
              roles: ["ADMIN"],
              employment_status: "在职",
              hall_id: null,
              hall_enabled: null,
              staff_name: "性能守卫管理员",
              token_hash: hash,
              session_account_id: accountId,
              session_auth_version: 3,
              created_at: "2026-12-09T00:00:00.000Z",
              expires_at: "2026-12-09T08:00:00.000Z",
              revoked_at: null,
            }],
            rowCount: 1,
          };
        },
        release() {
          releases += 1;
        },
      };
    },
  });

  const service = createAuthenticationService({
    store,
    now: () => "2026-12-09T01:00:00.000Z",
    policy: createSourceAuthenticationPolicy(28_800),
    passwords: { async verify() { return false; }, async hash() { return "unused"; } },
  });

  const principal = await service.resolve(token);
  assert.equal(principal?.accountId, accountId);
  assert.equal(connects, 1);
  assert.equal(releases, 1);
  assert.equal(sqlCalls.length, 1);
  assert.match(sqlCalls[0]!, /\/\* auth:session-snapshot \*\//);
  assert.doesNotMatch(sqlCalls[0]!, /\bFOR\s+UPDATE\b|\bFOR\s+SHARE\b|\bBEGIN\b|\bCOMMIT\b|\bpassword_hash\b/i);
});

test("perf-100x guard: /sales/batch-approve deduplicates per-request session resolve and preserves item ordering under bounded concurrency", async t => {
  const origin = "https://perf-guard.invalid";
  const token = Buffer.alloc(32, 2).toString("base64url");
  let resolveCalls = 0;
  const authService = {
    async resolve(actualToken: string) {
      assert.equal(actualToken, token);
      resolveCalls += 1;
      return {
        accountId: ids.account,
        staffId: sid("staff", 99),
        loginName: "warehouse_user",
        role: "WAREHOUSE",
        roles: ["WAREHOUSE"],
        hallId: ids.hall,
        authVersion: 1,
      };
    },
    async login() { throw new Error("unused"); },
    async logout() {},
    async changeOwnPassword() {},
  };

  const business = fixture();
  business.store.seedIdentity(syntheticSalesIdentity({ role: "WAREHOUSE" }));
  business.store.seedBalance({
    warehouseId: ids.warehouse,
    skuId: ids.sku,
    quantity: quantity("20"),
    version: version(1),
    lastOperationId: null,
    updatedAt: "2026-10-20T00:00:00Z",
  });
  const app = Fastify({ logger: false });
  t.after(() => app.close());

  let idSeq = 800;
  const authOptions = { service: authService, trustedOrigin: origin };
  await app.register(createSalesHttpPlugin({
    authenticate: createSalesSessionAuthenticator(authOptions),
    authenticateBatchApprove: createTransferSessionAuthenticator(authOptions),
    dependencies: {
      unitOfWork: business.store,
      rules: SYNTHETIC_RULES,
      authorization: { async assertAllowed() {} },
      now: () => "2026-10-20T12:00:00.000Z",
      newId: kind => sid(kind, idSeq++),
    },
  }));
  await app.ready();

  const headers = {
    origin,
    cookie: `__Host-naijue_session=${token}`,
    "content-type": "application/json",
  };
  const draft = syntheticDraft();
  const saveRes = await app.inject({
    method: "POST",
    url: "/sales/commands",
    headers,
    payload: exactJson({ action: "SAVE", requestKey: "perf-save-1", expectedVersion: null, draft }),
  });
  assert.equal(saveRes.statusCode, 200);

  resolveCalls = 0;
  const batchRes = await app.inject({
    method: "POST",
    url: "/sales/batch-approve",
    headers,
    payload: exactJson({
      requestKey: "perf-batch-1",
      items: [{ id: draft.header.id, expectedVersion: 1 }],
    }),
  });
  assert.equal(batchRes.statusCode, 200);
  assert.equal(batchRes.json().succeededCount, 1);
  assert.equal(resolveCalls, 2, "batch-approve performs fresh unlocked session verification after body upload to honor mid-upload logout");

  let inFlight = 0;
  let maxInFlight = 0;
  const items = Array.from({ length: 8 }, (_, idx) => ({ id: `doc-${idx}`, expectedVersion: 1 }));
  const concurrentRes = await executeBatchApprove({
    requestKey: "conc-batch",
    docLabel: "销货单",
    concurrency: 3,
    items,
    approveOne: async (item) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const delayMs = item.id === "doc-0" ? 20 : 2;
      await new Promise(resolve => setTimeout(resolve, delayMs));
      inFlight -= 1;
      return { version: 2, operationId: `op-${item.id}` };
    },
  });
  assert.equal(maxInFlight, 3, "executeBatchApprove must run up to 3 concurrent workers");
  assert.deepEqual(
    concurrentRes.results.map(r => r.id),
    items.map(i => i.id),
    "executeBatchApprove must preserve exact input item ordering",
  );
});

test("perf-100x guard: sales-performance hall detail avoids full-company scan and idle scheduler avoids repeated write tx", async () => {
  const accountId = entityId("account", "11111111-1111-4111-8111-111111111111");
  const hallId = "22222222-2222-4222-8222-222222222222";
  const sqlCalls: string[] = [];

  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          sqlCalls.push(sql);
          if (sql.includes("sales_performance:ready")) {
            return { rows: [{ ready: true, snapshot_at: new Date("2026-12-08T14:00:00.000Z") }], rowCount: 1 };
          }
          if (sql.includes("standard_business_ready() AS ready")) {
            return { rows: [{ ready: true }], rowCount: 1 };
          }
          if (sql.includes("sales_performance:identity")) {
            return {
              rows: [{ account_id: accountId, login_enabled: true, role: "ADMIN", roles: ["ADMIN"], employment_status: "在职", hall_id: null, hall_enabled: null }],
              rowCount: 1,
            };
          }
          if (sql.includes("SELECT name, enabled FROM naijue_erp.hall WHERE id = $1::uuid")) {
            return { rows: [{ name: "银泰一店", enabled: true }], rowCount: 1 };
          }
          if (sql.includes("AS total_lines")) {
            return { rows: [{ total_lines: 0 }], rowCount: 1 };
          }
          if (sql.includes("FROM adjusted")) {
            return { rows: [{ sales_qty: "3", sales_amount: "600.00", return_qty: "0", return_amount: "0.00" }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };

  const store = new PostgresSalesPerformanceStore(pool as never);
  const detail = await store.queryHallDetail({ accountId, hallId: null }, { mode: "DAY", date: "2026-12-08", hallKey: hallId });
  assert.equal(detail.summary.netSalesAmount, "600.00");
  assert.equal(
    sqlCalls.some(sql => sql.includes("SELECT id, name, enabled FROM naijue_erp.hall ORDER BY")),
    false,
    "queryHallDetail must compute single-hall summary without scanning all halls via #computeReportWithSnapshot",
  );

  sqlCalls.length = 0;
  await store.getRawConfigForScheduler();
  await store.getRawConfigForScheduler();
  await store.getRawConfigForScheduler();
  const staleSendingChecks = sqlCalls.filter(sql => sql.includes("WHERE status = 'SENDING') AS has_sending"));
  const staleSendingUpdates = sqlCalls.filter(sql => sql.includes("UPDATE naijue_erp.sales_performance_wecom_log SET status = 'FAILED'"));
  assert.equal(staleSendingChecks.length, 1, "Idle 60s scheduler ticks must check stale SENDING once when none exist");
  assert.equal(staleSendingUpdates.length, 0, "Idle 60s scheduler ticks must not run UPDATE when no SENDING rows exist");

  let remainingSendingReads = 3;
  const retrySqlCalls: string[] = [];
  const retryPool = {
    async connect() {
      return {
        async query(sql: string) {
          retrySqlCalls.push(sql);
          if (sql.includes("standard_business_ready() AS ready")) {
            return { rows: [{ ready: true }], rowCount: 1 };
          }
          if (sql.includes("WHERE status = 'SENDING') AS has_sending")) {
            const has = remainingSendingReads > 0;
            remainingSendingReads = Math.max(0, remainingSendingReads - 1);
            return { rows: [{ has_sending: has }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };
  const retryStore = new PostgresSalesPerformanceStore(retryPool as never);
  await retryStore.getRawConfigForScheduler();
  await retryStore.getRawConfigForScheduler();
  await retryStore.getRawConfigForScheduler();
  const retryUpdates = retrySqlCalls.filter(sql => sql.includes("UPDATE naijue_erp.sales_performance_wecom_log SET status = 'FAILED'"));
  assert.equal(retryUpdates.length, 2, "Must retry stale SENDING recovery on subsequent ticks until SENDING row clears, then stop");
});

test("perf-100x guard: dispatch-reference caches replenishment_config regclass, single-snapshots getMeta, and uses O(1) fast_zero_scope", async () => {
  let connects = 0;
  const sqlCalls: string[] = [];
  const pool = {
    async connect() {
      connects += 1;
      return {
        async query(sql: string) {
          sqlCalls.push(sql);
          if (sql.includes("to_regclass('naijue_erp.replenishment_config')")) {
            return { rows: [{ exists: true }], rowCount: 1 };
          }
          if (sql.includes("FROM naijue_erp.replenishment_config c")) {
            return {
              rows: [{ id: "33333333-3333-4333-8333-333333333333", name: "杭州多立方总仓", hall_id: "44444444-4444-4444-8444-444444444444", enabled: true }],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };

  const store = new PostgresDispatchReferenceStore(pool as never);
  await store.getMeta();
  assert.equal(connects, 1, "getMeta must reuse 1 snapshot connection instead of multiple pool checkouts");
  await store.getMeta();
  const regProbes = sqlCalls.filter(sql => sql.includes("to_regclass('naijue_erp.replenishment_config')"));
  assert.equal(regProbes.length, 1, "to_regclass('naijue_erp.replenishment_config') must be cached once confirmed true");

  const dispatchSrc = fs.readFileSync(path.join(REPO_ROOT, "adapters/postgres/src/dispatch-reference-store.ts"), "utf8");
  assert.match(dispatchSrc, /fast_zero_scope AS MATERIALIZED/);
  assert.match(dispatchSrc, /fast_admitted_warehouses AS MATERIALIZED/);
  assert.match(dispatchSrc, /CASE WHEN \$\{fastProvenExplicitZeroSql/, "dispatch-reference short-circuit must use CASE WHEN so PostgreSQL cannot reorder AND/OR operands");
});

test("perf-100x guard: wholesale product pricing uses O(1) customer_product_last_deal and 0016 migration enforces RLS & zero-diff gate", async () => {
  const capturedProductSql: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes("current-form:identity")) {
            return {
              rows: [{ account_id: ids.account, staff_id: sid("staff", 1), login_enabled: true, role: "WAREHOUSE", roles: ["WAREHOUSE"], employment_status: "在职", hall_id: ids.hall, native_hall_id: ids.hall, hall_enabled: true }],
              rowCount: 1,
            };
          }
          if (sql.includes("current-form:sales-hall")) return { rows: [{ id: ids.hall, enabled: true }], rowCount: 1 };
          if (sql.includes("current-form:customer-tier")) return { rows: [{ price_tier: "wholesale6_price", is_hall_default: false }], rowCount: 1 };
          if (sql.includes("current-form:count")) return { rows: [{ total: "1" }], rowCount: 1 };
          if (sql.includes("current-form:page")) {
            capturedProductSql.push(sql);
            return {
              rows: [{
                id: sid("product", 1),
                product_code: "P-100",
                name: "羊绒大衣",
                retail_price: "1299.00",
                minimum_price: "599.00",
                tier_price: "680.00",
                wholesale5_price: "720.00",
                wholesale6_price: "680.00",
                wholesale7_price: null,
                wholesale8_price: null,
                wholesale9_price: null,
                wholesale10_price: null,
                last_deal_info: "660.00|2026-12-05",
                enabled: true,
                size_group_id: sid("sizeGroup", 1),
                category_id: sid("category", 1),
                category_name: "大衣",
              }],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };

  const reader = new PostgresCurrentFormReader(pool as never, { async authorize() { return { kind: "all" }; } });
  const page = await reader.readProducts(
    { accountId: ids.account, hallId: ids.hall },
    { context: { kind: "SALES", hallId: ids.hall }, customerId: ids.customer, search: "P-100", page: 1, pageSize: 20 },
    new AbortController().signal,
  );
  assert.equal(page.items[0]?.lastDealPrice, "660.00");
  assert.equal(page.items[0]?.lastDealDate, "2026-12-05");
  assert.match(capturedProductSql[0] ?? "", /naijue_erp\.customer_product_last_deal/);

  const migrationSql = fs.readFileSync(
    path.join(REPO_ROOT, "adapters/postgres/migrations/0016_perf_100x_summaries_rls_and_indexes.sql"),
    "utf8",
  );
  for (const table of [
    "sales_performance_wecom_config",
    "sales_performance_wecom_log",
    "party_balance_summary",
    "customer_product_last_deal",
  ]) {
    assert.match(migrationSql, new RegExp(`ALTER TABLE naijue_erp\\.${table} ENABLE ROW LEVEL SECURITY;`));
  }
  assert.match(migrationSql, /PARTY_BALANCE_SUMMARY_CUSTOMER_DRIFT/);
  assert.match(migrationSql, /net_receivable numeric NOT NULL DEFAULT 0/, "party_balance_summary.net_receivable must use unbounded numeric to avoid aggregate overflow");
  assert.match(migrationSql, /hashtextextended\('naijue:party-balance:'/, "recompute_party_balance_summary must serialize concurrent party postings via pg_advisory_xact_lock");
  assert.match(migrationSql, /hashtextextended\('naijue:last-deal:'/, "recompute_customer_product_last_deal must serialize concurrent updates via pg_advisory_xact_lock");
});

test("perf-100x guard: Fastify dynamic compression negotiates br/gzip for >=1KB JSON and skips small/binary/q=0/HEAD", async () => {
  const app = Fastify({ logger: false });
  installDynamicCompression(app);

  const largePayload = { items: Array.from({ length: 80 }, (_, i) => ({ id: `prod-${i}`, code: `NJ88${i}`, stock: i * 3 })) };
  app.get("/api/large", async () => largePayload);
  app.get("/api/small", async () => ({ ok: true }));
  app.get("/api/binary", async (_req, reply) => {
    reply.header("content-type", "image/webp");
    return Buffer.alloc(2048, 0x42);
  });
  await app.ready();

  try {
    const brRes = await app.inject({ method: "GET", url: "/api/large", headers: { "accept-encoding": "gzip, deflate, br" } });
    assert.equal(brRes.statusCode, 200);
    assert.equal(brRes.headers["content-encoding"], "br");
    assert.match(String(brRes.headers["vary"] ?? ""), /Accept-Encoding/i);
    const decompressedBr = JSON.parse(brotliDecompressSync(brRes.rawPayload).toString("utf8"));
    assert.deepStrictEqual(decompressedBr, largePayload);
    assert.ok(brRes.rawPayload.byteLength < Buffer.byteLength(JSON.stringify(largePayload)), "Expected compressed Brotli payload < raw JSON");

    const gzRes = await app.inject({ method: "GET", url: "/api/large", headers: { "accept-encoding": "br;q=0, gzip;q=0.9" } });
    assert.equal(gzRes.statusCode, 200);
    assert.equal(gzRes.headers["content-encoding"], "gzip");
    assert.deepStrictEqual(JSON.parse(gunzipSync(gzRes.rawPayload).toString("utf8")), largePayload);

    const smallRes = await app.inject({ method: "GET", url: "/api/small", headers: { "accept-encoding": "br, gzip" } });
    assert.equal(smallRes.headers["content-encoding"], undefined);

    const binRes = await app.inject({ method: "GET", url: "/api/binary", headers: { "accept-encoding": "br, gzip" } });
    assert.equal(binRes.headers["content-encoding"], undefined);
    assert.equal(binRes.rawPayload.byteLength, 2048);

    const headRes = await app.inject({ method: "HEAD", url: "/api/large", headers: { "accept-encoding": "br, gzip" } });
    assert.equal(headRes.headers["content-encoding"], undefined);
  } finally {
    await app.close();
  }
});

test("perf-100x guard: MerchandiseIncrementalReadModel MVCC xid8 delta sync reloads only touched UUIDs and falls back when explicit keys exist", async () => {
  const HALL_A = "11111111-1111-4111-8111-111111111111";
  const WH_SRC = "22222222-2222-4222-8222-222222222222";
  const WH_A = "33333333-3333-4333-8333-333333333333";
  const PROD_1 = "aaaa1111-1111-4111-8111-111111111111";
  const PROD_2 = "bbbb2222-2222-4222-8222-222222222222";
  const SKU_1 = "cccc1111-1111-4111-8111-111111111111";
  const SKU_2 = "dddd2222-2222-4222-8222-222222222222";
  const CAT_1 = "eeee1111-1111-4111-8111-111111111111";
  const SG_1 = "ffff1111-1111-4111-8111-111111111111";
  const SZ_1 = "99991111-1111-4111-8111-111111111111";
  const COL_1 = "88881111-1111-4111-8111-111111111111";
  const FIT_1 = "77771111-1111-4111-8111-111111111111";
  const SEA_W = "66661111-1111-4111-8111-111111111111";

  let snap = "100:105:";
  let xmin = "100";
  let xmax = "105";
  let explicitKeys = false;
  let sku1Stock = 12;
  let fullProductLoads = 0;
  const deltaProductLoads: string[][] = [];
  const touches = new Map<string, { xid: string; vis: boolean }>([
    ["META", { xid: "101", vis: true }],
  ]);

  const qRes = (rows: Record<string, unknown>[]) => ({ rows, rowCount: rows.length });
  const fakeQuery = async (sql: string, params?: readonly unknown[]) => {
    if (sql.includes("/* analysis:mvcc-probe */")) {
      assert.match(sql, /naijue_erp\.standard_business_ready\(\) AND naijue_erp\.baseline_zero_scope_batch_id\(\) IS NOT NULL/);
      return qRes([{ snap, xmin_floor: xmin, xmax_ceil: xmax, explicit_keys: explicitKeys, has_v2: true }]);
    }
    if (sql.includes("/* analysis:mvcc-delta */")) {
      assert.match(sql, /NOT pg_catalog\.starts_with\(scope_key, 'EXPLICIT_KEY:'\)/);
      const rows = [...touches.entries()]
        .filter(([k]) => !k.startsWith("EXPLICIT_KEY:"))
        .map(([scope_key, v]) => ({ scope_key, xid: v.xid, vis: v.vis }));
      return qRes(rows);
    }
    if (sql.includes("FROM naijue_erp.merchandise_state_touch")) {
      const rows = [...touches.entries()]
        .filter(([k]) => !k.startsWith("EXPLICIT_KEY:"))
        .map(([scope_key, v]) => ({ scope_key, xid: v.xid }));
      return qRes(rows);
    }
    if (sql.includes("FROM naijue_erp.hall WHERE enabled")) return qRes([{ id: HALL_A, name: "杭州总店" }]);
    if (sql.includes("FROM naijue_erp.season")) return qRes([{ id: SEA_W, name: "冬" }]);
    if (sql.includes("FROM naijue_erp.product_category")) return qRes([{ id: CAT_1, category_name: "羽绒服", parent_name: "上装" }]);
    if (sql.includes("FROM naijue_erp.size_group_member")) return qRes([{ size_group_id: SG_1, size_id: SZ_1, name: "180", display_order: 1 }]);
    if (sql.includes("FROM naijue_erp.warehouse w")) {
      return qRes([{ id: WH_SRC, hall_id: "00000000-0000-4000-8000-000000000000", outlet: false, admitted: true }, { id: WH_A, hall_id: HALL_A, outlet: false, admitted: true }]);
    }
    if (sql.includes("/* analysis:v2-products */")) {
      const filter = (params?.[0] as string[] | undefined) ?? null;
      if (filter) deltaProductLoads.push(filter);
      else fullProductLoads++;
      const all = [
        { id: PROD_1, product_code: "NJ001", name: "鹅绒服", enabled: true, category_id: CAT_1, size_group_id: SG_1, season_ids: [SEA_W], retail_price: "999.00", fallback_cost: "350.00", cost: "350.00" },
        { id: PROD_2, product_code: "NJ002", name: "羊毛衫", enabled: true, category_id: CAT_1, size_group_id: SG_1, season_ids: [SEA_W], retail_price: "599.00", fallback_cost: "200.00", cost: "200.00" },
      ];
      return qRes(filter ? all.filter(r => filter.includes(r.id)) : all);
    }
    if (sql.includes("/* analysis:v2-skus */")) {
      const filter = (params?.[0] as string[] | undefined) ?? null;
      const all = [
        { sku_id: SKU_1, product_id: PROD_1, color_id: COL_1, fit_id: FIT_1, size_id: SZ_1, enabled: true, color_name: "黑色", color_enabled: true, fit_name: "标准", fit_enabled: true, admitted: true },
        { sku_id: SKU_2, product_id: PROD_2, color_id: COL_1, fit_id: FIT_1, size_id: SZ_1, enabled: true, color_name: "藏青", color_enabled: true, fit_name: "标准", fit_enabled: true, admitted: true },
      ];
      return qRes(filter ? all.filter(r => filter.includes(r.product_id)) : all);
    }
    if (sql.includes("/* analysis:v2-balances */")) {
      const filter = (params?.[1] as string[] | undefined) ?? null;
      const all = [
        { warehouse_id: WH_SRC, sku_id: SKU_1, qty: String(sku1Stock), prod: PROD_1 },
        { warehouse_id: WH_A, sku_id: SKU_1, qty: "3", prod: PROD_1 },
        { warehouse_id: WH_SRC, sku_id: SKU_2, qty: "5", prod: PROD_2 },
      ];
      return qRes(filter ? all.filter(r => filter.includes(r.prod)) : all);
    }
    if (sql.includes("/* analysis:v2-arrivals */")) return qRes([]);
    if (sql.includes("/* analysis:v2-daily-sales */")) {
      const filter = (params?.[0] as string[] | undefined) ?? null;
      const all = [
        { d: "2026-12-10", hall_id: HALL_A, sku_id: SKU_1, product_id: PROD_1, sold: "6", rng: "6", out_s: "0", ret_s: "6", ret_c: "599400", bf_c: "389400", fb_q: "0", nf: false },
        { d: "2026-12-10", hall_id: HALL_A, sku_id: SKU_2, product_id: PROD_2, sold: "2", rng: "2", out_s: "0", ret_s: "2", ret_c: "119800", bf_c: "79800", fb_q: "0", nf: false },
        { d: "0099-05-15", hall_id: HALL_A, sku_id: SKU_1, product_id: PROD_1, sold: "4", rng: "4", out_s: "0", ret_s: "4", ret_c: "399600", bf_c: "259600", fb_q: "0", nf: false },
      ];
      return qRes(filter ? all.filter(r => filter.includes(r.product_id)) : all);
    }
    throw new Error(`Unexpected SQL in test: ${sql}`);
  };

  const model = new MerchandiseIncrementalReadModel();
  const src = { warehouseId: WH_SRC, warehouseName: "多立方总仓", hallId: "00000000-0000-4000-8000-000000000000" };
  const filter: AnalysisListFilter = {
    period: "30d", startDate: "2026-11-13", endDate: "2026-12-12", today: "2026-12-12", periodDays: 30,
    lyStart: "2025-11-13", lyEnd: "2025-12-12", hallId: null, canViewProfit: true,
    keyword: "", seasonIds: [], catGroup: "all", role: "best", sortCol: "", page: 1, pageSize: 50,
  };

  const r1 = await model.tryReadList(fakeQuery, src, filter);
  assert.ok(r1);
  assert.equal(fullProductLoads, 1);
  assert.equal(r1.items.find(i => i.productId === PROD_1)?.whStock, 12);

  const r2 = await model.tryReadList(fakeQuery, src, filter);
  assert.ok(r2);
  assert.equal(fullProductLoads, 1);
  assert.equal(deltaProductLoads.length, 0);

  snap = "105:110:"; xmin = "105"; xmax = "110";
  sku1Stock = 28;
  touches.set(PROD_1, { xid: "108", vis: true });
  touches.set("EXPLICIT_KEY:99999999-9999-4999-8999-999999999999", { xid: "108", vis: true });
  const r3 = await model.tryReadList(fakeQuery, src, filter);
  assert.ok(r3);
  assert.equal(fullProductLoads, 1);
  assert.deepStrictEqual(deltaProductLoads, [[PROD_1]]);
  assert.equal(r3.items.find(i => i.productId === PROD_1)?.whStock, 28);
  assert.equal(r3.items.find(i => i.productId === PROD_2)?.whStock, 5);

  const ancient = await model.tryReadList(fakeQuery, src, {
    ...filter, period: "custom", startDate: "0099-05-01", endDate: "0099-05-20", today: "0099-05-20", periodDays: 20, lyStart: "0098-05-01", lyEnd: "0098-05-20",
  });
  const ancientItem = ancient?.items.find(i => i.productId === PROD_1);
  assert.equal(ancientItem?.sold14d, 4, "Years 0002..0099 must not map to 1902..1999 via Date.UTC");
  assert.equal(ancientItem?.momentumPct, 100);

  explicitKeys = true;
  const r4 = await model.tryReadList(fakeQuery, src, filter);
  assert.equal(r4, null);
});

test("perf-100x guard: migration 0022 enforces RLS, operation_receipt + master/doc deferred triggers, and inline zero-diff audit", () => {
  const sqlPath = path.resolve(REPO_ROOT, "adapters/postgres/migrations/0022_perf_100x_zero_admitted_and_daily_summaries.sql");
  const sql = fs.readFileSync(sqlPath, "utf8");
  for (const tbl of [
    "warehouse_zero_admission", "sku_zero_admission", "product_hall_arrival_summary",
    "hall_sku_daily_sales_summary", "finance_party_daily_summary", "finance_fund_daily_summary", "merchandise_state_touch",
  ]) {
    assert.ok(sql.includes(tbl), `Expected 0022 migration to define ${tbl}`);
  }
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /DEFERRABLE INITIALLY DEFERRED/);
  assert.match(sql, /'operation_receipt'/);
  assert.match(sql, /PERF_V2_ZERO_ADMISSION_COUNT_DRIFT/);
  assert.match(sql, /PERF_V2_FINANCE_PARTY_DAILY_DRIFT/);
  assert.match(sql, /enqueue_perf_v2_dirty\('ARRIVAL_ALL'\)/, "Warehouse rename/hall rebind must rebuild arrivals from raw documents rather than existing summary rows");
  assert.doesNotMatch(sql, /\b(?:OLD|NEW)\.[a-z_]+/i, "PL/pgSQL triggers must extract to_jsonb(OLD)/to_jsonb(NEW) behind single TG_OP guards and never directly bind OLD.col/NEW.col");
  assert.match(sql, /CREATE TRIGGER a_trg_perf_v2_doc_pre_del BEFORE DELETE/, "Parent document headers must capture child lines/settlements BEFORE ON DELETE CASCADE removes them");
  assert.match(sql, /SHARE ROW EXCLUSIVE MODE/, "Full summary rebuilds (v_all) must serialize against slice recomputes via SHARE ROW EXCLUSIVE MODE");
  assert.match(sql, /CREATE TRIGGER z_trg_perf_v2_doc_sync AFTER INSERT OR UPDATE/, "Dirty keys must be captured immediately at statement time before child rows are replaced");
  assert.match(sql, /CREATE CONSTRAINT TRIGGER zz_trg_perf_v2_flush AFTER INSERT OR UPDATE OR DELETE[\s\S]*DEFERRABLE INITIALLY DEFERRED/, "Summary locks and merchandise_state_touch updates must flush once at commit in global lock hierarchy order");
  assert.doesNotMatch(sql, /trg_perf_v2_doc_sync\(\)[\s\S]*?IF NOT naijue_erp\.standard_business_ready\(\) THEN RETURN NULL;/, "BEFORE DELETE triggers must return OLD instead of NULL when standard_business_ready() is false");
  assert.match(sql, /sh\.status = 'APPROVED' AND sh\.hall_id IS NOT NULL/, "Hall-keyed summaries must skip PENDING_REVIEW historical sales where hall_id IS NULL");
  const finReaderSrc = [
    "adapters/postgres/src/finance-query-reader.ts",
    "adapters/postgres/src/finance-document-query-reader.ts",
  ].map(rel => fs.readFileSync(path.resolve(REPO_ROOT, rel), "utf8")).join("\n");
  assert.doesNotMatch(finReaderSrc, /SELECT\s+d\.\*,\s*SELECT\s+d\.\*/i, "getDocumentDetail SQL must not duplicate SELECT clause");
  const dispatchStoreSrc = fs.readFileSync(path.resolve(REPO_ROOT, "adapters/postgres/src/dispatch-reference-store.ts"), "utf8");
  const readModelSrc = fs.readFileSync(path.resolve(REPO_ROOT, "adapters/postgres/src/merchandise-read-model.ts"), "utf8");
  const pubGuardSrc = fs.readFileSync(path.resolve(REPO_ROOT, "adapters/postgres/src/inventory-publication-guards.ts"), "utf8");
  for (const [label, src] of [["0022.sql", sql], ["dispatch-reference-store.ts", dispatchStoreSrc], ["merchandise-read-model.ts", readModelSrc]] as const) {
    assert.doesNotMatch(src, /EXPLICIT_KEY;/, `${label} must use collation-independent pg_catalog.starts_with instead of ASCII ';' range upper bound`);
  }
  assert.match(pubGuardSrc, /baseline_zero_scope_batch_id\(\) IS NOT NULL/, "maintainedInventoryMode zero-admission fast path must require FINAL_BASELINE_SCOPE_V1 batch");
});
