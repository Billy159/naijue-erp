/** Source44 regression contracts only; parent owns PostgreSQL execution. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const original = readFileSync(new URL('../adapters/postgres/patches/0027_standard_import_initialization.sql', import.meta.url), 'utf8');
const previous = readFileSync(new URL('../adapters/postgres/patches/0027_standard_import_initialization_precedence_successor.sql', import.meta.url), 'utf8');
const next = () => readFileSync(new URL('../adapters/postgres/patches/0027_standard_import_category_alias_successor.sql', import.meta.url), 'utf8');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
function routineBody(s: string): string { const m = s.match(/CREATE(?: OR REPLACE)? FUNCTION naijue_erp\.assert_standard_import_operation\(operation uuid\)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/); assert.ok(m); assert.ok(m[1] !== undefined); return m[1]; }
const oldFragment = 'UNION ALL SELECT c.id,c.parent_id,a.visited||c.id,c.id=ANY(a.visited) FROM ancestry a JOIN naijue_erp.product_category c ON c.id=a.parent_id WHERE NOT a.cycle';
const newFragment = 'UNION ALL SELECT c.id,c.parent_id,ancestor_row.visited||c.id,c.id=ANY(ancestor_row.visited) FROM ancestry ancestor_row JOIN naijue_erp.product_category c ON c.id=ancestor_row.parent_id WHERE NOT ancestor_row.cycle';
test('installed42/43 files remain immutable', () => { assert.equal(sha(original), '680fdac8120d35122f8414924ed40fb175c1533a7cfd6b656077cec7242332f1'); assert.equal(sha(previous), '92f7e48edef705ee5acc9cad06191e6470abe41e3b00ca18320731c476733ea4'); });
test('actual42703 regression renames only recursive SQL alias, not PL/pgSQL audit record', () => { const before = routineBody(original), after = routineBody(next()); assert.equal(before.split(oldFragment).length, 2); assert.equal(after, before.replace(oldFragment, newFragment)); assert.doesNotMatch(after, /FROM ancestry a JOIN/); assert.match(after, /a\.actor_account_id/); assert.match(after, /a\.after_values/); });
test('source44 guards both function bodies and source43 private-command lineage', () => { const s = next(); assert.ok(s.includes(sha(routineBody(original)))); assert.ok(s.includes(sha(routineBody(s)))); assert.ok(s.includes('b600d24b88b1a70f6a28b797da3406509a817fd847516681eda6e9711ea6d1d2')); assert.match(s, /prosecdef/); assert.match(s, /proconfig/); assert.match(s, /proowner/); assert.match(s, /has_function_privilege/); });
test('three alias-only routine replacements with no data/access/schema-shape or init/plan mutation', () => { const s = next(); assert.equal((s.match(/CREATE OR REPLACE FUNCTION /g) ?? []).length, 3); const outside = s.replace(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$\$[\s\S]*?\$\$;/g, ''); assert.doesNotMatch(outside, /\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/i); assert.match(s, /^BEGIN;/m); assert.match(s, /COMMIT;\s*$/); assert.match(s, /<>168/); assert.match(s, /generate_series\(1,27\)/); assert.doesNotMatch(outside, /standard_initialize_current_admin\s*\(/); });
function namedBody(s: string, name: string): string { const m = s.match(new RegExp('CREATE(?: OR REPLACE)? FUNCTION naijue_erp\\.' + name + '\\([\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;')); assert.ok(m); assert.ok(m[1] !== undefined); return m[1]; }
test('actual42702 receipt aliases are renamed without altering procedural receipt variables', () => { const s = next(); const cases = [['validate_baseline_source_commit', "FROM naijue_erp.operation_receipt r WHERE r.id=NEW.operation_id AND r.result_data->>'phase'='KEYS' AND r.completed_at=NEW.posted_at", "FROM naijue_erp.operation_receipt receipt_row WHERE receipt_row.id=NEW.operation_id AND receipt_row.result_data->>'phase'='KEYS' AND receipt_row.completed_at=NEW.posted_at"], ['assert_document_conversion_batch', "FROM naijue_erp.operation_receipt r JOIN naijue_erp.inventory_ledger l ON l.operation_id=r.id WHERE r.target_type='IMPORT' AND r.target_id=next_row.id", "FROM naijue_erp.operation_receipt receipt_row JOIN naijue_erp.inventory_ledger l ON l.operation_id=receipt_row.id WHERE receipt_row.target_type='IMPORT' AND receipt_row.target_id=next_row.id"]] as const; for (const [name, oldPart, newPart] of cases) {
    const before = namedBody(original, name), after = namedBody(s, name);
    assert.equal(before.split(oldPart).length, 2);
    assert.equal(after, before.replace(oldPart, newPart));
    assert.ok(s.includes(sha(before)));
    assert.ok(s.includes(sha(after)));
    assert.match(after, /r\.target_type/);
} });
