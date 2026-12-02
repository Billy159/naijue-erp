import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const sha = s => createHash('sha256').update(s).digest('hex');
const path = 'adapters/postgres/patches/0027_explicit_zero_evidence_successor.sql';
const spec = s => JSON.parse(s.split('$explicit_zero_changes$')[1]);
async function priorBody() { const kernel = await readFile('adapters/postgres/patches/0027_standard_import_whole_package_v2.sql', 'utf8'); let body = kernel.match(/CREATE OR REPLACE FUNCTION naijue_erp\.standard_whole_package_command_v2[\s\S]*?AS \$\$([\s\S]*?)\$\$;/)[1]; for (const file of ['0027_historical_sales_source_profile_successor.sql', '0027_zero_amount_archive_successor.sql', '0027_historical_staff_null_hall_successor.sql']) {
    const s = await readFile('adapters/postgres/patches/' + file, 'utf8'), p = JSON.parse(s.split('$source_profile_changes$')[1]);
    assert.equal(sha(body), p.predecessor_sha256);
    for (const x of p.replacements) {
        assert.equal(body.split(x.before).length, 2);
        body = body.replace(x.before, () => x.after);
    }
    assert.equal(sha(body), p.successor_sha256);
} return body; }
test('exact historical reception predecessor transforms without changing unrelated command logic', async () => { const source = await readFile(path, 'utf8'), p = spec(source); let body = await priorBody(); assert.equal(sha(body), p.predecessor_sha256); for (const x of p.replacements) {
    assert.equal(body.split(x.before).length, 2);
    body = body.replace(x.before, () => x.after);
} assert.equal(sha(body), p.successor_sha256); assert.match(source, /before_meta IS DISTINCT FROM after_meta/); assert.doesNotMatch(source, /GRANT |REVOKE |CREATE TABLE|DISABLE TRIGGER/); });
test('SQL evidence binds exact descriptor, leaf ordinal/raw line, bounded Merkle root and odd sibling', async () => { const p = spec(await readFile(path, 'utf8')), s = p.replacements.map(x => x.after).join('\n'); for (const term of ['EXPLICIT_ZERO_APPROVAL_MERKLE_V1', 'EXPLICIT_ZERO_ABSENCE_V1', 'EXPLICIT_ZERO_APPROVAL_V1', 'EXPLICIT_ZERO_LEAF_V1', 'EXPLICIT_ZERO_NODE_V1', 'merkle_root_sha256', 'IS JSON OBJECT WITH UNIQUE KEYS', 'EXPLICIT_ZERO_ODD_SIBLING', 'EXPLICIT_ZERO_MEMBERSHIP_INVALID', 'EXPLICIT_ZERO_DESCRIPTOR_REQUIRED'])
    assert.ok(s.includes(term), term); assert.match(s, /zero_width<=1/); assert.match(s, /jsonb_array_length\(zero_evidence->'merkle_proof'\)>18/); assert.match(s, /250000/); assert.match(s, /zero_index:=zero_index\/2;zero_width:=\(zero_width\+1\)\/2/); });
test('explicit zero audit keeps membership and publication requires every approved row once', async () => { const p = spec(await readFile(path, 'utf8')), s = p.replacements.map(x => x.after).join('\n'); assert.match(s, /parsed:=parsed\|\|jsonb_build_object\('explicit_zero_evidence'/); assert.match(s, /item:=item\|\|jsonb_build_object\('explicit_zero_evidence'/); assert.match(s, /count\(DISTINCT.*approval_row/); assert.match(s, /EXPLICIT_ZERO_APPROVAL_NOT_EXACTLY_CONSUMED/); assert.match(s, /fields->>'quantity' IS DISTINCT FROM '0'/); assert.match(s, /entry->'source_refs' IS DISTINCT FROM jsonb_build_array/); });
test('offline installation binds exact successor and retains all predecessor permission statements', async () => { const { renderWholeExplicitZeroCandidate } = await import('../scripts/release/unified-install/whole-explicit-zero-integration-candidate.mjs'); const { renderWholeHistoricalReceptionCandidate } = await import('../scripts/release/unified-install/whole-sales-integration-candidate.mjs'); const prior = await renderWholeHistoricalReceptionCandidate(process.cwd()), next = await renderWholeExplicitZeroCandidate(process.cwd()), p = spec(await readFile(path, 'utf8')); assert.equal(next.accessSql.replace(p.successor_sha256, p.predecessor_sha256), prior.accessSql); assert.equal((next.sql.match(/^BEGIN;$/gm) || []).length, 1); assert.equal((next.sql.match(/^COMMIT;$/gm) || []).length, 1); assert.equal(next.manifest.engineExecuted, false); assert.equal(next.manifest.runtimeCatalogAdmitted, false); assert.equal(next.manifest.explicitZeroEvidence.newDatabaseRoutines, 0); assert.deepEqual(next.manifest.permissions, prior.manifest.permissions); assert.ok(next.sql.indexOf('EXPLICIT_ZERO_PREDECESSOR_DIFFERS') < next.sql.lastIndexOf('WHOLE_INSTALL_SOURCE_DIFFERS')); });
test('formal sales source spec binds zero successor SQL and trusted approval implementation', async () => { const { loadWholeSalesSpecV1 } = await import('../scripts/release/unified-install/whole-sales-catalog-v1.mjs'); const { renderWholeExplicitZeroCandidate } = await import('../scripts/release/unified-install/whole-explicit-zero-integration-candidate.mjs'); const formal = await loadWholeSalesSpecV1(process.cwd()), candidate = await renderWholeExplicitZeroCandidate(process.cwd()), p = spec(await readFile(path, 'utf8')); assert.equal(formal.combined_sql_sha256, candidate.manifest.sqlSha256); assert.equal(formal.pins.find(p => p.signature === 'naijue_erp.standard_whole_package_command_v2(jsonb,text,text,uuid,integer)').sha256, p.successor_sha256); for (const file of [path, 'scripts/release/unified-install/whole-explicit-zero-integration-candidate.mjs', 'packages/application/src/unified-explicit-zero-approval.ts', 'tools/unified-import/explicit-zero-cli-input.mjs', 'tools/unified-import/stream-preflight-cli.mjs', 'tools/unified-import/stream-binding.mjs', 'tools/unified-import/whole-host-session.mjs', 'tools/unified-import/whole-package-host.mjs', 'tools/unified-import/whole-package-sql-kernel.ts', 'tools/unified-import/stream-plan.mjs', 'tools/unified-import/stream-program.mjs', 'tools/unified-import/execution-plan.ts', 'packages/application/src/unified-import-execution.ts', 'packages/application/src/unified-import-execution-v2.ts', 'packages/application/src/unified-import-whole-package-profile.ts', 'packages/application/src/unified-import-contract.ts'])
    assert.equal(formal.installation_sources.find(p => p.path === file)?.sha256, sha(await readFile(file))); });
test('shared three-leaf UTF-8 vector agrees with the SQL text-domain algorithm (offline model only)', async () => { const fixture = JSON.parse(await readFile('tests/fixtures/explicit-zero-merkle-three.json', 'utf8')); assert.equal(fixture.descriptor.merkle_root_sha256, 'c5a6735fdb5b94a25cda258278ac4bb0b5513368ada4d4555b182b6a31a1a42f'); const lines = fixture.rows.map(r => r.explicit_zero_evidence.approval_line); assert.equal(sha(lines.join('\n') + '\n'), fixture.descriptor.sha256); function verify(e) { let i = e.approval_row - 1, w = fixture.descriptor.record_count, h = sha('EXPLICIT_ZERO_LEAF_V1\n' + e.approval_row + '\n' + e.approval_line); for (const sibling of e.merkle_proof) {
    if (w <= 1 || i % 2 === 0 && i + 1 >= w && sibling !== h)
        return false;
    h = sha('EXPLICIT_ZERO_NODE_V1\n' + (i % 2 ? sibling : h) + '\n' + (i % 2 ? h : sibling));
    i = Math.floor(i / 2);
    w = Math.ceil(w / 2);
} return w === 1 && h === fixture.descriptor.merkle_root_sha256; } for (const r of fixture.rows) {
    const e = r.explicit_zero_evidence;
    assert.equal(verify(e), true);
    assert.equal(verify({ ...e, approval_line: e.approval_line + ' ' }), false);
    assert.equal(verify({ ...e, merkle_proof: e.merkle_proof.slice(1) }), false);
    assert.equal(verify({ ...e, merkle_proof: [...e.merkle_proof, 'a'.repeat(64)] }), false);
} const last = fixture.rows[2].explicit_zero_evidence; assert.equal(verify({ ...last, merkle_proof: ['a'.repeat(64), ...last.merkle_proof.slice(1)] }), false); });
