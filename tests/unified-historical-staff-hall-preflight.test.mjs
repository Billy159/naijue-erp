import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyntheticPackage, repinSyntheticPackage } from './fixtures/unified-import/synthetic-package.ts';
import { validateUnifiedPackage, sha256 } from '../packages/application/src/unified-import-contract.ts';
import { readHistoricalStaffHallApproval } from '../packages/application/src/unified-historical-staff-hall-approval.ts';
import { DatabaseSync } from 'node:sqlite';
import { initializeRelationIndex, validateStreamRelations } from '../tools/unified-import/stream-relations.mjs';
function fixture() { const p = createSyntheticPackage(), r = p.records.staff[0]; r.fields.employment_status = '离职'; r.fields.hall_id = null; repinSyntheticPackage(p); const bytes = Buffer.from(JSON.stringify({ format_version: 'HISTORICAL_STAFF_NULL_HALL_APPROVAL_V1', source_namespace: p.manifest.source_namespace, evidence_sha256: r.source_refs[0].file_sha256, staff: [{ source_key: r.source_key, target_id: r.fields.id, source_refs: r.source_refs }] })); const approval = readHistoricalStaffHallApproval({ bytes, trustedSha256: sha256(bytes), sourceNamespace: p.manifest.source_namespace, sourceHashes: new Set(p.manifest.source_files.map(x => x.sha256)) }); return { p, r, approval }; }
test('ordinary preflight admits only externally approved exact departed staff', () => { const { p, r, approval } = fixture(); const opts = { allowSynthetic: true, historicalStaffHallApproval: approval }; assert.equal(validateUnifiedPackage(p, opts).issues.some(i => i.code === 'STAFF_HALL_REQUIRED'), false); assert.equal(validateUnifiedPackage(p, { allowSynthetic: true }).issues.some(i => i.code === 'STAFF_HALL_REQUIRED'), true); r.fields.employment_status = '在职'; repinSyntheticPackage(p); assert.equal(validateUnifiedPackage(p, opts).issues.some(i => i.code === 'STAFF_HALL_REQUIRED'), true); });
test('stream relation check shares exact departed approval and rejects active or unapproved', async () => { const { p, r, approval } = fixture(); for (const [active, a, want] of [[false, approval, false], [false, undefined, true], [true, approval, true]]) {
    const db = new DatabaseSync(':memory:');
    try {
        initializeRelationIndex(db);
        db.prepare('INSERT INTO facts VALUES (?,?,?,?,?,?,?)').run('staff', r.fields.id, r.source_key, 'staff.jsonl', 1, JSON.stringify({ ...r.fields, employment_status: active ? '在职' : '离职' }), JSON.stringify(r.source_refs));
        const issues = [];
        await validateStreamRelations(db, { stage: 'DRAFT', inventorySourceSha256: '', sourceNamespace: p.manifest.source_namespace, historicalStaffHallApproval: a, issue: async (code) => issues.push(code) });
        assert.equal(issues.includes('STAFF_HALL_REQUIRED'), want);
    }
    finally {
        db.close();
    }
} });
import { compileStandardWholePackageProfile } from '../packages/application/src/unified-import-whole-package-profile.ts';
test('whole compiler binds exact approval bytes in immutable initialization, without creating a login', () => { const { p, r, approval } = fixture(), manifestBytes = Buffer.from(JSON.stringify(p.manifest, null, 2) + '\n'); const input = { pkg: p, manifestBytes, expectedManifestSha256: sha256(manifestBytes), allowSynthetic: true, historicalStaffHallApproval: approval, target: { protocol: 'STANDARD_IMPORT_SQL_V1', system_identifier: '123456789', database_oid: '42', database_name: 'synthetic_profile', catalog_sha256: 'a'.repeat(64) }, initialization_identity: { staff_id: '10000000-0000-0000-0000-000000000001', account_id: '20000000-0000-0000-0000-000000000001', login_name: 'synthetic-admin', staff_name: 'SYNTHETIC admin' } }; const program = compileStandardWholePackageProfile(input), wire = program.initialize.payload.historical_staff_hall_approval; assert.equal(sha256(Buffer.from(wire.utf8)), wire.sha256); assert.deepEqual(JSON.parse(wire.utf8).staff[0].source_refs, r.source_refs); const rows = program.steps.flatMap(s => s.request.payload.rows ?? []); assert.equal(rows.filter(x => x.entity_type === 'USER_ACCOUNT').length, 0); assert.equal(rows.find(x => x.entity_type === 'STAFF').fields.employment_status, '离职'); assert.throws(() => compileStandardWholePackageProfile({ ...input, historicalStaffHallApproval: { ...approval } })); });
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { streamPreflight } from '../tools/unified-import/stream-preflight.mjs';
test('full streaming preflight retains approval wire in its summary', async () => { const { p, approval } = fixture(), root = await mkdtemp(join(tmpdir(), 'staff-hall-preflight-')); try {
    const directory = join(root, 'input');
    await mkdir(directory);
    for (const [name, bytes] of Object.entries(p.artifacts)) {
        await mkdir(dirname(join(directory, name)), { recursive: true });
        await writeFile(join(directory, name), bytes);
    }
    const bytes = Buffer.from(JSON.stringify(p.manifest, null, 2) + '\n');
    await writeFile(join(directory, 'manifest.json'), bytes);
    const result = await streamPreflight(directory, join(root, 'report'), { expectedManifestSha256: sha256(bytes), allowSynthetic: true, historicalStaffHallApproval: approval });
    assert.equal(result.checks_passed, true);
    assert.equal(result.historical_staff_hall_approval.sha256, sha256(Buffer.from(result.historical_staff_hall_approval.utf8)));
}
finally {
    await rm(root, { recursive: true, force: true });
} });
test('ordinary and full stream reject approval evidence absent from current manifest', async () => { const { p, r } = fixture(), extra = 'e'.repeat(64), bytes = Buffer.from(JSON.stringify({ format_version: 'HISTORICAL_STAFF_NULL_HALL_APPROVAL_V1', source_namespace: p.manifest.source_namespace, evidence_sha256: extra, staff: [{ source_key: r.source_key, target_id: r.fields.id, source_refs: r.source_refs }] })), approval = readHistoricalStaffHallApproval({ bytes, trustedSha256: sha256(bytes), sourceNamespace: p.manifest.source_namespace, sourceHashes: new Set([...p.manifest.source_files.map(x => x.sha256), extra]) }); assert.equal(validateUnifiedPackage(p, { allowSynthetic: true, historicalStaffHallApproval: approval }).valid, false); const root = await mkdtemp(join(tmpdir(), 'staff-hall-rebind-')); try {
    const directory = join(root, 'input');
    await mkdir(directory);
    for (const [name, data] of Object.entries(p.artifacts)) {
        await mkdir(dirname(join(directory, name)), { recursive: true });
        await writeFile(join(directory, name), data);
    }
    const manifestBytes = Buffer.from(JSON.stringify(p.manifest, null, 2) + '\n');
    await writeFile(join(directory, 'manifest.json'), manifestBytes);
    const result = await streamPreflight(directory, join(root, 'report'), { expectedManifestSha256: sha256(manifestBytes), allowSynthetic: true, historicalStaffHallApproval: approval });
    assert.equal(result.checks_passed, false);
}
finally {
    await rm(root, { recursive: true, force: true });
} });
