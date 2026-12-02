import test from 'node:test';
import assert from 'node:assert/strict';
import { streamTypedHash, typedHashArray } from '../tools/unified-import/stream-typed-hash.mjs';
import { requestHash } from '../packages/application/src/request-hash.ts';
test('incremental typed hash exactly matches original mixed and nested plan encoding', async () => { const rows = [{ a: '中', b: 0 }, { a: 'x', b: -2 }, null], v = { z: rows, a: { q: [true, 1, 2n], x: '00' } }; async function* cursor() { for (const r of rows)
    yield r; } assert.equal(await streamTypedHash({ ...v, z: typedHashArray(cursor()) }), requestHash(v)); });
test('large finite cursor stays incremental and fails invalid data', async () => { async function* cursor() { for (let n = 0; n < 100000; n++)
    yield n; } assert.equal((await streamTypedHash(typedHashArray(cursor()))).length, 64); await assert.rejects(streamTypedHash({ n: 1.5 }), /STREAM_HASH_VALUE/); const x = {}; x.x = x; await assert.rejects(streamTypedHash(x), /STREAM_HASH_VALUE/); });
test('cursor token cannot be consumed twice and array getter is never invoked', async () => { async function* cursor() { yield 1; } const t = typedHashArray(cursor()); await assert.rejects(streamTypedHash({ a: t, b: t }), /STREAM_HASH_CURSOR_CONSUMED/); await assert.rejects(streamTypedHash(t), /STREAM_HASH_CURSOR_CONSUMED/); let calls = 0; const a = []; Object.defineProperty(a, '0', { enumerable: true, get() { calls++; return 1; } }); await assert.rejects(streamTypedHash(a), /STREAM_HASH_VALUE/); assert.equal(calls, 0); });
test('one iterator cannot be wrapped in multiple independent tokens', () => { async function* g() { yield 1; } const i = g(); typedHashArray(i); assert.throws(() => typedHashArray(i), /STREAM_HASH_ITERATOR_CLAIMED/); });
