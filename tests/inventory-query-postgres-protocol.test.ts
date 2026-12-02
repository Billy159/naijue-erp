import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PostgresInventoryQueryReader, INVENTORY_READ_MAX_PAGE_SKUS, INVENTORY_READ_MAX_PAGE_SIZES, INVENTORY_READ_MAX_PAGE_BALANCES } from "../adapters/postgres/src/inventory-query-reader.ts";
import type { PgInventoryQueryClient, PgInventoryQueryPool, PgInventoryQueryResult } from "../adapters/postgres/src/inventory-query-reader.ts";
import { parseInventoryCandidateQuery, parseInventoryQuery } from "../packages/application/src/inventory-query-validation.ts";
import { DomainError } from "../packages/domain/src/errors.ts";
import { inventoryActor, inventoryId, inventoryParameters, inventoryScope, candidateParameters } from "./support/synthetic-inventory-query.ts";
import type { InventoryCandidateQuery, InventoryQuery, InventoryReadScope, InventoryScopedRead } from "../packages/application/src/inventory-query-contracts.ts";
import type { NativeRuntime26Capability } from "../packages/application/src/native-import-schema-contract.ts";

// Scripted protocol evidence ONLY. No PostgreSQL connection, execution, plan or isolation claim.
const batchId = inventoryId("operation", 900);
const groupId = inventoryId("sizeGroup", 30);
const sizes = [0, 1, 2, 3].map(n => ({ id: inventoryId("size", 10 + n), label: ["170/M full source label", "160/XS", "165/S", "175/L"][n]! }));
const colorId = inventoryId("color", 20), fitId = inventoryId("fit", 21);
const productId = (n: number) => inventoryId("product", 1000 + n);
const skuId = (n: number, size: number) => inventoryId("sku", 10000 + n * 4 + size);
type Row = Record<string, unknown>;
interface Call { readonly sql: string; readonly values: unknown[] }
class ScriptedPool implements PgInventoryQueryPool, PgInventoryQueryClient {
  readonly calls: Call[] = []; readonly releases: (Error | boolean | undefined)[] = []; connects = 0;
  private outputOffset = 0;
  count = 1; scope: InventoryReadScope = inventoryScope; negative = "-2";
  publication: Row[] | undefined; guards = true;
  additionalSkus: string[] = []; newWarehouses = new Set<string>(); witnessSku: string | null = skuId(0, 0);
  nativeWitness: { id: string; created_operation_id: string } | null = null;
  flags: Row = { invalid_category_tree: false, missing_sizes: false, uncovered_sku: false, invalid_sku_size: false, invalid_balance: false };
  transform: ((stage: string, rows: Row[], values?: unknown[]) => Row[]) | undefined;
  failAt: string | undefined; failRollback = false; afterQuery: ((stage: string) => void) | undefined;
  private admissionRows(warehouseIds: readonly string[], skuIds: readonly string[]): Row[] { return warehouseIds.map((warehouseId, i) => { const skuId = skuIds[i]!;
        return { warehouse_id: warehouseId, sku_id: skuId, admitted: true, published_batch_id: batchId,
          warehouse_basis: this.newWarehouses.has(warehouseId) ? "POST_CUTOFF_CREATED" : "CUTOFF_MEMBER", sku_basis: this.additionalSkus.includes(skuId) || this.nativeWitness?.id === skuId ? "POST_CUTOFF_CREATED" : "CUTOFF_MEMBER",
          warehouse_created_operation_id: this.newWarehouses.has(warehouseId) ? inventoryId("operation", 17000) : null, sku_created_operation_id: this.nativeWitness?.id === skuId ? this.nativeWitness.created_operation_id : this.additionalSkus.includes(skuId) ? inventoryId("operation", 17001) : null };
      }); }
  async connect() { this.connects++; return this; }
  release(error?: Error | boolean) { this.releases.push(error); }
  async query(sql: string, values: unknown[] = []): Promise<PgInventoryQueryResult> {
    this.calls.push({ sql, values: structuredClone(values) });
    const stage = /\/\* inventory(?:-admission)?:([a-z-]+) \*\//.exec(sql)?.[1] ?? (/\/\* ordinary-stock:(maintained-(?:capability|generation)) \*\//.exec(sql)?.[1] ?? sql);
    if (stage === this.failAt || (stage === "ROLLBACK" && this.failRollback)) throw new Error(`SYNTHETIC ${stage} failure`);
    let rows: Row[];
    switch (stage) {
      case "publication": {
        const counts = { WAREHOUSE: this.scope.warehouses.length, SKU: this.count * 3, INVENTORY_LEDGER: this.count, IMPORT_BATCH: 1 };
        rows = this.publication ?? [{ id: batchId, checkpoint: { sequence: 3, cursor: Object.values(counts).reduce((a, b) => a + b, 0), counts, expected: counts }, completed: true, final_approval: true }]; break;
      }
      case "maintained-capability": rows = [{ installed:false }]; break;
      case "maintained-generation": rows = [{ ready:false }]; break;
      case "guards": rows = [{ integrity_guards_present: this.guards }]; break;
      case "warehouses": rows = this.scope.warehouses.filter(w => (values[0] as string[]).includes(w.id)).map(w => ({ id: w.id, hall_id: w.hallId, name: w.label, published: !this.newWarehouses.has(w.id) })); break;
      case "admission-witness": rows = this.witnessSku === null ? [] : [{ id: this.witnessSku }]; break;
      case "native-admission-witness": rows = this.nativeWitness === null ? [] : [{ ...this.nativeWitness }]; break;
      case "additional-sku-qualification": {
        const warehouse = (values[0] as string[])[0]!, original = this.admissionRows(this.additionalSkus.map(() => warehouse), this.additionalSkus);
        // Same scripted original authority decisions, aggregated by the database
        // seam instead of being returned as1000-key arrays to the client.
        const decisions = this.transform?.("keys", original) ?? original;
        rows = [{ sku_count: String(this.additionalSkus.length), decision_count: String(decisions.length),
          all_admitted: decisions.every((row, index) => row.warehouse_id === warehouse && row.sku_id === this.additionalSkus[index] && row.admitted === true
            && row.published_batch_id === batchId && ["CUTOFF_MEMBER", "POST_CUTOFF_CREATED"].includes(String(row.warehouse_basis))
            && row.sku_basis === "POST_CUTOFF_CREATED" && typeof row.sku_created_operation_id === "string"
            && (row.warehouse_basis === "CUTOFF_MEMBER" || typeof row.warehouse_created_operation_id === "string")) }]; break;
      }
      case "additional-skus": rows = this.additionalSkus.filter(id => values.at(-1) === null || id > String(values.at(-1))).slice(0, 1000).map(id => ({ id })); break;
      case "keys": rows = this.admissionRows(values[0] as string[], values[1] as string[]); break;
      case "candidate-integrity": rows = [{ ...this.flags }]; break;
      case "catalog-sealed-status": rows = [{ ...this.flags, sealed_coverage: false, exact_total: String(this.count), quantity: "0", unknown_count: "0" }]; break;
      case "catalog-status": rows = [{ ...this.flags, exact_total: String(this.count), quantity: sql.includes("'0'::text AS quantity") ? "0" : (BigInt(this.negative) * BigInt(this.count)).toString() }]; break;
      case "output-summary": rows = [{ exact_total: String(this.count), known_quantity: (BigInt(this.negative) * BigInt(this.count)).toString() }]; break;
      case "total": rows = [{ known_quantity: (BigInt(this.negative) * BigInt(this.count)).toString() }]; break;
      case "output-visible-count": rows = [{ exact_total: String(this.count) }]; break;
      case "output-cursor": this.outputOffset = 0; rows = []; break;
      case "products":
      case "output-products": {
        const fetch = stage === "output-products" && sql.includes("FETCH");
        const offset = stage === "products" ? Number(values[9]) : fetch ? this.outputOffset : 0;
        const length = Math.min(fetch ? 100 : Number(values[8]), Math.max(0, this.count - offset));
        if (fetch) this.outputOffset += length;
        rows = Array.from({ length }, (_, i) => ({ id: productId(offset + i), product_code: `NATIVE-${String(offset + i).padStart(6, "0")}`, name: "Synthetic native product",
          size_group_id: groupId, size_group_name: "Native source group", category_name: "Native category", supplier_name: null, season_name: null }));
        if (stage === "products" && sql.includes("visible_products AS")) rows = [{ exact_total: String(this.count), known_quantity: (BigInt(this.negative) * BigInt(this.count)).toString(), page_rows: rows }];
        break;
      }
      case "sizes": rows = (values[0] as string[]).flatMap(id => sizes.map((size, n) => ({ product_id: id, size_group_id: groupId, size_id: size.id, size_name: size.label, display_order: n }))); break;
      case "skus": rows = (values[0] as string[]).flatMap(id => {
        const n = Number(id.slice(-12)) - 1000;
        return sizes.slice(0, 3).map((size, index) => ({ id: skuId(n, index), product_id: id, color_id: colorId, fit_id: fitId, size_id: size.id, color_name: "Native color", fit_name: "Y版（修身）" }));
      }); break;
      case "balances": rows = (values[2] as string[]).flatMap((id): Record<string, unknown>[] => {
        const coordinate = Number(id.slice(-12)) - 10000, n = Math.floor(coordinate / 4), index = coordinate % 4;
        const stored = index < 2 ? [{ warehouse_id: this.scope.warehouses[0]!.id, sku_id: id, quantity: index === 0 ? this.negative : "0", version: 1, last_operation_id: inventoryId("operation", 990 + n) }] : [];
        if(!sql.includes('zero_proof_state'))return stored;
        return this.scope.warehouses.map(w=>{const b=stored.find(r=>r.warehouse_id===w.id);return b?{...b,balance_present:true,ledger_present:true,zero_proof_state:null}:{warehouse_id:w.id,sku_id:id,quantity:null,version:null,last_operation_id:null,balance_present:false,ledger_present:false,zero_proof_state:'UNKNOWN'};});
      }); break;
      case "candidate-count": rows = [{ exact_total: "1" }]; break;
      case "candidates":
      case "candidates-with-count": {
        const page = Number(values[10]) === 0 ? [{ id: productId(0), label: "NATIVE-000000 Synthetic native product", code: "NATIVE-000000", name: "Synthetic native product", disabled: false, parent_label: null }] : [];
        rows = stage === "candidates-with-count" ? [{ exact_total: "1", candidate_rows: page }] : page; break;
      }
      default: assert.ok(["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "COMMIT", "ROLLBACK"].includes(stage), `Unexpected scripted statement: ${stage}`); rows = [];
    }
    rows = this.transform?.(stage, rows, values) ?? rows; this.afterQuery?.(stage);
    return { rows, rowCount: rows.length };
  }
}
function read(pool: ScriptedPool, input: InventoryQuery = parseInventoryQuery(inventoryParameters()), signal = new AbortController().signal): InventoryScopedRead<InventoryQuery> {
  return { actor: inventoryActor, scope: pool.scope, parameters: input, signal };
}
function candidate(pool: ScriptedPool, overrides: Partial<InventoryCandidateQuery> = {}): InventoryScopedRead<InventoryCandidateQuery> {
  return { actor: inventoryActor, scope: pool.scope, parameters: parseInventoryCandidateQuery({ ...candidateParameters(), ...overrides }), signal: new AbortController().signal };
}
const code = (expected: string) => (error: unknown) => error instanceof DomainError && error.code === expected;
const stages = (pool: ScriptedPool) => pool.calls.map(call => /\/\* inventory(?:-admission)?:([a-z-]+) \*\//.exec(call.sql)?.[1] ?? call.sql);

function nativeKeyPool(count: number, additional: number, newWarehouse = false): ScriptedPool {
  const pool = new ScriptedPool(); pool.count = count; pool.additionalSkus = Array.from({ length: additional }, (_, i) => skuId(Math.floor(i / 3), i % 3)); pool.flags.uncovered_sku = additional > 0;
  const counts = { WAREHOUSE: 1, SKU: 1, INVENTORY_LEDGER: 1, IMPORT_BATCH: 1 };
  pool.publication = [{ id: batchId, checkpoint: { sequence: 3, cursor: 4, counts, expected: counts }, completed: true, final_approval: true }];
  if (newWarehouse) { pool.newWarehouses.add(pool.scope.warehouses[0]!.id); pool.witnessSku = skuId(count - 1, 2); }
  return pool;
}
function nativeReadRuntime(pool: ScriptedPool, called: () => void = () => {}): NativeRuntime26Capability {
  // Protocol fake only, never a real target/runtime authority.
  return { profile: "EXACT26", contract: "NATIVE_RUNTIME26_V1", async assertReady(client, purpose) { assert.equal(client, pool); assert.equal(purpose, "INVENTORY_ADMISSION"); assert.equal(stages(pool).at(-1), "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); called(); } };
}

function zeroCutoffNativeWitnessPool(witnessId = skuId(0, 0)): ScriptedPool {
  // QB172's minimal boundary: a complete cutoff with SKU/ledger=0, then a real
  // scripted native SKU and authorized native warehouse with independent operations.
  const pool = nativeKeyPool(1, 1, true); pool.witnessSku = null; pool.negative = "0";
  const counts = { WAREHOUSE: 1, SKU: 0, INVENTORY_LEDGER: 0, IMPORT_BATCH: 1 };
  pool.publication = [{ id: batchId, checkpoint: { sequence: 2, cursor: 2, counts, expected: counts }, completed: true, final_approval: true }];
  pool.nativeWitness = { id: witnessId, created_operation_id: inventoryId("operation", 17001) };
  pool.transform = (stage, rows) => stage === "skus" ? rows.filter(row => row.id === skuId(0, 0)) : stage === "balances" ? [] : rows;
  return pool;
}

test("inventory primary native keys QB172-F01: zero-cutoff SKU admits the real both-new pair for page, output and candidates without rebinding business IDs", async () => {
  for (const mode of ["page", "output", "candidates"] as const) {
    const pool = zeroCutoffNativeWitnessPool(), reader = new PostgresInventoryQueryReader(pool, null, nativeReadRuntime(pool));
    if (mode === "page") {
      const snapshot = await reader.readInventory(read(pool)); assert.equal(snapshot.data.exactTotalProducts, 1);
      const cell = snapshot.data.products[0]!.colorFits[0]!.rows[0]!.cells[sizes[0]!.id]!;
      assert.equal(cell.state, "known"); if (cell.state === "known") { assert.equal(cell.skuId, skuId(0, 0)); assert.equal(cell.quantity, "0"); }
    } else if (mode === "output") {
      const kinds = []; for await (const frame of reader.readInventoryOutput(read(pool))) kinds.push(frame.kind);
      assert.deepEqual(kinds, ["summary", "product", "complete"]);
    } else {
      const snapshot = await reader.readCandidates(candidate(pool)); assert.deepEqual(snapshot.data.items.map(row => row.id), [productId(0)]);
      assert.equal(stages(pool).includes("balances"), false);
    }
    const calls = pool.calls.filter(call => call.sql.includes("inventory-admission:keys"));
    assert.deepEqual(calls[0]!.values, [[pool.scope.warehouses[0]!.id], [pool.nativeWitness!.id]]);
    assert.equal(stages(pool).filter(stage => stage === "native-admission-witness").length, 1);
    assert.equal(stages(pool).at(-1), "COMMIT"); assert.deepEqual(pool.releases, [undefined]);
  }
  const separate = zeroCutoffNativeWitnessPool(skuId(999, 0));
  const page = await new PostgresInventoryQueryReader(separate, null, nativeReadRuntime(separate)).readInventory(read(separate));
  const cell = page.data.products[0]!.colorFits[0]!.rows[0]!.cells[sizes[0]!.id]!;
  assert.equal(cell.state, "known"); if (cell.state === "known") { assert.equal(cell.skuId, skuId(0, 0)); assert.notEqual(cell.skuId, separate.nativeWitness!.id); }
  const member = nativeKeyPool(1, 0, true);
  await new PostgresInventoryQueryReader(member, null, nativeReadRuntime(member)).readInventory(read(member));
  assert.equal(stages(member).includes("native-admission-witness"), false);
});

test("inventory primary native keys QB172-F01: absent or contradictory native witness, exact pair, cutoff, operation or basis still fails before result publication", async () => {
  const none = zeroCutoffNativeWitnessPool(); none.nativeWitness = null; none.count = 0; none.additionalSkus = []; none.flags.uncovered_sku = false;
  await assert.rejects(new PostgresInventoryQueryReader(none, null, nativeReadRuntime(none)).readInventory(read(none)), code("INVENTORY_NOT_READY"));
  assert.equal(stages(none).includes("keys"), false); assert.equal(stages(none).includes("catalog-status"), false);
  const mutations: { stage: string; mutate: (rows: Row[]) => Row[] }[] = [
    { stage: "native-admission-witness", mutate: rows => rows.map(row => ({ ...row, created_operation_id: null })) },
    { stage: "native-admission-witness", mutate: rows => rows.map(row => ({ ...row, id: "not-a-native-id" })) },
    ...[
      { admitted: false }, { warehouse_id: inventoryId("warehouse", 999) }, { sku_id: inventoryId("sku", 999) },
      { published_batch_id: inventoryId("operation", 999) }, { warehouse_basis: "CUTOFF_MEMBER" }, { sku_basis: "CUTOFF_MEMBER" },
      { warehouse_created_operation_id: null }, { sku_created_operation_id: null }, { sku_created_operation_id: inventoryId("operation", 999) }
    ].map(change => ({ stage: "keys", mutate: (rows: Row[]) => rows.map(row => ({ ...row, ...change })) }))
  ];
  for (const { stage: changedStage, mutate } of mutations) {
    const pool = zeroCutoffNativeWitnessPool(), original = pool.transform!; pool.transform = (stage, rows) => stage === changedStage ? mutate(rows) : original(stage, rows);
    const kinds: string[] = [];
    await assert.rejects(async () => { for await (const frame of new PostgresInventoryQueryReader(pool, null, nativeReadRuntime(pool)).readInventoryOutput(read(pool))) kinds.push(frame.kind); });
    assert.deepEqual(kinds, []); assert.equal(stages(pool).includes("catalog-status"), false); assert.equal(stages(pool).at(-1), "ROLLBACK"); assert.deepEqual(pool.releases, [undefined]);
  }
  const member = nativeKeyPool(1, 0, true); member.transform = (stage, rows) => stage === "keys" ? rows.map(row => ({ ...row, sku_basis: "POST_CUTOFF_CREATED", sku_created_operation_id: inventoryId("operation", 17001) })) : rows;
  await assert.rejects(new PostgresInventoryQueryReader(member, null, nativeReadRuntime(member)).readInventory(read(member)), code("INVENTORY_INTEGRITY_FAILED"));
});

test("inventory primary native keys: existing dimensions witness only new bounded sets across summary, page, complete output and returned candidates", async () => {
  const pool = nativeKeyPool(334, 1001, true); let ready = 0; const reader = new PostgresInventoryQueryReader(pool, null, nativeReadRuntime(pool, () => { ready++; }));
  const result = await reader.readInventory(read(pool)); assert.equal(ready, 1); assert.equal(result.data.exactTotalProducts, 334); assert.equal(result.data.products.length, 100); assert.equal(result.data.allMatchesTotal.knownQuantity, "-668");
  const cell = result.data.products[0]!.colorFits[0]!.rows[0]!.cells[sizes[0]!.id]!; assert.equal(cell.state, "known"); if (cell.state === "known") { assert.equal(cell.skuId, skuId(0, 0)); assert.notEqual(cell.skuId, pool.witnessSku); assert.equal(cell.quantity, "-2"); }
  const keys = pool.calls.filter(c => c.sql.includes("inventory-admission:keys")); assert.deepEqual(keys.map(c => (c.values[0] as string[]).length), [1]); assert.equal(pool.calls.filter(c => c.sql.includes("inventory:additional-sku-qualification")).length, 1);
  assert.equal(pool.calls.filter(c => c.sql.includes("inventory:admission-witness")).length, 1); assert.deepEqual(keys[0]!.values[1], [pool.witnessSku]);
  assert.ok(pool.calls.filter(c => c.sql.includes("inventory:additional-sku-qualification")).every(c => c.sql.includes("FROM filtered_skus s") && c.sql.includes("inventory_key_admission") && !/LIMIT|OFFSET/.test(c.sql)));
  const stream = nativeKeyPool(334, 1001, true); let streamReady = 0, products = 0, complete = false;
  for await (const frame of new PostgresInventoryQueryReader(stream, null, nativeReadRuntime(stream, () => { streamReady++; })).readInventoryOutput(read(stream))) { if (frame.kind === "product") products++; if (frame.kind === "complete") complete = true; }
  assert.equal(streamReady, 1); assert.equal(products, 334); assert.equal(complete, true); assert.equal(stages(stream).filter(s => s === "keys").length, 1); assert.equal(stages(stream).filter(s => s === "additional-sku-qualification").length, 1); assert.equal(stages(stream).filter(s => s === "catalog-status").length, 1);
  const candidates = nativeKeyPool(2, 3); candidates.flags.invalid_balance = true;
  await new PostgresInventoryQueryReader(candidates, null, nativeReadRuntime(candidates)).readCandidates(candidate(candidates, { selectedIds: [productId(999)] }));
  const scoped = candidates.calls.find(c => c.sql.includes("inventory:additional-sku-qualification"))!; assert.deepEqual(scoped.values[8], [productId(0)]); assert.ok(scoped.sql.includes("FROM candidate_skus s") && scoped.sql.includes("p.id = ANY($9::uuid[])"));
  assert.equal(stages(candidates).includes("catalog-status"), false); assert.equal(stages(candidates).includes("balances"), false);
  const old = nativeKeyPool(1, 0); await new PostgresInventoryQueryReader(old, null, nativeReadRuntime(old)).readInventory(read(old)); assert.equal(stages(old).includes("keys"), false); assert.equal(stages(old).includes("admission-witness"), false);
});

test("inventory primary native keys: missing witness, unqualified or inconsistent decisions and absent runtime never infer stock zero or output completion", async () => {
  const missing = nativeKeyPool(1, 0, true); missing.witnessSku = null;
  await assert.rejects(new PostgresInventoryQueryReader(missing, null, nativeReadRuntime(missing)).readInventory(read(missing)), code("INVENTORY_NOT_READY")); assert.equal(stages(missing).includes("catalog-status"), false);
  for (const mutate of [ (rows: Row[]) => rows.map(row => ({ ...row, admitted: false })), (rows: Row[]) => rows.map(row => ({ ...row, warehouse_basis: "CUTOFF_MEMBER" })),
    (rows: Row[]) => rows.map(row => ({ ...row, sku_basis: "POST_CUTOFF_CREATED", sku_created_operation_id: inventoryId("operation", 999) })) ]) {
    const pool = nativeKeyPool(1, 1, true); pool.transform = (stage, rows) => stage === "keys" ? mutate(rows) : rows;
    await assert.rejects(new PostgresInventoryQueryReader(pool, null, nativeReadRuntime(pool)).readInventory(read(pool))); assert.equal(stages(pool).includes("catalog-status"), false); assert.equal(stages(pool).at(-1), "ROLLBACK");
  }
  const legacy = nativeKeyPool(1, 1); await assert.rejects(new PostgresInventoryQueryReader(legacy).readInventory(read(legacy)), code("INVENTORY_NOT_READY")); assert.equal(stages(legacy).includes("additional-skus"), false);
  const mutations: ((rows: Row[]) => Row[])[] = [rows => rows.map(r => ({ ...r, admitted: false })), rows => rows.map(r => ({ ...r, published_batch_id: inventoryId("operation", 999) })),
    rows => rows.map(r => ({ ...r, sku_created_operation_id: null })), rows => rows.map(r => ({ ...r, sku_basis: "CUTOFF_MEMBER" })), rows => rows.map(r => ({ ...r, sku_id: inventoryId("sku", 999) })), _rows => []];
  for (const mutate of mutations) { const pool = nativeKeyPool(1, 1); pool.transform = (stage, rows) => stage === "keys" ? mutate(rows) : rows; const seen: string[] = [];
    await assert.rejects(async () => { for await (const frame of new PostgresInventoryQueryReader(pool, null, nativeReadRuntime(pool)).readInventoryOutput(read(pool))) seen.push(frame.kind); });
    assert.deepEqual(seen, []); assert.equal(stages(pool).includes("output-products"), false); assert.equal(stages(pool).at(-1), "ROLLBACK"); assert.deepEqual(pool.releases, [undefined]);
  }
  const inconsistent = nativeKeyPool(1, 0); inconsistent.flags.uncovered_sku = true;
  await assert.rejects(new PostgresInventoryQueryReader(inconsistent, null, nativeReadRuntime(inconsistent)).readInventory(read(inconsistent)), code("INVENTORY_INTEGRITY_FAILED"));
  const denied = nativeKeyPool(1, 1); await assert.rejects(new PostgresInventoryQueryReader(denied, null, { profile: "EXACT26", contract: "NATIVE_RUNTIME26_V1", async assertReady() { throw Error("HOST_DENIED"); } }).readInventory(read(denied)), /HOST_DENIED/); assert.deepEqual(stages(denied), ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "ROLLBACK"]);
});

test("inventory full output PG: one RR snapshot, one full summary and bounded cursor batches produce the complete filter only after COMMIT", async () => {
  const pool = new ScriptedPool(); pool.count = 203; const reader = new PostgresInventoryQueryReader(pool), iterator = reader.readInventoryOutput(read(pool))[Symbol.asyncIterator]();
  assert.equal(pool.connects, 0); const first = await iterator.next(); assert.equal(first.value.kind, "summary"); assert.equal(stages(pool).includes("output-products"), false);
  const frames = [first.value]; for (;;) { const frame = await iterator.next(); if (frame.done) break; if (frame.value.kind === "complete") assert.equal(stages(pool).at(-1), "COMMIT"); frames.push(frame.value); }
  assert.equal(frames.filter(f => f.kind === "product").length, 203); const last = frames.at(-1)!; assert.equal(last.kind, "complete"); if (last.kind === "complete") { assert.equal(last.emittedProducts, 203); assert.equal(last.allMatchesTotal.knownQuantity, "-406"); }
  assert.equal(stages(pool).filter(s => s === "catalog-status").length, 1); assert.equal(stages(pool).filter(s => s === "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY").length, 1); assert.deepEqual(pool.releases, [undefined]);
  const chunks = pool.calls.filter(c => c.sql.includes("inventory:output-products")); assert.equal(chunks.length, 3);
  const cursor = pool.calls.filter(c => c.sql.includes("inventory:output-cursor")); assert.equal(cursor.length, 1);
  assert.match(cursor[0]!.sql, /DECLARE inventory_output_products NO SCROLL CURSOR FOR/);
  assert.match(cursor[0]!.sql, /ORDER BY p.product_code COLLATE "C",p.id/);
  assert.equal(cursor[0]!.values.length, 8);
  assert.ok(chunks.every(c => c.sql.includes("FETCH FORWARD 100 FROM inventory_output_products") && c.values.length === 0));
  const one = new ScriptedPool(); for await (const _ of new PostgresInventoryQueryReader(one).readInventoryOutput(read(one))) { /* consume */ }
  assert.equal(stages(one).includes("output-cursor"), false);
  assert.match(one.calls.find(c => c.sql.includes("inventory:output-products"))!.sql, /LIMIT \$9/);
  const empty = new ScriptedPool(); empty.count = 0; const kinds = []; for await (const frame of new PostgresInventoryQueryReader(empty).readInventoryOutput(read(empty))) kinds.push(frame.kind);
  assert.deepEqual(kinds, ["summary", "complete"]); assert.equal(stages(empty).includes("output-products"), false); assert.equal(stages(empty).at(-1), "COMMIT");
});

test("inventory full output PG: failure, uncertain COMMIT, postcommit abort and consumer cancellation never publish completion or leak a connection", async () => {
  for (const failAt of ["balances", "COMMIT"]) {
    const pool = new ScriptedPool(); pool.failAt = failAt; const kinds: string[] = [];
    await assert.rejects(async () => { for await (const frame of new PostgresInventoryQueryReader(pool).readInventoryOutput(read(pool))) kinds.push(frame.kind); });
    assert.equal(kinds.includes("complete"), false); assert.equal(pool.releases.length, 1); assert.equal(pool.releases[0] instanceof Error, failAt === "COMMIT"); assert.equal(stages(pool).includes("ROLLBACK"), failAt !== "COMMIT");
  }
  const canceled = new ScriptedPool(); canceled.count = 203; const iterator = new PostgresInventoryQueryReader(canceled).readInventoryOutput(read(canceled))[Symbol.asyncIterator]();
  await iterator.next(); await iterator.next(); await iterator.return?.(undefined); assert.equal(stages(canceled).filter(s => s === "output-products").length, 1); assert.equal(stages(canceled).at(-1), "ROLLBACK"); assert.deepEqual(canceled.releases, [undefined]);
  const controller = new AbortController(), late = new ScriptedPool(); late.afterQuery = stage => { if (stage === "COMMIT") controller.abort(); }; const kinds: string[] = [];
  await assert.rejects(async () => { for await (const frame of new PostgresInventoryQueryReader(late).readInventoryOutput(read(late, undefined, controller.signal))) kinds.push(frame.kind); }, code("INVENTORY_READ_ABORTED"));
  assert.equal(kinds.includes("complete"), false); assert.equal(stages(late).includes("ROLLBACK"), false); assert.deepEqual(late.releases, [undefined]);
  const broken = new ScriptedPool(); broken.failAt = "balances"; broken.failRollback = true;
  await assert.rejects(async () => { for await (const _ of new PostgresInventoryQueryReader(broken).readInventoryOutput(read(broken))) {} }, AggregateError);
  assert.equal(broken.releases.length, 1); assert.ok(broken.releases[0] instanceof Error);
  const incomplete = new ScriptedPool(); incomplete.count = 101; incomplete.transform = (stage, rows) => stage === "balances" ? rows.map(r => ({ ...r, quantity: "1" })) : rows;
  const seen: string[] = []; await assert.rejects(async () => { for await (const frame of new PostgresInventoryQueryReader(incomplete).readInventoryOutput(read(incomplete))) seen.push(frame.kind); }, code("INVENTORY_INTEGRITY_FAILED"));
  assert.equal(seen.includes("complete"), false); assert.equal(stages(incomplete).at(-1), "ROLLBACK");
});

test("inventory season array: verified current selection drives full-filter summary, bounded page and labels without scalar fallback or multiplied stock", async () => {
  const pool = new ScriptedPool(); pool.count = 102; let proofs = 0;
  const reader = new PostgresInventoryQueryReader(pool, { profile: "product-season-array-v1", assertVerified(target) { assert.equal(target, pool); proofs++; } });
  assert.equal(pool.connects, 0); assert.equal(proofs, 1);
  pool.transform = (stage, rows) => stage === "products" ? rows.map(row => ({ ...row, season_name: "夏、秋" })) : rows;
  const p = inventoryParameters(), selected = [inventoryId("season", 42), inventoryId("season", 43)],parameters = parseInventoryQuery({ ...p, page: 2, filter: { ...p.filter, seasons: selected.map(id => ({ id, label: "untrusted label" })) } });
  const result = await reader.readInventory(read(pool, parameters)); assert.equal(result.data.products.length, 2); assert.equal(result.data.exactTotalProducts, 102); assert.equal(result.data.allMatchesTotal.knownQuantity, "-204"); assert.equal(result.data.products[0]!.seasonLabel, "夏、秋");
  for (const stage of ["catalog-status", "products"]) {
    const call = pool.calls.find(c => c.sql.includes(`inventory:${stage}`))!; assert.deepEqual(call.values[6], selected); assert.ok(call.sql.includes("p.season_ids && $7::uuid[]")); assert.equal(/p\.season_id\s*=|coalesce\([^)]*season_ids/i.test(call.sql), false);
  }
  const balance = pool.calls.find(c => c.sql.includes("inventory:balances"))!;
  assert.deepEqual(balance.values[2], [100, 101].flatMap(n => [0, 1, 2].map(s => skuId(n, s))));
  assert.doesNotMatch(balance.sql, /season_ids|matched_products|filtered_skus/);
  const page = pool.calls.find(c => c.sql.includes("inventory:products"))!; assert.ok(page.sql.includes("string_agg(d.name,'、' ORDER BY d.display_order,d.id)") && page.sql.includes("WHERE d.id=ANY(p.season_ids)"));
  assert.deepEqual(stages(pool), ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "publication", "guards", "warehouses", "catalog-status", "products", "sizes", "skus", "balances", "COMMIT"]);
});

test("inventory season array: exact candidate count/page/membership use only current arrays and legacy SQL remains explicit without a verified host", async () => {
  const pool = new ScriptedPool(), seasonId = inventoryId("season", 42);
  pool.transform = (stage, rows) => stage === "candidates" ? [{ id: seasonId, label: "秋", disabled: null, parent_label: null }] : rows;
  const reader = new PostgresInventoryQueryReader(pool, { profile: "product-season-array-v1", assertVerified(target) { assert.equal(target, pool); } });
  const result = await reader.readCandidates(candidate(pool, { kind: "season", selectedIds: [inventoryId("season", 99)] })); assert.deepEqual(result.data.items, [{ id: seasonId, label: "秋" }]);
  const count = pool.calls.find(c => c.sql.includes("inventory:candidate-count"))!,page = pool.calls.find(c => c.sql.includes("inventory:candidates"))!,membership = pool.calls.find(c => c.sql.includes("inventory:candidate-integrity"))!;
  assert.ok(count.sql.includes("r.id = ANY(native.season_ids)") && page.sql.includes("r.id = ANY(native.season_ids)")); assert.ok(membership.sql.includes("native.season_ids && $9::uuid[]")); assert.deepEqual(membership.values[8], [seasonId]);
  assert.equal(pool.calls.some(c => /native\.season_id\s*=|coalesce\([^)]*season_ids/i.test(c.sql)), false); assert.equal(stages(pool).includes("catalog-status"), false);
  const legacy = new ScriptedPool(); await new PostgresInventoryQueryReader(legacy).readInventory(read(legacy));
  assert.ok(legacy.calls.find(c => c.sql.includes("inventory:products"))!.sql.includes("se.id = p.season_id")); assert.equal(legacy.calls.some(c => c.sql.includes("season_ids")), false);
});

test("D3 read outcome: inventory and candidates never roll back an attempted COMMIT", async () => {
  for (const candidates of [false, true]) {
    const pool = new ScriptedPool(); pool.failAt = "COMMIT";
    const reader = new PostgresInventoryQueryReader(pool);
    await assert.rejects(candidates ? reader.readCandidates(candidate(pool)) : reader.readInventory(read(pool)), /SYNTHETIC COMMIT failure/);
    assert.equal(stages(pool).at(-1), "COMMIT"); assert.ok(!stages(pool).includes("ROLLBACK"));
    assert.equal(pool.connects, 1); assert.equal(pool.releases.length, 1); assert.ok(pool.releases[0] instanceof Error);
  }
});
test("D3 read outcome: inventory and candidates abort after confirmed COMMIT without discarding the healthy connection", async () => {
  for (const candidates of [false, true]) {
    const pool = new ScriptedPool(); const controller = new AbortController();
    pool.afterQuery = stage => { if (stage === "COMMIT") controller.abort(); };
    const reader = new PostgresInventoryQueryReader(pool);
    await assert.rejects(candidates ? reader.readCandidates({ ...candidate(pool), signal: controller.signal }) : reader.readInventory(read(pool, undefined, controller.signal)), code("INVENTORY_READ_ABORTED"));
    assert.equal(stages(pool).at(-1), "COMMIT"); assert.ok(!stages(pool).includes("ROLLBACK"));
    assert.deepEqual(pool.releases, [undefined]);
  }
});

test("SYNTHETIC PG protocol: constructor is inert; one native RR read keeps negative, explicit zero, proven absence and nonexistent coordinates distinct", async () => {
  const pool = new ScriptedPool(); const reader = new PostgresInventoryQueryReader(pool); assert.equal(pool.connects, 0);
  const result = await reader.readInventory(read(pool)); const product = result.data.products[0]!;
  assert.equal(pool.connects, 1); assert.deepEqual(stages(pool), ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "publication", "guards", "warehouses", "catalog-status", "products", "sizes", "skus", "balances", "COMMIT"]);
  assert.deepEqual(pool.releases, [undefined]); assert.equal(result.readiness, "ready"); assert.ok(Object.isFrozen(result.data.products));
  assert.equal(result.readReference, result.data.readReference); assert.notEqual(result.readReference, batchId);
  assert.deepEqual(product.sizes.map(size => size.label), sizes.map(size => size.label));
  assert.equal(product.colorFits[0]!.fit.label, "Y版（修身）");
  assert.deepEqual(Object.values(product.colorFits[0]!.rows[0]!.cells), [
    { state: "known", skuId: skuId(0, 0), quantity: "-2" }, { state: "known", skuId: skuId(0, 1), quantity: "0" },
    { state: "known", skuId: skuId(0, 2), quantity: "0" }, { state: "not-applicable" }
  ]);
  assert.equal(product.total.knownQuantity, "-2"); assert.equal(result.data.allMatchesTotal.knownQuantity, "-2");
  assert.throws(() => new PostgresInventoryQueryReader({} as PgInventoryQueryPool), /explicit PostgreSQL pool/);
});

test("SYNTHETIC PG protocol: exact count/full-filter sum remain independent from stable bounded product pages and empty out-of-range page", async () => {
  const pool = new ScriptedPool(); pool.count = 103; const reader = new PostgresInventoryQueryReader(pool);
  for (const [page, length] of [[1, 100], [2, 3], [3, 0]] as const) {
    const result = await reader.readInventory(read(pool, parseInventoryQuery(inventoryParameters(page))));
    assert.equal(result.data.products.length, length); assert.equal(result.data.exactTotalProducts, 103); assert.equal(result.data.allMatchesTotal.knownQuantity, "-206");
  }
  const statusCalls = pool.calls.filter(call => call.sql.includes("inventory:catalog-status"));
  assert.equal(statusCalls.length, 3); assert.ok(statusCalls.every(call => !call.sql.includes("OFFSET") && !call.sql.includes("LIMIT")));
  const productCalls = pool.calls.filter(call => call.sql.includes("inventory:products"));
  assert.deepEqual(productCalls.map(call => call.values.slice(-2)), [[100, "0"], [100, "100"], [100, "200"]]);
  assert.ok(productCalls.every(call => call.sql.includes('ORDER BY p.product_code COLLATE "C", p.id LIMIT $9 OFFSET $10::bigint')));
  assert.deepEqual(pool.calls.filter(call => call.sql.includes("inventory:sizes")).map(call => (call.values[0] as string[]).length), [100, 3]);
  assert.equal(pool.calls.filter(call => call.sql.includes("inventory:balances")).length, 2);
});

test("SYNTHETIC PG protocol: warehouse filter narrows before native validation, summary, sparse page balance reads and display order", async () => {
  const pool = new ScriptedPool(); const second = { ...inventoryScope.warehouses[0]!, id: inventoryId("warehouse", 4), label: "Other native warehouse" };
  pool.scope = { ...inventoryScope, warehouses: [...inventoryScope.warehouses, second] };
  // All sparse fixture facts are held in second for this authorized narrowed read.
  pool.transform = (stage, rows) => stage === "balances" ? rows.map(row => ({ ...row, warehouse_id: second.id })) : rows;
  const input = parseInventoryQuery({ ...inventoryParameters(), filter: { ...inventoryParameters().filter, warehouses: [{ id: second.id, label: "IGNORED CLIENT LABEL" }] } });
  const result = await new PostgresInventoryQueryReader(pool).readInventory(read(pool, input));
  assert.deepEqual(result.data.warehouseLabels, [second.label]);
  for (const call of pool.calls.filter(call => ["warehouses", "catalog-status", "products", "balances"].some(stage => call.sql.includes(`inventory:${stage}`)))) {
    assert.deepEqual(call.values[0], [second.id]); assert.deepEqual(call.values[1], inventoryScope.hallIds);
  }
  assert.ok(!JSON.stringify(pool.calls).includes("IGNORED CLIENT LABEL"));
});

for (const [name, mutate, expected] of [
  ["no publication", (pool: ScriptedPool) => { pool.publication = []; }, "INVENTORY_NOT_READY"],
  ["missing guards", (pool: ScriptedPool) => { pool.guards = false; }, "INVENTORY_INTEGRITY_FAILED"],
  ["off-page unpublished SKU", (pool: ScriptedPool) => { pool.flags.uncovered_sku = true; }, "INVENTORY_NOT_READY"],
  ["unsupported deeper native category hierarchy", (pool: ScriptedPool) => { pool.flags.invalid_category_tree = true; }, "INVENTORY_INTEGRITY_FAILED"],
  ["off-page missing group sizes", (pool: ScriptedPool) => { pool.flags.missing_sizes = true; }, "INVENTORY_INTEGRITY_FAILED"],
  ["off-page SKU outside product size group", (pool: ScriptedPool) => { pool.flags.invalid_sku_size = true; }, "INVENTORY_INTEGRITY_FAILED"],
  ["off-page corrupt sparse balance", (pool: ScriptedPool) => { pool.flags.invalid_balance = true; }, "INVENTORY_INTEGRITY_FAILED"],
  ["stale native hall", (pool: ScriptedPool) => { pool.transform = (stage, rows) => stage === "warehouses" ? rows.map(row => ({ ...row, hall_id: inventoryId("hall", 999) })) : rows; }, "INVENTORY_INTEGRITY_FAILED"],
  ["unpublished warehouse", (pool: ScriptedPool) => { pool.transform = (stage, rows) => stage === "warehouses" ? rows.map(row => ({ ...row, published: false })) : rows; }, "INVENTORY_NOT_READY"]
] as const) test(`SYNTHETIC PG protocol: ${name} rejects entire snapshot, including an empty visible page`, async () => {
  const pool = new ScriptedPool(); mutate(pool);
  await assert.rejects(new PostgresInventoryQueryReader(pool).readInventory(read(pool, parseInventoryQuery(inventoryParameters(2)))), code(expected));
  assert.equal(stages(pool).at(-1), "ROLLBACK"); assert.ok(!stages(pool).includes("COMMIT")); assert.ok(!stages(pool).includes("products"));
});

test("SYNTHETIC PG protocol: no silent truncation of size, SKU or balance set queries", async () => {
  for (const [target, limit] of [["sizes", INVENTORY_READ_MAX_PAGE_SIZES], ["skus", INVENTORY_READ_MAX_PAGE_SKUS], ["balances", INVENTORY_READ_MAX_PAGE_BALANCES]] as const) {
    const pool = new ScriptedPool(); pool.transform = (stage, rows) => stage === target ? Array.from({ length: limit + 1 }, () => rows[0]!) : rows;
    await assert.rejects(new PostgresInventoryQueryReader(pool).readInventory(read(pool)), code("INVENTORY_READ_TOO_LARGE"));
    assert.equal(stages(pool).at(-1), "ROLLBACK");
    const query = pool.calls.find(call => call.sql.includes(`inventory:${target}`))!; assert.equal(query.values.at(-1), limit + 1);
  }
});

test("SYNTHETIC PG protocol: bounded fact rows cannot bypass the pre-allocation matrix work limit", async () => {
  const pool = new ScriptedPool();
  pool.transform = (stage, rows) => {
    if (stage === "sizes") return Array.from({ length: 1000 }, (_, n) => ({ product_id: productId(0), size_group_id: groupId,
      size_id: inventoryId("size", 30000 + n), size_name: `Native full size ${n}`, display_order: n }));
    if (stage === "skus") return Array.from({ length: 1000 }, (_, n) => ({ id: skuId(0, n), product_id: productId(0),
      color_id: inventoryId("color", 40000 + n), color_name: `Native color ${n}`, fit_id: fitId, fit_name: "Native fit", size_id: inventoryId("size", 30000) }));
    if (stage === "balances") return [];
    return rows;
  };
  await assert.rejects(new PostgresInventoryQueryReader(pool).readInventory(read(pool)), code("INVENTORY_READ_TOO_LARGE"));
  assert.equal(stages(pool).at(-1), "ROLLBACK");
});

test("SYNTHETIC PG protocol: corrupt page identity, duplicate SKU coordinate, missing sizes and invalid stock never become zero", async () => {
  for (const mutate of [
    (stage: string, rows: Row[]) => stage === "skus" ? [...rows, rows[0]!] : rows,
    (stage: string, rows: Row[]) => stage === "skus" ? rows.map((row, n) => n === 0 ? { ...row, size_id: inventoryId("size", 999) } : row) : rows,
    (stage: string, rows: Row[]) => stage === "sizes" ? [] : rows,
    (stage: string, rows: Row[]) => stage === "balances" ? rows.map((row, n) => n === 0 ? { ...row, last_operation_id: null } : row) : rows,
    (stage: string, rows: Row[]) => stage === "balances" ? rows.map((row, n) => n === 0 ? { ...row, quantity: "1.5" } : row) : rows
  ]) {
    const pool = new ScriptedPool(); pool.transform = mutate;
    await assert.rejects(new PostgresInventoryQueryReader(pool).readInventory(read(pool)));
    assert.equal(stages(pool).at(-1), "ROLLBACK"); assert.ok(!stages(pool).includes("COMMIT"));
  }
});

test("SYNTHETIC PG protocol: aggregate arithmetic exceeds signed bigint without narrowing individual native quantity strings", async () => {
  const pool = new ScriptedPool(); pool.count = 2; pool.negative = "9223372036854775807";
  const result = await new PostgresInventoryQueryReader(pool).readInventory(read(pool));
  assert.equal(result.data.allMatchesTotal.knownQuantity, "18446744073709551614");
  assert.equal(result.data.products[0]!.total.knownQuantity, pool.negative);
});

test("SYNTHETIC PG protocol: all identity filters are parameters in the full-filter count/summary and fit page queries", async () => {
  const pool = new ScriptedPool(); const p = inventoryParameters();
  const input = parseInventoryQuery({ ...p, filter: { ...p.filter, products: [{ id: productId(0), label: "not a fact" }],
    categories: [{ id: inventoryId("category", 40), label: "not a fact" }], suppliers: [{ id: inventoryId("supplier", 41), label: "not a fact" }],
    fits: [{ id: fitId, label: "not a fact" }], seasons: [{ id: inventoryId("season", 42), label: "not a fact" }] } });
  await new PostgresInventoryQueryReader(pool).readInventory(read(pool, input));
  const status = pool.calls.find(call => call.sql.includes("inventory:catalog-status"))!;
  assert.deepEqual(status.values.slice(2), [[productId(0)], [inventoryId("category", 40)], [inventoryId("supplier", 41)], [fitId], [inventoryId("season", 42)], batchId]);
  assert.deepEqual(pool.calls.find(call => call.sql.includes("inventory:skus"))!.values[1], [fitId]);
  assert.ok(!JSON.stringify(pool.calls).includes("not a fact"));
});

test("SYNTHETIC PG protocol: bounded candidates use same snapshot, literal parameterized search and no selectedIds grants or hidden selected page", async () => {
  const pool = new ScriptedPool(); const search = "%' OR TRUE --"; const selection = productId(999);
  const result = await new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool, { search, selectedIds: [selection] }));
  assert.equal(result.data.exactTotal, 1); assert.equal(result.data.items.length, 1);
  assert.deepEqual(stages(pool), ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "publication", "guards", "warehouses", "candidate-count", "candidates", "candidate-integrity", "COMMIT"]);
  const page = pool.calls.find(call => call.sql.includes("inventory:candidates"))!;
  assert.deepEqual(page.values.slice(-3), [search, 20, "0"]); assert.ok(!page.sql.includes(search)); assert.ok(!JSON.stringify(pool.calls).includes(selection));
  assert.ok(page.sql.includes("strpos(r.product_code, $9::text)"));
  const outside = new ScriptedPool();
  await assert.rejects(new PostgresInventoryQueryReader(outside).readCandidates(candidate(outside, { kind: "warehouse", selectedIds: [inventoryId("warehouse", 999)] })), code("FORBIDDEN"));
  assert.equal(outside.connects, 0);
});

test("SYNTHETIC PG protocol: candidate kinds select closed native relations, stable paging and native optional metadata", async () => {
  for (const kind of ["product", "category", "warehouse", "supplier", "fit", "season"] as const) {
    const pool = new ScriptedPool(); pool.transform = (stage, rows) => stage === "candidates" ? [{
      id: kind === "warehouse" ? inventoryScope.warehouses[0]!.id : inventoryId(kind, 80),
      label: kind === "warehouse" ? inventoryScope.warehouses[0]!.label : "Native candidate", disabled: kind === "season" || kind === "category" ? null : true,
      parent_label: kind === "category" ? "Native parent" : null, ...(kind === "category" ? { parent_id: inventoryId("category", 79), depth: 1, category_valid: true } : {}),
      ...(kind === "product" ? { code: "NATIVE", name: "Native candidate" } : {})
    }] : rows;
    const result = await new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool, { kind }));
    assert.equal(result.data.items[0]!.disabled, kind === "season" || kind === "category" ? undefined : true);
    assert.equal(result.data.items[0]!.parentLabel, kind === "category" ? "Native parent" : undefined);
    assert.equal(result.data.items[0]!.depth, kind === "category" ? 1 : undefined);
    assert.ok(pool.calls.find(call => call.sql.includes("inventory:candidates"))!.sql.includes("LIMIT $10 OFFSET $11::bigint"));
  }
});

test("SYNTHETIC PG protocol: candidate readiness uses only returned catalogue IDs and never broad stock predicates", async () => {
  for (const kind of ["product", "category", "warehouse", "supplier", "fit", "season"] as const) {
    const pool = new ScriptedPool(); pool.flags.invalid_balance = true;
    pool.transform = (stage, rows) => stage === "candidates" ? [{
      id: kind === "warehouse" ? inventoryScope.warehouses[0]!.id : inventoryId(kind, 80),
      label: kind === "warehouse" ? inventoryScope.warehouses[0]!.label : "Native candidate", disabled: null, parent_label: null,
      ...(kind === "category" ? { parent_id: null, depth: 0, category_valid: true } : {}),
      ...(kind === "product" ? { code: "NATIVE", name: "Native candidate" } : {})
    }] : rows;
    await new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool, { kind }));
    assert.ok(!stages(pool).includes("catalog-status"));
    assert.ok(pool.calls.every(call => !/\b(?:FROM|JOIN)\s+naijue_erp\.inventory_balance\b/.test(call.sql) && !call.sql.includes("sum(")));
    const pageIntegrity = pool.calls.find(call => call.sql.includes("inventory:candidate-integrity"));
    if (kind === "category" || kind === "warehouse") assert.equal(pageIntegrity, undefined);
    else assert.deepEqual(pageIntegrity!.values[8], [inventoryId(kind, 80)]);
  }
  const empty = new ScriptedPool();
  const result = await new PostgresInventoryQueryReader(empty).readCandidates(candidate(empty, { page: 2 }));
  assert.equal(result.data.exactTotal, 1); assert.deepEqual(result.data.items, []);
  assert.ok(!stages(empty).includes("candidate-integrity"));
});

test("SYNTHETIC PG protocol: returned invalid/unready candidate is rejected, never silently removed from an exact page", async () => {
  for (const [flag, expected] of [["uncovered_sku", "INVENTORY_NOT_READY"], ["missing_sizes", "INVENTORY_INTEGRITY_FAILED"], ["invalid_category_tree", "INVENTORY_INTEGRITY_FAILED"], ["invalid_sku_size", "INVENTORY_INTEGRITY_FAILED"]] as const) {
    const pool = new ScriptedPool(); pool.flags[flag] = true;
    await assert.rejects(new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool)), code(expected));
    assert.equal(stages(pool).at(-1), "ROLLBACK"); assert.ok(!stages(pool).includes("COMMIT"));
  }
  const categoryPool = new ScriptedPool(); categoryPool.transform = (stage, rows) => stage === "candidates" ? [{
    id: inventoryId("category", 80), label: "Invalid deeper/cyclic native category", disabled: null, parent_label: "Existing parent", depth: 1, category_valid: false
  }] : rows;
  await assert.rejects(new PostgresInventoryQueryReader(categoryPool).readCandidates(candidate(categoryPool, { kind: "category" })), code("INVENTORY_INTEGRITY_FAILED"));
  assert.equal(stages(categoryPool).at(-1), "ROLLBACK");
});

test("SYNTHETIC PG protocol: abort and failures roll back, uncertain COMMIT discards, rollback failure aggregates without retry", async () => {
  const before = new ScriptedPool(); const controller = new AbortController(); controller.abort();
  await assert.rejects(new PostgresInventoryQueryReader(before).readInventory(read(before, undefined, controller.signal)), code("INVENTORY_READ_ABORTED")); assert.equal(before.connects, 0);
  const mid = new ScriptedPool(); const midController = new AbortController(); mid.afterQuery = stage => { if (stage === "products") midController.abort(); };
  await assert.rejects(new PostgresInventoryQueryReader(mid).readInventory(read(mid, undefined, midController.signal)), code("INVENTORY_READ_ABORTED"));
  assert.equal(stages(mid).at(-1), "ROLLBACK"); assert.ok(!stages(mid).includes("sizes"));
  for (const stage of ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "catalog-status", "COMMIT"]) {
    const pool = new ScriptedPool(); pool.failAt = stage;
    await assert.rejects(new PostgresInventoryQueryReader(pool).readInventory(read(pool)), /SYNTHETIC/);
    assert.equal(pool.connects, 1); assert.equal(pool.releases.length, 1);
    assert.equal(pool.releases[0] instanceof Error, stage !== "catalog-status");
  }
  const rollback = new ScriptedPool(); rollback.failAt = "catalog-status"; rollback.failRollback = true;
  await assert.rejects(new PostgresInventoryQueryReader(rollback).readInventory(read(rollback)), AggregateError);
  assert.ok(rollback.releases[0] instanceof Error);
});

test("native page probes explicit cutoff keys as a deduplicated relation, not a scalar NOT IN subplan", async () => {
  const pool = new ScriptedPool();
  pool.count = 1;
  pool.transform = (stage, rows) => stage === "publication" ? [{ id: batchId, ready: true }] :
    stage === "catalog-status" ? rows.map(row => ({ ...row, quantity: "0", unknown_count: "0" })) : rows;
  const runtime = { profile: "EXACT27" as const, contract: "UNIFIED_ORDINARY_RUNTIME27_V1" as const, async assertReady() {} };
  const result = await new PostgresInventoryQueryReader(pool, null, undefined, null, runtime).readInventory(read(pool));
  assert.deepEqual(result.data.allMatchesTotal, { knownQuantity: "-2", unknownCells: 1, completeness: "incomplete" });
  const balance = pool.calls.find(call => call.sql.includes("inventory:balances"))!;
  assert.match(balance.sql, /page_explicit_cutoff_keys AS MATERIALIZED \(\s*SELECT DISTINCT target_id FROM explicit_cutoff_keys/);
  assert.match(balance.sql, /LEFT JOIN page_explicit_cutoff_keys explicit ON explicit.target_id=CASE\s*WHEN b.warehouse_id IS NULL AND cw.id IS NOT NULL AND cs.id IS NOT NULL\s*THEN naijue_erp.standard_inventory_key_id\(w.id,s.id\) END/);
  assert.match(balance.sql, /WHEN cw.id IS NOT NULL AND cs.id IS NOT NULL AND explicit.target_id IS NULL THEN 'EXPLICIT_ZERO'/);
  assert.doesNotMatch(balance.sql, /NOT IN \(SELECT target_id FROM explicit_cutoff_keys\)/);
  assert.ok(pool.calls.indexOf(balance) < pool.calls.findIndex(call => call.sql.includes("inventory:catalog-status")));
  assert.equal(stages(pool).at(-1), "COMMIT");
});

test("SOURCE CONTRACT ONLY: no global member/SKU preload, source-history reconcile, writes or application-side N+1", () => {
  const source = readFileSync(new URL("../adapters/postgres/src/inventory-query-reader.ts", import.meta.url), "utf8");
  assert.ok(!source.includes("readPublishedCutoffScope(")); assert.ok(!source.includes("sparseInventoryQuantity("));
  assert.ok(!/INSERT INTO|UPDATE naijue_erp|DELETE FROM/i.test(source));
  assert.match(source, /page_warehouses AS MATERIALIZED \(\s*SELECT id,hall_id FROM naijue_erp\.warehouse WHERE id=ANY\(\$1::uuid\[\]\) AND hall_id=ANY\(\$2::uuid\[\]\)/);
  assert.match(source, /page_skus AS MATERIALIZED \(\s*SELECT id,product_id,color_id,fit_id,size_id FROM naijue_erp\.sku WHERE id=ANY\(\$3::uuid\[\]\)/);
  assert.ok(source.includes("FROM page_warehouses w CROSS JOIN page_skus s"));
  assert.ok(source.includes("naijue_erp.standard_inventory_key_proof(w.id,s.id)"));
  assert.ok(source.includes("l.warehouse_id=w.id AND l.sku_id=s.id"));
  assert.ok(source.includes("FROM authorized_warehouses w CROSS JOIN stock_skus s"));
  assert.ok(source.includes("WHERE s.product_id = ANY($1::uuid[])"));
  assert.ok(source.includes("AND b.sku_id = ANY($3::uuid[])"));
  assert.ok(source.includes("FROM filtered_skus s WHERE NOT EXISTS"));
  const guards = readFileSync(new URL("../adapters/postgres/src/inventory-publication-guards.ts", import.meta.url), "utf8");
  assert.ok(guards.includes("required.table_name") && guards.includes("required.trigger_name"));
  assert.match(source, /import \{[^}]*\bGUARD_CAPABILITY\b[^}]*\} from "\.\/inventory-publication-guards\.ts";/);
  assert.ok(source.includes("query(GUARD_CAPABILITY)"));
  assert.ok(source.includes("ORDER BY b.id LIMIT 2"));
  assert.ok(source.includes("category.parent_id = ANY($4::uuid[])"));
  assert.ok(source.includes("WHERE parent.parent_id IS NOT NULL) AS invalid_category_tree"));
});

test("inventory category SQL contract: one positive-array predicate is shared by list/count/full summary and never multiplies parent+child products", async () => {
  const categories = [inventoryId("category", 40), inventoryId("category", 41)];
  for (const categoryIds of [[], categories]) {
    const pool = new ScriptedPool();
    const parameters = parseInventoryQuery({ ...inventoryParameters(), filter: { ...inventoryParameters().filter,
      categories: categoryIds.map(id => ({ id, label: "not a database fact" })) } });
    const result = await new PostgresInventoryQueryReader(pool).readInventory(read(pool, parameters));
    const queries = pool.calls.filter(call => ["catalog-status", "products"].some(stage => call.sql.includes(`inventory:${stage}`)));
    const prefix = (sql: string) => /WITH published_scope[\s\S]*?filtered_skus AS \([\s\S]*?\n\)/.exec(sql)?.[0];
    for (const call of queries) {
      assert.deepEqual(call.values[3], categoryIds); assert.deepEqual(call.values[0], inventoryScope.warehouses.map(row => row.id));
      assert.match(call.sql, /cardinality\(\$4::uuid\[\]\) = 0 OR p.category_id = ANY\(\$4::uuid\[\]\) OR EXISTS/);
      assert.match(call.sql, /category.parent_id = ANY\(\$4::uuid\[\]\)/);
      assert.equal(prefix(call.sql), prefix(queries[0]!.sql));
      assert.ok(!/unnest\(\$4|JOIN.*\$4|\$4::uuid IS NULL/.test(call.sql));
      assert.ok(!JSON.stringify(call.values).includes("not a database fact"));
    }
    const balance = pool.calls.find(call => call.sql.includes("inventory:balances"))!;
    assert.deepEqual(balance.values[0], inventoryScope.warehouses.map(row => row.id)); assert.deepEqual(balance.values[1], inventoryScope.hallIds);
    assert.deepEqual(balance.values[2], [skuId(0, 0), skuId(0, 1), skuId(0, 2)]);
    assert.doesNotMatch(balance.sql, /product_category|matched_products|filtered_skus/);
    assert.equal(result.data.exactTotalProducts, 1); assert.equal(result.data.products.length, 1);
    assert.equal(result.data.allMatchesTotal.knownQuantity, "-2");
  }
});

test("inventory candidate SQL contract: arrays and direct fields use the existing one-page query without eager details or per-row reads", async () => {
  const categories = [inventoryId("category", 40), inventoryId("category", 41)];
  const pool = new ScriptedPool();
  const result = await new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool, { categoryIds: categories }));
  const page = pool.calls.find(call => call.sql.includes("inventory:candidates"))!;
  assert.deepEqual(page.values[3], categories); assert.match(page.sql, /r.product_code AS code, r.name/);
  assert.deepEqual(result.data.items[0], { id: productId(0), label: "NATIVE-000000 Synthetic native product", code: "NATIVE-000000", name: "Synthetic native product", disabled: false });
  assert.equal(stages(pool).filter(stage => stage === "candidates").length, 1);
  assert.ok(pool.calls.every(call => !/retail_price|product_image|product-query|inventory:products/.test(call.sql)));
  for (const kind of ["category", "warehouse"] as const) {
    const p = new ScriptedPool(); p.transform = (stage, rows) => stage === "candidates" ? [{
      id: kind === "warehouse" ? inventoryScope.warehouses[0]!.id : inventoryId("category", 80),
      label: kind === "warehouse" ? inventoryScope.warehouses[0]!.label : "Native root", disabled: null, parent_label: null,
      ...(kind === "category" ? { parent_id: null, depth: 0, category_valid: true } : {}) }] : rows;
    await new PostgresInventoryQueryReader(p).readCandidates(candidate(p, { kind, categoryIds: categories }));
    const query = p.calls.find(call => call.sql.includes("inventory:candidates"))!;
    assert.deepEqual(query.values[3], []);
    if (kind === "category") assert.match(query.sql, /r.parent_id/);
  }
});

test("SYNTHETIC product search SQL contract: native system-item-code shares bounded count/page predicate; percent/underscore are literal and null grants no match", async () => {
  // Finite scripted model ONLY. This checks reader protocol plus the exact generated SQL shape;
  // it does not claim to execute PostgreSQL or verify deployed migration 0005.
  const rows = [
    { id: productId(0), code: "STYLE-A", name: "Shirt", system: "SYS_%_Match" },
    { id: productId(1), code: "STYLE-B", name: "Coat", system: null },
    { id: productId(2), code: "STYLE-C", name: "Pants", system: "SYSAXMatch" }
  ];
  class SearchPool extends ScriptedPool {
    override async query(sql: string, values: unknown[] = []): Promise<PgInventoryQueryResult> {
      const response = await super.query(sql, values);
      if (!/\/\* inventory:(candidate-count|candidates) \*\//.test(sql)) return response;
      assert.match(sql, /WHERE \(strpos\(r.product_code, \$9::text\) > 0 OR strpos\(r.name, \$9::text\) > 0 OR strpos\(r.system_item_code, \$9::text\) > 0\)/);
      assert.ok(!/\bI?LIKE\b|coalesce\(r.system_item_code|r.id::text/.test(sql));
      const search = values[8] as string;
      const matches = rows.filter(row => row.code.includes(search) || row.name.includes(search)
        || (row.system !== null && row.system.includes(search)));
      const result = sql.includes("inventory:candidate-count") ? [{ exact_total: String(matches.length) }]
        : matches.slice(Number(values[10]), Number(values[10]) + Number(values[9])).map(row => ({
          id: row.id, label: `${row.code} ${row.name}`, code: row.code, name: row.name, disabled: false, parent_label: null
        }));
      return { rows: result, rowCount: result.length };
    }
  }
  for (const [search, expected] of [["SYS_%_Match", [productId(0)]], ["%", [productId(0)]], ["_", [productId(0)]],
    ["SYS", [productId(0), productId(2)]], ["STYLE-B", [productId(1)]], ["Coat", [productId(1)]],
    ["not present", []], ["%' OR TRUE --", []], ["", rows.map(row => row.id)]] as const) {
    const pool = new SearchPool(); const categories = [inventoryId("category", 40)];
    const result = await new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool, { search, categoryIds: categories }));
    assert.deepEqual(result.data.items.map(row => row.id), expected); assert.equal(result.data.exactTotal, expected.length);
    const count = pool.calls.find(call => call.sql.includes("inventory:candidate-count"))!;
    const page = pool.calls.find(call => call.sql.includes("inventory:candidates"))!;
    const predicate = (sql: string) => /FROM naijue_erp.product r JOIN matched_products p ON p.id = r.id WHERE ([^\n]+)/.exec(sql)?.[1];
    assert.equal(predicate(count.sql), predicate(page.sql)); assert.ok(predicate(count.sql));
    assert.deepEqual(count.values, page.values.slice(0, 9)); assert.equal(count.values[8], search);
    assert.deepEqual(page.values.slice(-2), [20, "0"]); assert.deepEqual(page.values[3], categories);
    assert.deepEqual(page.values[0], inventoryScope.warehouses.map(row => row.id)); assert.deepEqual(page.values[1], inventoryScope.hallIds);
    assert.match(page.sql, /ORDER BY r.product_code COLLATE "C", r.id LIMIT \$10 OFFSET \$11::bigint/);
    if (search.length > 1) assert.ok(!page.sql.includes(search));
    assert.equal(stages(pool).filter(stage => stage === "candidates").length, 1);
  }
  for (const search of [null, 123, {}, "bad\u0000text", "x".repeat(201)]) {
    const pool = new SearchPool();
    await assert.rejects(() => new PostgresInventoryQueryReader(pool).readCandidates({
      actor: inventoryActor, scope: inventoryScope, signal: new AbortController().signal,
      parameters: { ...candidateParameters(), search } as unknown as InventoryCandidateQuery
    }), code("INVALID_INVENTORY_INPUT")); assert.equal(pool.connects, 0);
  }
});


test("inventory qualification set: same-filter pages1and2 keep whole-range authority with one aggregate decision query instead of1000-key roundtrips", async () => {
  const pool = nativeKeyPool(667, 2001), reader = new PostgresInventoryQueryReader(pool, null, nativeReadRuntime(pool));
  const first = await reader.readInventory(read(pool));
  const second = await reader.readInventory(read(pool, parseInventoryQuery(inventoryParameters(2))));
  assert.equal(first.data.exactTotalProducts, 667); assert.equal(second.data.exactTotalProducts, 667);
  assert.deepEqual(first.data.allMatchesTotal, second.data.allMatchesTotal); assert.equal(first.data.allMatchesTotal.knownQuantity, "-1334");
  const qualification = pool.calls.filter(call => call.sql.includes("inventory:additional-sku-qualification"));
  assert.equal(qualification.length, 2); assert.equal(stages(pool).includes("additional-skus"), false);
  assert.ok(qualification.every(call => call.sql.includes("LEFT JOIN LATERAL naijue_erp.inventory_key_admission") && call.sql.includes("a ON true") && call.sql.includes("FROM filtered_skus") && call.sql.includes(") IS TRUE)") && !/LIMIT|OFFSET/.test(call.sql)));
  assert.equal(stages(pool).filter(stage => stage === "keys").length, 0);
  for (const sequence of [stages(pool).slice(0, stages(pool).indexOf("COMMIT") + 1), stages(pool).slice(stages(pool).indexOf("COMMIT") + 1)]) assert.ok(sequence.indexOf("warehouses") < sequence.indexOf("catalog-status") && sequence.indexOf("additional-sku-qualification") < sequence.indexOf("products"));
});
test("inventory qualification set: off-page invalid or missing decisions reject full totals without cache or current-page narrowing", async () => {
  for (const alter of [(rows: Row[]) => rows.map(row => ({ ...row, all_admitted: false })), (rows: Row[]) => rows.map(row => ({ ...row, decision_count: "2000" }))]) {
    const pool = nativeKeyPool(667, 2001); pool.transform = (stage, rows) => stage === "additional-sku-qualification" ? alter(rows) : rows;
    await assert.rejects(new PostgresInventoryQueryReader(pool, null, nativeReadRuntime(pool)).readInventory(read(pool)), error => error instanceof DomainError && ["INVENTORY_NOT_READY", "INVENTORY_INTEGRITY_FAILED"].includes(error.code));
    assert.equal(stages(pool).includes("products"), false); assert.equal(stages(pool).at(-1), "ROLLBACK");
  }
});
test("inventory qualification set: returned candidate relation uses its own exact ID scope and legacy runtime cannot call the new qualification read", async () => {
  const pool = nativeKeyPool(2, 3); const result = await new PostgresInventoryQueryReader(pool, null, nativeReadRuntime(pool)).readCandidates(candidate(pool, { selectedIds: [productId(999)] }));
  assert.equal(result.data.items.length, 1); const query = pool.calls.find(call => call.sql.includes("inventory:additional-sku-qualification"))!;
  assert.deepEqual(query.values[8], [productId(0)]); assert.equal(query.values[9], pool.scope.warehouses[0]!.id);
  assert.ok(query.sql.includes("FROM candidate_skus s") && query.sql.includes("inventory_key_admission($10::uuid,s.id)")); assert.equal(stages(pool).includes("balances"), false);
  const legacy = nativeKeyPool(2, 3); await assert.rejects(new PostgresInventoryQueryReader(legacy).readCandidates(candidate(legacy)), code("INVENTORY_NOT_READY"));
  assert.equal(stages(legacy).includes("additional-sku-qualification"), false); assert.equal(stages(legacy).at(-1), "ROLLBACK");
});

for (const pageSize of [100, 200, 500] as const) test(`inventory page assembly model: ${pageSize} products retain full groups and53 authorized warehouses`, async t => {
  for (const page of [1, 2]) {
    const pool = new ScriptedPool(); pool.count = 731;
    pool.scope = { hallIds: inventoryScope.hallIds, warehouses: Array.from({ length: 53 }, (_, n) => ({ id: inventoryId("warehouse", 200000 + n), hallId: inventoryScope.hallIds[0]!, label: `Native warehouse ${n}` })) };
    const productNumber = (value: unknown) => Number(String(value).slice(-12)) - 1000;
    const sourceSizes = (n: number) => Array.from({ length: 6 }, (_, s) => ({ id: inventoryId("size", 300000 + (n % 2) * 6 + s), label: `Complete group${n % 2} size${s}` }));
    const actualSku = (n: number, v: number, s: number) => inventoryId("sku", 50000 + n * 8 + v * 4 + s);
    pool.transform = (stage, rows) => {
      if (stage === "products") return rows.map(row => ({ ...row, size_group_id: inventoryId("sizeGroup", 30 + productNumber(row.id) % 2), size_group_name: `Complete group${productNumber(row.id) % 2}` }));
      if (stage === "sizes") return (pool.calls.at(-1)!.values[0] as string[]).flatMap(product => {
        const n = productNumber(product); return sourceSizes(n).map((size, s) => ({ product_id: product, size_group_id: inventoryId("sizeGroup", 30 + n % 2), size_id: size.id, size_name: size.label, display_order: s }));
      });
      if (stage === "skus") return (pool.calls.at(-1)!.values[0] as string[]).flatMap(product => {
        const n = productNumber(product); return [0, 1].flatMap(v => sourceSizes(n).slice(0, 4).map(size => ({ id: actualSku(n, v, sourceSizes(n).findIndex(s => s.id === size.id)), product_id: product,
          color_id: colorId, fit_id: inventoryId("fit", 21 + v), size_id: size.id, color_name: "Native color", fit_name: `Native fit${v}` })));
      });
      if (stage === "balances") return (pool.calls.findLast(call => call.sql.includes("inventory:skus"))!.values[0] as string[]).flatMap(product => {
        const n = productNumber(product); return [-3, 1].map((quantity, w) => ({ warehouse_id: pool.scope.warehouses[w]!.id, sku_id: actualSku(n, 0, 0), quantity: String(quantity), version: 1, last_operation_id: inventoryId("operation", 990 + n) }));
      });
      return rows;
    };
    const input = parseInventoryQuery({ ...inventoryParameters(page), pageSize });
    const started = performance.now(), snapshot = await new PostgresInventoryQueryReader(pool).readInventory(read(pool, input)), readMs = performance.now() - started;
    const encodeStarted = performance.now(), bytes = Buffer.byteLength(JSON.stringify(snapshot.data)), encodeMs = performance.now() - encodeStarted;
    assert.equal(snapshot.data.exactTotalProducts, 731); assert.equal(snapshot.data.allMatchesTotal.knownQuantity, "-1462");
    assert.equal(snapshot.data.products.length, Math.min(pageSize, 731 - (page - 1) * pageSize));
    for (const product of snapshot.data.products) {
      assert.equal(product.sizes.length, 6); assert.equal(product.colorFits.length, 2); assert.equal(product.total.knownQuantity, "-2");
      for (const variant of product.colorFits) {
        assert.equal(variant.rows.length, 53);
        for (const row of variant.rows) {
          assert.equal(Object.keys(row.cells).length, 6); assert.equal(row.cells[product.sizes[4]!.id]!.state, "not-applicable"); assert.equal(row.cells[product.sizes[5]!.id]!.state, "not-applicable");
        }
      }
      assert.equal(product.colorFits[0]!.rows[0]!.cells[product.sizes[0]!.id]!.state, "known");
      assert.deepEqual(product.colorFits[0]!.rows[0]!.cells[product.sizes[0]!.id], { state: "known", skuId: actualSku(productNumber(product.id), 0, 0), quantity: "-3" });
      assert.deepEqual(product.colorFits[1]!.rows[52]!.cells[product.sizes[0]!.id], { state: "known", skuId: actualSku(productNumber(product.id), 1, 0), quantity: "0" });
    }
    for (const stage of ["catalog-status", "products", "sizes", "skus", "balances"]) assert.equal(stages(pool).filter(s => s === stage).length, 1);
    assert.equal(pool.connects, 1); assert.deepEqual(pool.releases, [undefined]); assert.equal(stages(pool).at(-1), "COMMIT");
    t.diagnostic(JSON.stringify({ evidence: "SYNTHETIC_PROTOCOL_MODEL_NOT_PG_OR_NETWORK", pageSize, page, products: snapshot.data.products.length, warehouses: 53, sizes: 6, variants: 2, readMs, encodeMs, jsonBytes: bytes, factQueries: 3 }));
  }
});

test("inventory page balance batch: reuse exact page SKU identities and authorized warehouse intersection without re-scanning full filters", async () => {
  const pool = new ScriptedPool(); pool.count = 731;
  const input = parseInventoryQuery({ ...inventoryParameters(2), pageSize: 200 });
  const result = await new PostgresInventoryQueryReader(pool).readInventory(read(pool, input));
  const balance = pool.calls.find(call => call.sql.includes("inventory:balances"))!, sku = pool.calls.find(call => call.sql.includes("inventory:skus"))!;
  assert.equal(result.data.exactTotalProducts, 731); assert.equal(result.data.allMatchesTotal.knownQuantity, "-1462");
  assert.doesNotMatch(balance.sql, /matched_products|filtered_skus|product_category|supplier_id|season_id/);
  assert.match(balance.sql, /JOIN naijue_erp.warehouse w ON w.id = b.warehouse_id/);
  assert.match(balance.sql, /w.id = ANY\(\$1::uuid\[\]\) AND w.hall_id = ANY\(\$2::uuid\[\]\)/);
  assert.match(balance.sql, /b.sku_id = ANY\(\$3::uuid\[\]\)/);
  assert.match(balance.sql, /ORDER BY b.warehouse_id, b.sku_id LIMIT \$4/);
  assert.deepEqual(balance.values, [pool.scope.warehouses.map(w => w.id), pool.scope.hallIds,
    (sku.values[0] as string[]).flatMap(product => [0, 1, 2].map(s => skuId(Number(product.slice(-12)) - 1000, s))), INVENTORY_READ_MAX_PAGE_BALANCES + 1]);
  assert.equal(pool.calls.filter(call => call.sql.includes("inventory:balances")).length, 1);
  const status = pool.calls.find(call => call.sql.includes("inventory:catalog-status"))!;
  assert.match(status.sql, /matched_products/); assert.doesNotMatch(status.sql, /LIMIT|OFFSET/);
});

test("inventory assembly CPU397: exact mixed-sign row, variant, product and size totals stay independent", async () => {
  const pool = new ScriptedPool(); pool.count = 2; pool.negative = "0";
  pool.scope = { hallIds: inventoryScope.hallIds, warehouses: [inventoryScope.warehouses[0]!,
    { id: inventoryId("warehouse", 4), hallId: inventoryScope.hallIds[0]!, label: "Second native warehouse" }] };
  const maximum = 9223372036854775807n;
  const values = [[[maximum, 2n], [-maximum, 3n]], [[7n, -4n], [8n, -6n]]];
  const actualSku = (n: number, variant: number, size: number) => inventoryId("sku", 60000 + n * 8 + variant * 4 + size);
  pool.transform = (stage, rows) => {
    if (stage === "skus") return (pool.calls.at(-1)!.values[0] as string[]).flatMap(product => {
      const n = Number(product.slice(-12)) - 1000;
      return [0, 1].flatMap(v => sizes.slice(0, 3).map((size, s) => ({ id: actualSku(n, v, s), product_id: product,
        color_id: colorId, fit_id: inventoryId("fit", 21 + v), size_id: size.id, color_name: "Native color", fit_name: `Native fit${v}` })));
    });
    if (stage === "balances") return [0, 1].flatMap(n => [0, 1].flatMap(v => [0, 1].flatMap(w => [0, 1].map(s => ({
      warehouse_id: pool.scope.warehouses[w]!.id, sku_id: actualSku(n, v, s),
      quantity: (values[v]![w]![s]! * (n === 0 ? 1n : -1n)).toString(), version: 1, last_operation_id: inventoryId("operation", 990 + n)
    })))));
    return rows;
  };
  const snapshot = await new PostgresInventoryQueryReader(pool).readInventory(read(pool));
  assert.equal(snapshot.data.allMatchesTotal.knownQuantity, "0");
  for (const [n, product] of snapshot.data.products.entries()) {
    const sign = n === 0 ? 1n : -1n;
    assert.deepEqual(Object.keys(product.sizeTotals), sizes.map(size => size.id));
    assert.equal(product.total.knownQuantity, (10n * sign).toString());
    assert.deepEqual(sizes.map(size => product.sizeTotals[size.id]!.knownQuantity), [15n * sign, -5n * sign, 0n, 0n].map(String));
    for (const [v, variant] of product.colorFits.entries()) {
      assert.equal(variant.total.knownQuantity, (5n * sign).toString());
      assert.deepEqual(sizes.map(size => variant.sizeTotals[size.id]!.knownQuantity), (v === 0 ? [0n, 5n * sign, 0n, 0n] : [15n * sign, -10n * sign, 0n, 0n]).map(String));
      for (const [w, row] of variant.rows.entries()) {
        assert.equal(row.total.knownQuantity, ((values[v]![w]![0]! + values[v]![w]![1]!) * sign).toString());
        assert.deepEqual(row.cells[sizes[2]!.id], { state: "known", skuId: actualSku(n, v, 2), quantity: "0" });
        assert.deepEqual(row.cells[sizes[3]!.id], { state: "not-applicable" });
      }
    }
  }
  assert.equal(stages(pool).at(-1), "COMMIT"); assert.deepEqual(pool.releases, [undefined]);
});

// Protocol-only retained category regression; does not issue a production capability.
const retainedCategoryProof = (pool: ScriptedPool) => ({ profile: "catalogue-retained-delete-v22" as const,
  assertVerified(target: unknown) { assert.equal(target, pool); } });
test("retained inventory category SQL excludes deleted B after A moves under C; legacy remains column-free", async () => {
  for (const enabled of [false, true]) {
    const pool = new ScriptedPool();
    const reader = new PostgresInventoryQueryReader(pool, null, undefined, enabled ? retainedCategoryProof(pool) : null);
    await reader.readInventory(read(pool));
    for await (const _ of reader.readInventoryOutput(read(pool))) {}
    const sqls = pool.calls.filter(c => c.sql.includes("inventory:catalog-status")).map(c => c.sql);
    assert.equal(sqls.length, 2);
    for (const sql of sqls) {
      assert.equal(sql.includes("child.deleted_at IS NULL"), enabled);
      assert.equal(sql.includes("parent.deleted_at IS NOT NULL"), enabled);
      if (enabled) { assert.match(sql, /LEFT JOIN naijue_erp.product_category parent/); assert.match(sql, /parent.id IS NULL OR parent.deleted_at IS NOT NULL OR parent.parent_id IS NOT NULL/); }
      else assert.equal(sql.includes(".deleted_at"), false);
    }
  }
});

test("retained category candidates filter deleted rows in count/page and validate live parent; malformed proof refused", async () => {
 for(const enabled of [false,true]){
  const pool=new ScriptedPool(); pool.transform=(stage,rows)=>stage==='candidates'?[{id:inventoryId('category',80),label:'Active A',parent_id:inventoryId('category',81),disabled:null,parent_label:'Active C',depth:1,category_valid:true}]:rows;
  await new PostgresInventoryQueryReader(pool,null,undefined,enabled?retainedCategoryProof(pool):null).readCandidates(candidate(pool, { kind: "category" }));
  const calls=pool.calls.filter(c=>/inventory:candidate-count|inventory:candidates/.test(c.sql));assert.equal(calls.length,2);
  for(const c of calls)assert.equal(c.sql.includes('r.deleted_at IS NULL'),enabled);
  assert.equal(calls.some(c=>c.sql.includes('parent.deleted_at IS NULL')),enabled);
 }
 const pool=new ScriptedPool();
 for(const proof of [true,{profile:'wrong',assertVerified(){}},{profile:'catalogue-retained-delete-v22',async assertVerified(){}},{profile:'catalogue-retained-delete-v22',assertVerified(){return true;}},retainedCategoryProof(new ScriptedPool())])
  assert.throws(()=>new PostgresInventoryQueryReader(pool,null,undefined,proof as never));
});

test("retained active missing/deleted/deep parent remains an integrity rejection with rollback",async()=>{
 for(const fault of ['missing parent','deleted parent','third level']){
  const pool=new ScriptedPool();pool.flags.invalid_category_tree=true;
  await assert.rejects(new PostgresInventoryQueryReader(pool,null,undefined,retainedCategoryProof(pool)).readInventory(read(pool)),code('INVENTORY_INTEGRITY_FAILED'),fault);
  assert.equal(stages(pool).at(-1),'ROLLBACK');assert.equal(stages(pool).includes('COMMIT'),false);
 }
});

test('SCRIPTED current 27 inventory keeps missing balance unknown and existing zero exact without reading source rows', async () => {
 const pool = new ScriptedPool(); pool.transform = (stage, rows) => stage === 'publication' ? [{id:batchId,ready:true}] : stage === 'catalog-status' ? rows.map(r => ({...r,quantity:'0',unknown_count:'0'})) : rows;
 const runtime = {profile:'EXACT27' as const,contract:'UNIFIED_ORDINARY_RUNTIME27_V1' as const,async assertReady(client:object,purpose:'ORDINARY_DOCUMENT_READ'){assert.equal(client,pool);assert.equal(purpose,'ORDINARY_DOCUMENT_READ');}};
 const result = await new PostgresInventoryQueryReader(pool,null,undefined,null,runtime).readInventory(read(pool));
 const cells = result.data.products[0]!.colorFits[0]!.rows[0]!.cells;
 assert.deepEqual(cells[sizes[1]!.id], {state:'known',skuId:skuId(0,1),quantity:'0'});
 assert.deepEqual(cells[sizes[2]!.id], {state:'unknown',skuId:skuId(0,2)});
 assert.deepEqual(result.data.allMatchesTotal,{knownQuantity:'-2',unknownCells:1,completeness:'incomplete'});
 const sql = pool.calls.map(c=>c.sql).join('\n');
 assert.doesNotMatch(sql,/naijue_erp\.import_source_row|inventory_key_admission|source_record_hash|source_file_ref/i);
 assert.match(sql,/r.source_entity_type='STANDARD_BASELINE_APPROVAL'.*FINAL_BASELINE_SCOPE_V1/);
 assert.match(sql,/SELECT target_id FROM explicit_cutoff_keys/);
 assert.match(sql,/standard_business_ready\(\)/);
});

test('SCRIPTED current 27 candidates and complete output use native facts without source row queries', async () => {
 for (const mode of ['candidates','output'] as const) {
  const pool=new ScriptedPool(); pool.transform=(stage, rows)=>stage==='publication'?[{id:batchId,ready:true}]:stage==='catalog-status'?rows.map(r=>({...r,unknown_count:'1'})):rows;
  const runtime={profile:'EXACT27' as const,contract:'UNIFIED_ORDINARY_RUNTIME27_V1' as const,async assertReady(client:object){assert.equal(client,pool);}};
  const reader=new PostgresInventoryQueryReader(pool,null,undefined,null,runtime);
  if(mode==='candidates') assert.equal((await reader.readCandidates(candidate(pool))).data.items.length,1);
  else {const frames=[];for await (const frame of reader.readInventoryOutput(read(pool))) frames.push(frame); const last=frames.at(-1);assert.equal(last?.kind,'complete');if(!last||last.kind!=='complete')throw new Error('Complete output required');assert.deepEqual(last.allMatchesTotal,{knownQuantity:'-2',unknownCells:1,completeness:'incomplete'});}
  const sql=pool.calls.map(c=>c.sql).join('\n');
  assert.doesNotMatch(sql,/naijue_erp\.import_source_row|inventory_key_admission|source_record_hash|source_file_ref/i);
  if(mode==='candidates') assert.doesNotMatch(sql,/naijue_erp\.import_record/i);
  else assert.match(sql,/SELECT target_id FROM explicit_cutoff_keys/);
 }
});

test('SCRIPTED current 27 inventory rejects invalid readiness and contradictory full-scope unknown counts', async () => {
 const runtime={profile:'EXACT27' as const,contract:'UNIFIED_ORDINARY_RUNTIME27_V1' as const,async assertReady(){}};
 for (const change of ['unpublished','bad-count'] as const) {
  const pool=new ScriptedPool(); pool.transform=(stage,rows)=>stage==='publication'?[{id:batchId,ready:change!=='unpublished'}]:stage==='catalog-status'?rows.map(r=>({...r,unknown_count:'-1'})):rows;
  await assert.rejects(new PostgresInventoryQueryReader(pool,null,undefined,null,runtime).readInventory(read(pool)));
  assert.equal(stages(pool).at(-1),'ROLLBACK');
 }
});

test('SCRIPTED current 27 carries unknown counts across authorized warehouses while preserving known negative and zero', async()=>{
 const pool=new ScriptedPool(); pool.scope={hallIds:inventoryScope.hallIds,warehouses:[...inventoryScope.warehouses,{id:inventoryId('warehouse',4),hallId:inventoryScope.hallIds[0]!,label:'SYNTHETIC SECOND'}]};
 pool.transform=(stage,rows)=>stage==='publication'?[{id:batchId,ready:true}]:stage==='catalog-status'?rows.map(r=>({...r,quantity:'0',unknown_count:'0'})):rows;
 const runtime={profile:'EXACT27' as const,contract:'UNIFIED_ORDINARY_RUNTIME27_V1' as const,async assertReady(){}};
 const result=await new PostgresInventoryQueryReader(pool,null,undefined,null,runtime).readInventory(read(pool));
 const group=result.data.products[0]!.colorFits[0]!;
 assert.deepEqual(group.rows[0]!.total,{knownQuantity:'-2',unknownCells:1,completeness:'incomplete'});
 assert.deepEqual(group.rows[1]!.total,{knownQuantity:'0',unknownCells:3,completeness:'incomplete'});
 assert.deepEqual(group.sizeTotals[sizes[1]!.id],{knownQuantity:'0',unknownCells:1,completeness:'incomplete'});
 assert.deepEqual(result.data.allMatchesTotal,{knownQuantity:'-2',unknownCells:4,completeness:'incomplete'});
});

test('SCRIPTED end-to-end V27 unknown passes backend DTO, web response, stream, workbook and print without becoming zero', async()=>{
 const {inventoryResponse}=await import('../apps/web/src/transport/response-validation.ts');
 const {emptyInventoryFilter}=await import('../apps/web/src/inventory/contracts.ts');
 const {createInventoryOutputReader,inventoryWorkbookRows,createInventoryPrintHtml}=await import('../apps/web/src/inventory/output-adapter.ts');
 const pool=new ScriptedPool();pool.transform=(stage,rows,values)=>stage==='publication'?[{id:batchId,ready:true}]:stage==='catalog-status'?rows.map(r=>({...r,quantity:values?.length===9?'0':r.quantity,unknown_count:values?.length===9?'0':'1'})):rows;
 const runtime={profile:'EXACT27' as const,contract:'UNIFIED_ORDINARY_RUNTIME27_V1' as const,async assertReady(){}};
 const reader=new PostgresInventoryQueryReader(pool,null,undefined,null,runtime), filter=emptyInventoryFilter();
 const page=await reader.readInventory(read(pool));const web=inventoryResponse(page.data,{filter,page:1,pageSize:100});
 assert.deepEqual(web.products[0]!.colorFits[0]!.rows[0]!.cells[sizes[2]!.id],{state:'unknown',skuId:skuId(0,2)});
 const frames=[];for await(const frame of reader.readInventoryOutput(read(pool)))frames.push(frame);
 const bytes=new TextEncoder().encode(frames.map(v=>JSON.stringify(v)).join('\n')+'\n');
 const output=createInventoryOutputReader({origin:'https://synthetic.invalid',basePath:'/api',fetch:async()=>new Response(bytes,{headers:{'content-type':'application/x-ndjson'}})});
 const data=await output.readOutput({parameters:filter,signal:new AbortController().signal,identity:{accountId:inventoryActor.accountId,sessionRevision:'1',permissionRevision:'1'},routeInstanceId:'synthetic',entityId:null});
 assert.deepEqual(data.allMatchesTotal,{knownQuantity:'-2',unknownCells:1,completeness:'incomplete'});
 const settings={category:true,supplier:false,fit:false,sizeGroup:true,season:false,subtotal:true,total:true,sizeDescription:true};
 const rows=inventoryWorkbookRows(data,filter,settings),html=createInventoryPrintHtml(data,filter,settings);
 assert.ok(rows.some(row=>row.some(cell=>cell.includes('未知'))));assert.ok(html.includes('未知'));assert.ok(rows.some(row=>row.includes('0')));
});

test('SCRIPTED V27 exact sparse-zero proof feeds page and all-filter totals without broad dimension admission',async()=>{
 const pool=new ScriptedPool();pool.transform=(stage,rows)=>stage==='publication'?[{id:batchId,ready:true}]:stage==='catalog-status'?rows.map(r=>({...r,quantity:'0',unknown_count:'0'})):stage==='balances'?rows.map(r=>r.balance_present?r:{...r,zero_proof_state:'EXPLICIT_ZERO'}):rows;
 const runtime={profile:'EXACT27' as const,contract:'UNIFIED_ORDINARY_RUNTIME27_V1' as const,async assertReady(){}};const result=await new PostgresInventoryQueryReader(pool,null,undefined,null,runtime).readInventory(read(pool));assert.deepEqual(result.data.products[0]!.colorFits[0]!.rows[0]!.cells[sizes[2]!.id],{state:'known',skuId:skuId(0,2),quantity:'0'});assert.deepEqual(result.data.allMatchesTotal,{knownQuantity:'-2',unknownCells:0,completeness:'complete'});for(const c of pool.calls.filter(c=>/inventory:catalog-status|inventory:balances/.test(c.sql))){assert.match(c.sql,/standard_inventory_key_proof\((?:w.id,s.id|warehouse_id,sku_id)\)/);assert.doesNotMatch(c.sql,/inventory_key_admission/);}
 for(const fault of ['NONZERO','BROKEN','ledger']){const bad=new ScriptedPool();bad.transform=(stage,rows)=>stage==='publication'?[{id:batchId,ready:true}]:stage==='catalog-status'?rows.map(r=>({...r,unknown_count:'1'})):stage==='balances'?rows.map(r=>r.balance_present?r:{...r,zero_proof_state:fault==='ledger'?'EXPLICIT_ZERO':fault,ledger_present:fault==='ledger'}):rows;await assert.rejects(new PostgresInventoryQueryReader(bad,null,undefined,null,runtime).readInventory(read(bad)),code('INVENTORY_INTEGRITY_FAILED'));assert.equal(stages(bad).at(-1),'ROLLBACK');}
});

test("EXACT27 page and remainder form a disjoint complete stock proof in one snapshot", async()=>{
 const pool=new ScriptedPool(); pool.count=101;
 pool.transform=(stage,rows)=>stage==="publication"?[{id:batchId,ready:true}]:stage==="catalog-status"?
   rows.map(r=>({...r,quantity:"-2",unknown_count:"1"})):rows;
 const runtime={profile:"EXACT27" as const,contract:"UNIFIED_ORDINARY_RUNTIME27_V1" as const,async assertReady(){}};
 const reader=new PostgresInventoryQueryReader(pool,null,undefined,null,runtime);
 const result=await reader.readInventory(read(pool));assert.equal(result.data.products.length,100);
 assert.deepEqual(result.data.allMatchesTotal,{knownQuantity:"-202",unknownCells:101,completeness:"incomplete"});
 const page=pool.calls.find(c=>c.sql.includes("inventory:balances"))!;
 const rest=pool.calls.find(c=>c.sql.includes("inventory:catalog-status"))!;
 assert.ok(pool.calls.indexOf(page)<pool.calls.indexOf(rest));
 assert.match(rest.sql,/WHERE NOT \(s.id = ANY\(\$9::uuid\[\]\)\)/);
 assert.deepEqual(rest.values[8],page.values[2]);
 assert.equal((page.values[2] as unknown[]).length,300);
 for(const fault of ["missing","repeated"]) {
  const bad=new ScriptedPool();
  bad.transform=(stage,rows)=>stage==="publication"?[{id:batchId,ready:true}]:
    stage==="balances"?(fault==="missing"?rows.slice(1):[rows.at(-1)!,...rows.slice(1)]):rows;
  await assert.rejects(readerFor(bad).readInventory(read(bad)),code("INVENTORY_INTEGRITY_FAILED"),fault);
  assert.equal(stages(bad).at(-1),"ROLLBACK");
 }
 function readerFor(p: ScriptedPool){return new PostgresInventoryQueryReader(p,null,undefined,null,runtime);}
});

test("EXACT27 groups keep full stock totals and page rows in the same snapshot", async () => {
 const pool=new ScriptedPool();
 pool.count=101;
 const hallId=inventoryScope.hallIds[0]!;
 const warehouses=Array.from({length:19},(_,i)=>({id:inventoryId("warehouse",200+i),hallId,label:"Warehouse "+i}));
 pool.scope={...inventoryScope,warehouses};
 pool.transform=(stage,rows,values)=>stage==="publication"?[{id:batchId,ready:true}]:
   stage==="catalog-status"?rows.map(row=>({...row,quantity:(values![0] as string[]).length===18?"-7":"4",unknown_count:"1"})):rows;
 const runtime={profile:"EXACT27" as const,contract:"UNIFIED_ORDINARY_RUNTIME27_V1" as const,async assertReady(){}};
 const result=await new PostgresInventoryQueryReader(pool,null,undefined,null,runtime).readInventory(read(pool));
 assert.equal(result.data.exactTotalProducts,101);
 assert.deepEqual(result.data.allMatchesTotal,{knownQuantity:"-203",unknownCells:5502,completeness:"incomplete"});
 const calls=pool.calls.filter(c=>c.sql.includes("inventory:catalog-status"));
 assert.deepEqual(calls.flatMap(c=>c.values[0]),warehouses.map(w=>w.id));
 assert.equal(calls.length,2);
 assert.equal(pool.connects,1);
 assert.equal(stages(pool)[0],"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
 assert.equal(stages(pool).at(-1),"COMMIT");
});

test("EXACT27 sealed wide totals use one sparse sum and keep integrity refusal authoritative", async () => {
 const runtime={profile:"EXACT27" as const,contract:"UNIFIED_ORDINARY_RUNTIME27_V1" as const,async assertReady(){}};
 for (const invalid of [false, true]) {
  const pool=new ScriptedPool(); pool.count=101;
  const hallId=inventoryScope.hallIds[0]!;
  pool.scope={...inventoryScope,warehouses:Array.from({length:19},(_,i)=>({id:inventoryId("warehouse",200+i),hallId,label:"Warehouse "+i}))};
  pool.transform=(stage,rows)=>stage==="publication"?[{id:batchId,ready:true}]:
    stage==="catalog-sealed-status"?rows.map(row=>({...row,sealed_coverage:true,quantity:"-7",invalid_balance:invalid})):
    stage==="balances"?rows.map(row=>row.balance_present?row:{...row,zero_proof_state:"EXPLICIT_ZERO"}):rows;
  const request=new PostgresInventoryQueryReader(pool,null,undefined,null,runtime).readInventory(read(pool));
  if (invalid) await assert.rejects(request,code("INVENTORY_INTEGRITY_FAILED"));
  else {
   const result=await request;
   assert.equal(result.data.exactTotalProducts,101);
   assert.deepEqual(result.data.allMatchesTotal,{knownQuantity:"-207",unknownCells:0,completeness:"complete"});
  }
  const fast=pool.calls.filter(c=>c.sql.includes("inventory:catalog-sealed-status"));
  assert.equal(fast.length,1);
  assert.match(fast[0]!.sql,/explicit_cutoff_keys\s+EXCEPT SELECT id FROM current_key_ids/);
  assert.match(fast[0]!.sql,/inventory_ledger l/);
  assert.doesNotMatch(fast[0]!.sql,/CROSS JOIN stock_skus|standard_inventory_key_proof/);
  assert.equal(stages(pool).filter(s=>s==="catalog-status").length,0);
  assert.equal(pool.connects,1);
  assert.equal(stages(pool).at(-1),invalid?"ROLLBACK":"COMMIT");
 }
});

test("EXACT27 valid page cannot hide invalid off-page stock evidence", async () => {
  const pool = new ScriptedPool();
  pool.count = 101;
  pool.transform = (stage, rows) => stage === "publication" ? [{ id: batchId, ready: true }] :
    stage === "catalog-status" ? rows.map(row => ({ ...row, invalid_balance: true })) : rows;
  const runtime = { profile: "EXACT27" as const, contract: "UNIFIED_ORDINARY_RUNTIME27_V1" as const, async assertReady() {} };
  const reader = new PostgresInventoryQueryReader(pool, null, undefined, null, runtime);
  await assert.rejects(reader.readInventory(read(pool)), code("INVENTORY_INTEGRITY_FAILED"));
  const page = pool.calls.find(call => call.sql.includes("inventory:balances"))!;
  const remainder = pool.calls.find(call => call.sql.includes("inventory:catalog-status"))!;
  assert.ok(pool.calls.indexOf(page) < pool.calls.indexOf(remainder));
  assert.match(remainder.sql, /WHERE NOT \(s.id = ANY\(\$9::uuid\[\]\)\)/);
  assert.deepEqual(remainder.values[8], page.values[2]);
  assert.equal(stages(pool).includes("COMMIT"), false);
  assert.equal(stages(pool).at(-1), "ROLLBACK");
});

test("EXACT27 distinguishes post-SQL wide-page integrity refusal before rollback", async () => {
  const pool = new ScriptedPool();
  const phases: string[] = [];
  const progress: unknown[] = [];
  const w2 = { id: inventoryId("warehouse", 998), hallId: inventoryScope.hallIds[0]!, label: "Second synthetic warehouse" };
  pool.scope = { ...inventoryScope, warehouses: [...inventoryScope.warehouses, w2] };
  pool.transform = (stage, rows, values) => {
    if (stage === "publication") return [{ id: batchId, ready: true }];
    if (stage === "catalog-status") return rows.map(row => ({ ...row, quantity: "0", unknown_count: "0" }));
    if (stage !== "balances") return rows;
    return rows.filter(row => (values![0] as string[]).includes(String(row.warehouse_id))).map(row => row.warehouse_id === w2.id ? { ...row, ledger_present: true } : row);
  };
  const runtime = { profile: "EXACT27" as const, contract: "UNIFIED_ORDINARY_RUNTIME27_V1" as const, async assertReady() {} };
  const reader = new PostgresInventoryQueryReader(pool, null, undefined, null, runtime, error => {
    phases.push(error.check);
    assert.equal(stages(pool).at(-1), "balances");
  }, sample => progress.push(sample));
  const wide = parseInventoryQuery(inventoryParameters());
  await assert.rejects(reader.readInventory(read(pool, wide)), code("INVENTORY_INTEGRITY_FAILED"));
  assert.deepEqual(phases, ["MISSING_BALANCE_LEDGER"]);
  assert.deepEqual(progress, [false, { expected: 6, returned: 6, validUnique: 6, duplicates: 0, missing: 0 }]);
  assert.equal(stages(pool).includes("catalog-status"), false);
  assert.equal(stages(pool).at(-1), "ROLLBACK");
  const single = { ...wide, filter: { ...wide.filter, warehouseIds: [inventoryScope.warehouses[0]!.id] } };
  progress.length = 0;
  assert.equal((await reader.readInventory(read(pool, single))).data.exactTotalProducts, 1);
  assert.deepEqual(progress, [false, { expected: 3, returned: 3, validUnique: 3, duplicates: 0, missing: 0 }, true]);
  assert.equal(stages(pool).at(-1), "COMMIT");
});

test("inventory page reads certified maintained balances; stale state returns to native proof", async()=>{
 const runtime={profile:"EXACT27" as const,contract:"UNIFIED_ORDINARY_RUNTIME27_V1" as const,async assertReady(){}};
 for(const ready of [true,false]){
  const pool=new ScriptedPool();
  pool.transform=(stage,rows)=>stage==="publication"?[{id:batchId,ready:true}]:
    stage==="maintained-capability"?[{installed:true}]:stage==="maintained-generation"?[{ready}]:
    stage==="catalog-status"?rows.map(row=>({...row,quantity:"0",unknown_count:"0"})):rows;
  const result=await new PostgresInventoryQueryReader(pool,null,undefined,null,runtime).readInventory(read(pool));
  const gate=pool.calls.find(c=>c.sql.includes("ordinary-stock:maintained-generation"))!;
  const ib=pool.calls.find(c=>c.sql.includes("inventory:balances"))!;
  assert.deepEqual(gate?.values,[batchId]);
  assert.ok(pool.calls.indexOf(gate)<pool.calls.indexOf(ib));
  assert.equal(ib.sql.includes("naijue_erp.inventory_maintained_key_v1"),ready);
  assert.equal(ib.sql.includes("FROM naijue_erp.inventory_ledger l"),!ready);
  assert.match(ib.sql,/explicit_cutoff_keys/);
  assert.match(ib.sql,/standard_inventory_key_proof/);
  assert.deepEqual(result.data.allMatchesTotal,{knownQuantity:"-2",unknownCells:1,completeness:"incomplete"});
  const totals = pool.calls.find(c=>c.sql.includes("inventory:catalog-status"))!;
  assert.equal(totals.sql.includes("naijue_erp.inventory_maintained_key_v1"),ready);
  assert.equal(totals.sql.includes("CROSS JOIN stock_skus"),!ready);
  assert.deepEqual(totals.values[8],ib.values[2]);
 }
});
