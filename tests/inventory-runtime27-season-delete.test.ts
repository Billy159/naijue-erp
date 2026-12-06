import assert from "node:assert/strict";
import test from "node:test";
import { PostgresInventoryQueryReader } from "../adapters/postgres/src/inventory-query-reader.ts";
import { runRepeatableReadSnapshot } from "../adapters/postgres/src/pg-transactions.ts";
import { PostgresMaintenanceCommandUnitOfWork } from "../adapters/postgres/src/maintenance-command-unit-of-work.ts";
import { PostgresOrganizationMaintenanceReadUnitOfWork } from "../adapters/postgres/src/organization-maintenance-store.ts";
import { createOrganizationMaintenanceReadService } from "../packages/application/src/organization-maintenance-service.ts";
import type { OrdinaryDocumentRuntime27Capability } from "../adapters/postgres/src/ordinary-document-list-reader.ts";
import { actor, ids, sid } from "./support/synthetic-fixtures.ts";

test("PostgresInventoryQueryReader with runtime27 enables season_ids array and retained deleted_at filtering by default", async () => {
  const executedSql: string[] = [];
  const runtime27: OrdinaryDocumentRuntime27Capability = {
    profile: "EXACT27",
    contract: "UNIFIED_ORDINARY_RUNTIME27_V1",
    async assertReady() {},
  };
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          executedSql.push(sql);
          if (sql.includes("inventory:publication")) {
            return { rows: [{ id: sid("operation", 1), ready: true }], rowCount: 1 };
          }
          if (sql.includes("inventory:warehouses")) {
            return { rows: [{ id: ids.warehouse, hall_id: ids.hall, name: "WH-1", enabled: true, published: true }], rowCount: 1 };
          }
          if (sql.includes("inventory:products")) {
            return { rows: [{ exact_total: "0", known_quantity: "0", page_rows: [] }], rowCount: 1 };
          }
          if (sql.includes("inventory:candidates-with-count")) {
            return { rows: [{ exact_total: "0", candidate_rows: [] }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };

  // Production wiring passes null for seasonArray and retainedDelete when runtime27 is supplied.
  const reader = new PostgresInventoryQueryReader(pool, null, null, runtime27);
  const scope = { hallIds: [ids.hall], warehouses: [{ id: ids.warehouse, hallId: ids.hall, label: "WH-1" }] };
  const seasonId = sid("season", 1);

  await reader.readPage({
    actor,
    scope,
    parameters: {
      page: 1,
      pageSize: 100,
      filter: { productIds: [], categoryIds: [], warehouseIds: [], supplierIds: [], fitIds: [], seasonIds: [seasonId] },
    },
    signal: new AbortController().signal,
  });

  const productsQuery = executedSql.find(sql => sql.includes("inventory:products"));
  assert.ok(productsQuery, "Expected inventory:products SQL to run");
  assert.match(productsQuery, /p\.season_ids && \$\d+::uuid\[\]/, "Must filter via multi-season season_ids array");
  assert.match(productsQuery, /d\.id=ANY\(p\.season_ids\)/, "Must join seasons via productSeasonLabelJoin(true)");

  executedSql.length = 0;
  await reader.readCandidates({
    actor,
    scope,
    parameters: { kind: "category", search: "", page: 1, pageSize: 20, selectedIds: [], categoryIds: [] },
    signal: new AbortController().signal,
  });
  const candidateQuery = executedSql.find(sql => sql.includes("inventory:candidates-with-count"));
  assert.ok(candidateQuery, "Expected category candidates SQL to run");
  assert.match(candidateQuery, /deleted_at IS NULL/, "Category candidates must exclude soft-deleted rows under runtime27");
});

test("runRepeatableReadSnapshot never issues ROLLBACK after COMMIT throws and discards the client", async () => {
  const calls: string[] = [];
  const released: unknown[] = [];
  const commitError = new Error("SYNTHETIC_COMMIT_UNKNOWN");
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          calls.push(sql);
          if (sql === "COMMIT") throw commitError;
          return { rows: [], rowCount: 0 };
        },
        release(error?: Error | boolean) {
          released.push(error);
        },
      };
    },
  };

  await assert.rejects(
    runRepeatableReadSnapshot(pool, { assertActive() {}, label: "Test" }, async query => {
      await query("SELECT 1");
      return "ok";
    }),
    error => error === commitError
  );
  assert.deepEqual(calls, ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "SELECT 1", "COMMIT"]);
  assert.deepEqual(released, [commitError]);
});

test("PostgresOrganizationMaintenanceReadUnitOfWork reads do not take admin advisory lock or FOR SHARE locks", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          calls.push(sql);
          if (sql.includes("maintenance:identity")) {
            return { rows: [{ account_id: actor.accountId, staff_id: sid("staff", 1), login_enabled: true, employment_status: "在职", role: "ADMIN", hall_id: actor.hallId }], rowCount: 1 };
          }
          if (sql.includes("maintenance:hall")) {
            return { rows: [{ id: actor.hallId, enabled: true }], rowCount: 1 };
          }
          if (sql.startsWith("WITH matched")) {
            return { rows: [{ total: "0", items: [] }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };

  const service = createOrganizationMaintenanceReadService(
    new PostgresOrganizationMaintenanceReadUnitOfWork(new PostgresMaintenanceCommandUnitOfWork(pool))
  );
  await service.list(actor, "STAFF", { search: "", status: "all", hallId: null, page: 1, pageSize: 20 });
  assert.equal(calls.some(sql => sql.includes("pg_advisory_xact_lock")), false, "Read-only LIST must not take global admin advisory lock");
  assert.equal(calls.some(sql => sql.includes("FOR SHARE")), false, "Read-only LIST must not take FOR SHARE row locks");
});

test("runtime27 readInventoryOutput streams bounded 100-product batches and stops querying on early consumer exit", async () => {
  const executedSql: string[] = [];
  const runtime27: OrdinaryDocumentRuntime27Capability = {
    profile: "EXACT27", contract: "UNIFIED_ORDINARY_RUNTIME27_V1", async assertReady() {},
  };
  const groupId = sid("sizeGroup", 1), sizeId = sid("size", 1), colorId = sid("color", 1), fitId = sid("fit", 1), opId = sid("operation", 1);
  const allProducts = Array.from({ length: 150 }, (_, i) => ({
    id: sid("product", i + 1), product_code: `P${String(i + 1).padStart(4, "0")}`, name: `Prod ${i + 1}`,
    size_group_id: groupId, size_group_name: "STD", category_name: "Cat", supplier_name: null, season_name: null,
    system_item_code: null, retail_price: null, product_qty: "1",
  }));
  const pool = {
    async connect() {
      return {
        async query(sql: string, values: unknown[] = []) {
          executedSql.push(sql);
          if (sql.includes("inventory:publication")) return { rows: [{ id: opId, ready: true }], rowCount: 1 };
          if (sql.includes("inventory:warehouses")) return { rows: [{ id: ids.warehouse, hall_id: ids.hall, name: "WH-1", enabled: true, published: true }], rowCount: 1 };
          if (sql.includes("inventory:output-products-all")) return { rows: allProducts, rowCount: allProducts.length };
          if (sql.includes("inventory:output-size-groups")) return { rows: [{ size_group_id: groupId, size_id: sizeId, size_name: "L", display_order: 1 }], rowCount: 1 };
          if (sql.includes("inventory:output-skus")) {
            const batch = values[0] as string[];
            assert.ok(batch.length <= 100, `Expected <= 100 products per SKU batch, got ${batch.length}`);
            return { rows: batch.map((pid, idx) => ({ id: sid("sku", 1000 + idx), product_id: pid, color_id: colorId, fit_id: fitId, size_id: sizeId, color_name: "Black", fit_name: "Std", main_barcode: null })), rowCount: batch.length };
          }
          if (sql.includes("inventory:output-balances")) {
            const batchSkus = values[1] as string[];
            return { rows: batchSkus.map(skuId => ({ warehouse_id: ids.warehouse, sku_id: skuId, quantity: "1", version: 1, last_operation_id: opId })), rowCount: batchSkus.length };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      };
    },
  };
  const reader = new PostgresInventoryQueryReader(pool, null, null, runtime27);
  const scope = { hallIds: [ids.hall], warehouses: [{ id: ids.warehouse, hallId: ids.hall, label: "WH-1" }] };
  const received: string[] = [];
  for await (const frame of reader.readInventoryOutput({
    actor, scope, signal: new AbortController().signal,
    parameters: { page: 1, pageSize: 100, filter: { productIds: [], categoryIds: [], warehouseIds: [], supplierIds: [], fitIds: [], seasonIds: [] } },
  })) {
    received.push(frame.kind);
    if (frame.kind === "product") break; // Stop on 1st product before 2nd 100-product batch is ever queried
  }
  assert.deepEqual(received, ["summary", "product"]);
  assert.equal(executedSql.filter(s => s.includes("inventory:output-skus")).length, 1);
  assert.equal(executedSql.filter(s => s.includes("inventory:output-balances")).length, 1);
});
