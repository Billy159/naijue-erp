import test from 'node:test';
import assert from 'node:assert/strict';
import { validateInstallationRecord, validateInstallationFileMetadata } from '../scripts/release/unified-install/whole-installation-record.mjs';
const binding = { system_identifier: '123', database_oid: '456', database_name: 'synthetic_whole_record', owner: 'owner', controller: 'controller', runtime_login: 'application', server_version_num: '170011', catalog_sha256: 'a'.repeat(64), source_spec_sha256: 'b'.repeat(64) };
const record = { format: 'WHOLE_INSTALLATION_RECORD_V1', installedAt: '2026-11-03T00:00:00.000Z', binding };
test('installation record requires exact trusted-file shape and current source', () => { assert.deepEqual(validateInstallationRecord(record, 'b'.repeat(64)), binding); assert.throws(() => validateInstallationRecord({ ...record, reviewed: true }, 'b'.repeat(64))); assert.throws(() => validateInstallationRecord(record, 'c'.repeat(64))); assert.throws(() => validateInstallationRecord({ ...record, binding: { ...binding, controller: null } }, 'b'.repeat(64))); });
test('root owned fixed record rejects writable, linked and application-owned metadata', () => { const m = { uid: 0, mode: 0o100600, nlink: 1, size: 1000, isFile: () => true }; assert.doesNotThrow(() => validateInstallationFileMetadata(m, 1000)); for (const x of [{ uid: 1000 }, { mode: 0o100622 }, { nlink: 2 }, { size: 65537 }, { isFile: () => false }])
    assert.throws(() => validateInstallationFileMetadata({ ...m, ...x }, 1000)); assert.throws(() => validateInstallationFileMetadata(m, 0)); });
test('finalization observes real query packet only after exact rollback acknowledgment; failure cannot produce record', async () => { const { observeInstalledWhole } = await import('../scripts/release/unified-install/record-whole-installation.mjs'); const packet = JSON.stringify({ identity: Object.fromEntries(Object.entries(binding).filter(([k]) => !k.endsWith('sha256'))), catalog: { synthetic: true } }); for (const failure of [null, 'BEGIN', 'SET', 'SELECT', 'ROLLBACK']) {
    const calls = [];
    const client = { query: async (sql) => { const tag = sql.startsWith('BEGIN') ? 'BEGIN' : sql.startsWith('SET ') ? 'SET' : sql === 'ROLLBACK' ? 'ROLLBACK' : 'SELECT'; calls.push(tag); return { command: tag === failure ? 'COMMIT' : tag, rows: tag === 'SELECT' ? [{ catalog_json: packet }] : [] }; } };
    if (failure)
        await assert.rejects(observeInstalledWhole(client, { pins: [], source_spec_sha256: 'b'.repeat(64) }));
    else {
        const r = await observeInstalledWhole(client, { pins: [], source_spec_sha256: 'b'.repeat(64) });
        assert.equal(r.binding.database_oid, '456');
        assert.deepEqual(calls, ['BEGIN', 'SET', 'SELECT', 'ROLLBACK']);
    }
    if (failure === 'ROLLBACK')
        assert.equal(calls.filter(x => x === 'ROLLBACK').length, 1);
} });
test('fixed install sequence stops at every failed stage and cannot expose standalone finalization CLI', async () => { const { runFixedInstallSteps } = await import('../scripts/release/unified-install/record-whole-installation.mjs'); for (let failure = 0; failure < 3; failure++) {
    const calls = [];
    await assert.rejects(runFixedInstallSteps(async (step) => { calls.push(step); return calls.length - 1 === failure ? 1 : 0; }));
    assert.equal(calls.length, failure + 1);
} const { readFile } = await import('node:fs/promises'); const text = await readFile('scripts/release/unified-install/record-whole-installation.mjs', 'utf8'); assert.doesNotMatch(text, /--confirm-installed-reviewed-config/); assert.match(text, /--install-reviewed-synthetic-config/); });
test('exit zero alone or a quit-before-tail cannot stand in for the server installation sentinel', async () => { const { validateStageCompletion } = await import('../scripts/release/unified-install/record-whole-installation.mjs'); const expected = { nonce: 'one-time-synthetic', database: 'synthetic_whole_stage', user: 'owner' }; assert.equal(validateStageCompletion(0, JSON.stringify(expected) + '\n', expected), 0); for (const [code, text] of [[0, ''], [0, 'ROLLBACK'], [0, JSON.stringify({ ...expected, nonce: 'other' })], [1, JSON.stringify(expected)]])
    assert.throws(() => validateStageCompletion(code, text, expected)); });
test('local installation target must already be independently fixed and empty before any stage', async () => { const { validateObservedInstallTarget } = await import('../scripts/release/unified-install/record-whole-installation.mjs'); const c = { database: 'naijue_local', owner: { user: 'owner' }, roleAdmin: { user: 'admin' }, expectedSystemIdentifier: '123', expectedDatabaseOid: '456' }; const row = { database_name: 'naijue_local', database_oid: '456', system_identifier: '123', owner: 'owner', actor: 'admin', schema_absent: true, ordinary_owner: true, server_version_num: '170011' }; assert.doesNotThrow(() => validateObservedInstallTarget(row, c, true)); for (const delta of [{ schema_absent: false }, { database_oid: '457' }, { system_identifier: '124' }, { database_name: 'other' }, { ordinary_owner: false }, { actor: 'other' }])
    assert.throws(() => validateObservedInstallTarget({ ...row, ...delta }, c, true)); });
