// Who may edit or delete a chat message, and for how long (chatReactions.ts).
//
//   node --test frontend/tests/chatRules.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const { messageChangeRefusal, EDIT_WINDOW_MS, DELETE_WINDOW_MS } = await load('chatReactions.ts');
const ok = (...args) => messageChangeRefusal(...args) === null;

test('its sender edits for 15 minutes; nobody else ever', () => {
    assert.ok(ok('edit', true, false, EDIT_WINDOW_MS - 1));
    assert.ok(!ok('edit', true, false, EDIT_WINDOW_MS + 1));
    assert.ok(!ok('edit', true, true, EDIT_WINDOW_MS + 1), 'admins get no longer to edit');
    assert.ok(!ok('edit', false, true, 0), "an admin can't edit someone else's words");
});

test('its sender deletes for 2 days; an admin any message, any time', () => {
    assert.ok(ok('delete', true, false, DELETE_WINDOW_MS - 1));
    assert.ok(!ok('delete', true, false, DELETE_WINDOW_MS + 1));
    assert.ok(!ok('delete', false, false, 0));
    assert.ok(ok('delete', false, true, DELETE_WINDOW_MS * 10));
    assert.ok(ok('delete', true, true, DELETE_WINDOW_MS * 10));
});
