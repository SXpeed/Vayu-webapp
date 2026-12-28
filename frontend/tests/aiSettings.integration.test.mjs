// The AI model for each job, chosen in the control centre: the service's list
// made small, who may change it, and that a model is tried before it is saved.
//
//   node --test frontend/tests/aiSettings.integration.test.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { hashPassword } from 'better-auth/crypto';
import { load } from './helpers/load.mjs';
import { startPlatform } from './helpers/platform.mjs';

const { canDo, readModels, typicalCost } = await load('aiModels.ts');
const PASSWORD = 'correct horse battery';

const text = (id, extra = {}) => ({
    id, name: id.toUpperCase(), pricing: { prompt: '0.000001', completion: '0.000005' },
    architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools', 'temperature'], ...extra,
});
const LIST = [
    text('maker/good', { expiration_date: '2027-03-01T00:00:00Z' }), text('maker/broken'), text('maker/blind', { architecture: { input_modalities: ['text'] } }),
    text('maker/good:batch'), text('maker/good:free', { pricing: { prompt: '0', completion: '0' } }), text('maker/router', { pricing: { prompt: '-1', completion: '-1' } }),
];
let h, ai, owner, support;
/** Requests the fake service got, other than for its lists. */
let tried = [];

before(async () => {
    ai = createServer((req, res) => {
        const parts = [];
        req.on('data', c => parts.push(c));
        req.on('end', () => {
            const raw = Buffer.concat(parts).toString('latin1');
            res.setHeader('Content-Type', 'application/json');
            assert.equal(req.headers.authorization, 'Bearer test-key');
            if (req.url === '/v1/models') return res.end(JSON.stringify({ data: LIST }));
            if (req.url === '/v1/models?output_modalities=transcription') return res.end(JSON.stringify({ data: [{ id: 'maker/ears', name: 'Ears', pricing: { prompt: '0' } }] }));
            tried.push(raw);
            if (req.url === '/v1/audio/transcriptions') return res.end(JSON.stringify({ text: '' }));
            if (raw.includes('maker/broken')) { res.statusCode = 404; return res.end(JSON.stringify({ error: { message: 'No host has this model' } })); }
            res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
        });
    });
    await new Promise(r => ai.listen(0, '127.0.0.1', r));
    h = await startPlatform({
        ADMIN_REQUIRE_2FA: 'off', MEETING_AI_URL: `http://127.0.0.1:${ai.address().port}/v1/`, MEETING_AI_KEY: 'test-key',
        MEETING_TEXT_MODEL: 'maker/default', MEETING_TRANSCRIBE_MODEL: 'maker/whisper',
    });
    const person = async (id, role) => {
        await h.createUser(id, `${id}@example.com`, await hashPassword(PASSWORD));
        await h.db.prepare("INSERT INTO provider_admins (user_id, role, status, created_at) VALUES (?, ?, 'active', ?)").bind(id, role, Date.now()).run();
        const browser = h.browser();
        assert.equal((await browser.call('/auth/sign-in/email', { method: 'POST', body: { email: `${id}@example.com`, password: PASSWORD } })).status, 200);
        return browser;
    };
    owner = await person('owner', 'owner');
    support = await person('support', 'support');
});

after(async () => { await h?.stop(); ai?.close(); });

const choose = (who, job, model) => who.call('/admin/settings/ai', { method: 'PUT', body: { job, model } });

test('the list: prices per million tokens, what each can do, and what is left out', () => {
    const models = readModels({ data: LIST });
    assert.deepEqual(models.map(m => m.id), ['maker/good', 'maker/broken', 'maker/blind']);
    assert.deepEqual(models[0], { id: 'maker/good', name: 'MAKER/GOOD', input: 1, output: 5, images: true, tools: true, speech: false, ends: '2027-03-01' });
    assert.deepEqual(models.map(m => canDo('assistant', m)), [true, true, false]);
    assert.equal(canDo('meetings', models[2]), true);
    assert.equal(canDo('transcribe', models[0]), false);
    assert.equal(typicalCost('assistant', models[0]), 'about $13 for 1,000 questions');
    // A plain OpenAI-style list says nothing about price or ability: usable, with no cost shown.
    const [plain] = readModels({ data: [{ id: 'local' }] });
    assert.equal(canDo('assistant', plain), true);
    assert.equal(typicalCost('assistant', plain), '');
    assert.deepEqual(readModels({ error: 'x' }), []);
});

test('what is used now, and the models to pick from', async () => {
    const now = await support.call('/admin/settings/ai');
    assert.equal(now.status, 200, now.text);
    assert.deepEqual(now.body, { chosen: {}, defaults: { assistant: 'maker/default', summary: 'maker/default', meetings: 'maker/default', transcribe: 'maker/whisper' }, ready: true });
    const { models } = (await owner.call('/admin/settings/ai/models')).body;
    assert.deepEqual(models.map(m => [m.id, m.speech]), [['maker/good', false], ['maker/broken', false], ['maker/blind', false], ['maker/ears', true]]);
    assert.equal((await h.browser().call('/admin/settings/ai')).status, 401);
});

test('a model is tried first, and only owners and admins may choose', async () => {
    assert.equal((await choose(support, 'assistant', 'maker/good')).status, 403);
    for (const [job, model] of [['assistant', 'maker/blind'], ['assistant', 'maker/ears'], ['transcribe', 'maker/good'], ['assistant', 'maker/unknown'], ['cooking', 'maker/good']]) {
        assert.equal((await choose(owner, job, model)).status, 400, `${job}: ${model}`);
    }
    assert.equal(tried.length, 0, 'nothing was sent for a model that does not fit');

    const broken = await choose(owner, 'assistant', 'maker/broken');
    assert.equal(broken.status, 400);
    assert.match(broken.text, /404: No host has this model/);
    assert.deepEqual((await owner.call('/admin/settings/ai')).body.chosen, {});

    tried = [];
    const good = await choose(owner, 'assistant', 'maker/good');
    assert.equal(good.status, 200, good.text);
    assert.match(tried[0], /"tools":/); // Ask AI needs lookups, so that is what is tried
    assert.equal((await choose(owner, 'transcribe', 'maker/ears')).status, 200);
    assert.match(tried[1], /sample\.webm/);
    assert.deepEqual((await owner.call('/admin/settings/ai')).body.chosen, { assistant: 'maker/good', transcribe: 'maker/ears' });

    // Back to the default, and the audit log has every change.
    assert.deepEqual((await choose(owner, 'assistant', null)).body.chosen, { transcribe: 'maker/ears' });
    const log = (await owner.call('/admin/audit')).body;
    const changes = (log.entries ?? log.audit ?? log.items ?? log).filter(e => e.action === 'settings.ai.update').map(e => (typeof e.details === 'string' ? JSON.parse(e.details) : e.details));
    assert.deepEqual(changes.map(c => [c.job, c.before, c.after]).sort(), [['assistant', 'maker/good', null], ['assistant', null, 'maker/good'], ['transcribe', null, 'maker/ears']].sort());
});

test('without the key, AI is off and says what is missing', async () => {
    const off = { envOverride: { MEETING_AI_KEY: '' } };
    assert.equal((await owner.call('/admin/settings/ai', off)).body.ready, false);
    const list = await owner.call('/admin/settings/ai/models', off);
    assert.equal(list.status, 503);
    assert.match(list.text, /MEETING_AI_KEY/);
});
