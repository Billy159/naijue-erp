import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
test('batch closure IF comparisons parenthesize SQL CASE expressions', async () => { const sql = await readFile(new URL('../adapters/postgres/patches/0027_standard_whole_closure_batch_binding_candidate.sql', import.meta.url), 'utf8'); assert.doesNotMatch(sql, /IS DISTINCT FROM\s+CASE\b/); for (const column of ['b.mapping_version', 'b.inventory_mode', "b.checkpoint->'expected'"])
    assert(sql.replace(/\s+/g, ' ').includes(column + ' IS DISTINCT FROM ('), column); assert.equal((sql.match(/\(CASE WHEN b.id=baseline_id THEN/g) || []).length, 3); });
