import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
test('formal stream-import CLI exposes safe usage and rejects missing options before any connection', () => { const help = spawnSync(process.execPath, ['tools/unified-import/cli.mjs', 'stream-import', '--help'], { encoding: 'utf8' }); assert.equal(help.status, 0); const h = JSON.parse(help.stdout); assert.match(h.usage, /stream-import/); assert.equal(h.postgresql_acceptance, 'NOT_RUN'); const invalid = spawnSync(process.execPath, ['tools/unified-import/cli.mjs', 'stream-import'], { encoding: 'utf8' }); assert.notEqual(invalid.status, 0); const r = JSON.parse(invalid.stdout); assert.equal(r.state, 'NOT_STARTED'); assert.equal(r.code, 'OPTION_REQUIRED'); });
test('formal CLI preserves commit, rollback, unknown and verification exit semantics', async () => { const { mkdtemp, readFile, writeFile, rm } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), { join } = await import('node:path'), d = await mkdtemp(join(tmpdir(), 'import-cli-dispatch-')); try {
    await writeFile(join(d, 'cli.mjs'), await readFile('tools/unified-import/cli.mjs'));
    await writeFile(join(d, 'stream-import-cli.mjs'), `export async function runStreamImport(a){switch(a[0]){case 'ok':return{state:'COMMITTED',verification:{state:'VERIFIED'},connection_cleanup:'CLOSED'};case 'replay':return{state:'ALREADY_COMMITTED',verification:{state:'VERIFIED'},connection_cleanup:'CLOSED'};case 'verified-failed':return{state:'COMMITTED',verification:{state:'VERIFICATION_FAILED'},connection_cleanup:'CLOSED'};case 'cleanup-failed':return{state:'COMMITTED',verification:{state:'VERIFIED'},connection_cleanup:'CLOSE_FAILED'};case 'found':return{state:'COMMITTED_RECEIPT_FOUND',connection_cleanup:'CLOSED'};case 'absent':return{state:'ABSENT',connection_cleanup:'CLOSED'};case 'inspect-close-fail':return{state:'ABSENT',connection_cleanup:'CLOSE_FAILED'};case 'inspect-local-fail':return{state:'COMMITTED_RECEIPT_FOUND',connection_cleanup:'CLOSED',local_cleanup:'FAILED'};case 'unknown':return{state:'UNKNOWN'};case 'rollback':return{state:'ROLLED_BACK'};default:throw Error('OPTION_INVALID')}}`);
    for (const [key, exit, state] of [['ok', 0, 'COMMITTED'], ['replay', 0, 'ALREADY_COMMITTED'], ['verified-failed', 3, 'COMMITTED'], ['cleanup-failed', 3, 'COMMITTED'], ['found', 0, 'COMMITTED_RECEIPT_FOUND'], ['absent', 0, 'ABSENT'], ['inspect-close-fail', 3, 'ABSENT'], ['inspect-local-fail', 3, 'COMMITTED_RECEIPT_FOUND'], ['unknown', 2, 'UNKNOWN'], ['rollback', 1, 'ROLLED_BACK'], ['invalid', 1, 'NOT_STARTED']]) {
        const r = spawnSync(process.execPath, [join(d, 'cli.mjs'), 'stream-import', key], { encoding: 'utf8' });
        assert.equal(r.status, exit, key);
        assert.equal(JSON.parse(r.stdout).state, state, key);
    }
}
finally {
    await rm(d, { recursive: true, force: true });
} });
test('stream execution requires independently paired amount evidence flags before private inputs', () => {
    for (const args of [['--historical-line-amount-evidence', '/not-read'], ['--historical-line-amount-evidence-sha256', 'a'.repeat(64)]]) {
        const r = spawnSync(process.execPath, ['tools/unified-import/cli.mjs', 'stream-import', ...args], { encoding: 'utf8' });
        assert.notEqual(r.status, 0);
        assert.equal(JSON.parse(r.stdout).code, 'OPTION_REQUIRED');
    }
    const help = spawnSync(process.execPath, ['tools/unified-import/cli.mjs', 'stream-import', '--help'], { encoding: 'utf8' });
    assert.match(JSON.parse(help.stdout).usage, /--historical-line-amount-evidence/);
});
test('production preparation exits zero only for the explicit no-write result and acknowledged cleanup', async () => {
    const fs = await import('node:fs/promises'), { tmpdir } = await import('node:os'), { join } = await import('node:path'), d = await fs.mkdtemp(join(tmpdir(), 'real-prepare-dispatch-'));
    try {
        await fs.writeFile(join(d, 'cli.mjs'), await fs.readFile('tools/unified-import/cli.mjs'));
        await fs.writeFile(join(d, 'stream-import-cli.mjs'), `export async function runStreamImport(a){const r={state:'PRODUCTION_REAL_IMPORT_PREPARED',business_database_writes:false,connection_cleanup:'CLOSED',verification:{state:'NOT_RUN'}};if(a[0]==='close')r.connection_cleanup='CLOSE_FAILED';if(a[0]==='local')r.local_cleanup='FAILED';if(a[0]==='write')r.business_database_writes=true;if(a[0]==='verify')r.verification.state='VERIFIED';if(a[0]==='unknown')r.state='UNRECOGNIZED';return r}`);
        for (const [arg, code] of [['ok', 0], ['close', 3], ['local', 3], ['write', 3], ['verify', 3], ['unknown', 1]]) {
            const r = spawnSync(process.execPath, [join(d, 'cli.mjs'), 'stream-import', arg], { encoding: 'utf8' });
            assert.equal(r.status, code, arg);
            if (arg === 'ok') {
                const v = JSON.parse(r.stdout);
                assert.equal(v.business_database_writes, false);
                assert.equal(v.verification.state, 'NOT_RUN');
            }
        }
    }
    finally {
        await fs.rm(d, { recursive: true, force: true });
    }
});
