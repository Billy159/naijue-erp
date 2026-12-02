/** Narrow source47 dispatch/source contracts only; no PostgreSQL connection. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const prior = readFileSync(new URL('../adapters/postgres/patches/0026-history-revision-set-guards-successor.sql', import.meta.url), 'utf8');
const next = () => readFileSync(new URL('../adapters/postgres/patches/0027_unified_live_history_dispatch_successor.sql', import.meta.url), 'utf8');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
function body(s: string) { const m = s.match(/CREATE(?: OR REPLACE)? FUNCTION naijue_erp\.history_numeric_ledger_set_guard\(\)[\s\S]*?AS \$ledger\$([\s\S]*?)\$ledger\$;/); assert.ok(m); assert.ok(m[1] !== undefined); return m[1]; }
const requiresHistoricalValidation = (events: readonly string[]) => events.some(e => e === 'HISTORY_REVISION');
test('empty, baseline and actual LIVE-only statement sets have no historical dependency', () => { for (const events of [[], ['CUTOFF_BASELINE'], ['UNAPPROVE'], ['APPROVE', 'UNAPPROVE']])
    assert.equal(requiresHistoricalValidation(events), false); });
test('any historical or mixed statement set still runs complete historical validation', () => { for (const events of [['HISTORY_REVISION'], ['APPROVE', 'HISTORY_REVISION'], ['HISTORY_REVISION', 'UNAPPROVE', 'CUTOFF_BASELINE']])
    assert.equal(requiresHistoricalValidation(events), true); });
test('source47 inserts only exact transition-set dispatch before unchanged full validator', () => { const old = body(prior), actual = body(next()); const dispatch = " IF NOT EXISTS(SELECT 1 FROM history_new WHERE event_kind='HISTORY_REVISION') THEN RETURN NULL; END IF;\n"; assert.equal(old.split('BEGIN\n').length, 2); assert.equal(actual, old.replace('BEGIN\n', 'BEGIN\n' + dispatch)); assert.ok(actual.indexOf(dispatch) < actual.indexOf('WITH revisions AS MATERIALIZED')); assert.match(actual, /Historical ledger set differs from exact current revision effects/); });
test('one INVOKER body successor retains exact body/nonbody metadata pins; no privilege or schema bypass', () => { const s = next(); assert.equal((s.match(/CREATE OR REPLACE FUNCTION /g) ?? []).length, 1); assert.match(s, /SECURITY INVOKER/); assert.ok(s.includes(sha(body(prior)))); assert.ok(s.includes(sha(body(s)))); assert.match(s, /STANDARD47_NONBODY_METADATA_CHANGED/); const outside = s.replace(/CREATE OR REPLACE FUNCTION[\s\S]*?AS \$ledger\$[\s\S]*?\$ledger\$;/, ''); assert.doesNotMatch(outside, /\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/i); assert.doesNotMatch(s, /DISABLE TRIGGER|session_replication_role|SET ROLE/); assert.match(s, /COMMIT;\s*$/); });
