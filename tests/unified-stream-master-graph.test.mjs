import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSyntheticPackage } from './fixtures/unified-import/synthetic-package.ts';
import { sha256 } from '../packages/application/src/unified-import-contract.ts';
import { stableImportId } from '../packages/application/src/inventory-cutoff-import.ts';
import { buildUnifiedImportPlanV2 } from '../packages/application/src/unified-import-execution-v2.ts';
import { planMasterChunksV2, MASTER_CHUNK_PLAN_V2 } from '../packages/application/src/unified-import-master-chunks-v2.ts';
import { buildDiskMasterGraph, diskMasterChunks, diskMasterChunkTokens } from '../tools/unified-import/stream-master-graph.mjs';
import { streamTypedHash, typedHashArray } from '../tools/unified-import/stream-typed-hash.mjs';
import { requestHash } from '../packages/application/src/request-hash.ts';
test('disk graph preserves exact original scheduler layout', async () => { const pkg = createSyntheticPackage(), bytes = Buffer.from(JSON.stringify(pkg.manifest, null, 2) + '\n'), admin = { staff_id: stableImportId('SYNTHETIC_V2_COMPAT', 'staff'), account_id: stableImportId('SYNTHETIC_V2_COMPAT', 'account'), login_name: 'synthetic-v1-compat', staff_name: 'SYNTHETIC V1 compatibility ADMIN' }, p = buildUnifiedImportPlanV2({ pkg, manifestBytes: bytes, expectedManifestSha256: sha256(bytes), allowSynthetic: true, initialization_identity: admin, max_master_chunk_rows: 5 }), ref = planMasterChunksV2({ format_version: MASTER_CHUNK_PLAN_V2, source_namespace: p.source_namespace, package_manifest_sha256: p.manifest_sha256, execution_plan_sha256: p.plan_sha256, baseline_batch_id: p.baseline_batch_id, master_rows: p.master_rows, max_chunk_rows: 5 }); const dir = await mkdtemp(join(tmpdir(), 'master-graph-')); let graph; try {
    graph = await buildDiskMasterGraph(join(dir, 'scratch.sqlite'), (async function* () { yield* p.master_rows; })(), p.source_namespace, 5);
    const chunks = [];
    for await (const rows of diskMasterChunks(graph))
        chunks.push(rows);
    assert.deepEqual(chunks, ref.chunks.map(c => c.rows));
}
finally {
    graph?.db.close();
    await rm(dir, { recursive: true, force: true });
} });
test('UTF-16 ordering and missing dependency agree with original scheduler', async () => { const pkg = createSyntheticPackage(), bytes = Buffer.from(JSON.stringify(pkg.manifest, null, 2) + '\n'), admin = { staff_id: stableImportId('SYNTHETIC_V2_COMPAT', 'staff'), account_id: stableImportId('SYNTHETIC_V2_COMPAT', 'account'), login_name: 'synthetic-v1-compat', staff_name: 'SYNTHETIC V1 compatibility ADMIN' }, p = buildUnifiedImportPlanV2({ pkg, manifestBytes: bytes, expectedManifestSha256: sha256(bytes), allowSynthetic: true, initialization_identity: admin, max_master_chunk_rows: 5 }), rows = structuredClone(p.master_rows); let j = 0; for (const r of rows.filter(x => x.table === 'barcode_scheme').slice(0, 2)) {
    r.record.source_key = ['\u{10000}', '\ue000'][j++];
    r.identity.canonical_source_key = r.record.source_key;
    r.source_record_id = stableImportId('standard-import-record-v1', p.source_namespace, r.table.toUpperCase(), r.record.source_key);
} const ref = planMasterChunksV2({ format_version: MASTER_CHUNK_PLAN_V2, source_namespace: p.source_namespace, package_manifest_sha256: p.manifest_sha256, execution_plan_sha256: p.plan_sha256, baseline_batch_id: p.baseline_batch_id, master_rows: rows, max_chunk_rows: 5 }); const dir = await mkdtemp(join(tmpdir(), 'master-unicode-')); let g; try {
    g = await buildDiskMasterGraph(join(dir, 'a.sqlite'), (async function* () { yield* rows; })(), p.source_namespace, 5);
    const got = [];
    for await (const x of diskMasterChunks(g))
        got.push(x);
    assert.deepEqual(got, ref.chunks.map(c => c.rows));
    g.db.close();
    g = null;
    const missing = rows.filter(r => r.table !== 'size_group_member');
    await assert.rejects(buildDiskMasterGraph(join(dir, 'b.sqlite'), (async function* () { yield* missing; })(), p.source_namespace, 5), /MASTER_V2_SKU_MEMBERSHIP_MISSING/);
}
finally {
    g?.db.close();
    await rm(dir, { recursive: true, force: true });
} });
test('oversized legacy master chunk fails before materializing more than 7MiB', async () => { const pkg = createSyntheticPackage(), bytes = Buffer.from(JSON.stringify(pkg.manifest, null, 2) + '\n'), admin = { staff_id: stableImportId('SYNTHETIC_V2_COMPAT', 'staff'), account_id: stableImportId('SYNTHETIC_V2_COMPAT', 'account'), login_name: 'synthetic-v1-compat', staff_name: 'SYNTHETIC V1 compatibility ADMIN' }, p = buildUnifiedImportPlanV2({ pkg, manifestBytes: bytes, expectedManifestSha256: sha256(bytes), allowSynthetic: true, initialization_identity: admin }), base = p.master_rows.find(r => r.table === 'color'), rows = []; for (let i = 0; i < 10; i++) {
    const x = structuredClone(base), target = stableImportId('wide-color', String(i));
    x.record.source_key = 'wide:' + i;
    x.record.fields.id = target;
    x.record.fields.name = 'x'.repeat(900000);
    x.record.fields.code = String(100 + i);
    x.identity.canonical_source_key = x.record.source_key;
    x.identity.target_id = target;
    x.source_record_id = stableImportId('standard-import-record-v1', p.source_namespace, 'COLOR', x.record.source_key);
    rows.push(x);
} const dir = await mkdtemp(join(tmpdir(), 'master-wide-')); let g; try {
    g = await buildDiskMasterGraph(join(dir, 'wide.sqlite'), (async function* () { yield* rows; })(), p.source_namespace, 500);
    await assert.rejects(async () => { for await (const chunk of diskMasterChunks(g))
        void chunk; }, /STREAM_MASTER_CHUNK_TOO_LARGE/);
    assert.equal(await streamTypedHash({ chunks: typedHashArray(diskMasterChunkTokens(g)) }), requestHash({ chunks: [rows] }));
    const packed = [];
    for await (const chunk of diskMasterChunks(g, 'coalesced'))
        packed.push(chunk);
    assert.ok(packed.length > 1);
    assert.equal(packed.flat().length, 10);
    assert.ok(packed.every(chunk => Buffer.byteLength(JSON.stringify(chunk)) < 7 * 1024 * 1024));
}
finally {
    g?.db.close();
    await rm(dir, { recursive: true, force: true });
} });
test('many short aliases remain bounded in disk scheduler under 128MiB heap', async () => { const pkg = createSyntheticPackage(), bytes = Buffer.from(JSON.stringify(pkg.manifest, null, 2) + '\n'), admin = { staff_id: stableImportId('SYNTHETIC_V2_COMPAT', 'staff'), account_id: stableImportId('SYNTHETIC_V2_COMPAT', 'account'), login_name: 'synthetic-v1-compat', staff_name: 'SYNTHETIC V1 compatibility ADMIN' }, p = buildUnifiedImportPlanV2({ pkg, manifestBytes: bytes, expectedManifestSha256: sha256(bytes), allowSynthetic: true, initialization_identity: admin }), base = p.master_rows.find(r => r.table === 'color'), dir = await mkdtemp(join(tmpdir(), 'master-aliases-')); let g; try {
    async function* rows() { for (let i = 0; i < 10; i++) {
        const x = structuredClone(base), target = stableImportId('aliases-color', String(i));
        x.record.source_key = 'alias-wide:' + i;
        x.record.fields.id = target;
        x.identity.canonical_source_key = x.record.source_key;
        x.identity.target_id = target;
        x.identity.aliases = Array.from({ length: 30000 }, (_, j) => `a${i}_${j}`);
        x.source_record_id = stableImportId('standard-import-record-v1', p.source_namespace, 'COLOR', x.record.source_key);
        yield x;
    } }
    g = await buildDiskMasterGraph(join(dir, 'a.sqlite'), rows(), p.source_namespace, 500);
    let count = 0;
    for await (const chunk of diskMasterChunks(g, 'coalesced'))
        count += chunk.length;
    assert.equal(count, 10);
}
finally {
    g?.db.close();
    await rm(dir, { recursive: true, force: true });
} });
test('coalesced byte boundary never splits hall/default warehouse component', async () => { const pkg = createSyntheticPackage(), bytes = Buffer.from(JSON.stringify(pkg.manifest, null, 2) + '\n'), admin = { staff_id: stableImportId('SYNTHETIC_V2_COMPAT', 'staff'), account_id: stableImportId('SYNTHETIC_V2_COMPAT', 'account'), login_name: 'synthetic-v1-compat', staff_name: 'SYNTHETIC V1 compatibility ADMIN' }, p = buildUnifiedImportPlanV2({ pkg, manifestBytes: bytes, expectedManifestSha256: sha256(bytes), allowSynthetic: true, initialization_identity: admin }), hall = structuredClone(p.master_rows.find(r => r.table === 'hall')), warehouse = structuredClone(p.master_rows.find(r => r.table === 'warehouse' && r.record.fields.id === hall.record.fields.default_sales_warehouse_id)), customer = structuredClone(p.master_rows.find(r => r.table === 'customer')), base = p.master_rows.find(r => r.table === 'color'), rows = [customer, hall, warehouse]; hall.record.fields.name = 'h'.repeat(50000); warehouse.record.fields.name = 'w'.repeat(50000); for (let i = 0; i < 7; i++) {
    const x = structuredClone(base), id = stableImportId('boundary-color', String(i));
    x.record.source_key = 'boundary:' + i;
    x.record.fields.id = id;
    x.record.fields.code = String(100 + i);
    x.record.fields.name = 'x'.repeat(890000);
    x.identity.canonical_source_key = x.record.source_key;
    x.identity.target_id = id;
    x.source_record_id = stableImportId('standard-import-record-v1', p.source_namespace, 'COLOR', x.record.source_key);
    rows.push(x);
} const dir = await mkdtemp(join(tmpdir(), 'master-pair-')); let g; try {
    g = await buildDiskMasterGraph(join(dir, 'a.sqlite'), (async function* () { yield* rows; })(), p.source_namespace, 500);
    const chunks = [];
    for await (const c of diskMasterChunks(g, 'coalesced'))
        chunks.push(c);
    const h = chunks.findIndex(c => c.some(r => r.table === 'hall')), w = chunks.findIndex(c => c.some(r => r.table === 'warehouse'));
    assert.equal(h, w);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every(c => Buffer.byteLength(JSON.stringify(c)) < 7 * 1024 * 1024));
}
finally {
    g?.db.close();
    await rm(dir, { recursive: true, force: true });
} });
