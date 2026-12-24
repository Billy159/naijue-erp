import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresOrdinaryDocumentListReader } from '../adapters/postgres/src/ordinary-document-list-reader.ts';
import { entityId } from '../packages/domain/src/values.ts';
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const actor = { accountId: entityId('account', id(1)), hallId: entityId('hall', id(2)) };
const salesFilter = { startDate: null, endDate: null, statuses: [], businessTypes: [], hallIds: [], salespersonIds: [], customerIds: [], warehouseIds: [], number: null };
const sales = () => ({ actor, scope: { kind: 'restricted' as const, clauses: [{ hallId: actor.hallId }] }, parameters: { filter: salesFilter, page: 1, pageSize: 20 as const }, signal: new AbortController().signal });
const identity = { account_id: actor.accountId, staff_id: id(3), login_enabled: true, role: 'SALESPERSON', employment_status: '在职', hall_id: actor.hallId, native_hall_id: actor.hallId, hall_enabled: true };
const product = { stock_basis: 'RUNTIME_LEDGER', product_count: '1', product_items: [{ productId: id(9), productCodeSnapshot: '00009', productNameSnapshot: null }], product_has_more: false, category_items: [{ categoryId: id(10), categoryName: '同名', value: '2' }], category_count: '1', category_has_more: false };
const salesRow = (patch: Record<string, unknown> = {}) => ({ id: id(5), number: '旧单0005', business_type: 'SALE', business_date: '2026-01-02', hall_id: id(2), customer_id: id(6), salesperson_id: null, warehouse_id: id(7), status: 'DRAFT', version: 1, responsible_staff_id: null, responsible_name: null, approved_by_name: null, created_by_name: null, gross_amount: '2.00', order_discount: '0.00', net_due: '2.00', updated_at: null, hall_name: '本厅', warehouse_name: '仓库', customer_name: '客户', salesperson_name: null, quantity: '2', incoming_quantity: '0', outgoing_quantity: '2', ...product, ...patch });
class Client {
    calls: {
        sql: string;
        values: unknown[];
    }[] = [];
    releaseError: unknown;
    released = false;
    pageRows: Record<string, unknown>[] = [];
    exactTotal = '0';
    snapshot = '100:110:101';
    businessReady: unknown = true;
    started = '2026-01-01 00:00:00+00';
    identity = { ...identity };
    totals: Record<string, unknown> = { exact_total: '0', quantity: '0', incoming_quantity: '0', outgoing_quantity: '0', gross_amount: '0.00', order_discount: '0.00', net_due: '0.00' };
    onQuery: ((sql: string) => void | Promise<void>) | undefined;
    failure: ((sql: string) => unknown) | undefined;
    async query(sql: string, values: unknown[] = []) { this.calls.push({ sql, values }); await this.onQuery?.(sql); const error = this.failure?.(sql); if (error)
        throw error; if (sql.includes('read-authorization:identity'))
        return { rows: [this.identity], rowCount: 1 }; if (sql.includes('ordinary-document:revision'))
        return { rows: [{ read_snapshot: this.snapshot, database_started_at: this.started, business_ready: this.businessReady, database_identity: 'synthetic:5432:100:erp' }], rowCount: 1 }; if (sql.includes('ordinary-document:count'))
        return { rows: [{ exact_total: this.exactTotal }], rowCount: 1 }; if (sql.includes('ordinary-document:page'))
        return { rows: this.pageRows, rowCount: this.pageRows.length }; if (sql.includes('ordinary-document:totals'))
        return { rows: [this.totals], rowCount: 1 }; if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql))
        return { rows: [], rowCount: 0 }; throw Error('Unexpected SQL'); }
    release(error?: unknown) { this.released = true; this.releaseError = error; }
}
function reader(client: Client, extra: Record<string, unknown> = {}) { let connects = 0; let checks = 0; const result = new PostgresOrdinaryDocumentListReader({ async connect() { connects++; return client; } }, { profile: 'source-confirmed-ordinary-documents-v1', runtime27: { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady(actual: object, purpose: string) { checks++; assert.equal(actual, client); assert.equal(purpose, 'ORDINARY_DOCUMENT_READ'); assert.match(client.calls[0]!.sql, /REPEATABLE READ READ ONLY/); } }, databaseGeneration: 'synthetic-target-generation', schemaDigest: 'a'.repeat(64), ...extra } as never); return { reader: result, connects: () => connects, checks: () => checks }; }
test('ordinary sales list reads persisted hall/warehouse and never loads or decodes historical proof', async () => {
    const c = new Client();
    c.identity = { ...identity, role: 'ADMIN' };
    c.exactTotal = '2';
    c.pageRows = [
        salesRow({ stock_basis: 'CUTOFF_HISTORY', hall_id: null, hall_name: null, historical_hall_proofs: [{ verified: false }] }),
        salesRow({ id: id(19), stock_basis: 'CUTOFF_HISTORY', hall_id: id(3), hall_name: '单据原厅', warehouse_id: id(8), warehouse_name: '实际仓', historical_hall_proofs: 'unused' })
    ];
    const result = await reader(c).reader.readSalesList({ ...sales(), scope: { kind: 'all' } });
    assert.deepEqual(result.items.map(item => [item.hallId, item.hallName, item.warehouseId, item.warehouseName]), [
        [null, null, id(7), '仓库'], [id(3), '单据原厅', id(8), '实际仓']
    ]);
    assert.ok(result.items.every(item => !Object.hasOwn(item, 'historicalHallEvidence') && !Object.hasOwn(item, 'historicalHallDiffersFromCurrent')));
    const page = c.calls.find(x => x.sql.includes('ordinary-document:page'))!.sql;
    assert.match(page, /LEFT JOIN naijue_erp\.hall hall ON hall\.id=h\.hall_id JOIN naijue_erp\.warehouse wh ON wh\.id=h\.warehouse_id/);
    assert.doesNotMatch(page, /hall_results|historical_hall|audit_change|operation_receipt|jsonb_array_elements/);
    assert.equal(c.calls.at(-1)!.sql, 'COMMIT');
});
