import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { loadWholeCatalogSpec } from '../scripts/release/unified-install/whole-catalog-gate.mjs';
const sessionSource = (await readFile(resolve('tools/unified-import/whole-host-session.mjs'), 'utf8')).replace('const CLOSE_TIMEOUT_MS=5000', 'const CLOSE_TIMEOUT_MS=10').replaceAll('../../packages/application/src/unified-explicit-zero-approval.ts', pathToFileURL(resolve('packages/application/src/unified-explicit-zero-approval.ts')).href).replaceAll('../../packages/application/src/unified-import-contract.ts', pathToFileURL(resolve('packages/application/src/unified-import-contract.ts')).href).replaceAll('../../packages/application/src/request-hash.ts', pathToFileURL(resolve('packages/application/src/request-hash.ts')).href).replaceAll('../../packages/application/src/unified-import-execution.ts', pathToFileURL(resolve('packages/application/src/unified-import-execution.ts')).href);
const sessionUrl = 'data:text/javascript;base64,' + Buffer.from(sessionSource).toString('base64');
const source = await readFile(resolve('tools/unified-import/whole-package-host.mjs'), 'utf8');
const testSource = source.replaceAll('./whole-host-session.mjs', sessionUrl).replaceAll('../../packages/application/src/unified-import-execution.ts', pathToFileURL(resolve('packages/application/src/unified-import-execution.ts')).href).replaceAll('../../scripts/release/unified-install/whole-catalog-gate.mjs', pathToFileURL(resolve('scripts/release/unified-install/whole-catalog-gate.mjs')).href).replaceAll('../../scripts/release/unified-install/whole-installation-record.mjs', pathToFileURL(resolve('scripts/release/unified-install/whole-installation-record.mjs')).href).replace('async function withReviewedWholeClient', 'export async function withReviewedWholeClient');
const { withReviewedWholeClient } = await import('data:text/javascript;base64,' + Buffer.from(testSource).toString('base64'));
async function fixture() { const root = resolve('.'), spec = await loadWholeCatalogSpec(root), identity = { system_identifier: '123', database_oid: '42', database_name: 'synthetic', owner: 'owner', controller: 'controller', runtime_login: 'application', server_version_num: '170011' }, text = JSON.stringify({ identity, catalog: {} }), reviewed = { ...identity, catalog_sha256: createHash('sha256').update(text).digest('hex'), source_spec_sha256: spec.source_spec_sha256 }, target = { protocol: 'STANDARD_IMPORT_SQL_V1', system_identifier: '123', database_oid: '42', database_name: 'synthetic', catalog_sha256: reviewed.catalog_sha256 }; let status = 'I', closed = 0, failNext = false, errorHandler; const calls = []; const client = { on(_event, handler) { errorHandler = handler; }, getTransactionStatus() { return status; }, readyForQuery: true, _queryable: true, _ending: false, pipeline: false, _activeQuery: null, _queryQueue: [], _sentQueryQueue: [], async query(sql) { calls.push(sql); if (failNext) {
        failNext = false;
        status = 'E';
        throw Error('synthetic error');
    } if (sql.startsWith('BEGIN')) {
        status = 'T';
        return { command: 'BEGIN' };
    } if (sql === 'ROLLBACK') {
        status = 'I';
        return { command: 'ROLLBACK' };
    } if (sql === 'COMMIT') {
        status = 'I';
        return { command: 'COMMIT' };
    } if (sql.startsWith('SET '))
        return { command: 'SET' }; return { command: 'SELECT', rows: [{ catalog_json: text }] }; }, async end() { closed++; } }; return { root, spec, reviewed, target, client, calls, emitError() { errorHandler(new Error('synthetic socket error')); }, fail() { failNext = true; }, get closed() { return closed; } }; }
test('read-only reviewed gate precedes exclusive finite SQL and preserves ACK', async () => { const f = await fixture(); const out = await withReviewedWholeClient(f.client, f.spec, f.reviewed, f.target, async (c) => { assert.equal((await c.query('BEGIN ISOLATION LEVEL READ COMMITTED')).command, 'BEGIN'); assert.equal((await c.query('COMMIT')).command, 'COMMIT'); return { state: 'PENDING' }; }); assert.deepEqual(out, { result: { state: 'PENDING' }, cleanup: 'CLOSED' }); assert.equal(f.closed, 1); assert.match(f.calls[0], /^BEGIN.*READ ONLY/); assert.equal(f.calls[3], 'ROLLBACK'); });
test('invalid command poisons session and allows only one rollback', async () => { const f = await fixture(); await withReviewedWholeClient(f.client, f.spec, f.reviewed, f.target, async (c) => { await c.query('BEGIN ISOLATION LEVEL READ COMMITTED'); await assert.rejects(c.query('DROP TABLE x'), /WHOLE_SQL_NOT_ALLOWED/); await assert.rejects(c.query('COMMIT'), /WHOLE_CONNECTION_UNAVAILABLE/); assert.equal((await c.query('ROLLBACK')).command, 'ROLLBACK'); await assert.rejects(c.query('BEGIN ISOLATION LEVEL READ COMMITTED'), /WHOLE_CONNECTION_UNAVAILABLE/); }); assert.equal(f.closed, 1); });
test('raw query failure poisons until one rollback', async () => { const f = await fixture(); await withReviewedWholeClient(f.client, f.spec, f.reviewed, f.target, async (c) => { await c.query('BEGIN ISOLATION LEVEL READ COMMITTED'); f.fail(); await assert.rejects(c.query('SELECT naijue_erp.standard_whole_package_finish_v2($1::uuid)::text AS result_json', []), /synthetic error/); await assert.rejects(c.query('COMMIT'), /WHOLE_CONNECTION_UNAVAILABLE/); assert.equal((await c.query('ROLLBACK')).command, 'ROLLBACK'); }); assert.equal(f.closed, 1); });
test('overlapping query poisons both operations before rollback', async () => { const f = await fixture(), original = f.client.query; let release, started; const ready = new Promise(r => started = r); f.client.query = async function (sql, ...rest) { if (sql.startsWith('SELECT naijue_erp.standard_whole_package_finish')) {
    started();
    await new Promise(r => release = r);
    return { command: 'SELECT', rows: [] };
} return original.call(this, sql, ...rest); }; await withReviewedWholeClient(f.client, f.spec, f.reviewed, f.target, async (c) => { await c.query('BEGIN ISOLATION LEVEL READ COMMITTED'); const pending = c.query('SELECT naijue_erp.standard_whole_package_finish_v2($1::uuid)::text AS result_json', []); await ready; await assert.rejects(c.query('COMMIT'), /WHOLE_CONNECTION_UNAVAILABLE/); release(); await assert.rejects(pending, /WHOLE_CONNECTION_UNCERTAIN/); await c.query('ROLLBACK'); }); assert.equal(f.closed, 1); });
test('public host has no caller-supplied catalog override and fails before connecting without installation record', async () => { const stub = 'data:text/javascript;base64,' + Buffer.from("export async function loadWholeInstallationRecord(){throw Error('WHOLE_INSTALLATION_RECORD_UNTRUSTED')}").toString('base64'); const x = source.replaceAll('./whole-host-session.mjs', sessionUrl).replaceAll('../../packages/application/src/unified-import-execution.ts', pathToFileURL(resolve('packages/application/src/unified-import-execution.ts')).href).replaceAll('../../scripts/release/unified-install/whole-catalog-gate.mjs', pathToFileURL(resolve('scripts/release/unified-install/whole-catalog-gate.mjs')).href).replaceAll('../../scripts/release/unified-install/whole-installation-record.mjs', stub); const { openReviewedWholeHost } = await import('data:text/javascript;base64,' + Buffer.from(x).toString('base64')); await assert.rejects(openReviewedWholeHost({ database: 'x', host: '127.0.0.1', password: '', port: 5432, user: 'x' }, resolve('.'), { protocol: 'STANDARD_IMPORT_SQL_V1', system_identifier: '1', database_oid: '1', database_name: 'x', catalog_sha256: 'a'.repeat(64) }, () => { throw Error('must not execute'); }), /WHOLE_INSTALLATION_RECORD_UNTRUSTED/); });
test('a thrown undefined cannot turn into a successful host result', async () => { const f = await fixture(); let caught = false; try {
    await withReviewedWholeClient(f.client, f.spec, f.reviewed, f.target, async () => { throw undefined; });
}
catch (e) {
    caught = true;
    assert.equal(e, undefined);
} assert.equal(caught, true); assert.equal(f.closed, 1); });
test('undefined error during catalog gate cannot enter work', async () => { const f = await fixture(), original = f.client.query; f.client.query = async function (sql, ...rest) { if (sql.startsWith('SET LOCAL search_path'))
    throw undefined; return original.call(this, sql, ...rest); }; let caught = false, workCalled = false; try {
    await withReviewedWholeClient(f.client, f.spec, f.reviewed, f.target, async () => { workCalled = true; });
}
catch (e) {
    caught = true;
    assert.equal(e, undefined);
} assert.equal(caught, true); assert.equal(workCalled, false); assert.equal(f.closed, 1); });
test('socket error awaits the same delayed physical close and reports rejection', async () => { for (const rejectClose of [false, true]) {
    const f = await fixture();
    let release, started;
    const begin = new Promise(r => started = r);
    f.client.end = async () => { started(); await new Promise(r => release = r); if (rejectClose)
        throw Error('end failed'); };
    let settled = false;
    const pending = withReviewedWholeClient(f.client, f.spec, f.reviewed, f.target, async () => { f.emitError(); return { state: 'COMMITTED' }; }).then(x => { settled = true; return x; });
    await begin;
    await new Promise(r => setTimeout(r, 5));
    assert.equal(settled, false);
    release();
    const out = await pending;
    assert.equal(out.result.state, 'COMMITTED');
    assert.equal(out.cleanup, rejectClose ? 'CLOSE_FAILED' : 'CLOSED');
} });
test('unresponsive physical close times out, destroys socket and never reports CLOSED', async () => { const f = await fixture(); let destroyed = 0; f.client.connection = { stream: { destroy() { destroyed++; } } }; f.client.end = () => new Promise(() => { }); const out = await withReviewedWholeClient(f.client, f.spec, f.reviewed, f.target, async () => ({ state: 'COMMITTED' })); assert.equal(out.result.state, 'COMMITTED'); assert.equal(out.cleanup, 'CLOSE_FAILED'); assert.equal(destroyed, 1); });
test('missing or mismatched runtime login is rejected before host work and the connection closes', async () => {
    for (const login of [undefined, 'other-application']) {
        const f = await fixture();
        if (login === undefined)
            delete f.reviewed.runtime_login;
        else
            f.reviewed.runtime_login = login;
        let workCalled = false;
        await assert.rejects(withReviewedWholeClient(f.client, f.spec, f.reviewed, f.target, async () => { workCalled = true; }), /WHOLE_PHYSICAL_TARGET_DIFFERS/);
        assert.equal(workCalled, false);
        assert.equal(f.closed, 1);
        assert.equal(f.calls.at(-1), 'ROLLBACK');
    }
});
test('original177 host never admits the sales successor trace query', async () => {
    const f = await fixture();
    await withReviewedWholeClient(f.client, f.spec, f.reviewed, f.target, async (client) => {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
        await assert.rejects(client.query('SELECT * FROM naijue_erp.standard_zero_amount_archive_trace($1::uuid)', ['00000000-0000-4000-8000-000000000001']), /WHOLE_SQL_NOT_ALLOWED/);
        await client.query('ROLLBACK');
    });
    assert.equal(f.calls.some(sql => sql.startsWith('SELECT * FROM naijue_erp.standard_zero')), false);
});
test('caller-injected session and verifier cannot attest a trusted sales physical session', async () => {
    const { withReviewedWholeSession, sameActiveWholeHostSession } = await import('../tools/unified-import/whole-host-session.mjs');
    for (const profile of ['ORIGINAL177', 'WHOLE_SALES_V1']) {
        const f = await fixture();
        let gate;
        await withReviewedWholeSession(f.client, f.spec, f.reviewed, f.target, async (controlled) => {
            assert.equal(sameActiveWholeHostSession(gate, controlled), false);
        }, async (client) => { gate = client; return Object.freeze({ ...f.reviewed }); }, profile);
        assert.equal(f.closed, 1);
    }
});
