import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { InventoryWindowModel } from '../../../inventory/windowing/model.ts';
import { syntheticPage, testLayout } from '../../../inventory/windowing/fixtures.ts';
const source = readFileSync(new URL('./matrix.tsx', import.meta.url), 'utf8');
test('source wiring preserves mounted geometry while width/font remeasurement is pending', () => { assert.match(source, /geometry\.fontRevision!==fontRevision/); assert.match(source, /width:viewport\.width/); const current = source.match(/const current=(.*);/)?.[1] ?? ''; assert.ok(current.includes('measurementKey')); assert.ok(!current.includes('fontRevision')); assert.ok(!current.includes('width')); assert.match(source, /const needsMeasurement=!!viewport\?\.width/); assert.match(source, /\[current,p\.data,p\.foldProducts,p\.foldColors,p\.settings\.subtotal,p\.settings\.total\]/); assert.match(source, /if\(!p\.visible\|\|!viewport\?\.width/); });
for (const count of [200, 500])
    test(`${count} complete synthetic DTO totals stay exact across subtotal/total model changes`, () => { const data = syntheticPage(count, 2, 2, 4); const cached = testLayout({ subtotal: false, total: true }); for (const subtotal of [false, true])
        for (const total of [false, true]) {
            const reused = new InventoryWindowModel(data, { ...cached, subtotal, total });
            const reference = new InventoryWindowModel(data, testLayout({ subtotal, total }));
            assert.equal(reused.totalHeight, reference.totalHeight);
            assert.deepEqual(reused.rows.map(r => ({ key: r.key, kind: r.kind, height: r.height })), reference.rows.map(r => ({ key: r.key, kind: r.kind, height: r.height })));
            assert.equal(reused.data.allMatchesTotal, data.allMatchesTotal);
        } });
