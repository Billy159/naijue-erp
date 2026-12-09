import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { PostgresAuthenticationStore } from "../adapters/postgres/src/auth-store.ts";
import { PostgresCurrentFormReader } from "../adapters/postgres/src/current-form-reader.ts";
import { PostgresDispatchReferenceStore } from "../adapters/postgres/src/dispatch-reference-store.ts";
import { PostgresSalesPerformanceStore } from "../adapters/postgres/src/sales-performance-store.ts";
import { createAuthenticationService, sessionTokenHash } from "../packages/authentication/src/service.ts";
import { createSourceAuthenticationPolicy } from "../packages/authentication/src/source-policy.ts";
import { createSalesSessionAuthenticator } from "../apps/api/src/authentication.ts";
import { createTransferSessionAuthenticator } from "../apps/api/src/transfer-authentication.ts";
import { createSalesHttpPlugin, exactJson } from "../apps/api/src/sales-http.ts";
import { executeBatchApprove } from "../apps/api/src/batch-approve.ts";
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

  // Verify bounded concurrency max-in-flight <= 3 and exact result ordering even when earlier items finish slower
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

  // Fast-restart guard: if a <2min SENDING row remains after first recovery attempt, keep retrying until cleared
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
