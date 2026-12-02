/** Narrow source46 regression/source contracts only; no PostgreSQL connection. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const priorCommand = readFileSync(new URL('../adapters/postgres/patches/0027_standard_import_initialization_precedence_successor.sql', import.meta.url), 'utf8');
const priorVerify = readFileSync(new URL('../adapters/postgres/patches/0027_standard_import_initialization.sql', import.meta.url), 'utf8');
const next = () => readFileSync(new URL('../adapters/postgres/patches/0027_standard_import_publish_verify_disambiguation_successor.sql', import.meta.url), 'utf8');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
function body(s: string, name: string) { const m = s.match(new RegExp('CREATE(?: OR REPLACE)? FUNCTION naijue_erp\\.' + name + '\\([^]*?AS \\$\\$([^]*?)\\$\\$;')); assert.ok(m); assert.ok(m[1] !== undefined); return m[1]; }
test('final publication qualifies every baseline column without changing predicates', () => { const old = body(priorCommand, 'standard_import_command'), actual = body(next(), 'standard_import_command'); const before = "SELECT 1 FROM naijue_erp.import_batch WHERE id=baseline.id AND status='IMPORTED' AND mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1'\n     AND source_hash=b.source_hash AND source_name=b.source_name AND cutoff_at=b.cutoff_at"; const after = "SELECT 1 FROM naijue_erp.import_batch sealed_baseline WHERE sealed_baseline.id=baseline.id AND sealed_baseline.status='IMPORTED' AND sealed_baseline.mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1'\n     AND sealed_baseline.source_hash=b.source_hash AND sealed_baseline.source_name=b.source_name AND sealed_baseline.cutoff_at=b.cutoff_at"; assert.equal(old.split(before).length, 2); assert.equal(actual, old.replace(before, after)); });
test('verifier disambiguates only the local publication status, not SQL status predicates', () => { const old = body(priorVerify, 'standard_import_verify'), actual = body(next(), 'standard_import_verify'); const expected = old.replace('DECLARE actor uuid; status jsonb;', 'DECLARE actor uuid; publication_status jsonb;').replace(/\bstatus:=/g, 'publication_status:=').replace(/\bstatus->/g, 'publication_status->'); assert.equal(actual, expected); assert.match(actual, /AND status='IMPORTED'/); assert.doesNotMatch(actual, /\bstatus jsonb|\bstatus:=|\bstatus->/); });
test('both exact predecessor/replacement bodies and metadata are guarded', () => { const s = next(); for (const [name, prior] of [['standard_import_command', priorCommand], ['standard_import_verify', priorVerify]]) {
    assert.ok(name !== undefined && prior !== undefined);
    assert.ok(s.includes(sha(body(prior, name))));
    assert.ok(s.includes(sha(body(s, name))));
} assert.match(s, /STANDARD46_NONBODY_METADATA_CHANGED/); assert.match(s, /STANDARD46_SOURCE45_LINEAGE_DIFFERS/); });
test('two replacements only; no grants, policy/schema/data rewrite or receipt reset', () => { const s = next(); assert.equal((s.match(/CREATE OR REPLACE FUNCTION /g) ?? []).length, 2); const outside = s.replace(/CREATE OR REPLACE FUNCTION[^]*?AS \$\$[^]*?\$\$;/g, ''); assert.doesNotMatch(outside, /\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/i); assert.match(s, /COMMIT;\s*$/); assert.match(s, /<>168/); });
