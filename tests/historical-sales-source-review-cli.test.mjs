import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, readFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const hash = v => createHash('sha256').update(v).digest('hex'), cli = resolve('tools/unified-import/source-review-preflight-cli.mjs'), file = 'a'.repeat(64);
async function fixture() { const root = await mkdtemp(join(tmpdir(), 'source-review-cli-')); const pkg = join(root, 'package'); await mkdir(pkg); const manifest = JSON.stringify({ source_namespace: 'synthetic.pending', source_files: [{ sha256: file }] }); await writeFile(join(pkg, 'manifest.json'), manifest); const body = JSON.stringify({ format_version: 'HISTORICAL_SALES_SOURCE_REVIEW_APPROVAL_V1', source_namespace: 'synthetic.pending', package_manifest_sha256: hash(manifest), records: [{ source_entity_type: 'SALES_HEADER', source_key: 'PRIVATE-RAW-KEY', group_key: 'PRIVATE-RAW-KEY', source_ref: { file_sha256: file, sheet: 'sheet', row: 1, occurrence: 0 }, raw_fields: { warehouse: '', amount: '000.01', private: 'RAW-PRIVATE-SOURCE' }, normalized_fields: null, normalization_version: null, raw_warehouse_value: '', reliable_original_hall_evidence: null, reason: 'WAREHOUSE_UNRESOLVED', grouping: 'COMPLETE_GROUP' }] }); const approval = join(root, 'approval.json'); await writeFile(approval, body); const args = ['--offline', '--package', pkg, '--manifest-sha256', hash(manifest), '--approval', approval, '--approval-sha256', hash(body)]; return { root, pkg, manifest, approval, body, args }; }
function run(args) { return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, NAIJUE_POSTGRES_CONNECTION_STRING: 'DO-NOT-READ-OR-PRINT' }, timeout: 20000 }); }
test('real standalone CLI reports only approved pending counts and explicit non-persistence', async () => { const f = await fixture(); try {
    const out = run(f.args);
    assert.equal(out.status, 0, out.stderr);
    const summary = JSON.parse(out.stdout);
    assert.equal(summary.scope, 'SOURCE_REVIEW_APPROVAL_ONLY_OFFLINE');
    assert.equal(summary.expected.occurrences, 1);
    assert.equal(summary.persisted, false);
    assert.equal(summary.database_connected, false);
    assert.equal(summary.source_files_read, false);
    assert.equal(summary.fresh_bootstrap_closed, false);
    assert.equal(summary.reprocessing_implemented, false);
    assert.doesNotMatch(out.stdout, /RAW-PRIVATE|PRIVATE-RAW|DO-NOT-READ/);
    assert.equal(await readFile(f.approval, 'utf8'), f.body);
    assert.equal(await readFile(join(f.pkg, 'manifest.json'), 'utf8'), f.manifest);
}
finally {
    await rm(f.root, { recursive: true, force: true });
} });
test('CLI cannot be converted into an execution entry and requires every external pin', async () => { const f = await fixture(); try {
    for (const args of [f.args.slice(1), [...f.args, '--database-url', 'DO-NOT-READ'], [...f.args, '--offline'], f.args.slice(0, -2), [...f.args.slice(0, -1), '0'.repeat(64)]]) {
        const out = run(args);
        assert.equal(out.status, 1);
        assert.equal(out.stdout, '');
        assert.doesNotMatch(out.stderr, /RAW-PRIVATE|PRIVATE-RAW|DO-NOT-READ/);
    }
}
finally {
    await rm(f.root, { recursive: true, force: true });
} });
test('package-local or symlink-hidden approvals cannot self-authorize the pending partition', async () => { const f = await fixture(); try {
    const inner = join(f.pkg, 'approval.json');
    await writeFile(inner, f.body);
    const link = join(f.root, 'outside-looking.json');
    await symlink(inner, link);
    for (const path of [inner, link]) {
        const args = [...f.args];
        args[args.indexOf('--approval') + 1] = path;
        const out = run(args);
        assert.equal(out.status, 1);
        assert.match(out.stderr, /OUTSIDE_PACKAGE_REQUIRED/);
    }
}
finally {
    await rm(f.root, { recursive: true, force: true });
} });
test('changed manifest or source approval does not get a successful pending receipt', async () => { const f = await fixture(); try {
    await writeFile(join(f.pkg, 'manifest.json'), f.manifest + '\n');
    let out = run(f.args);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /MANIFEST_HASH/);
    await writeFile(join(f.pkg, 'manifest.json'), f.manifest);
    await writeFile(f.approval, f.body.replace('000.01', '000.02'));
    out = run(f.args);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /APPROVAL_HASH/);
}
finally {
    await rm(f.root, { recursive: true, force: true });
} });
