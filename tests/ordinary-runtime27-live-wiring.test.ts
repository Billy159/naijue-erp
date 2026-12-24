import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresOrdinaryDocumentListReader } from '../adapters/postgres/src/ordinary-document-list-reader.ts';
import { buildHistoricalSalesHallEvidence } from '../packages/application/src/historical-sales-hall-evidence.ts';
import { entityId } from '../packages/domain/src/values.ts';
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const normalized = (sql: string) => sql.replace(/\s+/g, ' ').trim();
const nativeTables = (sql: string) => new Set([...sql.matchAll(/\b(?:FROM|JOIN) naijue_erp\.([a-z_]+)\b/gi)].map((match) => match[1]!));
test('runtime27 ordinary count and page bind one authorized snapshot; only the visible historical page projects sealed facts', async () => {
    const calls: {
        sql: string;
        values: unknown[];
    }[] = [], sequence: string[] = [];
    let connections = 0, releases = 0;
    const evidence = buildHistoricalSalesHallEvidence({ originalHallId: null, warehouseId: id(7), warehouseHallId: id(2), warehouseVersion: 3, capturedAt: '2026-01-01T00:00:00Z' });
    const historicalRow = { id: id(5), stock_basis: 'CUTOFF_HISTORY', number: '合成旧单', business_type: 'SALE', business_date: '2026-01-02',
        hall_id: id(2), customer_id: id(6), salesperson_id: null, warehouse_id: id(7), status: 'DRAFT', version: 1, responsible_staff_id: null, responsible_name: null, approved_by_name: null, created_by_name: null,
        gross_amount: '2.00', order_discount: '0.00', net_due: '2.00', updated_at: null, hall_name: '合成厅', warehouse_name: '合成仓', customer_name: '合成客户', salesperson_name: null,
        quantity: '2', incoming_quantity: '0', outgoing_quantity: '2', product_count: '0', product_items: [], product_has_more: false,
        historical_hall_proofs: [{ verified: true, evidence }] };
    let pageRows: Record<string, unknown>[] = [historicalRow];
    const client = { async query(sql: string, values: unknown[] = []) {
            calls.push({ sql, values: [...values] });
            if (sql.startsWith('BEGIN') || sql === 'COMMIT' || sql === 'ROLLBACK') {
                sequence.push(sql);
                return { rows: [], rowCount: 0 };
            }
            if (sql.includes('read-authorization:identity')) {
                sequence.push('identity');
                return { rows: [{ account_id: id(1), staff_id: id(3), login_enabled: true, role: 'SALESPERSON', employment_status: '在职', hall_id: id(2), native_hall_id: id(2), hall_enabled: true }], rowCount: 1 };
            }
            if (sql.includes('ordinary-document:revision')) {
                sequence.push('revision');
                return { rows: [{ read_snapshot: '100:110:101', database_started_at: '2026-01-01T00:00:00Z', database_identity: 'node:5432:100:erp', business_ready: true }], rowCount: 1 };
            }
            if (sql.includes('ordinary-document:count:sales')) {
                sequence.push('count');
                return { rows: [{ exact_total: '21' }], rowCount: 1 };
            }
            if (sql.includes('ordinary-document:page:sales')) {
                sequence.push('page');
                return { rows: pageRows, rowCount: pageRows.length };
            }
            throw new Error('unexpected ordinary-list query');
        }, release() { releases++; } };
    const reader = new PostgresOrdinaryDocumentListReader({ async connect() { connections++; return client; } }, { profile: 'source-confirmed-unified-native-v1', runtime27: { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady(c: object, p: string) { assert.equal(c, client); assert.equal(p, 'ORDINARY_DOCUMENT_READ'); sequence.push('runtime proof'); } } });
    const warehouse = entityId('warehouse', id(7)), hall = entityId('hall', id(2)), number = '旧单';
    const input = { actor: { accountId: entityId('account', id(1)), hallId: hall }, scope: { kind: 'restricted' as const, clauses: [{ warehouseId: warehouse }] }, parameters: { page: 2, pageSize: 20 as const, filter: { startDate: null, endDate: null, statuses: [], businessTypes: [], hallIds: [], salespersonIds: [], customerIds: [], warehouseIds: [], number } }, signal: new AbortController().signal };
    const result = await reader.readSalesList(input);
    assert.equal(connections, 1);
    assert.equal(releases, 1);
    assert.deepEqual(sequence, ['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'runtime proof', 'identity', 'revision', 'count', 'page', 'COMMIT']);
    assert.match(result.readRevision, /^[a-f0-9]{64}$/);
    assert.equal(result.page, 2);
    assert.equal(result.pageSize, 20);
    assert.equal(result.exactTotal, 21n);
    assert.deepEqual(result.items.map(row => row.id), [historicalRow.id]);
    assert.equal(result.items[0]?.categorySummary.basis, 'UNKNOWN');
    const count = calls.find(x => x.sql.includes('ordinary-document:count'))!, page = calls.find(x => x.sql.includes('ordinary-document:page'))!;
    assert.deepEqual(count.values, [warehouse, hall, id(1), number]);
    assert.deepEqual(page.values, [...count.values, 20, '20']);
    const where = normalized(count.sql).split(' WHERE ')[1]!;
    assert.match(where, /standard_business_ready\(\).*h\.warehouse_id=\$1::uuid.*\(h\.hall_id=\$2::uuid OR h\.created_by_account_id=\$3::uuid\).*lower\(\$4::text\)/);
    assert.ok(normalized(page.sql).includes(`WHERE ${where} ORDER BY h.created_at DESC NULLS LAST,h.id ASC LIMIT $5 OFFSET $6::bigint`));
    assert.deepEqual(nativeTables(count.sql), new Set(['sales_header']));
    assert.doesNotMatch(count.sql, /import_|audit_change|operation_receipt|historical_hall|LIMIT|OFFSET/i);
    for (const table of nativeTables(page.sql))
        assert.ok(['sales_header', 'sales_line', 'hall', 'warehouse', 'customer', 'staff', 'sku', 'product', 'product_category', 'inventory_balance'].includes(table), `unexpected source/table lookup: ${table}`);
    assert.doesNotMatch(page.sql, /\b(?:import_source\w*|raw_fields|source_file|history_(?:sales|transfer)\w*)\b|\bFOR (?:UPDATE|SHARE)\b/i);
});
test('runtime27 ordinary transfer list binds contiguous SQL parameters for SALESPERSON without unused accountId hole', async () => {
    const calls: { sql: string; values: unknown[] }[] = [];
    const client = { async query(sql: string, values: unknown[] = []) {
        calls.push({ sql, values: [...values] });
        if (sql.startsWith('BEGIN') || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
        if (sql.includes('read-authorization:identity')) return { rows: [{ account_id: id(1), staff_id: id(3), login_enabled: true, role: 'SALESPERSON', employment_status: '在职', hall_id: id(2), native_hall_id: id(2), hall_enabled: true }], rowCount: 1 };
        if (sql.includes('ordinary-document:revision')) return { rows: [{ read_snapshot: '100:110:101', database_started_at: '2026-01-01T00:00:00Z', database_identity: 'node:5432:100:erp', business_ready: true }], rowCount: 1 };
        if (sql.includes('ordinary-document:count:')) return { rows: [{ exact_total: '0' }], rowCount: 1 };
        if (sql.includes('ordinary-document:page:')) return { rows: [], rowCount: 0 };
        throw new Error('unexpected transfer-list query: ' + sql);
    }, release() {} };
    const reader = new PostgresOrdinaryDocumentListReader({ async connect() { return client; } }, { profile: 'source-confirmed-unified-native-v1', runtime27: { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady() {} } });
    const hall = entityId('hall', id(2));
    await reader.readTransferList({ actor: { accountId: entityId('account', id(1)), hallId: hall, role: 'SALESPERSON' }, scope: { kind: 'all' }, parameters: { page: 2, pageSize: 20, filter: { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null } }, signal: new AbortController().signal });
    const count = calls.find(x => x.sql.includes('ordinary-document:count:'))!;
    const page = calls.find(x => x.sql.includes('ordinary-document:page:'))!;
    assert.deepEqual(count.values, [hall]);
    assert.deepEqual(page.values, [hall, 20, '20']);
    assert.ok(normalized(page.sql).includes('LIMIT $2 OFFSET $3::bigint'));
});
import { PostgresSalesQueryReader } from '../adapters/postgres/src/sales-query-reader.ts';
import { PostgresTransferQueryReader } from '../adapters/postgres/src/transfer-query-reader.ts';
test('native27 filter reference reads bind current identity and role to same readonly snapshot', async () => {
    const calls: string[] = [];
    let proofs = 0;
    const client = { async query(sql: string) { calls.push(sql); if (sql.includes('read-authorization:identity'))
            return { rows: [{ account_id: id(1), staff_id: id(3), login_enabled: true, role: 'SALESPERSON', employment_status: '在职', hall_id: id(2), native_hall_id: id(2), hall_enabled: true }], rowCount: 1 }; if (sql.includes('COUNT(*)'))
            return { rows: [{ exact_total: '0' }], rowCount: 1 }; return { rows: [], rowCount: 0 }; }, release() { } };
    const opt = { profile: 'source-confirmed-unified-native-v1' as const, runtime27: { profile: 'EXACT27' as const, contract: 'UNIFIED_ORDINARY_RUNTIME27_V1' as const, async assertReady(c: object) { assert.equal(c, client); proofs++; } } };
    const pool = { async connect() { return client; } };
    const actor = { accountId: entityId('account', id(1)), hallId: entityId('hall', id(2)) }, signal = new AbortController().signal;
    const sales = new PostgresSalesQueryReader(pool, opt);
    await sales.readReferences({ actor, scope: { kind: 'all' }, parameters: { kind: 'hall', search: '', page: 1, pageSize: 20 }, signal });
    assert.ok(calls.some(sql => sql.includes('h.hall_id=') && sql.includes('EXISTS')));
    calls.length = 0;
    const transfer = new PostgresTransferQueryReader(pool, opt);
    await transfer.readWarehouses({ actor: { ...actor, role: 'SALESPERSON' }, scope: { kind: 'all' }, parameters: { search: '', selectedIds: [], page: 1, pageSize: 20 }, signal });
    assert.ok(calls.some(sql => sql.includes('h.created_role=') && sql.includes('EXISTS')));
    assert.equal(proofs, 2);
});
test('native ordinary history reads only current-document audit in authorized snapshot', async () => {
    const calls: string[] = [];
    let check = 0;
    const client = { async query(sql: string) { calls.push(sql); if (sql.includes('read-authorization:identity'))
            return { rows: [{ account_id: id(1), staff_id: id(3), login_enabled: true, role: 'SALESPERSON', employment_status: '在职', hall_id: id(2), native_hall_id: id(2), hall_enabled: true }], rowCount: 1 }; if (sql.startsWith('SELECT h.id FROM'))
            return { rows: [{ id: id(5) }], rowCount: 1 }; if (sql.includes('COUNT(*)'))
            return { rows: [{ exact_total: '1' }], rowCount: 1 }; if (sql.includes('FROM naijue_erp.audit_change'))
            return { rows: [{ id: id(20), operation_id: id(21), actor_account_id: id(1), action: 'APPROVE', occurred_at: '2026-01-01T00:00:00.000Z', old_version: 1, new_version: 2 }], rowCount: 1 }; return { rows: [], rowCount: 0 }; }, release() { } };
    const reader = new PostgresSalesQueryReader({ async connect() { return client; } }, { profile: 'source-confirmed-unified-native-v1', runtime27: { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady() { check++; } } });
    const result = await reader.readHistory({ actor: { accountId: entityId('account', id(1)), hallId: entityId('hall', id(2)) }, scope: { kind: 'all' }, parameters: { salesId: entityId('sales', id(5)), page: 1, pageSize: 20 }, signal: new AbortController().signal });
    assert.equal(check, 1);
    assert.equal(result.exactTotal, 1n);
    assert.equal(result.items[0]?.action, 'APPROVE');
    assert.equal(result.items[0]?.oldVersion, 1);
    assert.ok(calls.some(sql => sql.includes('audit_change') && sql.includes('h.hall_id=')));
    assert.ok(calls.every(sql => !/import_batch|import_source|history_/.test(sql)));
});
