import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PostgresInventoryQueryReader, INVENTORY_READ_MAX_PAGE_SKUS, INVENTORY_READ_MAX_PAGE_SIZES, INVENTORY_READ_MAX_PAGE_BALANCES } from "../adapters/postgres/src/inventory-query-reader.ts";
import type { PgInventoryQueryClient, PgInventoryQueryPool, PgInventoryQueryResult } from "../adapters/postgres/src/inventory-query-reader.ts";
import { parseInventoryCandidateQuery, parseInventoryQuery } from "../packages/application/src/inventory-query-validation.ts";
import { createInventoryQueryService } from "../packages/application/src/inventory-query-service.ts";
import { DomainError } from "../packages/domain/src/errors.ts";
import { inventoryActor, inventoryId, inventoryParameters, inventoryScope, candidateParameters } from "./support/synthetic-inventory-query.ts";
import type { InventoryCandidateQuery, InventoryQuery, InventoryReadScope, InventoryScopedRead } from "../packages/application/src/inventory-query-contracts.ts";
// Scripted protocol evidence ONLY. No PostgreSQL connection, execution, plan or isolation claim.
const batchId = inventoryId("operation", 900);
const groupId = inventoryId("sizeGroup", 30);
const sizes = [0, 1, 2, 3].map(n => ({ id: inventoryId("size", 10 + n), label: ["170/M full source label", "160/XS", "165/S", "175/L"][n]! }));
const colorId = inventoryId("color", 20), fitId = inventoryId("fit", 21);
const productId = (n: number) => inventoryId("product", 1000 + n);
const skuId = (n: number, size: number) => inventoryId("sku", 10000 + n * 4 + size);
type Row = Record<string, unknown>;
interface Call {
    readonly sql: string;
    readonly values: unknown[];
}
class ScriptedPool implements PgInventoryQueryPool, PgInventoryQueryClient {
    readonly calls: Call[] = [];
    readonly releases: (Error | boolean | undefined)[] = [];
    connects = 0;
    private outputOffset = 0;
    count = 1;
    scope: InventoryReadScope = inventoryScope;
    negative = "-2";
    publication: Row[] | undefined;
    guards = true;
    additionalSkus: string[] = [];
    newWarehouses = new Set<string>();
    witnessSku: string | null = skuId(0, 0);
    nativeWitness: {
        id: string;
        created_operation_id: string;
    } | null = null;
    flags: Row = { invalid_category_tree: false, missing_sizes: false, uncovered_sku: false, invalid_sku_size: false, invalid_balance: false };
    transform: ((stage: string, rows: Row[], values?: unknown[]) => Row[]) | undefined;
    failAt: string | undefined;
    failRollback = false;
    afterQuery: ((stage: string) => void) | undefined;
    private admissionRows(warehouseIds: readonly string[], skuIds: readonly string[]): Row[] {
        return warehouseIds.map((warehouseId, i) => {
            const skuId = skuIds[i]!;
            return { warehouse_id: warehouseId, sku_id: skuId, admitted: true, published_batch_id: batchId,
                warehouse_basis: this.newWarehouses.has(warehouseId) ? "POST_CUTOFF_CREATED" : "CUTOFF_MEMBER", sku_basis: this.additionalSkus.includes(skuId) || this.nativeWitness?.id === skuId ? "POST_CUTOFF_CREATED" : "CUTOFF_MEMBER",
                warehouse_created_operation_id: this.newWarehouses.has(warehouseId) ? inventoryId("operation", 17000) : null, sku_created_operation_id: this.nativeWitness?.id === skuId ? this.nativeWitness.created_operation_id : this.additionalSkus.includes(skuId) ? inventoryId("operation", 17001) : null };
        });
    }
    async connect() { this.connects++; return this; }
    release(error?: Error | boolean) { this.releases.push(error); }
    async query(sql: string, values: unknown[] = []): Promise<PgInventoryQueryResult> {
        this.calls.push({ sql, values: structuredClone(values) });
        const stage = /\/\* inventory(?:-admission)?:([a-z-]+) \*\//.exec(sql)?.[1] ?? (/\/\* ordinary-stock:(maintained-(?:capability|generation)) \*\//.exec(sql)?.[1] ?? sql);
        if (stage === this.failAt || (stage === "ROLLBACK" && this.failRollback))
            throw new Error(`SYNTHETIC ${stage} failure`);
        let rows: Row[];
        switch (stage) {
            case "publication": {
                const counts = { WAREHOUSE: this.scope.warehouses.length, SKU: this.count * 3, INVENTORY_LEDGER: this.count, IMPORT_BATCH: 1 };
                rows = this.publication ?? [{ id: batchId, checkpoint: { sequence: 3, cursor: Object.values(counts).reduce((a, b) => a + b, 0), counts, expected: counts }, completed: true, final_approval: true }];
                break;
            }
            case "maintained-capability":
                rows = [{ installed: false }];
                break;
            case "maintained-generation":
                rows = [{ ready: false }];
                break;
            case "guards":
                rows = [{ integrity_guards_present: this.guards }];
                break;
            case "warehouses":
                rows = this.scope.warehouses.filter(w => (values[0] as string[]).includes(w.id)).map(w => ({ id: w.id, hall_id: w.hallId, name: w.label, enabled: true, published: !this.newWarehouses.has(w.id) }));
                break;
            case "admission-witness":
                rows = this.witnessSku === null ? [] : [{ id: this.witnessSku }];
                break;
            case "native-admission-witness":
                rows = this.nativeWitness === null ? [] : [{ ...this.nativeWitness }];
                break;
            case "additional-sku-qualification": {
                const warehouse = (values[0] as string[])[0]!, original = this.admissionRows(this.additionalSkus.map(() => warehouse), this.additionalSkus);
                // Same scripted original authority decisions, aggregated by the database
                // seam instead of being returned as1000-key arrays to the client.
                const decisions = this.transform?.("keys", original) ?? original;
                rows = [{ sku_count: String(this.additionalSkus.length), decision_count: String(decisions.length),
                        all_admitted: decisions.every((row, index) => row.warehouse_id === warehouse && row.sku_id === this.additionalSkus[index] && row.admitted === true
                            && row.published_batch_id === batchId && ["CUTOFF_MEMBER", "POST_CUTOFF_CREATED"].includes(String(row.warehouse_basis))
                            && row.sku_basis === "POST_CUTOFF_CREATED" && typeof row.sku_created_operation_id === "string"
                            && (row.warehouse_basis === "CUTOFF_MEMBER" || typeof row.warehouse_created_operation_id === "string")) }];
                break;
            }
            case "additional-skus":
                rows = this.additionalSkus.filter(id => values.at(-1) === null || id > String(values.at(-1))).slice(0, 1000).map(id => ({ id }));
                break;
            case "keys":
                rows = this.admissionRows(values[0] as string[], values[1] as string[]);
                break;
            case "candidate-integrity":
                rows = [{ ...this.flags }];
                break;
            case "catalog-sealed-status":
                rows = [{ ...this.flags, sealed_coverage: false, exact_total: String(this.count), quantity: "0", unknown_count: "0" }];
                break;
            case "catalog-status":
                rows = [{ ...this.flags, exact_total: String(this.count), quantity: sql.includes("'0'::text AS quantity") ? "0" : (BigInt(this.negative) * BigInt(this.count)).toString() }];
                break;
            case "output-summary":
                rows = [{ exact_total: String(this.count), known_quantity: (BigInt(this.negative) * BigInt(this.count)).toString() }];
                break;
            case "total":
                rows = [{ known_quantity: (BigInt(this.negative) * BigInt(this.count)).toString() }];
                break;
            case "output-visible-count":
                rows = [{ exact_total: String(this.count) }];
                break;
            case "output-cursor":
                this.outputOffset = 0;
                rows = [];
                break;
            case "products":
            case "output-products": {
                const fetch = stage === "output-products" && sql.includes("FETCH");
                const offset = stage === "products" ? Number(values[9]) : fetch ? this.outputOffset : 0;
                const length = Math.min(fetch ? 100 : Number(values[8]), Math.max(0, this.count - offset));
                if (fetch)
                    this.outputOffset += length;
                rows = Array.from({ length }, (_, i) => ({ id: productId(offset + i), product_code: `NATIVE-${String(offset + i).padStart(6, "0")}`, name: "Synthetic native product",
                    size_group_id: groupId, size_group_name: "Native source group", category_name: "Native category", supplier_name: null, season_name: null,
                    ...(stage === "output-products" ? { system_item_code: null, retail_price: null } : {}) }));
                if (stage === "products" && sql.includes("visible_products AS"))
                    rows = [{ exact_total: String(this.count), known_quantity: (BigInt(this.negative) * BigInt(this.count)).toString(), page_rows: rows }];
                break;
            }
            case "sizes":
                rows = (values[0] as string[]).flatMap(id => sizes.map((size, n) => ({ product_id: id, size_group_id: groupId, size_id: size.id, size_name: size.label, display_order: n })));
                break;
            case "skus":
                rows = (values[0] as string[]).flatMap(id => {
                    const n = Number(id.slice(-12)) - 1000;
                    return sizes.map((size, index) => ({ id: skuId(n, index), product_id: id, color_id: colorId, fit_id: fitId, size_id: size.id, color_name: "Native color", fit_name: "Y版（修身）" }));
                });
                break;
            case "main-barcodes":
                rows = [];
                break;
            case "balances":
                rows = (values[2] as string[]).flatMap((id): Record<string, unknown>[] => {
                    const coordinate = Number(id.slice(-12)) - 10000, n = Math.floor(coordinate / 4), index = coordinate % 4;
                    const stored = index < 2 ? [{ warehouse_id: this.scope.warehouses[0]!.id, sku_id: id, quantity: index === 0 ? this.negative : "0", version: 1, last_operation_id: inventoryId("operation", 990 + n) }] : [];
                    if (!sql.includes('zero_proof_state'))
                        return stored;
                    return this.scope.warehouses.map(w => { const b = stored.find(r => r.warehouse_id === w.id); return b ? { ...b, balance_present: true, ledger_present: true, zero_proof_state: null } : { warehouse_id: w.id, sku_id: id, quantity: null, version: null, last_operation_id: null, balance_present: false, ledger_present: false, zero_proof_state: 'UNKNOWN' }; });
                });
                break;
            case "candidate-count":
                rows = [{ exact_total: "1" }];
                break;
            case "candidates":
            case "candidates-with-count": {
                const page = Number(values[10]) === 0 ? [{ id: productId(0), label: "NATIVE-000000 Synthetic native product", code: "NATIVE-000000", name: "Synthetic native product", disabled: false, parent_label: null }] : [];
                rows = stage === "candidates-with-count" ? [{ exact_total: "1", candidate_rows: page }] : page;
                break;
            }
            default:
                assert.ok(["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "COMMIT", "ROLLBACK"].includes(stage), `Unexpected scripted statement: ${stage}`);
                rows = [];
        }
        rows = this.transform?.(stage, rows, values) ?? rows;
        this.afterQuery?.(stage);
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
    const pool = new ScriptedPool();
    pool.count = count;
    pool.additionalSkus = Array.from({ length: additional }, (_, i) => skuId(Math.floor(i / 3), i % 3));
    pool.flags.uncovered_sku = additional > 0;
    const counts = { WAREHOUSE: 1, SKU: 1, INVENTORY_LEDGER: 1, IMPORT_BATCH: 1 };
    pool.publication = [{ id: batchId, checkpoint: { sequence: 3, cursor: 4, counts, expected: counts }, completed: true, final_approval: true }];
    if (newWarehouse) {
        pool.newWarehouses.add(pool.scope.warehouses[0]!.id);
        pool.witnessSku = skuId(count - 1, 2);
    }
    return pool;
}
test("inventory full output PG: failure, uncertain COMMIT, postcommit abort and consumer cancellation never publish completion or leak a connection", async () => {
    for (const failAt of ["balances", "COMMIT"]) {
        const pool = new ScriptedPool();
        pool.failAt = failAt;
        const kinds: string[] = [];
        await assert.rejects(async () => { for await (const frame of new PostgresInventoryQueryReader(pool).readInventoryOutput(read(pool)))
            kinds.push(frame.kind); });
        assert.equal(kinds.includes("complete"), false);
        assert.equal(pool.releases.length, 1);
        assert.equal(pool.releases[0] instanceof Error, failAt === "COMMIT");
        assert.equal(stages(pool).includes("ROLLBACK"), failAt !== "COMMIT");
    }
    const canceled = new ScriptedPool();
    canceled.count = 203;
    const iterator = new PostgresInventoryQueryReader(canceled).readInventoryOutput(read(canceled))[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.next();
    await iterator.return?.(undefined);
    assert.equal(stages(canceled).filter(s => s === "output-products").length, 1);
    assert.equal(stages(canceled).at(-1), "ROLLBACK");
    assert.deepEqual(canceled.releases, [undefined]);
    const controller = new AbortController(), late = new ScriptedPool();
    late.afterQuery = stage => { if (stage === "COMMIT")
        controller.abort(); };
    const kinds: string[] = [];
    await assert.rejects(async () => { for await (const frame of new PostgresInventoryQueryReader(late).readInventoryOutput(read(late, undefined, controller.signal)))
        kinds.push(frame.kind); }, code("INVENTORY_READ_ABORTED"));
    assert.equal(kinds.includes("complete"), false);
    assert.equal(stages(late).includes("ROLLBACK"), false);
    assert.deepEqual(late.releases, [undefined]);
    const broken = new ScriptedPool();
    broken.failAt = "balances";
    broken.failRollback = true;
    await assert.rejects(async () => { for await (const _ of new PostgresInventoryQueryReader(broken).readInventoryOutput(read(broken))) { } }, AggregateError);
    assert.equal(broken.releases.length, 1);
    assert.ok(broken.releases[0] instanceof Error);
    const incomplete = new ScriptedPool();
    incomplete.count = 101;
    incomplete.transform = (stage, rows) => stage === "balances" ? rows.map(r => ({ ...r, quantity: "1" })) : rows;
    const seen: string[] = [];
    await assert.rejects(async () => { for await (const frame of new PostgresInventoryQueryReader(incomplete).readInventoryOutput(read(incomplete)))
        seen.push(frame.kind); }, code("INVENTORY_INTEGRITY_FAILED"));
    assert.equal(seen.includes("complete"), false);
    assert.equal(stages(incomplete).at(-1), "ROLLBACK");
});
test("D3 read outcome: inventory and candidates never roll back an attempted COMMIT", async () => {
    for (const candidates of [false, true]) {
        const pool = new ScriptedPool();
        pool.failAt = "COMMIT";
        const reader = new PostgresInventoryQueryReader(pool);
        await assert.rejects(candidates ? reader.readCandidates(candidate(pool)) : reader.readInventory(read(pool)), /SYNTHETIC COMMIT failure/);
        assert.equal(stages(pool).at(-1), "COMMIT");
        assert.ok(!stages(pool).includes("ROLLBACK"));
        assert.equal(pool.connects, 1);
        assert.equal(pool.releases.length, 1);
        assert.ok(pool.releases[0] instanceof Error);
    }
});
test("D3 read outcome: inventory and candidates abort after confirmed COMMIT without discarding the healthy connection", async () => {
    for (const candidates of [false, true]) {
        const pool = new ScriptedPool();
        const controller = new AbortController();
        pool.afterQuery = stage => { if (stage === "COMMIT")
            controller.abort(); };
        const reader = new PostgresInventoryQueryReader(pool);
        await assert.rejects(candidates ? reader.readCandidates({ ...candidate(pool), signal: controller.signal }) : reader.readInventory(read(pool, undefined, controller.signal)), code("INVENTORY_READ_ABORTED"));
        assert.equal(stages(pool).at(-1), "COMMIT");
        assert.ok(!stages(pool).includes("ROLLBACK"));
        assert.deepEqual(pool.releases, [undefined]);
    }
});
test("SYNTHETIC PG protocol: warehouse filter narrows before native validation, summary, sparse page balance reads and display order", async () => {
    const pool = new ScriptedPool();
    const second = { ...inventoryScope.warehouses[0]!, id: inventoryId("warehouse", 4), label: "Other native warehouse" };
    pool.scope = { ...inventoryScope, warehouses: [...inventoryScope.warehouses, second] };
    // All sparse fixture facts are held in second for this authorized narrowed read.
    pool.transform = (stage, rows) => stage === "balances" ? rows.map(row => ({ ...row, warehouse_id: second.id })) : rows;
    const input = parseInventoryQuery({ ...inventoryParameters(), filter: { ...inventoryParameters().filter, warehouses: [{ id: second.id, label: "IGNORED CLIENT LABEL" }] } });
    const result = await new PostgresInventoryQueryReader(pool).readInventory(read(pool, input));
    assert.deepEqual(result.data.warehouseLabels, [second.label]);
    for (const call of pool.calls.filter(call => ["warehouses", "catalog-status", "products", "balances"].some(stage => call.sql.includes(`inventory:${stage}`)))) {
        assert.deepEqual(call.values[0], [second.id]);
        assert.deepEqual(call.values[1], inventoryScope.hallIds);
    }
    assert.ok(!JSON.stringify(pool.calls).includes("IGNORED CLIENT LABEL"));
});
for (const [name, mutate, expected] of [
    ["no publication", (pool: ScriptedPool) => { pool.publication = []; }, "INVENTORY_NOT_READY"],
    ["missing guards", (pool: ScriptedPool) => { pool.guards = false; }, "INVENTORY_INTEGRITY_FAILED"],
    ["stale native hall", (pool: ScriptedPool) => { pool.transform = (stage, rows) => stage === "warehouses" ? rows.map(row => ({ ...row, hall_id: inventoryId("hall", 999) })) : rows; }, "INVENTORY_INTEGRITY_FAILED"],
    ["unpublished warehouse", (pool: ScriptedPool) => { pool.transform = (stage, rows) => stage === "warehouses" ? rows.map(row => ({ ...row, published: false })) : rows; }, "INVENTORY_NOT_READY"]
] as const)
    test(`SYNTHETIC PG protocol: ${name} rejects entire snapshot, including an empty visible page`, async () => {
        const pool = new ScriptedPool();
        mutate(pool);
        await assert.rejects(new PostgresInventoryQueryReader(pool).readInventory(read(pool, parseInventoryQuery(inventoryParameters(2)))), code(expected));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
        assert.ok(!stages(pool).includes("COMMIT"));
        assert.ok(!stages(pool).includes("products"));
    });
test("SYNTHETIC PG protocol: no silent truncation of size, SKU or balance set queries", async () => {
    for (const [target, limit] of [["sizes", INVENTORY_READ_MAX_PAGE_SIZES], ["skus", INVENTORY_READ_MAX_PAGE_SKUS], ["balances", INVENTORY_READ_MAX_PAGE_BALANCES]] as const) {
        const pool = new ScriptedPool();
        pool.transform = (stage, rows) => stage === target ? Array.from({ length: limit + 1 }, () => rows[0]!) : rows;
        await assert.rejects(new PostgresInventoryQueryReader(pool).readInventory(read(pool)), code("INVENTORY_READ_TOO_LARGE"));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
        const query = pool.calls.find(call => call.sql.includes(`inventory:${target}`))!;
        assert.equal(query.values.at(-1), limit + 1);
    }
});
test("SYNTHETIC PG protocol: bounded fact rows cannot bypass the pre-allocation matrix work limit", async () => {
    const pool = new ScriptedPool();
    pool.transform = (stage, rows) => {
        if (stage === "sizes")
            return Array.from({ length: 1000 }, (_, n) => ({ product_id: productId(0), size_group_id: groupId,
                size_id: inventoryId("size", 30000 + n), size_name: `Native full size ${n}`, display_order: n }));
        if (stage === "skus")
            return Array.from({ length: 1000 }, (_, n) => ({ id: skuId(0, n), product_id: productId(0),
                color_id: inventoryId("color", 40000 + n), color_name: `Native color ${n}`, fit_id: fitId, fit_name: "Native fit", size_id: inventoryId("size", 30000) }));
        if (stage === "balances")
            return [];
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
        const pool = new ScriptedPool();
        pool.transform = mutate;
        await assert.rejects(new PostgresInventoryQueryReader(pool).readInventory(read(pool)));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
        assert.ok(!stages(pool).includes("COMMIT"));
    }
});
test("SYNTHETIC PG protocol: aggregate arithmetic exceeds signed bigint without narrowing individual native quantity strings", async () => {
    const pool = new ScriptedPool();
    pool.count = 2;
    pool.negative = "9223372036854775807";
    const result = await new PostgresInventoryQueryReader(pool).readInventory(read(pool));
    assert.equal(result.data.allMatchesTotal.knownQuantity, "18446744073709551614");
    assert.equal(result.data.products[0]!.total.knownQuantity, pool.negative);
});
test("SYNTHETIC PG protocol: bounded candidates use same snapshot, literal parameterized search and no selectedIds grants or hidden selected page", async () => {
    const pool = new ScriptedPool();
    const search = "%' OR TRUE --";
    const selection = productId(999);
    const result = await new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool, { search, selectedIds: [selection] }));
    assert.equal(result.data.exactTotal, 1);
    assert.equal(result.data.items.length, 1);
    assert.deepEqual(stages(pool), ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "publication", "guards", "warehouses", "candidate-count", "candidates", "candidate-integrity", "COMMIT"]);
    const page = pool.calls.find(call => call.sql.includes("inventory:candidates"))!;
    assert.deepEqual(page.values.slice(-3), [search, 20, "0"]);
    assert.ok(!page.sql.includes(search));
    assert.ok(!JSON.stringify(pool.calls).includes(selection));
    assert.ok(page.sql.includes("strpos(r.product_code, $9::text)"));
    const outside = new ScriptedPool();
    await assert.rejects(new PostgresInventoryQueryReader(outside).readCandidates(candidate(outside, { kind: "warehouse", selectedIds: [inventoryId("warehouse", 999)] })), code("FORBIDDEN"));
    assert.equal(outside.connects, 0);
});
test("SYNTHETIC PG protocol: candidate kinds select closed native relations, stable paging and native optional metadata", async () => {
    for (const kind of ["product", "category", "warehouse", "supplier", "fit", "season"] as const) {
        const pool = new ScriptedPool();
        pool.transform = (stage, rows) => stage === "candidates" ? [{
                id: kind === "warehouse" ? inventoryScope.warehouses[0]!.id : inventoryId(kind, 80),
                label: kind === "warehouse" ? inventoryScope.warehouses[0]!.label : "Native candidate", disabled: kind === "season" || kind === "category" ? null : kind === "warehouse" ? false : true,
                parent_label: kind === "category" ? "Native parent" : null, ...(kind === "category" ? { parent_id: inventoryId("category", 79), depth: 1, category_valid: true } : {}),
                ...(kind === "product" ? { code: "NATIVE", name: "Native candidate" } : {})
            }] : rows;
        const result = await new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool, { kind }));
        assert.equal(result.data.items[0]!.disabled, kind === "season" || kind === "category" ? undefined : kind === "warehouse" ? false : true);
        assert.equal(result.data.items[0]!.parentLabel, kind === "category" ? "Native parent" : undefined);
        assert.equal(result.data.items[0]!.depth, kind === "category" ? 1 : undefined);
        const candidatesSql = pool.calls.find(call => call.sql.includes("inventory:candidates"))!.sql;
        assert.ok(candidatesSql.includes("LIMIT $10 OFFSET $11::bigint"));
        if (kind === "warehouse")
            assert.ok(candidatesSql.includes("r.enabled = true AND strpos(r.name, $9::text) > 0"));
        if (kind === "product" || kind === "supplier" || kind === "fit")
            assert.ok(candidatesSql.includes("r.enabled = true AND "));
    }
});
test("SYNTHETIC PG protocol: returned invalid/unready candidate is rejected, never silently removed from an exact page", async () => {
    for (const [flag, expected] of [["uncovered_sku", "INVENTORY_NOT_READY"], ["missing_sizes", "INVENTORY_INTEGRITY_FAILED"], ["invalid_category_tree", "INVENTORY_INTEGRITY_FAILED"], ["invalid_sku_size", "INVENTORY_INTEGRITY_FAILED"]] as const) {
        const pool = new ScriptedPool();
        pool.flags[flag] = true;
        await assert.rejects(new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool)), code(expected));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
        assert.ok(!stages(pool).includes("COMMIT"));
    }
    const categoryPool = new ScriptedPool();
    categoryPool.transform = (stage, rows) => stage === "candidates" ? [{
            id: inventoryId("category", 80), label: "Invalid deeper/cyclic native category", disabled: null, parent_label: "Existing parent", depth: 1, category_valid: false
        }] : rows;
    await assert.rejects(new PostgresInventoryQueryReader(categoryPool).readCandidates(candidate(categoryPool, { kind: "category" })), code("INVENTORY_INTEGRITY_FAILED"));
    assert.equal(stages(categoryPool).at(-1), "ROLLBACK");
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
            assert.deepEqual(call.values[3], categoryIds);
            assert.deepEqual(call.values[0], inventoryScope.warehouses.map(row => row.id));
            assert.match(call.sql, /cardinality\(\$4::uuid\[\]\) = 0 OR p.category_id = ANY\(\$4::uuid\[\]\) OR EXISTS/);
            assert.match(call.sql, /category.parent_id = ANY\(\$4::uuid\[\]\)/);
            assert.equal(prefix(call.sql), prefix(queries[0]!.sql));
            assert.ok(!/unnest\(\$4|JOIN.*\$4|\$4::uuid IS NULL/.test(call.sql));
            assert.ok(!JSON.stringify(call.values).includes("not a database fact"));
        }
        const balance = pool.calls.find(call => call.sql.includes("inventory:balances"))!;
        assert.deepEqual(balance.values[0], inventoryScope.warehouses.map(row => row.id));
        assert.deepEqual(balance.values[1], inventoryScope.hallIds);
        assert.deepEqual(balance.values[2], [skuId(0, 0), skuId(0, 1), skuId(0, 2), skuId(0, 3)]);
        assert.doesNotMatch(balance.sql, /product_category|matched_products|filtered_skus/);
        assert.equal(result.data.exactTotalProducts, 1);
        assert.equal(result.data.products.length, 1);
        assert.equal(result.data.allMatchesTotal.knownQuantity, "-2");
    }
});
test("inventory candidate SQL contract: arrays and direct fields use the existing one-page query without eager details or per-row reads", async () => {
    const categories = [inventoryId("category", 40), inventoryId("category", 41)];
    const pool = new ScriptedPool();
    const result = await new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool, { categoryIds: categories }));
    const page = pool.calls.find(call => call.sql.includes("inventory:candidates"))!;
    assert.deepEqual(page.values[3], categories);
    assert.match(page.sql, /r.product_code AS code, r.name/);
    assert.deepEqual(result.data.items[0], { id: productId(0), label: "NATIVE-000000 Synthetic native product", code: "NATIVE-000000", name: "Synthetic native product", disabled: false });
    assert.equal(stages(pool).filter(stage => stage === "candidates").length, 1);
    assert.ok(pool.calls.every(call => !/retail_price|product_image|product-query|inventory:products/.test(call.sql)));
    for (const kind of ["category", "warehouse"] as const) {
        const p = new ScriptedPool();
        p.transform = (stage, rows) => stage === "candidates" ? [{
                id: kind === "warehouse" ? inventoryScope.warehouses[0]!.id : inventoryId("category", 80),
                label: kind === "warehouse" ? inventoryScope.warehouses[0]!.label : "Native root", disabled: null, parent_label: null,
                ...(kind === "category" ? { parent_id: null, depth: 0, category_valid: true } : {})
            }] : rows;
        await new PostgresInventoryQueryReader(p).readCandidates(candidate(p, { kind, categoryIds: categories }));
        const query = p.calls.find(call => call.sql.includes("inventory:candidates"))!;
        assert.deepEqual(query.values[3], []);
        if (kind === "category")
            assert.match(query.sql, /r.parent_id/);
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
            if (!/\/\* inventory:(candidate-count|candidates) \*\//.test(sql))
                return response;
            assert.match(sql, /WHERE r\.enabled = true AND \(strpos\(r.product_code, \$9::text\) > 0 OR strpos\(r.name, \$9::text\) > 0 OR strpos\(r.system_item_code, \$9::text\) > 0\)/);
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
        const pool = new SearchPool();
        const categories = [inventoryId("category", 40)];
        const result = await new PostgresInventoryQueryReader(pool).readCandidates(candidate(pool, { search, categoryIds: categories }));
        assert.deepEqual(result.data.items.map(row => row.id), expected);
        assert.equal(result.data.exactTotal, expected.length);
        const count = pool.calls.find(call => call.sql.includes("inventory:candidate-count"))!;
        const page = pool.calls.find(call => call.sql.includes("inventory:candidates"))!;
        const predicate = (sql: string) => /FROM naijue_erp.product r JOIN matched_products p ON p.id = r.id WHERE ([^\n]+)/.exec(sql)?.[1];
        assert.equal(predicate(count.sql), predicate(page.sql));
        assert.ok(predicate(count.sql));
        assert.deepEqual(count.values, page.values.slice(0, 9));
        assert.equal(count.values[8], search);
        assert.deepEqual(page.values.slice(-2), [20, "0"]);
        assert.deepEqual(page.values[3], categories);
        assert.deepEqual(page.values[0], inventoryScope.warehouses.map(row => row.id));
        assert.deepEqual(page.values[1], inventoryScope.hallIds);
        assert.match(page.sql, /ORDER BY r.product_code COLLATE "C", r.id LIMIT \$10 OFFSET \$11::bigint/);
        if (search.length > 1)
            assert.ok(!page.sql.includes(search));
        assert.equal(stages(pool).filter(stage => stage === "candidates").length, 1);
    }
    for (const search of [null, 123, {}, "bad\u0000text", "x".repeat(201)]) {
        const pool = new SearchPool();
        await assert.rejects(() => new PostgresInventoryQueryReader(pool).readCandidates({
            actor: inventoryActor, scope: inventoryScope, signal: new AbortController().signal,
            parameters: { ...candidateParameters(), search } as unknown as InventoryCandidateQuery
        }), code("INVALID_INVENTORY_INPUT"));
        assert.equal(pool.connects, 0);
    }
});
test("inventory qualification set: legacy runtime rejects uncovered candidate SKUs", async () => {
    const legacy = nativeKeyPool(2, 3);
    await assert.rejects(new PostgresInventoryQueryReader(legacy).readCandidates(candidate(legacy)), code("INVENTORY_NOT_READY"));
    assert.equal(stages(legacy).at(-1), "ROLLBACK");
});
test("inventory assembly CPU397: exact mixed-sign row, variant, product and size totals stay independent", async () => {
    const pool = new ScriptedPool();
    pool.count = 2;
    pool.negative = "0";
    pool.scope = { hallIds: inventoryScope.hallIds, warehouses: [inventoryScope.warehouses[0]!,
            { id: inventoryId("warehouse", 4), hallId: inventoryScope.hallIds[0]!, label: "Second native warehouse" }] };
    const maximum = 9223372036854775807n;
    const values = [[[maximum, 2n], [-maximum, 3n]], [[7n, -4n], [8n, -6n]]];
    const actualSku = (n: number, variant: number, size: number) => inventoryId("sku", 60000 + n * 8 + variant * 4 + size);
    pool.transform = (stage, rows) => {
        if (stage === "skus")
            return (pool.calls.at(-1)!.values[0] as string[]).flatMap(product => {
                const n = Number(product.slice(-12)) - 1000;
                return [0, 1].flatMap(v => sizes.map((size, s) => ({ id: actualSku(n, v, s), product_id: product,
                    color_id: colorId, fit_id: inventoryId("fit", 21 + v), size_id: size.id, color_name: "Native color", fit_name: `Native fit${v}` })));
            });
        if (stage === "balances")
            return [0, 1].flatMap(n => [0, 1].flatMap(v => [0, 1].flatMap(w => [0, 1].map(s => ({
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
                assert.deepEqual(row.cells[sizes[3]!.id], { state: "known", skuId: actualSku(n, v, 3), quantity: "0" });
            }
        }
    }
    assert.equal(stages(pool).at(-1), "COMMIT");
    assert.deepEqual(pool.releases, [undefined]);

    const incompleteSkuPool = new ScriptedPool();
    incompleteSkuPool.transform = (stage, rows) => stage === "skus" ? rows.slice(0, 3) : rows;
    const incompleteSnap = await new PostgresInventoryQueryReader(incompleteSkuPool).readInventory(read(incompleteSkuPool));
    assert.deepEqual(incompleteSnap.data.products[0]!.colorFits[0]!.rows[0]!.cells[sizes[3]!.id], { state: "known", skuId: null, quantity: "0" });
    assert.equal(incompleteSnap.data.products[0]!.colorFits[0]!.skus!.length, 3);
    assert.equal(stages(incompleteSkuPool).at(-1), "COMMIT");
});

test("inventory output PG: raw main barcodes with tabs and raw/oversized system codes stream cleanly without rejection", async () => {
    const pool = new ScriptedPool();
    pool.count = 2;
    pool.transform = (stage, rows) => {
        if (stage === "output-products") return rows.map((r, i) => ({ ...r, system_item_code: i === 0 ? "SYS\t01" : "S".repeat(1001), retail_price: "199.00" }));
        if (stage === "main-barcodes") return [{ sku_id: skuId(0, 0), barcode: "RAW\tBARCODE-001" }];
        return rows;
    };
    const frames = [];
    for await (const frame of new PostgresInventoryQueryReader(pool).readInventoryOutput(read(pool))) frames.push(frame);
    const products = frames.filter(f => f.kind === "product");
    assert.equal(products.length, 2);
    assert.equal(products[0]!.product.systemCode, "SYS\t01");
    assert.equal(products[0]!.product.colorFits[0]!.skus![0]!.mainBarcode, "RAW\tBARCODE-001");
    assert.equal(Object.hasOwn(products[1]!.product, "systemCode"), false);
});
// Protocol-only retained category regression; does not issue a production capability.
const retainedCategoryProof = (pool: ScriptedPool) => ({ profile: "catalogue-retained-delete-v22" as const,
    assertVerified(target: unknown) { assert.equal(target, pool); } });
test("retained category candidates filter deleted rows in count/page and validate live parent; malformed proof refused", async () => {
    for (const enabled of [false, true]) {
        const pool = new ScriptedPool();
        pool.transform = (stage, rows) => stage === 'candidates' ? [{ id: inventoryId('category', 80), label: 'Active A', parent_id: inventoryId('category', 81), disabled: null, parent_label: 'Active C', depth: 1, category_valid: true }] : rows;
        await new PostgresInventoryQueryReader(pool, null, enabled ? retainedCategoryProof(pool) : null).readCandidates(candidate(pool, { kind: "category" }));
        const calls = pool.calls.filter(c => /inventory:candidate-count|inventory:candidates/.test(c.sql));
        assert.equal(calls.length, 2);
        for (const c of calls)
            assert.equal(c.sql.includes('r.deleted_at IS NULL'), enabled);
        assert.equal(calls.some(c => c.sql.includes('parent.deleted_at IS NULL')), enabled);
    }
    const pool = new ScriptedPool();
    for (const proof of [true, { profile: 'wrong', assertVerified() { } }, { profile: 'catalogue-retained-delete-v22', async assertVerified() { } }, { profile: 'catalogue-retained-delete-v22', assertVerified() { return true; } }, retainedCategoryProof(new ScriptedPool())])
        assert.throws(() => new PostgresInventoryQueryReader(pool, null, proof as never));
});
test("inventory PG: all disabled warehouses return empty inventory/output/candidates without 403; mixed scope excludes disabled warehouses", async () => {
    const disabledPool = new ScriptedPool();
    disabledPool.count = 0;
    disabledPool.transform = (stage, rows) => stage === "warehouses" ? rows.map(r => ({ ...r, enabled: false }))
        : stage === "candidate-count" ? [{ exact_total: "0" }] : stage === "candidates" ? [] : rows;
    const service = createInventoryQueryService({ authorization: { async authorize() { return inventoryScope; } }, reader: new PostgresInventoryQueryReader(disabledPool) });
    const page = await service.readInventory(inventoryActor, inventoryParameters(), new AbortController().signal);
    assert.equal(page.data.exactTotalProducts, 0);
    assert.deepEqual(page.data.products, []);
    assert.deepEqual(page.data.warehouseLabels, []);
    assert.deepEqual(page.data.allMatchesTotal, { knownQuantity: "0", completeness: "complete", unknownCells: 0 });
    assert.deepEqual(disabledPool.calls.find(c => c.sql.includes("inventory:products"))!.values[0], []);
    const frames = [];
    for await (const frame of service.readOutput(inventoryActor, { filter: inventoryParameters().filter }, new AbortController().signal)) frames.push(frame);
    assert.equal(frames.length, 2);
    assert.deepEqual(frames[0]!.kind === "summary" ? frames[0]!.warehouseLabels : null, []);
    for (const kind of ["warehouse", "product"] as const) {
        const c = await service.readCandidates(inventoryActor, { ...candidateParameters(), kind }, new AbortController().signal);
        assert.equal(c.data.exactTotal, 0);
        assert.deepEqual(c.data.items, []);
    }
    const disabledId = inventoryId("warehouse", 4);
    const mixedScope: InventoryReadScope = { hallIds: inventoryScope.hallIds, warehouses: [...inventoryScope.warehouses, { id: disabledId, hallId: inventoryScope.hallIds[0]!, label: "SYNTHETIC DISABLED" }] };
    const mixedPool = new ScriptedPool();
    mixedPool.scope = mixedScope;
    mixedPool.transform = (stage, rows) => stage === "warehouses" ? rows.map(r => ({ ...r, enabled: r.id !== disabledId })) : rows;
    const mixedService = createInventoryQueryService({ authorization: { async authorize() { return mixedScope; } }, reader: new PostgresInventoryQueryReader(mixedPool) });
    const mixedPage = await mixedService.readInventory(inventoryActor, inventoryParameters(), new AbortController().signal);
    assert.deepEqual(mixedPage.data.warehouseLabels, [inventoryScope.warehouses[0]!.label]);
    assert.deepEqual(mixedPool.calls.find(c => c.sql.includes("inventory:products"))!.values[0], [inventoryScope.warehouses[0]!.id]);
});
