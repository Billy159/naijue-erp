/** Synthetic protocol tests only; no PostgreSQL or production data. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PostgresProductManagementQueryReader } from '../adapters/postgres/src/product-management-query-reader.ts';
import { actor, sid } from './support/synthetic-fixtures.ts';
const id = sid('product', 9700), fit = sid('fit', 9701);
const parameters = { filter: { productIds: [], categoryIds: [], years: [], seasonIds: [], supplierIds: [], fitIds: [], thicknesses: [], shapeCodes: [] }, page: 2, pageSize: 100 as const };
function fixture(coverage: Record<string, unknown> = { invalid_size: false, missing_sizes: false, invalid_balance: false }, quantity: string | null = '-12', maintained = false) {
    const calls: {
        sql: string;
        values: unknown[];
    }[] = [];
    let proofs = 0;
    const pool = { async connect() { return { async query(sql: string, values: unknown[] = []) { calls.push({ sql, values }); const key = sql.match(/product-management:([^ ]+) \*\//)?.[1]; const rows: Record<string, unknown>[] = sql.includes('ordinary-stock:maintained-capability') ? [{ installed: maintained }] : sql.includes('ordinary-stock:maintained-generation') ? [{ ready: maintained }] : key === 'count' ? [{ exact_total: '101', invalid_category_tree: false }] : key === 'ordinary-stock-coverage' ? [coverage] : key === 'page' ? [{ id, product_code: 'SYNTH', name: 'Synthetic', category_name: 'Category', year: null, season_name: null, supplier_name: null, thickness: null, retail_price: null }] : key === 'fits' ? [{ product_id: id, id: fit, name: 'Fit', code: 'F' }] : key === 'stock' ? [{ id, quantity }] : key === 'candidate-slice' ? [{ exact_total: '1', id, label: 'SYNTH Synthetic', code: 'SYNTH', name: 'Synthetic' }] : []; return { rows, rowCount: rows.length }; }, release() { } }; } };
    const runtime = { profile: 'EXACT27' as const, contract: 'UNIFIED_ORDINARY_RUNTIME27_V1' as const, async assertReady(client: object, purpose: 'ORDINARY_DOCUMENT_READ') { assert.equal(purpose, 'ORDINARY_DOCUMENT_READ'); assert.equal(typeof (client as {
            query: unknown;
        }).query, 'function'); assert.equal(calls.at(-1)?.sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); proofs++; } };
    const reader = new PostgresProductManagementQueryReader(pool, null, null, runtime);
    return { reader, calls, proofs: () => proofs };
}
const read = (totalStock: 'unavailable' | 'all-warehouses') => ({ actor, parameters, grant: { kind: 'all' as const, totalStock }, signal: new AbortController().signal });
test('ordinary27 list uses verified read lease, native catalogue and complete exact stock without source tables', async () => {
    const f = fixture(), result = await f.reader.readList(read('all-warehouses'));
    assert.equal(f.proofs(), 1);
    assert.equal(result.exactTotal, 101);
    assert.equal(result.page, 2);
    assert.equal(result.items[0]?.totalStock, '-12');
    assert.ok(f.calls.every(x => !/(?:import_record|import_source|import_batch)/i.test(x.sql)));
    const count = f.calls.find(x => x.sql.includes('product-management:count'))!, coverage = f.calls.find(x => x.sql.includes('ordinary-stock-coverage'))!, page = f.calls.find(x => x.sql.includes('product-management:page'))!;
    assert.match(count.sql, /p\.deleted_at IS NULL/);
    assert.match(count.sql, /p\.season_ids/);
    assert.match(coverage.sql, /naijue_erp\.inventory_balance/);
    const stockSql = f.calls.find(x => x.sql.includes('product-management:stock */'))!.sql;
    assert.match(stockSql, /standard_inventory_key_proof/);
    assert.match(stockSql, /PUBLISHED_BASELINE_SCOPE_OR_NATIVE_CREATION/);
    assert.match(stockSql, /wh_all_scope_ok/);
    assert.match(stockSql, /EXPLICIT_ZERO/);
    assert.deepEqual(page.values.slice(-2), [100, 100]);
});
test('ordinary27 uses maintained inventory key view when installed and ready', async () => {
    const f = fixture(undefined, '42', true), result = await f.reader.readList(read('all-warehouses'));
    assert.equal(result.items[0]?.totalStock, '42');
    const stockSql = f.calls.find(x => x.sql.includes('product-management:stock */'))!.sql;
    assert.match(stockSql, /inventory_maintained_key_v1/);
    assert.match(stockSql, /k\.balance_present OR k\.proof_state = 'EXPLICIT_ZERO'/);
    assert.doesNotMatch(stockSql, /standard_inventory_key_proof/);
});
test('ordinary27 missing stock stays unknown, while catalog-only and candidates do not touch stock', async () => {
    const incomplete = fixture(undefined, null);
    const unknown = await incomplete.reader.readList(read('all-warehouses'));
    assert.equal(unknown.items[0]?.totalStock, null);
    assert.equal(incomplete.calls.at(-1)?.sql, 'COMMIT');
    const f = fixture();
    const result = await f.reader.readList(read('unavailable'));
    assert.equal(result.items[0]?.totalStock, null);
    assert.ok(!f.calls.some(x => x.sql.includes('stock')));
    await f.reader.readCandidates({ actor, grant: { kind: 'all', totalStock: 'unavailable' }, parameters: { kind: 'product', search: '', selectedIds: [], page: 1, pageSize: 20 }, signal: new AbortController().signal });
    assert.equal(f.proofs(), 2);
    assert.ok(f.calls.every(x => !/(?:import_record|import_source|import_batch)/i.test(x.sql)));
});
test('ordinary27 rejects bad proof and invalid stock evidence before returning rows', async () => {
    const f = fixture({ invalid_size: true, missing_sizes: false, invalid_balance: false });
    await assert.rejects(f.reader.readList(read('all-warehouses')), { code: 'PRODUCT_MANAGEMENT_INTEGRITY_FAILED' });
    assert.throws(() => new PostgresProductManagementQueryReader({ connect: async () => { throw Error('not called'); } }, null, null, { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', assertReady: 42 } as never), TypeError);
});
test('ordinary27 exact zero is distinct from unknown and proof failures stop all business queries', async () => {
    const zero = fixture(undefined, '0');
    assert.equal((await zero.reader.readList(read('all-warehouses'))).items[0]?.totalStock, '0');
    for (const failure of ['reject', 'boolean']) {
        const calls: string[] = [];
        const pool = { async connect() { return { async query(sql: string) { calls.push(sql); return { rows: [], rowCount: 0 }; }, release() { } }; } };
        const runtime = { profile: 'EXACT27' as const, contract: 'UNIFIED_ORDINARY_RUNTIME27_V1' as const, async assertReady() { if (failure === 'reject')
                throw Error('RLS denied'); return true as never; } };
        await assert.rejects(new PostgresProductManagementQueryReader(pool, null, null, runtime).readList(read('unavailable')));
        assert.deepEqual(calls, ['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'ROLLBACK']);
    }
});
test('ordinary27 scopes inventory evidence to the selected page and still rejects a corrupt visible product', async () => {
    const good = Array.from({ length: 100 }, (_, i) => sid('product', 9800 + i)), broken = sid('product', 9900);
    const calls: {
        sql: string;
        values: unknown[];
    }[] = [];
    const pool = { async connect() {
            return {
                async query(sql: string, values: unknown[] = []) {
                    calls.push({ sql, values });
                    const key = sql.match(/product-management:([^ ]+) \*\//)?.[1];
                    const rows: Record<string, unknown>[] = key === 'count' ? [{ exact_total: '101', invalid_category_tree: false }]
                        : key === 'page' ? (values[11] === 0 ? good : [broken]).map(productId => ({
                            id: productId, product_code: 'SYNTH', name: 'Synthetic', category_name: 'Category', year: null, season_name: null,
                            supplier_name: null, thickness: null, retail_price: null
                        }))
                            : key === 'ordinary-stock-coverage' ? [{ invalid_size: false, missing_sizes: false,
                                    invalid_balance: sql.includes('matched_products') || (Array.isArray(values[0]) && values[0].includes(broken)) }]
                                : key === 'stock' ? good.map(id => ({ id, quantity: '7' })) : [];
                    return { rows, rowCount: rows.length };
                }, release() { }
            };
        } };
    let ready = 0;
    const runtime = { profile: 'EXACT27' as const, contract: 'UNIFIED_ORDINARY_RUNTIME27_V1' as const,
        async assertReady(_: object, purpose: 'ORDINARY_DOCUMENT_READ') {
            assert.equal(purpose, 'ORDINARY_DOCUMENT_READ');
            assert.equal(calls.at(-1)?.sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            ready++;
        } };
    const reader = new PostgresProductManagementQueryReader(pool, null, null, runtime);
    const first = await reader.readList({ ...read('all-warehouses'), parameters: { ...parameters, page: 1 } });
    assert.equal(first.exactTotal, 101);
    assert.deepEqual(first.items.map(item => [item.id, item.totalStock]), good.map(id => [id, '7']));
    assert.deepEqual(calls.find(call => call.sql.includes('ordinary-stock-coverage'))?.values, [good]);
    assert.ok(calls.findIndex(call => call.sql.includes('product-management:page')) <
        calls.findIndex(call => call.sql.includes('ordinary-stock-coverage')));
    assert.equal(calls.at(-1)?.sql, 'COMMIT');
    calls.length = 0;
    await assert.rejects(reader.readList(read('all-warehouses')), { code: 'PRODUCT_MANAGEMENT_INTEGRITY_FAILED' });
    assert.deepEqual(calls.find(call => call.sql.includes('ordinary-stock-coverage'))?.values, [[broken]]);
    assert.ok(!calls.some(call => call.sql.includes('product-management:stock */')));
    assert.equal(calls.at(-1)?.sql, 'ROLLBACK');
    assert.equal(ready, 2);
});
