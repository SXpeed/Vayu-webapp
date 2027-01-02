// The assistant against a real local Worker and a fake OpenAI-compatible AI
// service: who may ask, the lookups a role allows (and the ones it doesn't),
// the answer after the lookups, photos, Excel sheets, spoken questions, and
// the model chosen in the control centre.
//
//   node --test frontend/tests/assistant.integration.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { withSessionToken } from './helpers/session.mjs';
import { startDevWorker } from './helpers/devWorker.mjs';

const OWNER = { name: 'Aarav Shah', email: 'owner@example.com', password: 'owner-password-1234' };
/** The fake service's model list, the way OpenRouter writes it. */
const MODELS = [{ id: 'maker/better', name: 'Maker: Better', pricing: { prompt: '0.000002', completion: '0.00001' }, architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['tools'] }];
/** 1×1 px. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let worker, ai, owner, staff, reader;
const chats = [];
/** The lookups the fake model asks for first: [name, arguments]. */
let wanted = [];
/** Whether the fake service streams (server-sent events) or sends whole replies. */
let sse = true;
/** Extra pieces the fake service streams before its reply. */
let first = [];
/** What the fake service hears, given the request it was sent. */
let hears = raw => ` status of Priya's inquiry ${raw.includes('question.webm') ? 'webm' : '?'} `;

async function api(token, path, { method = 'GET', body, raw, type } = {}) {
    const headers = new Headers();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (type) headers.set('Content-Type', type);
    const res = await fetch(`${worker.origin}/api${path}`, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    // A streamed answer: JSON lines of steps, words and problems.
    if ((res.headers.get('Content-Type') ?? '').includes('ndjson')) {
        const lines = text.split('\n').filter(Boolean).map(l => JSON.parse(l));
        json = { answer: lines.map(l => l.text ?? '').join(''), steps: lines.flatMap(l => l.step ?? []), sheets: lines.flatMap(l => l.sheet ?? []), artworks: lines.flatMap(l => l.artworks ?? []), error: lines.find(l => l.error)?.error };
    }
    return { status: res.status, body: withSessionToken(json, res), text };
}

async function person(name, email, role) {
    const res = await api(owner, '/auth/users', { method: 'POST', body: { name, email, password: 'staff-password-1234', ...(role ? { role } : {}) } });
    assert.ok(res.status === 200 || res.status === 201, res.text);
    return (await api(null, '/auth/login', { method: 'POST', body: { email, password: 'staff-password-1234' } })).body.token;
}

/** The fake model: first asks for two lookups, then answers with what came back. */
function reply(messages) {
    const tools = messages.filter(m => m.role === 'tool');
    if (!tools.length) {
        return { role: 'assistant', content: null, tool_calls: wanted.map(([name, args], i) => ({ id: `c${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) };
    }
    return { role: 'assistant', content: `found: ${tools.map(t => t.content).join(' | ')}` };
}

before(async () => {
    ai = createServer((req, res) => {
        const parts = [];
        req.on('data', c => parts.push(c));
        req.on('end', () => {
            const raw = Buffer.concat(parts).toString('utf8');
            res.setHeader('Content-Type', 'application/json');
            if (req.url.startsWith('/v1/models')) return res.end(JSON.stringify({ data: MODELS }));
            if (req.url === '/v1/audio/transcriptions') return res.end(JSON.stringify({ text: hears(raw) }));
            const body = JSON.parse(raw);
            chats.push(body);
            const msg = reply(body.messages);
            if (!sse || !body.stream) return res.end(JSON.stringify({ choices: [{ message: msg }] }));
            // Streamed the way OpenAI-style services do: words, and each call's arguments, in pieces.
            res.setHeader('Content-Type', 'text/event-stream');
            const deltas = msg.tool_calls
                ? msg.tool_calls.flatMap((c, index) => {
                    const half = Math.ceil(c.function.arguments.length / 2);
                    return [{ tool_calls: [{ index, id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments.slice(0, half) } }] },
                        { tool_calls: [{ index, function: { arguments: c.function.arguments.slice(half) } }] }];
                })
                : msg.content.match(/.{1,7}/gs).map(content => ({ content }));
            const frames = [...first.map(d => (d.error ? d : { choices: [{ delta: d }] })), ...deltas.map(d => ({ choices: [{ delta: d }] }))].map(d => `data: ${JSON.stringify(d)}\n\n`).join(': keep-alive\n\n');
            res.end(frames + 'data: [DONE]\n\n');
        });
    });
    await new Promise(r => ai.listen(0, '127.0.0.1', r));
    const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
    worker = await startDevWorker({
        adminPassword: 'provider-admin-password', seedLegacy: { sql: schema },
        vars: { MEETING_AI_URL: `http://127.0.0.1:${ai.address().port}/v1`, MEETING_AI_KEY: 'test-key', MEETING_TEXT_MODEL: 'text-model', MEETING_TRANSCRIBE_MODEL: 'speech-model' },
    });
    assert.equal((await api(null, '/auth/setup', { method: 'POST', body: OWNER })).status, 200);
    owner = (await api(null, '/auth/login', { method: 'POST', body: { email: OWNER.email, password: OWNER.password } })).body.token;
    // Can ask, and read inquiries, but not the inventory.
    const role = (await api(owner, '/auth/roles', { method: 'POST', body: { name: 'Askers', permissions: { meetings: 'view', inquiries: 'view' } } })).body.id;
    staff = await person('Priya Mehta', 'priya@example.com');
    reader = await person('Neha Patel', 'neha@example.com', role);
    const inq = { id: 'inq_1', inquiryNumber: 'INQ-7', customerName: 'Priya Shah', customerPhone: '9800000000', customerEmail: '', artworkIds: [], notes: 'Wants the blue print', source: 'Walk-in', status: 'New', catalogShared: false, date: Date.UTC(2026, 10, 20) };
    assert.equal((await api(owner, '/inquiries', { method: 'POST', body: inq })).status, 201);
});

after(async () => { await worker?.stop(); worker?.cleanup(); ai?.close(); });

test('who may ask', async () => {
    assert.equal((await api(null, '/assistant/ask', { method: 'POST', body: { question: 'hi' } })).status, 401);
    assert.equal((await api(staff, '/assistant/ask', { method: 'POST', body: { question: 'hi' } })).status, 403); // Staff starts without meetings
    assert.equal((await api(reader, '/assistant/ask', { method: 'POST', body: { question: '  ' } })).status, 400);
});

test('lookups follow the role, and the answer uses what they found', async () => {
    chats.length = 0;
    wanted = [['find_inquiries', { query: 'Priya' }], ['find_artworks', { query: 'Raza' }]];
    const res = await api(reader, '/assistant/ask', { method: 'POST', body: { question: "Status of Priya's inquiry?", history: [{ q: 'earlier', a: 'before' }] } });
    assert.equal(res.status, 200, res.text);
    assert.match(res.body.answer, /INQ-7/);
    assert.match(res.body.answer, /Wants the blue print/);
    assert.match(res.body.answer, /role can't see/); // find_artworks was refused
    const first = chats[0];
    assert.deepEqual(first.tools.map(t => t.function.name), ['find_inquiries', 'meetings', 'make_sheet']);
    assert.match(first.messages[0].content, /can't see: .*inventory/);
    assert.deepEqual(first.messages.slice(1, 3).map(m => m.content), ['earlier', 'before']);
    assert.equal(first.stream, true);
    assert.deepEqual(res.body.steps, ['Looking at inquiries', 'Looking at inventory']);

    // The owner gets every lookup; the inventory has nothing yet.
    chats.length = 0;
    const all = await api(owner, '/assistant/ask', { method: 'POST', body: { question: 'Raza?' } });
    assert.equal(all.status, 200, all.text);
    assert.equal(chats[0].tools.length, 19);
    assert.match(all.body.answer, /\| \{"artworks":\[\]\}$/);
});

test('a service that ignores streaming still answers', async () => {
    sse = false;
    wanted = [['find_inquiries', { query: 'INQ-7' }]];
    const res = await api(reader, '/assistant/ask', { method: 'POST', body: { question: 'INQ-7?' } });
    sse = true;
    assert.equal(res.status, 200, res.text);
    assert.match(res.body.answer, /^found: .*INQ-7/);
});

test('saved chats are private, and can be cleared', async () => {
    const photo = `data:image/jpeg;base64,${PNG}`;
    const sheet = { title: 'Sales', count: 3, columns: ['Date'], preview: [['1 Dec 2026']], recipe: { title: 'Sales', source: 'sales' } };
    const turns = [{ q: 'Sales this month?', a: '**₹1,20,000** from 3 sales', photos: [photo], sheets: [sheet], artworks: ['art_dawn'] }];
    assert.equal((await api(reader, '/assistant/chats/chat_a', { method: 'PUT', body: { turns } })).status, 200);
    assert.equal((await api(reader, '/assistant/chats/chat_b', { method: 'PUT', body: { title: 'Stock', turns } })).status, 200);
    assert.equal((await api(reader, '/assistant/chats/chat_c', { method: 'PUT', body: { turns: [] } })).status, 400);
    const mine = await api(reader, '/assistant/chats');
    assert.deepEqual(mine.body.chats.map(c => c.title).sort(), ['Sales this month?', 'Stock']);
    assert.deepEqual((await api(reader, '/assistant/chats/chat_a')).body.turns, turns);
    // Only small JPEG copies are kept with a chat, and never more than one stored row can hold.
    assert.equal((await api(reader, '/assistant/chats/chat_b', { method: 'PUT', body: { title: 'Stock', turns: [{ q: 'a', a: 'b', photos: ['https://example.com/x.jpg', `data:image/jpeg;base64,${'A'.repeat(90_000)}`] }] } })).status, 200);
    assert.deepEqual((await api(reader, '/assistant/chats/chat_b')).body.turns, [{ q: 'a', a: 'b' }]);
    assert.equal((await api(reader, '/assistant/chats/chat_b', { method: 'PUT', body: { turns: [{ q: 'a', a: 'b' }], filler: '₹'.repeat(700_000) } })).status, 413);
    // Someone else can't read, overwrite or delete them.
    assert.deepEqual((await api(owner, '/assistant/chats')).body.chats, []);
    assert.equal((await api(owner, '/assistant/chats/chat_a')).status, 404);
    assert.equal((await api(owner, '/assistant/chats/chat_a', { method: 'PUT', body: { turns: [{ q: 'mine now', a: '' }] } })).status, 404);
    assert.equal((await api(owner, '/assistant/chats/chat_a', { method: 'DELETE' })).status, 404);
    assert.equal((await api(reader, '/assistant/chats/chat_a')).body.title, 'Sales this month?');
    // Editing saves the whole chat again.
    assert.equal((await api(reader, '/assistant/chats/chat_a', { method: 'PUT', body: { turns: [...turns, { q: 'Shorter', a: '₹1.2 lakh' }] } })).status, 200);
    assert.equal((await api(reader, '/assistant/chats/chat_a')).body.turns.length, 2);
    assert.equal((await api(reader, '/assistant/chats/chat_b', { method: 'DELETE' })).status, 200);
    assert.equal((await api(reader, '/assistant/chats', { method: 'DELETE' })).body.deleted, 1);
    assert.deepEqual((await api(reader, '/assistant/chats')).body.chats, []);
});

test("the app's own read requests run as the person asking", async () => {
    chats.length = 0;
    wanted = [['attendance', { from: '2026-11-01', to: '2026-11-30' }]];
    const res = await api(reader, '/assistant/ask', { method: 'POST', body: { question: 'my attendance?' } });
    assert.equal(res.status, 200, res.text);
    assert.match(res.body.answer, /role can't see/); // no attendance section
    wanted = [['attendance', { from: '2026-11-01', to: '2026-11-30' }], ['staff_roster', { from: '2026-11-23', to: '2026-11-29' }]];
    const own = await api(owner, '/assistant/ask', { method: 'POST', body: { question: 'attendance and roster' } });
    assert.equal(own.status, 200, own.text);
    assert.match(own.body.answer, /"canManage":true/);
    assert.doesNotMatch(own.body.answer, /error/);
});

test('spoken questions', async () => {
    const audio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
    const heard = await api(reader, '/assistant/transcribe', { method: 'POST', raw: audio, type: 'audio/webm;codecs=opus' });
    assert.equal(heard.status, 200, heard.text);
    assert.equal(heard.body.text, "status of Priya's inquiry webm");
    assert.equal((await api(reader, '/assistant/transcribe', { method: 'POST', raw: 'hello', type: 'text/plain' })).status, 415);
    assert.equal((await api(reader, '/assistant/transcribe', { method: 'POST', raw: new Uint8Array(), type: 'audio/webm' })).status, 400);
});

test('artworks are found by their location\'s name now, even after it was renamed', async () => {
    const settings = (await api(owner, '/inventory-settings')).body;
    const back = { id: 'loc_backroom1', name: 'Back room' };
    assert.equal((await api(owner, '/inventory-settings', { method: 'PUT', body: { ...settings, locations: [...settings.locations, back] } })).status, 200);
    assert.equal((await api(owner, '/artworks', { method: 'POST', body: { id: 'art_kept_back', title: 'Kept at the back', price: 10, status: 'Available', imageUrls: [], createdAt: 1, stock: { [back.id]: 2 } } })).status, 201);
    const now = (await api(owner, '/inventory-settings')).body;
    await api(owner, '/inventory-settings', { method: 'PUT', body: { ...now, locations: now.locations.map(l => l.id === back.id ? { ...l, name: 'Studio store' } : l) } });
    wanted = [['find_artworks', { query: 'studio' }]];
    const res = await api(owner, '/assistant/ask', { method: 'POST', body: { question: 'What is in the studio store?' } });
    assert.equal(res.status, 200, res.text);
    assert.match(res.body.answer, /Kept at the back/);
    assert.match(res.body.answer, /Studio store 2/);
});

/** One question, with what the fake model looks up for it; the reply and the last request the model got. */
async function askFor(token, lookups, body = {}) {
    chats.length = 0;
    wanted = lookups;
    const res = await api(token, '/assistant/ask', { method: 'POST', body: { question: 'please', ...body } });
    assert.equal(res.status, 200, res.text);
    return { ...res.body, last: chats.at(-1) };
}
const toolReplies = chat => chat.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));

test('sales can be added up, and dates are days in India', async () => {
    const sale = extra => api(owner, '/sales', { method: 'POST', body: { artworkId: null, itemTitle: 'Print', itemPrice: 0, contactId: null, buyerName: 'Meera', buyerPhone: '09820011111', referenceNo: '', notes: '', paymentMode: 'UPI', ...extra } });
    assert.equal((await sale({ saleDate: '2026-10-31', amount: 1000 })).status, 201);
    assert.equal((await sale({ saleDate: '2026-11-01', amount: 20_000 })).status, 201);
    assert.equal((await sale({ saleDate: '2026-11-30', amount: 5000.5, buyerName: 'Kabir', paymentMode: 'Cash', itemTitle: '=Dawn' })).status, 201);
    // The calendar keeps a day as its midnight in India: 12 December starts on the 11th in London.
    const event = await api(owner, '/events', { method: 'POST', body: { id: 'ev_1', title: 'Hanging day', date: Date.UTC(2026, 11, 11, 18, 30), color: 'blue', artworkIds: [], todos: [] } });
    assert.equal(event.status, 201, event.text);

    const { last } = await askFor(owner, [
        ['sales_totals', { by: 'month' }], ['sales_totals', { by: 'buyer', from: '2026-11-01', to: '2026-11-30' }],
        ['sales_between', { from: '2026-11-01', to: '2026-11-30', query: 'cash' }], ['calendar_between', { from: '2026-12-12', to: '2026-12-12' }],
    ]);
    const [months, buyers, cash, calendar] = toolReplies(last);
    assert.deepEqual(months.groups, [{ name: '2026-10', sales: 1, pieces: 1, rupees: 1000 }, { name: '2026-11', sales: 2, pieces: 2, rupees: 25_000.5 }]);
    assert.deepEqual(buyers.groups.map(g => [g.name, g.rupees]), [['Meera', 20_000], ['Kabir', 5000.5]]);
    assert.deepEqual([cash.count, cash.totalRupees], [1, 5000.5]);
    assert.deepEqual(calendar.map(e => [e.title, e.date]), [['Hanging day', '2026-12-12']]);
});

test('an Excel sheet: every row from the app, and the figures for the answer', async () => {
    const recipe = { title: 'November sales', source: 'sales', from: '2026-11-01', to: '2026-11-30' };
    const { sheets, last, steps } = await askFor(owner, [['make_sheet', recipe]]);
    assert.deepEqual(steps, ['Making the Excel sheet']);
    assert.equal(sheets.length, 1);
    assert.equal(sheets[0].count, 2);
    assert.deepEqual(sheets[0].recipe, recipe);
    assert.deepEqual(sheets[0].preview[0].slice(1, 3), ['1 Nov 2026', 'Print']);
    assert.deepEqual(toolReplies(last)[0].totals, { Qty: 2, 'Amount (₹)': 25_000.5 });

    // The download reads the rows again, as whoever asks for it.
    const file = await api(owner, '/assistant/sheet', { method: 'POST', body: { recipe: { ...recipe, columns: ['amount', 'item'] } } });
    assert.equal(file.status, 200, file.text);
    assert.deepEqual(file.body.columns.map(c => c.name), ['Amount (₹)', 'Item']);
    assert.deepEqual(file.body.rows, [[20_000, 'Print'], [5000.5, '=Dawn']]);
    const refused = await api(reader, '/assistant/sheet', { method: 'POST', body: { recipe } });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /role can’t see/);
    assert.equal((await api(null, '/assistant/sheet', { method: 'POST', body: { recipe } })).status, 401);
    assert.match((await api(owner, '/assistant/sheet', { method: 'POST', body: { recipe: { ...recipe, from: 'November' } } })).body.error, /YYYY-MM-DD/);

    // The AI is offered only the lists the role can see, and can't get round it.
    const asked = await askFor(reader, [['make_sheet', recipe]]);
    assert.deepEqual(asked.last.tools.find(t => t.function.name === 'make_sheet').function.parameters.properties.source.enum, ['inquiries']);
    assert.deepEqual(asked.sheets, []);
    assert.match(asked.answer, /role can’t see/);

    // Every list can be made, on a workspace that has used few of them.
    const sources = last.tools.find(t => t.function.name === 'make_sheet').function.parameters.properties.source.enum;
    assert.equal(sources.length, 9);
    for (const source of sources) {
        const made = await api(owner, '/assistant/sheet', { method: 'POST', body: { recipe: { title: source, source, from: '2026-01-01', to: '2026-12-31' } } });
        assert.equal(made.status, 200, `${source}: ${made.text}`);
        assert.ok(made.body.rows.every(r => r.length === made.body.columns.length), source);
    }

    // A follow-up is told what was made, so "add the phone numbers" can change it.
    const next = await askFor(owner, [['stock_summary', {}]], { history: [{ q: 'sheet?', a: 'Here it is.', sheets }] });
    assert.match(next.last.messages[0].content, /already made in this chat.*"source":"sales","from":"2026-11-01"/);
});

test('a photo goes to the AI with its question, and stays for the next one', async () => {
    const photo = `data:image/png;base64,${PNG}`;
    const seen = chat => chat.messages.map(m => (Array.isArray(m.content) ? m.content.filter(p => p.type === 'image_url').length : 0));
    const { last } = await askFor(reader, [['meetings', {}]], { question: 'What is this?', photos: [photo] });
    assert.deepEqual(last.messages[1].content, [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: photo } }]);
    const next = await askFor(reader, [['meetings', {}]], { photos: [photo, photo], history: [{ q: 'one', a: 'a', photos: [photo, photo, photo] }, { q: 'two', a: 'b' }] });
    assert.deepEqual(seen(next.last).slice(0, 6), [0, 2, 0, 0, 0, 2]); // four in view at most, the newest first
    for (const photos of [[photo, photo, photo, photo, photo], ['https://example.com/a.png'], ['data:image/svg+xml;base64,AAAA']]) {
        assert.equal((await api(reader, '/assistant/ask', { method: 'POST', body: { question: 'x', photos } })).status, 400);
    }
});

test('the AI can look at the artworks\' own photos', async () => {
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(PNG, 'base64')], { type: 'image/png' }), 'dawn.png');
    const up = await fetch(`${worker.origin}/api/upload`, { method: 'POST', headers: { Authorization: `Bearer ${owner}` }, body: form });
    const { url } = await up.json();
    const art = (id, extra) => api(owner, '/artworks', { method: 'POST', body: { id, price: 10, status: 'Available', createdAt: 5, imageUrls: [], ...extra } });
    assert.equal((await art('art_dawn', { title: 'Dawn', customId: 'A-102', artist: 'Raza', imageUrls: [url] })).status, 201);
    assert.equal((await art('art_dusk', { title: 'Dusk', customId: 'A-103', artist: 'Raza' })).status, 201);
    const { last } = await askFor(owner, [['artwork_photos', { query: 'Raza' }]]);
    assert.deepEqual(toolReplies(last)[0], { photos: [{ photo: 1, code: 'A-102', title: 'Dawn', artist: 'Raza', medium: '', status: 'Available' }], withoutPhoto: 1 });
    const shown = last.messages.at(-1);
    assert.equal(shown.role, 'user');
    assert.deepEqual(shown.content.slice(1), [{ type: 'text', text: 'Photo 1' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } }]);

    // Shown to the person: by code, or by id for a piece without one; one with no photo is said to have none.
    assert.equal((await art('art_plain', { title: 'Plain', customId: '', artist: 'Raza', imageUrls: [url] })).status, 201);
    const listed = await askFor(owner, [['find_artworks', { query: 'Plain' }]]);
    assert.equal(toolReplies(listed.last)[0].artworks[0].id, 'art_plain');
    const show = await askFor(owner, [['show_artworks', { artworks: ['a-102', 'art_plain', 'A-103'] }]]);
    assert.deepEqual(show.artworks.sort(), ['art_dawn', 'art_plain']);
    assert.deepEqual(toolReplies(show.last)[0].haveNoPhoto, ['Dusk']);
    assert.match(show.last.messages[0].content, /call show_artworks/);
    const refused = await askFor(reader, [['show_artworks', { artworks: ['A-102'] }]]);
    assert.deepEqual(refused.artworks, []);
    assert.doesNotMatch(refused.last.messages[0].content, /show_artworks/);
});

test("a thinking model gets its thoughts back with the lookups' answers", async () => {
    first = [{ reasoning_details: [{ type: 'reasoning.text', text: 'Look ', index: 0 }] }, { reasoning_details: [{ type: 'reasoning.text', text: 'first.', index: 0 }] },
        { reasoning_details: [{ type: 'reasoning.text', text: '', signature: 'sig', index: 0 }] }, { reasoning_details: [{ type: 'reasoning.encrypted', data: 'xyz', index: 1 }] }];
    const { last } = await askFor(reader, [['meetings', {}]]);
    first = [];
    assert.deepEqual(last.messages.find(m => m.tool_calls).reasoning_details, [{ type: 'reasoning.text', text: 'Look first.', signature: 'sig', index: 0 }, { type: 'reasoning.encrypted', data: 'xyz', index: 1 }]);
});

test('an answer that breaks off part way says so', async () => {
    first = [{ content: 'The total is' }, { error: { message: 'provider went away' } }];
    const res = await askFor(reader, []);
    first = [];
    assert.equal(res.error, 'That didn’t work. Try again.');
    assert.doesNotMatch(JSON.stringify(res), /provider went away/); // the service's own words stay in our log
});

test('live words use the names this person can see, and silence is not a question', async () => {
    const audio = { method: 'POST', raw: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]), type: 'audio/webm' };
    let hint = '';
    hears = raw => { hint = /name="prompt"\r\n\r\n([^\r]*)/.exec(raw)?.[1] ?? ''; return 'sales of Raza'; };
    assert.equal((await api(owner, '/assistant/transcribe/live', audio)).body.text, 'sales of Raza');
    assert.match(hint, /Names: Raza, Priya Shah$/);
    assert.equal((await api(reader, '/assistant/transcribe/live', audio)).status, 200);
    assert.match(hint, /Names: Priya Shah$/); // no inventory, so no artists
    // Speech models can repeat the hint when nothing was said.
    hears = () => hint;
    assert.equal((await api(reader, '/assistant/transcribe', audio)).body.text, '');
});

test('a model chosen in the control centre answers from then on', async () => {
    const admin = worker.browser();
    assert.equal((await admin.signIn('admin@example.com', 'provider-admin-password')).status, 200);
    assert.equal((await askFor(reader, [['meetings', {}]])).last.model, 'text-model');
    const set = await admin.call('/admin/settings/ai', { method: 'PUT', body: { job: 'assistant', model: 'maker/better' } });
    assert.equal(set.status, 200, set.text);
    assert.equal((await askFor(reader, [['meetings', {}]])).last.model, 'maker/better');
});
