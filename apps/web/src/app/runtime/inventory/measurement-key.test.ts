import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryMeasurementKey } from './measurement-key.ts';
const keys = ['category', 'supplier', 'fit', 'sizeGroup', 'season', 'sizeDescription'] as const;
test('all64 geometric combinations are unique and stable across settings object identity', () => { const unique = new Set<string>(); for (let mask = 0; mask < 64; mask++) {
    const settings = Object.fromEntries(keys.map((k, i) => [k, !!(mask & (1 << i))])) as Record<typeof keys[number], boolean>;
    const key = inventoryMeasurementKey(settings);
    unique.add(key);
    assert.equal(inventoryMeasurementKey({ ...settings }), key);
    for (const subtotal of [false, true])
        for (const total of [false, true])
            assert.equal(inventoryMeasurementKey({ ...settings, subtotal, total } as typeof settings), key);
} assert.equal(unique.size, 64); });
test('each measured metadata/description bit independently invalidates geometry', () => { const settings = { category: false, supplier: false, fit: false, sizeGroup: false, season: false, sizeDescription: false }; for (const key of keys)
    assert.notEqual(inventoryMeasurementKey({ ...settings, [key]: true }), inventoryMeasurementKey(settings)); });
