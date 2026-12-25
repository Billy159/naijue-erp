import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PostgresOrdinaryDocumentListReader } from '../adapters/postgres/src/ordinary-document-list-reader.ts';
import { DomainError } from '../packages/domain/src/errors.ts';
import { entityId } from '../packages/domain/src/values.ts';
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const actor = { accountId: entityId('account', id(1)), hallId: entityId('hall', id(2)) };
const transferActor = { ...actor, role: 'SALESPERSON' as const };
const salesFilter = { startDate: null, endDate: null, statuses: [], businessTypes: [], hallIds: [], salespersonIds: [], customerIds: [], warehouseIds: [], number: null };
const transferFilter = { startDate: null, endDate: null, statuses: [], fromWarehouseIds: [], toWarehouseIds: [], number: null };
const sales = () => ({ actor, scope: { kind: 'restricted' as const, clauses: [{ hallId: actor.hallId }] }, parameters: { filter: salesFilter, page: 1, pageSize: 20 as const }, signal: new AbortController().signal });
const transfer = () => ({ actor: transferActor, scope: { kind: 'restricted' as const, clauses: [{ fromHallId: actor.hallId }, { toHallId: actor.hallId }, { createdHallId: actor.hallId, createdRole: 'SALESPERSON' as const }] }, parameters: { filter: transferFilter, page: 1, pageSize: 20 }, signal: new AbortController().signal });
const identity = { account_id: actor.accountId, staff_id: id(3), login_enabled: true, role: 'SALESPERSON', employment_status: '在职', hall_id: actor.hallId, native_hall_id: actor.hallId, hall_enabled: true };
const product = { stock_basis: 'RUNTIME_LEDGER', product_count: '1', product_items: [{ productId: id(9), productCodeSnapshot: '00009', productNameSnapshot: null }], product_has_more: false, category_items: [{ categoryId: id(10), categoryName: '同名', value: '2' }], category_count: '1', category_has_more: false };
const salesRow = (patch: Record<string, unknown> = {}) => ({ id: id(5), number: '旧单0005', business_type: 'SALE', business_date: '2026-01-02', hall_id: id(2), customer_id: id(6), salesperson_id: null, warehouse_id: id(7), status: 'DRAFT', version: 1, responsible_staff_id: null, responsible_name: null, approved_by_name: null, created_by_name: null, gross_amount: '2.00', order_discount: '0.00', net_due: '2.00', updated_at: null, hall_name: '本厅', warehouse_name: '仓库', customer_name: '客户', salesperson_name: null, quantity: '2', incoming_quantity: '0', outgoing_quantity: '2', ...product, ...patch });
const transferRow = (patch: Record<string, unknown> = {}) => ({ id: id(5), number: '旧调0005', business_date: '2026-01-02', from_warehouse_id: id(7), to_warehouse_id: id(8), status: 'DRAFT', version: 1, created_by_staff_id: null, approved_by_staff_id: null, created_by_account_id: null, created_at: null, updated_at: null, responsible_staff_id: null, responsible_name: null, created_by_name: null, approved_by_name: null, from_warehouse_name: '出仓', to_warehouse_name: '入仓', from_hall_name: '本厅', to_hall_name: '另厅', quantity: '2', ...product, ...patch });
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
    maintainedInstalled = false;
    maintainedCertified = false;
    started = '2026-01-01 00:00:00+00';
    identity = { ...identity };
    totals: Record<string, unknown> = { exact_total: '0', quantity: '0', incoming_quantity: '0', outgoing_quantity: '0', gross_amount: '0.00', order_discount: '0.00', net_due: '0.00' };
    onQuery: ((sql: string) => void | Promise<void>) | undefined;
    failure: ((sql: string) => unknown) | undefined;
    async query(sql: string, values: unknown[] = []) { this.calls.push({ sql, values }); await this.onQuery?.(sql); const error = this.failure?.(sql); if (error)
        throw error; if (sql.includes('read-authorization:identity'))
        return { rows: [this.identity], rowCount: 1 }; if (sql.includes('ordinary-document:revision'))
        return { rows: [{ read_snapshot: this.snapshot, database_started_at: this.started, business_ready: this.businessReady, database_identity: 'synthetic:5432:100:erp' }], rowCount: 1 }; if (sql.includes('ordinary-document:initial-page')) {
        const rows = this.pageRows.length ? this.pageRows.map(row => ({ exact_total: this.exactTotal, list_order_created_at: null, ...row })) : [{ id: null, exact_total: this.exactTotal, list_order_created_at: null }];
        return { rows, rowCount: rows.length };
    } if (sql.includes('ordinary-document:count'))
        return { rows: [{ exact_total: this.exactTotal }], rowCount: 1 }; if (sql.includes('ordinary-document:page'))
        return { rows: this.pageRows, rowCount: this.pageRows.length }; if (sql.includes('ordinary-document:maintained-installed'))
        return { rows: [{ installed: this.maintainedInstalled }], rowCount: 1 }; if (sql.includes('ordinary-document:maintained-certified'))
        return { rows: [{ certified: this.maintainedCertified }], rowCount: 1 }; if (sql.includes('ordinary-document:totals'))
        return { rows: [this.totals], rowCount: 1 }; if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql))
        return { rows: [], rowCount: 0 }; throw Error('Unexpected SQL'); }
    release(error?: unknown) { this.released = true; this.releaseError = error; }
}
function reader(client: Client, extra: Record<string, unknown> = {}) { let connects = 0; let checks = 0; const result = new PostgresOrdinaryDocumentListReader({ async connect() { connects++; return client; } }, { profile: 'source-confirmed-ordinary-documents-v1', runtime27: { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady(actual: object, purpose: string) { checks++; assert.equal(actual, client); assert.equal(purpose, 'ORDINARY_DOCUMENT_READ'); assert.match(client.calls[0]!.sql, /REPEATABLE READ READ ONLY/); } }, databaseGeneration: 'synthetic-target-generation', schemaDigest: 'a'.repeat(64), ...extra } as never); return { reader: result, connects: () => connects, checks: () => checks }; }
const rejected = (error: unknown, code: string) => error instanceof DomainError && error.code === code;
// source_file_ref is an existing immutable import pointer, not a raw source-file table.
function assertOrdinary(sql: string) { assert.doesNotMatch(sql, /history_|import_source|source_file\b|raw_fields|FOR UPDATE|FOR SHARE|pg_current_xact_id\(|nextval\(/i); assert.match(sql, /standard_business_ready\(\)/); assert.match(sql, /h\.import_batch_id IS NULL/); assert.match(sql, /b\.id=h\.import_batch_id AND b\.status='IMPORTED'/); }
test('ordinary constructor is inert; absent/fake26/malformed capabilities fail closed', () => { const c = new Client(), f = reader(c); assert.equal(f.connects(), 0); for (const runtime27 of [undefined, { profile: 'EXACT26', contract: 'NATIVE_RUNTIME26_V1', assertReady() { } }, { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', assertReady() { }, extra: true }])
    assert.throws(() => reader(c, { runtime27 })); assert.throws(() => reader(c, { schemaDigest: 'bad' })); });
test('ordinary invalid parameters, malformed scope and prior abort never connect', async () => { const c = new Client(), f = reader(c); for (const input of [{ ...sales(), parameters: { ...sales().parameters, page: 0 } }, { ...sales(), scope: { kind: 'restricted', clauses: [{}] } }, { ...sales(), signal: AbortSignal.abort() }])
    await assert.rejects(f.reader.readSalesList(input as never)); assert.equal(f.connects(), 0); });
test('ordinary sales old+new share native page, current-page previews, exact bigint and nullable creator/time', async () => { const c = new Client(); c.exactTotal = '2'; c.pageRows = [salesRow(), salesRow({ id: id(15), number: '新单0015', status: 'APPROVED', approved_by_name: '陈审核', quantity: '9007199254740993', incoming_quantity: '0', outgoing_quantity: '9007199254740993' })]; const f = reader(c), result = await f.reader.readSalesList(sales()); assert.equal(f.checks(), 1); assert.equal(result.profile, 'ORDINARY_DOCUMENT_LIST_V1'); assert.equal(result.exactTotal, 2n); assert.equal(result.items[1]!.quantity, 9007199254740993n); assert.deepEqual(result.items.map(row => row.approvedByName), [null, '陈审核']); assert.equal(result.items[0]!.createdByName, null); assert.equal(result.items[0]!.updatedAt, null); assert.ok(result.items.every(row => row.dataset === 'LIVE' && row.batchId === null)); assert.ok(!('totals' in result) && !('historyCoverage' in result)); assert.match(result.readRevision, /^[a-f0-9]{64}$/); assert.ok(!result.readRevision.includes(c.snapshot)); assert.equal(c.calls.filter(x => x.sql.includes('ordinary-document:totals')).length, 0); const sql = c.calls.find(x => x.sql.includes('ordinary-document:page'))!.sql; assertOrdinary(sql); assert.match(sql, /approver\.name AS approved_by_name/); assert.match(sql, /LEFT JOIN naijue_erp\.staff approver ON approver\.id=h\.approved_by_staff_id/); assert.match(sql, /page_headers AS MATERIALIZED \(SELECT h\.\*/); assert.doesNotMatch(sql, /page_keys/); assert.match(sql, /FROM page_headers p JOIN naijue_erp\.sales_line/); assert.match(sql, /ORDER BY h\.created_at DESC NULLS LAST,h\.id ASC/); assert.doesNotMatch(sql, /FROM matched|all_lines|total_metrics/); assert.match(sql, /h\.created_by_staff_id/); assert.doesNotMatch(sql, /creator_account|COALESCE\(h\.created_by_staff_id/); assert.equal(c.calls.at(-1)!.sql, 'COMMIT'); assert.equal(c.released, true); });
test('ordinary transfer page applies endpoint/creator hall scope before count and bounded children', async () => { const c = new Client(); c.exactTotal = '1'; c.pageRows = [transferRow()]; const r = await reader(c).reader.readTransferList(transfer()); assert.equal(r.items[0]!.totalQuantity, 2n); assert.equal(r.items[0]!.createdByAccountId, null); for (const call of c.calls.filter(x => /ordinary-document:(count|page)/.test(x.sql))) {
    assertOrdinary(call.sql);
    assert.match(call.sql, /fw\.hall_id/);
    assert.match(call.sql, /tw\.hall_id/);
    assert.match(call.sql, /h\.created_hall_id/);
    assert.match(call.sql, /h\.created_role/);
} assert.match(c.calls.find(x => x.sql.includes('ordinary-document:page'))!.sql, /FROM page_headers p JOIN naijue_erp\.transfer_line/); });
test('ordinary revision binds pagination, target, kind, filter and identity scope', async () => {
    const c = new Client(), f = reader(c), input = sales();
    const list = () => f.reader.readSalesList(input);
    const { readRevision } = await list();
    assert.equal((await list()).readRevision, readRevision);
    assert.notEqual((await f.reader.readSalesList({ ...input, parameters: { ...input.parameters, page: 2, pageSize: 100 } })).readRevision, readRevision);
    c.snapshot = '101:112:103';
    assert.notEqual((await list()).readRevision, readRevision);
    c.snapshot = '100:110:101';
    assert.notEqual((await f.reader.readTransferList(transfer())).readRevision, readRevision);
    assert.notEqual((await f.reader.readSalesList({ ...input, parameters: { ...input.parameters, filter: { ...salesFilter, number: 'new' } } })).readRevision, readRevision);
    const scope = { kind: 'restricted' as const, clauses: [{ warehouseId: entityId('warehouse', id(7)) }] };
    assert.notEqual((await f.reader.readSalesList({ ...input, scope })).readRevision, readRevision);
    assert.notEqual((await reader(c, { databaseGeneration: 'other-target' }).reader.readSalesList(input)).readRevision, readRevision);
    c.started = '2026-02-01 00:00:00+00';
    assert.notEqual((await list()).readRevision, readRevision);
});
test('ordinary filter values stay bound, are intersections, and precede count/page', async () => { const c = new Client(), input = sales(); input.parameters.filter = { ...salesFilter, number: "%'_\\ OR TRUE", statuses: ['DRAFT'], hallIds: [actor.hallId] } as never; await reader(c).reader.readSalesList(input); for (const call of c.calls.filter(x => /ordinary-document:(count|page)/.test(x.sql))) {
    assert.ok(call.values.includes(input.parameters.filter.number));
    assert.ok(!call.sql.includes(input.parameters.filter.number!));
    assert.match(call.sql, /strpos\(lower\(h.number\),lower\(\$\d+::text\)\)>0/);
    assert.match(call.sql, /h.status=ANY\(\$\d+::text\[\]\)/);
    assert.match(call.sql, /h.hall_id=ANY\(\$\d+::uuid\[\]\)/);
    assert.doesNotMatch(call.sql, /\bLIKE\b/);
} });
test('ordinary sales list row metrics include gift lines while preserving nullable decoding', async () => { const c = new Client(); c.exactTotal = '1'; c.pageRows = [salesRow({ quantity: null, incoming_quantity: null, outgoing_quantity: null })]; const result = await reader(c).reader.readSalesList(sales()); assert.equal(result.items[0]!.quantity, null); assert.deepEqual(result.items[0]!.categorySummary, { basis: 'UNKNOWN', metric: 'QUANTITY', items: [], hasMore: false, categoryCount: null }); const pageSql = c.calls.find(x => x.sql.includes('ordinary-document:page'))!.sql; assert.match(pageSql, /sum\(quantity\) AS quantity/); assert.doesNotMatch(pageSql, /sum\(CASE WHEN is_gift IS FALSE THEN quantity/); });
test('ordinary malformed/duplicate/page-count/partial-null summary facts roll back rather than fake zero', async () => { for (const rows of [[salesRow(), salesRow()], [salesRow({ incoming_quantity: null })], [salesRow({ quantity: '3' })], [salesRow({ product_count: '0' })], [salesRow({ category_count: '0' })], []]) {
    const c = new Client();
    c.exactTotal = rows.length === 2 ? '2' : '1';
    c.pageRows = rows;
    await assert.rejects(reader(c).reader.readSalesList(sales()));
    assert.equal(c.calls.at(-1)!.sql, 'ROLLBACK');
    assert.equal(c.released, true);
} });
test('ordinary empty out-of-range page preserves exact total without detail or totals hydration', async () => { const c = new Client(); c.exactTotal = '5'; const result = await reader(c).reader.readSalesList({ ...sales(), parameters: { ...sales().parameters, page: 2 } }); assert.equal(result.exactTotal, 5n); assert.deepEqual(result.items, []); assert.equal(c.calls.length, 6); });
test('ordinary sales totals keep exact counts, arbitrary-precision amounts and the original page revision', async () => {
    const c = new Client(), f = reader(c);
    c.exactTotal = '9007199254740993';
    c.pageRows = Array.from({ length: 20 }, (_, index) => salesRow({ id: id(index + 10) }));
    const page = await f.reader.readSalesList(sales());
    c.totals = {
        exact_total: c.exactTotal, quantity: '900719925474099312345', incoming_quantity: '123', outgoing_quantity: '900719925474099312468',
        gross_amount: '900719925474099312346.99', order_discount: '1.01', net_due: '900719925474099312345.98',
    };
    c.calls = [];
    const result = await f.reader.readSalesTotals({ ...sales(), parameters: { filter: salesFilter, expectedRevision: page.readRevision } });
    assert.equal(result.profile, 'ORDINARY_DOCUMENT_TOTALS_V1');
    assert.equal(result.readRevision, page.readRevision);
    assert.equal(result.exactTotal, page.exactTotal);
    assert.equal(result.totals.quantity, 900719925474099312345n);
    assert.equal(result.totals.netDue, 90071992547409931234598n);
    const sql = c.calls.find(x => x.sql.includes('ordinary-document:totals'))!.sql;
    assertOrdinary(sql);
    assert.match(sql, /header_totals AS/);
    assert.match(sql, /line_totals AS/);
    assert.doesNotMatch(sql, /LIMIT|OFFSET/);
});
test('ordinary totals stay available across unrelated transactions and use fresh off-page matches', async () => {
    const c = new Client(), f = reader(c);
    c.exactTotal = '21';
    c.pageRows = Array.from({ length: 20 }, (_, index) => salesRow({ id: id(index + 10) }));
    const page = await f.reader.readSalesList(sales());
    c.snapshot = '110:120:';
    c.totals = { exact_total: '21', quantity: '80', incoming_quantity: '0', outgoing_quantity: '80', gross_amount: '80.00', order_discount: '1.00', net_due: '79.00' };
    c.calls = [];
    const result = await f.reader.readSalesTotals({ ...sales(), parameters: { filter: salesFilter, expectedRevision: page.readRevision } });
    assert.equal(result.readRevision, page.readRevision);
    assert.equal(result.totals.netDue, 7900n);
    assert.deepEqual(c.calls.flatMap(x => x.sql.match(/ordinary-document:(?:count|page|totals)/g) ?? []), ['ordinary-document:count', 'ordinary-document:page', 'ordinary-document:totals']);
    assert.equal(c.calls.at(-1)!.sql, 'COMMIT');
});
test('ordinary totals reject a relevant displayed edit or cardinality change before scanning matched lines', async () => {
    for (const change of ['visible row', 'count']) {
        const c = new Client(), f = reader(c);
        c.exactTotal = '21';
        c.pageRows = Array.from({ length: 20 }, (_, index) => salesRow({ id: id(index + 10) }));
        const page = await f.reader.readSalesList(sales());
        c.snapshot = '110:120:';
        if (change === 'count')
            c.exactTotal = '22';
        else
            c.pageRows[0] = salesRow({ id: id(10), version: 2, gross_amount: '7.00', net_due: '7.00' });
        c.calls = [];
        await assert.rejects(f.reader.readSalesTotals({ ...sales(), parameters: { filter: salesFilter, expectedRevision: page.readRevision } }), e => rejected(e, 'DOCUMENT_READ_CHANGED'));
        assert.ok(!c.calls.some(x => x.sql.includes('ordinary-document:totals')));
        assert.equal(c.calls.at(-1)!.sql, 'ROLLBACK');
    }
});
test('ordinary totals cannot reuse a revision across filters and invalid tokens never connect', async () => { const c = new Client(), f = reader(c), page = await f.reader.readSalesList(sales()); await assert.rejects(f.reader.readSalesTotals({ ...sales(), parameters: { filter: { ...salesFilter, number: 'different' }, expectedRevision: page.readRevision } }), e => rejected(e, 'DOCUMENT_READ_CHANGED')); const fresh = reader(new Client()); for (const expectedRevision of ['', 'a'.repeat(63), 'G'.repeat(64)])
    await assert.rejects(fresh.reader.readSalesTotals({ ...sales(), parameters: { filter: salesFilter, expectedRevision } })); assert.equal(fresh.connects(), 0); });
test('ordinary current identity denial and failed runtime proof prevent document scans', async () => { const c = new Client(); c.identity.login_enabled = false; await assert.rejects(reader(c).reader.readSalesList(sales()), e => rejected(e, 'FORBIDDEN')); assert.equal(c.calls.filter(x => /ordinary-document:(count|page|totals)/.test(x.sql)).length, 0); const d = new Client(); await assert.rejects(reader(d, { runtime27: { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady() { return true; } } }).reader.readSalesList(sales())); assert.equal(d.calls.filter(x => x.sql.includes('read-authorization')).length, 0); });
test('ordinary abort after in-flight SQL stops delivery and rolls back', async () => { const c = new Client(), controller = new AbortController(); c.onQuery = sql => { if (sql.includes('ordinary-document:count'))
    controller.abort(); }; await assert.rejects(reader(c).reader.readSalesList({ ...sales(), signal: controller.signal }), e => rejected(e, 'SALES_READ_ABORTED')); assert.equal(c.calls.at(-1)!.sql, 'ROLLBACK'); assert.equal(c.calls.filter(x => x.sql.includes('ordinary-document:page')).length, 0); });
test('ordinary successful commit followed by abort never issues fictitious rollback', async () => { const c = new Client(), controller = new AbortController(); c.onQuery = sql => { if (sql === 'COMMIT')
    controller.abort(); }; await assert.rejects(reader(c).reader.readSalesList({ ...sales(), signal: controller.signal }), e => rejected(e, 'SALES_READ_ABORTED')); assert.equal(c.calls.at(-1)!.sql, 'COMMIT'); assert.ok(!c.calls.some(x => x.sql === 'ROLLBACK')); });
test('ordinary commit failure discards client; rollback failure retains both causes; no retry', async () => { const c = new Client(); c.failure = sql => sql === 'COMMIT' ? Error('commit failed') : undefined; const f = reader(c); await assert.rejects(f.reader.readSalesList(sales())); assert.equal(f.connects(), 1); assert.ok(c.releaseError instanceof Error); const d = new Client(); d.failure = sql => sql.includes('ordinary-document:count') ? Error('query failed') : sql === 'ROLLBACK' ? Error('rollback failed') : undefined; await assert.rejects(reader(d).reader.readSalesList(sales()), AggregateError); assert.ok(d.releaseError instanceof Error); });
test('ordinary adapter source has no raw source/proof/history import, xid allocator, sequence, cache or lock', () => { const source = readFileSync(new URL('../adapters/postgres/src/ordinary-document-list-reader.ts', import.meta.url), 'utf8'); assert.doesNotMatch(source, /from ["'][^"']*(?:history|sales-query-reader)|pg_current_xact_id\(|nextval\(|FOR UPDATE|FOR SHARE|new Map|import_source_row/); });
test('ordinary revisions canonicalize equivalent selected sets and authorization clause unions', async () => { const c = new Client(), f = reader(c), a = sales(), b = sales(); a.parameters.filter = { ...salesFilter, statuses: ['DRAFT', 'APPROVED'], hallIds: [actor.hallId, entityId('hall', id(22))] } as never; b.parameters.filter = { ...salesFilter, statuses: ['APPROVED', 'DRAFT'], hallIds: [entityId('hall', id(22)), actor.hallId] } as never; assert.equal((await f.reader.readSalesList(a)).readRevision, (await f.reader.readSalesList(b)).readRevision); const t = transfer(), u = transfer(); u.scope.clauses.reverse(); assert.equal((await f.reader.readTransferList(t)).readRevision, (await f.reader.readTransferList(u)).readRevision); });
test('ordinary sums include gift lines and DRAFT+APPROVED in default view without grouping per header', async () => {
    const c = new Client(), f = reader(c);
    c.exactTotal = '1';
    c.pageRows = [salesRow()];
    const page = await f.reader.readSalesList(sales());
    for (const expected of [0n, 49n]) {
        c.totals = { exact_total: '1', quantity: expected.toString(), incoming_quantity: '0',
            outgoing_quantity: expected.toString(), gross_amount: '0.00', order_discount: '0.00', net_due: '0.00' };
        const result = await f.reader.readSalesTotals({ ...sales(), parameters: { filter: salesFilter, expectedRevision: page.readRevision } });
        assert.equal(result.totals.quantity, expected);
    }
    const sql = c.calls.find(x => x.sql.includes('ordinary-document:totals'))!.sql;
    assert.match(sql, /coalesce\(sum\(l\.quantity::numeric\),0\) AS quantity/);
    assert.doesNotMatch(sql, /is_gift IS FALSE/);
    assert.doesNotMatch(sql, /GROUP BY document_id/);
});
test('ordinary abort after readiness, identity or revision stops subsequent scans', async () => { for (const stage of ['read-authorization:identity', 'ordinary-document:revision']) {
    const c = new Client(), controller = new AbortController();
    c.onQuery = sql => { if (sql.includes(stage))
        controller.abort(); };
    await assert.rejects(reader(c).reader.readTransferList({ ...transfer(), signal: controller.signal }), e => rejected(e, 'TRANSFER_READ_ABORTED'));
    assert.ok(!c.calls.some(x => x.sql.includes('ordinary-document:count')));
    assert.equal(c.calls.at(-1)!.sql, 'ROLLBACK');
} });
test('ordinary caller mutation during readiness does not change the captured actor, filter or scope', async () => { const c = new Client(), input = sales(); let resume!: () => void; const blocked = new Promise<void>(resolve => { resume = resolve; }); const f = reader(c, { runtime27: { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady() { await blocked; } } }); const pending = f.reader.readSalesList(input); await Promise.resolve(); input.parameters.filter = { ...salesFilter, number: 'MUTATED' } as never; input.scope.clauses[0]!.hallId = entityId('hall', id(222)); resume(); await pending; const count = c.calls.find(x => x.sql.includes('ordinary-document:count'))!; assert.ok(!count.values.includes('MUTATED')); assert.ok(!count.values.includes(id(222))); assert.ok(count.values.includes(actor.hallId)); });
test('ordinary unpublished business readiness fails before count/page/totals, never successful empty', async () => { const c = new Client(); c.businessReady = false; const f = reader(c); await assert.rejects(f.reader.readSalesList(sales()), e => rejected(e, 'ORDINARY_DOCUMENTS_NOT_READY')); await assert.rejects(f.reader.readTransferList(transfer()), e => rejected(e, 'ORDINARY_DOCUMENTS_NOT_READY')); assert.ok(!c.calls.some(x => /ordinary-document:(count|page|totals)/.test(x.sql))); assert.equal(c.calls.at(-1)!.sql, 'ROLLBACK'); c.businessReady = undefined; await assert.rejects(f.reader.readTransferList(transfer()), e => rejected(e, 'INVALID_DATABASE_VALUE')); });
for (const profile of ['source-confirmed-ordinary-documents-v1', 'source-confirmed-unified-native-v1'] as const)
    for (const kind of ['sales', 'transfers'] as const)
        test(`ordinary ${kind} ${profile} cutoff category metrics retain their original provenance`, async () => {
            const c = new Client();
            c.exactTotal = '2';
            const make = kind === 'sales' ? salesRow : transferRow;
            c.pageRows = [make({ stock_basis: 'CUTOFF_HISTORY' }), make({ id: id(15), stock_basis: 'RUNTIME_LEDGER' })];
            const r = profile === 'source-confirmed-ordinary-documents-v1' ? reader(c).reader : new PostgresOrdinaryDocumentListReader({ async connect() { return c; } }, { profile, runtime27: { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady() { } } });
            const result = kind === 'sales' ? await r.readSalesList(sales()) : await r.readTransferList(transfer());
            if (kind === 'sales')
                assert.deepEqual(result.items[0]!.categorySummary, { basis: 'UNKNOWN', metric: 'QUANTITY', items: [], hasMore: false, categoryCount: null });
            else
                assert.deepEqual(result.items[0]!.categorySummary, result.items[1]!.categorySummary);
            assert.equal(result.items[1]!.categorySummary.basis, 'CURRENT');
            assert.equal(result.items[1]!.categorySummary.items[0]!.categoryName, '同名');
            assert.equal(result.items[0]!.productSummary.productCount, 1n);
            assert.equal(result.exactTotal, 2n);
            const sql = c.calls.find(call => /ordinary-document:(?:initial-page|page)/.test(call.sql))!.sql;
            assert.match(sql, /h\.stock_basis/);
            assert.match(sql, /FROM page_headers p JOIN naijue_erp\.(?:sales|transfer)_line/);
            if (kind === 'sales') {
                assert.match(sql, /LEFT JOIN naijue_erp\.product cp ON cp\.id=s\.product_id LEFT JOIN naijue_erp\.product_category/);
                assert.match(sql, /FROM page_lines WHERE stock_basis='RUNTIME_LEDGER' AND/);
            }
            else {
                assert.match(sql, /LEFT JOIN naijue_erp\.product cp ON cp\.id=s\.product_id LEFT JOIN naijue_erp\.product_category/);
                assert.match(sql, /FROM page_lines WHERE quantity>0/);
            }
            assert.equal(c.calls.filter(call => call.sql.includes('ordinary-document:totals')).length, 0);
        });
test('historical transfer retains saved owner/time when present and does not invent them when absent', async () => {
    const c = new Client();
    c.exactTotal = '2';
    const updatedAt = '2026-01-02T11:00:00Z';
    c.pageRows = [transferRow({ stock_basis: 'CUTOFF_HISTORY' }), transferRow({ id: id(15), stock_basis: 'CUTOFF_HISTORY', updated_at: updatedAt, responsible_staff_id: id(3), responsible_name: '合成负责人' })];
    const result = await reader(c).reader.readTransferList(transfer());
    assert.deepEqual(result.items.map(row => [row.responsibleName, row.updatedAt, row.categorySummary.basis]), [[null, null, 'CURRENT'], ['合成负责人', updatedAt, 'CURRENT']]);
    assert.equal(result.items[0]?.totalQuantity, 2n);
    assert.ok(!c.calls.some(call => call.sql.includes('ordinary-document:totals')));
});
test('ordinary category basis rejects missing or invalid stock provenance rather than inventing current classification', async () => {
    for (const stock_basis of [undefined, null, 'UNKNOWN'])
        for (const kind of ['sales', 'transfers'] as const) {
            const c = new Client();
            c.exactTotal = '1';
            c.pageRows = [(kind === 'sales' ? salesRow : transferRow)({ stock_basis })];
            const f = reader(c);
            await assert.rejects(kind === 'sales' ? f.reader.readSalesList(sales()) : f.reader.readTransferList(transfer()), error => rejected(error, 'INVALID_DATABASE_VALUE'));
            assert.equal(c.calls.at(-1)!.sql, 'ROLLBACK');
        }
});
test('ordinary later pages sort authorized keys then hydrate only selected headers within the same transaction', async () => { for (const kind of ['sales', 'transfer'] as const) {
    const c = new Client(), f = reader(c);
    if (kind === 'sales') {
        const input = sales();
        await f.reader.readSalesList({ ...input, parameters: { ...input.parameters, page: 501 } });
    }
    else {
        const input = transfer();
        await f.reader.readTransferList({ ...input, parameters: { ...input.parameters, page: 501 } });
    }
    const page = c.calls.find(x => x.sql.includes('ordinary-document:page'))!;
    assertOrdinary(page.sql);
    assert.match(page.sql, new RegExp('page_keys AS MATERIALIZED \\(SELECT h\\.id,h\\.created_at FROM naijue_erp\\.' + kind + '_header'));
    assert.match(page.sql, new RegExp('FROM page_keys k JOIN naijue_erp\\.' + kind + '_header h ON h\\.id=k\\.id'));
    assert.match(page.sql, /ORDER BY h\.created_at DESC NULLS LAST,h\.id ASC LIMIT .* OFFSET/);
    assert.equal(page.values.at(-1), String(Number(page.values.at(-2)) * 500));
    assert.equal(c.calls.at(-1)!.sql, 'COMMIT');
} });
test('pure return list proof uses all visible lines, including gifts, and never authorizes a cutoff row', async () => {
    const c = new Client();
    c.exactTotal = '3';
    const qty = { business_type: 'RETURN', quantity: '-1', incoming_quantity: '1', outgoing_quantity: '0' };
    c.pageRows = [salesRow({ ...qty, pure_return_lines: true }), salesRow({ ...qty, id: id(22), pure_return_lines: false }),
        salesRow({ ...qty, id: id(23), stock_basis: 'CUTOFF_HISTORY', pure_return_lines: true })];
    const p = await reader(c).reader.readSalesList(sales());
    assert.deepEqual(p.items.map(row => row.currentPureReturn), [true, undefined, undefined]);
    const relevant = c.calls.find(row => row.sql.includes('ordinary-document:page'))!.sql;
    assert.match(relevant, /bool_and\(quantity<0\) AS pure_return_lines/);
    assert.match(relevant, /JOIN naijue_erp.sales_line l ON l.sales_id=p.id AND l.is_current/);
});
test('App21 transfer native page keeps one scoped count, bounded page and no sales historical approval or totals', async () => {
    const c = new Client();
    // Native options are a closed bag; use the same capability type with native-only fields.
    const reader27 = new PostgresOrdinaryDocumentListReader({ async connect() { return c; } }, {
        profile: 'source-confirmed-unified-native-v1',
        runtime27: { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady(actual, purpose) { assert.equal(actual, c); assert.equal(purpose, 'ORDINARY_DOCUMENT_READ'); } }
    });
    const input = transfer();
    input.parameters.pageSize = 50;
    input.parameters.filter = { ...transferFilter, statuses: ['DRAFT'], startDate: '2026-01-02', number: "调拨%_字面" } as never;
    c.exactTotal = '1';
    c.pageRows = [transferRow()];
    const result = await reader27.readTransferList(input);
    assert.equal(result.exactTotal, 1n);
    const list = c.calls.filter(call => call.sql.includes('ordinary-document:count:') || call.sql.includes('ordinary-document:page:'));
    assert.equal(list.length, 2);
    const [count, page] = list;
    assert.match(count!.sql, /ordinary-document:count:transfers/);
    assert.match(page!.sql, /ordinary-document:page:transfers/);
    assert.doesNotMatch(count!.sql, /transfer_line|page_headers|hall_results/);
    assert.match(page!.sql, /FROM page_headers p JOIN naijue_erp\.transfer_line l ON l\.transfer_id=p\.id AND l\.is_current/);
    for (const call of list) {
        assert.match(call.sql, /standard_business_ready\(\)/);
        assert.match(call.sql, /\(fw\.hall_id=\$\d+::uuid OR tw\.hall_id=\$\d+::uuid OR \(h\.created_hall_id=\$\d+::uuid AND h\.created_role='SALESPERSON'\)\)/);
        assert.match(call.sql, /strpos\(lower\(h\.number\),lower\(\$\d+::text\)\)>0/);
        assert.ok(!call.sql.includes(input.parameters.filter.number!));
        assert.doesNotMatch(call.sql, /historical_hall_proofs|hall_results|ordinary-document:totals/);
    }
    assert.deepEqual(page!.values, [...count!.values, 50, '0']);
    assert.equal(c.calls.at(-1)!.sql, 'COMMIT');
});
test('App21 transfer keeps original driver failure and rolls back; COUNT and PAGE remain distinguishable', async () => {
    for (const phase of ['count', 'page']) {
        const c = new Client(), failure = Object.assign(new Error('synthetic timeout'), { code: '57014' });
        c.exactTotal = '1';
        c.pageRows = [transferRow()];
        c.failure = sql => sql.includes('ordinary-document:' + phase + ':transfers') ? failure : undefined;
        await assert.rejects(reader(c).reader.readTransferList(transfer()), error => error === failure);
        assert.equal(c.calls.at(-1)!.sql, 'ROLLBACK');
        assert.ok(!c.calls.some(call => call.sql === 'COMMIT' || call.sql.includes('ordinary-document:totals:')));
        assert.equal(c.calls.some(call => call.sql.includes('ordinary-document:page:transfers')), phase === 'page');
        assert.equal(c.released, true);
    }
});
test('App21 transfer mismatched authorized count and hydrated page refuses delivery', async () => {
    const c = new Client();
    // Models a header counted through warehouses whose PAGE hall join supplies no row.
    c.exactTotal = '1';
    c.pageRows = [];
    await assert.rejects(reader(c).reader.readTransferList(transfer()), error => rejected(error, 'INVALID_DATABASE_VALUE'));
    assert.equal(c.calls.at(-1)!.sql, 'ROLLBACK');
    assert.ok(!c.calls.some(call => call.sql === 'COMMIT'));
    assert.equal(c.released, true);
});
function nativeInitial(client: Client) {
    return new PostgresOrdinaryDocumentListReader({ async connect() { return client; } }, {
        profile: 'source-confirmed-unified-native-v1',
        runtime27: { profile: 'EXACT27', contract: 'UNIFIED_ORDINARY_RUNTIME27_V1', async assertReady(actual, purpose) {
                assert.equal(actual, client);
                assert.equal(purpose, 'ORDINARY_DOCUMENT_READ');
                assert.equal(client.calls[0]?.sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            } },
    });
}
test('native initial page gets exact count and bounded rows through one guarded dispatch, independently of totals', async () => {
    for (const kind of ['sales', 'transfers'] as const) {
        const c = new Client(), f = nativeInitial(c);
        c.exactTotal = '1';
        c.pageRows = [kind === 'sales' ? salesRow() : transferRow()];
        const page = kind === 'sales' ? await f.readSalesList(sales()) : await f.readTransferList(transfer());
        const initial = c.calls.filter(x => x.sql.startsWith('/* ordinary-document:initial-page:'));
        assert.equal(initial.length, 1);
        const sql = initial[0]!.sql;
        assert.match(sql, /WITH exact_count AS \(SELECT count\(\*\)::text/);
        assert.match(sql, /page_headers AS MATERIALIZED/);
        assert.match(sql, /LEFT JOIN first_page ON TRUE/);
        assert.match(sql, /ORDER BY first_page\.list_order_created_at DESC NULLS LAST,first_page\.id ASC/);
        assert.equal(sql.match(/standard_business_ready\(\)/g)?.length, 2);
        assert.equal(c.calls.filter(x => /^\/\* ordinary-document:(count|page|totals)/.test(x.sql)).length, 0);
        assert.equal(page.exactTotal, 1n);
        assert.equal(page.items.length, 1);
        assert.ok(!('exact_total' in page.items[0]!) && !('list_order_created_at' in page.items[0]!));
        if (kind === 'transfers') {
            c.calls = [];
            c.totals = { exact_total: '1', total_quantity: '2' };
            const totals = await f.readTransferTotals({ ...transfer(), parameters: { filter: transferFilter, expectedRevision: page.readRevision } });
            assert.equal(totals.readRevision, page.readRevision);
            assert.equal(totals.exactTotal, 1n);
            assert.equal(totals.totals.totalQuantity, 2n);
            assert.ok(c.calls.some(x => x.sql.startsWith('/* ordinary-document:totals:transfers')));
            assert.ok(!c.calls.some(x => x.sql.startsWith('/* ordinary-document:initial-page:')));
            continue;
        }
        c.calls = [];
        c.totals = { exact_total: '1', quantity: '2', incoming_quantity: '0', outgoing_quantity: '2', gross_amount: '2.00', order_discount: '0.00', net_due: '2.00' };
        const totals = await f.readSalesTotals({ ...sales(), parameters: { filter: salesFilter, expectedRevision: page.readRevision } });
        assert.equal(totals.readRevision, page.readRevision);
        assert.equal(totals.exactTotal, 1n);
        assert.ok(c.calls.some(x => x.sql.startsWith('/* ordinary-document:count:')));
        assert.ok(!c.calls.some(x => x.sql.startsWith('/* ordinary-document:initial-page:')));
    }
});
test('native initial page preserves a true empty result and refuses missing, inconsistent or cancelled rows', async () => {
    const empty = new Client();
    assert.deepEqual((await nativeInitial(empty).readSalesList(sales())).items, []);
    for (const rows of [[], [salesRow({ exact_total: '2' })], [salesRow(), salesRow({ id: id(9), exact_total: '0' })]]) {
        const c = new Client();
        c.exactTotal = rows.length === 2 ? '2' : '1';
        c.pageRows = rows;
        await assert.rejects(nativeInitial(c).readSalesList(sales()), error => rejected(error, 'INVALID_DATABASE_VALUE'));
        assert.equal(c.calls.at(-1)?.sql, 'ROLLBACK');
    }
    const c = new Client(), controller = new AbortController();
    c.onQuery = sql => { if (sql.startsWith('/* ordinary-document:initial-page:'))
        controller.abort(); };
    await assert.rejects(nativeInitial(c).readTransferList({ ...transfer(), signal: controller.signal }), error => rejected(error, 'TRANSFER_READ_ABORTED'));
    assert.equal(c.calls.at(-1)?.sql, 'ROLLBACK');
    const d = new Client();
    d.identity.login_enabled = false;
    await assert.rejects(nativeInitial(d).readSalesList(sales()), error => rejected(error, 'FORBIDDEN'));
    assert.ok(!d.calls.some(x => x.sql.includes('initial-page')));
});
test('maintained EXACT27 totals use only certified source and preserve original predicates and gift semantics', async () => {
    for (const mode of ['absent', 'disabled', 'certified'] as const) {
        const c = new Client();
        c.maintainedInstalled = mode !== 'absent';
        c.maintainedCertified = mode === 'certified';
        c.exactTotal = '1';
        c.pageRows = [salesRow()];
        c.totals = {
            exact_total: '1', quantity: null, incoming_quantity: null, outgoing_quantity: null,
            gross_amount: '2.00', order_discount: '0.00', net_due: '2.00'
        };
        const f = nativeInitial(c);
        const page = await f.readSalesList(sales());
        assert.ok(!c.calls.some(x => x.sql.includes('ordinary-document:maintained')));
        const answer = await f.readSalesTotals({ ...sales(), parameters: { filter: salesFilter, expectedRevision: page.readRevision } });
        assert.equal(answer.totals.quantity, null);
        assert.equal(answer.totals.netDue, 200n);
        const sql = c.calls.find(x => x.sql.includes('ordinary-document:totals:sales'))!.sql;
        assert.match(sql, /standard_business_ready\(\)/);
        if (mode !== 'absent') {
            const certSql = c.calls.find(x => x.sql.includes('ordinary-document:maintained-certified'))!.sql;
            assert.match(certSql, /pg_catalog\.pg_get_functiondef\(pg_catalog\.to_regprocedure\('naijue_erp\.refresh_sales_maintained_totals_v1\(uuid\[\]\)'\)\) NOT LIKE '%is_gift IS FALSE%'/);
        }
        if (mode === 'certified') {
            assert.ok(sql.includes(`JOIN naijue_erp.sales_maintained_totals_v1 l ON l.document_id=h.id`));
            assert.ok(sql.includes('missing_maintained'));
            assert.ok(!sql.includes('unknown_count>0'));
        }
        else
            assert.ok(sql.includes(`JOIN naijue_erp.sales_line l ON l.sales_id=h.id AND l.is_current`));
        const pageSql = c.calls.find(x => x.sql.includes('ordinary-document:initial-page:sales'))!.sql;
        assert.ok(!pageSql.includes('draft_approval_flags') && !pageSql.includes('draft_stock_shortage'));
    }
});
test('maintained EXACT27 totals fall back to live line aggregation when any matched document with lines is missing from maintained totals', async () => {
    // Sales fallback
    {
        const c = new Client();
        c.maintainedInstalled = true;
        c.maintainedCertified = true;
        c.exactTotal = '2';
        c.pageRows = [salesRow(), salesRow({ id: id(15), number: '新单0015', quantity: '11', incoming_quantity: '0', outgoing_quantity: '11' })];
        const f = nativeInitial(c);
        const page = await f.readSalesList(sales());
        c.totals = {
            exact_total: '2', missing_maintained: true, quantity: '35', incoming_quantity: '0', outgoing_quantity: '35',
            gross_amount: '19555.00', order_discount: '0.00', net_due: '19555.00',
        };
        c.onQuery = sql => {
            if (sql.includes('ordinary-document:totals:sales') && sql.includes('JOIN naijue_erp.sales_line l ON l.sales_id=h.id AND l.is_current')) {
                c.totals = {
                    exact_total: '2', missing_maintained: false, quantity: '46', incoming_quantity: '0', outgoing_quantity: '46',
                    gross_amount: '19555.00', order_discount: '0.00', net_due: '19555.00',
                };
            }
        };
        const answer = await f.readSalesTotals({ ...sales(), parameters: { filter: salesFilter, expectedRevision: page.readRevision } });
        assert.equal(answer.totals.quantity, 46n);
        assert.equal(answer.totals.netDue, 1955500n);
        const totalsCalls = c.calls.filter(x => x.sql.includes('ordinary-document:totals:sales'));
        assert.equal(totalsCalls.length, 2);
        assert.ok(totalsCalls[0]!.sql.includes('sales_maintained_totals_v1'));
        assert.ok(totalsCalls[0]!.sql.includes('missing_maintained'));
        assert.ok(totalsCalls[1]!.sql.includes('JOIN naijue_erp.sales_line l ON l.sales_id=h.id AND l.is_current'));
    }
    // Transfer fallback
    {
        const c = new Client();
        c.maintainedInstalled = true;
        c.maintainedCertified = true;
        c.exactTotal = '2';
        c.pageRows = [transferRow(), transferRow({ id: id(15), number: '新调0015', quantity: '8' })];
        const f = nativeInitial(c);
        const page = await f.readTransferList(transfer());
        c.totals = { exact_total: '2', missing_maintained: true, total_quantity: '2' };
        c.onQuery = sql => {
            if (sql.includes('ordinary-document:totals:transfers') && sql.includes('JOIN naijue_erp.transfer_line l ON l.transfer_id=h.id AND l.is_current')) {
                c.totals = { exact_total: '2', missing_maintained: false, total_quantity: '10' };
            }
        };
        const answer = await f.readTransferTotals({ ...transfer(), parameters: { filter: transferFilter, expectedRevision: page.readRevision } });
        assert.equal(answer.totals.totalQuantity, 10n);
        const totalsCalls = c.calls.filter(x => x.sql.includes('ordinary-document:totals:transfers'));
        assert.equal(totalsCalls.length, 2);
        assert.ok(totalsCalls[0]!.sql.includes('transfer_maintained_totals_v1'));
        assert.ok(totalsCalls[0]!.sql.includes('missing_maintained'));
        assert.ok(totalsCalls[1]!.sql.includes('JOIN naijue_erp.transfer_line l ON l.transfer_id=h.id AND l.is_current'));
    }
});
test('ordinary sales list projects current category names for cutoff history without inventing quantities', async () => {
    const c = new Client();
    c.exactTotal = '1';
    c.pageRows = [salesRow({ stock_basis: 'CUTOFF_HISTORY', quantity: null, incoming_quantity: null, outgoing_quantity: null, current_category_names: ['西服', '长裤'] })];
    const result = await reader(c).reader.readSalesList(sales());
    assert.deepEqual(result.items[0]!.currentCategoryNames, ['西服', '长裤']);
    assert.equal(result.items[0]!.quantity, null);
    assert.equal(result.items[0]!.categorySummary.basis, 'UNKNOWN');
});
test('ordinary transfer totals verify revision, enforce hall scope, and reject changed page or invalid tokens', async () => {
    const c = new Client();
    c.exactTotal = '2';
    c.pageRows = [transferRow(), transferRow({ id: id(15), number: '新调0015', quantity: '8' })];
    c.totals = { exact_total: '2', total_quantity: '10' };
    const f = reader(c);
    const page = await f.reader.readTransferList(transfer());
    const result = await f.reader.readTransferTotals({ ...transfer(), parameters: { filter: transferFilter, expectedRevision: page.readRevision } });
    assert.equal(result.profile, 'ORDINARY_DOCUMENT_TOTALS_V1');
    assert.equal(result.exactTotal, 2n);
    assert.equal(result.totals.totalQuantity, 10n);
    const sql = c.calls.find(x => x.sql.includes('ordinary-document:totals:transfers'))!.sql;
    assertOrdinary(sql);
    assert.match(sql, /FROM naijue_erp\.transfer_header h JOIN naijue_erp\.warehouse fw/);
    assert.match(sql, /JOIN naijue_erp\.transfer_line l ON l\.transfer_id=h\.id AND l\.is_current/);
    c.exactTotal = '3';
    c.pageRows.push(transferRow({ id: id(16), number: '新调0016', quantity: '1' }));
    await assert.rejects(f.reader.readTransferTotals({ ...transfer(), parameters: { filter: transferFilter, expectedRevision: page.readRevision } }), e => rejected(e, 'DOCUMENT_READ_CHANGED'));
    c.exactTotal = '2';
    c.pageRows.pop();
    await assert.rejects(f.reader.readTransferTotals({ ...transfer(), parameters: { filter: { ...transferFilter, number: 'AL' }, expectedRevision: page.readRevision } }), e => rejected(e, 'DOCUMENT_READ_CHANGED'));
    const fresh = reader(new Client());
    await assert.rejects(fresh.reader.readTransferTotals({ ...transfer(), parameters: { filter: transferFilter, expectedRevision: 'bad' } }), e => rejected(e, 'INVALID_TRANSFER_QUERY'));
    assert.equal(fresh.connects(), 0);
});
