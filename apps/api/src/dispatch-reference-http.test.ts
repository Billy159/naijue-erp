import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { DispatchReferenceStorePort } from "../../../packages/application/src/dispatch-reference-contracts.ts";
import type { AuthenticationService } from "../../../packages/authentication/src/service.ts";
import { createDispatchReferenceHttpPlugin } from "./dispatch-reference-http.ts";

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

const stubStore: DispatchReferenceStorePort = {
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
  async getReplenishmentHints() { return []; },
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
