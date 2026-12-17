import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import Fastify from "fastify";
import JSZip from "jszip";
import { PostgresFinanceQueryReader } from "../adapters/postgres/src/finance-query-reader.ts";
import { PostgresFinanceStore } from "../adapters/postgres/src/finance-store.ts";
import { PostgresInventoryLedgerQueryReader } from "../adapters/postgres/src/inventory-ledger-query-reader.ts";
import { PostgresOrdinaryDocumentListReader } from "../adapters/postgres/src/ordinary-document-list-reader.ts";
import type { PgPool } from "../adapters/postgres/src/pg-transactions.ts";
import { PostgresPurchaseQueryReader } from "../adapters/postgres/src/purchase-query-reader.ts";
import { PostgresReplenishmentStore } from "../adapters/postgres/src/replenishment-store.ts";
import {
  createSourceConfirmedApplicationReadAuthorization,
  createSourceConfirmedPostgresReadAuthorization,
} from "../adapters/postgres/src/source-confirmed-read-authorization.ts";
import { createReplenishmentHttpPlugin } from "../apps/api/src/replenishment-http.ts";
import { createStocktakeHttpPlugin } from "../apps/api/src/stocktake-http.ts";
import { createOriginalWorkbook, sanitizeWorksheetTitle } from "../apps/web/src/workbook/xlsx-workbook.ts";
import { resolveInventorySourceRoute } from "../apps/web/src/documents/inventory-source-navigation.ts";
import { ReadContext } from "../apps/web/src/loading/read-scope.ts";
import {
  canViewConfidentialProductPrices,
  canViewProductSupplier,
  canViewProductYear,
} from "../apps/web/src/products/product-supplier-visibility.ts";
import { createInventoryLedgerQueryService } from "../packages/application/src/inventory-ledger-query-service.ts";
import type { ReplenishmentStorePort } from "../packages/application/src/replenishment-contracts.ts";
import type { StocktakeStorePort } from "../packages/application/src/stocktake-ports.ts";
import { entityId } from "../packages/domain/src/values.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("P0-01: finance in-place edit & party reassignment acquire deterministic per-customer credit advisory locks", async () => {
  const migrationSql = fs.readFileSync(
    path.join(ROOT, "adapters/postgres/migrations/0015_audit_security_and_accounting_fixes.sql"),
    "utf8",
  );
  assert.match(migrationSql, /OLD\.total_amount IS DISTINCT FROM NEW\.total_amount/);
  assert.match(migrationSql, /OLD\.party_id IS DISTINCT FROM NEW\.party_id/);
  assert.match(migrationSql, /ORDER BY cid ASC/);

  const custB = uid(202);
  const custA = uid(101);
  const lockCalls: string[] = [];
  const pool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string, values: unknown[] = []) {
          if (sql.includes("pg_advisory_xact_lock")) {
            lockCalls.push(String(values[0]));
            return { rows: [] };
          }
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: uid(99), staff_id: uid(98), login_enabled: true, staff_name: "财务", role: "FINANCE", roles: ["FINANCE"], employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.finance_operation")) return { rows: [] };
          if (sql.includes("FROM naijue_erp.customer")) return { rows: [{ id: custA, enabled: true }] };
          if (sql.includes("FROM naijue_erp.payment_account")) return { rows: [{ id: uid(301), enabled: true, payment_method_id: null }] };
          if (sql.includes("FROM naijue_erp.finance_document WHERE id =")) {
            return {
              rows: [{
                id: uid(501),
                number: "SK-2026-12-0009",
                doc_kind: "RECEIPT",
                business_date: "2026-12-08",
                status: "APPROVED",
                party_kind: "CUSTOMER",
                party_id: custB,
                total_amount: "1000.00",
                discount_amount: "0.00",
                version: 1,
              }],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const store = new PostgresFinanceStore(pool);
  await store.executeDocumentCommand(
    { accountId: entityId("account", uid(99)), hallId: null },
    {
      action: "SAVE_AND_APPROVE",
      requestKey: "rk-p0-01",
      id: uid(501),
      expectedVersion: 1,
      values: {
        docKind: "RECEIPT",
        businessDate: "2026-12-08",
        partyKind: "CUSTOMER",
        partyId: custA,
        adjustDirection: null,
        scopeKind: null,
        hallId: null,
        fromAccountId: null,
        toAccountId: null,
        totalAmount: "500.00",
        discountAmount: "0.00",
        note: "改客户并改金额",
        lines: [],
        settlements: [{ paymentAccountId: uid(301), paymentMethodId: null, amount: "500.00" }],
      },
    },
    "2026-12-08T10:00:00.000Z",
  );

  const creditLocks = lockCalls.filter(k => k.startsWith("naijue:customer-credit:"));
  assert.deepEqual(creditLocks, [
    `naijue:customer-credit:${custA}`,
    `naijue:customer-credit:${custB}`,
  ]);
});

test("P0-02: confidential product prices, supplier, year & stocktake are white-listed strictly to ADMIN | WAREHOUSE", async () => {
  const actorId = entityId("account", uid(11));
  const hallA = entityId("hall", uid(12));
  const hallB = entityId("hall", uid(13));
  const whA = entityId("warehouse", uid(14));
  const whB = entityId("warehouse", uid(15));
  const prodId = entityId("product", uid(16));
  const skuId = entityId("sku", uid(17));

  let currentIdentityRow: Record<string, unknown> = {
    account_id: actorId,
    staff_id: uid(18),
    login_enabled: true,
    role: "FINANCE",
    roles: ["FINANCE", "SALESPERSON"],
    employment_status: "在职",
    hall_id: hallA,
    native_hall_id: hallA,
    hall_enabled: true,
  };

  const authPool = {
    async connect() {
      return {
        async query(sql: string) {
          if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes(":identity */")) return { rows: [currentIdentityRow], rowCount: 1 };
          if (sql.includes("read-authorization:warehouses")) {
            return {
              rows: [
                { id: whA, hall_id: hallA, name: "A厅仓", native_hall_id: hallA },
                { id: whB, hall_id: hallB, name: "B厅仓", native_hall_id: hallB },
              ],
              rowCount: 2,
            };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };

  const baseAuth = createSourceConfirmedPostgresReadAuthorization(authPool);
  const appAuth = createSourceConfirmedApplicationReadAuthorization(authPool);
  const signal = new AbortController().signal;
  const finSalesActor = { accountId: actorId, hallId: hallA };

  // Multi-role ["FINANCE", "SALESPERSON"] must mask confidential prices, supplier, year, and block store settings
  const priceGrant = await appAuth.productDetails.authorize(finSalesActor, { kind: "prices", parameters: { productId: prodId } }, signal);
  assert.equal(priceGrant.hideConfidentialPrices, true);

  const pmGrant = await appAuth.productManagement.authorize(finSalesActor, { kind: "list", parameters: {} as never }, signal);
  assert.equal(pmGrant.hideSupplier, true);
  assert.equal(pmGrant.hideYear, true);

  const basicsGrant = await baseAuth.products.authorize(finSalesActor, { kind: "basics", parameters: { productId: prodId } }, signal);
  assert.equal(basicsGrant.hideSupplier, true);
  assert.equal(basicsGrant.hideYear, true);

  await assert.rejects(
    () => appAuth.settings.authorize(finSalesActor, { kind: "stores", operation: "list", parameters: {} as never }, signal),
    { code: "FORBIDDEN" },
  );

  // Pure FINANCE (hallId: null) also hides supplier/stocktake/confidential prices while reading cross-hall SALES in ledger
  currentIdentityRow = {
    account_id: actorId,
    staff_id: uid(18),
    login_enabled: true,
    role: "FINANCE",
    roles: ["FINANCE"],
    employment_status: "在职",
    hall_id: null,
    native_hall_id: null,
    hall_enabled: null,
  };
  const pureFinActor = { accountId: actorId, hallId: null };
  const finPriceGrant = await appAuth.productDetails.authorize(pureFinActor, { kind: "prices", parameters: { productId: prodId } }, signal);
  assert.equal(finPriceGrant.hideConfidentialPrices, true);

  const invScope = await baseAuth.inventory.authorize(pureFinActor, {
    kind: "inventory",
    parameters: { page: 1, pageSize: 100, filter: { productIds: [], categoryIds: [], warehouseIds: [], supplierIds: [], fitIds: [], seasonIds: [] } },
  }, signal);
  assert.equal(invScope.hideSupplier, true);
  assert.equal(invScope.allowCrossHallSales, true);

  const batchId = uid(600);
  const stocktakeEntry = {
    id: uid(601), operation_id: uid(602), event_kind: "APPROVE", warehouse_id: whB, sku_id: skuId,
    quantity_delta: "3", quantity_before: "5", quantity_after: "8",
    source_sales_line_id: null, source_sales_id: null, source_sales_hall_id: null,
    source_transfer_line_id: null, source_transfer_id: null,
    source_purchase_line_id: null, source_purchase_id: null,
    source_stocktake_line_id: uid(603), source_stocktake_id: uid(604),
    source_import_batch_id: null, endpoint: "STOCKTAKE_WAREHOUSE",
    source_history_revision_id: null, source_history_sales_line_id: null, source_history_transfer_line_id: null,
    history_revision_id: null, history_document_kind: null, history_revision_operation_id: null, history_revision_version: null,
    history_revision_sales_id: null, history_revision_transfer_id: null, history_sales_id: null, history_sales_batch_id: null,
    history_sales_hall_id: null, history_transfer_id: null, history_transfer_batch_id: null,
    source_document_version: 1, reverses_entry_id: null, baseline_anchor_operation_id: null,
    business_date: "2026-12-08", posted_at: "2026-12-08T02:00:00.000000Z",
    display_date: "2026-12-08", display_business_type: "STOCKTAKE_IN", display_source_number: null,
    display_operator_account_id: uid(605), display_operator_name: "盘点员",
  };
  const salesEntry = {
    ...stocktakeEntry,
    id: uid(606), posted_at: "2026-12-08T01:00:00.000000Z",
    source_stocktake_line_id: null, source_stocktake_id: null,
    source_sales_line_id: uid(607), source_sales_id: uid(608), source_sales_hall_id: hallB,
    endpoint: "SALES_WAREHOUSE", display_business_type: "SALE", display_source_number: "XS-202612-0001",
  };

  const ledgerPool = {
    async connect() {
      return {
        async query(sql: string) {
          if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [], rowCount: 0 };
          if (sql.includes("inventory-ledger:warehouse")) return { rows: [{ id: whB, hall_id: hallB, name: "B厅仓" }], rowCount: 1 };
          if (sql.includes("inventory-ledger:sku")) return { rows: [{ id: skuId, sku_code: "S1", product_id: prodId, product_code: "P1", product_name: "西服", color_id: uid(21), color_name: "黑", fit_id: uid(22), fit_code: "A", fit_name: "A版", size_group_id: uid(23), size_group_name: "标准", size_id: uid(24), size_code: "M", size_name: "M", size_member: true }], rowCount: 1 };
          if (sql.includes("inventory-ledger:publication")) return { rows: [{ id: batchId, completed: true, final_approval: true, warehouse_published: true, sku_published: true, checkpoint: { sequence: 1, cursor: 1, counts: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 }, expected: { WAREHOUSE: 0, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 } } }], rowCount: 1 };
          if (sql.includes("integrity_guards_present")) return { rows: [{ integrity_guards_present: true }], rowCount: 1 };
          if (sql.includes("inventory-ledger:filtered-count")) return { rows: [{ total: "2" }], rowCount: 1 };
          if (sql.includes("inventory-ledger:numbered-entries")) return { rows: [stocktakeEntry, salesEntry], rowCount: 2 };
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };

  const ledgerSvc = createInventoryLedgerQueryService({
    authorization: baseAuth.inventory,
    reader: new PostgresInventoryLedgerQueryReader(ledgerPool),
  });
  const ledgerSnap = await ledgerSvc.readLedger(
    pureFinActor,
    { warehouseId: whB, skuId, pageSize: 20, after: null, page: 1, filter: { dateFrom: null, dateTo: null, businessType: null, source: "" } },
    signal,
  );
  assert.deepEqual(ledgerSnap.data.entries[0]!.source, { kind: "STOCKTAKE", stocktakeId: null, stocktakeLineId: null, endpoint: "STOCKTAKE_WAREHOUSE" });
  assert.equal(ledgerSnap.data.entries[1]!.source.kind, "SALES");
  if (ledgerSnap.data.entries[1]!.source.kind === "SALES") {
    assert.equal(ledgerSnap.data.entries[1]!.source.salesId, uid(608));
  }
  assert.equal(ledgerSnap.data.entries[1]!.display?.sourceNumber, "XS-202612-0001");

  // Frontend visibility helpers
  assert.equal(canViewProductSupplier({ role: "FINANCE", roles: ["FINANCE"] }), false);
  assert.equal(canViewProductYear({ role: "FINANCE", roles: ["FINANCE", "SALESPERSON"] }), false);
  assert.equal(canViewConfidentialProductPrices({ role: "SALESPERSON", roles: ["SALESPERSON"] }), false);
  assert.equal(canViewConfidentialProductPrices({ role: "WAREHOUSE", roles: ["WAREHOUSE", "FINANCE"] }), true);
  assert.equal(canViewProductSupplier({ role: "ADMIN", roles: ["ADMIN"] }), true);
});

test("P0-03: sales, transfer, and purchase list totals include DRAFT+APPROVED in default view and always exclude VOID", async () => {
  const actor = { accountId: entityId("account", uid(1)), hallId: entityId("hall", uid(2)), role: "ADMIN" as const };
  const capturedTotalsSql: string[] = [];
  const client = {
    async query(sql: string) {
      if (sql.includes("ordinary-document:totals")) {
        capturedTotalsSql.push(sql);
        if (sql.includes("totals:transfers")) return { rows: [{ exact_total: "0", total_quantity: "0" }], rowCount: 1 };
        return { rows: [{ exact_total: "0", quantity: "0", incoming_quantity: "0", outgoing_quantity: "0", gross_amount: "0.00", order_discount: "0.00", net_due: "0.00" }], rowCount: 1 };
      }
      if (sql.includes("read-authorization:identity")) {
        return { rows: [{ account_id: actor.accountId, staff_id: uid(3), login_enabled: true, role: "ADMIN", roles: ["ADMIN"], employment_status: "在职", hall_id: actor.hallId, native_hall_id: actor.hallId, hall_enabled: true }], rowCount: 1 };
      }
      if (sql.includes("ordinary-document:revision")) {
        return { rows: [{ read_snapshot: "100:110:", database_started_at: "2026-01-01T00:00:00Z", business_ready: true, database_identity: "local:5432:1:erp" }], rowCount: 1 };
      }
      if (sql.includes("ordinary-document:initial-page")) return { rows: [{ id: null, exact_total: "0", list_order_created_at: null }], rowCount: 1 };
      if (sql.includes("ordinary-document:count")) return { rows: [{ exact_total: "0" }], rowCount: 1 };
      if (sql.includes("ordinary-document:page")) return { rows: [], rowCount: 0 };
      if (sql.includes("ordinary-document:maintained-installed")) return { rows: [{ installed: false }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const ordinaryReader = new PostgresOrdinaryDocumentListReader(
    { async connect() { return client; } },
    { profile: "source-confirmed-unified-native-v1", runtime27: { profile: "EXACT27", contract: "UNIFIED_ORDINARY_RUNTIME27_V1", async assertReady() {} } },
  );
  const baseSalesFilter = { startDate: null, endDate: null, statuses: [] as readonly ("DRAFT" | "APPROVED" | "VOID")[], businessTypes: [], hallIds: [], salespersonIds: [], customerIds: [], warehouseIds: [], number: null };
  const signal = new AbortController().signal;

  const p1 = await ordinaryReader.readSalesList({ actor, scope: { kind: "all" }, parameters: { filter: baseSalesFilter, page: 1, pageSize: 20 }, signal });
  await ordinaryReader.readSalesTotals({ actor, scope: { kind: "all" }, parameters: { filter: baseSalesFilter, expectedRevision: p1.readRevision }, signal });
  assert.match(capturedTotalsSql.at(-1)!, /effective AS \(SELECT h\.id,h\.gross_amount,h\.order_discount,h\.net_due FROM matched h WHERE h\.status IN \('DRAFT','APPROVED'\)\)/);

  const draftFilter = { ...baseSalesFilter, statuses: ["DRAFT"] as const };
  const p2 = await ordinaryReader.readSalesList({ actor, scope: { kind: "all" }, parameters: { filter: draftFilter, page: 1, pageSize: 20 }, signal });
  await ordinaryReader.readSalesTotals({ actor, scope: { kind: "all" }, parameters: { filter: draftFilter, expectedRevision: p2.readRevision }, signal });
  assert.match(capturedTotalsSql.at(-1)!, /WHERE h\.status='DRAFT'/);

  const approvedFilter = { ...baseSalesFilter, statuses: ["APPROVED"] as const };
  const p2b = await ordinaryReader.readSalesList({ actor, scope: { kind: "all" }, parameters: { filter: approvedFilter, page: 1, pageSize: 20 }, signal });
  await ordinaryReader.readSalesTotals({ actor, scope: { kind: "all" }, parameters: { filter: approvedFilter, expectedRevision: p2b.readRevision }, signal });
  assert.match(capturedTotalsSql.at(-1)!, /WHERE h\.status='APPROVED'/);

  const voidTransferFilter = { startDate: null, endDate: null, statuses: ["VOID"] as const, fromWarehouseIds: [], toWarehouseIds: [], number: null };
  const p3 = await ordinaryReader.readTransferList({ actor, scope: { kind: "all" }, parameters: { filter: voidTransferFilter, page: 1, pageSize: 20 }, signal });
  await ordinaryReader.readTransferTotals({ actor, scope: { kind: "all" }, parameters: { filter: voidTransferFilter, expectedRevision: p3.readRevision }, signal });
  assert.match(capturedTotalsSql.at(-1)!, /effective AS \(SELECT h\.id FROM matched h WHERE FALSE\)/);

  // Purchase totals reader
  const purchaseSqls: string[] = [];
  const purchaseReader = new PostgresPurchaseQueryReader({
    async connect() {
      return {
        async query(sql: string) {
          purchaseSqls.push(sql);
          if (sql.includes("WITH matched AS")) {
            return { rows: [{ doc_count: "3", total_amount: "1200.00", in_qty: "10", ret_qty: "0", net_qty: "10" }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  });
  const basePurchaseFilter = { startDate: null, endDate: null, businessTypes: [], statuses: [], supplierIds: [], warehouseIds: [], responsibleStaffId: null, keyword: null };
  await purchaseReader.readTotals({ actor, parameters: { filter: basePurchaseFilter }, signal });
  assert.match(purchaseSqls.find(s => s.includes("WITH matched AS"))!, /WHERE status IN \('DRAFT', 'APPROVED'\)/);
  purchaseSqls.length = 0;
  await purchaseReader.readTotals({ actor, parameters: { filter: { ...basePurchaseFilter, statuses: ["VOID"] } }, signal });
  assert.match(purchaseSqls.find(s => s.includes("WITH matched AS"))!, /WHERE FALSE/);
});

test("P0-04: profit report uses LEFT JOIN for null-SKU historical sales lines and computes filtered store cost coverage", async () => {
  const executedSqls: string[] = [];
  const hallA = uid(71);
  const hallB = uid(72);
  const mockPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          executedSqls.push(sql);
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: uid(99), staff_id: uid(98), login_enabled: true, staff_name: "财务", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.hall")) {
            return { rows: [{ id: hallA, name: "大西洋银泰", enabled: true }, { id: hallB, name: "温岭银泰", enabled: true }] };
          }
          if (sql.includes("FROM naijue_erp.sales_header h")) {
            return { rows: [{ hall_id: hallA, net_sales: "1000.00", sales_count: 2 }, { hall_id: hallB, net_sales: "2000.00", sales_count: 4 }] };
          }
          if (sql.includes("FROM naijue_erp.sales_line sl")) {
            return {
              rows: [
                { hall_id: hallA, ref_cost: "400.00", total_lines: 4, priced_lines: 3, missing_lines: 1 },
                { hall_id: hallB, ref_cost: "900.00", total_lines: 10, priced_lines: 10, missing_lines: 0 },
              ],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const reader = new PostgresFinanceQueryReader(mockPool);
  const report = await reader.queryProfitReport(
    { accountId: entityId("account", uid(99)), hallId: null },
    { dateFrom: "2026-12-01", dateTo: "2026-12-31", search: "大西洋", drillUnitKey: null },
    new AbortController().signal,
  );
  const costSql = executedSqls.find(s => s.includes("FROM naijue_erp.sales_line sl"))!;
  assert.match(costSql, /LEFT JOIN naijue_erp\.sku sk ON sk\.id = sl\.sku_id/);
  assert.match(costSql, /LEFT JOIN naijue_erp\.product p ON p\.id = sk\.product_id/);
  assert.doesNotMatch(costSql, /is_gift\s+IS\s+NOT\s+TRUE/i);
  assert.equal(report.rows.length, 1);
  assert.equal(report.summary.totalSalesLines, 4);
  assert.equal(report.summary.pricedSalesLines, 3);
});

test("P1-01: finance store enforces enabled & is_leaf on new references, allows retained historical references, and flips parent is_leaf", async () => {
  let accountEnabled = false;
  let catIsLeaf = true;
  let parentHasPostings = false;
  const sqlLog: string[] = [];

  const pool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string) {
          sqlLog.push(sql);
          if (sql.includes("FROM naijue_erp.user_account")) {
            return { rows: [{ account_id: uid(99), staff_id: uid(98), login_enabled: true, staff_name: "财务", role: "FINANCE", employment_status: "在职", hall_id: null, hall_enabled: null }] };
          }
          if (sql.includes("FROM naijue_erp.finance_operation")) return { rows: [] };
          if (sql.includes("FROM naijue_erp.hall")) return { rows: [{ id: uid(31), enabled: true }] };
          if (sql.includes("FROM naijue_erp.payment_account")) return { rows: [{ id: uid(21), enabled: accountEnabled, payment_method_id: null }] };
          if (sql.includes("SELECT id, kind, enabled, is_leaf FROM naijue_erp.finance_category")) {
            return { rows: [{ id: uid(41), kind: "EXPENSE", enabled: true, is_leaf: catIsLeaf }] };
          }
          if (sql.includes("FROM naijue_erp.finance_document WHERE id =")) {
            return { rows: [{ id: uid(51), number: "ZC-2026-12-0001", doc_kind: "EXPENSE", status: "APPROVED", hall_id: uid(31), version: 1 }] };
          }
          if (sql.includes("FROM naijue_erp.finance_document_line WHERE document_id")) {
            return { rows: [{ line_no: 1, category_id: uid(41), amount: "100.00", purpose: null }] };
          }
          if (sql.includes("FROM naijue_erp.finance_document_settlement WHERE document_id")) {
            return { rows: [{ line_no: 1, payment_account_id: uid(21), payment_method_id: null, amount: "100.00" }] };
          }
          if (sql.includes("WHERE kind = $1 AND code = $2")) return { rows: [] };
          if (sql.includes("SELECT id, kind, is_leaf FROM naijue_erp.finance_category")) {
            return { rows: [{ id: uid(41), kind: "EXPENSE", is_leaf: true }] };
          }
          if (sql.includes("FROM naijue_erp.finance_document_line l JOIN naijue_erp.finance_document d")) {
            return { rows: parentHasPostings ? [{ "?column?": 1 }] : [] };
          }
          return { rows: [{ seq: "1" }] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const store = new PostgresFinanceStore(pool);
  const actor = { accountId: entityId("account", uid(99)), hallId: null };
  const draftValues = {
    docKind: "EXPENSE" as const,
    businessDate: "2026-12-08",
    partyKind: null,
    partyId: null,
    adjustDirection: null,
    scopeKind: "HALL" as const,
    hallId: uid(31),
    fromAccountId: null,
    toAccountId: null,
    totalAmount: "100.00",
    discountAmount: "0.00",
    note: null,
    lines: [{ categoryId: uid(41), amount: "100.00", purpose: null }],
    settlements: [{ paymentAccountId: uid(21), paymentMethodId: null, amount: "100.00" }],
  };

  // New document rejects disabled payment account
  await assert.rejects(
    () => store.executeDocumentCommand(actor, { action: "SAVE_AND_APPROVE", requestKey: "rk-dis-acc", id: null, expectedVersion: null, values: draftValues }, "2026-12-08T10:00:00Z"),
    /所选资金账户已停用/,
  );

  // Editing an existing document that already referenced uid(21) succeeds
  const edited = await store.executeDocumentCommand(
    actor,
    { action: "SAVE_AND_APPROVE", requestKey: "rk-retain-acc", id: uid(51), expectedVersion: 1, values: draftValues },
    "2026-12-08T10:01:00Z",
  );
  assert.equal(edited.version, 2);

  // Non-leaf category is always rejected
  accountEnabled = true;
  catIsLeaf = false;
  await assert.rejects(
    () => store.executeDocumentCommand(actor, { action: "SAVE_AND_APPROVE", requestKey: "rk-nonleaf", id: null, expectedVersion: null, values: draftValues }, "2026-12-08T10:02:00Z"),
    /父级收支项目/,
  );

  // Creating a child category rejects parent that already has postings, and flips parent is_leaf=false when clean
  parentHasPostings = true;
  await assert.rejects(
    () => store.executeCategoryCommand(actor, { action: "CREATE", requestKey: "rk-cat-used", kind: "EXPENSE", code: "E-SUB-1", name: "子项", parentId: uid(41), statGroup: "LOGISTICS_WAREHOUSE", includeInProfit: true, description: null, enabled: true }, "2026-12-08T10:03:00Z"),
    /已有记账明细/,
  );
  parentHasPostings = false;
  sqlLog.length = 0;
  await store.executeCategoryCommand(actor, { action: "CREATE", requestKey: "rk-cat-ok", kind: "EXPENSE", code: "E-SUB-2", name: "子项2", parentId: uid(41), statGroup: "LOGISTICS_WAREHOUSE", includeInProfit: true, description: null, enabled: true }, "2026-12-08T10:04:00Z");
  assert.ok(sqlLog.some(s => s.includes("SET is_leaf = false, version = version + 1")));
});

test("P1-02, P1-03, P1-04, P1-05, P2-03: replenishment validation, IP rate limiter, lease timestamp, active SKU filter & withdrawn replay", async t => {
  // 1. Store-level checks: active SKU eligibility, real claim timestamp, scoped & withdrawn idempotency
  let mockFitEnabled = false;
  let existingIdempotentRow: Record<string, unknown> | null = null;
  const storeSqls: { sql: string; params: readonly unknown[] | undefined }[] = [];
  let nowIso = "2026-12-08T08:00:00.000Z";

  const repPool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string, params?: unknown[]) {
          storeSqls.push({ sql, params });
          if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [] };
          if (sql.includes("FROM naijue_erp.replenishment_config")) {
            return { rows: [{ public_token: "pub-secret-123", print_token: "prt-secret-456", active_source_warehouse_id: uid(10), source_warehouse_name: "多立方总仓", print_window_start: "08:30", print_window_end: "20:30", buffer_minutes: 10, sf_sender_phone_last4: "1881", printer_status: "OFFLINE", printer_heartbeat_at: null }] };
          }
          if (sql.includes("WHERE hall_id=$1::uuid AND source=$2") && sql.includes("client_request_key=$5")) {
            return { rows: existingIdempotentRow ? [existingIdempotentRow] : [] };
          }
          if (sql.includes("FROM naijue_erp.hall h WHERE h.id=$1 AND h.enabled=true")) {
            return { rows: [{ id: uid(20), name: "温岭店", target_warehouse_id: uid(21) }] };
          }
          if (sql.includes("FROM naijue_erp.staff s")) {
            return { rows: [{ id: uid(25) }] };
          }
          if (sql.includes("FROM naijue_erp.sku s JOIN naijue_erp.product p")) {
            return { rows: [{ sku_id: uid(30), product_id: uid(31), fit_id: uid(32), product_code: "NJ01", product_name: "羊毛衫", category_name: "针织", color_name: "黑色", size_name: "L", source_stock: 5 }] };
          }
          if (sql.includes("FROM naijue_erp.fit WHERE id=ANY")) {
            return { rows: mockFitEnabled ? [{ id: uid(32), name: "修身" }] : [] };
          }
          if (sql.includes("UPDATE naijue_erp.replenishment_order SET print_claimed_at=")) {
            return { rows: [{ print_count: 0, printed_at: nowIso, claim_token: "2026-12-08T08:00:00.000Z" }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const repStore = new PostgresReplenishmentStore(repPool, () => nowIso);

  // P1-02: SKU whose fit is disabled is rejected
  await assert.rejects(
    () => repStore.createOrder({ hallId: uid(20), authorName: "营业员", note: "", source: "ERP", clientRequestKey: null, items: [{ skuId: uid(30), quantity: 2 }] }, uid(1)),
    { code: "INVALID_SKU" },
  );

  // P2-03: Withdrawn order idempotency replay throws 409 ORDER_WITHDRAWN instead of 201 dead order
  existingIdempotentRow = { id: uid(88), hall_id: uid(20), source: "ERP", status: "WITHDRAWN", created_by_account_id: uid(1) };
  await assert.rejects(
    () => repStore.createOrder({ hallId: uid(20), authorName: "营业员", note: "", source: "ERP", clientRequestKey: "dup-withdrawn-key", items: [{ skuId: uid(30), quantity: 2 }] }, uid(1)),
    { code: "ORDER_WITHDRAWN", status: 409 },
  );

  // P1-03: Manual print claim writes exact nowIso (NOT +13 minutes) and renews without mutating claim_token
  storeSqls.length = 0;
  const claimRes = await repStore.markPrinted(uid(88), { mode: "claim" });
  assert.equal(claimRes.claimedAt, "2026-12-08T08:00:00.000Z");
  const initialClaimCall = storeSqls.find(c => c.sql.includes("SET print_claimed_at=$2::timestamptz,print_claim_source="))!;
  assert.equal(initialClaimCall.params?.[1], "2026-12-08T08:00:00.000Z");

  nowIso = "2026-12-08T08:00:45.000Z";
  storeSqls.length = 0;
  const renewRes = await repStore.markPrinted(uid(88), { mode: "claim", expectedClaimedAt: "2026-12-08T08:00:00.000Z" });
  assert.equal(renewRes.claimedAt, "2026-12-08T08:00:00.000Z");
  const renewCall = storeSqls.find(c => c.sql.includes("SET print_claimed_at=$2::timestamptz") && c.sql.includes("WHERE id=$1"))!;
  assert.equal(renewCall.params?.[1], "2026-12-08T08:00:45.000Z");
  assert.equal(renewCall.params?.[2], "2026-12-08T08:00:00.000Z");

  // 2. HTTP-level checks: P1-04 strict 400 validation & P1-05 IP-keyed rate limiting
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  app.register(createReplenishmentHttpPlugin({
    authenticate: async () => ({ accountId: entityId("account", uid(1)), hallId: null, role: "WAREHOUSE" }),
    store: repStore as ReplenishmentStorePort,
    now: () => nowIso,
  }));

  for (const [method, url, payload] of [
    ["GET", "/replenishment/detail/not-a-uuid", undefined],
    ["GET", "/replenishment/list?hallId=bad-uuid", undefined],
    ["GET", "/replenishment/list?startDate=2026-02-31", undefined],
    ["GET", "/replenishment/list?startDate=2026-12-10&endDate=2026-12-01", undefined],
    ["GET", "/replenishment/list?page=0", undefined],
    ["GET", "/replenishment/list?pageSize=77", undefined],
    ["POST", "/replenishment/ship", { orderIds: ["invalid-uuid"], trackings: ["SF1234567890"] }],
  ] as const) {
    const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    assert.equal(res.statusCode, 400, `Expected 400 for ${method} ${url}, got ${res.statusCode}: ${res.body}`);
  }
  const warehouseCreate = await app.inject({ method: "POST", url: "/replenishment/create", payload: { hallId: uid(20), authorName: "营业员", items: [{ skuId: "bad-sku", quantity: 1 }] } });
  assert.equal(warehouseCreate.statusCode, 403, "WAREHOUSE must be forbidden from creating replenishment orders");

  const salesApp = Fastify({ logger: false });
  t.after(() => salesApp.close());
  salesApp.register(createReplenishmentHttpPlugin({
    authenticate: async () => ({ accountId: entityId("account", uid(2)), hallId: entityId("hall", uid(20)), role: "SALESPERSON" }),
    store: repStore as ReplenishmentStorePort,
    now: () => nowIso,
  }));
  const badSkuCreate = await salesApp.inject({ method: "POST", url: "/replenishment/create", payload: { hallId: uid(20), authorName: "营业员", items: [{ skuId: "bad-sku", quantity: 1 }] } });
  assert.equal(badSkuCreate.statusCode, 400);

  // P1-05: Brute-forcing invalid public token with rotating hallIds from same IP triggers 429 RATE_LIMITED
  let got429 = false;
  for (let i = 0; i < 35; i++) {
    const res = await app.inject({
      method: "GET",
      url: `/replenishment/public/wrong-token-${i}/orders?hallId=${uid(100 + i)}`,
    });
    if (res.statusCode === 429) {
      got429 = true;
      break;
    }
    assert.equal(res.statusCode, 404);
  }
  assert.equal(got429, true, "Rotating hallId query params must not bypass IP-based bad-token rate limit");
});

test("P1-06, P1-07, P2-01, P2-02, P2-04: stocktake HTTP/navigation/routes, OOXML sheet sanitization, finance export & debt pagination, labels batch failures", async t => {
  // P2-01: Worksheet name sanitization & valid OOXML workbook generation
  assert.equal(sanitizeWorksheetTitle("':\\/?*[测试工作表]123456789012345678901234567890'"), "______测试工作表_1234567890123456789");
  assert.equal(sanitizeWorksheetTitle("''':::'''"), "___");
  assert.equal(sanitizeWorksheetTitle(""), "Sheet1");

  const wbBytes = await createOriginalWorkbook(
    [["单号", "金额"], ["SK-1", "100.00"]],
    "'温岭/大西洋:对账*明细?[2026]\\超长工作表名称测试超过三十一字符'",
  );
  const zip = await JSZip.loadAsync(wbBytes);
  const workbookXml = await zip.file("xl/workbook.xml")!.async("string");
  const nameMatch = /<sheet name="([^"]+)"/.exec(workbookXml);
  assert.ok(nameMatch, "xl/workbook.xml must contain <sheet name=.../>");
  const actualSheetName = nameMatch[1]!;
  assert.ok(Array.from(actualSheetName).length <= 31, `Sheet name exceeded 31 chars: ${actualSheetName}`);
  assert.doesNotMatch(actualSheetName, /[:\\/?*\[\]]|^'|'$/);

  // P1-06: Stocktake HTTP role guard + Inventory Ledger source route resolution + runtime shell wiring
  let role: "ADMIN" | "WAREHOUSE" | "FINANCE" | "SALESPERSON" = "FINANCE";
  const stApp = Fastify({ logger: false });
  t.after(() => stApp.close());
  const stId = entityId("stocktake", uid(701));
  stApp.register(createStocktakeHttpPlugin({
    authenticate: async () => ({ accountId: entityId("account", uid(1)), hallId: role === "SALESPERSON" ? entityId("hall", uid(2)) : null, role }),
    store: {
      async readReferences() { return { warehouses: [], staff: [] }; },
    } as unknown as StocktakeStorePort,
  }));

  for (const deniedRole of ["FINANCE", "SALESPERSON"] as const) {
    role = deniedRole;
    const res = await stApp.inject({ method: "POST", url: "/stocktakes/references/query" });
    assert.equal(res.statusCode, 403);
  }
  for (const allowedRole of ["ADMIN", "WAREHOUSE"] as const) {
    role = allowedRole;
    const res = await stApp.inject({ method: "POST", url: "/stocktakes/references/query" });
    assert.equal(res.statusCode, 200);
  }

  // Inventory ledger -> Stocktake source navigation (DRAFT -> edit/, APPROVED -> view/)
  for (const [stStatus, expectedPrefix] of [["DRAFT", "stocktake/edit/"], ["APPROVED", "stocktake/view/"]] as const) {
    const scope = new ReadContext({ accountId: uid(1), sessionRevision: "1", permissionRevision: "1", role: "WAREHOUSE", roles: ["WAREHOUSE"] }).createScope("inv-ledger");
    const route = await resolveInventorySourceRoute({
      scope,
      http: {
        origin: "https://erp.example.test",
        basePath: "/api",
        fetch: async () => new Response(JSON.stringify({
          header: {
            id: stId, number: "PD-202612-0001", businessDate: "2026-12-08", warehouseId: entityId("warehouse", uid(3)),
            warehouseName: "多立方总仓", responsibleStaffId: null, responsibleStaffName: null, status: stStatus,
            totalBookQuantity: "10", totalCountedQuantity: "12", totalVarianceQuantity: "2", lineCount: 1, notes: "", version: 1,
            createdAt: "2026-12-08T00:00:00Z", updatedAt: "2026-12-08T00:00:00Z",
          },
          lines: [],
        }), { status: 200, headers: { "Content-Type": "application/json" } }),
      },
      entry: {
        id: entityId("ledger", uid(702)),
        operationId: entityId("operation", uid(703)),
        eventKind: "APPROVE",
        quantityDelta: "2",
        source: { kind: "STOCKTAKE", stocktakeId: stId, stocktakeLineId: entityId("stocktakeLine", uid(704)), endpoint: "STOCKTAKE_WAREHOUSE" },
        sourceDocumentVersion: 1,
        reversesEntryId: null,
        businessDate: "2026-12-08" as never,
        postedAt: "2026-12-08T01:00:00.000000Z",
      },
    });
    assert.equal(route, `${expectedPrefix}${stId}`);
    scope.dispose();
  }

  // Shell & frontend source verification for P1-06, P1-07, P2-02, P2-04
  const navSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/v2/app/navigation-config.tsx"), "utf8");
  assert.ok(navSrc.includes("key: 'stocktake'"), "navigation-config.tsx must retain stocktake nav entry (hidden by role policy)");

  const docPageSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/v2/pages/finance/FinanceBookkeepingPageV2.tsx"), "utf8");
  assert.ok(docPageSrc.includes("pageSize: 0") && docPageSrc.includes("状态"), "Finance exportList must fetch all matching items in a single snapshot and include 状态 column");

  const reportPageSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/v2/pages/finance/FinanceReconciliationPageV2.tsx"), "utf8");
  assert.ok(reportPageSrc.includes("pageSize: debtPageSize") && reportPageSrc.includes("每页欠账笔数"), "Debt records tab must paginate server-side");

  const labelsPageSrc = fs.readFileSync(path.join(ROOT, "apps/web/src/v2/pages/labels/LabelPrintingPageV2.tsx"), "utf8");
  assert.ok(!labelsPageSrc.includes("handleBatchUploadFiles"), "Labels frontend batch upload is retired in favor of single-product upload/preview");
});

test("Audit remediation (0034): warehouse-deleted replenishment cannot be withdrawn/revived, request_hash detects key conflicts, and migration 0034 guards hold", async t => {
  const nowIso = "2026-12-16T08:00:00.000Z";
  const orderId = uid(901);
  const hallId = uid(20);
  const skuA = uid(30);
  const skuB = uid(31);
  const actorId = uid(1);
  const sqlLog: { sql: string; params: readonly unknown[] | undefined }[] = [];

  type RowState = {
    id: string;
    number: string;
    hall_id: string;
    source: "ERP" | "WECHAT";
    status: "PENDING" | "WITHDRAWN" | "COMPLETED";
    deleted_at: string | null;
    request_hash: string | null;
    created_by_account_id: string | null;
    transfer_claim_key: string | null;
    transfer_claim_at: string | null;
  };
  let rowState: RowState | null = {
    id: orderId,
    number: "BH-202612-0001",
    hall_id: hallId,
    source: "ERP",
    status: "PENDING",
    deleted_at: null,
    request_hash: null,
    created_by_account_id: actorId,
    transfer_claim_key: null,
    transfer_claim_at: null,
  };
  let simulate23505 = false;
  let simulateRaceDeleteOnWithdraw = false;

  const pool: PgPool = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql: string, params?: unknown[]) {
          sqlLog.push({ sql, params });
          if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [] };
          if (sql.includes("FROM naijue_erp.replenishment_config")) {
            return { rows: [{ public_token: "pub-tok-0034", print_token: "prt-tok-0034", active_source_warehouse_id: uid(10), source_warehouse_name: "多立方总仓", print_window_start: "08:30", print_window_end: "20:30", buffer_minutes: 10, sf_sender_phone_last4: "1881", printer_status: "OFFLINE", printer_heartbeat_at: null }] };
          }
          if (sql.includes("FOR UPDATE") && sql.includes("FROM naijue_erp.replenishment_order WHERE id=$1")) {
            return { rows: rowState ? [rowState] : [] };
          }
          if (sql.includes("UPDATE naijue_erp.replenishment_order SET status='WITHDRAWN',deleted_at=")) {
            if (rowState && rowState.status === "PENDING") {
              rowState = { ...rowState, status: "WITHDRAWN", deleted_at: String(params?.[1] ?? nowIso) };
            }
            return { rows: [] };
          }
          if (sql.includes("SELECT id,hall_id,source,status,deleted_at FROM naijue_erp.replenishment_order WHERE id=$1")) {
            return { rows: rowState ? [rowState] : [] };
          }
          if (sql.includes("SELECT status,deleted_at,source,hall_id FROM naijue_erp.replenishment_order WHERE id=$1")
            || sql.includes("SELECT deleted_at FROM naijue_erp.replenishment_order WHERE id=$1")) {
            return { rows: rowState ? [rowState] : [] };
          }
          if (sql.includes("UPDATE naijue_erp.replenishment_order SET status='WITHDRAWN',print_claimed_at=NULL")) {
            if (simulateRaceDeleteOnWithdraw && rowState) {
              rowState = { ...rowState, status: "WITHDRAWN", deleted_at: nowIso };
              return { rows: [] };
            }
            return { rows: [{ id: orderId }] };
          }
          if (sql.includes("WHERE hall_id=$1::uuid AND source=$2") && sql.includes("client_request_key=$5")) {
            if (simulate23505) {
              // On first lookup before INSERT return empty so INSERT triggers 23505; on second lookup return conflicting row
              simulate23505 = false;
              return { rows: [] };
            }
            return { rows: rowState ? [rowState] : [] };
          }
          if (sql.includes("FROM naijue_erp.replenishment_order o LEFT JOIN naijue_erp.hall h")) {
            if (!rowState) return { rows: [] };
            return {
              rows: [{
                id: rowState.id, number: rowState.number, business_date: "2026-12-16", hall_id: rowState.hall_id,
                store_name_snapshot: "温岭店", author_name: "营业员", source: rowState.source, status: rowState.status,
                note: "", print_ready_at: "2026-12-16T08:10:00.000Z", print_status: "PENDING", print_claimed_at: null,
                print_claim_source: null, printed_at: null, print_count: 0, trackings: [], created_at: nowIso,
                updated_at: nowIso, linked_transfer_id: null, target_warehouse_id: uid(21),
              }],
            };
          }
          if (sql.includes("FROM naijue_erp.replenishment_line l")) return { rows: [] };
          if (sql.includes("FROM naijue_erp.transfer_header")) return { rows: [] };
          if (sql.includes("FROM naijue_erp.hall h WHERE h.id=$1 AND h.enabled=true")) {
            return { rows: [{ id: hallId, name: "温岭店", target_warehouse_id: uid(21) }] };
          }
          if (sql.includes("FROM naijue_erp.staff s")) {
            return { rows: [{ id: uid(25) }] };
          }
          if (sql.includes("FROM naijue_erp.sku s JOIN naijue_erp.product p")) {
            return {
              rows: [
                { sku_id: skuA, product_id: uid(40), fit_id: null, product_code: "NJ01", product_name: "羊毛衫", category_name: "针织", color_name: "黑", size_name: "L", source_stock: 5 },
                { sku_id: skuB, product_id: uid(40), fit_id: null, product_code: "NJ01", product_name: "羊毛衫", category_name: "针织", color_name: "黑", size_name: "XL", source_stock: 5 },
              ].filter(r => Array.isArray(params?.[0]) && (params![0] as string[]).includes(r.sku_id)),
            };
          }
          if (sql.includes("next_monthly_document_number")) return { rows: [{ number: "BH-202612-0002" }] };
          if (sql.includes("INSERT INTO naijue_erp.replenishment_order")) {
            const err = new Error("duplicate key value violates unique constraint") as Error & { code: string };
            err.code = "23505";
            throw err;
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  } as unknown as PgPool;

  const store = new PostgresReplenishmentStore(pool, () => nowIso);

  // 1. Warehouse deleteOrder sets deleted_at and subsequent withdrawOrder returns 409 ORDER_DELETED (never 200)
  const deleted = await store.deleteOrder(orderId);
  assert.equal(deleted.id, orderId);
  assert.ok(sqlLog.some(c => c.sql.includes("deleted_at=GREATEST($2::timestamptz,clock_timestamp())")));
  assert.equal(rowState!.deleted_at, nowIso);

  await assert.rejects(
    () => store.withdrawOrder(orderId, hallId),
    { code: "ORDER_DELETED", status: 409 },
  );

  // 1b. Concurrent warehouse delete racing between withdrawOrder head-check and UPDATE also throws 409 ORDER_DELETED
  rowState = { ...rowState!, status: "PENDING", deleted_at: null };
  simulateRaceDeleteOnWithdraw = true;
  await assert.rejects(
    () => store.withdrawOrder(orderId, hallId),
    { code: "ORDER_DELETED", status: 409 },
  );
  simulateRaceDeleteOnWithdraw = false;

  // 2. createOrder idempotency replay against deleted order throws 409 ORDER_DELETED
  await assert.rejects(
    () => store.createOrder({ hallId, authorName: "营业员", note: "", source: "ERP", clientRequestKey: "rk-del-1", items: [{ skuId: skuA, quantity: 2 }] }, actorId),
    { code: "ORDER_DELETED", status: 409 },
  );

  // 3. createOrder with same clientRequestKey but different items/payload throws 409 REQUEST_KEY_CONFLICT (both direct & via 23505 race)
  rowState = { ...rowState!, status: "PENDING", deleted_at: null, request_hash: "a".repeat(64) };
  await assert.rejects(
    () => store.createOrder({ hallId, authorName: "营业员", note: "改动备注", source: "ERP", clientRequestKey: "rk-conflict-1", items: [{ skuId: skuB, quantity: 3 }] }, actorId),
    { code: "REQUEST_KEY_CONFLICT", status: 409 },
  );

  simulate23505 = true;
  await assert.rejects(
    () => store.createOrder({ hallId, authorName: "营业员", note: "并发冲突", source: "ERP", clientRequestKey: "rk-conflict-race", items: [{ skuId: skuB, quantity: 1 }] }, actorId),
    { code: "REQUEST_KEY_CONFLICT", status: 409 },
  );

  // 4. HTTP layer passes 409 ORDER_DELETED & REQUEST_KEY_CONFLICT through cleanly (both ERP and public WeChat endpoints)
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  await app.register(createReplenishmentHttpPlugin({
    authenticate: async () => ({ accountId: entityId("account", actorId), hallId: entityId("hall", hallId), role: "SALESPERSON" }),
    store,
    now: () => nowIso,
  }));

  const conflictRes = await app.inject({
    method: "POST",
    url: "/replenishment/create",
    payload: { hallId, authorName: "营业员", note: "不同内容", clientRequestKey: "rk-conflict-1", items: [{ skuId: skuB, quantity: 1 }] },
  });
  assert.equal(conflictRes.statusCode, 409);
  assert.equal(conflictRes.json().error.code, "REQUEST_KEY_CONFLICT");

  rowState = { ...rowState!, source: "WECHAT", status: "WITHDRAWN", deleted_at: nowIso };
  const pubWithdrawRes = await app.inject({
    method: "POST",
    url: `/replenishment/public/pub-tok-0034/orders/${orderId}/withdraw`,
    payload: { hallId },
  });
  assert.equal(pubWithdrawRes.statusCode, 409);
  assert.equal(pubWithdrawRes.json().error.code, "ORDER_DELETED");
  assert.equal(pubWithdrawRes.json().order, undefined);

  // 5. Migration 0034 structural guards
  const m0034 = fs.readFileSync(path.join(ROOT, "adapters/postgres/migrations/0034_audit_remediation.sql"), "utf8");
  assert.ok(m0034.includes("(l.line_amount - coalesce(l.allocated_discount, 0)) <= 0"), "0034 must block 100%-discounted zero-net lines in assert_unified_current_actor");
  assert.ok(m0034.includes("ADD COLUMN IF NOT EXISTS deleted_at timestamptz") && m0034.includes("ADD COLUMN IF NOT EXISTS request_hash text"), "0034 must add deleted_at and request_hash to replenishment_order");
  assert.ok(m0034.includes("erp_unified27_runtime_2393dbc6db9581c2"), "0034 must grant runtime role privileges on new columns");
  assert.ok(m0034.includes("((v_old->>'sales_id')::uuid), ((v_new->>'sales_id')::uuid)"), "0034 must traverse both OLD and NEW sales_id in trg_perf_v3_domain_sync");
  assert.ok(m0034.includes("((v_old->>'sales_line_id')::uuid), ((v_new->>'sales_line_id')::uuid)"), "0034 must traverse both OLD and NEW sales_line_id in trg_perf_v3_domain_sync");
});
