import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { PurchaseActor, TrustedPurchaseQueryReader } from "../../../packages/application/src/purchase-ports.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { entityId, minorAmount } from "../../../packages/domain/src/values.ts";
import { createPurchaseHttpPlugin } from "./purchase-http.ts";
import { createPurchaseQueryHttpPlugin } from "./purchase-query-http.ts";

const admin: PurchaseActor = { accountId: entityId("account", "00000000-0000-4000-8000-000000000001"), hallId: null, role: "ADMIN" };
const warehouse: PurchaseActor = { accountId: entityId("account", "00000000-0000-4000-8000-000000000002"), hallId: null, role: "WAREHOUSE" };
const salesperson: PurchaseActor = { accountId: entityId("account", "00000000-0000-4000-8000-000000000003"), hallId: entityId("hall", "00000000-0000-4000-8000-000000000010"), role: "SALESPERSON" };
const purchaseId = entityId("purchase", "00000000-0000-4000-8000-000000000099");

const stubReader: TrustedPurchaseQueryReader = {
  async readList() { return { page: 1, pageSize: 20, exactTotal: 0n, items: [] }; },
  async readTotals() { return { documentCount: 0n, incomingQuantity: 0n, returnQuantity: 0n, netQuantity: 0n, totalAmount: minorAmount("0") }; },
  async readDetail() { throw new DomainError("DOCUMENT_NOT_FOUND", "进货单不存在"); },
  async readHistory() { return { purchaseId, page: 1, pageSize: 20, exactTotal: 0n, items: [] }; },
  async readWarehouses() { return { page: 1, pageSize: 20, exactTotal: 0n, items: [] }; },
  async readProductDefaults() { return { items: [] }; },
  async readResponsibleStaff() { return { page: 1, pageSize: 20, exactTotal: 0n, items: [] }; },
};

async function buildApp(actor: PurchaseActor | null) {
  const app = Fastify({ logger: false });
  const authenticate = async () => actor;
  await app.register(createPurchaseQueryHttpPlugin({ authenticate, reader: stubReader }));
  await app.register(createPurchaseHttpPlugin({
    authenticate,
    dependencies: {
      unitOfWork: { async transaction() { throw new Error("should not reach storage"); } },
      now: () => "2026-12-07T02:00:00.000Z",
      newId: <K extends Parameters<typeof entityId>[0]>(kind: K) => entityId(kind, "00000000-0000-4000-8000-000000000500"),
    },
  }));
  await app.ready();
  return app;
}

const emptyFilter = { startDate: null, endDate: null, businessTypes: [], statuses: [], supplierIds: [], warehouseIds: [], responsibleStaffId: null, keyword: null };

test("purchase HTTP enforces 401 unauthenticated, 403 SALESPERSON across all read & write routes, and 200 ADMIN/WAREHOUSE", async () => {
  const readCases = [
    ["/purchases/query", { filter: emptyFilter, page: 1, pageSize: 20 }],
    ["/purchases/totals/query", { filter: emptyFilter }],
    ["/purchases/history/query", { purchaseId, page: 1, pageSize: 20 }],
    ["/purchases/warehouses/query", { search: "", selectedIds: [], page: 1, pageSize: 20 }],
    ["/purchases/product-defaults/query", { productIds: [entityId("product", "00000000-0000-4000-8000-000000000088")] }],
    ["/purchases/responsible-staff/query", { search: "", page: 1, pageSize: 20 }],
  ] as const;

  const anonApp = await buildApp(null);
  try {
    for (const [url, payload] of readCases) {
      const res = await anonApp.inject({ method: "POST", url, payload });
      assert.equal(res.statusCode, 401, url);
    }
    assert.equal((await anonApp.inject({ method: "POST", url: "/purchases/commands", payload: { action: "VOID", requestKey: "k1", purchaseId, expectedVersion: 1 } })).statusCode, 401);
    assert.equal((await anonApp.inject({ method: "GET", url: "/purchases/receipts/k1" })).statusCode, 401);
  } finally { await anonApp.close(); }

  const salesApp = await buildApp(salesperson);
  try {
    for (const [url, payload] of readCases) {
      const res = await salesApp.inject({ method: "POST", url, payload });
      assert.equal(res.statusCode, 403, `SALESPERSON must get 403 on ${url}`);
    }
    assert.equal((await salesApp.inject({ method: "POST", url: "/purchases/detail/query", payload: { purchaseId } })).statusCode, 403);
    assert.equal((await salesApp.inject({ method: "POST", url: "/purchases/commands", payload: { action: "VOID", requestKey: "k1", purchaseId, expectedVersion: 1 } })).statusCode, 403);
    assert.equal((await salesApp.inject({ method: "GET", url: "/purchases/receipts/k1" })).statusCode, 403);
  } finally { await salesApp.close(); }

  for (const roleActor of [admin, warehouse]) {
    const okApp = await buildApp(roleActor);
    try {
      for (const [url, payload] of readCases) {
        const res = await okApp.inject({ method: "POST", url, payload });
        assert.equal(res.statusCode, 200, `${roleActor.role} must get 200 on ${url}: ${res.body}`);
      }
      assert.equal((await okApp.inject({ method: "POST", url: "/purchases/detail/query", payload: { purchaseId } })).statusCode, 404);
      const nulRes = await okApp.inject({ method: "POST", url: "/purchases/responsible-staff/query", payload: { search: "张\u0000三", page: 1, pageSize: 20 } });
      assert.equal(nulRes.statusCode, 400);
      assert.equal(JSON.parse(nulRes.body).error.code, "INVALID_PURCHASE_QUERY");
    } finally { await okApp.close(); }
  }

  // INVALID_RESPONSIBLE_STAFF must map to 422 (never 500 INTERNAL_ERROR)
  const errApp = Fastify({ logger: false });
  await errApp.register(createPurchaseHttpPlugin({
    authenticate: async () => admin,
    dependencies: {
      unitOfWork: { async transaction() { throw new DomainError("INVALID_RESPONSIBLE_STAFF", "已指定负责人的单据不能清空负责人"); } },
      now: () => "2026-12-07T02:00:00.000Z",
      newId: <K extends Parameters<typeof entityId>[0]>(kind: K) => entityId(kind, "00000000-0000-4000-8000-000000000500"),
    },
  }));
  await errApp.ready();
  try {
    const res = await errApp.inject({
      method: "POST", url: "/purchases/commands",
      payload: {
        action: "SAVE", requestKey: "clear-resp-http", expectedVersion: 1,
        proposal: {
          purchaseId, businessDate: "2026-12-07", businessType: "PURCHASE",
          supplierId: "00000000-0000-4000-8000-000000000201", warehouseId: "00000000-0000-4000-8000-000000000301",
          responsibleStaffId: null, note: null,
          lines: [{ skuId: "00000000-0000-4000-8000-000000000701", quantity: "1", unitPrice: "10.00" }],
        },
      },
    });
    assert.equal(res.statusCode, 422);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, "INVALID_RESPONSIBLE_STAFF");
    assert.equal(body.error.message, "已指定负责人的单据不能清空负责人");
  } finally { await errApp.close(); }
});
