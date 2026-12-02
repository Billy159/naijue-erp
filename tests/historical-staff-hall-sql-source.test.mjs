import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const root = new URL('../adapters/postgres/patches/', import.meta.url), read = name => readFileSync(new URL(name, root), 'utf8'), hash = s => createHash('sha256').update(s).digest('hex');
function apply(body, sql) { const spec = JSON.parse(sql.split('$source_profile_changes$')[1]); assert.equal(hash(body), spec.predecessor_sha256); for (const c of spec.replacements) {
    assert.equal(body.split(c.before).length, 2);
    body = body.replace(c.before, () => c.after);
} assert.equal(hash(body), spec.successor_sha256); return body; }
function predecessor() { let body = read('0027_standard_import_whole_package_v2.sql').match(/CREATE OR REPLACE FUNCTION naijue_erp.standard_whole_package_command_v2\([\s\S]*?AS \$\$([\s\S]*?)\$\$;/)[1]; for (const file of ['0027_historical_sales_source_profile_successor.sql', '0027_zero_amount_archive_successor.sql'])
    body = apply(body, read(file)); return body; }
test('exact successor adds independently pinned INIT approval and STAFF SQL guard to unchanged predecessor', () => { const old = predecessor(); assert.equal(old.includes('STAFF_HALL_APPROVAL_HASH'), false); assert.equal(old.includes("RAISE EXCEPTION 'STAFF_HALL_REQUIRED'"), false); const body = apply(old, read('0027_historical_staff_null_hall_successor.sql')); for (const expected of ["standard_import_identity(NULL,'INITIALIZER')", "cfg:=initial_request->'payload'", "STAFF_HALL_APPROVAL_HASH", "STAFF_HALL_APPROVAL_DUPLICATE", "fields->>'employment_status' IS DISTINCT FROM '离职'", "approved->>'source_key'=entry->>'source_key'", "approved->>'target_id'=entry->>'target_id'", "(approved->'source_refs') @> (entry->'source_refs')", "FROM naijue_erp.user_account WHERE staff_id="])
    assert.ok(body.includes(expected), expected); assert.equal(body.includes('FROM naijue_erp.auth_account'), false); });
test('patch keeps metadata/ACL/owner unchanged and rejects wrong predecessor', () => { const sql = read('0027_historical_staff_null_hall_successor.sql'); assert.ok(sql.includes('before_meta IS DISTINCT FROM after_meta')); assert.ok(sql.includes('STAFF_HALL_PREDECESSOR_DIFFERS')); assert.equal(/CREATE TABLE|ALTER TABLE|CREATE ROLE|GRANT EXECUTE/.test(sql), false); assert.throws(() => apply(predecessor() + '\n', sql)); });
test('SQL approval locator requires JSON number, int32 and duplicate-free references', () => { const body = apply(predecessor(), read('0027_historical_staff_null_hall_successor.sql')); for (const expected of ["jsonb_typeof(ref->'row') IS DISTINCT FROM 'number'", "(ref->>'row')::numeric>2147483647", "count(DISTINCT ref)", "STAFF_HALL_APPROVAL_DUPLICATE_REF"])
    assert.ok(body.includes(expected), expected); });
test('SQL rejects duplicate keys before casting approval JSON to jsonb', () => { const body = apply(predecessor(), read('0027_historical_staff_null_hall_successor.sql')); assert.ok(body.includes("(expected->>'utf8' IS JSON OBJECT WITH UNIQUE KEYS) IS DISTINCT FROM true")); });
test('STAFF source-ref containment groups JSON extraction before boolean containment', () => { const body = apply(predecessor(), read('0027_historical_staff_null_hall_successor.sql')); assert.ok(body.includes("(approved->'source_refs') @> (entry->'source_refs') AND (entry->'source_refs') @> (approved->'source_refs')")); });
