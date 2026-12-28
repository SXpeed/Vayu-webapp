// The nightly backup's rules (platform/backup.ts), on stand-ins: a run cut
// short carries on without losing or repeating anything, the next night copies
// only what is new, and a backup goes back complete, into an empty place only.
// The real Worker's round trip is backup.integration.test.mjs.
//
//   node --test frontend/tests/backup.test.mjs
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { fakeD1 } from './helpers/fakeD1.mjs';
import { load } from './helpers/load.mjs';

const { signS3, runBackup, runRestore, backupHealth } = await load('platform/backup.ts');

const HOUR = 3_600_000;
const URL_BASE = 'https://account.example.com/backups';
globalThis.FixedLengthStream = class extends TransformStream { constructor(length) { super(); this.length = length; } };

/** What the backup bucket holds, and how it behaves. */
let stored;
let secondsPerRequest;
let failures;
globalThis.fetch = async (url, { method, body }) => {
    mock.timers.tick(secondsPerRequest * 1000);
    const key = decodeURIComponent(new URL(url).pathname.slice('/backups/'.length));
    const bytes = body === undefined ? null : Buffer.from(await new Response(body).arrayBuffer());
    const xml = (status, code) => new Response(`<Error><Code>${code}</Code></Error>`, { status });
    if (failures.length) return xml(failures.shift(), 'InternalError');
    if (method === 'GET') return stored.has(key) ? new Response(stored.get(key)) : xml(404, 'NoSuchKey');
    // Locked, as docs/RECOVERY.md sets the bucket up: nothing stored can be replaced.
    if (stored.has(key)) return xml(409, 'ObjectLockedByBucketPolicy');
    stored.set(key, bytes);
    return new Response(null);
};

const page = (names, from, limit) => names.sort().filter(n => n > from).slice(0, limit);

function fakeKv(entries = []) {
    const map = new Map(entries);
    return {
        map,
        async list({ cursor, limit }) {
            const names = page([...map.keys()], cursor ?? '', limit);
            const done = names.length < limit;
            return { keys: names.map(name => ({ name, ...map.get(name).options })), list_complete: done, cursor: done ? undefined : names.at(-1) };
        },
        async get(key) {
            if (Array.isArray(key)) return new Map(key.map(k => [k, map.get(k)?.value ?? null]));
            return map.get(key)?.value ?? null;
        },
        async put(key, value, options = {}) { map.set(key, { value, options }); },
    };
}

function fakeR2() {
    const map = new Map();
    return {
        map,
        async list({ startAfter, limit }) {
            const names = page([...map.keys()], startAfter ?? '', limit);
            return { objects: names.map(key => ({ key, ...map.get(key) })), truncated: names.length === limit };
        },
        async get(key) {
            const o = map.get(key);
            return o ? { size: o.bytes.length, body: new Response(o.bytes).body } : null;
        },
        async put(key, body, { httpMetadata, customMetadata } = {}) {
            map.set(key, { bytes: Buffer.from(await new Response(body).arrayBuffer()), uploaded: new Date(), httpMetadata, customMetadata });
        },
    };
}

const emptyPlace = () => ({
    PLATFORM_DB: fakeD1({ migrate: false }), VAYU_DB: fakeD1({ migrate: false }), VAYU_KV: fakeKv(), VAYU_R2: fakeR2(),
    BACKUP_URL: URL_BASE, BACKUP_KEY_ID: 'id', BACKUP_KEY_SECRET: 'secret',
});

async function livePlace() {
    const env = { ...emptyPlace(), PLATFORM_DB: fakeD1() };
    const sql = env.PLATFORM_DB.sqlite;
    sql.exec(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u1', 'Asha', 'asha@example.com', 1, '2026-01-01', '2026-01-01');
        INSERT INTO "session" (id, expiresAt, token, createdAt, updatedAt, userId) VALUES ('s1', '2030-01-01', 'live-session-token', '2026-01-01', '2026-01-01', 'u1')`);
    env.VAYU_DB.sqlite.exec(`CREATE TABLE artworks (id TEXT PRIMARY KEY, title TEXT, price REAL);
        CREATE INDEX artworks_title ON artworks (title);
        CREATE TABLE stock_history (id INTEGER PRIMARY KEY AUTOINCREMENT, note TEXT);
        CREATE TABLE plain (note TEXT)`);
    const add = env.VAYU_DB.sqlite.prepare('INSERT INTO artworks VALUES (?, ?, ?)');
    for (let i = 0; i < 1500; i++) add.run(`art-${i}`, `Título “${i}”\nline two`, i / 4);
    env.VAYU_DB.sqlite.exec("INSERT INTO stock_history (id, note) VALUES (7, 'moved'); INSERT INTO plain VALUES ('same'), ('same'), (NULL)");
    for (let i = 0; i < 230; i++) await env.VAYU_KV.put(`auth:user:${i}`, `{"n":${i}}`, i === 0 ? { metadata: { keep: true } } : {});
    await env.VAYU_KV.put('auth:session:abc', 'live-session-token', { expiration: 1 });
    await env.VAYU_KV.put('org:o1:auth:devices:u1', 'live-session-token');
    for (let i = 0; i < 120; i++) await env.VAYU_R2.put(`uploads/u1/photo (${i}).jpg`, `bytes ${i}`, { httpMetadata: { contentType: 'image/jpeg' } });
    mock.timers.tick(HOUR);
    return env;
}

const rows = (db, table) => db.sqlite.prepare(`SELECT rowid AS rowid, * FROM "${table}" ORDER BY rowid`).all();
const state = async env => JSON.parse((await env.PLATFORM_DB.prepare("SELECT value FROM platform_settings WHERE key = 'backup'").first()).value);
/** The cron: every ten minutes until the backup is complete. Gives back how many runs it took. */
async function nightly(env) {
    for (let runs = 1; ; runs++) {
        await runBackup(env, env.PLATFORM_DB);
        if ((await state(env)).finishedAt) return runs;
        assert.ok(runs < 50, 'the backup ends');
        mock.timers.tick(10 * 60_000);
    }
}

beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 29, 21) });
    stored = new Map();
    secondsPerRequest = 1;
    failures = [];
});

test('requests are signed the way AWS documents', async () => {
    // The worked example in "Signature Calculations for the Authorization Header" (Amazon S3 API reference).
    const signed = await signS3('GET', new URL('https://examplebucket.s3.amazonaws.com/test.txt'), {
        keyId: ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
        secret: ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYEXAMPLEKEY'].join('/'),
        region: 'us-east-1',
        now: new Date('2013-05-24T00:00:00Z'),
        headers: { range: 'bytes=0-9', 'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
    });
    assert.match(signed.Authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('cut short, it carries on; what comes back is complete, without anyone signed in', async () => {
    const env = await livePlace();
    secondsPerRequest = 45; // so a run's four minutes end long before the work does
    failures = [500];       // and one request has to be tried again
    assert.ok(await nightly(env) > 1, 'it took more than one run');
    assert.equal((await backupHealth(env, env.PLATFORM_DB)).ok, true);

    const { last } = await state(env);
    for (const [key, bytes] of stored) {
        if (key.endsWith('.gz')) assert.ok(!gunzipSync(bytes).includes('live-session-token'), `no sign-in in ${key}`);
    }

    const back = { ...emptyPlace(), RESTORE_FROM: last.run };
    let runs = 0;
    while (await back.VAYU_KV.get(`restore:${last.run}`) !== String(JSON.parse(stored.get(`data/${last.run}/manifest.json`)).parts.length)) {
        await runRestore(back);
        assert.ok(++runs < 50, 'the restore ends');
    }
    assert.ok(runs > 1, 'the restore took more than one run too');
    for (const table of ['artworks', 'stock_history', 'plain']) assert.deepEqual(rows(back.VAYU_DB, table), rows(env.VAYU_DB, table), table);
    assert.deepEqual(rows(back.PLATFORM_DB, 'user'), rows(env.PLATFORM_DB, 'user'));
    assert.deepEqual(rows(back.PLATFORM_DB, 'session'), [], 'the table is there, signed-in devices are not');
    const objects = db => db.sqlite.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name").all();
    assert.deepEqual(objects(back.PLATFORM_DB), objects(env.PLATFORM_DB), 'indexes and triggers too');
    assert.equal([...back.VAYU_KV.map.keys()].filter(k => k.startsWith('auth:user:')).length, 230);
    assert.deepEqual(back.VAYU_KV.map.get('auth:user:0'), { value: '{"n":0}', options: { metadata: { keep: true } } });
    assert.equal(back.VAYU_KV.map.has('org:o1:auth:devices:u1'), false);
    assert.equal(back.VAYU_R2.map.size, 120);
    assert.equal(String(back.VAYU_R2.map.get('uploads/u1/photo (7).jpg').bytes), 'bytes 7');
    assert.equal(back.VAYU_R2.map.get('uploads/u1/photo (7).jpg').httpMetadata.contentType, 'image/jpeg');
});

test('one backup a night; the next copies only new files', async () => {
    const env = await livePlace();
    await nightly(env);
    const first = stored.size;
    mock.timers.tick(HOUR);
    await runBackup(env, env.PLATFORM_DB);
    assert.equal(stored.size, first, 'nothing more that night');

    mock.timers.tick(23 * HOUR);
    await env.VAYU_R2.put('uploads/u1/new.jpg', 'new');
    const sent = [];
    const answer = globalThis.fetch;
    globalThis.fetch = (url, init) => { sent.push(url.pathname); return answer(url, init); };
    try { await nightly(env); } finally { globalThis.fetch = answer; }
    assert.deepEqual(sent.filter(p => p.includes('/files/uploads/')), ['/backups/files/uploads/u1/new.jpg']);
    assert.equal(new Set([...stored.keys()].filter(k => k.endsWith('manifest.json'))).size, 2, 'each night has its own folder');
});

test('a bucket that keeps refusing is reported, and so is having no recent backup', async () => {
    const env = await livePlace();
    await nightly(env);
    mock.timers.tick(24 * HOUR);
    failures = [403];
    await assert.rejects(runBackup(env, env.PLATFORM_DB), /answered 403/);
    mock.timers.tick(30 * HOUR);
    assert.equal((await backupHealth(env, env.PLATFORM_DB)).ok, false);
    secondsPerRequest = 300; // too slow to catch up in one run
    await assert.rejects(runBackup(env, env.PLATFORM_DB), /No complete backup since/);
    secondsPerRequest = 1;
    await nightly(env);
    assert.equal((await backupHealth(env, env.PLATFORM_DB)).ok, true);
});

test('a restore never touches a deployment that has accounts', async () => {
    const env = await livePlace();
    await nightly(env);
    const { last } = await state(env);
    const before = rows(env.VAYU_DB, 'artworks').length;
    await assert.rejects(runRestore({ ...env, RESTORE_FROM: last.run }), /already has accounts/);
    assert.equal(rows(env.VAYU_DB, 'artworks').length, before);
    await assert.rejects(runRestore({ ...emptyPlace(), RESTORE_FROM: '2020-01-01T0000' }), /no complete backup called/);
});
