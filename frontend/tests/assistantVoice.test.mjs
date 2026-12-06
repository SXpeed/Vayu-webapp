// Ask AI voice chat: when a spoken question is over, and which voice reads answers (views/assistant/voice.ts).
//
//   node --test frontend/tests/assistantVoice.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const v = await load('views/assistant/voice.ts');

/** Feeds levels 100 ms apart; the time (ms) the detector says the question is over, or null. */
function endsAt(levels) {
    const d = v.pauseDetector();
    for (let i = 0; i < levels.length; i++) if (d.push(levels[i], i * 100)) return { at: i * 100, heard: d.heard };
    return null;
}
const quiet = n => Array(n).fill(0.003);
const talk = n => Array(n).fill(0.15);

test('a pause after talking sends the question', () => {
    const r = endsAt([...quiet(5), ...talk(20), ...quiet(30)]);
    assert.equal(r.heard, true);
    assert.ok(r.at > 2400 && r.at <= 2500 + v.PAUSE_MS, `ended at ${r.at}`);
});

test('short gaps between words keep listening', () => {
    assert.equal(endsAt([...talk(10), ...quiet(8), ...talk(10), ...quiet(8), ...talk(10)]), null);
});

test('silence ends voice chat with nothing heard', () => {
    const r = endsAt(quiet(100));
    assert.deepEqual(r, { at: v.NO_WORDS_MS + 100, heard: false });
});

test('a single click is not talking', () => {
    const r = endsAt([...quiet(10), 0.5, ...quiet(100)]);
    assert.equal(r.heard, false);
});

test('a steady noisy room is not talking, a voice over it is', () => {
    const room = n => Array(n).fill(0.04); // above the bare floor
    assert.equal(endsAt(room(100)).heard, false);
    assert.equal(endsAt([...room(10), ...talk(15), ...room(30)]).heard, true);
});

test('talking straight away still counts', () => {
    assert.equal(endsAt([...talk(20), ...quiet(20)]).heard, true);
});

test('voice: the reader’s English, then any English, better voices first', () => {
    const voices = [
        { name: 'Hindi', lang: 'hi-IN' }, { name: 'Basic US', lang: 'en-US' }, { name: 'Google US English', lang: 'en-US' },
        { name: 'Rishi', lang: 'en-IN' }, { name: 'Google UK English', lang: 'en_GB' },
    ];
    assert.equal(v.pickVoice(voices, 'en-IN').name, 'Rishi');
    assert.equal(v.pickVoice(voices, 'en-US').name, 'Google US English');
    assert.equal(v.pickVoice(voices, 'hi-IN').name, 'Rishi'); // answers are English: en-IN for a non-English browser
    assert.equal(v.pickVoice([{ name: 'Hindi', lang: 'hi-IN' }], 'en-IN'), undefined);
});
