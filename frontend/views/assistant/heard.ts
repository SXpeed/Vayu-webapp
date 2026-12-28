// The words of a spoken question as they are heard, and what was put right on
// the way ("Raja" → "Raza"), for the screen to show. Kept free of the DOM so
// tests/assistantVoice.test.mjs can check it.

/** A word as it stands now; `was`: what it was first heard as, when that was something else. */
export interface Word { word: string; was?: string }

/** Capitals and punctuation don't count as a correction (marks are kept: Hindi vowels are marks). */
const plain = (s = '') => s.toLowerCase().replaceAll(/[^\p{L}\p{M}\p{N}]/gu, '');

/** The words now, lined up with the words before: each keeps what it was first heard as, and a changed one gains it. */
export function follow(before: readonly Word[], now: string): Word[] {
    const words = now.split(/\s+/).filter(Boolean);
    // kept[i][j]: the most words that can stay the same between before[i…] and words[j…].
    const kept = Array.from({ length: before.length + 1 }, () => new Array<number>(words.length + 1).fill(0));
    const same = (i: number, j: number) => plain(before[i].word) === plain(words[j]);
    for (let i = before.length - 1; i >= 0; i--) {
        for (let j = words.length - 1; j >= 0; j--) kept[i][j] = same(i, j) ? kept[i + 1][j + 1] + 1 : Math.max(kept[i + 1][j], kept[i][j + 1]);
    }
    // Not one word in common: heard afresh, so there is nothing to put right.
    if (!kept[0][0]) return words.map(word => ({ word }));
    const out: Word[] = [];
    let [i, j] = [0, 0];
    while (j < words.length) {
        const [oldFrom, newFrom] = [i, j];
        while (i < before.length && j < words.length && !same(i, j)) if (kept[i + 1][j] >= kept[i][j + 1]) i++; else j++;
        if (i === before.length || j === words.length) [i, j] = [before.length, words.length]; // nothing more in common
        out.push(...changed(before.slice(oldFrom, i), words.slice(newFrom, j)));
        if (j < words.length) out.push(marked(words[j++], before[i++].was));
    }
    return out;
}

/** The mark goes once a word is back to what was first heard. */
const marked = (word: string, was?: string): Word => (was && plain(was) !== plain(word) ? { word, was } : { word });

/** New words where the old ones didn't match, one for one; the last takes any old ones left over. */
function changed(old: readonly Word[], words: string[]): Word[] {
    // "SH Raza" written "S. H. Raza" is the same thing heard.
    if (plain(old.map(w => w.word).join('')) === plain(words.join(''))) return words.map(word => ({ word }));
    return words.map((word, k) => {
        const from = old.slice(k, k === words.length - 1 ? undefined : k + 1);
        // A word still being said only grows ("sal", "sales"): that corrects nothing.
        if (plain(word).startsWith(plain(from.map(w => w.word).join('')))) return marked(word, from[0]?.was);
        return marked(word, from.map(w => w.was ?? w.word).join(' '));
    });
}

/** Whether to show the marks with the question: some words were put right, not all of it heard afresh (in another language, say). */
export const putRight = (words: readonly Word[]): boolean => {
    const n = words.filter(w => w.was).length;
    return n > 0 && n * 2 <= words.length;
};
