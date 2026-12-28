import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MvccDomainCache } from "../adapters/postgres/src/mvcc-domain-cache.ts";
import { PostgresCatalogBootstrapReader } from "../adapters/postgres/src/catalog-bootstrap-reader.ts";
import { actor, sid } from "./support/synthetic-fixtures.ts";

const migration = (name: string) => readFileSync(new URL("../adapters/postgres/migrations/" + name, import.meta.url), "utf8");
const prior = migration("0043_perf_100x_set_ops_and_read_models.sql");
const current = migration("0044_perf_v2_catalog_domain_and_indexes.sql");

test("0043 guards all three rebuilds and the source lock before dropping any trigger", () => {
  const guard = prior.slice(prior.indexOf("DO $$"), prior.indexOf("END $$;"));
  assert.ok(prior.indexOf("END $$;") < prior.indexOf("DROP TRIGGER"));
  assert.match(guard, /WHERE NOT EXISTS \(\s+SELECT 1 FROM pg_catalog.pg_trigger[\s\S]+t.tgrelid[\s\S]+t.tgname[\s\S]+THEN[\s\S]+LOCK TABLE[\s\S]+IN SHARE ROW EXCLUSIVE MODE/);
  for (const [, name, table] of prior.matchAll(/CREATE TRIGGER (sync_\w+) .* ON naijue_erp\.(\w+)/g))
    assert.ok(guard.includes("('" + table + "', '" + name + "')"));
  for (const table of ["product_audit_meter", "sku_latest_approved_purchase", "product_color_photo_slot_summary"])
    assert.ok(guard.includes("DELETE FROM naijue_erp." + table + ";\n    INSERT INTO naijue_erp." + table));
});

test("0044 retains non-image routing, ownership and public revoke, with separate photo and image branches", () => {
  const start = "CREATE OR REPLACE FUNCTION naijue_erp.trg_perf_v3_domain_sync";
  const prefix = (sql: string) => sql.slice(sql.indexOf(start), sql.indexOf("ELSIF TG_TABLE_NAME IN ('product_color_photo'"));
  const suffix = (sql: string) => sql.slice(sql.indexOf("ELSIF TG_TABLE_NAME IN ('replenishment_order'"), sql.indexOf(" FROM PUBLIC;") + 13);
  assert.equal(prefix(current), prefix(prior));
  assert.equal(suffix(current), suffix(prior));
  assert.match(current, /IF NOT EXISTS idx_product_image_color_id ON naijue_erp.product_image \(color_id\) WHERE color_id IS NOT NULL/);
  assert.match(current, /'product_color_photo','product_color_photo_config'\) THEN\s+PERFORM naijue_erp.enqueue_perf_v3_dirty\('DOM', 'PHOTOS'\);\s+ELSIF TG_TABLE_NAME = 'product_image' THEN\s+PERFORM naijue_erp.enqueue_perf_v3_dirty\('DOM', 'PHOTOS'\)/);
  assert.match(current, /TG_OP = 'UPDATE' AND OLD.product_id IS DISTINCT FROM NEW.product_id/);
  assert.equal(current.match(/NOT EXISTS \(SELECT 1 FROM naijue_erp.product_image WHERE product_id = NEW.product_id AND id <> NEW.id\)/g)?.length, 2);
  assert.equal(current.match(/NOT EXISTS \(SELECT 1 FROM naijue_erp.product_image WHERE product_id = OLD.product_id\)/g)?.length, 2);
});

test("salesperson transfer revision reuses barcode index and base without serializing either", async () => {
  let transfer = 1, reads = 0;
  const client = { release() {}, async query(sql: string, values: unknown[] = []) {
    const rows: Record<string, unknown>[] = [];
    if (sql.includes("catalog-bootstrap:identity")) rows.push({ account_id: actor.accountId, staff_id: sid("staff", 2),
      login_enabled: true, role: "SALESPERSON", employment_status: "在职", hall_id: actor.hallId, native_hall_id: actor.hallId, hall_enabled: true });
    if (sql.includes("catalog-bootstrap:ready")) rows.push({ ready: true });
    if (sql.includes("perf-v3:regclass")) rows.push({ has_touch: true });
    if (sql.includes("perf-v3:mvcc-stamp")) rows.push({ ready: true, snap: "1:2:", stamp: (values[0] as string[]).map(d => d + ":" + (d === "TRANSFERS" ? transfer : 1)).join("|") });
    if (sql.includes("catalog-bootstrap:sp-wh")) rows.push({ id: sid("warehouse", transfer) });
    if (sql.includes("catalog-bootstrap:barcode-index")) reads++;
    if (sql.includes("catalog-bootstrap:products")) rows.push({ id: sid("product", 1), minimum_price: "5.00" });
    return { rows, rowCount: rows.length };
  } };
  const reader = new PostgresCatalogBootstrapReader({ async connect() { return client; } }, undefined, new MvccDomainCache());
  const read = (ifNoneMatchStamp?: string) => reader.readBootstrap(actor, { includeBarcodeIndex: true, ...(ifNoneMatchStamp ? { ifNoneMatchStamp } : {}) }, new AbortController().signal);
  const first = await read();
  assert.ok(!first.unchanged && first.barcodeIndex);
  assert.equal(first.products[0]?.minimumPrice, "5.00");
  assert.equal(first.canSeeSupplyChain, false);
  for (const obj of [first.barcodeIndex, first.products]) Object.defineProperty(obj, "toJSON", { value() { assert.fail("rehashing cached projection"); } });
  transfer++;
  const next = await read(first.stamp);
  assert.ok(!next.unchanged);
  assert.equal(next.barcodeIndex, first.barcodeIndex);
  assert.equal(next.products, first.products);
  assert.equal(reads, 1);
  assert.notEqual(next.baseStamp, first.baseStamp);
  assert.equal(next.baseStamp, (await reader.readBootstrap(actor, {}, new AbortController().signal)).stamp);
  assert.deepEqual(await read(next.stamp), { unchanged: true, stamp: next.stamp });
});
