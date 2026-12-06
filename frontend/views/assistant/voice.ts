// Ask AI voice chat: deciding when a spoken question is over, and which browser voice reads
// the answers. Kept free of the DOM so tests/assistantVoice.test.mjs can check them.

export const PAUSE_MS = 1300; // this long quiet after talking sends the question
export const NO_WORDS_MS = 8000; // this long with no talking ends voice chat
const FLOOR = 0.02; // quietest mic level (RMS) that can count as talking
const ABOVE_NOISE = 3; // talking is this many times louder than the room
const MIN_TALK_TICKS = 2; // a click or cough (one loud tick) isn't talking

/** Fed mic levels (RMS, 0–1) every ~100 ms; says when the question is over. The room's noise
 *  is followed as a slow-rising minimum, so a noisy gallery doesn't count as talking. */
export function pauseDetector() {
    let start: number | undefined;
    let noise: number | undefined;
    let loudAt = 0;
    let loudTicks = 0;
    return {
        /** True once the speaker has paused after talking, or never talked. */
        push(level: number, now: number): boolean {
            start ??= now;
            // Starts no higher than the floor, so talking from the first moment isn't taken as the room.
            if (noise === undefined) noise = Math.min(level, FLOOR);
            else noise = level < noise ? level : noise + (level - noise) * 0.01;
            if (level > Math.max(FLOOR, noise * ABOVE_NOISE)) { loudTicks++; loudAt = now; }
            return this.heard ? now - loudAt > PAUSE_MS : now - start > NO_WORDS_MS;
        },
        get heard() { return loudTicks >= MIN_TALK_TICKS; },
    };
}

interface VoiceLike { lang: string; name: string }

/** The voice for answers: the reader's own English (en-IN, en-US…) first, then any English;
 *  among those, the better-sounding network voices. Undefined leaves the browser's default. */
export function pickVoice<V extends VoiceLike>(voices: readonly V[], language: string): V | undefined {
    const want = (/^en\b/i.test(language) ? language : 'en-IN').toLowerCase();
    const score = (v: V) => {
        const lang = v.lang.replace('_', '-').toLowerCase();
        if (!lang.startsWith('en')) return 0;
        return (lang === want ? 4 : 2) + (/natural|neural|enhanced|premium|google/i.test(v.name) ? 1 : 0);
    };
    let best: V | undefined;
    for (const v of voices) if (score(v) > (best ? score(best) : 0)) best = v;
    return best;
}
