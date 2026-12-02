import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSyntheticPgCases, WHOLE_PG_MODES } from './integration/whole-package-pg-setup.mjs';
const config = () => ({ confirmedSynthetic: true, cases: Object.fromEntries(WHOLE_PG_MODES.map((m, i) => [m, { host: '127.0.0.1', port: 55432, database: 'synthetic_whole_case_' + i, writer: { user: 'synthetic_controller', password: 'synthetic-only' }, observer: { user: 'synthetic_observer', password: 'synthetic-only' }, runtime: { user: 'synthetic_runtime', password: 'synthetic-only' } }])) });
test('all actual cases require explicit distinct loopback synthetic targets', () => { const c = config(); assert.equal(Object.keys(validateSyntheticPgCases(c)).length, WHOLE_PG_MODES.length); for (const mutate of [x => x.confirmedSynthetic = false, x => x.cases[WHOLE_PG_MODES[0]].host = 'example.com', x => x.cases[WHOLE_PG_MODES[0]].database = 'production', x => delete x.cases[WHOLE_PG_MODES[0]], x => x.cases[WHOLE_PG_MODES[0]].database = x.cases[WHOLE_PG_MODES[1]].database]) {
    const bad = config();
    mutate(bad);
    assert.throws(() => validateSyntheticPgCases(bad));
} });
test('synthetic multi-document case preserves rows and independent seals', async () => { const { combineSyntheticDocumentChunks } = await import('./integration/whole-package-pg-setup.mjs'); const { buildSyntheticWholePackageFixture } = await import('./fixtures/unified-import/whole-package-synthetic.ts'); const { NODE_SCRYPT_DUMMY_HASH } = await import('../packages/authentication/src/passwords.ts'); const f = buildSyntheticWholePackageFixture({ protocol: 'STANDARD_IMPORT_SQL_V1', system_identifier: '123', database_oid: '42', database_name: 'synthetic_whole_offline', catalog_sha256: 'a'.repeat(64) }, NODE_SCRYPT_DUMMY_HASH); const s = combineSyntheticDocumentChunks(f.program); const docs = s.filter(x => x.method === 'documentChunk' && x.request.payload.mode === 'CHUNK'); assert.equal(docs.length, 1); assert.equal(docs[0].request.payload.documents.length, 2); assert.ok(docs[0].request.payload.rows.length <= 500); assert.deepEqual(docs.flatMap(x => x.request.payload.rows), f.program.steps.filter(x => x.method === 'documentChunk' && x.request.payload.mode === 'CHUNK').flatMap(x => x.request.payload.rows)); });
test('dedicated zero PG cases demand two distinct explicitly confirmed fresh local databases', () => {
    const modes = ['zero-unknown-success', 'zero-unknown-rollback'], base = config(), c = { confirmedSynthetic: true, cases: Object.fromEntries(modes.map((m, i) => [m, { ...base.cases[WHOLE_PG_MODES[i]], database: 'synthetic_whole_zero_' + i }])) };
    assert.equal(Object.keys(validateSyntheticPgCases(c, modes)).length, 2);
    for (const mutate of [x => x.cases[modes[0]].host = 'example.com', x => x.cases[modes[0]].database = 'production', x => x.cases[modes[0]].database = x.cases[modes[1]].database, x => x.confirmedSynthetic = false]) {
        const bad = structuredClone(c);
        mutate(bad);
        assert.throws(() => validateSyntheticPgCases(bad, modes));
    }
});
