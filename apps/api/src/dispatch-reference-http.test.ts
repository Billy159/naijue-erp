import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { DispatchReferenceStorePort } from "../../../packages/application/src/dispatch-reference-contracts.ts";
import type { AuthenticationService } from "../../../packages/authentication/src/service.ts";
import { createDispatchReferenceHttpPlugin } from "./dispatch-reference-http.ts";
import { categoryGroups, type AnalysisQuery } from "../../../packages/application/src/merchandise-analysis-contracts.ts";
import { analysisContext, buildAnalysisList } from "../../../packages/application/src/merchandise-analysis-engine.ts";
import { emptyHallFacts, projectProduct } from "../../../packages/application/src/merchandise-analysis-projection.ts";

const TRUSTED_ORIGIN = "https://erp.example.test";
const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";
const HALL_ID = "22222222-2222-4222-8222-222222222222";
const WH_FROM = "33333333-3333-4333-8333-333333333333";
const WH_TO = "44444444-4444-4444-8444-444444444444";
const SKU_ID = "55555555-5555-4555-8555-555555555555";
const TRANSFER_ID = "66666666-6666-4666-8666-666666666666";

function stubAuthService(role: "ADMIN" | "WAREHOUSE" | "FINANCE" | "SALESPERSON"): AuthenticationService {
  return {
    async resolve() {
      return {
        accountId: ACCOUNT_ID,
        staffId: ACCOUNT_ID,
        loginName: "tester",
        staffName: "测试员",
        role,
        roles: [role],
        hallId: role === "SALESPERSON" ? HALL_ID : null,
        hallName: role === "SALESPERSON" ? "舟山银泰ST" : null,
        sessionId: "sess-1",
        expiresAt: "2027-01-01T00:00:00.000Z",
      } as never;
    },
    async login() { throw new Error("unused"); },
    async logout() { throw new Error("unused"); },
    async changeOwnPassword() { throw new Error("unused"); },
  } as unknown as AuthenticationService;
}

const halls = [{ hallId: HALL_ID, hallName: "舟山银泰ST", city: "舟山" }];
// 模拟返回未脱敏的端口，验证 ADMIN/WAREHOUSE/FINANCE 均可查看毛利，SALESPERSON 仍被拒绝。
function projected(query: AnalysisQuery) {
  const hall = emptyHallFacts();
  hall.sold.set(SKU_ID, 3n);
  hall.marginCents = 9000n;
  hall.revenueCents = 12000n;
  return projectProduct({
    base: { productId: SKU_ID, productName: "羽绒服", productCode: "MA01", catGroup: "warm", categoryName: "羽绒服",
      isDualFit: false, seasons: [], sizeGroupId: "size", cost: 10, retailPrice: 99 },
    soldByColorFit: new Map(), specs: new Map(), wh: new Map(), halls: new Map([[HALL_ID, hall]]),
  }, halls, { ...query, canViewProfit: true }, "总仓");
}

const hint = { productId: SKU_ID, storeSold: 2, storeStock: null, storeAvgPrice: 100, allAvgPrice: 101,
  lastShipDate: null, daysSinceShip: null };
const stubStore: DispatchReferenceStorePort = {
  async getAnalysisMeta() {
    return { sourceWarehouseId: WH_FROM, sourceWarehouseName: "总仓", canViewProfit: true, halls, seasons: [], categoryGroups };
  },
  async queryAnalysisList(query) {
    return buildAnalysisList([projected(query).item], { ...query, canViewProfit: true }, halls);
  },
  async getAnalysisProduct(id, query) {
    if (id !== SKU_ID) return null;
    const data = projected(query);
    return { ...analysisContext(query, halls), ...data.item, canViewProfit: true,
      sourceWarehouseId: WH_FROM, sourceWarehouseName: "总仓", halls: data.stocked, unstockedHalls: [],
      matrix: [], colors: [], fits: [], sizeColumns: [], routes: [] };
  },
  async getMeta() {
    return {
      sourceWarehouseId: WH_FROM,
      sourceWarehouseName: "杭州多立方总仓",
      stores: [{ hallId: HALL_ID, hallName: "舟山银泰ST", defaultWarehouseId: WH_TO }],
      categories: [],
    };
  },
  async queryList(f) {
    return {
      mode: f.hallId ? "STORE" : "ALL",
      hallId: f.hallId ?? null,
      hallName: f.hallId ? "舟山银泰ST" : null,
      tab: f.tab,
      days: f.days,
      primaryCount: 1,
      secondaryCount: 0,
      total: 1,
      page: f.page,
      pageSize: f.pageSize,
      items: [],
    };
  },
  async getProductHalls() { return null; },
  async getSkuMatrix() { return null; },
  async getReplenishmentHints(hallId, productIds, days) {
    assert.equal(hallId, HALL_ID);
    assert.deepEqual(productIds, [SKU_ID]);
    assert.equal(days, 90);
    return [hint];
  },
  async resolveTransferWarehouses() {
    return { fromWarehouseId: WH_FROM, toWarehouseId: WH_TO, hallName: "舟山银泰ST" };
  },
};

async function buildApp(role: "ADMIN" | "WAREHOUSE" | "FINANCE" | "SALESPERSON") {
  const app = Fastify({ logger: false });
  let createdTransferLines = 0;
  await app.register(createDispatchReferenceHttpPlugin({
    authentication: { service: stubAuthService(role), trustedOrigin: TRUSTED_ORIGIN },
    store: stubStore,
    now: () => "2026-12-09T02:00:00.000Z",
    async executeTransferCommand(cmd) {
      createdTransferLines = "proposal" in cmd ? cmd.proposal.lines.length : 0;
      return { transferId: TRANSFER_ID } as never;
    },
  }));
  await app.ready();
  return { app, getCreatedLines: () => createdTransferLines };
}

test("SALESPERSON is strictly forbidden from reading dispatch reference", async () => {
  const { app } = await buildApp("SALESPERSON");
  try {
    const res = await app.inject({
      method: "GET",
      url: "/dispatch-reference/meta",
      headers: { cookie: "__Host-naijue_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", origin: TRUSTED_ORIGIN },
    });
    assert.equal(res.statusCode, 403);
  } finally {
    await app.close();
  }
});

test("FINANCE can read dispatch reference but cannot create transfer drafts", async () => {
  const { app } = await buildApp("FINANCE");
  try {
    const metaRes = await app.inject({
      method: "GET",
      url: "/dispatch-reference/meta",
      headers: { cookie: "__Host-naijue_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", origin: TRUSTED_ORIGIN },
    });
    assert.equal(metaRes.statusCode, 200);

    const writeRes = await app.inject({
      method: "POST",
      url: "/dispatch-reference/create-transfer",
      headers: { cookie: "__Host-naijue_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", origin: TRUSTED_ORIGIN },
      payload: { hallId: HALL_ID, lines: [{ skuId: SKU_ID, quantity: 2 }] },
    });
    assert.equal(writeRes.statusCode, 403);
  } finally {
    await app.close();
  }
});

test("WAREHOUSE can read dispatch reference and create SKU transfer draft", async () => {
  const { app, getCreatedLines } = await buildApp("WAREHOUSE");
  try {
    const listRes = await app.inject({
      method: "GET",
      url: "/dispatch-reference/list?tab=good&days=90",
      headers: { cookie: "__Host-naijue_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", origin: TRUSTED_ORIGIN },
    });
    assert.equal(listRes.statusCode, 200);

    const writeRes = await app.inject({
      method: "POST",
      url: "/dispatch-reference/create-transfer",
      headers: { cookie: "__Host-naijue_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", origin: TRUSTED_ORIGIN },
      payload: { hallId: HALL_ID, lines: [{ skuId: SKU_ID, quantity: 3 }] },
    });
    assert.equal(writeRes.statusCode, 200);
    assert.equal(getCreatedLines(), 1);
    const body = writeRes.json() as { transferId: string; lineCount: number };
    assert.equal(body.transferId, TRANSFER_ID);
    assert.equal(body.lineCount, 1);
  } finally {
    await app.close();
  }
});

const headers = { cookie: "__Host-naijue_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", origin: TRUSTED_ORIGIN };
const root = "/dispatch-reference/analysis";
for (const role of ["ADMIN", "FINANCE", "WAREHOUSE", "SALESPERSON"] as const) {
  test(`货品分析 ${role} 读权限和利润隔离`, async t => {
    const { app } = await buildApp(role);
    t.after(() => app.close());
    const get = (path: string) => app.inject({ method: "GET", headers, url: root + path });
    const allowed = role === "ADMIN" || role === "WAREHOUSE" || role === "FINANCE";
    const meta = await get("/meta");
    const list = await get("/list?canViewProfit=true");
    const detail = await get("/product/" + SKU_ID);
    assert.equal((await get("/list?role=profit&keyword=MA")).statusCode, allowed ? 200 : 403);
    assert.equal((await get("/list?role=profit&sortCol=margin")).statusCode, allowed ? 200 : 403);
    assert.equal((await get("/list?role=profit&sortCol=rate")).statusCode, allowed ? 200 : 403);
    assert.equal((await get("/list?role=best&sortCol=margin")).statusCode, allowed ? 200 : 403);
    assert.equal((await get("/list?role=best&sortCol=rate")).statusCode, allowed ? 200 : 403);
    for (const res of [meta, list, detail]) {
      assert.equal(res.statusCode, role === "SALESPERSON" ? 403 : 200);
      assert.equal(res.headers["cache-control"], "no-store");
      if (role !== "SALESPERSON") assert.equal(res.json().canViewProfit, allowed);
    }
    if (role === "SALESPERSON") return;
    assert.equal(list.json().roleCounts.profit, allowed ? 1 : null);
    assert.equal(list.json().summary.totalMargin, allowed ? 90 : null);
    for (const item of [list.json().items[0], detail.json()]) {
      assert.equal(item.unitMargin, allowed ? 30 : null);
      assert.equal(item.totalMargin, allowed ? 90 : null);
      assert.equal(item.marginRate, allowed ? 75 : null);
    }
  });
}

test("货品分析参数校验、倒序日期、重复季节和未找到商品", async t => {
  const { app } = await buildApp("ADMIN");
  t.after(() => app.close());
  const get = (path: string) => app.inject({ method: "GET", headers, url: root + path });
  for (const query of ["role=bad", "role=best&role=profit", "period=custom", "period=8d", "page=0", "page=1.5",
    "pageSize=21", "hallId=no", "sortCol=sold", "catGroup=other", "startDate=2026-02-29", "endDate=2026-2-1"]) {
    assert.equal((await get("/list?" + query)).statusCode, 400, query);
  }
  assert.equal((await get("/product/bad")).statusCode, 400);
  assert.equal((await get("/product/" + WH_FROM)).statusCode, 404);
  assert.equal((await get("/product/" + SKU_ID + "?period=custom")).statusCode, 400);
  const res = await get("/list?period=custom&startDate=2026-12-09&endDate=2026-12-01&seasonIds=春,夏&seasonIds=冬&hallId=" + HALL_ID);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().mode, "STORE");
  assert.equal(res.json().startDate, "2026-12-01");
  assert.equal(res.json().endDate, "2026-12-09");
});

test("补货表提醒沿用原请求及 hints 合同，保留未知库存", async t => {
  const { app } = await buildApp("WAREHOUSE");
  t.after(() => app.close());
  const post = (productIds: string[]) => app.inject({ method: "POST", url: "/dispatch-reference/replenishment-hints",
    headers, payload: { hallId: HALL_ID, productIds } });
  assert.deepEqual((await post([SKU_ID])).json(), { hints: [hint] });
  assert.deepEqual((await post([])).json(), { hints: [] });
});
