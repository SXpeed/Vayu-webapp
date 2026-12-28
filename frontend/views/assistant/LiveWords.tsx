// The words of a spoken question while it is being said, each correction beside
// what was first heard. Chrome and Edge on a computer hear them themselves
// (free); anywhere else the recording so far is transcribed every few seconds.
import React, { useEffect, useRef, useState } from 'react';
import { assistantService } from '../../services/assistantService';
import { livePreviewSupported, useLivePreview } from '../meetings/useLivePreview';
import { follow, type Word } from './heard';

const EVERY_MS = 2500;
const KEEP = 4000; // characters: more than anyone says in one question

/** Words with their corrections: the first hearing struck out, then the right word. */
export const Words: React.FC<{ words: readonly Word[] }> = ({ words }) => (
    <>
        {words.map((w, i) => (
            <React.Fragment key={i}>
                {i > 0 && ' '}
                {w.was ? <><del className="opacity-60">{w.was}</del> <ins className="no-underline font-semibold text-[var(--neu-gold)]">{w.word}</ins></> : w.word}
            </React.Fragment>
        ))}
    </>
);

/** Mount one per question, `on` while it is spoken; `children` shows until the first word. `words` keeps the latest, to compare with the final text. */
export const LiveWords: React.FC<{ on: boolean; soFar: () => Blob | null; words: React.RefObject<Word[]>; children: React.ReactNode }> = ({ on, soFar, words, children }) => {
    const byBrowser = useLivePreview(on && livePreviewSupported, KEEP);
    const [bySpeechAi, setBySpeechAi] = useState('');
    useEffect(() => {
        if (!on || livePreviewSupported) return;
        let going = true;
        let timer: ReturnType<typeof setTimeout>;
        // shortcut: sends the whole recording each time, fine for a question under a minute; send only the new part if they get longer.
        const next = () => {
            timer = setTimeout(() => {
                const audio = soFar();
                if (!audio) return next();
                // Live words are optional: after a failure the question still gets its text at the end.
                assistantService.transcribe(audio, true).then(said => { if (going) { if (said) setBySpeechAi(said); next(); } }, () => {});
            }, EVERY_MS);
        };
        next();
        return () => { going = false; clearTimeout(timer); };
    }, [on, soFar]);

    const heard = byBrowser || bySpeechAi;
    const [shown, setShown] = useState<Word[]>([]);
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!heard) return;
        words.current = follow(words.current, heard);
        setShown(words.current);
    }, [heard, words]);
    useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [shown]); // the newest words stay in view

    return <div ref={box} className="max-h-32 overflow-y-auto no-scrollbar break-words">{shown.length ? <Words words={shown} /> : children}</div>;
};
