import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { writeSyntheticPackage } from './fixtures/unified-import/synthetic-package.ts';
import { sha256 } from '../packages/application/src/unified-import-contract.ts';
import { stableImportId } from '../packages/application/src/inventory-cutoff-import.ts';
import { streamPreflight } from '../tools/unified-import/stream-preflight.mjs';
import { prepareStreamPlan } from '../tools/unified-import/stream-plan.mjs';
import { createStandardSourceRegistration } from '../tools/unified-import/source-registration.mjs';
test('new real-source declaration is not restricted to historical fixed namespace', async () => { const d = await mkdtemp(join(tmpdir(), 'registration-plan-')); let plan; try {
    const pkg = join(d, 'pkg'), report = join(d, 'report');
    await writeSyntheticPackage(pkg);
    const original = await readFile(join(pkg, 'manifest.json')), summary = await streamPreflight(pkg, report, { expectedManifestSha256: sha256(original), allowSynthetic: true });
    const m = JSON.parse(original);
    m.package_kind = 'REAL';
    const bytes = Buffer.from(JSON.stringify(m)), pin = sha256(bytes), reg = createStandardSourceRegistration(bytes, pin), path = join(report, 'index.sqlite'), db = new DatabaseSync(path);
    db.prepare("UPDATE facts SET fields=json_set(fields,'$.import_batch_id',?) WHERE entity IN ('sales_header','transfer_header')").run(reg.batch_id);
    db.close();
    const ib = await readFile(path), s = { ...summary, manifest_sha256: pin, index_sha256: createHash('sha256').update(ib).digest('hex'), index_bytes: ib.length }, admin = { staff_id: stableImportId('SYNTHETIC_V2_COMPAT', 'staff'), account_id: stableImportId('SYNTHETIC_V2_COMPAT', 'account'), login_name: 'synthetic-v1-compat', staff_name: 'SYNTHETIC V1 compatibility ADMIN' }, target = { protocol: 'STANDARD_IMPORT_SQL_V1', system_identifier: '123456789', database_oid: '42', database_name: 'synthetic_offline_v2', catalog_sha256: 'a'.repeat(64) };
    plan = await prepareStreamPlan(path, s, bytes, { target, initialization_identity: admin });
    assert.equal(plan.common.document_batch_id, reg.batch_id);
    assert.equal(plan.common.source_metadata_sha256, reg.source_metadata_sha256);
    await plan.dispose();
    plan = null;
    await assert.rejects(prepareStreamPlan(path, s, bytes, { target, initialization_identity: admin, registration: { ...reg, source_metadata_sha256: 'f'.repeat(64) } }), /REGISTRATION_DECLARATION_MISMATCH/);
}
finally {
    await plan?.dispose();
    await rm(d, { recursive: true, force: true });
} });
