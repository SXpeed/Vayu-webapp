// Drag-to-select: which items a drag picks, and the edge auto-scroll speed.
//
//   node --test frontend/tests/dragSelect.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const { dragRange, edgeScrollSpeed } = await load('dragSelectRules.ts');
const order = ['a', 'b', 'c', 'd', 'e'];
const sorted = s => [...s].sort();

test('dragging down or up picks everything in between', () => {
    assert.deepEqual(sorted(dragRange(order, 'b', 'd', new Set(), true)), ['b', 'c', 'd']);
    assert.deepEqual(sorted(dragRange(order, 'd', 'b', new Set(), true)), ['b', 'c', 'd']);
});

test('sliding back undoes: items outside the range keep what they had', () => {
    const base = new Set(['e']);
    assert.deepEqual(sorted(dragRange(order, 'a', 'c', base, true)), ['a', 'b', 'c', 'e']);
    assert.deepEqual(sorted(dragRange(order, 'a', 'a', base, true)), ['a', 'e']);
});

test('starting on a picked item unpicks the range', () => {
    assert.deepEqual(sorted(dragRange(order, 'b', 'd', new Set(order), false)), ['a', 'e']);
});

test('an item no longer in the list changes nothing', () => {
    assert.deepEqual(sorted(dragRange(order, 'b', 'zz', new Set(['a']), true)), ['a']);
});

test('the list scrolls by itself only near its edges, faster closer in', () => {
    assert.equal(edgeScrollSpeed(300, 0, 600), 0);
    assert.ok(edgeScrollSpeed(10, 0, 600) < 0);
    assert.ok(edgeScrollSpeed(590, 0, 600) > 0);
    assert.ok(edgeScrollSpeed(595, 0, 600) > edgeScrollSpeed(560, 0, 600));
});
