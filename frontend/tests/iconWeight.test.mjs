// The old Lucide stroke/fill props pick the nearest Phosphor weight.
//
//   node --test frontend/tests/iconWeight.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const { iconWeight } = await load('components/iconWeight.ts');

test('stroke widths map to weights', () => {
    assert.equal(iconWeight(), 'regular');
    assert.equal(iconWeight(2), 'regular');
    assert.equal(iconWeight(1.5), 'light');
    assert.equal(iconWeight('1.6'), 'light');
    assert.equal(iconWeight(3), 'bold');
});

test('a filled shape is the solid weight; none and transparent are not', () => {
    assert.equal(iconWeight(2, 'currentColor'), 'fill');
    assert.equal(iconWeight(2, 'none'), 'regular');
    assert.equal(iconWeight(1.5, 'transparent'), 'light');
});
