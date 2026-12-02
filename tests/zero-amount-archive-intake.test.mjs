import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { validateUnifiedPackage, sha256 } from '../packages/application/src/unified-import-contract.ts';
import { createSyntheticPackage, repinSyntheticPackage } from './fixtures/unified-import/synthetic-package.ts';
import { streamPreflight } from '../tools/unified-import/stream-preflight.mjs';
function fixture() { const p = createSyntheticPackage(); const h = p.records.sales_header[0]; h.zero_amount_archive = { profile: 'ZERO_AMOUNT_SOURCE_ARCHIVE_V1', records: Array.from({ length: 22 }, (_, i) => ({ source_key: `original-zero:${i}`, amount: '0.00', source_refs: structuredClone(h.source_refs), original_values: { amount: '0', original_document: 'SYNTHETIC-ORIGINAL', note: null } })) }; return repinSyntheticPackage(p); }
async function both(p, expected, inspect) { repinSyntheticPackage(p); const regular = validateUnifiedPackage(p, { allowSynthetic: true }); const root = await mkdtemp(join(tmpdir(), 'zero-archive-')); try {
    const source = join(root, 'source'), report = join(root, 'report');
    await mkdir(source);
    for (const [path, bytes] of Object.entries(p.artifacts)) {
        await mkdir(dirname(join(source, path)), { recursive: true });
        await writeFile(join(source, path), bytes);
    }
    const manifest = JSON.stringify(p.manifest);
    await writeFile(join(source, 'manifest.json'), manifest);
    const streaming = await streamPreflight(source, report, { expectedManifestSha256: sha256(manifest), allowSynthetic: true });
    const issues = await readFile(join(report, 'issues.jsonl'), 'utf8');
    assert.equal(regular.valid, expected, JSON.stringify(regular.issues));
    assert.equal(streaming.checks_passed, expected, issues);
    if (inspect)
        await inspect({ report, streaming, manifest });
}
finally {
    await rm(root, { recursive: true, force: true });
} }
test('ordinary and streamed intake retain 22 zero source records without changing existing financial rows', async () => { const p = fixture(), before = structuredClone(p.records.sales_settlement); await both(p, true); assert.deepEqual(p.records.sales_settlement, before); assert.equal(p.records.sales_header[0].zero_amount_archive.records.length, 22); });
test('zero archive rejects a nonzero source record in both paths', async () => { const p = fixture(); p.records.sales_header[0].zero_amount_archive.records[0].amount = '1.00'; await both(p, false); });
test('zero archive is only accepted on retained historical sales headers', async () => { const p = fixture(); p.records.sales_header[0].fields.stock_basis = 'RUNTIME_LEDGER'; await both(p, false); });
test('ordinary and streaming plans retain archive in the exact request and plan hash', async () => { const p = fixture(); await both(p, true, async ({ report, streaming, manifest }) => { const { compileStandardWholePackageProfile } = await import('../packages/application/src/unified-import-whole-package-profile.ts'); const { streamDocumentRequests } = await import('../tools/unified-import/stream-document-requests.mjs'); const { prepareStreamPlan } = await import('../tools/unified-import/stream-plan.mjs'); const options = { allowSynthetic: true, target: { protocol: 'STANDARD_IMPORT_SQL_V1', system_identifier: '123456789', database_oid: '42', database_name: 'synthetic_zero', catalog_sha256: 'a'.repeat(64) }, initialization_identity: { staff_id: '00000000-0000-4000-8000-000000000001', account_id: '00000000-0000-4000-8000-000000000002', login_name: 'synthetic-zero', staff_name: 'SYNTHETIC' } }; const manifestBytes = Buffer.from(manifest), program = compileStandardWholePackageProfile({ pkg: p, manifestBytes, expectedManifestSha256: sha256(manifestBytes), ...options }); const plan = await prepareStreamPlan(join(report, 'index.sqlite'), streaming, manifestBytes, options); try {
    assert.equal(plan.planHash, program.plan_sha256);
    const stage = program.steps.find(x => x.method === 'documentChunk' && x.request.payload.mode === 'STAGE');
    const binding = { baselineBatchId: program.initialize.batch_id, documentBatchId: stage.request.batch_id, planSha256: program.plan_sha256, manifestSha256: sha256(manifestBytes), namespace: p.manifest.source_namespace, cutoffAt: p.manifest.inventory_source.cutoff_at, expectedDocuments: stage.request.payload.expected };
    const actual = [];
    for await (const step of streamDocumentRequests(join(report, 'index.sqlite'), streaming, binding))
        actual.push(step);
    assert.deepEqual(actual, program.steps.filter(x => x.method === 'documentChunk' && x.request.payload.mode === 'CHUNK'));
    assert.deepEqual(actual.flatMap(x => x.request.payload.rows).find(x => x.entity_type === 'SALES_HEADER').zero_amount_archive, p.records.sales_header[0].zero_amount_archive);
}
finally {
    await plan.dispose();
} }); });
