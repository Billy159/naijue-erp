/** Regression source contracts only. Parent owns actual PostgreSQL execution. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const original = readFileSync(new URL('../adapters/postgres/patches/0027_standard_import_initialization.sql', import.meta.url), 'utf8');
const path = new URL('../adapters/postgres/patches/0027_standard_import_initialization_precedence_successor.sql', import.meta.url);
const successor = () => readFileSync(path, 'utf8');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const body = (s: string) => { const m = s.match(/CREATE(?: OR REPLACE)? FUNCTION naijue_erp\.standard_import_command\(request jsonb,private_parameter text,command_phase text\)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/); assert.ok(m); assert.ok(m[1] !== undefined); return m[1]; };
test('installed42 remains byte-for-byte immutable', () => assert.equal(hash(original), '680fdac8120d35122f8414924ed40fb175c1533a7cfd6b656077cec7242332f1'));
test('source43 corrects exactly the reproduced operator-precedence expression', () => { const old = body(original), next = body(successor()); assert.equal(old.split("payload->'admin'-ARRAY").length, 2); assert.equal(next, old.replace("payload->'admin'-ARRAY", "(payload->'admin') - ARRAY")); assert.doesNotMatch(next, /->'[^']+'-ARRAY/); });
test('successor pins both actual predecessor and replacement bodies', () => { const s = successor(); assert.ok(s.includes(hash(body(original)))); assert.ok(s.includes(hash(body(s)))); assert.match(s, /pg_proc/); assert.match(s, /prosecdef/); assert.match(s, /proowner/); assert.match(s, /proconfig/); assert.match(s, /has_function_privilege/); });
test('one private routine replacement; no extra schema, access, table, or migration-version mutations', () => { const s = successor(); assert.equal((s.match(/CREATE OR REPLACE FUNCTION /g) ?? []).length, 1); const outside = s.replace(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$\$[\s\S]*?\$\$;/, ''); assert.doesNotMatch(outside, /\b(?:ALTER|DROP|TRUNCATE|GRANT|REVOKE|INSERT|UPDATE|DELETE)\b/i); assert.match(s, /LANGUAGE plpgsql SECURITY DEFINER/); assert.match(s, /SET search_path=pg_catalog,naijue_erp SET TimeZone='UTC'/); assert.match(s, /^BEGIN;/m); assert.match(s, /COMMIT;\s*$/); });
test('source43 requires exact known empty post-failure state and leaves count/version unchanged', () => { const s = successor(); assert.match(s, /STANDARD43_EXPECTED_EMPTY_FAILED_INITIALIZATION_TARGET/); assert.match(s, /generate_series\(1,27\)/); assert.match(s, /<>168/); assert.match(s, /STANDARD43_PREDECESSOR_BODY_DIFFERS/); assert.match(s, /STANDARD43_REPLACEMENT_BODY_DIFFERS/); });
