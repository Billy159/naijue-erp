import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import type { PurchaseActor, TrustedPurchaseQueryReader } from "../../../packages/application/src/purchase-ports.ts";
import { DomainError } from "../../../packages/domain/src/errors.ts";
import { entityId, minorAmount } from "../../../packages/domain/src/values.ts";
import { createPurchaseHttpPlugin } from "./purchase-http.ts";
import { createPurchaseQueryHttpPlugin } from "./purchase-query-http.ts";
import { PostgresPurchaseQueryReader } from "../../../adapters/postgres/src/purchase-query-reader.ts";
import type { PgPool } from "../../../adapters/postgres/src/pg-transactions.ts";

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

test("PostgresPurchaseQueryReader populates categorySummary for list and detail including return lines", async () => {
  const catSuit = "00000000-0000-4000-8000-000000000811";
  const catPant = "00000000-0000-4000-8000-000000000812";
  const prod1 = "00000000-0000-4000-8000-000000000711";
  const prod2 = "00000000-0000-4000-8000-000000000712";
  const sku1 = "00000000-0000-4000-8000-000000000701";
  const sku2 = "00000000-0000-4000-8000-000000000702";
  const sku3 = "00000000-0000-4000-8000-000000000703";
  const sg1 = "00000000-0000-4000-8000-000000000901";
  const size1 = "00000000-0000-4000-8000-000000000911";
  const size2 = "00000000-0000-4000-8000-000000000912";
  const fakePool: PgPool = {
    async connect() {
      return {
        async query(sql: string) {
          if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
          if (sql.includes("SELECT COUNT(*)::text AS exact_total")) return { rows: [{ exact_total: "1" }], rowCount: 1 };
          if (sql.includes("SELECT h.id, h.number, h.business_type")) {
            return {
              rows: [{
                id: purchaseId, number: "PS-2026-11-0035", business_type: "RETURN", business_date: "2026-11-29",
                supplier_id: "00000000-0000-4000-8000-000000000201", supplier_code: "510", supplier_name: "温州供货商",
                warehouse_id: "00000000-0000-4000-8000-000000000301", warehouse_name: "杭州多立方总仓", hall_name: "总仓",
                status: "APPROVED", version: 1, total_amount: "-1900.00", note: null,
                responsible_staff_id: null, responsible_name: "陈春祥", created_by_account_id: null, created_by_staff_id: null,
                created_hall_id: null, created_by_name: null, approved_by_account_id: null, approved_by_staff_id: null,
                approved_by_name: null, created_at: "2026-11-29T02:00:00.000000Z", updated_at: "2026-11-29T02:21:00.000000Z",
                approved_at: "2026-11-29T02:21:00.000000Z", stock_basis: "RUNTIME_LEDGER",
              }],
              rowCount: 1,
            };
          }
          if (sql.includes("WITH page_lines AS MATERIALIZED")) {
            assert.match(sql, /LEFT JOIN naijue_erp\.product_category cc ON cc\.id = cp\.category_id/);
            assert.match(sql, /WHERE quantity <> 0/);
            return {
              rows: [{
                purchase_id: purchaseId, in_qty: "0", ret_qty: "13", net_qty: "-13",
                product_summary: "510XK5399661 西裤", product_count: 2,
                category_items: [
                  { categoryId: catPant, categoryName: "西裤", value: "1" },
                  { categoryId: catSuit, categoryName: "西服", value: "2" },
                ],
              }],
              rowCount: 1,
            };
          }
          if (sql.includes("FROM naijue_erp.purchase_line WHERE purchase_id")) {
            return {
              rows: [
                { id: "00000000-0000-4000-8000-000000000601", purchase_id: purchaseId, line_no: 1, sku_id: sku1, quantity: "-5", unit_price: "100.00", line_amount: "-500.00", product_code_snapshot: "P1", product_name_snapshot: "西裤A", color_name_snapshot: "黑", fit_name_snapshot: "修身", size_name_snapshot: "M", barcode_snapshot: null, is_current: true },
                { id: "00000000-0000-4000-8000-000000000602", purchase_id: purchaseId, line_no: 2, sku_id: sku2, quantity: "-8", unit_price: "100.00", line_amount: "-800.00", product_code_snapshot: "P1", product_name_snapshot: "西裤A", color_name_snapshot: "黑", fit_name_snapshot: "修身", size_name_snapshot: "L", barcode_snapshot: null, is_current: true },
                { id: "00000000-0000-4000-8000-000000000603", purchase_id: purchaseId, line_no: 3, sku_id: sku3, quantity: "3", unit_price: "200.00", line_amount: "600.00", product_code_snapshot: "P2", product_name_snapshot: "无分类款", color_name_snapshot: "黑", fit_name_snapshot: "修身", size_name_snapshot: "M", barcode_snapshot: null, is_current: true },
              ],
              rowCount: 3,
            };
          }
          if (sql.includes("FROM naijue_erp.sku s")) {
            return {
              rows: [
                { sku_id: sku1, product_id: prod1, product_code: "P1", product_name: "西裤A", color_id: "00000000-0000-4000-8000-000000000921", color_name: "黑", fit_id: "00000000-0000-4000-8000-000000000931", fit_name: "修身", size_id: size1, size_group_id: sg1, category_id: catPant, category_name: "西裤" },
                { sku_id: sku2, product_id: prod1, product_code: "P1", product_name: "西裤A", color_id: "00000000-0000-4000-8000-000000000921", color_name: "黑", fit_id: "00000000-0000-4000-8000-000000000931", fit_name: "修身", size_id: size2, size_group_id: sg1, category_id: catPant, category_name: "西裤" },
                { sku_id: sku3, product_id: prod2, product_code: "P2", product_name: "无分类款", color_id: "00000000-0000-4000-8000-000000000921", color_name: "黑", fit_id: "00000000-0000-4000-8000-000000000931", fit_name: "修身", size_id: size1, size_group_id: sg1, category_id: null, category_name: null },
              ],
              rowCount: 3,
            };
          }
          if (sql.includes("FROM naijue_erp.size_group g")) {
            return {
              rows: [
                { size_group_id: sg1, group_code: "G1", group_name: "标准码", size_id: size1, size_code: "M", size_name: "M", display_order: 1 },
                { size_group_id: sg1, group_code: "G1", group_name: "标准码", size_id: size2, size_code: "L", size_name: "L", display_order: 2 },
              ],
              rowCount: 2,
            };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        },
        release() {},
      };
    },
  };
  const reader = new PostgresPurchaseQueryReader(fakePool);
  const controller = new AbortController();
  const list = await reader.readList({ actor: admin, parameters: { filter: emptyFilter, page: 1, pageSize: 20 }, signal: controller.signal });
  assert.equal(list.items.length, 1);
  assert.deepEqual(list.items[0]!.categorySummary, {
    basis: "CURRENT", metric: "PRODUCT_COUNT", categoryCount: 2n, hasMore: false,
    items: [
      { categoryId: catPant, categoryName: "西裤", value: 1n },
      { categoryId: catSuit, categoryName: "西服", value: 2n },
    ],
  });

  const detail = await reader.readDetail({ actor: admin, parameters: { purchaseId }, signal: controller.signal });
  assert.deepEqual(detail.categorySummary, {
    basis: "CURRENT", metric: "PRODUCT_COUNT", categoryCount: 2n, hasMore: false,
    items: [
      { categoryId: catPant, categoryName: "西裤", value: 1n },
      { categoryId: null, categoryName: null, value: 1n },
    ],
  });

  // Verify wire JSON serialization through Fastify query plugin
  const app = Fastify({ logger: false });
  await app.register(createPurchaseQueryHttpPlugin({ authenticate: async () => admin, reader }));
  await app.ready();
  try {
    const res = await app.inject({ method: "POST", url: "/purchases/query", payload: { filter: emptyFilter, page: 1, pageSize: 20 } });
    assert.equal(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.deepEqual(body.items[0].categorySummary, {
      basis: "CURRENT", metric: "PRODUCT_COUNT", categoryCount: "2", hasMore: false,
      items: [
        { categoryId: catPant, categoryName: "西裤", value: "1" },
        { categoryId: catSuit, categoryName: "西服", value: "2" },
      ],
    });
  } finally { await app.close(); }
});

test("purchase HTTP: surfaces Chinese domain rejection reasons instead of generic rejection message", async () => {
  const app = Fastify({ logger: false });
  await app.register(createPurchaseHttpPlugin({
    authenticate: async () => warehouse,
    dependencies: {
      now: () => "2026-12-09T02:00:00.000Z",
      newId: (kind) => entityId(kind, "00000000-0000-4000-8000-0000000000aa") as never,
      unitOfWork: {
        async transaction() {
          throw new DomainError("MISSING_POSTING_PROVENANCE", "缺少原始库存过账记录，无法弃审");
        },
      },
    },
  }));
  await app.ready();
  try {
    const res = await app.inject({
      method: "POST",
      url: "/purchases/commands",
      payload: { action: "UNAPPROVE", requestKey: "unapprove-msg-1", purchaseId, expectedVersion: 1 },
    });
    assert.equal(res.statusCode, 409);
    const body = JSON.parse(res.body);
    assert.equal(body.error.code, "MISSING_POSTING_PROVENANCE");
    assert.equal(body.error.message, "缺少原始库存过账记录，无法弃审");
  } finally {
    await app.close();
  }
});
