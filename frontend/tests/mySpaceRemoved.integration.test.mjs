// My Space was removed (2026-12-14) with Expenses and My Notes, and their
// saved data erased: a workspace that still has the tables loses them on its
// next request; the routes are gone.
//
//   node --test frontend/tests/mySpaceRemoved.integration.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { withSessionToken } from './helpers/session.mjs';
import { startDevWorker } from './helpers/devWorker.mjs';

const OWNER = { name: 'Aarav Shah', email: 'owner@example.com', password: 'owner-password-1234' };

// The tables as they were, with an expense (with a receipt) and a note.
const MY_SPACE_DATA = `
CREATE TABLE expenses (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, date TEXT NOT NULL, amount_paise INTEGER NOT NULL, category TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', receipts TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE notes (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
INSERT INTO expenses (id, owner_id, date, amount_paise, category, receipts, created_at, updated_at) VALUES ('exp_1', 'u_1', '2026-12-01', 50000, 'Travel', '["/api/files/receipt.jpg","not a file url"]', 1, 1);
INSERT INTO notes (id, owner_id, title, created_at, updated_at) VALUES ('note_1', 'u_1', 'Framer', 1, 1);`;

let worker;
let owner;

async function api(token, path, { method = 'GET', body } = {}) {
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    const res = await fetch(`${worker.origin}/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => null);
    return { status: res.status, body: withSessionToken(json, res) };
}

before(async () => {
    const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
    worker = await startDevWorker({ seedLegacy: { sql: `${schema}\n${MY_SPACE_DATA}` } });
    assert.equal((await api(null, '/auth/setup', { method: 'POST', body: OWNER })).status, 200);
    owner = (await api(null, '/auth/login', { method: 'POST', body: { email: OWNER.email, password: OWNER.password } })).body.token;
});

after(() => { worker?.cleanup(); });

test('its routes are gone', async () => {
    assert.equal((await api(owner, '/expenses?month=2026-12-01')).status, 404);
    assert.equal((await api(owner, '/notes')).status, 404);
});

test('its tables are erased; everything else stays', async () => {
    assert.equal((await api(owner, '/contacts')).status, 200); // any request cleans the database
    await new Promise(r => setTimeout(r, 1500)); // the erase runs after the response
    await worker.stop();
    const tables = worker.query('VAYU_DB', "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('expenses', 'notes', 'contacts')").map(r => r.name);
    assert.deepEqual(tables, ['contacts']);
});
