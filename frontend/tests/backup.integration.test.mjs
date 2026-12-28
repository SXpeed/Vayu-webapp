// The nightly backup and a full recovery with the real Worker
// (platform/backup.ts, docs/RECOVERY.md): back up one deployment to a
// stand-in for the S3 bucket, restore it into an empty one, then sign in
// there and find everything.
//
//   node --test frontend/tests/backup.integration.test.mjs
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { startDevWorker } from './helpers/devWorker.mjs';

const PASSWORD = 'member password 123';
const KEY_ID = 'backup-key';
const KEY_SECRET = randomBytes(16).toString('hex');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** The bucket: checks every signature with Node's own crypto, and is locked (nothing can be replaced). */
const stored = new Map();
const refusals = [];
function signedByUs(req) {
    const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(req.headers.authorization ?? '');
    if (!m || m[1] !== KEY_ID) return false;
    const [, , day, region, names, signature] = m;
    const hmac = (key, text) => createHmac('sha256', key).update(text).digest();
    const canonical = [req.method, req.url, '', ...names.split(';').map(n => `${n}:${req.headers[n]}`), '', names, req.headers['x-amz-content-sha256']].join('\n');
    const key = [day, region, 's3', 'aws4_request'].reduce((k, part) => hmac(k, part), `AWS4${KEY_SECRET}`);
    const text = ['AWS4-HMAC-SHA256', req.headers['x-amz-date'], `${day}/${region}/s3/aws4_request`, createHash('sha256').update(canonical).digest('hex')].join('\n');
    return hmac(key, text).toString('hex') === signature;
}
const bucket = createServer(async (req, res) => {
    const body = Buffer.concat(await req.toArray());
    const key = decodeURIComponent(req.url.slice('/backups/'.length));
    const refuse = (status, code) => { refusals.push(`${code} ${key}`); res.writeHead(status).end(`<Error><Code>${code}</Code></Error>`); };
    if (!signedByUs(req)) return refuse(403, 'SignatureDoesNotMatch');
    if (req.method === 'GET') return stored.has(key) ? res.end(stored.get(key)) : refuse(404, 'NoSuchKey');
    if (!req.headers['content-length']) return refuse(411, 'MissingContentLength');
    if (stored.has(key)) return refuse(409, 'ObjectLockedByBucketPolicy');
    stored.set(key, body);
    return res.end();
});

let live;
let rebuilt;
let orgId;
let owner;
let vars;
const seen = {};

const cron = worker => fetch(`${worker.origin}/__scheduled?cron=*/10+*+*+*+*`);
async function until(what, ready) {
    for (let i = 0; i < 200; i++) {
        const got = await ready();
        if (got) return got;
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`${what} did not happen`);
}
/** What the owner sees: their data, team, and a photo's bytes. */
async function look(browser) {
    const get = async path => {
        const res = await browser.call(`/api/o/${orgId}${path}`);
        assert.equal(res.status, 200, `${path}: ${res.text}`);
        return res.body;
    };
    const cookie = [...browser.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const photo = await fetch(`${live.origin === browser.origin ? live.origin : browser.origin}${seen.photo}`, { headers: { Cookie: cookie } });
    assert.equal(photo.status, 200);
    return {
        artworks: await get('/artworks'), contacts: await get('/contacts'), roles: await get('/auth/roles'),
        team: (await get('/auth/team')).map(u => u.email), photo: Buffer.from(await photo.arrayBuffer()).equals(PNG), type: photo.headers.get('content-type'),
    };
}

before(async () => {
    await new Promise(r => bucket.listen(0, '127.0.0.1', r));
    vars = {
        BACKUP_URL: `http://127.0.0.1:${bucket.address().port}/backups`, BACKUP_KEY_ID: KEY_ID, BACKUP_KEY_SECRET: KEY_SECRET,
        // Kept by the owner, not in the backup: the rebuilt deployment gets the same ones.
        BETTER_AUTH_SECRET: randomBytes(32).toString('base64'), PAYMENT_SECRETS_KEY: randomBytes(32).toString('base64'),
    };
    live = await startDevWorker({ vars, seedLegacy: {
        sql: `${readFileSync(new URL('../schema.sql', import.meta.url), 'utf8')}
            INSERT INTO artworks (id, title, price, created_at) VALUES ('old-1', 'From the original app', 0.5, 1);`,
        kv: [['auth:user:legacy', { id: 'legacy', name: 'Legacy', email: 'legacy@example.com' }], ['auth:session:t', 'live-session']],
    } });
    const admin = live.browser();
    assert.equal((await admin.signIn('admin@example.com', 'provider-admin-password')).status, 200);
    const post = (b, path, body) => b.call(path, { method: 'POST', body });
    assert.equal((await post(admin, '/admin/users', { email: 'owner@example.com', name: 'Owner', temporaryPassword: PASSWORD })).status, 201);
    const org = await post(admin, '/admin/orgs', { name: 'Studio', businessType: 'studio', ownerEmail: 'owner@example.com' });
    assert.equal(org.status, 201, org.text);
    orgId = org.body.id;

    owner = Object.assign(live.browser(), { origin: live.origin });
    assert.equal((await owner.signIn('owner@example.com', PASSWORD)).status, 200);
    const inOrg = (path, body) => post(owner, `/api/o/${orgId}${path}`, body);
    const form = new FormData();
    form.append('file', new Blob([PNG], { type: 'image/png' }), 'study.png');
    const uploaded = await fetch(`${live.origin}/api/o/${orgId}/upload`, {
        method: 'POST', body: form, headers: { Cookie: [...owner.jar].map(([k, v]) => `${k}=${v}`).join('; '), Origin: live.origin },
    });
    seen.photo = (await uploaded.json()).url;
    for (let i = 0; i < 60; i++) {
        const made = await inOrg('/artworks', { id: `art-${i}`, title: `Étude “${i}”`, price: 1200.5 + i, imageUrls: [seen.photo] });
        assert.equal(made.status, 201, made.text);
    }
    assert.equal((await inOrg('/contacts', { id: 'ct-1', name: 'Ada', phones: ['+91 98765 43210'] })).status, 201);
    assert.equal((await inOrg('/auth/roles', { name: 'Framers', permissions: {} })).status, 201);
});

after(async () => {
    for (const worker of [live, rebuilt]) { await worker?.stop(); worker?.cleanup(); }
    bucket.close();
});

test('the cron makes a complete backup, and System health says so', async () => {
    assert.equal((await cron(live)).status, 200);
    seen.manifest = await until('the backup', () => [...stored.keys()].find(k => k.endsWith('/manifest.json')));
    const stores = new Set(JSON.parse(stored.get(seen.manifest)).parts.map(p => p.split('/')[2]));
    assert.deepEqual([...stores], ['platform', 'original', `org-${orgId}`, 'kv', 'files']);
    assert.deepEqual(refusals, []);

    // Nobody can sign in with what a stolen backup holds.
    const sessions = [...owner.jar.values()].map(v => decodeURIComponent(v).split('.')[0]).filter(v => v.length > 20);
    assert.ok(sessions.length, 'the owner has a session to look for');
    for (const [key, bytes] of stored) {
        const text = key.endsWith('.gz') ? gunzipSync(bytes).toString() : '';
        for (const secret of [...sessions, 'live-session', KEY_SECRET, vars.BETTER_AUTH_SECRET, vars.PAYMENT_SECRETS_KEY]) assert.ok(!text.includes(secret), `${key} holds a live secret`);
    }

    const admin = live.browser();
    await admin.signIn('admin@example.com', 'provider-admin-password');
    const health = await admin.call('/admin/health');
    assert.equal(health.status, 200, health.text);
    assert.deepEqual(health.body.checks.find(c => c.name === 'Nightly backup')?.ok, true);
    seen.before = await look(owner);
    assert.equal(seen.before.artworks.length, 60);
});

test('it goes into an empty deployment, and everyone finds their work again', async () => {
    await live.stop();
    const storage = mkdtempSync(join(tmpdir(), 'as-dev-'));
    rebuilt = await startDevWorker({ storage, vars: { ...vars, RESTORE_FROM: seen.manifest.split('/')[1] } });
    assert.equal((await fetch(`${rebuilt.origin}/api/v2/public/login-methods`)).status, 503, 'nobody gets in halfway');
    assert.equal((await cron(rebuilt)).status, 200);
    await until('the restore', () => {
        assert.doesNotMatch(rebuilt.log(), /restore failed/);
        return /restore \S+: finished/.test(rebuilt.log());
    });
    await rebuilt.stop();

    rebuilt = await startDevWorker({ storage, vars });
    const browser = Object.assign(rebuilt.browser(), { origin: rebuilt.origin });
    assert.equal((await browser.signIn('owner@example.com', PASSWORD)).status, 200, 'the same password works');
    assert.deepEqual(await look(browser), seen.before);
    const added = await browser.call(`/api/o/${orgId}/artworks`, { method: 'POST', body: { id: 'after', title: 'Made after the recovery' } });
    assert.equal(added.status, 201, added.text);

    await rebuilt.stop();
    assert.deepEqual(rebuilt.query('VAYU_DB', 'SELECT title, price FROM artworks'), [{ title: 'From the original app', price: 0.5 }]);
    const [{ n }] = rebuilt.query('PLATFORM_DB', "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger'");
    assert.equal(n, 5, 'the audit log, plan and last-owner safeguards are back');
});
