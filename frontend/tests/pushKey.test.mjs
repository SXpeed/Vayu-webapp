// A push subscription made with another workspace's key is replaced (services/pushService.ts).
//
//   node --test frontend/tests/pushKey.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const { sameServerKey } = await load('services/pushService.ts');

test('only a subscription made with the same server key is kept', () => {
    const key = new Uint8Array([4, 1, 2, 3]);
    assert.equal(sameServerKey(new Uint8Array([4, 1, 2, 3]).buffer, key), true);
    assert.equal(sameServerKey(new Uint8Array([4, 1, 2, 9]).buffer, key), false);
    assert.equal(sameServerKey(new Uint8Array([4, 1, 2]).buffer, key), false);
    assert.equal(sameServerKey(null, key), false);
});
