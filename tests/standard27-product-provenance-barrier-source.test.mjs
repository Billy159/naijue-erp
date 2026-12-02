import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = () => readFileSync(new URL('../adapters/postgres/patches/0027_standard_product_provenance_barrier_candidate.sql', import.meta.url), 'utf8');
const issuer = () => readFileSync(new URL('../adapters/postgres/src/standard27-product-capacity-issuer.ts', import.meta.url), 'utf8');
test('provenance barrier is unconditionally uninstallable and grants no authority', () => { const s = source(); const stop = s.indexOf("RAISE EXCEPTION 'STANDARD27_PRODUCT_PROVENANCE_BARRIER_NOT_ADMITTED'"), create = s.indexOf('CREATE FUNCTION'); assert.ok(stop >= 0, 'unconditional stop must exist'); assert.ok(create >= 0, 'candidate definition must exist'); assert.ok(stop < create, 'stop must precede definitions'); assert.match(s, /BEGIN;\s*DO \$closed\$\s*BEGIN\s*RAISE EXCEPTION 'STANDARD27_PRODUCT_PROVENANCE_BARRIER_NOT_ADMITTED';\s*END\s*\$closed\$;/); assert.doesNotMatch(s, /SECURITY DEFINER|\bGRANT\b/); assert.match(s, /REVOKE ALL ON FUNCTION[\s\S]*FROM PUBLIC/); assert.match(issuer(), /CLOSURE_ADMITTED: boolean = false/); });
test('batch and source changes include both row mutation and truncate coverage', () => { const s = source(); for (const relation of ['import_batch', 'import_record', 'audit_change', 'operation_receipt']) {
    assert.match(s, new RegExp('BEFORE INSERT OR UPDATE OR DELETE ON naijue_erp\\.' + relation));
    assert.match(s, new RegExp('BEFORE TRUNCATE ON naijue_erp\\.' + relation));
} assert.match(s, /TG_OP <> 'INSERT'/); assert.match(s, /TG_OP <> 'DELETE'/); assert.match(s, /frame->>'object_type' = 'IMPORT'/); assert.match(s, /frame->>'target_type' = 'IMPORT'/); });
test('writer and closed reader share exact fixed key and use fail-fast transaction locks', () => { const s = source(), host = issuer(); for (const text of [s, host])
    assert.match(text, /naijue:standard27:product-provenance/); assert.match(s, /pg_try_advisory_xact_lock\(lock_key\)/); assert.match(host, /pg_try_advisory_xact_lock_shared\(k\.value\)/); assert.doesNotMatch(s, /pg_advisory_xact_lock\(/); assert.match(s, /ERRCODE='55P03'/); });
test('mixed provenance-read/import-write transaction is rejected in both directions', () => { assert.match(source(), /mode='ShareLock'/); assert.match(source(), /STANDARD27_PRODUCT_PROVENANCE_MIXED_TRANSACTION/); assert.match(issuer(), /mode='ExclusiveLock'/); for (const s of [source(), issuer()]) {
    assert.match(s, /objsubid=1/);
    assert.match(s, /pid=pg_backend_pid\(\)/);
} });
