import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PostgresInventoryLedgerQueryReader } from "../adapters/postgres/src/inventory-ledger-query-reader.ts";
import type { PgInventoryLedgerQueryClient, PgInventoryLedgerQueryPool, PgInventoryLedgerQueryResult } from "../adapters/postgres/src/inventory-ledger-query-reader.ts";
import { DomainError } from "../packages/domain/src/errors.ts";
import { inventoryLedgerBefore } from "../packages/application/src/inventory-ledger-query-validation.ts";
import { inventoryId, ledgerBatchId, ledgerEntry, ledgerParameters, ledgerNumberedParameters, ledgerDisplayEntry, ledgerRead, ledgerSnapshot, ledgerWarehouse } from "./support/synthetic-inventory-ledger-query.ts";
import type { InventoryLedgerEntry } from "../packages/application/src/inventory-ledger-query-contracts.ts";
import type { NativeRuntime26Capability } from "../packages/application/src/native-import-schema-contract.ts";
// SCRIPTED DRIVER ONLY: this does not connect to PostgreSQL or prove SQL execution, isolation, indexes or performance.
type Row = Record<string, unknown>;
const stages = (pool: ScriptedPool) => pool.calls.map(call => /\/\* inventory(?:-ledger|-admission)?:([a-z-]+) \*\//.exec(call.sql)?.[1] ?? call.sql);
const code = (expected: string) => (error: unknown) => error instanceof DomainError && error.code === expected;
function nativeEntry(entry: InventoryLedgerEntry): Row {
    const history = entry.source.kind === "HISTORY_REVISION" ? entry.source : null;
    return { id: entry.id, operation_id: entry.operationId, event_kind: entry.eventKind, warehouse_id: ledgerWarehouse.id, sku_id: ledgerParameters().skuId,
        quantity_delta: entry.quantityDelta, quantity_before: entry.display?.balanceTransition.before ?? null, quantity_after: entry.display?.balanceTransition.after ?? null, source_sales_line_id: entry.source.kind === "SALES" ? entry.source.salesLineId : null,
        source_sales_id: entry.source.kind === "SALES" ? entry.source.salesId : null, source_transfer_line_id: entry.source.kind === "TRANSFER" ? entry.source.transferLineId : null,
        source_transfer_id: entry.source.kind === "TRANSFER" ? entry.source.transferId : null, source_import_batch_id: entry.source.kind === "CUTOFF_BASELINE" ? entry.source.importBatchId : null,
        source_history_revision_id: history?.revisionId ?? null, source_history_sales_line_id: history?.documentKind === "SALES" ? history.salesLineId : null,
        source_history_transfer_line_id: history?.documentKind === "TRANSFER" ? history.transferLineId : null,
        history_revision_id: history?.revisionId ?? null, history_document_kind: history?.documentKind ?? null,
        history_revision_operation_id: history ? entry.operationId : null, history_revision_version: history ? entry.sourceDocumentVersion : null,
        history_sales_id: history?.documentKind === "SALES" ? history.salesId : null, history_revision_sales_id: history?.documentKind === "SALES" ? history.salesId : null,
        history_transfer_id: history?.documentKind === "TRANSFER" ? history.transferId : null, history_revision_transfer_id: history?.documentKind === "TRANSFER" ? history.transferId : null,
        history_sales_batch_id: history?.documentKind === "SALES" ? ledgerBatchId : null, history_transfer_batch_id: history?.documentKind === "TRANSFER" ? ledgerBatchId : null,
        endpoint: entry.source.endpoint, source_document_version: entry.sourceDocumentVersion, reverses_entry_id: entry.reversesEntryId, business_date: entry.businessDate, posted_at: entry.postedAt };
}
function historyEntries(): InventoryLedgerEntry[] {
    return [{ ...ledgerEntry(0), eventKind: "HISTORY_REVISION", sourceDocumentVersion: 2, source: { kind: "HISTORY_REVISION", documentKind: "SALES", revisionId: inventoryId("operation", 12000), salesId: inventoryId("sales", 12001), salesLineId: inventoryId("salesLine", 12002), endpoint: "SALES_WAREHOUSE" } },
        { ...ledgerEntry(1), eventKind: "HISTORY_REVISION", sourceDocumentVersion: 3, source: { kind: "HISTORY_REVISION", documentKind: "TRANSFER", revisionId: inventoryId("operation", 12003), transferId: inventoryId("transfer", 12004), transferLineId: inventoryId("transferLine", 12005), endpoint: "FROM" } }];
}
class ScriptedPool implements PgInventoryLedgerQueryPool, PgInventoryLedgerQueryClient {
    calls: {
        sql: string;
        values: unknown[];
    }[] = [];
    releases: (Error | boolean | undefined)[] = [];
    connects = 0;
    runtime27 = false;
    entries: InventoryLedgerEntry[] = [ledgerEntry(0), ledgerEntry(1, "TRANSFER"), ledgerEntry(2, "CUTOFF_BASELINE")];
    transform: ((stage: string, rows: Row[]) => Row[]) | undefined;
    failAt: string | undefined;
    failRollback = false;
    afterQuery: ((stage: string) => void) | undefined;
    async connect() { this.connects++; return this; }
    release(error?: Error | boolean) { this.releases.push(error); }
    async query(sql: string, values: unknown[] = []): Promise<PgInventoryLedgerQueryResult> {
        this.calls.push({ sql, values: structuredClone(values) });
        const stage = /\/\* inventory(?:-ledger|-admission)?:([a-z-]+) \*\//.exec(sql)?.[1] ?? sql;
        if (stage === this.failAt || (stage === "ROLLBACK" && this.failRollback))
            throw new Error(`SYNTHETIC PRIVATE ${stage} failure`);
        let rows: Row[];
        switch (stage) {
            case "warehouse":
                rows = [{ id: ledgerWarehouse.id, hall_id: ledgerWarehouse.hallId, name: ledgerWarehouse.label }];
                break;
            case "sku": {
                const s = ledgerSnapshot(ledgerRead()).data.sku;
                rows = [{ id: s.id, sku_code: s.code, product_id: s.product.id, product_code: s.product.code, product_name: s.product.name,
                        color_id: s.color.id, color_name: s.color.label, fit_id: s.fit.id, fit_code: s.fit.code, fit_name: s.fit.label,
                        size_group_id: s.sizeGroup.id, size_group_name: s.sizeGroup.label, size_id: s.size.id, size_code: s.size.code, size_name: s.size.label, size_member: true }];
                break;
            }
            case "publication": {
                if (this.runtime27) {
                    rows = [{ id: ledgerBatchId, ready: true }];
                    break;
                }
                const counts = { WAREHOUSE: 1, SKU: 1, INVENTORY_LEDGER: 1, IMPORT_BATCH: 1 };
                rows = [{ id: ledgerBatchId, completed: true, final_approval: true, warehouse_published: true, sku_published: true,
                        checkpoint: { sequence: 3, cursor: 4, counts, expected: counts } }];
                break;
            }
            case "guards":
                rows = [{ integrity_guards_present: true }];
                break;
            case "keys":
                rows = (values[0] as string[]).map((warehouseId, i) => ({ warehouse_id: warehouseId, sku_id: (values[1] as string[])[i], admitted: true, published_batch_id: ledgerBatchId,
                    warehouse_basis: "POST_CUTOFF_CREATED", sku_basis: "POST_CUTOFF_CREATED", warehouse_created_operation_id: inventoryId("operation", 15000), sku_created_operation_id: inventoryId("operation", 15001) }));
                break;
            case "entries": {
                const after = values[3] === null ? null : { postedAt: values[3] as string, entryId: values[4] as InventoryLedgerEntry["id"] };
                rows = this.entries.filter(entry => after === null || inventoryLedgerBefore({ postedAt: entry.postedAt, entryId: entry.id }, after)).slice(0, Number(values[5])).map(nativeEntry);
                break;
            }
            case "filtered-count":
            case "numbered-entries":
            case "numbered-with-count": {
                const filtered = this.entries.filter(entry => {
                    const d = entry.display!;
                    return (values[3] === null || d.date >= String(values[3])) && (values[4] === null || d.date <= String(values[4]))
                        && (values[5] === null || d.businessType === values[5]) && d.sourceNumber!.toLowerCase().includes(String(values[6]).toLowerCase());
                });
                rows = stage === "filtered-count" ? [{ total: String(filtered.length) }] : filtered.slice(Number(values[8]), Number(values[8]) + Number(values[7])).map(entry => ({
                    ...nativeEntry(entry), display_date: entry.display!.date, display_business_type: entry.display!.businessType,
                    display_source_number: entry.display!.sourceNumber, display_operator_account_id: entry.display!.operator.accountId, display_operator_name: entry.display!.operator.name
                }));
                if (stage === "numbered-with-count")
                    rows = rows.length ? rows.map(row => ({ ...row, total: String(filtered.length) })) : [{ id: null, total: String(filtered.length) }];
                break;
            }
            default:
                assert.ok(["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "COMMIT", "ROLLBACK"].includes(stage), `Unexpected scripted SQL stage ${stage}`);
                rows = [];
        }
        rows = this.transform?.(stage, rows) ?? rows;
        this.afterQuery?.(stage);
        return { rows, rowCount: rows.length };
    }
}
test("SCRIPTED ledger numbered: authority-scoped same-snapshot predicates/count and20 rows preserve exact source type and unknown transitions", async () => {
    const pool = new ScriptedPool();
    pool.entries = Array.from({ length: 45 }, (_, n) => ledgerDisplayEntry(n));
    // Return type is a source fact even though the original synthetic delta is negative.
    const result = await new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerNumberedParameters({ page: 2,
        filter: { dateFrom: "2026-10-21", dateTo: "2026-10-21", businessType: "RETURN", source: "synthetic-return" } })));
    assert.equal(result.data.filteredTotal, "45");
    assert.equal(result.data.page, 2);
    assert.equal(result.data.entries.length, 20);
    assert.equal(result.data.entries[0]!.id, pool.entries[20]!.id);
    assert.equal(result.data.nextCursor, null);
    assert.deepEqual(result.data.entries[0]!.display!.balanceTransition, { state: "UNKNOWN", before: null, after: null, reason: "NO_RECORDED_BALANCE_TRANSITION" });
    assert.equal(result.data.entries[0]!.display!.navigation, "NOT_CHECKED");
    assert.equal(result.data.entries[0]!.display!.operator.labelBasis, "CURRENT_REFERENCE");
    const count = pool.calls.find(c => c.sql.includes("inventory-ledger:filtered-count"))!, page = pool.calls.find(c => c.sql.includes("inventory-ledger:numbered-entries"))!;
    assert.equal(count.sql.slice(count.sql.indexOf("WITH ledger_display"), count.sql.indexOf(" SELECT count(*)")), page.sql.slice(page.sql.indexOf("WITH ledger_display"), page.sql.indexOf(" SELECT *")));
    assert.deepEqual(page.values.slice(0, 7), count.values);
    assert.deepEqual(page.values.slice(7), [20, "20"]);
    assert.ok(count.sql.includes("w.hall_id = $2::uuid") && count.sql.includes("l.sku_id = $3::uuid") && count.sql.includes("'Asia/Shanghai'") && count.sql.includes("l.business_date"));
    assert.ok(count.sql.includes("sh.business_type") && count.sql.includes("l.endpoint='TO'") && !count.sql.includes("quantity_delta>"));
    assert.ok(count.sql.includes("receipt.actor_account_id") && !count.sql.includes("created_by_account_id"));
    assert.ok(![count, page].some(c => /inventory_balance|SUM\(|INSERT INTO|UPDATE naijue|DELETE FROM/.test(c.sql)));
    assert.deepEqual(pool.releases, [undefined]);
    assert.equal(stages(pool).filter(s => s === "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY").length, 1);
});
test("SCRIPTED ledger numbered: filters, empty/out-of-range pages and exact count are independent of page rows", async () => {
    for (const [page, count] of [[1, 20], [3, 5], [4, 0]] as const) {
        const pool = new ScriptedPool();
        pool.entries = Array.from({ length: 45 }, (_, n) => ledgerDisplayEntry(n));
        const snapshot = await new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerNumberedParameters({ page })));
        assert.equal(snapshot.data.filteredTotal, "45");
        assert.equal(snapshot.data.entries.length, count);
    }
    for (const filter of [{ dateFrom: "2026-10-22", dateTo: null, businessType: null, source: "" },
        { dateFrom: null, dateTo: null, businessType: "SALE" as const, source: "" },
        { dateFrom: null, dateTo: null, businessType: null, source: "';%_任意" }]) {
        const pool = new ScriptedPool();
        pool.entries = [ledgerDisplayEntry()];
        const snapshot = await new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerNumberedParameters({ filter })));
        assert.equal(snapshot.data.filteredTotal, "0");
        assert.deepEqual(snapshot.data.entries, []);
        assert.ok(pool.calls.filter(c => c.sql.includes("ledger_display")).every(c => !c.sql.includes("';%_任意")));
    }
});
test("SCRIPTED ledger numbered: contradictory count/display or read failure rejects and releases without partial data", async () => {
    for (const mutation of ["count", "businessType", "operator", "identity", "unknown"] as const) {
        const pool = new ScriptedPool();
        pool.entries = [ledgerDisplayEntry()];
        pool.transform = (stage, rows) => mutation === "count" && stage === "filtered-count" ? [{ total: "2" }]
            : stage !== "numbered-entries" ? rows : rows.map(row => ({ ...row,
                ...(mutation === "businessType" ? { display_business_type: "guessed-from-sign" } : {}),
                ...(mutation === "operator" ? { display_operator_account_id: "not-uuid" } : {}),
                ...(mutation === "identity" ? { sku_id: inventoryId("sku", 999) } : {}),
                ...(mutation === "unknown" ? { display_operator_account_id: null, display_operator_name: "fabricated operator" } : {}) }));
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerNumberedParameters({ filter: {
                dateFrom: null, dateTo: null, businessType: null, source: "SYNTHETIC"
            } }))));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
        assert.deepEqual(pool.releases, [undefined]);
    }
    const failed = new ScriptedPool();
    failed.entries = [ledgerDisplayEntry()];
    failed.failAt = "numbered-entries";
    await assert.rejects(new PostgresInventoryLedgerQueryReader(failed).readLedger(ledgerRead(ledgerNumberedParameters())), /numbered-entries/);
    assert.equal(stages(failed).at(-1), "ROLLBACK");
    assert.deepEqual(failed.releases, [undefined]);
});
test("SCRIPTED ledger native key admission: existing verified runtime and one same-snapshot exact key decision admit genuine new dimensions without granting legacy or fabricating entries", async () => {
    // Injected protocol test double only: this supplies no actual runtime/PG grant.
    const runtime = (pool: ScriptedPool, verify: () => void = () => { }): NativeRuntime26Capability => ({ profile: "EXACT26", contract: "NATIVE_RUNTIME26_V1", async assertReady(client, purpose) {
            assert.equal(client, pool);
            assert.equal(purpose, "INVENTORY_ADMISSION");
            assert.equal(stages(pool).at(-1), "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
            verify();
        } });
    for (const [warehouseBasis, skuBasis] of [["CUTOFF_MEMBER", "POST_CUTOFF_CREATED"], ["POST_CUTOFF_CREATED", "CUTOFF_MEMBER"], ["POST_CUTOFF_CREATED", "POST_CUTOFF_CREATED"]]) {
        const pool = new ScriptedPool();
        let ready = 0;
        pool.transform = (stage, rows) => stage === "publication" ? rows.map(row => ({ ...row, warehouse_published: warehouseBasis === "CUTOFF_MEMBER", sku_published: skuBasis === "CUTOFF_MEMBER" }))
            : stage === "keys" ? rows.map(row => ({ ...row, warehouse_basis: warehouseBasis, sku_basis: skuBasis,
                warehouse_created_operation_id: warehouseBasis === "CUTOFF_MEMBER" ? null : row.warehouse_created_operation_id, sku_created_operation_id: skuBasis === "CUTOFF_MEMBER" ? null : row.sku_created_operation_id })) : rows;
        const result = await new PostgresInventoryLedgerQueryReader(pool, runtime(pool, () => { ready++; })).readLedger(ledgerRead());
        assert.equal(ready, 1);
        assert.equal(result.data.entries[0]!.quantityDelta, "-9223372036854775808");
        assert.equal(result.data.entries[0]!.postedAt, "2026-10-20T18:20:30.123456Z");
        const keys = pool.calls.filter(call => call.sql.includes("inventory-admission:keys"));
        assert.equal(keys.length, 1);
        assert.deepEqual(keys[0]!.values, [[ledgerWarehouse.id], [ledgerParameters().skuId]]);
        assert.deepEqual(pool.releases, [undefined]);
        assert.ok(pool.calls.every(call => !/\bINSERT\s+INTO|\bUPDATE\s+naijue_erp|\bDELETE\s+FROM/i.test(call.sql)));
    }
    const legacy = new ScriptedPool();
    legacy.transform = (stage, rows) => stage === "publication" ? rows.map(row => ({ ...row, sku_published: false })) : rows;
    await assert.rejects(new PostgresInventoryLedgerQueryReader(legacy).readLedger(ledgerRead()), code("INVENTORY_NOT_READY"));
    assert.equal(stages(legacy).includes("keys"), false);
    assert.equal(stages(legacy).includes("entries"), false);
    const mutations: ((rows: Row[]) => Row[])[] = [
        rows => rows.map(row => ({ ...row, admitted: false })), rows => rows.map(row => ({ ...row, published_batch_id: inventoryId("operation", 999) })),
        rows => rows.map(row => ({ ...row, warehouse_id: inventoryId("warehouse", 999) })), rows => rows.map(row => ({ ...row, sku_created_operation_id: null })), _rows => []
    ];
    for (const mutate of mutations) {
        const pool = new ScriptedPool();
        pool.transform = (stage, rows) => stage === "keys" ? mutate(rows) : rows;
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool, runtime(pool)).readLedger(ledgerRead()));
        assert.equal(stages(pool).includes("entries"), false);
        assert.equal(stages(pool).at(-1), "ROLLBACK");
        assert.deepEqual(pool.releases, [undefined]);
    }
    const denied = new ScriptedPool();
    await assert.rejects(new PostgresInventoryLedgerQueryReader(denied, runtime(denied, () => { throw Error("HOST_NOT_READY"); })).readLedger(ledgerRead()), /HOST_NOT_READY/);
    assert.deepEqual(stages(denied), ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "ROLLBACK"]);
    const booleanGrant = new ScriptedPool();
    await assert.rejects(new PostgresInventoryLedgerQueryReader(booleanGrant, { profile: "EXACT26", contract: "NATIVE_RUNTIME26_V1", async assertReady() { return true; } } as unknown as NativeRuntime26Capability).readLedger(ledgerRead()), /without a boolean substitute/);
    assert.equal(stages(booleanGrant).includes("keys"), false);
    const empty = new ScriptedPool();
    empty.entries = [];
    const result = await new PostgresInventoryLedgerQueryReader(empty, runtime(empty)).readLedger(ledgerRead());
    assert.deepEqual(result.data.entries, []);
    assert.equal(result.data.nextCursor, null);
});
test("SCRIPTED ledger history revision: both exact historical variants preserve signed quantities, microsecond keyset and old baseline", async () => {
    const pool = new ScriptedPool();
    pool.entries = [...historyEntries(), ledgerEntry(2, "CUTOFF_BASELINE")];
    const reader = new PostgresInventoryLedgerQueryReader(pool);
    const first = await reader.readLedger(ledgerRead(ledgerParameters({ pageSize: 1 })));
    assert.deepEqual(first.data.entries, [pool.entries[0]]);
    assert.ok(first.data.nextCursor);
    const second = await reader.readLedger(ledgerRead(ledgerParameters({ pageSize: 1, after: first.data.nextCursor })));
    assert.deepEqual(second.data.entries, [pool.entries[1]]);
    assert.ok(second.data.nextCursor);
    const third = await reader.readLedger(ledgerRead(ledgerParameters({ pageSize: 1, after: second.data.nextCursor })));
    assert.equal(third.data.entries[0]!.source.kind, "CUTOFF_BASELINE");
    assert.equal(third.data.nextCursor, null);
    assert.equal(first.data.entries[0]!.quantityDelta, "-9223372036854775808");
    assert.equal(first.data.entries[0]!.postedAt, "2026-10-20T18:20:30.123456Z");
    const sql = pool.calls.find(call => call.sql.includes("inventory-ledger:entries"))!.sql;
    assert.ok(sql.includes("LEFT JOIN naijue_erp.history_revision") && sql.includes("LEFT JOIN naijue_erp.history_sales_line") && sql.includes("LEFT JOIN naijue_erp.history_transfer_line"));
    assert.ok(sql.includes("l.warehouse_id = $1::uuid AND w.hall_id = $2::uuid AND l.sku_id = $3::uuid") && sql.includes("ORDER BY l.posted_at DESC, l.id DESC LIMIT $6"));
    assert.equal(/event_kind\s*(?:!=|<>)|OFFSET|COUNT\(/i.test(sql), false);
});
test("SCRIPTED ledger history revision: missing or mixed revision/source/operation/version/batch relationships reject the whole page", async () => {
    const mutations: ((row: Row) => Row)[] = [
        row => ({ ...row, history_revision_id: null }), row => ({ ...row, source_history_revision_id: null }),
        row => ({ ...row, history_revision_operation_id: inventoryId("operation", 999) }), row => ({ ...row, history_revision_version: 99 }),
        row => ({ ...row, history_revision_sales_id: inventoryId("sales", 999) }), row => ({ ...row, history_sales_batch_id: inventoryId("operation", 999) }),
        row => ({ ...row, source_import_batch_id: ledgerBatchId }), row => ({ ...row, source_history_transfer_line_id: inventoryId("transferLine", 999) }),
        row => ({ ...row, event_kind: "APPROVE" }), row => ({ ...row, source_document_version: 1, history_revision_version: 1 }),
        row => ({ ...row, reverses_entry_id: inventoryId("ledger", 999) }), row => ({ ...row, endpoint: "FROM" })
    ];
    for (const mutate of mutations) {
        const pool = new ScriptedPool();
        pool.entries = historyEntries();
        pool.transform = (stage, rows) => stage === "entries" ? rows.map((row, n) => n === 0 ? mutate(row) : row) : rows;
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead()));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
        assert.equal(stages(pool).includes("COMMIT"), false);
    }
    const pool = new ScriptedPool();
    pool.entries = historyEntries();
    pool.transform = (stage, rows) => stage === "entries" ? rows.map((row, n) => n === 1 ? { ...row, history_transfer_id: null } : row) : rows;
    await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerParameters({ pageSize: 1 }))));
    assert.equal(stages(pool).at(-1), "ROLLBACK");
});
test("SCRIPTED ledger PG: inert constructor, same native exact-key RR READ ONLY snapshot and three distinct provenance variants", async () => {
    const pool = new ScriptedPool();
    const reader = new PostgresInventoryLedgerQueryReader(pool);
    assert.equal(pool.connects, 0);
    const result = await reader.readLedger(ledgerRead());
    assert.equal(pool.connects, 1);
    assert.deepEqual(stages(pool), ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "warehouse", "sku", "publication", "guards", "entries", "COMMIT"]);
    assert.deepEqual(pool.releases, [undefined]);
    assert.equal(result.readiness, "ready");
    assert.notEqual(result.readReference, ledgerBatchId);
    assert.deepEqual(result.data.entries.map(entry => entry.source.kind), ["SALES", "TRANSFER", "CUTOFF_BASELINE"]);
    assert.equal(result.data.entries[0]!.quantityDelta, "-9223372036854775808");
    assert.equal(result.data.entries[2]!.sourceDocumentVersion, null);
    assert.equal(result.data.sku.size.label, "170/M full native size");
    assert.equal(result.data.sku.fit.label, "Y版（修身）");
    assert.equal(result.data.entries[0]!.postedAt, "2026-10-20T18:20:30.123456Z");
    const page = pool.calls.find(call => call.sql.includes("inventory-ledger:entries"))!;
    assert.deepEqual(page.values, [ledgerWarehouse.id, ledgerWarehouse.hallId, ledgerParameters().skuId, null, null, 21]);
    assert.ok(page.sql.includes("l.warehouse_id = $1::uuid AND w.hall_id = $2::uuid AND l.sku_id = $3::uuid"));
    assert.throws(() => new PostgresInventoryLedgerQueryReader({} as PgInventoryLedgerQueryPool), /explicit PostgreSQL pool/);
});
test("SCRIPTED ledger PG: keyset pagination stays exact across same-timestamp ties and a new top entry without OFFSET/count", async () => {
    const pool = new ScriptedPool();
    const reader = new PostgresInventoryLedgerQueryReader(pool);
    const first = await reader.readLedger(ledgerRead(ledgerParameters({ pageSize: 1 })));
    assert.equal(first.data.entries.length, 1);
    assert.ok(first.data.nextCursor);
    pool.entries.unshift({ ...ledgerEntry(7), id: inventoryId("ledger", 11000), postedAt: "2026-10-20T18:20:30.123457Z" });
    const second = await reader.readLedger(ledgerRead(ledgerParameters({ pageSize: 1, after: first.data.nextCursor })));
    assert.equal(second.data.entries[0]!.id, ledgerEntry(1).id);
    assert.notEqual(second.data.entries[0]!.id, first.data.entries[0]!.id);
    assert.ok(second.data.nextCursor);
    const third = await reader.readLedger(ledgerRead(ledgerParameters({ pageSize: 1, after: second.data.nextCursor })));
    assert.equal(third.data.entries[0]!.source.kind, "CUTOFF_BASELINE");
    assert.equal(third.data.nextCursor, null);
    const pages = pool.calls.filter(call => call.sql.includes("inventory-ledger:entries"));
    assert.deepEqual(pages[1]!.values.slice(3), [first.data.nextCursor.postedAt, first.data.nextCursor.entryId, 2]);
    assert.ok(pages.every(call => call.sql.includes("(l.posted_at, l.id) < ($4::timestamptz, $5::uuid)") && call.sql.includes("ORDER BY l.posted_at DESC, l.id DESC LIMIT $6") && !/OFFSET|COUNT|SUM\(/i.test(call.sql)));
});
test("SCRIPTED ledger PG: empty ready history is not missing key/publication proof; nullable/duplicate size code is not global identity", async () => {
    const pool = new ScriptedPool();
    pool.entries = [];
    pool.transform = (stage, rows) => stage === "sku" ? rows.map(row => ({ ...row, size_code: null })) : rows;
    const result = await new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead());
    assert.deepEqual(result.data.entries, []);
    assert.equal(result.data.nextCursor, null);
    assert.equal(result.data.sku.size.code, null);
    assert.equal(result.readiness, "ready");
});
for (const [name, target, mutate, expected] of [
    ["stale hall", "warehouse", (rows: Row[]) => rows.map(row => ({ ...row, hall_id: inventoryId("hall", 999) })), "INVENTORY_INTEGRITY_FAILED"],
    ["stale warehouse label", "warehouse", rows => rows.map(row => ({ ...row, name: "stale invented label" })), "INVENTORY_INTEGRITY_FAILED"],
    ["missing authorized warehouse", "warehouse", _rows => [], "FORBIDDEN"],
    ["missing exact SKU", "sku", _rows => [], "SKU_NOT_FOUND"],
    ["wrong size group", "sku", rows => rows.map(row => ({ ...row, size_member: false })), "INVENTORY_INTEGRITY_FAILED"],
    ["missing publication guards", "guards", rows => rows.map(row => ({ ...row, integrity_guards_present: false })), "INVENTORY_INTEGRITY_FAILED"],
    ["no published cutoff", "publication", _rows => [], "INVENTORY_NOT_READY"],
    ["multiple published cutoffs", "publication", rows => [...rows, rows[0]!], "INVENTORY_INTEGRITY_FAILED"],
    ["incomplete final approval", "publication", rows => rows.map(row => ({ ...row, final_approval: false })), "INVENTORY_INTEGRITY_FAILED"],
    ["unpublished exact SKU", "publication", rows => rows.map(row => ({ ...row, sku_published: false })), "INVENTORY_NOT_READY"],
    ["unpublished exact warehouse", "publication", rows => rows.map(row => ({ ...row, warehouse_published: false })), "INVENTORY_NOT_READY"]
] satisfies [
    string,
    string,
    (rows: Row[]) => Row[],
    string
][])
    test(`SCRIPTED ledger PG: ${name} rejects before ledger disclosure`, async () => {
        const pool = new ScriptedPool();
        pool.transform = (stage, rows) => stage === target ? mutate(rows) : rows;
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead()), code(expected));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
        assert.ok(!stages(pool).includes("entries"));
    });
for (const [name, mutate] of [
    ["wrong ledger warehouse", (row: Row) => ({ ...row, warehouse_id: inventoryId("warehouse", 999) })],
    ["wrong ledger SKU", row => ({ ...row, sku_id: inventoryId("sku", 999) })],
    ["mixed native source", row => ({ ...row, source_import_batch_id: ledgerBatchId })],
    ["missing source document", row => ({ ...row, source_sales_id: null })],
    ["zero delta", row => ({ ...row, quantity_delta: "0" })],
    ["invalid timestamp", row => ({ ...row, posted_at: "2026-02-30T00:00:00.000000Z" })],
    ["bad endpoint", row => ({ ...row, endpoint: "https://invented.example/" })]
] satisfies [
    string,
    (row: Row) => Row
][])
    test(`SCRIPTED ledger PG: ${name} rolls back rather than returning partial history`, async () => {
        const pool = new ScriptedPool();
        pool.transform = (stage, rows) => stage === "entries" ? rows.map((row, n) => n === 0 ? mutate(row) : row) : rows;
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead()));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
        assert.ok(!stages(pool).includes("COMMIT"));
    });
test("SCRIPTED ledger PG: corrupt look-ahead, staged baseline, missing native label and driver overfetch fail whole page", async () => {
    const cases: {
        pageSize: number;
        mutate: (stage: string, rows: Row[]) => Row[];
    }[] = [
        { pageSize: 1, mutate: (stage, rows) => stage === "entries" ? rows.map((row, n) => n === 1 ? { ...row, quantity_delta: "0" } : row) : rows },
        { pageSize: 20, mutate: (stage, rows) => stage === "entries" ? rows.map(row => row.source_import_batch_id ? { ...row, source_import_batch_id: inventoryId("operation", 999) } : row) : rows },
        { pageSize: 1, mutate: (stage, rows) => stage === "sku" ? rows.map(row => ({ ...row, fit_name: null })) : rows },
        { pageSize: 1, mutate: (stage, rows) => stage === "entries" ? [...rows, ...rows] : rows }
    ];
    for (const { pageSize, mutate } of cases) {
        const pool = new ScriptedPool();
        pool.transform = mutate;
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerParameters({ pageSize }))));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
    }
});
test("SCRIPTED ledger PG: invalid scope/cursor/actor and preabort do not connect; midread abort prevents following queries", async () => {
    for (const read of [
        { ...ledgerRead(), scope: { ...ledgerRead().scope, warehouses: [{ ...ledgerWarehouse, id: inventoryId("warehouse", 999) }] } },
        { ...ledgerRead(), actor: { accountId: "invalid", hallId: null } as unknown as ReturnType<typeof ledgerRead>["actor"] },
        { ...ledgerRead(), parameters: { ...ledgerParameters(), after: { postedAt: "invalid", entryId: inventoryId("ledger", 3) } } }
    ]) {
        const pool = new ScriptedPool();
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(read));
        assert.equal(pool.connects, 0);
    }
    const controller = new AbortController();
    controller.abort();
    const before = new ScriptedPool();
    await assert.rejects(new PostgresInventoryLedgerQueryReader(before).readLedger(ledgerRead(undefined, controller.signal)), code("INVENTORY_READ_ABORTED"));
    assert.equal(before.connects, 0);
    const midController = new AbortController();
    const mid = new ScriptedPool();
    mid.afterQuery = stage => { if (stage === "sku")
        midController.abort(); };
    await assert.rejects(new PostgresInventoryLedgerQueryReader(mid).readLedger(ledgerRead(undefined, midController.signal)), code("INVENTORY_READ_ABORTED"));
    assert.equal(stages(mid).at(-1), "ROLLBACK");
    assert.ok(!stages(mid).includes("publication"));
});
test("SCRIPTED ledger PG: query/BEGIN/uncertain COMMIT/rollback failures release exactly once without retry", async () => {
    for (const failAt of ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "entries", "COMMIT"]) {
        const pool = new ScriptedPool();
        pool.failAt = failAt;
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead()), /SYNTHETIC/);
        assert.equal(pool.connects, 1);
        assert.equal(pool.releases.length, 1);
        assert.equal(pool.releases[0] instanceof Error, failAt !== "entries");
        assert.ok(!stages(pool).includes("COMMIT") || failAt === "COMMIT");
    }
    const pool = new ScriptedPool();
    pool.failAt = "entries";
    pool.failRollback = true;
    await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead()), AggregateError);
    assert.ok(pool.releases[0] instanceof Error);
    assert.equal(pool.releases.length, 1);
});
test("D3 read outcome: ledger unknown COMMIT is discarded without rollback or retry", async () => {
    const pool = new ScriptedPool();
    pool.failAt = "COMMIT";
    await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead()), /SYNTHETIC/);
    assert.equal(stages(pool).at(-1), "COMMIT");
    assert.ok(!stages(pool).includes("ROLLBACK"));
    assert.equal(pool.connects, 1);
    assert.equal(pool.releases.length, 1);
    assert.ok(pool.releases[0] instanceof Error);
});
test("SOURCE CONTRACT ONLY ledger: bounded legacy keyset and authorized numbered count/page without history materialization, private payload or writes", async () => {
    const source = readFileSync(new URL("../adapters/postgres/src/inventory-ledger-query-reader.ts", import.meta.url), "utf8");
    // Global read-only/no-reconstruction rules still apply to both modes. A
    // SELECT * of the explicitly scoped display CTE is not a base-table dump.
    assert.ok(!/SELECT\s+\*\s+FROM\s+naijue_erp\.|SUM\(|INSERT INTO|UPDATE naijue_erp|DELETE FROM|\.listen\(|new Pool\(/i.test(source));
    assert.ok(!source.includes("readPublishedCutoffScope(") && !source.includes("readInventory(") && !source.includes("readDetail("));
    assert.ok(!/sl\.(?:sku_id|quantity|product_name_snapshot|is_current)|tl\.(?:sku_id|quantity|product_name_snapshot|is_current)/.test(source));
    assert.ok(source.includes("sl.sales_id AS source_sales_id") && source.includes("tl.transfer_id AS source_transfer_id"));
    assert.ok(source.includes("r.source_record_hash = b.source_hash") && !source.includes("b.source_hash AS"));
    assert.ok(source.includes("ORDER BY b.id LIMIT 2") && source.includes("LIMIT $6"));
    assert.ok(source.includes("s.size_id") && source.includes("m.size_group_id = p.size_group_id AND m.size_id = s.size_id"));
    // Exercise each real query branch through the existing scripted driver, so
    // the former whole-file prohibition remains strict on the legacy branch.
    const legacy = new ScriptedPool();
    await new PostgresInventoryLedgerQueryReader(legacy).readLedger(ledgerRead());
    const legacyPage = legacy.calls.find(call => call.sql.includes("/* inventory-ledger:entries */"));
    assert.ok(legacyPage);
    assert.ok(!/SELECT\s+\*|OFFSET|COUNT\(|SUM\(/i.test(legacyPage.sql));
    assert.deepEqual(stages(legacy), ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "warehouse", "sku", "publication", "guards", "entries", "COMMIT"]);
    assert.ok(legacyPage.sql.includes("(l.posted_at, l.id) < ($4::timestamptz, $5::uuid)") && legacyPage.sql.includes("ORDER BY l.posted_at DESC, l.id DESC LIMIT $6"));
    assert.deepEqual(legacyPage.values, [ledgerWarehouse.id, ledgerWarehouse.hallId, ledgerParameters().skuId, null, null, 21]);
    const numbered = new ScriptedPool();
    numbered.entries = Array.from({ length: 25 }, (_, n) => ledgerDisplayEntry(n));
    const result = await new PostgresInventoryLedgerQueryReader(numbered).readLedger(ledgerRead(ledgerNumberedParameters({ page: 2 })));
    const count = numbered.calls.find(call => call.sql.includes("/* inventory-ledger:filtered-count */"));
    const page = numbered.calls.find(call => call.sql.includes("/* inventory-ledger:numbered-entries */"));
    assert.ok(count && page);
    assert.deepEqual(stages(numbered), ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "warehouse", "sku", "publication", "guards", "filtered-count", "numbered-entries", "COMMIT"]);
    assert.equal(result.data.filteredTotal, "25");
    assert.equal(result.data.entries.length, 5);
    assert.equal(result.data.pageSize, 20);
    const countCteEnd = count.sql.indexOf(" SELECT count(*)::text AS total FROM ledger_display WHERE ");
    const pageCteEnd = page.sql.indexOf(" SELECT * FROM ledger_display WHERE ");
    assert.ok(countCteEnd > 0 && pageCteEnd > 0);
    assert.equal(count.sql.slice(count.sql.indexOf("WITH ledger_display"), countCteEnd), page.sql.slice(page.sql.indexOf("WITH ledger_display"), pageCteEnd));
    assert.equal(count.sql.slice(count.sql.lastIndexOf(" WHERE ") + 7), page.sql.slice(page.sql.lastIndexOf(" WHERE ") + 7, page.sql.indexOf("\n          ORDER BY posted_at")));
    for (const query of [count, page]) {
        assert.ok(query.sql.includes("l.warehouse_id = $1::uuid AND w.hall_id = $2::uuid AND l.sku_id = $3::uuid"));
        assert.ok(query.sql.includes("display_date >=") && query.sql.includes("display_date <=") && query.sql.includes("display_business_type=$6::text") && query.sql.includes("strpos(lower(coalesce(display_source_number,'')),lower($7::text))>0"));
    }
    assert.ok(page.sql.includes("ORDER BY posted_at DESC, id DESC LIMIT $8 OFFSET $9::bigint"));
    assert.deepEqual(page.values.slice(0, 7), count.values);
    assert.deepEqual(page.values.slice(7), [20, "20"]);
    assert.deepEqual(legacy.releases, [undefined]);
    assert.deepEqual(numbered.releases, [undefined]);
});
test("SCRIPTED ledger PG: abort while COMMIT completes suppresses direct-reader result without misreporting or rolling back completed read", async () => {
    const pool = new ScriptedPool();
    const controller = new AbortController();
    pool.afterQuery = stage => { if (stage === "COMMIT")
        controller.abort(); };
    await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(undefined, controller.signal)), code("INVENTORY_READ_ABORTED"));
    assert.equal(stages(pool).at(-1), "COMMIT");
    assert.equal(pool.releases.length, 1);
    assert.deepEqual(pool.releases, [undefined]);
});
// INACTIVE Layer4B scripted projection only, not installed columns or PG proof.
function layer4bDisplay(entry: InventoryLedgerEntry): InventoryLedgerEntry {
    return { ...entry, display: { ...ledgerDisplayEntry(1).display!, sourceNumber: "SYNTHETIC-LAYER4B", balanceTransition: { state: "UNKNOWN", before: null, after: null, reason: "NO_RECORDED_BALANCE_TRANSITION" } } };
}
function layer4bKnown(n: number, before: string, after: string, kind: "SALES" | "TRANSFER" = "SALES", reverse = false, endpoint?: "FROM" | "TO"): InventoryLedgerEntry {
    let e = layer4bDisplay(ledgerEntry(n, kind));
    if (e.source.kind === "TRANSFER" && endpoint)
        e = { ...e, source: { ...e.source, endpoint } };
    return { ...e, eventKind: reverse ? "UNAPPROVE" : "APPROVE", reversesEntryId: reverse ? inventoryId("ledger", 20000 + n) : null,
        quantityDelta: (BigInt(after) - BigInt(before)).toString(), display: { ...e.display!, ...(reverse ? { businessType: "UNAPPROVE" as const } : {}), balanceTransition: { state: "KNOWN", before, after, reason: "RECORDED_BALANCE_TRANSITION" } } };
}
test("LIVE layer4B RED reader: thirteen pre-capability NULL pairs stay UNKNOWN while six new native pairs are exact KNOWN", async () => {
    const pool = new ScriptedPool();
    const old = Array.from({ length: 13 }, (_, n) => layer4bDisplay(ledgerEntry(n, n === 2 ? "CUTOFF_BASELINE" : n % 2 ? "TRANSFER" : "SALES")));
    const h = historyEntries();
    old[10] = { ...layer4bDisplay(h[0]!), id: old[10]!.id, operationId: old[10]!.operationId };
    old[11] = { ...layer4bDisplay(h[1]!), id: old[11]!.id, operationId: old[11]!.operationId };
    const live = [layer4bKnown(13, "9007199254740993", "9007199254740995"), layer4bKnown(14, "83", "85", "SALES", true),
        layer4bKnown(15, "10", "7", "TRANSFER", false, "FROM"), layer4bKnown(16, "4", "7", "TRANSFER"), layer4bKnown(17, "20", "23", "TRANSFER", true, "FROM"), layer4bKnown(18, "8", "5", "TRANSFER", true)];
    pool.entries = [...old, ...live];
    const read = await new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerNumberedParameters()));
    assert.equal(read.data.entries.length, 19);
    assert.deepEqual(read.data.entries.slice(0, 13).map(e => e.display!.balanceTransition), old.map(e => e.display!.balanceTransition));
    assert.deepEqual(read.data.entries.slice(13).map(e => e.display!.balanceTransition), live.map(e => e.display!.balanceTransition));
    assert.ok(pool.calls.every(c => !c.sql.includes("FROM naijue_erp.inventory_balance") && !c.sql.includes("SUM(")));
});
test("LIVE layer4B RED reader: stored int64 endpoints and minimum delta remain exact without Number conversion", async () => {
    const pool = new ScriptedPool();
    pool.entries = [layer4bKnown(1, "9223372036854775807", "-1")];
    const result = await new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerNumberedParameters()));
    assert.deepEqual(result.data.entries[0]!.display!.balanceTransition, pool.entries[0]!.display!.balanceTransition);
});
test("LIVE layer4B RED reader: missing, partial, numeric, noncanonical, overflow and mismatched stored pairs reject, never UNKNOWN", async () => {
    const bad: readonly (readonly [
        unknown,
        unknown
    ])[] = [[undefined, undefined], [null, "2"], ["0", null], [0, 2], ["01", "3"], ["-0", "2"], ["9223372036854775808", "9223372036854775810"], ["0", "3"]];
    for (const [before, after] of bad) {
        const pool = new ScriptedPool();
        pool.entries = [ledgerDisplayEntry(1)];
        pool.transform = (stage, rows) => stage === "numbered-entries" ? rows.map(row => ({ ...row, quantity_before: before, quantity_after: after })) : rows;
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerNumberedParameters())), code("INVENTORY_INTEGRITY_FAILED"));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
        assert.deepEqual(pool.releases, [undefined]);
    }
});
test("LIVE layer4B RED reader: arithmetic-fitting historical and baseline pairs fail closed rather than being presented as KNOWN or UNKNOWN", async () => {
    for (const e of [ledgerEntry(1, "CUTOFF_BASELINE"), ...historyEntries()]) {
        const pool = new ScriptedPool();
        pool.entries = [layer4bDisplay(e)];
        pool.transform = (stage, rows) => stage === "numbered-entries" ? rows.map(row => ({ ...row, quantity_before: "0", quantity_after: e.quantityDelta })) : rows;
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerNumberedParameters())), code("INVENTORY_INTEGRITY_FAILED"));
        assert.equal(stages(pool).at(-1), "ROLLBACK");
    }
});
test("LIVE layer4B RED reader: keyset corrupt lookahead pair rejects before becoming only a hasMore hint", async () => {
    const pool = new ScriptedPool();
    pool.entries = Array.from({ length: 21 }, (_, n) => ledgerEntry(n));
    pool.transform = (stage, rows) => stage === "entries" ? rows.map((row, n) => n === 20 ? { ...row, quantity_before: null, quantity_after: "2" } : row) : rows;
    await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead()), code("INVENTORY_INTEGRITY_FAILED"));
    assert.equal(stages(pool).at(-1), "ROLLBACK");
});
test("LIVE layer4B RED reader: shared original keyset/numbered SQL explicitly selects both stored columns as text without fallback", async () => {
    for (const q of [ledgerParameters(), ledgerNumberedParameters()]) {
        const pool = new ScriptedPool();
        pool.entries = q.page ? [ledgerDisplayEntry(1)] : [ledgerEntry(1)];
        await new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(q));
        const call = pool.calls.find(c => c.sql.includes(q.page ? "inventory-ledger:numbered-entries" : "inventory-ledger:entries"))!;
        assert.match(call.sql, /l\.quantity_before::text AS quantity_before/);
        assert.match(call.sql, /l\.quantity_after::text AS quantity_after/);
        assert.doesNotMatch(call.sql, /coalesce\(l\.quantity_(?:before|after)/i);
    }
});
test("LIVE layer4B keyset: valid stored KNOWN data is checked but legacy keyset response shape remains display-free", async () => {
    const pool = new ScriptedPool();
    pool.entries = [layer4bKnown(1, "83", "85")];
    const result = await new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead());
    assert.equal(Object.hasOwn(result.data.entries[0]!, "display"), false);
    assert.equal(result.data.entries[0]!.quantityDelta, "2");
    assert.equal(stages(pool).at(-1), "COMMIT");
});
test("LIVE layer4B abort: successful stored-pair decode never bypasses existing late-abort suppression", async () => {
    const pool = new ScriptedPool(), controller = new AbortController();
    pool.entries = [layer4bKnown(1, "83", "85")];
    pool.afterQuery = stage => { if (stage === "COMMIT")
        controller.abort(); };
    await assert.rejects(new PostgresInventoryLedgerQueryReader(pool).readLedger(ledgerRead(ledgerNumberedParameters(), controller.signal)), code("INVENTORY_READ_ABORTED"));
    assert.equal(stages(pool).at(-1), "COMMIT");
    assert.deepEqual(pool.releases, [undefined]);
});
test('SCRIPTED current 27 ledger reads ordinary business facts without source/history rows and preserves unknown transitions', async () => {
    const pool = new ScriptedPool();
    pool.entries = [ledgerDisplayEntry()];
    pool.transform = (stage, rows) => stage === 'publication' ? [{ id: ledgerBatchId, ready: true }] : rows;
    let checks = 0;
    const runtime = { profile: 'EXACT27' as const, contract: 'UNIFIED_ORDINARY_RUNTIME27_V1' as const,
        async assertReady(client: object, purpose: 'ORDINARY_DOCUMENT_READ') { assert.equal(client, pool); assert.equal(purpose, 'ORDINARY_DOCUMENT_READ'); checks++; } };
    const reader = new PostgresInventoryLedgerQueryReader(pool, undefined, runtime);
    const result = await reader.readLedger(ledgerRead(ledgerNumberedParameters()));
    assert.equal(result.data.entries[0]!.display!.balanceTransition.state, 'UNKNOWN');
    assert.equal(result.data.entries[0]!.quantityDelta, pool.entries[0]!.quantityDelta);
    assert.ok(checks >= 1);
    const sql = pool.calls.map(c => c.sql).join('\n');
    assert.doesNotMatch(sql, /naijue_erp\.(?:import_record|import_source_row|history_(?:revision|sales|transfer))/i);
    assert.doesNotMatch(sql, /standard_inventory_key_proof|inventory_key_admission/i);
    assert.match(sql, /standard_business_ready\(\)/);
    assert.equal(stages(pool).at(-1), 'COMMIT');
});
test('SCRIPTED current 27 ledger fails closed on unpublished and malformed evidence', async () => {
    for (const rows of [[], [{ id: ledgerBatchId, ready: false }], [{ id: ledgerBatchId, ready: true }, { id: ledgerBatchId, ready: true }]]) {
        const pool = new ScriptedPool();
        pool.transform = (stage, original) => stage === 'publication' ? rows : original;
        const runtime = { profile: 'EXACT27' as const, contract: 'UNIFIED_ORDINARY_RUNTIME27_V1' as const, async assertReady() { } };
        await assert.rejects(new PostgresInventoryLedgerQueryReader(pool, undefined, runtime).readLedger(ledgerRead()));
        assert.equal(stages(pool).at(-1), 'ROLLBACK');
    }
});
test("SCRIPTED ledger reversal: documented action drives labels and count/page filters in both query profiles", async () => {
    for (const runtime27 of [false, true]) {
        const pool = new ScriptedPool();
        pool.runtime27 = runtime27;
        const from = layer4bKnown(0, "7", "10", "TRANSFER", true, "FROM");
        const to = layer4bKnown(1, "6", "3", "TRANSFER", true, "TO");
        const sales = layer4bKnown(2, "8", "11", "SALES", true);
        const original = layer4bKnown(3, "10", "7", "TRANSFER", false, "FROM");
        pool.entries = [from, to, sales, { ...original, display: { ...original.display!, businessType: "TRANSFER_OUT" } }];
        const reader = new PostgresInventoryLedgerQueryReader(pool, undefined, runtime27 ? {
            profile: "EXACT27", contract: "UNIFIED_ORDINARY_RUNTIME27_V1", async assertReady(client, purpose) {
                assert.equal(client, pool);
                assert.equal(purpose, "ORDINARY_DOCUMENT_READ");
            }
        } : undefined);
        const filter = async (businessType: "UNAPPROVE" | "TRANSFER_OUT" | "TRANSFER_IN" | null, page = 1) => (await reader.readLedger(ledgerRead(ledgerNumberedParameters({ page, filter: { dateFrom: null, dateTo: null, source: "", businessType } })))).data;
        const reversal = await filter("UNAPPROVE");
        assert.equal(reversal.filteredTotal, "3");
        assert.deepEqual(reversal.entries.map(e => [e.display!.businessType, e.quantityDelta, e.display!.balanceTransition.after]), [
            ["UNAPPROVE", "3", "10"], ["UNAPPROVE", "-3", "3"], ["UNAPPROVE", "3", "11"],
        ]);
        assert.deepEqual((await filter("TRANSFER_OUT")).entries.map(e => e.id), [original.id]);
        assert.equal((await filter("TRANSFER_IN")).filteredTotal, "0");
        assert.equal((await filter(null)).filteredTotal, "4");
        assert.equal((await filter("UNAPPROVE", 2)).filteredTotal, "3");
        assert.ok(pool.calls.filter(({ values }) => values[5] === "UNAPPROVE").every(({ sql }) => /WHEN l\.event_kind='UNAPPROVE' THEN 'UNAPPROVE'[\s\S]*?THEN 'TRANSFER_IN'/.test(sql)
            && sql.includes("display_business_type=$6::text")));
        pool.transform = (stage, rows) => ["numbered-with-count", "numbered-entries"].includes(stage) ? rows.map(row => row.id === from.id ? { ...row, display_business_type: "TRANSFER_OUT" } : row) : rows;
        await assert.rejects(filter(null), /Invalid trusted inventory ledger response/);
    }
});
