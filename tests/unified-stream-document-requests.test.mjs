import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { streamDocumentRequests, coalescedPlanHash } from '../tools/unified-import/stream-document-requests.mjs';
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
test('one synthetic 1201-line document streams bounded original request chunks', async () => { const d = await mkdtemp(join(tmpdir(), 'doc-stream-')); try {
    const p = join(d, 'index.sqlite'), db = new DatabaseSync(p);
    db.exec('CREATE TABLE facts(entity TEXT,id TEXT,source_key TEXT,file TEXT,line INTEGER,fields TEXT,source_refs TEXT); CREATE TABLE identities(entity TEXT,key TEXT,id TEXT,file TEXT,line INTEGER,identity_basis TEXT); CREATE TABLE identity_keys(entity TEXT,key TEXT,id TEXT); CREATE INDEX fact_sales ON facts(entity,json_extract(fields,\'$.sales_id\'),json_extract(fields,\'$.line_no\'));');
    const fact = db.prepare('INSERT INTO facts VALUES(?,?,?,?,?,?,?)'), ident = db.prepare('INSERT INTO identities VALUES(?,?,?,?,?,?)'), key = db.prepare('INSERT INTO identity_keys VALUES(?,?,?)');
    const add = (entity, n, fields) => { const source = `k${n}`, target = id(n); fact.run(entity, target, source, `${entity}.jsonl`, n, JSON.stringify(fields), JSON.stringify([])); ident.run(entity, source, target, `${entity}.jsonl`, n, 'STABLE_IMPORT_ID_V1'); key.run(entity, source, target); };
    add('transfer_header', 1, { id: id(1) });
    for (let i = 0; i < 1201; i++)
        add('transfer_line', i + 2, { id: id(i + 2), transfer_id: id(1), line_no: i + 1 });
    db.close();
    const bytes = await readFile(p), summary = { state: 'STREAM_PREFLIGHT_COMPLETE', checks_passed: true, complete_package_validation: true, package_stage: 'READY', index_schema_version: 'UNIFIED_STREAM_FACTS_V2', index_sha256: createHash('sha256').update(bytes).digest('hex'), index_bytes: bytes.length, manifest_sha256: 'a'.repeat(64), source_namespace: 'synthetic' };
    const binding = { baselineBatchId: id(5000), documentBatchId: id(5001), planSha256: 'b'.repeat(64), manifestSha256: summary.manifest_sha256, namespace: 'synthetic', cutoffAt: '2026-11-02T04:00:00Z', expectedDocuments: { SALES_HEADER: 0, SALES_LINE: 0, SALES_SETTLEMENT: 0, TRANSFER_HEADER: 1, TRANSFER_LINE: 1201, IMPORT_BATCH: 1 } };
    const chunks = [];
    for await (const x of streamDocumentRequests(p, summary, binding))
        chunks.push(x);
    assert.deepEqual(chunks.map(x => x.request.payload.rows.length), [500, 500, 202]);
    assert.deepEqual(chunks.map(x => x.request.payload.documents.length), [0, 0, 1]);
    assert.ok(chunks.every(x => x.method === 'documentChunk' && x.request.payload.mode === 'CHUNK'));
    assert.deepEqual(chunks.map(x => x.request.payload.expected_sequence), [0, 1, 2]);
    const packed = [];
    for await (const x of streamDocumentRequests(p, summary, { ...binding, basePlanSha256: binding.planSha256, planSha256: coalescedPlanHash(binding.planSha256), documentBatching: 'COALESCE_V1' }))
        packed.push(x);
    assert.deepEqual(packed.map(x => x.request.payload.rows.length), [500, 500, 202]);
    assert.deepEqual(packed.map(x => x.request.payload.documents.length), [0, 0, 1]);
}
finally {
    await rm(d, { recursive: true, force: true });
} });
test('small original standard package document requests match frozen compiler', async () => { const { writeSyntheticPackage, createSyntheticPackage } = await import('./fixtures/unified-import/synthetic-package.ts'); const { streamPreflight } = await import('../tools/unified-import/stream-preflight.mjs'); const { compileStandardWholePackageProfile } = await import('../packages/application/src/unified-import-whole-package-profile.ts'); const { stableImportId } = await import('../packages/application/src/inventory-cutoff-import.ts'); const { sha256 } = await import('../packages/application/src/unified-import-contract.ts'); const root = await mkdtemp(join(tmpdir(), 'doc-parity-')); try {
    const dir = join(root, 'pkg'), report = join(root, 'report');
    await writeSyntheticPackage(dir);
    const bytes = await readFile(join(dir, 'manifest.json')), manifestHash = sha256(bytes), summary = await streamPreflight(dir, report, { expectedManifestSha256: manifestHash, allowSynthetic: true });
    assert.equal(summary.checks_passed, true);
    assert.equal(summary.complete_package_validation, true);
    const admin = { staff_id: stableImportId('SYNTHETIC_V2_COMPAT', 'staff'), account_id: stableImportId('SYNTHETIC_V2_COMPAT', 'account'), login_name: 'synthetic-v1-compat', staff_name: 'SYNTHETIC V1 compatibility ADMIN' }, target = { protocol: 'STANDARD_IMPORT_SQL_V1', system_identifier: '123456789', database_oid: '42', database_name: 'synthetic_offline_v2', catalog_sha256: 'a'.repeat(64) }, pkg = createSyntheticPackage(), program = compileStandardWholePackageProfile({ pkg, manifestBytes: bytes, expectedManifestSha256: manifestHash, allowSynthetic: true, target, initialization_identity: admin }), stage = program.steps.find(s => s.method === 'documentChunk' && s.request.payload.mode === 'STAGE');
    const { prepareStreamPlan, iteratePreparedMasterChunks } = await import('../tools/unified-import/stream-plan.mjs');
    const plan = await prepareStreamPlan(join(report, 'index.sqlite'), summary, bytes, { target, initialization_identity: admin, allowSynthetic: true });
    assert.equal(plan.planHash, program.plan_sha256);
    assert.equal(plan.v2Hash, program.source_plan_sha256);
    const masterChunks = [];
    for await (const chunk of iteratePreparedMasterChunks(plan))
        masterChunks.push(chunk);
    assert.deepEqual({ ...plan.schedule, chunks: masterChunks }, program.master_schedule);
    const { buildStreamProgram } = await import('../tools/unified-import/stream-program.mjs');
    await assert.rejects(buildStreamProgram(plan, join(report, 'index.sqlite'), summary, { ...admin, login_name: 'different-admin' }), /STREAM_INITIALIZATION_IDENTITY_MISMATCH/);
    await assert.rejects(buildStreamProgram(plan, join(report, 'index.sqlite'), { ...summary, index_sha256: 'f'.repeat(64) }, admin), /STREAM_PLAN_SUMMARY_MISMATCH/);
    const wire = await buildStreamProgram(plan, join(report, 'index.sqlite'), summary, admin);
    const actual = [];
    for await (const step of wire.steps)
        actual.push(step);
    assert.deepEqual(wire.initialize, program.initialize);
    assert.deepEqual(actual, program.steps);
    const { executeWholePackage } = await import('../tools/unified-import/whole-package-client.ts');
    const packedWire = await buildStreamProgram(plan, join(report, 'index.sqlite'), summary, admin, { coalesce: true });
    let applied = 0;
    const controls = [];
    const client = { async query(sql) { controls.push(sql); return { command: sql.startsWith('BEGIN') ? 'BEGIN' : sql.startsWith('SET CONSTRAINTS') ? 'SET' : sql }; }, discard() { throw Error('unexpected discard'); } };
    const kernel = { async lockAndInspect() { return { state: 'ABSENT' }; }, async initialize() { }, async applyStep() { applied++; }, async summarize() { return { ok: true }; } };
    const outcome = await executeWholePackage(client, packedWire.identity, packedWire.initialize, packedWire.steps, kernel);
    assert.equal(outcome.state, 'COMMITTED');
    assert.ok(applied > 0);
    assert.deepEqual(controls, ['BEGIN ISOLATION LEVEL READ COMMITTED', 'SET CONSTRAINTS ALL IMMEDIATE', 'COMMIT']);
    assert.equal('graph' in plan, false);
    await assert.rejects(buildStreamProgram({ ...plan }, join(report, 'index.sqlite'), summary, admin), /STREAM_PLAN_NOT_ACTIVE/);
    await plan.dispose();
    await assert.rejects(buildStreamProgram(plan, join(report, 'index.sqlite'), summary, admin), /STREAM_PLAN_NOT_ACTIVE/);
    await assert.rejects(async () => { for await (const c of iteratePreparedMasterChunks(plan))
        void c; }, /STREAM_PLAN_NOT_ACTIVE/);
    const binding = { baselineBatchId: program.initialize.batch_id, documentBatchId: program.initialize.payload.document_batch_id, planSha256: program.plan_sha256, manifestSha256: manifestHash, namespace: program.initialize.namespace, cutoffAt: program.initialize.cutoff_at, expectedDocuments: stage.request.payload.expected };
    const { streamBaselineRequests } = await import('../tools/unified-import/stream-baseline-requests.mjs');
    const keys = [];
    for await (const step of streamBaselineRequests(join(report, 'index.sqlite'), summary, { ...binding, expectedSequence: program.steps.filter(s => s.method === 'masterChunk').length, expectedCount: pkg.records.inventory_baseline.length }))
        keys.push(step);
    assert.deepEqual(keys, program.steps.filter(s => s.method === 'baselineKeys'));
    await assert.rejects(async () => { for await (const x of streamBaselineRequests(join(report, 'index.sqlite'), summary, { ...binding, expectedSequence: program.steps.filter(s => s.method === 'masterChunk').length, expectedCount: pkg.records.inventory_baseline.length + 1 }))
        void x; }, /STREAM_BASELINE_COUNTS_MISMATCH/);
    const streamed = [];
    for await (const step of streamDocumentRequests(join(report, 'index.sqlite'), summary, binding))
        streamed.push(step);
    assert.deepEqual(streamed, program.steps.filter(s => s.method === 'documentChunk' && s.request.payload.mode === 'CHUNK'));
    await assert.rejects(async () => { for await (const x of streamDocumentRequests(join(report, 'index.sqlite'), summary, { ...binding, documentBatching: 'COALESCE_V1' }))
        void x; }, /STREAM_BASE_PLAN_INVALID/);
    const packed = [];
    for await (const step of streamDocumentRequests(join(report, 'index.sqlite'), summary, { ...binding, basePlanSha256: binding.planSha256, planSha256: coalescedPlanHash(binding.planSha256), documentBatching: 'COALESCE_V1' }))
        packed.push(step);
    assert.equal(packed.length, 1);
    assert.equal(packed[0].request.payload.documents.length, 2);
    assert.deepEqual(packed.flatMap(x => x.request.payload.rows), streamed.flatMap(x => x.request.payload.rows));
    assert.deepEqual(packed.flatMap(x => x.request.payload.documents), streamed.flatMap(x => x.request.payload.documents));
    assert.notEqual(packed[0].request.operation_id, streamed[0].request.operation_id);
}
finally {
    await rm(root, { recursive: true, force: true });
} });
test('unready, forged digest and SQLite sidecars fail before yielding a request', async () => { const { writeFile } = await import('node:fs/promises'); const d = await mkdtemp(join(tmpdir(), 'doc-guard-')); try {
    const p = join(d, 'index.sqlite'), db = new DatabaseSync(p);
    db.exec('CREATE TABLE x(a);');
    db.close();
    const bytes = await readFile(p), base = { state: 'STREAM_PREFLIGHT_COMPLETE', checks_passed: true, complete_package_validation: true, package_stage: 'READY', index_schema_version: 'UNIFIED_STREAM_FACTS_V2', index_sha256: createHash('sha256').update(bytes).digest('hex'), index_bytes: bytes.length, manifest_sha256: 'a'.repeat(64), source_namespace: 'synthetic' }, binding = { baselineBatchId: id(9000), documentBatchId: id(9001), planSha256: 'b'.repeat(64), manifestSha256: base.manifest_sha256, namespace: 'synthetic', cutoffAt: '2026-11-02T04:00:00Z', expectedDocuments: { SALES_HEADER: 0, SALES_LINE: 0, SALES_SETTLEMENT: 0, TRANSFER_HEADER: 0, TRANSFER_LINE: 0, IMPORT_BATCH: 1 } };
    async function consume(summary) { for await (const ignored of streamDocumentRequests(p, summary, binding))
        void ignored; }
    await assert.rejects(consume({ ...base, complete_package_validation: false }), /STREAM_DOCUMENT_BINDING_INVALID/);
    await assert.rejects(consume({ ...base, index_sha256: 'b'.repeat(64) }), /INDEX_HASH_MISMATCH/);
    await writeFile(p + '-wal', 'synthetic');
    await assert.rejects(consume(base), /INDEX_SIDECAR_PRESENT/);
}
finally {
    await rm(d, { recursive: true, force: true });
} });
test('wide UTF-8 rows split by bytes, not only row count', async () => { const d = await mkdtemp(join(tmpdir(), 'doc-bytes-')); try {
    const p = join(d, 'index.sqlite'), db = new DatabaseSync(p);
    db.exec('CREATE TABLE facts(entity TEXT,id TEXT,source_key TEXT,file TEXT,line INTEGER,fields TEXT,source_refs TEXT); CREATE TABLE identities(entity TEXT,key TEXT,id TEXT,file TEXT,line INTEGER,identity_basis TEXT); CREATE TABLE identity_keys(entity TEXT,key TEXT,id TEXT); CREATE INDEX fact_sales ON facts(entity,json_extract(fields,\'$.sales_id\'),json_extract(fields,\'$.line_no\'));');
    const f = db.prepare('INSERT INTO facts VALUES(?,?,?,?,?,?,?)'), i = db.prepare('INSERT INTO identities VALUES(?,?,?,?,?,?)'), k = db.prepare('INSERT INTO identity_keys VALUES(?,?,?)');
    for (let n = 1; n <= 11; n++) {
        const e = n === 1 ? 'transfer_header' : 'transfer_line', key = 'k' + n, fields = n === 1 ? { id: id(n) } : { id: id(n), transfer_id: id(1), note: '测'.repeat(300000) };
        f.run(e, id(n), key, e + '.jsonl', n, JSON.stringify(fields), '[]');
        i.run(e, key, id(n), e + '.jsonl', n, 'STABLE_IMPORT_ID_V1');
        k.run(e, key, id(n));
    }
    db.close();
    const b = await readFile(p), s = { state: 'STREAM_PREFLIGHT_COMPLETE', checks_passed: true, complete_package_validation: true, package_stage: 'READY', index_schema_version: 'UNIFIED_STREAM_FACTS_V2', index_sha256: createHash('sha256').update(b).digest('hex'), index_bytes: b.length, manifest_sha256: 'a'.repeat(64), source_namespace: 'synthetic' }, v = { baselineBatchId: id(9000), documentBatchId: id(9001), planSha256: 'b'.repeat(64), manifestSha256: s.manifest_sha256, namespace: 'synthetic', cutoffAt: '2026-11-02T04:00:00Z', expectedDocuments: { SALES_HEADER: 0, SALES_LINE: 0, SALES_SETTLEMENT: 0, TRANSFER_HEADER: 1, TRANSFER_LINE: 10, IMPORT_BATCH: 1 } }, out = [];
    await assert.rejects(async () => { for await (const x of streamDocumentRequests(p, s, v))
        void x; }, /STREAM_DOCUMENT_LEGACY_CHUNK_TOO_LARGE/);
    for await (const x of streamDocumentRequests(p, s, { ...v, basePlanSha256: v.planSha256, planSha256: coalescedPlanHash(v.planSha256), documentBatching: 'COALESCE_V1' }))
        out.push(x);
    assert.equal(out.length, 2);
    assert.equal(out.at(-1).request.payload.documents.length, 1);
    assert.ok(out.every(x => Buffer.byteLength(JSON.stringify(x.request)) <= 8 * 1024 * 1024));
}
finally {
    await rm(d, { recursive: true, force: true });
} });
test('sales cursor uses the parent index rather than scanning all rows', () => { const db = new DatabaseSync(':memory:'); try {
    db.exec("CREATE TABLE facts(entity TEXT,fields TEXT);CREATE INDEX fact_entity ON facts(entity);CREATE INDEX fact_sales ON facts(entity,json_extract(fields,'$.sales_id'),json_extract(fields,'$.line_no'));");
    for (const entity of ['sales_line', 'sales_settlement']) {
        const q = `EXPLAIN QUERY PLAN SELECT rowid,* FROM facts INDEXED BY fact_sales WHERE entity='${entity}' AND json_extract(fields,'$.sales_id')=? ORDER BY rowid`;
        const detail = db.prepare(q).all(id(1)).map(r => r.detail).join(' ');
        assert.match(detail, /fact_sales/);
        assert.match(detail, /<expr>=\?/);
    }
}
finally {
    db.close();
} });
