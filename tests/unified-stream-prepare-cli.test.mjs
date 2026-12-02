import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeSyntheticPackage } from './fixtures/unified-import/synthetic-package.ts';
import { sha256 } from '../packages/application/src/unified-import-contract.ts';
import { stableImportId } from '../packages/application/src/inventory-cutoff-import.ts';
import { runStreamPrepare } from '../tools/unified-import/stream-prepare-cli.mjs';
test('offline CLI builds complete bounded requests and does not claim DB admission', async () => { const d = await mkdtemp(join(tmpdir(), 'prepare-cli-')); try {
    const pkg = join(d, 'pkg'), report = join(d, 'report'), target = join(d, 'target.json'), admin = join(d, 'admin.json');
    await writeSyntheticPackage(pkg);
    await writeFile(target, JSON.stringify({ protocol: 'STANDARD_IMPORT_SQL_V1', system_identifier: '123456789', database_oid: '42', database_name: 'synthetic_offline_v2', catalog_sha256: 'a'.repeat(64) }));
    await writeFile(admin, JSON.stringify({ staff_id: stableImportId('SYNTHETIC_V2_COMPAT', 'staff'), account_id: stableImportId('SYNTHETIC_V2_COMPAT', 'account'), login_name: 'synthetic-v1-compat', staff_name: 'SYNTHETIC V1 compatibility ADMIN' }));
    const args = ['--package', pkg, '--report', report, '--target', target, '--admin', admin, '--manifest-sha256', sha256(await readFile(join(pkg, 'manifest.json'))), '--allow-synthetic', '--coalesce'], out = await runStreamPrepare(args);
    assert.equal(out.state, 'OFFLINE_PREPARED');
    for (const key of ['inputs', 'preflight', 'plan_and_program', 'source_binding_nested_in_plan', 'master_cursor_ms', 'baseline_cursor_ms', 'document_cursor_ms', 'other_iteration', 'total'])
        assert.ok(Number.isFinite(out.timings_ms[key]) && out.timings_ms[key] >= 0);
    assert.ok(out.timings_ms.total >= out.timings_ms.preflight);
    assert.ok(out.peak_rss_bytes > 0);
    assert.equal(out.execution_ready, false);
    assert.equal(out.business_database_writes, false);
    assert.equal(out.totals.sales_quantity, '16');
    assert.equal(out.totals.sales_line_amount_cents, '1600');
    assert.equal(out.totals.transfer_quantity, '2');
    assert.equal(out.totals.inventory_quantity, '100');
    assert.equal(out.totals.settlement_amount_cents, '1600');
    assert.equal(out.requests, out.step_requests + 1);
    assert.equal(out.initialization_requests, 1);
    assert.equal(out.request_methods.initialize, 1);
    assert.ok(out.requests > 0);
    assert.ok(out.request_rows > 0);
    assert.equal(typeof out.plan_sha256, 'string');
    await assert.rejects(runStreamPrepare([...args, '--coalesce']), /OPTION_DUPLICATE/);
    await appendFile(join(pkg, 'product.jsonl'), 'not-json\n');
    const badArgs = args.map(x => x === report ? join(d, 'bad-report') : x), bad = await runStreamPrepare(badArgs);
    assert.equal(bad.state, 'PREFLIGHT_REJECTED');
    assert.ok(bad.issue_count > 0);
    const issues = await readFile(bad.issues_file, 'utf8');
    assert.match(issues, /product.jsonl/);
}
finally {
    await rm(d, { recursive: true, force: true });
} });
