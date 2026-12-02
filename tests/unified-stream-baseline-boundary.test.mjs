import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { streamBaselineRequests } from '../tools/unified-import/stream-baseline-requests.mjs';
import { coalescedPlanHash } from '../tools/unified-import/stream-document-requests.mjs';
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
test('legacy wide inventory chunk rejects; versioned plan may split with unchanged rows', async () => { const d = await mkdtemp(join(tmpdir(), 'baseline-wide-')); try {
    const path = join(d, 'index.sqlite'), db = new DatabaseSync(path);
    db.exec('CREATE TABLE facts(entity TEXT,id TEXT,source_key TEXT,file TEXT,line INTEGER,fields TEXT,source_refs TEXT)');
    const insert = db.prepare('INSERT INTO facts VALUES(?,?,?,?,?,?,?)');
    for (let n = 0; n < 10; n++)
        insert.run('inventory_baseline', null, 'k' + n, 'inventory_baseline.jsonl', n, JSON.stringify({ warehouse_id: id(1), sku_id: id(n + 10), quantity: n ? '1' : '0', note: '测'.repeat(300000) }), '[]');
    db.close();
    const bytes = await readFile(path), summary = { state: 'STREAM_PREFLIGHT_COMPLETE', checks_passed: true, complete_package_validation: true, package_stage: 'READY', index_schema_version: 'UNIFIED_STREAM_FACTS_V3', index_sha256: createHash('sha256').update(bytes).digest('hex'), index_bytes: bytes.length, manifest_sha256: 'a'.repeat(64), source_namespace: 'synthetic' }, base = 'b'.repeat(64), binding = { baselineBatchId: id(100), planSha256: base, manifestSha256: summary.manifest_sha256, namespace: 'synthetic', cutoffAt: '2026-11-02T04:00:00Z', expectedSequence: 0, expectedCount: 10 };
    await assert.rejects(async () => { for await (const x of streamBaselineRequests(path, summary, binding))
        void x; }, /STREAM_BASELINE_LEGACY_CHUNK_TOO_LARGE/);
    await assert.rejects(async () => { for await (const x of streamBaselineRequests(path, summary, { ...binding, byteSplit: true }))
        void x; }, /STREAM_BASELINE_PLAN_UNBOUND/);
    const requests = [];
    for await (const x of streamBaselineRequests(path, summary, { ...binding, basePlanSha256: base, planSha256: coalescedPlanHash(base), byteSplit: true }))
        requests.push(x);
    assert.equal(requests.length, 2);
    assert.equal(requests.flatMap(x => x.request.payload.rows).length, 10);
    assert.equal(requests[0].request.payload.rows[0].ledger_entry_id, null);
    assert.ok(requests.every(x => Buffer.byteLength(JSON.stringify(x.request)) <= 8 * 1024 * 1024));
}
finally {
    await rm(d, { recursive: true, force: true });
} });
