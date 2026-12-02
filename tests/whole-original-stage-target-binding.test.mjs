import test from 'node:test';
import assert from 'node:assert/strict';
import { bindWholeInstallStage, validateObservedInstallSession } from '../scripts/release/unified-install/record-whole-installation.mjs';
const target = { database_name: 'isolated_native', database_oid: '42', system_identifier: '123' };
test('00 and 02 guard cluster/database/actor inside transaction before original writes', () => { for (const stage of ['00-protected-roles.sql', '02-controller-membership.psql']) {
    const sql = bindWholeInstallStage(stage, '-- original\nSELECT 1;\n', target, 'role_admin');
    assert.ok(sql.startsWith('BEGIN;\n'));
    assert.ok(sql.indexOf('pg_control_system()') < sql.indexOf('-- original'));
    assert.match(sql, /database_oid|oid::text/);
    assert.match(sql, /session_user/);
    assert.ok(sql.endsWith('\nCOMMIT;\n'));
} });
test('01 retains original multi-transaction body after a same-session physical guard', () => { const original = 'BEGIN;\nSELECT 1;\nCOMMIT;\nBEGIN;\nSELECT 2;\nCOMMIT;'; const sql = bindWholeInstallStage('01-schema-and-whole.sql', original, target, 'owner'); assert.ok(sql.endsWith(original)); assert.ok(sql.indexOf('INSTALL_STAGE_PHYSICAL_TARGET_DIFFERS') < sql.indexOf('SELECT 1;')); for (const input of ['\\connect other\nSELECT 1;', '\\c other\n', '\\i external.sql\n'])
    assert.throws(() => bindWholeInstallStage('01-schema-and-whole.sql', input, target, 'owner'), /INSTALL_STAGE_CONNECTION_ESCAPE/); });
test('owner physical check before any write rejects cluster, database or actor mismatch', () => { const row = { ...target, actor: 'owner' }; assert.doesNotThrow(() => validateObservedInstallSession(row, target, 'owner')); for (const delta of [{ system_identifier: '124' }, { database_oid: '43' }, { database_name: 'other' }, { actor: 'other' }])
    assert.throws(() => validateObservedInstallSession({ ...row, ...delta }, target, 'owner'), /INSTALL_STAGE_PHYSICAL_TARGET_DIFFERS/); });
test('missing owner physical-ID privilege stops read-only precheck, never emits grants or stages', async () => { const { precheckInstallOwnerSession } = await import('../scripts/release/unified-install/record-whole-installation.mjs'); const calls = []; const c = { query: async (sql) => { calls.push(sql); if (sql.startsWith('BEGIN'))
        return { command: 'BEGIN' }; if (sql === 'ROLLBACK')
        return { command: 'ROLLBACK' }; throw Object.assign(Error('permission denied'), { code: '42501' }); } }; await assert.rejects(precheckInstallOwnerSession(c, target, 'owner'), /INSTALL_OWNER_PHYSICAL_ID_UNAVAILABLE/); assert.equal(calls.length, 3); assert.match(calls[0], /READ ONLY/); assert.equal(calls.at(-1), 'ROLLBACK'); assert.equal(calls.some(sql => /GRANT|CREATE|REVOKE/.test(sql)), false); });
test('actual rendered 00/01/02 preserve original body and reject conflicting controls', async () => { const { mkdtemp, readFile, rm } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), { join } = await import('node:path'), { renderWholeLocal } = await import('../scripts/release/unified-install/render-whole-package-local.mjs'); const tmp = await mkdtemp(join(tmpdir(), 'original-guard-')); try {
    const bundle = join(tmp, 'bundle');
    await renderWholeLocal(bundle, { database_name: target.database_name, database_oid: target.database_oid });
    for (const name of ['00-protected-roles.sql', '01-schema-and-whole.sql', '02-controller-membership.psql']) {
        const raw = await readFile(join(bundle, name), 'utf8'), guarded = bindWholeInstallStage(name, raw, target, name.startsWith('01') ? 'owner' : 'role_admin');
        assert.ok(guarded.includes(raw));
        assert.ok(guarded.indexOf('INSTALL_STAGE_PHYSICAL_TARGET_DIFFERS') < guarded.indexOf(raw));
    }
    assert.throws(() => bindWholeInstallStage('00-protected-roles.sql', 'COMMIT;', target, 'role_admin'), /TRANSACTION_CONFLICT/);
    assert.throws(() => bindWholeInstallStage('01-schema-and-whole.sql', String.fromCharCode(92) + '! psql other', target, 'owner'), /CONNECTION_ESCAPE/);
}
finally {
    await rm(tmp, { recursive: true, force: true });
} });
test('official installer performs owner read-only probe before running any fixed write stage', async () => { const { readFile } = await import('node:fs/promises'); const source = await readFile('scripts/release/unified-install/record-whole-installation.mjs', 'utf8'); assert.ok(source.indexOf('await precheckInstallOwnerSession(ownerProbe') < source.indexOf('await runFixedInstallSteps(async step')); assert.match(source, /bindWholeInstallStage\(step,await readFile\(stagePath,'utf8'\),initialTarget,account.user\)/); });
test('inline psql connection/include/shell commands cannot bypass the same-session guard', () => { for (const command of ['connect other', 'c other', 'include external.sql', 'include_relative external.sql', 'i external.sql', 'ir external.sql', '! psql other']) {
    const sql = 'SELECT 1; ' + String.fromCharCode(92) + command + '\n';
    assert.throws(() => bindWholeInstallStage('01-schema-and-whole.sql', sql, target, 'owner'), /INSTALL_STAGE_CONNECTION_ESCAPE/);
} });
