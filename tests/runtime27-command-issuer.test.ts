import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { BoundedPostgresPool } from '../adapters/postgres/src/bounded-pool.ts';
import { entityId } from '../packages/domain/src/values.ts';
import { PostgresAuthenticationStore } from '../adapters/postgres/src/auth-store.ts';
import { createRuntime27CommandIssuer, REQUIRED_NAIJUE_TABLES, verifyDatabaseSchemaReady } from '../adapters/postgres/src/runtime27-command-issuer.ts';
function statusful<T extends {
    query: (sql: string, ...args: any[]) => Promise<any>;
}>(raw: T): T & {
    getTransactionStatus: () => string;
} { let status = 'I'; const original = raw.query.bind(raw); return Object.assign(raw, { async query(sql: string, ...args: any[]) { const result = await original(sql, ...args); if (sql.startsWith('BEGIN'))
        status = 'T'; if (sql === 'ROLLBACK' || sql === 'COMMIT')
        status = 'I'; return result; }, getTransactionStatus() { return status; } }); }
test('runtime27 command issuer binds each request to an actual pool lease and checks target/role/transaction', async () => {
    let released = false;
    const raw = { async query(sql: string) { if (sql.startsWith('SET search_path') || sql.startsWith('SET ROLE') || sql.startsWith('SET LOCAL ROLE'))
            return { rows: [], rowCount: 0, command: 'SET' }; if (sql.startsWith('BEGIN'))
            return { rows: [], rowCount: 0, command: 'BEGIN' }; assert.match(sql, /runtime27-command:identity/); return { rows: [{ database: 'synthetic_test', role: 'erp_unified27_runtime_2393dbc6db9581c2', session_user: 'runtime', server_port: 5432, row_security: 'on', search_path: 'pg_catalog', replication_role: 'origin', superuser: false, bypass: false, session_superuser: false, session_bypass: false, runtime_inherit: false, runtime_membership: false, can_create: false, version_ok: true, gate_ok: true, read_only: 'off', isolation: 'read committed', policies_ok: true }], rowCount: 1, command: 'SELECT' }; }, release() { released = true; } };
    const issuer = createRuntime27CommandIssuer({ async connect() { return statusful(raw); } }, { database: 'synthetic_test', user: 'runtime', port: 5432 });
    const c = await issuer.pool.connect();
    await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await issuer.runtime27.assertReady(c, 'DOCUMENT_COMMAND');
    await assert.rejects(issuer.runtime27.assertReady({}, 'DOCUMENT_COMMAND'));
    c.release();
    assert.equal(released, true);
    await assert.rejects(issuer.runtime27.assertReady(c, 'DOCUMENT_COMMAND'));
});
test('runtime27 issuer rejects wrong target and bypass role', async () => {
    for (const bad of [{ database: 'other' }, { superuser: true }, { bypass: true }, { runtime_inherit: true }, { runtime_membership: true }, { version_ok: false }, { policies_ok: false }]) {
        const raw = { async query(sql: string) { if (sql.startsWith('SET search_path') || sql.startsWith('SET ROLE') || sql.startsWith('SET LOCAL ROLE'))
                return { rows: [], rowCount: 0, command: 'SET' }; return { rows: [{ database: 'synthetic_test', role: 'erp_unified27_runtime_2393dbc6db9581c2', session_user: 'runtime', server_port: 5432, row_security: 'on', search_path: 'pg_catalog', replication_role: 'origin', superuser: false, bypass: false, session_superuser: false, session_bypass: false, runtime_inherit: false, runtime_membership: false, can_create: false, version_ok: true, gate_ok: true, read_only: 'off', isolation: 'read committed', policies_ok: true, ...bad }], rowCount: 1, command: 'SELECT' }; }, release() { } };
        const i = createRuntime27CommandIssuer({ async connect() { return statusful(raw); } }, { database: 'synthetic_test', user: 'runtime', port: 5432 });
        await assert.rejects(i.pool.connect());
    }
});
test('failed query permits only rollback cleanup and discards the lease', async () => {
    const calls: string[] = [];
    let discarded: unknown;
    const raw = { async query(sql: string) { calls.push(sql); if (sql.startsWith('SET search_path') || sql.startsWith('SET ROLE'))
            return { rows: [], rowCount: 0, command: 'SET' }; if (sql.includes('runtime27-command:identity'))
            return { rows: [{ database: 'synthetic_test', role: 'erp_unified27_runtime_2393dbc6db9581c2', session_user: 'runtime', server_port: 5432, row_security: 'on', search_path: 'pg_catalog', replication_role: 'origin', superuser: false, bypass: false, session_superuser: false, session_bypass: false, runtime_inherit: false, runtime_membership: false, can_create: false, version_ok: true, gate_ok: true, policies_ok: true }], rowCount: 1, command: 'SELECT' }; if (sql === 'BAD')
            throw Error('db'); return { rows: [], rowCount: 0, command: 'ROLLBACK' }; }, release(e?: unknown) { discarded = e; } };
    const i = createRuntime27CommandIssuer({ async connect() { return statusful(raw); } }, { database: 'synthetic_test', user: 'runtime', port: 5432 }), c = await i.pool.connect();
    await assert.rejects(c.query('BAD'));
    await assert.rejects(c.query('SELECT 1'));
    await c.query('ROLLBACK');
    c.release();
    assert.deepEqual(calls.slice(-2), ['BAD', 'ROLLBACK']);
    assert.equal(discarded, true);
});
test('runtime27 ordinary reads require exact same leased target in repeatable-read readonly transaction', async () => {
    let tx = 'off', isolation = 'read committed';
    const raw = { async query(sql: string) { if (sql === 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY') {
            tx = 'on';
            isolation = 'repeatable read';
            return { rows: [], rowCount: 0, command: 'BEGIN' };
        } if (sql.startsWith('SET search_path') || sql.startsWith('SET ROLE') || sql.startsWith('SET LOCAL ROLE'))
            return { rows: [], rowCount: 0, command: 'SET' }; if (sql === 'ROLLBACK')
            return { rows: [], rowCount: 0, command: 'ROLLBACK' }; return { rows: [{ database: 'synthetic_test', role: 'erp_unified27_runtime_2393dbc6db9581c2', session_user: 'runtime', server_port: 5432, row_security: 'on', search_path: 'pg_catalog', replication_role: 'origin', superuser: false, bypass: false, session_superuser: false, session_bypass: false, runtime_inherit: false, runtime_membership: false, can_create: false, version_ok: true, gate_ok: true, read_only: tx, isolation, policies_ok: true }], rowCount: 1, command: 'SELECT' }; }, release() { } };
    const issuer = createRuntime27CommandIssuer({ async connect() { return statusful(raw); } }, { database: 'synthetic_test', user: 'runtime', port: 5432 }), client = await issuer.pool.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await issuer.ordinaryRead.assertReady(client, 'ORDINARY_DOCUMENT_READ');
    await assert.rejects(issuer.ordinaryRead.assertReady({}, 'ORDINARY_DOCUMENT_READ'));
    await client.query('ROLLBACK');
    client.release();
});
test('healthy release returns initialized connection to pool and reuses it without repeating setup SQL', async () => {
    let releasedArgs: unknown[] = [];
    let setupQueries = 0;
    const raw = statusful({ async query(sql: string) {
            if (sql.startsWith('SET search_path') || sql.startsWith('SET ROLE') || sql.includes('runtime27-command:identity')) {
                setupQueries++;
                if (sql.startsWith('SET')) return { rows: [], rowCount: 0, command: 'SET' };
                return { rows: [{ database: 'synthetic_test', role: 'erp_unified27_runtime_2393dbc6db9581c2', session_user: 'runtime', server_port: 5432, row_security: 'on', search_path: 'pg_catalog', replication_role: 'origin', superuser: false, bypass: false, session_superuser: false, session_bypass: false, runtime_inherit: false, runtime_membership: false, can_create: false, version_ok: true, gate_ok: true, policies_ok: true }], rowCount: 1, command: 'SELECT' };
            }
            return { rows: [], rowCount: 0, command: 'SELECT' };
        }, release(e?: unknown) { releasedArgs.push(e); } });
    const i = createRuntime27CommandIssuer({ async connect() { return raw; } }, { database: 'synthetic_test', user: 'runtime', port: 5432 });
    const c1 = await i.pool.connect();
    c1.release(false);
    assert.equal(setupQueries, 3);
    assert.equal(releasedArgs[0], undefined);
    const c2 = await i.pool.connect();
    c2.release();
    assert.equal(setupQueries, 3);
    assert.equal(releasedArgs[1], undefined);
    const c3 = await i.pool.connect();
    c3.release(true);
    assert.equal(releasedArgs[2], true);
    const c4 = await i.pool.connect();
    c4.release();
    assert.equal(setupQueries, 6);
});
test('BoundedPostgresPool exposes stable connectionIdentity so runtime27 skips connect setup across leases', async () => {
    let setupQueries = 0;
    const driverClient = Object.assign(new EventEmitter(), {
        readyForQuery: true,
        getTransactionStatus() { return 'I'; },
        async query(sql: string) {
            if (sql.startsWith('SET search_path') || sql.startsWith('SET ROLE') || sql.includes('runtime27-command:identity')) {
                setupQueries++;
                if (sql.startsWith('SET')) return { rows: [], rowCount: 0, command: 'SET' };
                return { rows: [{ database: 'synthetic_test', role: 'erp_unified27_runtime_2393dbc6db9581c2', session_user: 'runtime', server_port: 5432, row_security: 'on', search_path: 'pg_catalog', replication_role: 'origin', superuser: false, bypass: false, session_superuser: false, session_bypass: false, runtime_inherit: false, runtime_membership: false, can_create: false, version_ok: true, gate_ok: true, policies_ok: true }], rowCount: 1, command: 'SELECT' };
            }
            return { rows: [], rowCount: 0, command: 'SELECT' };
        },
        release() {},
    });
    const driver = Object.assign(new EventEmitter(), {
        async connect() { return driverClient; },
        async end() {},
    });
    const bounded = new BoundedPostgresPool({
        target: { host: '127.0.0.1', port: 5432, database: 'synthetic_test', user: 'runtime', password: 'x', ssl: false },
        max: 2, maxPendingAcquisitions: 2, connectionTimeoutMillis: 1000, acquisitionTimeoutMillis: 1000,
        queryTimeoutMillis: 2000, statementTimeoutMillis: 1000, lockTimeoutMillis: 500,
        idleInTransactionTimeoutMillis: 1000, idlePoolTimeoutMillis: 1000, disposeGraceMillis: 0, disposeTimeoutMillis: 500,
    }, () => driver);
    try {
        const issuer = createRuntime27CommandIssuer(bounded, { database: 'synthetic_test', user: 'runtime', port: 5432 });
        const l1 = await issuer.pool.connect();
        l1.release();
        assert.equal(setupQueries, 3);
        const l2 = await issuer.pool.connect();
        l2.release();
        assert.equal(setupQueries, 3);
    } finally {
        await bounded.dispose();
    }
});
test('runtime27 command authority is unavailable before BEGIN or after transaction ends', async () => {
    const raw = { async query(sql: string) { if (sql.startsWith('SET search_path') || sql.startsWith('SET ROLE') || sql.startsWith('SET LOCAL ROLE'))
            return { rows: [], rowCount: 0, command: 'SET' }; if (sql.startsWith('BEGIN'))
            return { rows: [], rowCount: 0, command: 'BEGIN' }; if (sql === 'ROLLBACK')
            return { rows: [], rowCount: 0, command: 'ROLLBACK' }; return { rows: [{ database: 'synthetic_test', role: 'erp_unified27_runtime_2393dbc6db9581c2', session_user: 'runtime', server_port: 5432, row_security: 'on', search_path: 'pg_catalog', replication_role: 'origin', superuser: false, bypass: false, session_superuser: false, session_bypass: false, runtime_inherit: false, runtime_membership: false, can_create: false, version_ok: true, gate_ok: true, policies_ok: true, read_only: 'off', isolation: 'read committed' }], rowCount: 1, command: 'SELECT' }; }, release() { } };
    const i = createRuntime27CommandIssuer({ async connect() { return statusful(raw); } }, { database: 'synthetic_test', user: 'runtime', port: 5432 }), c = await i.pool.connect();
    await assert.rejects(i.runtime27.assertReady(c, 'DOCUMENT_COMMAND'));
    await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await i.runtime27.assertReady(c, 'DOCUMENT_COMMAND');
    await c.query('ROLLBACK');
    await assert.rejects(i.runtime27.assertReady(c, 'DOCUMENT_COMMAND'));
    c.release();
});
<<<<<<< HEAD
test('startup schema readiness verifies all 46 required naijue_erp tables and rejects missing tables', async () => {
    assert.equal(REQUIRED_NAIJUE_TABLES.length, 46);
    const all44 = [...REQUIRED_NAIJUE_TABLES];
=======
test('startup schema readiness verifies all 35 required naijue_erp tables and rejects missing tables', async () => {
    assert.equal(REQUIRED_NAIJUE_TABLES.length, 39);
    const all35 = [
        'audit_change', 'auth_session', 'barcode_scheme', 'color', 'customer',
        'fit', 'hall', 'import_batch', 'import_record', 'inventory_balance',
        'inventory_ledger', 'operation_receipt', 'payment_account', 'payment_account_hall', 'payment_method',
        'product', 'product_category', 'product_image', 'purchase_header', 'purchase_line', 'runtime_document_number_allocation', 'sales_header',
        'sales_line', 'sales_settlement', 'schema_migration', 'season', 'size',
        'size_group', 'size_group_member', 'sku', 'sku_barcode', 'staff',
        'stocktake_header', 'stocktake_line', 'supplier', 'transfer_header', 'transfer_line', 'user_account', 'warehouse',
    ];
>>>>>>> origin/main
    let released = 0;
    await verifyDatabaseSchemaReady({
        async connect() {
            return {
                async query(sql: string) {
                    assert.match(sql, /startup:schema-ready/);
                    return { rows: [{ existing_tables: all44, business_ready: true }], rowCount: 1 };
                },
                release() { released++; },
            };
        },
    });
    assert.equal(released, 1);
    await assert.rejects(
        verifyDatabaseSchemaReady({
            async connect() {
                return {
                    async query() {
                        return { rows: [{ existing_tables: all44.filter(t => t !== 'sales_header'), business_ready: true }], rowCount: 1 };
                    },
                    release() { released++; },
                };
            },
        }),
        (err: unknown) => err instanceof Error && (err as { code?: string }).code === 'DATABASE_SCHEMA_NOT_READY' && err.message.includes('sales_header'),
    );
    assert.equal(released, 2);
});
import { createRuntime27MaintenanceCapabilities } from '../adapters/postgres/src/runtime27-command-issuer.ts';
import { PostgresMaintenanceCommandUnitOfWork } from '../adapters/postgres/src/maintenance-command-unit-of-work.ts';
import type { MaintenancePgContext } from '../adapters/postgres/src/maintenance-command-unit-of-work.ts';
function nativeMaintenanceFixture(observation: Record<string, unknown> = { guards: true, triggers: true, columns: true }) {
    const calls: string[] = [];
    let connects = 0, released = 0, discarded = 0;
    const pool = { async connect() {
            connects++;
            return statusful({ async query(sql: string) {
                    calls.push(sql);
                    if (sql.startsWith('SET'))
                        return { rows: [], rowCount: 0, command: 'SET' };
                    if (sql.startsWith('BEGIN'))
                        return { rows: [], rowCount: 0, command: 'BEGIN' };
                    if (sql === 'ROLLBACK' || sql === 'COMMIT')
                        return { rows: [], rowCount: 0, command: sql };
                    if (sql.includes('ordinary27-maintenance:retained-guards'))
                        return { rows: [observation], rowCount: 1, command: 'SELECT' };
                    assert.match(sql, /runtime27-command:identity/);
                    return { rows: [{ database: 'synthetic_test', role: 'erp_unified27_runtime_2393dbc6db9581c2', session_user: 'runtime', server_port: 5432, row_security: 'on', search_path: 'pg_catalog', replication_role: 'origin', superuser: false, bypass: false, session_superuser: false, session_bypass: false, runtime_inherit: false, runtime_membership: false, can_create: false, version_ok: true, gate_ok: true, policies_ok: true, read_only: 'off', isolation: 'read committed' }], rowCount: 1, command: 'SELECT' };
                }, release(discard?: unknown) { released++; if (discard === true) discarded++; } });
        } };
    const issuer = createRuntime27CommandIssuer(pool, { database: 'synthetic_test', user: 'runtime', port: 5432 }, 'WHOLE_V2');
    return { issuer, calls, counts: () => ({ connects, released, discarded }), driver: new PostgresMaintenanceCommandUnitOfWork(issuer.pool),
        proof: createRuntime27MaintenanceCapabilities(issuer.pool, issuer.runtime27) };
}
test('fresh35 retained maintenance capabilities use original ordinary lease and reject borrowed or expired contexts', async () => {
    const f = nativeMaintenanceFixture(), other = nativeMaintenanceFixture();
    assert.throws(() => createRuntime27MaintenanceCapabilities(other.issuer.pool, f.issuer.runtime27));
    assert.throws(() => f.proof.productMediaWrite.assertVerified(other.driver));
    f.proof.productMediaWrite.assertVerified(f.driver);
    let retained: MaintenancePgContext | undefined;
    await f.driver.transaction(async (context) => {
        retained = context;
        await f.proof.productMediaWrite.assertReady(context);
        await f.proof.categoryOrderWrite.assertReady(context);
        await assert.rejects(f.proof.productMediaWrite.assertReady({ client: context.client, evidence: context.evidence }));
        await assert.rejects(f.proof.productMediaWrite.assertPrepared(context, {} as never));
    });
    await assert.rejects(f.proof.productMediaWrite.assertReady(retained!));
    assert.deepEqual(f.counts(), { connects: 1, released: 1, discarded: 0 });
    assert.equal(f.calls.filter(s => s.includes('ordinary27-maintenance:retained-guards')).length, 2);
    assert.equal(f.calls.filter(s => s === 'COMMIT').length, 1);
    assert.ok(f.calls.every(s => !s.includes('import_source_row') && !s.includes('history_sales')));
});
for (const bad of [{ guards: false, triggers: true, columns: true }, { guards: true, triggers: false, columns: true }, { guards: true, triggers: true, columns: false }, { guards: true, triggers: true }])
    test(`fresh35 maintenance rejects wrong guard/trigger or missing native permissions ${JSON.stringify(bad)}`, async () => {
        const f = nativeMaintenanceFixture(bad);
        await assert.rejects(f.driver.transaction(context => f.proof.productMediaWrite.assertReady(context)));
        assert.ok(f.calls.includes('ROLLBACK'));
        assert.ok(!f.calls.includes('COMMIT'));
        assert.deepEqual(f.counts(), { connects: 1, released: 1, discarded: 0 });
    });
