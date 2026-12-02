import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readExplicitZeroApproval, iterateExplicitZeroRecords, explicitZeroApprovalDescriptor, explicitZeroApproved } from '../packages/application/src/unified-explicit-zero-approval.ts';
test('105433 approved keys retain bounded INIT and bounded per-row proofs without inventing inventory locators', () => { const n = 105433, ns = 'synthetic-zero-scale', source = 'a'.repeat(64), cutoff = '2026-11-02T12:00:00+08:00', warehouse = '10000000-0000-0000-0000-000000000001', skus = new Set(); const lines = []; for (let i = 1; i <= n; i++) {
    const sku = `20000000-0000-0000-0000-${String(i).padStart(12, '0')}`;
    skus.add(sku);
    lines.push(JSON.stringify({ format_version: 'EXPLICIT_ZERO_APPROVAL_V1', source_namespace: ns, inventory_file_sha256: source, cutoff_at: cutoff, source_key: `zero:${i}`, warehouse_id: warehouse, sku_id: sku, quantity: '0', decision: 'CONFIRMED_ABSENT_IS_ZERO' }));
} const bytes = Buffer.from(lines.join('\n') + '\n'); lines.length = 0; const sha = createHash('sha256').update(bytes).digest('hex'), a = readExplicitZeroApproval({ bytes, trustedSha256: sha, sourceNamespace: ns, inventoryFileSha256: source, cutoffAt: cutoff }); const d = explicitZeroApprovalDescriptor(a); assert.equal(d.record_count, n); assert.ok(Buffer.byteLength(JSON.stringify(d)) < 1024); let count = 0, max = 0; for (const row of iterateExplicitZeroRecords(a, new Set([warehouse]), skus, new Set())) {
    count++;
    max = Math.max(max, Buffer.byteLength(JSON.stringify(row)));
    assert.equal(row.explicit_zero_evidence.merkle_proof.length, 17);
    if (count === 1 || count === n) {
        assert.equal(explicitZeroApproved(a, ns, source, cutoff, row), true);
        assert.equal(row.source_refs[0].row, count);
        assert.notEqual(row.source_refs[0].file_sha256, source);
    }
} assert.equal(count, n); assert.ok(max < 4096); console.log(JSON.stringify({ scope: 'SYNTHETIC_APPROVAL_COMPILER_ONLY', rows: n, approval_bytes: bytes.length, descriptor_bytes: Buffer.byteLength(JSON.stringify(d)), max_record_bytes: max, proof_depth: 17, peak_rss_kib: process.resourceUsage().maxRSS })); });
