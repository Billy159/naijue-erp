/** Narrow source45 regression model/source contracts; no PostgreSQL connection. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const original = readFileSync(new URL('../adapters/postgres/migrations/0027_unified_business_documents.sql', import.meta.url), 'utf8');
const next = () => readFileSync(new URL('../adapters/postgres/patches/0027_standard_import_settlement_identity_successor.sql', import.meta.url), 'utf8');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
function body(s: string) { const m = s.match(/CREATE(?: OR REPLACE)? FUNCTION naijue_erp\.guard_retained_settlement_identity\(\)[\s\S]*?AS \$\$([\s\S]*?)\$\$;/); assert.ok(m); assert.ok(m[1] !== undefined); return m[1]; }
function denied(records: readonly {
    currentTransaction: boolean;
}[], exactStandardIntent: boolean, sameOwnerNative: boolean) { return !sameOwnerNative && records.some(r => !r.currentTransaction || !exactStandardIntent); }
test('fresh exact standard source intent is not a recycled retired identity', () => assert.equal(denied([{ currentTransaction: true }], true, false), false));
test('older source identities remain retired despite new matching intent', () => { assert.equal(denied([{ currentTransaction: false }], true, false), true); assert.equal(denied([{ currentTransaction: false }, { currentTransaction: true }], true, false), true); });
test('wrong intent/runtime insertion remains denied, retained same-owner UPSERT stays allowed', () => { assert.equal(denied([{ currentTransaction: true }], false, false), true); assert.equal(denied([{ currentTransaction: false }], false, true), false); });
test('source45 narrows only the current-transaction prepared source-record predicate', () => { const b = body(next()); assert.match(b, /retained_record\.xmin::text::bigint IS DISTINCT FROM mod\(pg_current_xact_id\(\)::text::numeric,4294967296\)::bigint/); assert.match(b, /standard_import_row_intent\('SALES_SETTLEMENT',to_jsonb\(NEW\)\) IS DISTINCT FROM true/); assert.match(b, /status IN \('ACCEPTED','IMPORTED'\)/); assert.match(b, /id=NEW\.sales_id FOR UPDATE/); assert.match(b, /WHERE id=NEW\.id AND sales_id=NEW\.sales_id/); assert.match(b, /retired source settlement identity cannot be recycled/); assert.ok(next().includes(sha(body(original)))); assert.ok(next().includes(sha(b))); });
test('one guarded routine successor, no identity/schema/access/data reset or blanket migration bypass', () => { const s = next(); assert.equal((s.match(/CREATE OR REPLACE FUNCTION /g) ?? []).length, 1); const outside = s.replace(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$\$[\s\S]*?\$\$;/, ''); assert.doesNotMatch(outside, /\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/i); assert.doesNotMatch(body(s), /action\s*=\s*'MIGRATE_DOCUMENT'|DISABLE TRIGGER|session_replication_role/); assert.match(s, /STANDARD45_NONBODY_METADATA_CHANGED/); assert.match(s, /COMMIT;\s*$/); });
