// Every screen has its own address, and every address leads back to its screen.
//
//   node --test frontend/tests/navPaths.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const { NAV_GROUPS, pathOfView, viewOfPath, labelOfView } = await load('components/navConfig.ts');

test('each nav screen round-trips through its address', () => {
    for (const { id } of NAV_GROUPS.flatMap(g => g.items)) {
        if (id === 'home') continue;
        assert.equal(viewOfPath(pathOfView(id)), id, id);
    }
    assert.equal(viewOfPath('/profile'), 'profile');
});

test('home, trailing slashes and unknown addresses', () => {
    assert.equal(pathOfView('home'), '/');
    assert.equal(viewOfPath('/'), null);
    assert.equal(viewOfPath('/inventory/'), 'artworks');
    assert.equal(viewOfPath('/nope'), null);
    assert.equal(viewOfPath('/join/abc'), null);
});

test('addresses screens had before still lead to them', () => {
    assert.equal(viewOfPath('/social'), 'social');
    assert.equal(viewOfPath('/inquiry'), 'inquiry');
    assert.equal(pathOfView('social'), '/invites');
    assert.equal(pathOfView('inquiry'), '/inquiries');
});

test('no screen appears twice in the navigation', () => {
    const ids = NAV_GROUPS.flatMap(g => g.items.map(i => i.id));
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(labelOfView('payments'), 'Payment links');
});
