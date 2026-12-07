import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { computeStocktakeLines } from "../packages/domain/src/stocktake.ts";
import { createStocktakeHttpPlugin } from "../apps/api/src/stocktake-http.ts";
import { PostgresInventoryLedgerQueryReader } from "../adapters/postgres/src/inventory-ledger-query-reader.ts";
import { createInventoryLedgerQueryService } from "../packages/application/src/inventory-ledger-query-service.ts";
import { checkedLedgerPage } from "../apps/web/src/inventory/ledger-http-reader.ts";
import type { StocktakeStorePort } from "../packages/application/src/stocktake-ports.ts";
import { actor as salesActor, ids as sids, sid as ssid } from "./support/synthetic-fixtures.ts";

test("stocktake domain computes exact variance, rejects duplicate SKU and negative counted quantity", () => {
  const res = computeStocktakeLines([
    { skuId: ssid("sku", 1), bookQuantity: "10", countedQuantity: "12" },
    { skuId: ssid("sku", 2), bookQuantity: "5", countedQuantity: "2" },
    { skuId: ssid("sku", 3), bookQuantity: "-3", countedQuantity: "0" },
  ]);
  assert.equal(res.totalBookQuantity, 12n);
  assert.equal(res.totalCountedQuantity, 14n);
  assert.equal(res.totalVarianceQuantity, 2n);
  assert.equal(res.lines[0]!.varianceQuantity, 2n);
  assert.equal(res.lines[1]!.varianceQuantity, -3n);
  assert.equal(res.lines[2]!.varianceQuantity, 3n);
  assert.throws(() => computeStocktakeLines([{ skuId: ssid("sku", 1), bookQuantity: "5", countedQuantity: "-1" }]), { code: "INVALID_QUANTITY" });
  assert.throws(() => computeStocktakeLines([
    { skuId: ssid("sku", 1), bookQuantity: "5", countedQuantity: "5" },
    { skuId: ssid("sku", 1), bookQuantity: "5", countedQuantity: "6" },
  ]), { code: "DUPLICATE_SKU" });
});

test("stocktake HTTP enforces ADMIN/WAREHOUSE RBAC, blocks SALESPERSON with 403, and requires bookQuantity/bookStocktakeSeq on SAVE", async t => {
  let role: "ADMIN" | "WAREHOUSE" | "SALESPERSON" = "SALESPERSON";
  let savedCalls = 0;
  const store: StocktakeStorePort = {
    readReferences: async () => ({ warehouses: [], staff: [] }),
    readProducts: async () => ({ page: 1, pageSize: 20, total: 0, items: [] }),
    readList: async () => ({ page: 1, pageSize: 50, total: 0, items: [] }),
    readDetail: async () => { throw new Error("unused"); },
    readBookStock: async () => [],
    scanBarcode: async () => ({ state: "NOT_FOUND", barcode: "X" }),
    executeCommand: async () => { savedCalls++; return { operationId: ssid("operation", 1), stocktakeId: ssid("stocktake", 1), number: "PD-2026-12-0001", version: 1, status: "DRAFT", ledgerEntryIds: [] }; },
  };
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  app.register(createStocktakeHttpPlugin({ authenticate: async () => ({ accountId: salesActor.accountId, hallId: sids.hall, role }), store }));

  const forbidden = await app.inject({ method: "POST", url: "/stocktakes/references/query" });
  assert.equal(forbidden.statusCode, 403);

  role = "WAREHOUSE";
  const okRefs = await app.inject({ method: "POST", url: "/stocktakes/references/query" });
  assert.equal(okRefs.statusCode, 200);

  const missingSeq = await app.inject({
    method: "POST", url: "/stocktakes/commands",
    payload: { requestKey: "k1", action: "SAVE", expectedVersion: null, draft: { warehouseId: sids.warehouse, businessDate: "2026-12-07", lines: [{ skuId: sids.sku, bookQuantity: "10", countedQuantity: "9" }] } },
  });
  assert.equal(missingSeq.statusCode, 400);

  const numericCount = await app.inject({
    method: "POST", url: "/stocktakes/commands",
    payload: { requestKey: "k1b", action: "SAVE", expectedVersion: null, draft: { warehouseId: sids.warehouse, businessDate: "2026-12-07", lines: [{ skuId: sids.sku, bookQuantity: "10", bookStocktakeSeq: 0, countedQuantity: 9 }] } },
  });
  assert.equal(numericCount.statusCode, 400);

  const badFilter = await app.inject({ method: "POST", url: "/stocktakes/query", payload: { warehouseId: "bad-id" } });
  assert.equal(badFilter.statusCode, 400);
  const badDate = await app.inject({ method: "POST", url: "/stocktakes/query", payload: { dateFrom: "2026-99-99" } });
  assert.equal(badDate.statusCode, 400);
  const hugePage = await app.inject({ method: "POST", url: "/stocktakes/query", payload: { page: 1e20 } });
  assert.equal(hugePage.statusCode, 400);
  const hugeProdPage = await app.inject({ method: "POST", url: "/stocktakes/products/query", payload: { warehouseId: sids.warehouse, page: 1e20 } });
  assert.equal(hugeProdPage.statusCode, 400);

  const nulNote = await app.inject({
    method: "POST", url: "/stocktakes/commands",
    payload: { requestKey: "k1c", action: "SAVE", expectedVersion: null, draft: { warehouseId: sids.warehouse, businessDate: "2026-12-07", notes: "bad\u0000note", lines: [{ skuId: sids.sku, bookQuantity: "10", bookStocktakeSeq: 0, countedQuantity: "9" }] } },
  });
  assert.equal(nulNote.statusCode, 400);
  const nulLineNote = await app.inject({
    method: "POST", url: "/stocktakes/commands",
    payload: { requestKey: "k1d", action: "SAVE", expectedVersion: null, draft: { warehouseId: sids.warehouse, businessDate: "2026-12-07", lines: [{ skuId: sids.sku, bookQuantity: "10", bookStocktakeSeq: 0, countedQuantity: "9", notes: "line\u0000" }] } },
  });
  assert.equal(nulLineNote.statusCode, 400);

  const zeroYearDate = await app.inject({ method: "POST", url: "/stocktakes/query", payload: { dateFrom: "0000-01-01" } });
  assert.equal(zeroYearDate.statusCode, 400);
  const createWithVersion = await app.inject({
    method: "POST", url: "/stocktakes/commands",
    payload: { requestKey: "k1e", action: "SAVE", expectedVersion: 1, draft: { warehouseId: sids.warehouse, businessDate: "2026-12-07", lines: [{ skuId: sids.sku, bookQuantity: "10", bookStocktakeSeq: 0, countedQuantity: "9" }] } },
  });
  assert.equal(createWithVersion.statusCode, 409);

  const badSkuObj = await app.inject({ method: "POST", url: "/stocktakes/book-stock/query", payload: { warehouseId: sids.warehouse, skuIds: [{ toString: 0 }] } });
  assert.equal(badSkuObj.statusCode, 400);
  const badWhObj = await app.inject({
    method: "POST", url: "/stocktakes/commands",
    payload: { requestKey: "k1f", action: "SAVE", expectedVersion: null, draft: { warehouseId: { toString: 0 }, businessDate: "2026-12-07", lines: [{ skuId: sids.sku, bookQuantity: "10", bookStocktakeSeq: 0, countedQuantity: "9" }] } },
  });
  assert.equal(badWhObj.statusCode, 400);
  const badDateObj = await app.inject({
    method: "POST", url: "/stocktakes/commands",
    payload: { requestKey: "k1g", action: "SAVE", expectedVersion: null, draft: { warehouseId: sids.warehouse, businessDate: { toString: 0 }, lines: [{ skuId: sids.sku, bookQuantity: "10", bookStocktakeSeq: 0, countedQuantity: "9" }] } },
  });
  assert.equal(badDateObj.statusCode, 400);

  const validSave = await app.inject({
    method: "POST", url: "/stocktakes/commands",
    payload: { requestKey: "k2", action: "SAVE", expectedVersion: null, draft: { warehouseId: sids.warehouse, businessDate: "2026-12-07", lines: [{ skuId: sids.sku, bookQuantity: "10", bookStocktakeSeq: 0, countedQuantity: "9" }] } },
  });
  assert.equal(validSave.statusCode, 200);
  assert.equal(savedCalls, 1);

  const readOnlyApp = Fastify({ logger: false });
  t.after(() => readOnlyApp.close());
  readOnlyApp.register(createStocktakeHttpPlugin({ authenticate: async () => ({ accountId: salesActor.accountId, hallId: sids.hall, role: "ADMIN" }), store, enableCommands: false }));
  const disabledCmd = await readOnlyApp.inject({ method: "POST", url: "/stocktakes/commands", payload: {} });
  assert.equal(disabledCmd.statusCode, 404);
});

test("inventory ledger masks STOCKTAKE for SALESPERSON while preserving STOCKTAKE for ADMIN/WAREHOUSE across halls", async () => {
  const otherHall = ssid("hall", 902), otherWh = ssid("warehouse", 903), ownWh = sids.warehouse;
  const skuId = ssid("sku", 904), productId = ssid("product", 901), batchId = ssid("operation", 905);
  const makeRow = (whId: string, num: string, opName: string) => ({
    id: ssid("ledger", 906), operation_id: ssid("operation", 907), event_kind: "APPROVE",
    warehouse_id: whId, sku_id: skuId, quantity_delta: "2", quantity_before: "10", quantity_after: "12",
    source_sales_line_id: null, source_sales_id: null, source_transfer_line_id: null, source_transfer_id: null,
    source_purchase_line_id: null, source_purchase_id: null,
    source_stocktake_line_id: ssid("stocktakeLine", 908), source_stocktake_id: ssid("stocktake", 909),
    source_import_batch_id: null, endpoint: "STOCKTAKE_WAREHOUSE",
    source_history_revision_id: null, source_history_sales_line_id: null, source_history_transfer_line_id: null,
    history_revision_id: null, history_document_kind: null, history_revision_operation_id: null, history_revision_version: null,
    history_revision_sales_id: null, history_revision_transfer_id: null, history_sales_id: null, history_sales_batch_id: null,
    history_sales_hall_id: null, history_transfer_id: null, history_transfer_batch_id: null,
    source_document_version: 2, reverses_entry_id: null, baseline_anchor_operation_id: null,
    business_date: "2026-12-07", posted_at: "2026-12-07T02:00:00.000000Z",
    display_date: "2026-12-07", display_business_type: "STOCKTAKE_IN", display_source_number: num,
    display_operator_account_id: ssid("account", 910), display_operator_name: opName,
  });
  const makePool = (whId: string, hallId: string, name: string, row: Record<string, unknown>, sqls: string[]) => ({
    async connect() {
      return {
        async query(sql: string) {
          sqls.push(sql);
          if (/^BEGIN|^COMMIT|^ROLLBACK/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes("inventory-ledger:warehouse")) return { rows: [{ id: whId, hall_id: hallId, name }], rowCount: 1 };
          if (sql.includes("inventory-ledger:sku")) return { rows: [{ id: skuId, sku_code: "SKU-1", product_id: productId, product_code: "P1", product_name: "夹克", color_id: ssid("color", 1), color_name: "黑", fit_id: ssid("fit", 1), fit_code: "A", fit_name: "修身", size_group_id: ssid("sizeGroup", 1), size_group_name: "标准", size_id: ssid("size", 1), size_code: "S", size_name: "S", size_member: true }], rowCount: 1 };
          if (sql.includes("inventory-ledger:publication")) return { rows: [{ id: batchId, completed: true, final_approval: true, warehouse_published: true, sku_published: true, checkpoint: { sequence: 1, cursor: 1, counts: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 }, expected: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 } } }], rowCount: 1 };
          if (sql.includes("integrity_guards_present")) return { rows: [{ integrity_guards_present: true }], rowCount: 1 };
          if (sql.includes("inventory-ledger:filtered-count")) return { rows: [{ total: "1" }], rowCount: 1 };
          if (sql.includes("inventory-ledger:numbered-entries") || sql.includes("inventory-ledger:entries")) return { rows: [row], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  });
  const params = (warehouseId: typeof ownWh) => ({ warehouseId, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: "" } });

  // Cross-hall WAREHOUSE/ADMIN sees STOCKTAKE unmasked
  const ownSqls: string[] = [];
  const ownSvc = createInventoryLedgerQueryService({
    authorization: { async authorize() { return { hallIds: [otherHall], warehouses: [{ id: otherWh, hallId: otherHall, label: "B厅仓" }] }; } },
    reader: new PostgresInventoryLedgerQueryReader(makePool(otherWh, otherHall, "B厅仓", makeRow(otherWh, "PD-2026-12-0002", "B厅仓管"), ownSqls)),
  });
  const ownPage = await ownSvc.readLedger({ accountId: salesActor.accountId, hallId: sids.hall }, params(otherWh), new AbortController().signal);
  assert.equal(ownPage.data.entries[0]!.display?.sourceNumber, "PD-2026-12-0002");
  assert.equal(ownPage.data.entries[0]!.display?.operator.name, "B厅仓管");
  assert.ok(ownSqls.find(s => s.includes("inventory-ledger:numbered-entries"))!.includes("kh.number"));
  checkedLedgerPage(JSON.parse(JSON.stringify(ownPage.data)), params(otherWh));

  // SALESPERSON on own hall also has STOCKTAKE masked
  const spSqls: string[] = [];
  const spSvc = createInventoryLedgerQueryService({
    authorization: { async authorize() { return { hallIds: [sids.hall], warehouses: [{ id: ownWh, hallId: sids.hall, label: "A厅仓" }], hideSupplier: true as const }; } },
    reader: new PostgresInventoryLedgerQueryReader(makePool(ownWh, sids.hall, "A厅仓", makeRow(ownWh, "PD-2026-12-0001", "A厅仓管"), spSqls)),
  });
  const spPage = await spSvc.readLedger({ accountId: salesActor.accountId, hallId: sids.hall }, params(ownWh), new AbortController().signal);
  assert.deepEqual(spPage.data.entries[0]!.source, { kind: "STOCKTAKE", stocktakeId: null, stocktakeLineId: null, endpoint: "STOCKTAKE_WAREHOUSE" });
  assert.equal(spPage.data.entries[0]!.display?.sourceNumber, null);
  assert.equal(spPage.data.entries[0]!.display?.operator.name, null);
  assert.ok(!spSqls.find(s => s.includes("inventory-ledger:numbered-entries"))!.includes("kh.number"));
  checkedLedgerPage(JSON.parse(JSON.stringify(spPage.data)), params(ownWh));
});
