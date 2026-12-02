import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createSyntheticPackage, repinSyntheticPackage } from './fixtures/unified-import/synthetic-package.ts';
import { registryTargetId, sha256 } from '../packages/application/src/unified-import-contract.ts';
import { requestHash } from '../packages/application/src/request-hash.ts';
import { stableImportId } from '../packages/application/src/inventory-cutoff-import.ts';
import { streamPreflight } from '../tools/unified-import/stream-preflight.mjs';
import { prepareStreamPlan, iteratePreparedMasterRows } from '../tools/unified-import/stream-plan.mjs';
import { buildStreamProgram } from '../tools/unified-import/stream-program.mjs';
test('READY synthetic wide master rows split by bytes only under new profile', async () => { const dir = await mkdtemp(join(tmpdir(), 'wide-master-package-')); let plan; try {
    const p = createSyntheticPackage(), ns = p.manifest.source_namespace, base = p.records.color[0], identity = p.registry.find(x => x.entity_type === 'COLOR');
    for (let n = 2; n <= 11; n++) {
        const row = structuredClone(base), r = structuredClone(identity), key = `color:wide:${n}`, id = registryTargetId(ns, 'COLOR', key);
        row.source_key = key;
        row.fields.id = id;
        row.fields.code = String(100 + n);
        row.fields.name = 'x'.repeat(850000);
        r.canonical_source_key = key;
        r.target_id = id;
        p.records.color.push(row);
        p.registry.push(r);
    }
    p.reports['reconciliation.json'].tables.color = { source_rows: p.records.color.length, retained_rows: p.records.color.length, rejected_rows: 0 };
    repinSyntheticPackage(p);
    const pkg = join(dir, 'pkg'), report = join(dir, 'report');
    await mkdir(pkg);
    for (const [path, b] of Object.entries(p.artifacts)) {
        const dest = join(pkg, path);
        await mkdir(dirname(dest), { recursive: true });
        await writeFile(dest, b);
    }
    const manifest = Buffer.from(JSON.stringify(p.manifest, null, 2) + '\n');
    await writeFile(join(pkg, 'manifest.json'), manifest);
    const summary = await streamPreflight(pkg, report, { expectedManifestSha256: sha256(manifest), allowSynthetic: true });
    assert.equal(summary.checks_passed, true);
    const admin = { staff_id: stableImportId('SYNTHETIC_V2_COMPAT', 'staff'), account_id: stableImportId('SYNTHETIC_V2_COMPAT', 'account'), login_name: 'synthetic-v1-compat', staff_name: 'SYNTHETIC V1 compatibility ADMIN' }, target = { protocol: 'STANDARD_IMPORT_SQL_V1', system_identifier: '123456789', database_oid: '42', database_name: 'synthetic_offline_v2', catalog_sha256: 'a'.repeat(64) };
    plan = await prepareStreamPlan(join(report, 'index.sqlite'), summary, manifest, { target, initialization_identity: admin, allowSynthetic: true });
    const legacy = await buildStreamProgram(plan, join(report, 'index.sqlite'), summary, admin);
    await assert.rejects(async () => { for await (const x of legacy.steps)
        void x; }, /STREAM_MASTER_CHUNK_TOO_LARGE/);
    const packed = await buildStreamProgram(plan, join(report, 'index.sqlite'), summary, admin, { coalesce: true }), masters = [];
    for await (const x of packed.steps)
        if (x.method === 'masterChunk')
            masters.push(x);
    assert.ok(masters.length > plan.masterChunkCount);
    assert.equal(packed.initialize.payload.execution_contract.master_chunks, masters.length);
    assert.equal(packed.initialize.payload.execution_contract.master_schedule_layout_sha256, requestHash(masters.map(x => x.request.payload.rows.map(r => r.record_id))));
    const occ = [];
    for await (const x of iteratePreparedMasterRows(plan, 'coalesced'))
        occ.push(x);
    const descriptor = { ...plan.schedule, execution_plan_sha256: packed.identity.planSha256 };
    delete descriptor.chunk_plan_sha256;
    assert.equal(packed.initialize.payload.execution_contract.master_chunk_plan_sha256, requestHash({ ...descriptor, chunks: occ }));
    assert.equal(masters.flatMap(x => x.request.payload.rows).filter(r => r.entity_type === 'COLOR').length, 11);
    assert.ok(masters.every(x => Buffer.byteLength(JSON.stringify(x.request)) <= 8 * 1024 * 1024));
    assert.deepEqual(masters.map(x => x.request.payload.expected_sequence), masters.map((_, i) => i));
}
finally {
    await plan?.dispose();
    await rm(dir, { recursive: true, force: true });
} });
