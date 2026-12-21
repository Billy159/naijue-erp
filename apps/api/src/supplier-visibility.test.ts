import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { entityId, version } from "../../../packages/domain/src/values.ts";
import { createSourceConfirmedPostgresReadAuthorization } from "../../../adapters/postgres/src/source-confirmed-read-authorization.ts";
import { createSourceConfirmedApplicationReadAuthorization } from "./create-app.ts";
import { createInventoryHttpPlugin } from "./inventory-http.ts";
import { createProductQueryHttpPlugin } from "./product-query-http.ts";
import { createProductManagementQueryHttpPlugin } from "./product-management-query-http.ts";
import { createPartyReadHttpPlugin } from "./party-read-http.ts";
import { candidateParameters, inventoryActor, inventoryId, inventoryParameters, inventoryScope,
  syntheticCandidateSnapshot, syntheticInventoryOutput, syntheticInventorySnapshot } from "../../../tests/support/synthetic-inventory-query.ts";

test("fresh native role hides supplier values and filters across inventory page/output and shared product reads", async t => {
  const app = Fastify({ logger: false }), directory = await realpath(await mkdtemp(join(tmpdir(), "synthetic-supplier-policy-")));
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const hallId = entityId("hall", inventoryActor.hallId!);
  const supplierId = inventoryId("supplier", 25), productId = inventoryId("product", 1000);
  const supplierLabel = "SYNTHETIC SUPPLIER";
  let role: "SALESPERSON" | "WAREHOUSE" | "ADMIN" = "SALESPERSON";
  const pool = { async connect() {
    return { async query(sql: string) {
      const rows = sql.includes(":identity */") ? [{ account_id: inventoryActor.accountId, staff_id: inventoryId("staff", 26), login_enabled: true,
        role, employment_status: "在职", hall_id: hallId, native_hall_id: hallId, hall_enabled: true }]
        : sql.includes("read-authorization:warehouses") ? inventoryScope.warehouses.map(w => ({ id: w.id, hall_id: w.hallId, native_hall_id: w.hallId, name: w.label })) : [];
      return { rows, rowCount: rows.length };
    }, release() {} };
  } };
  const base = createSourceConfirmedPostgresReadAuthorization(pool), extra = createSourceConfirmedApplicationReadAuthorization(pool);
  const authenticate = async () => inventoryActor;
  const calls = { inventory: 0, output: 0, inventoryCandidates: 0, productList: 0, productCandidates: 0, parties: 0 };
  app.register(createInventoryHttpPlugin({ authenticate, outputSpool: { directory, maxBytes: 1024 * 1024, maxConcurrent: 1, maxDurationMs: 30_000 },
    dependencies: { authorization: base.inventory, reader: {
      async readInventory(read) { calls.inventory++; const s = syntheticInventorySnapshot(read);
        return { ...s, data: { ...s.data, products: s.data.products.map(p => ({ ...p, supplierLabel })) } }; },
      async *readInventoryOutput(read) { calls.output++; for await (const frame of syntheticInventoryOutput(read)) {
        yield frame.kind === "product" ? { ...frame, product: { ...frame.product, supplierLabel } } : frame;
      } },
      async readCandidates(read) { calls.inventoryCandidates++; return syntheticCandidateSnapshot(read); }
    } } }));
  app.register(createProductQueryHttpPlugin({ authenticate, dependencies: { authorization: base.products, media: null, reader: {
    async readBasics() { return { productId, code: "MANUAL-01", name: "合成商品", categoryLabel: "合成分类", yearLabel: "2026",
      seasonLabel: "春季", supplierLabel, systemCode: "SYNTHETIC-SYSTEM", retailPrice: "15.00" }; },
    async readSpecifications() { return { productId, sizeGroup: null, colors: [], fits: [], sizes: [], skus: [] }; },
    async readImages() { return null; }, async readImage() { return null; }
  } } }));
  app.register(createProductManagementQueryHttpPlugin({ authenticate, dependencies: { authorization: extra.productManagement, reader: {
    async readList() { calls.productList++; return { page: 1, pageSize: 100, exactTotal: 1,
      items: [{ id: productId, code: "MANUAL-01", name: "合成商品", categoryLabel: "合成分类",
        year: 2026, seasonLabel: "春季", supplierLabel, fits: [], thickness: null, retailPrice: "15.00", totalStock: "-2" }] }; },
    async readCandidates(read) { calls.productCandidates++; return { page: 1, pageSize: 20, exactTotal: 1, items: read.parameters.kind === "year" ? [{ id: "2026", label: "2026年" }] : read.parameters.kind === "supplier"
      ? [{ id: supplierId, label: supplierLabel }] : [{ id: productId, label: "合成商品", code: "MANUAL-01", name: "合成商品" }] }; }
  } } }));
  app.register(createPartyReadHttpPlugin({ authenticate: async () => ({ ...inventoryActor, role }), dependencies: { authorization: extra.party, reader: {
    async search(read) {
      calls.parties++; assert.notEqual(read.intent.operation, "DETAIL");
      const reference = read.intent.kind === "SUPPLIER" ? { id: supplierId, name: supplierLabel } : { id: inventoryId("customer", 27), name: "SYNTHETIC CUSTOMER" };
      return { page: 1, pageSize: 20, total: 1, items: [{ ...reference, code: "PARTY-01", enabled: true, version: version(1), createdAt: null, updatedAt: null }] };
    },
    async detail() { throw Error("Not used"); }
  } } }));

  const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload });
  const partyCandidates = (party: string) => app.inject(`/${party}/candidates?search=&page=1&pageSize=20`);
  const inventory = inventoryParameters();
  const { id, label } = inventoryScope.warehouses[0]!;
  const filter = { ...inventory.filter, warehouses: [{ id, label }] };
  const catalogue = { page: 1, pageSize: 100, filter: { productIds: [], categoryIds: [], years: [], seasonIds: [], supplierIds: [],
    fitIds: [], thicknesses: [], shapeCodes: [] } };
  const candidate = { kind: "supplier", search: "", selectedIds: [], page: 1, pageSize: 20 };
  const invSupplierFilter = { ...inventory.filter, suppliers: [{ id: supplierId, label: supplierLabel }] };
  const invYearFilter = { ...inventory.filter, years: [{ id: "2026", label: "2026年" }] };
  const catSupplierFilter = { ...catalogue.filter, supplierIds: [supplierId] };
  const yearCandidates = { ...candidate, kind: "year" };
  for (const result of [
    await post("/inventory/query", { ...inventory, filter: invSupplierFilter }),
    await post("/inventory/output/query", { filter: invSupplierFilter }),
    await post("/inventory/candidates/query", { ...candidateParameters(), kind: "supplier" }),
    await post("/inventory/query", { ...inventory, filter: invYearFilter }),
    await post("/inventory/output/query", { filter: invYearFilter }),
    await post("/inventory/candidates/query", { ...candidateParameters(), kind: "year" }),
    await post("/product-management/query", { ...catalogue, filter: catSupplierFilter }),
    await post("/product-management/candidates/query", candidate), await partyCandidates("suppliers"),
    await post("/product-management/query", { ...catalogue, filter: { ...catalogue.filter, years: ["2026"] } }), await post("/product-management/candidates/query", yearCandidates),
  ]) { assert.equal(result.statusCode, 403, result.body); assert.doesNotMatch(result.body, /SYNTHETIC SUPPLIER/); }
  assert.deepEqual(calls, { inventory: 0, output: 0, inventoryCandidates: 0, productList: 0, productCandidates: 0, parties: 0 });

  for (const current of ["SALESPERSON", "WAREHOUSE", "ADMIN"] as const) {
    role = current;
    const hide = current === "SALESPERSON";
    const page = await post("/inventory/query", { ...inventory, filter });
    assert.equal(page.statusCode, 200, page.body); assert.equal(page.json().products[0].supplierLabel, hide ? "" : supplierLabel);
    assert.equal(page.json().allMatchesTotal.knownQuantity, "-2");
    const stream = await post("/inventory/output/query", { filter });
    assert.equal(stream.statusCode, 200, stream.body);
    const frames = stream.body.trimEnd().split("\n").map(line => JSON.parse(line));
    assert.equal(frames[1].product.supplierLabel, hide ? "" : supplierLabel); assert.equal(frames.at(-1).allMatchesTotal.knownQuantity, "-2");
    const basics = await post("/products/basics/query", { productId }); assert.equal(basics.statusCode, 200, basics.body);
    assert.equal(basics.json().yearLabel, hide ? null : "2026"); assert.equal(basics.json().seasonLabel, "春季");
    assert.equal(basics.json().supplierLabel, hide ? null : supplierLabel); assert.equal(basics.json().retailPrice, "15.00");
    const items = await post("/product-management/query", catalogue); assert.equal(items.statusCode, 200, items.body);
    assert.equal(items.json().items[0].year, hide ? null : 2026); assert.equal(items.json().items[0].seasonLabel, "春季");
    assert.equal(items.json().items[0].supplierLabel, hide ? null : supplierLabel); assert.equal(items.json().items[0].totalStock, "-2");
    const customers = await partyCandidates("customers"); assert.equal(customers.statusCode, 200, customers.body);
    assert.equal(customers.json().items[0].name, "SYNTHETIC CUSTOMER");
    assert.equal((await post("/products/specifications/query", { productId })).statusCode, 200);
    if (!hide) {
      assert.equal((await post("/product-management/candidates/query", yearCandidates)).statusCode, 200);
      assert.equal((await partyCandidates("suppliers")).json().items[0].name, supplierLabel);
      assert.equal((await post("/product-management/candidates/query", candidate)).json().items[0].label, supplierLabel);
      assert.equal((await post("/inventory/candidates/query", { ...candidateParameters(), kind: "supplier" })).statusCode, 200);
      assert.equal((await post("/inventory/candidates/query", { ...candidateParameters(), kind: "year" })).statusCode, 200);
      assert.equal((await post("/product-management/query", { ...catalogue, filter: catSupplierFilter })).statusCode, 200);
      assert.equal((await post("/inventory/query", { ...inventory, filter: invSupplierFilter })).statusCode, 200);
      assert.equal((await post("/inventory/query", { ...inventory, filter: invYearFilter })).statusCode, 200);
    }
  }
  assert.equal(app.server.listening, false);
});
