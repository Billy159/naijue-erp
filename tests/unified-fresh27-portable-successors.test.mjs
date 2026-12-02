import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderPortableFresh27Successor, PORTABLE_SUCCESSORS } from '../scripts/release/unified-install/fresh27-portable-successors.mjs';
for (const [path, pin] of Object.entries(PORTABLE_SUCCESSORS))
    test('portable exact source ' + path, async () => { const text = await readFile(path, 'utf8'); const sql = renderPortableFresh27Successor(path, text); assert.ok(sql.includes('FRESH27_ROUTINE_METADATA_UNSAFE')); assert.ok(sql.includes('fresh27_before_metadata')); assert.ok(sql.includes('to_jsonb(routine_row)')); assert.ok(sql.includes('PREDECESSOR') || sql.includes('BEFORE_BODY')); assert.throws(() => renderPortableFresh27Successor(path, text + ' '), /SOURCE_DIFFERS/); assert.match(pin, /^[a-f0-9]{64}$/); });
