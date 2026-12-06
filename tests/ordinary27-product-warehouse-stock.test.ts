import test from 'node:test';
import assert from 'node:assert/strict';
import { Ordinary27ProductWarehouseStockReader } from '../adapters/postgres/src/ordinary27-product-warehouse-stock-reader.ts';
import { inventoryActor, inventoryScope } from './support/synthetic-inventory-query.ts';
import { entityId } from '../packages/domain/src/values.ts';
const product = entityId('product', '00000000-0000-0000-0000-000000000020'), sku = '00000000-0000-0000-0000-000000000040', signal = new AbortController().signal;
const parameters = { productId: product, page: 1, pageSize: 20 as const };
const read = { actor: inventoryActor, intent: { kind: 'stock' as const, parameters }, grant: { kind: 'stock' as const, productId: product }, parameters, signal };
function fixture(options: {
    present?: boolean;
    inconsistent?: boolean;
    badOverview?: boolean;
    denied?: boolean;
    zeroProof?: string;
    installed?: boolean;
    ready?: boolean;
    stockQuantity?: string;
    warehouseEnabled?: boolean;
    fullCoverage?: boolean;
} = {}) { const calls: string[] = [], bound: unknown[][] = [], w = inventoryScope.warehouses[0]!, enabled = options.warehouseEnabled ?? true; const client = { async query(sql: string, values: unknown[] = []) { calls.push(sql); bound.push(values); let rows: Record<string, unknown>[] = []; if (sql.includes('ordinary-stock:product'))
        rows = [{ id: product }]; if (sql.includes('ordinary-stock:warehouses'))
        rows = [{ id: w.id, hall_id: w.hallId, name: w.label, enabled }]; if (sql.includes('ordinary-stock:count'))
        rows = [{ total: '1', valid_sizes: true }]; if (sql.includes('ordinary-stock:page'))
        rows = enabled ? [{ warehouse_id: w.id, warehouse_name: w.label, sku_id: sku, balance_present: !!options.present, zero_proof_state: options.present ? null : options.zeroProof ?? 'UNKNOWN', quantity: options.present ? options.stockQuantity ?? '0' : null, version: options.present ? 1 : null, last_operation_id: options.present ? '00000000-0000-0000-0000-000000000050' : null, ledger_present: !!options.present || !!options.inconsistent }] : []; if (sql.includes('ordinary-stock:maintained-capability'))
        rows = [{ installed: options.installed === true }]; if (sql.includes('ordinary-stock:maintained-generation'))
        rows = [{ ready: options.ready === true }]; if (sql.includes('ordinary-stock:coverage'))
        rows = [{ full_coverage: options.fullCoverage ?? !enabled }]; if (sql.includes('ordinary-stock:overview'))
        rows = enabled ? [{ warehouse_id: w.id, warehouse_name: w.label, key_count: '1', unknown_keys: options.present || options.zeroProof === 'EXPLICIT_ZERO' ? '0' : '1', known_quantity: options.stockQuantity ?? '0', invalid: !!options.badOverview }] : []; return { rows, rowCount: rows.length }; }, release() { } }; return { calls, bound, pool: { async connect() { return client; } }, authorization: { async authorize() { if (options.denied)
            throw Error('DENIED'); return inventoryScope; } }, runtime: { profile: 'EXACT27' as const, contract: 'UNIFIED_ORDINARY_RUNTIME27_V1' as const, async assertReady(c: object) { assert.equal(c, client); } } }; }
test('ordinary stock preserves missing balance as unknown and avoids import records', async () => { const f = fixture(), reader = new Ordinary27ProductWarehouseStockReader(f.pool, f.authorization, f.runtime), result = await reader.readStock(read); assert.deepEqual(result!.items.map(r => [r.state, r.quantity]), [['UNKNOWN', null]]); assert.ok(f.calls.every(q => !q.includes('import_record'))); assert.ok(f.calls.some(q => q.includes('LIMIT $4 OFFSET $5'))); });
test('explicit zero is known, inconsistent missing balance fails and authorization precedes connection', async () => { const f = fixture({ present: true }); assert.equal((await new Ordinary27ProductWarehouseStockReader(f.pool, f.authorization, f.runtime).readStock(read))!.items[0]!.quantity, '0'); const bad = fixture({ inconsistent: true }); await assert.rejects(new Ordinary27ProductWarehouseStockReader(bad.pool, bad.authorization, bad.runtime).readStock(read)); assert.ok(bad.calls.includes('ROLLBACK')); const denied = fixture({ denied: true }); await assert.rejects(new Ordinary27ProductWarehouseStockReader(denied.pool, denied.authorization, denied.runtime).readStock(read)); assert.deepEqual(denied.calls, []); });
test('overview preserves unknown and authorized-subset semantics', async () => { const f = fixture(), reader = new Ordinary27ProductWarehouseStockReader(f.pool, f.authorization, f.runtime), p = { productId: product, warehouseMode: 'NON_ZERO' as const }; const out = await reader.readOverview({ actor: inventoryActor, intent: { kind: 'stock-overview', parameters: p }, grant: { kind: 'stock', productId: product }, parameters: p, signal }); assert.equal(out!.coverage, 'AUTHORIZED_SUBSET'); assert.deepEqual(out!.total, { state: 'UNKNOWN', quantity: null, unknownSkuWarehouseKeys: 1 }); assert.equal(out!.items[0]!.state, 'UNKNOWN'); assert.ok(f.calls.every(q => !q.includes('import_record'))); const covIdx = f.calls.findIndex(q => q.includes('ordinary-stock:coverage')); assert.ok(covIdx >= 0 && f.calls[covIdx]!.includes('AND w.enabled)') && f.calls[covIdx]!.includes('$3::uuid')); assert.equal(f.bound[covIdx]![2], product); const full = fixture({ fullCoverage: true, zeroProof: 'EXPLICIT_ZERO' }); assert.equal((await new Ordinary27ProductWarehouseStockReader(full.pool, full.authorization, full.runtime).readOverview({ actor: inventoryActor, intent: { kind: 'stock-overview', parameters: p }, grant: { kind: 'stock', productId: product }, parameters: p, signal }))!.coverage, 'ALL_BUSINESS_WAREHOUSES'); const b = fixture({ badOverview: true }); await assert.rejects(new Ordinary27ProductWarehouseStockReader(b.pool, b.authorization, b.runtime).readOverview({ actor: inventoryActor, intent: { kind: 'stock-overview', parameters: p }, grant: { kind: 'stock', productId: product }, parameters: p, signal })); });
test('native sparse zero proof agrees between page and overview; nonzero/malformed proof cannot repair a missing balance', async () => {
    const f = fixture({ zeroProof: 'EXPLICIT_ZERO' }), reader = new Ordinary27ProductWarehouseStockReader(f.pool, f.authorization, f.runtime);
    assert.deepEqual((await reader.readStock(read))!.items.map(r => [r.state, r.quantity]), [['KNOWN', '0']]);
    const p = { productId: product, warehouseMode: 'ALL' as const };
    const out = await reader.readOverview({ actor: inventoryActor, intent: { kind: 'stock-overview', parameters: p }, grant: { kind: 'stock', productId: product }, parameters: p, signal });
    assert.deepEqual(out!.total, { state: 'KNOWN', quantity: '0', unknownSkuWarehouseKeys: 0 });
    assert.equal(out!.counts.zeroWarehouses, 1);
    assert.ok(f.calls.filter(q => q.includes('ordinary-stock:page') || q.includes('ordinary-stock:overview')).every(q => q.includes('standard_inventory_key_proof(w.id,')));
    for (const zeroProof of ['NONZERO', 'FORGED', '']) {
        const bad = fixture({ zeroProof });
        await assert.rejects(new Ordinary27ProductWarehouseStockReader(bad.pool, bad.authorization, bad.runtime).readStock(read));
        assert.ok(bad.calls.includes('ROLLBACK'));
    }
    const conflict = fixture({ zeroProof: 'EXPLICIT_ZERO', inconsistent: true });
    await assert.rejects(new Ordinary27ProductWarehouseStockReader(conflict.pool, conflict.authorization, conflict.runtime).readStock(read));
});
test('certified fast paths preserve zero, negative and unknown; missing certificate falls back', async () => {
    const p = { productId: product, warehouseMode: 'NON_ZERO' as const };
    const detailed = { actor: inventoryActor, intent: { kind: 'stock-overview' as const, parameters: p }, grant: { kind: 'stock' as const, productId: product }, parameters: p, signal };
    for (const [fixtureOptions, state, amount, count] of [
        [{}, 'UNKNOWN', null, 1], [{ zeroProof: 'EXPLICIT_ZERO' }, 'KNOWN', '0', 0], [{ present: true, stockQuantity: '-9' }, 'KNOWN', '-9', 0]
    ] as const) {
        for (const certificate of [{}, { installed: true }, { installed: true, ready: true }]) {
            const f = fixture({ ...fixtureOptions, ...certificate }), reader = new Ordinary27ProductWarehouseStockReader(f.pool, f.authorization, f.runtime);
            const page = await reader.readStock(read);
            assert.deepEqual(page!.items.map(r => [r.state, r.quantity]), [[state, amount]]);
            const overview = await reader.readOverview(detailed);
            assert.deepEqual(overview!.total, { state, quantity: amount, unknownSkuWarehouseKeys: count });
            assert.equal(overview!.counts.returnedWarehouses, amount === '0' ? 0 : 1);
            assert.equal(overview!.coverage, 'AUTHORIZED_SUBSET');
            for (const [i, sql] of f.calls.entries()) {
                if (sql.includes('ordinary-stock:coverage')) {
                    assert.ok(sql.includes('ready' in certificate ? 'CROSS JOIN naijue_erp.sku s LEFT JOIN naijue_erp.inventory_maintained_key_v1 k ON k.warehouse_id=w.id AND k.sku_id=s.id' : 'CROSS JOIN naijue_erp.sku s LEFT JOIN naijue_erp.inventory_balance b ON b.warehouse_id=w.id AND b.sku_id=s.id'));
                    assert.ok(sql.includes("op.status='COMMITTED' AND op.action='IMPORT_CHUNK'"));
                    continue;
                }
                if (!sql.includes('ordinary-stock:page') && !sql.includes('ordinary-stock:overview'))
                    continue;
                assert.ok(sql.includes("op.status='COMMITTED' AND op.action='IMPORT_CHUNK'"));
                assert.equal(sql.includes('standard_inventory_key_proof'), !('ready' in certificate));
                assert.equal(sql.includes('inventory_maintained_key_v1'), ('ready' in certificate));
                assert.deepEqual(f.bound[i]?.slice(0, 3), [product, inventoryScope.warehouses.map(w => w.id), inventoryScope.hallIds]);
                assert.match(sql, /hall_id=ANY\(\$3::uuid\[\]\)/);
                if (sql.includes('ordinary-stock:page'))
                    assert.match(sql, /page_keys AS MATERIALIZED/);
            }
        }
    }
});
test('all disabled warehouses return empty product stock page and zero overview without 403', async () => {
    const f = fixture({ warehouseEnabled: false }), reader = new Ordinary27ProductWarehouseStockReader(f.pool, f.authorization, f.runtime);
    const page = await reader.readStock(read);
    assert.deepEqual({ total: page!.total, items: page!.items }, { total: 0, items: [] });
    const p = { productId: product, warehouseMode: 'ALL' as const };
    const overview = await reader.readOverview({ actor: inventoryActor, intent: { kind: 'stock-overview', parameters: p }, grant: { kind: 'stock', productId: product }, parameters: p, signal });
    assert.equal(overview!.coverage, 'ALL_BUSINESS_WAREHOUSES');
    assert.deepEqual(overview!.counts, { authorizedWarehouses: 0, nonZeroWarehouses: 0, zeroWarehouses: 0, unknownWarehouses: 0, returnedWarehouses: 0 });
    assert.deepEqual(overview!.total, { state: 'KNOWN', quantity: '0', unknownSkuWarehouseKeys: 0 });
    assert.deepEqual(overview!.items, []);
});
