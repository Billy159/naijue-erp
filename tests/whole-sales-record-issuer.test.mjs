import test from 'node:test';
import assert from 'node:assert/strict';
import { observeWholeSalesForPublication, validateSalesIssuerConfig } from '../scripts/release/unified-install/install-whole-sales-record-v1.mjs';
const binding = { system_identifier: '123', database_oid: '42', database_name: 'synthetic_sales', owner: 'owner', controller: 'controller', runtime_login: 'runtime', server_version_num: '170010', catalog_sha256: 'a'.repeat(64), source_spec_sha256: 'b'.repeat(64) };
const spec = { source_spec_sha256: 'c'.repeat(64), predecessor_source_spec_sha256: 'b'.repeat(64), combined_sql_sha256: 'd'.repeat(64), source_profile_sha256: 'e'.repeat(64), pins: [] };
function client(overrides = {}) { const calls = []; return { calls, async query(sql) { calls.push(sql); if (sql.startsWith('BEGIN'))
        return { command: 'BEGIN' }; if (sql === 'ROLLBACK')
        return { command: 'ROLLBACK' }; if (sql.startsWith('SET'))
        return { command: 'SET' }; const { catalog_sha256, source_spec_sha256, ...identity } = binding; return { command: 'SELECT', rows: [{ catalog_json: JSON.stringify({ identity: { ...identity, ...overrides }, catalog: {} }) }] }; } }; }
test('publication observer binds actual full catalog to predecessor physical target', async () => { const c = client(); const r = await observeWholeSalesForPublication(c, spec, binding); assert.equal(r.format, 'WHOLE_SALES_INSTALLATION_RECORD_V1'); assert.equal(r.binding.source_spec_sha256, spec.source_spec_sha256); assert.equal(r.binding.database_oid, '42'); assert.notEqual(r.binding.catalog_sha256, binding.catalog_sha256); assert.equal(c.calls.at(-1), 'ROLLBACK'); });
test('publication observer rejects switched target or owner/controller/runtime', async () => { for (const key of ['system_identifier', 'database_oid', 'database_name', 'owner', 'controller', 'runtime_login', 'server_version_num']) {
    const c = client({ [key]: 'other' });
    await assert.rejects(observeWholeSalesForPublication(c, spec, binding), /SALES_INSTALL_TARGET_CHANGED/);
    assert.equal(c.calls.at(-1), 'ROLLBACK');
} });
test('publication observer never succeeds on unacknowledged rollback', async () => { const c = client(), query = c.query.bind(c); c.query = async (sql) => sql === 'ROLLBACK' ? { command: 'SELECT' } : query(sql); await assert.rejects(observeWholeSalesForPublication(c, spec, binding), /SALES_INSTALL_ACK_REQUIRED/); });
test('issuer config requires exact target, accounts and exclusive admin window', () => { const config = { host: '127.0.0.1', port: 55487, database: binding.database_name, owner: { user: 'owner', password: 'test' }, controller: { user: 'controller', password: 'test' }, noConcurrentDdlAclAdminChanges: true }; assert.doesNotThrow(() => validateSalesIssuerConfig(config, binding)); for (const bad of [{ ...config, noConcurrentDdlAclAdminChanges: false }, { ...config, database: 'other' }, { ...config, owner: { user: 'other', password: 'test' } }, { ...config, sql: 'SELECT 1' }])
    assert.throws(() => validateSalesIssuerConfig(bad, binding)); });
test('owner install is pinned to the same physical cluster and database inside its transaction', async () => { const { bindSalesInstallSql } = await import('../scripts/release/unified-install/install-whole-sales-record-v1.mjs'); const sql = bindSalesInstallSql('-- candidate\nBEGIN;\nSELECT 1;\nCOMMIT;\n', binding); assert.ok(sql.indexOf('BEGIN;') < sql.indexOf('pg_control_system')); assert.ok(sql.indexOf('SALES_INSTALL_PHYSICAL_TARGET_DIFFERS') < sql.indexOf('SELECT 1;')); assert.match(sql, /system_identifier::text/); assert.match(sql, /database_name|current_database/); assert.throws(() => bindSalesInstallSql('SELECT 1', binding), /TRANSACTION_SHAPE/); });
test('pre-Node launcher refuses non-isolated launch before project code or connections', async () => { const { spawnSync } = await import('node:child_process'); const r = spawnSync('/usr/bin/python3', ['scripts/release/unified-install/launch-whole-sales-install-v1.py', '--install-reviewed-sales-v1'], { encoding: 'utf8' }); assert.equal(r.status, 1); assert.match(r.stderr, /SALES_LAUNCH_ISOLATED_PYTHON_REQUIRED/); });
test('post-commit publication failure never retries install or claims rollback', async () => { const { completeSalesPublication } = await import('../scripts/release/unified-install/install-whole-sales-record-v1.mjs'); const calls = []; await assert.rejects(completeSalesPublication({ install: async () => calls.push('install'), observe: async () => { calls.push('observe'); return {}; }, recheck: async () => calls.push('recheck'), publish: async () => { calls.push('publish'); throw Error('DISK_FULL'); } }), e => e.salesInstallState === 'COMMITTED_UNPUBLISHED' && e.message === 'DISK_FULL'); assert.deepEqual(calls, ['install', 'observe', 'recheck', 'publish']); });
test('lost SQL outcome and published-but-not-durable remain distinct', async () => { const { completeSalesPublication } = await import('../scripts/release/unified-install/install-whole-sales-record-v1.mjs'); for (const stage of ['install', 'publish']) {
    await assert.rejects(completeSalesPublication({ install: async () => { if (stage === 'install')
            throw Error('SALES_INSTALL_SQL_OUTCOME_UNKNOWN'); }, observe: async () => ({}), recheck: async () => { }, publish: async () => { throw Error('INSTALL_RECORD_PUBLISHED_DURABILITY_UNKNOWN'); } }), e => e.salesInstallState === (stage === 'install' ? 'INSTALL_OUTCOME_UNKNOWN' : 'PUBLISHED_DURABILITY_UNKNOWN'));
} });
test('concurrent publication keeps one complete winner and never overwrites it', async () => { const { publishInstallationRecord } = await import('../scripts/release/unified-install/publish-installation-record.mjs'); const { mkdtemp, readFile, readdir, rm } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), { join } = await import('node:path'); const dir = await mkdtemp(join(tmpdir(), 'sales-publish-race-')); try {
    const path = join(dir, 'record'), out = await Promise.allSettled([publishInstallationRecord(path, 'first\n'), publishInstallationRecord(path, 'second\n')]);
    assert.equal(out.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(out.filter(x => x.status === 'rejected').length, 1);
    assert.ok(['first\n', 'second\n'].includes(await readFile(path, 'utf8')));
    assert.deepEqual(await readdir(dir), ['record']);
}
finally {
    await rm(dir, { recursive: true, force: true });
} });
test('launcher contract validates before fixed preload/entry exec and fails closed (mocked OS)', async () => { const { spawnSync } = await import('node:child_process'); const r = spawnSync('/usr/bin/python3', ['-I', '-S', 'tests/whole-sales-launcher-contract.py', 'scripts/release/unified-install/launch-whole-sales-install-v1.py'], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /launcher contract passed/); });
test('fixed native launcher can run official original177 installer for a new target before sales record exists', async () => { const { spawnSync } = await import('node:child_process'); const r = spawnSync('/usr/bin/python3', ['-I', '-S', 'tests/whole-sales-original-launch-contract.py', 'scripts/release/unified-install/launch-whole-sales-install-v1.py'], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /original177 launch mappings passed/); });
test('pre-install root rejection reports no SQL attempt rather than an uncertain commit', async () => { if (process.getuid?.() === 0)
    return; const { spawnSync } = await import('node:child_process'); const r = spawnSync(process.execPath, ['scripts/release/unified-install/install-whole-sales-record-v1.mjs', '--install-reviewed-sales-v1'], { encoding: 'utf8' }); assert.equal(r.status, 1); assert.match(r.stderr, /SALES_INSTALL_NATIVE_ROOT_REQUIRED/); assert.match(r.stderr, /No successor SQL was attempted/); assert.doesNotMatch(r.stderr, /SQL may already be committed/); });
test('successful issuer receipt is bound to exact published record bytes, not an admission token', async () => {
    const { createSalesInstallationReceipt } = await import('../scripts/release/unified-install/install-whole-sales-record-v1.mjs');
    const { createHash } = await import('node:crypto');
    const { WHOLE_SALES_RECORD_V1_PATH } = await import('../scripts/release/unified-install/whole-sales-record-v1.mjs');
    const record = await observeWholeSalesForPublication(client(), spec, binding);
    const receipt = createSalesInstallationReceipt(record, spec);
    assert.equal(receipt.format, 'WHOLE_SALES_INSTALLATION_RECEIPT_V1');
    assert.equal(receipt.state, 'INSTALLED_AND_RECORD_PUBLISHED');
    assert.equal(receipt.recordPath, WHOLE_SALES_RECORD_V1_PATH);
    assert.equal(receipt.recordSha256, createHash('sha256').update(JSON.stringify(record) + '\n').digest('hex'));
    assert.equal(receipt.sourceSpecSha256, spec.source_spec_sha256);
    assert.equal(receipt.combinedSqlSha256, spec.combined_sql_sha256);
    assert.deepEqual(receipt.target, { system_identifier: '123', database_oid: '42', database_name: 'synthetic_sales' });
    assert.equal(receipt.catalogSha256, record.binding.catalog_sha256);
    assert.equal(receipt.businessImportVerified, false);
    assert.deepEqual(Object.keys(receipt).sort(), ['businessImportVerified', 'catalogSha256', 'combinedSqlSha256', 'format', 'installedAt', 'recordPath', 'recordSha256', 'sourceSpecSha256', 'state', 'target'].sort());
    assert.throws(() => createSalesInstallationReceipt({ ...record, password: 'synthetic-secret-not-returned' }, spec));
});
test('formal success receipt is emitted only after complete install and durable publication sequence', async () => {
    const { readFile } = await import('node:fs/promises');
    const source = await readFile(new URL('../scripts/release/unified-install/install-whole-sales-record-v1.mjs', import.meta.url), 'utf8');
    assert.match(source, /const publishedRecord=await completeSalesPublication\(/);
    assert.match(source, /process\.stdout\.write\(JSON\.stringify\(createSalesInstallationReceipt\(publishedRecord,spec\)\)\+'\\n'\)/);
    assert.doesNotMatch(source, /from ['"].*finalize-whole-batch/);
});
