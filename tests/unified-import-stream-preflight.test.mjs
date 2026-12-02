import { createSyntheticPackage, repinSyntheticPackage } from './fixtures/unified-import/synthetic-package.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256, TABLE_SCHEMAS } from '../packages/application/src/unified-import-contract.ts';
import { streamPreflight } from '../tools/unified-import/stream-preflight.mjs';
async function workspace() { const parent = await mkdtemp(join(tmpdir(), 'stream-pf-')); const root = join(parent, 'package'); await mkdir(root); return root; }
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
async function fixture(root, rows) {
    const p = createSyntheticPackage();
    if (rows !== null)
        p.records.transfer_line = rows ? rows.trimEnd().split('\n').map(x => { try {
            return JSON.parse(x);
        }
        catch {
            return null;
        } }).filter(Boolean) : [];
    repinSyntheticPackage(p);
    for (const [path, bytes] of Object.entries(p.artifacts)) {
        await mkdir(join(root, path, '..'), { recursive: true });
        await writeFile(join(root, path), bytes);
    }
    if (rows !== null) {
        await writeFile(join(root, 'transfer_line.jsonl'), rows);
        Object.assign(p.manifest.files.find(p => p.table === 'transfer_line'), { bytes: Buffer.byteLength(rows), sha256: sha256(rows), row_count: rows.split('\n').length - 1 });
    }
    const text = JSON.stringify(p.manifest);
    await writeFile(join(root, 'manifest.json'), text);
    return sha256(text);
}
function row(n, quantity = '1') { return { source_key: 'line:' + n, source_refs: [], fields: Object.fromEntries(Object.entries(TABLE_SCHEMAS.transfer_line).map(([k, r]) => [k, k === 'id' ? id(n) : k === 'transfer_id' ? id(900000) : k === 'sku_id' ? id(900001) : k === 'line_no' ? n : k === 'quantity' ? quantity : k === 'is_current' ? true : null])) }; }
test('stream errors identify file, physical JSONL row and field without echoing raw values', async () => { const root = await workspace(); try {
    const hash = await fixture(root, JSON.stringify(row(1, '1.5')) + '\n');
    const out = join(root, '..', 'report');
    const result = await streamPreflight(root, out, { expectedManifestSha256: hash, allowSynthetic: true });
    const issues = (await readFile(join(out, 'issues.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert(issues.some(x => x.file === 'transfer_line.jsonl' && x.row === 1 && x.field === 'quantity' && x.code === 'FIELD_TYPE'));
    assert.equal(result.import_eligible, false);
    assert.equal(result.complete_package_validation, true);
    assert(!JSON.stringify(issues).includes('1.5'));
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
export { fixture, row };
test('duplicate line positions are concrete failures; report cannot overwrite', async () => { const root = await workspace(); try {
    const a = row(1), b = row(2);
    b.fields.line_no = 1;
    const hash = await fixture(root, JSON.stringify(a) + '\n' + JSON.stringify(b) + '\n');
    const report = join(root, '..', 'report');
    await streamPreflight(root, report, { expectedManifestSha256: hash, allowSynthetic: true });
    const issues = await readFile(join(report, 'issues.jsonl'), 'utf8');
    assert(issues.includes('DUPLICATE_LINE_POSITION'));
    await assert.rejects(streamPreflight(root, report, { expectedManifestSha256: hash, allowSynthetic: true }));
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('oversized line fails closed', async () => { const root = await workspace(); try {
    const hash = await fixture(root, 'x'.repeat(1024 * 1024 + 1) + '\n');
    await assert.rejects(streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: hash, allowSynthetic: true }), /LINE_BYTE_LIMIT/);
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('malformed UTF8 and byte-pin drift both report the file without raw content', async () => { const root = await workspace(); try {
    const hash = await fixture(root, '');
    await writeFile(join(root, 'transfer_line.jsonl'), Buffer.from([0xff, 10]));
    await streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: hash, allowSynthetic: true });
    const text = await readFile(join(root, '../report/issues.jsonl'), 'utf8');
    assert(text.includes('INVALID_JSONL'));
    assert(text.includes('FILE_PIN_MISMATCH'));
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('symlink data is refused without following the target', async () => { const root = await workspace(); try {
    const hash = await fixture(root, '');
    const { symlink } = await import('node:fs/promises');
    await rm(join(root, 'transfer_line.jsonl'));
    await symlink('/does-not-exist', join(root, 'transfer_line.jsonl'));
    await assert.rejects(streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: hash, allowSynthetic: true }), /SYMLINK_FORBIDDEN/);
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('credential-bearing row is blocked before disk identity insertion and not echoed', async () => { const root = await workspace(); try {
    const r = row(1);
    r.fields.password = 'SYNTHETIC_NOT_REAL_SENTINEL';
    const hash = await fixture(root, JSON.stringify(r) + '\n');
    await streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: hash, allowSynthetic: true });
    const text = await readFile(join(root, '../report/issues.jsonl'), 'utf8');
    assert(text.includes('FORBIDDEN_CREDENTIAL'));
    assert(!text.includes('SYNTHETIC_NOT_REAL_SENTINEL'));
    const bytes = await readFile(join(root, '../report/index.sqlite'));
    assert(!bytes.includes(Buffer.from('SYNTHETIC_NOT_REAL_SENTINEL')));
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('canonical registry aliases resolve but cannot duplicate a physical target row', async () => { const root = await workspace(); try {
    const a = row(1), b = row(1);
    b.source_key = 'alias:one';
    await fixture(root, JSON.stringify(a) + '\n' + JSON.stringify(b) + '\n');
    const registry = JSON.stringify({ entity_type: 'TRANSFER_LINE', source_namespace: 'synthetic.unified.v1', canonical_source_key: 'line:1', target_id: id(1), aliases: ['alias:one'], identity_basis: 'EXISTING_VERIFIED', source_refs: [{ file_sha256: 'a'.repeat(64), sheet: null, row: 1 }] }) + '\n';
    await writeFile(join(root, 'identity.jsonl'), registry);
    const m = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    m.identity_registry = { relative_path: 'identity.jsonl', bytes: Buffer.byteLength(registry), sha256: sha256(registry), row_count: 1 };
    const manifest = JSON.stringify(m);
    await writeFile(join(root, 'manifest.json'), manifest);
    await streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: sha256(manifest), allowSynthetic: true });
    const issues = await readFile(join(root, '../report/issues.jsonl'), 'utf8');
    assert(issues.includes('DUPLICATE_ROW_IDENTITY'));
    assert(!issues.trim().split('\n').map(JSON.parse).some(x => x.file === 'transfer_line.jsonl' && x.code === 'REGISTRY_TARGET_MISMATCH'));
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('full offline validation still never implies execution admission', async () => { const root = await workspace(); try {
    const hash = await fixture(root, null);
    const result = await streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: hash, allowSynthetic: true });
    assert.equal(result.checks_passed, true);
    assert.equal(result.complete_package_validation, true);
    assert.equal(result.import_eligible, false);
    assert.equal(result.business_database_writes, false);
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('staff departure profile uses shared nullable date validation; unknown profiles fail closed', async () => { const root = await workspace(); try {
    await fixture(root, '');
    const { STAFF_DEPARTURE_SCHEMA_DECLARATIONS_SHA256 } = await import('../packages/application/src/unified-import-contract.ts');
    const m = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    m.schema_contract = { source_declarations_sha256: STAFF_DEPARTURE_SCHEMA_DECLARATIONS_SHA256 };
    const r = { source_key: 'staff:one', source_refs: [], fields: { departure_date: '2026-02-30' } };
    const text = JSON.stringify(r) + '\n';
    await writeFile(join(root, 'staff.jsonl'), text);
    Object.assign(m.files.find(p => p.table === 'staff'), { bytes: Buffer.byteLength(text), sha256: sha256(text), row_count: 1 });
    let manifest = JSON.stringify(m);
    await writeFile(join(root, 'manifest.json'), manifest);
    await streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: sha256(manifest), allowSynthetic: true });
    const issues = (await readFile(join(root, '../report/issues.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert(issues.some(x => x.field === 'departure_date' && x.code === 'FIELD_TYPE'));
    assert(!issues.some(x => x.field === 'departure_date' && x.code === 'FIELD_UNKNOWN'));
    m.schema_contract.source_declarations_sha256 = '0'.repeat(64);
    manifest = JSON.stringify(m);
    await writeFile(join(root, 'manifest.json'), manifest);
    await assert.rejects(streamPreflight(root, join(root, '..', 'report2'), { expectedManifestSha256: sha256(manifest), allowSynthetic: true }), /UNKNOWN_SCHEMA_PROFILE/);
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('report directory cannot be created inside the input package', async () => { const root = await workspace(); try {
    const hash = await fixture(root, '');
    await assert.rejects(streamPreflight(root, join(root, 'inside'), { expectedManifestSha256: hash, allowSynthetic: true }), /REPORT_MUST_BE_SEPARATE/);
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('symlinked report parent cannot redirect output into the package', async () => { const root = await workspace(); try {
    const hash = await fixture(root, '');
    const { symlink } = await import('node:fs/promises');
    await symlink(root, join(root, '..', 'alias'));
    await assert.rejects(streamPreflight(root, join(root, '..', 'alias', 'report'), { expectedManifestSha256: hash, allowSynthetic: true }), /REPORT_MUST_BE_SEPARATE/);
    const { readdir } = await import('node:fs/promises');
    assert(!(await readdir(root)).includes('report'));
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('stream CLI supports explicit synthetic opt-in and complete offline output', async () => { const root = await workspace(); try {
    const hash = await fixture(root, null);
    const { spawnSync } = await import('node:child_process');
    const run = spawnSync(process.execPath, ['tools/unified-import/cli.mjs', 'stream-preflight', '--package', root, '--report', join(root, '..', 'cli-report'), '--manifest-sha256', hash, '--allow-synthetic'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const result = JSON.parse(run.stdout);
    assert.equal(result.complete_package_validation, true);
    assert.equal(result.import_eligible, false);
    assert.match(result.index_sha256, /^[a-f0-9]{64}$/);
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('every registry identity must have a valid materialized row', async () => { const root = await workspace(); try {
    const p = createSyntheticPackage();
    p.records.customer = [];
    repinSyntheticPackage(p);
    for (const [path, bytes] of Object.entries(p.artifacts)) {
        await mkdir(join(root, path, '..'), { recursive: true });
        await writeFile(join(root, path), bytes);
    }
    const text = JSON.stringify(p.manifest);
    await writeFile(join(root, 'manifest.json'), text);
    await streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: sha256(text), allowSynthetic: true });
    assert((await readFile(join(root, '../report/issues.jsonl'), 'utf8')).includes('REGISTRY_TARGET_ROW_MISSING'));
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('closed disk registry preserves the explicit identity basis for read-only consumers', async () => { const root = await workspace(); try {
    const hash = await fixture(root, null), report = join(root, '..', 'report');
    const result = await streamPreflight(root, report, { expectedManifestSha256: hash, allowSynthetic: true });
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(report, 'index.sqlite'), { readOnly: true });
    try {
        assert.equal(db.prepare("SELECT identity_basis FROM identities WHERE entity='barcode_scheme' LIMIT 1").get().identity_basis, 'EXISTING_VERIFIED');
        assert.equal(db.prepare("SELECT identity_basis FROM identities WHERE entity='product' LIMIT 1").get().identity_basis, 'STABLE_IMPORT_ID_V1');
        assert.equal(result.index_schema_version, 'UNIFIED_STREAM_FACTS_V3');
    }
    finally {
        db.close();
    }
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('invalid JSON report identifies the actual report file', async () => { const root = await workspace(); try {
    await fixture(root, null);
    const m = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')), bytes = '[]\n';
    await writeFile(join(root, 'decisions.json'), bytes);
    Object.assign(m.reports.find(r => r.role === 'DECISIONS'), { bytes: Buffer.byteLength(bytes), sha256: sha256(bytes), row_count: 0 });
    const text = JSON.stringify(m);
    await writeFile(join(root, 'manifest.json'), text);
    await streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: sha256(text), allowSynthetic: true });
    const issues = (await readFile(join(root, '../report/issues.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert(issues.some(i => i.code === 'INVALID_REPORT' && i.file === 'decisions.json'));
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('actual asset size is bounded even when its declared pin is tiny', async () => { const root = await workspace(); try {
    const hash = await fixture(root, null);
    await writeFile(join(root, 'synthetic-images/example.png'), Buffer.alloc(8388609));
    await assert.rejects(streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: hash, allowSynthetic: true }), /ASSET_SIZE_LIMIT/);
    const issues = (await readFile(join(root, '../report/issues.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert(issues.some(i => i.code === 'ASSET_SIZE_LIMIT' && i.file === 'synthetic-images/example.png'));
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('registry lookup SQL is prepared once rather than once per source row', async () => { const root = await workspace(); const { DatabaseSync } = await import('node:sqlite'); const original = DatabaseSync.prototype.prepare; let lookupCompiles = 0; DatabaseSync.prototype.prepare = function (sql, ...args) { if (sql === 'SELECT id FROM identity_keys WHERE entity=? AND key=?')
    lookupCompiles++; return original.call(this, sql, ...args); }; try {
    const hash = await fixture(root, null);
    const result = await streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: hash, allowSynthetic: true });
    assert.equal(result.checks_passed, true);
    assert.equal(lookupCompiles, 1);
}
finally {
    DatabaseSync.prototype.prepare = original;
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('V3 index retains complete ordered registry objects for canonical plan hashing', async () => { const root = await workspace(); try {
    const expected = createSyntheticPackage().registry, hash = await fixture(root, null), report = join(root, '..', 'report');
    const result = await streamPreflight(root, report, { expectedManifestSha256: hash, allowSynthetic: true });
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(report, 'index.sqlite'), { readOnly: true });
    try {
        const rows = db.prepare('SELECT ordinal,raw_json FROM registry_rows ORDER BY ordinal').all();
        assert.deepEqual(rows.map(r => JSON.parse(r.raw_json)), expected);
        assert.deepEqual(rows.map(r => r.ordinal), expected.map((_, i) => i + 1));
        assert.equal(result.index_schema_version, 'UNIFIED_STREAM_FACTS_V3');
    }
    finally {
        db.close();
    }
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
test('CLEANED generated-field omission matches the original validator', async () => { const root = await workspace(); try {
    const p = createSyntheticPackage();
    p.manifest.stage = 'CLEANED';
    for (const [table, rows] of Object.entries(p.records))
        for (const row of rows)
            for (const [key, rule] of Object.entries(TABLE_SCHEMAS[table]))
                if (rule.generated)
                    delete row.fields[key];
    repinSyntheticPackage(p);
    const { validateUnifiedPackage } = await import('../packages/application/src/unified-import-contract.ts');
    assert.equal(validateUnifiedPackage(p, { allowSynthetic: true }).valid, true);
    for (const [path, bytes] of Object.entries(p.artifacts)) {
        await mkdir(join(root, path, '..'), { recursive: true });
        await writeFile(join(root, path), bytes);
    }
    const text = JSON.stringify(p.manifest);
    await writeFile(join(root, 'manifest.json'), text);
    const result = await streamPreflight(root, join(root, '..', 'report'), { expectedManifestSha256: sha256(text), allowSynthetic: true });
    assert.equal(result.issue_count, 0, await readFile(join(root, '../report/issues.jsonl'), 'utf8'));
    assert.equal(result.package_stage, 'CLEANED');
}
finally {
    await rm(join(root, '..'), { recursive: true, force: true });
} });
