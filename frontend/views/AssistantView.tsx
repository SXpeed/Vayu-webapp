// Ask AI: questions about the workspace's data, typed or spoken, with photos,
// as a chat. The server (assistant.ts) answers from read-only lookups the
// person's role allows and streams the answer, with any Excel sheet it made;
// chats are saved per person (assistantChats.ts).
import { askConfirm } from '../components/askConfirm';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { ArrowUp, AudioLines, Check, Copy, History, ImagePlus, Loader2, Mic, Pencil, Plus, RefreshCw, Sparkles, Square, Table, Trash2, X, Inbox, Image, Clock, HandCoins, CalendarClock, ListTodo } from '../components/icons';
import { PageRoot, PageHeader, Button, GhostIconButton, PrimaryIconButton, Textarea } from '../components/ui';
import { ArtworkTile, ARTWORK_TILE_GRID } from '../components/ArtworkTile';
import { assistantService, type AskTurn, type ChatSummary } from '../services/assistantService';
import { usePhotoCapture } from '../hooks/usePhotoCapture';
import { useStickToBottom } from '../hooks/useStickToBottom';
import type { Artwork } from '../types';
import { readImage } from './billing/parts';
import { ImageViewer } from './chat/ImageViewer';
import { pickMime } from './meetings/recorder';
import { follow, putRight, type Word } from './assistant/heard';
import { LiveWords, Words } from './assistant/LiveWords';
import { Markdown } from './assistant/Markdown';
import { artworksIn, spoken } from './assistant/markdownBlocks';
import { SheetCard } from './assistant/SheetCard';
import { pauseDetector, pickVoice } from './assistant/voice';

/** Starter questions, each with the colour and icon of the page it is about. */
const EXAMPLES: { q: string; icon: React.ElementType; tint: string }[] = [
    { q: 'Status of the latest inquiries', icon: Inbox, tint: 'home-tint-blue' },
    { q: 'How much stock is available?', icon: Image, tint: 'home-tint-amber' },
    { q: 'Who checked in today?', icon: Clock, tint: 'home-tint-teal' },
    { q: 'Sales this month', icon: HandCoins, tint: 'home-tint-green' },
    { q: 'Who is on leave this week?', icon: CalendarClock, tint: 'home-tint-violet' },
    { q: 'What tasks are due this week?', icon: ListTodo, tint: 'home-tint-rose' },
    { q: 'Excel sheet of this month’s sales', icon: Table, tint: 'home-tint-green' },
];
/** What people ask about a photo most, one tap away once it is added. */
const PHOTO_ASKS = ['Which of our artworks is this?', 'Write a catalogue description of this', 'Read the text in this'];
/** Quick changes to the last answer: what the button says, and what is asked. */
const REFINE: [string, string][] = [['Shorter', 'Make that shorter.'], ['More detail', 'Give me more detail on that.'], ['As a table', 'Show that as a table.'], ['Excel sheet', 'Make that an Excel sheet.'], ['Simpler', 'Explain that more simply.']];
const MAX_QUESTION = 4000;
const MAX_SECONDS = 60;
const DAY_MS = 86_400_000;
const MAX_PHOTOS = 4; // with one question, and in the AI's view at once (the server's limit)
const KEPT_PHOTOS = 20; // in a saved chat, the newest
const MAX_TILES = 12;
type VoiceStep = 'listening' | 'hearing' | 'thinking' | 'speaking';
const VOICE_LABEL: Record<VoiceStep, string> = { listening: 'Listening…', hearing: 'Getting your words…', thinking: 'Finding the answer…', speaking: 'Speaking…' };
/** The question box's round buttons. */
const ROUND = 'w-9 h-9 shrink-0 rounded-full inline-flex items-center justify-center transition-colors active-scale disabled:opacity-30 disabled:pointer-events-none';
const GHOST = 'text-[var(--neu-text-dim)] hover:text-[var(--neu-text)] hover:bg-black/5 dark:hover:bg-white/10';

/** A photo as the AI gets it, and the small copy that is shown and saved.
 *  shortcut: a reopened chat has only the small one, too small for fine print; keep the photos in storage if people go back to them. */
interface Photo { full: string; small: string }
/** `heard`: a spoken question's words with the ones put right, shown until the page is left. */
interface Turn extends Omit<AskTurn, 'photos'> { photos?: Photo[]; heard?: Word[]; steps?: string[]; error?: string; stopped?: boolean }
type With = Pick<Turn, 'photos' | 'heard'>;

/** The answered turns as the server takes them, with only the newest `room` photos. */
function carry(turns: Turn[], room: number, copy: (p: Photo) => string): AskTurn[] {
    return turns.filter(t => t.a).reverse().map(({ q, a, photos = [], sheets, artworks }) => {
        const kept = photos.slice(0, Math.max(0, room));
        room -= kept.length;
        return { q, a, photos: kept.map(copy), sheets, artworks };
    }).reverse();
}

const newId = () => `chat_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
const when = (ms: number) => {
    const days = Math.floor((new Date().setHours(24, 0, 0, 0) - ms) / DAY_MS);
    if (days < 1) return 'Today';
    if (days < 2) return 'Yesterday';
    return days < 7 ? 'This week' : 'Earlier';
};

interface Recording {
    startedAt: number;
    /** Ends it; `discard` throws the sound away. */
    stop: (discard?: boolean) => void;
    /** The sound: null when nothing was said, or it was thrown away. */
    done: Promise<Blob | null>;
    /** The sound until now, while it goes on. */
    soFar: () => Blob | null;
}

/** Records one spoken question. With `untilPause` (an AudioContext made on a tap) it stops itself when the
 *  speaker pauses, and gives null if nothing was said. Throws a message to show if the mic can't be used. */
async function record(untilPause?: AudioContext): Promise<Recording> {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('This browser can’t record. Type the question instead.');
    let stream: MediaStream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
        throw new Error((e as Error).name === 'NotAllowedError' ? 'The microphone is blocked. Allow it in the browser’s site settings.' : 'No microphone was found.');
    }
    const mime = pickMime();
    const r = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32_000 } : undefined);
    const chunks: Blob[] = [];
    r.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    let discarded = false;
    const stop = (discard = false) => { discarded ||= discard; if (r.state !== 'inactive') r.stop(); };
    const limit = setTimeout(stop, MAX_SECONDS * 1000);
    const detector = untilPause && pauseDetector();
    const soFar = () => ((!detector || detector.heard) && chunks.length ? new Blob(chunks, { type: r.mimeType || mime || 'audio/webm' }) : null);
    let watch: ReturnType<typeof setInterval> | undefined;
    let source: MediaStreamAudioSourceNode | undefined;
    if (untilPause && detector) {
        source = untilPause.createMediaStreamSource(stream);
        const meter = untilPause.createAnalyser();
        meter.fftSize = 1024;
        source.connect(meter);
        const buf = new Float32Array(meter.fftSize);
        watch = setInterval(() => {
            meter.getFloatTimeDomainData(buf);
            if (detector.push(Math.sqrt(buf.reduce((sum, v) => sum + v * v, 0) / buf.length), Date.now())) stop();
        }, 100);
    }
    const done = new Promise<Blob | null>(resolve => {
        r.onstop = () => {
            clearTimeout(limit);
            clearInterval(watch);
            source?.disconnect();
            stream.getTracks().forEach(t => t.stop());
            resolve(discarded ? null : soFar());
        };
    });
    r.start(1000); // in pieces, so the words so far can be read while it goes on
    return { startedAt: Date.now(), stop, done, soFar };
}

/** Reads an answer aloud with the browser's own voice (free), a sentence at a time: Chrome cuts long ones short.
 *  Resolves when it finishes or is cancelled. */
const speak = (md: string) => new Promise<void>(resolve => {
    const parts = spoken(md);
    if (!parts.length) return resolve();
    speechSynthesis.cancel();
    const voice = pickVoice(speechSynthesis.getVoices(), navigator.language);
    // Kept referenced: Chrome can drop an utterance's `end` event once it is garbage-collected.
    const queue = parts.map(p => {
        const u = new SpeechSynthesisUtterance(p);
        if (voice) { u.voice = voice; u.lang = voice.lang; }
        speechSynthesis.speak(u);
        return u;
    });
    let finished = false;
    const finish = () => { if (!finished) { finished = true; clearInterval(check); queue.length = 0; resolve(); } };
    queue.at(-1)!.onend = finish;
    queue.at(-1)!.onerror = finish;
    // Backstop for browsers that never fire `end`: done once nothing is speaking or waiting.
    const check = setInterval(() => { if (!speechSynthesis.speaking && !speechSynthesis.pending) finish(); }, 1000);
});

const CopyButton: React.FC<{ text: string }> = ({ text }) => {
    const [done, setDone] = useState(false);
    const copy = () => navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => toast.error('Couldn’t copy. Select the text instead.'));
    return (
        <button type="button" onClick={() => { void copy(); }} className="neu-pill text-[12px] inline-flex items-center gap-1" aria-label="Copy the answer">
            {done ? <Check size={14} /> : <Copy size={14} />}{done ? 'Copied' : 'Copy'}
        </button>
    );
};

/** A question with its photos, editable: a new wording asks again from there. */
const Question: React.FC<{ turn: Turn; canEdit: boolean; onAsk: (q: string) => void; onView: (p: Photo) => void }> = ({ turn: { q, photos = [], heard }, canEdit, onAsk, onView }) => {
    const [draft, setDraft] = useState<string | null>(null);
    if (draft !== null) {
        return (
            <form className="ml-auto w-full max-w-[85%] space-y-2" onSubmit={e => { e.preventDefault(); if (draft.trim()) { onAsk(draft.trim()); setDraft(null); } }}>
                <Textarea value={draft} onChange={e => setDraft(e.target.value)} rows={3} maxLength={MAX_QUESTION} aria-label="Edit your question" className="w-full" autoFocus />
                <p className="text-[12px] text-[var(--neu-text-dim)]">Asking again replaces this answer and anything after it.</p>
                <div className="flex justify-end gap-2">
                    <Button type="button" onClick={() => setDraft(null)}>Cancel</Button>
                    <Button type="submit" variant="primary" disabled={!draft.trim()}>Ask again</Button>
                </div>
            </form>
        );
    }
    return (
        <div className="group flex justify-end items-start gap-1.5">
            {canEdit && (
                <button type="button" onClick={() => setDraft(q)} className="mt-1.5 p-1.5 rounded-full text-[var(--neu-text-dim)] opacity-100 lg:opacity-0 lg:group-hover:opacity-100 focus:opacity-100" aria-label="Edit this question">
                    <Pencil size={14} />
                </button>
            )}
            <div className="max-w-[85%] rounded-2xl rounded-tr-md px-3.5 py-2 text-[14px] whitespace-pre-wrap bg-gold-500/15 dark:bg-gold-400/15">
                {photos.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1 pb-1.5">
                        {photos.map((p, i) => (
                            <button key={i} type="button" onClick={() => onView(p)} className="active-scale" aria-label={`Open photo ${i + 1}`}>
                                <img src={p.small} alt="" className="w-24 h-24 rounded-xl object-cover" />
                            </button>
                        ))}
                    </div>
                )}
                <p>{heard ? <Words words={heard} /> : q}</p>
            </div>
        </div>
    );
};

export const AssistantView: React.FC<{ onBack?: () => void; artworks: Artwork[]; onArtworkClick: (a: Artwork) => void }> = ({ onBack, artworks, onArtworkClick }) => {
    const [chats, setChats] = useState<ChatSummary[]>([]);
    const [chatId, setChatId] = useState<string | null>(null);
    const [turnsState, setTurnsState] = useState<Turn[]>([]);
    const turns = turnsState;
    const turnsRef = useRef<Turn[]>([]);
    const setTurns = useCallback((f: (t: Turn[]) => Turn[]) => { turnsRef.current = f(turnsRef.current); setTurnsState(turnsRef.current); }, []);
    const [question, setQuestion] = useState('');
    const [voice, setVoice] = useState<VoiceStep | null>(null);
    const [busy, setBusy] = useState(false);
    const [opening, setOpening] = useState(false);
    const [showHistory, setShowHistory] = useState(false);
    const stopRef = useRef<AbortController | null>(null);
    const boxRef = useRef<HTMLTextAreaElement>(null);
    // The box grows with what is typed (wrapped lines too), up to its max height.
    useEffect(() => {
        const box = boxRef.current;
        if (!box) return;
        box.style.height = 'auto';
        box.style.height = `${box.scrollHeight}px`;
    }, [question, voice]);
    const { scrollerRef, contentRef, scrollToLatest } = useStickToBottom(chatId ?? 'new');

    const [photos, setPhotos] = useState<Photo[]>([]);
    const [viewing, setViewing] = useState<Photo | null>(null);
    const [dropping, setDropping] = useState(false);
    const addPhotos = async (files: File[]) => {
        const images = files.filter(f => f.type.startsWith('image/'));
        if (!images.length) return toast.error('Only photos can be added here.');
        const room = MAX_PHOTOS - photos.length;
        if (images.length > room) toast(`Up to ${MAX_PHOTOS} photos with one question.`);
        for (const f of images.slice(0, room)) {
            try {
                // 1568 px is as much as the AI models look at.
                const photo = { full: await readImage(f, 1568), small: await readImage(f, 320) };
                setPhotos(p => [...p, photo].slice(0, MAX_PHOTOS));
            } catch { toast.error('That photo couldn’t be read. Try a JPEG or PNG.'); }
        }
    };
    const { openGallery, inputs } = usePhotoCapture(files => { void addPhotos(files); }, { multiple: true });
    const byCode = useMemo(() => new Map(artworks.map(a => [a.customId.trim().toLowerCase(), a])), [artworks]);
    const byId = useMemo(() => new Map(artworks.map(a => [a.id, a])), [artworks]);

    /** Voice chat (back and forth), not one spoken question. */
    const [talking, setTalking] = useState(false);
    const [rec, setRec] = useState<Recording | null>(null);
    const liveWords = useRef<Word[]>([]);
    const voiceOn = useRef(false);
    const micOpen = useRef(false);
    const voiceRec = useRef<Recording | null>(null);
    const endVoice = useCallback(() => {
        voiceOn.current = false;
        voiceRec.current?.stop(true);
        stopRef.current?.abort();
        if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    }, []);

    useEffect(() => {
        assistantService.chats().then(setChats, () => toast.error('Couldn’t load your past chats.'));
        // Leaving the app (or locking the phone) ends voice chat: it can't listen in the background.
        const hidden = () => { if (document.hidden && voiceOn.current) endVoice(); };
        document.addEventListener('visibilitychange', hidden);
        return () => { document.removeEventListener('visibilitychange', hidden); endVoice(); }; // also stops any answer being written
    }, [endVoice]);

    /** Asks `q` as turn `at`: a new question (at the end), an edited one, or the same one again. */
    const run = async (at: number, q: string, { photos: seen = [], heard }: With = {}) => {
        if (busy || !q.trim()) return;
        // The photos asked about last stay in the AI's view, so "and what medium is it?" works.
        const history = carry(turnsRef.current.slice(0, at), MAX_PHOTOS - seen.length, p => p.full);
        setTurns(t => [...t.slice(0, at), { q, a: '', steps: [], photos: seen, heard }]);
        const patch = (p: Partial<Turn> | ((t: Turn) => Partial<Turn>)) => setTurns(t => t.map((x, i) => (i === at ? { ...x, ...(typeof p === 'function' ? p(x) : p) } : x)));
        setBusy(true);
        scrollToLatest();
        const stop = new AbortController();
        stopRef.current = stop;
        try {
            await assistantService.ask(q, seen.map(p => p.full), history, e => {
                if ('text' in e) patch(x => ({ a: x.a + e.text }));
                else if ('step' in e) patch(x => ({ steps: [...(x.steps ?? []), e.step] }));
                else if ('sheet' in e) patch(x => ({ sheets: [...(x.sheets ?? []), e.sheet] }));
                else if ('artworks' in e) patch(x => ({ artworks: [...(x.artworks ?? []), ...e.artworks] }));
                else patch({ error: e.error });
            }, stop.signal);
            if (stop.signal.aborted) patch({ stopped: true });
        } catch (e) {
            patch({ error: (e as Error).message || 'That didn’t work. Try again.' });
        } finally {
            setBusy(false);
            stopRef.current = null;
        }
        const keep = carry(turnsRef.current, KEPT_PHOTOS, p => p.small);
        if (!keep.length) return;
        const id = chatId ?? newId();
        setChatId(id);
        try {
            const saved = await assistantService.save(id, keep);
            setChats(c => [saved, ...c.filter(x => x.id !== id)]);
        } catch (e) {
            toast.error(`This chat wasn’t saved: ${(e as Error).message}`);
        }
    };

    /** Asks what was typed or said, with the photos beside the box. */
    const send = async (words: string, heard?: Word[]) => {
        const q = words.trim() || (photos.length > 1 ? 'What is in these photos?' : photos.length ? 'What is in this photo?' : '');
        if (busy || !q) return;
        setPhotos([]);
        await run(turnsRef.current.length, q, { photos, heard });
    };
    // Recording outlives renders, so it asks through the latest `send` (current photos, chat id and busy state).
    const sendRef = useRef(send);
    useEffect(() => { sendRef.current = send; });

    /** A question being recorded, as text, with the words put right on the way. Null when nothing was said or it was thrown away. */
    const hear = async (r: Recording): Promise<{ q: string; heard?: Word[] } | null> => {
        liveWords.current = [];
        voiceRec.current = r;
        setRec(r);
        setVoice('listening');
        const sound = await r.done;
        voiceRec.current = null;
        if (!sound) return null;
        setVoice('hearing');
        const q = (await assistantService.transcribe(sound)).trim();
        const heard = follow(liveWords.current, q);
        return { q, heard: putRight(heard) ? heard : undefined };
    };

    /** One spoken question: tap to talk, tap again to ask. */
    const askByVoice = async () => {
        if (micOpen.current) return; // a second tap while the mic starts would record twice
        micOpen.current = true;
        let said: Awaited<ReturnType<typeof hear>> = null;
        try {
            said = await hear(await record());
            if (said && !said.q) toast.error('Nothing was heard. Try again a little closer.');
        } catch (e) {
            toast.error((e as Error).message || 'That didn’t work. Try again.');
        } finally { micOpen.current = false; setVoice(null); }
        if (said?.q) await sendRef.current(said.q, said.heard);
    };

    /** Voice chat: listen, ask, read the answer aloud, listen again, until ended or nothing is said. */
    const talk = async () => {
        if (voiceOn.current) return;
        if (typeof speechSynthesis === 'undefined' || typeof AudioContext === 'undefined') return toast.error('This browser can’t talk back. Use the mic button instead.');
        // Both made on the tap: iOS keeps audio and speech silent unless they start from one.
        const audio = new AudioContext();
        speechSynthesis.speak(new SpeechSynthesisUtterance(''));
        speechSynthesis.getVoices(); // starts Chrome loading its voices
        voiceOn.current = true;
        setTalking(true);
        // Keep the phone's screen on while talking; not every browser allows it.
        const awake = await navigator.wakeLock?.request('screen').catch(() => null);
        try {
            while (voiceOn.current) {
                const said = await hear(await record(audio));
                if (!voiceOn.current) break;
                if (!said) { toast('Voice chat ended: nothing was heard.'); break; }
                if (!said.q) continue;
                setVoice('thinking');
                await sendRef.current(said.q, said.heard);
                const answer = turnsRef.current.at(-1)?.a;
                if (!voiceOn.current || !answer) break; // an error shows in the chat
                setVoice('speaking');
                await speak(answer);
            }
        } catch (e) {
            toast.error((e as Error).message || 'Voice chat stopped.');
        } finally {
            voiceOn.current = false;
            voiceRec.current = null;
            setVoice(null);
            setTalking(false);
            void audio.close();
            void awake?.release();
        }
    };

    const startNew = () => {
        endVoice();
        stopRef.current?.abort();
        setChatId(null);
        setTurns(() => []);
        setShowHistory(false);
    };

    const open = async (id: string) => {
        if (busy) return;
        setShowHistory(false);
        setOpening(true);
        try {
            const c = await assistantService.chat(id);
            setChatId(c.id);
            setTurns(() => c.turns.map(t => ({ ...t, photos: t.photos?.map(p => ({ full: p, small: p })) })));
        } catch (e) {
            toast.error((e as Error).message || 'Couldn’t open that chat.');
        } finally { setOpening(false); }
    };

    const remove = async (c: ChatSummary) => {
        if (!(await askConfirm(`Delete the chat “${c.title}”?`, { confirm: 'Delete', danger: true }))) return;
        try {
            await assistantService.remove(c.id);
            setChats(list => list.filter(x => x.id !== c.id));
            if (c.id === chatId) startNew();
        } catch (e) { toast.error((e as Error).message || 'Couldn’t delete that chat.'); }
    };

    const clearAll = async () => {
        if (!(await askConfirm('Delete all your Ask AI chats? This can’t be undone.', { confirm: 'Delete', danger: true }))) return;
        try {
            await assistantService.clear();
            setChats([]);
            startNew();
            toast.success('Chat history cleared');
        } catch (e) { toast.error((e as Error).message || 'Couldn’t clear the history.'); }
    };

    const ask = () => { if (!busy) { setQuestion(''); void send(question); } };
    let voiceLabel = voice ? VOICE_LABEL[voice] : '';
    if (voice === 'listening') voiceLabel = talking ? 'Listening… pause to send' : 'Listening… say your question';
    let placeholder = turns.length ? 'Ask a follow-up…' : 'Ask anything about your gallery…';
    if (photos.length) placeholder = photos.length > 1 ? 'Ask about these photos…' : 'Ask about this photo…';
    const last = turns.length - 1;
    const groups = chats.reduce<[string, ChatSummary[]][]>((g, c) => {
        const label = when(c.updatedAt);
        if (g.at(-1)?.[0] === label) g.at(-1)![1].push(c); else g.push([label, [c]]);
        return g;
    }, []);

    return (
        <PageRoot width="full">
            <PageHeader title="Ask AI" subtitle="Stock, inquiries, sales, billing, attendance, the roster and more" onBack={onBack}
                actions={<>
                    <span className="lg:hidden"><GhostIconButton onClick={() => setShowHistory(s => !s)} label={showHistory ? 'Back to the chat' : 'Past chats'} icon={<History size={16} />} /></span>
                    <PrimaryIconButton onClick={startNew} label="New chat" icon={<Plus size={16} />} disabled={!turns.length && !busy} />
                </>} />
            <div className="flex-1 min-h-0 flex text-[var(--neu-text)]">
                {/* Past chats: beside the chat on desktop, in its place on a phone. */}
                <aside aria-label="Past chats" className={`${showHistory ? 'flex' : 'hidden'} lg:flex flex-col w-full lg:w-72 shrink-0 min-h-0 lg:border-r border-black/5 dark:border-white/10`}>
                    <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-3 lg:px-4 pt-2 pb-[calc(6rem+var(--safe-bottom-ui))] lg:pb-4 space-y-4">
                        {!chats.length && <p className="text-[13px] text-[var(--neu-text-dim)] px-2 pt-2">Your chats will show here.</p>}
                        {groups.map(([label, list]) => (
                            <section key={label}>
                                <h3 className="px-2 pb-1 text-[13px] text-[var(--neu-text-dim)]">{label}</h3>
                                <ul className="space-y-0.5">
                                    {list.map(c => (
                                        <li key={c.id} className={`group flex items-center rounded-xl ${c.id === chatId ? 'bg-black/5 dark:bg-white/10' : 'hover:bg-black/5 dark:hover:bg-white/5'}`}>
                                            <button type="button" onClick={() => { void open(c.id); }} className="flex-1 min-w-0 text-left px-2 py-2 text-[13px] truncate" aria-current={c.id === chatId ? 'true' : undefined}>{c.title}</button>
                                            <button type="button" onClick={() => { void remove(c); }} className="p-2 text-[var(--neu-text-dim)] opacity-100 lg:opacity-0 lg:group-hover:opacity-100 focus:opacity-100" aria-label={`Delete the chat “${c.title}”`}>
                                                <Trash2 size={14} />
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        ))}
                        {chats.length > 0 && (
                            <Button type="button" variant="danger" block onClick={() => { void clearAll(); }} icon={<Trash2 size={14} />}>Clear all history</Button>
                        )}
                    </div>
                </aside>

                <section aria-label="Chat" className={`${showHistory ? 'hidden' : 'flex'} lg:flex flex-1 min-w-0 min-h-0 flex-col`}
                    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } }}
                    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}
                    onDrop={e => { setDropping(false); if (e.dataTransfer.files.length) { e.preventDefault(); void addPhotos([...e.dataTransfer.files]); } }}>
                    <div ref={scrollerRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar neu-scroll-fade px-3 lg:px-4 pt-3">
                        <div ref={contentRef} className="max-w-3xl mx-auto space-y-5 pb-4" aria-busy={busy}>
                            {opening && <p className="flex justify-center pt-10"><Loader2 size={20} className="animate-spin text-[var(--neu-text-dim)]" aria-label="Opening the chat" /></p>}
                            {!opening && !turns.length && (
                                <div className="pt-8 lg:pt-16 text-center space-y-5">
                                    <span className="hidden sm:inline-flex w-14 h-14 rounded-2xl items-center justify-center home-tint-violet"><Sparkles size={26} /></span>
                                    <div>
                                        <h2 className="text-[20px] font-serif">What would you like to know?</h2>
                                        <p className="mt-1 text-[13px] text-[var(--neu-text-dim)]">Ask in your own words, add a photo, tap the mic and say it, or tap <AudioLines size={14} className="inline -mt-0.5" aria-label="voice chat" /> to talk back and forth.</p>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        {[...EXAMPLES.map(e => ({ ...e, go: () => { void run(0, e.q); } })), { q: 'Find an artwork from a photo', icon: ImagePlus, tint: 'home-tint-amber', go: openGallery }].map(({ q, icon: Icon, tint, go }) => (
                                            <button key={q} type="button" onClick={go} className="home-glass rounded-2xl px-3 py-2.5 text-[13px] text-left flex items-center gap-3 active-scale">
                                                <span className={`w-8 h-8 shrink-0 rounded-[10px] flex items-center justify-center ${tint}`}><Icon size={16} /></span>
                                                {q}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                            {!opening && turns.map((t, i) => {
                                const live = busy && i === last;
                                // The ones the AI chose to show first, then any others it named.
                                const named = live ? [] : [...new Set([...(t.artworks ?? []).flatMap(id => byId.get(id) ?? []), ...artworksIn(t.a, byCode)])].slice(0, MAX_TILES);
                                return (
                                    <div key={`${i}-${t.q}`} className="space-y-2.5">
                                        <Question turn={t} canEdit={!busy} onAsk={q => { void run(i, q, { photos: t.photos }); }} onView={setViewing} />
                                        <div className="flex gap-2.5">
                                            <span className="mt-0.5 shrink-0 w-7 h-7 rounded-[9px] inline-flex items-center justify-center home-tint-violet" aria-hidden><Sparkles size={14} /></span>
                                            <div className="flex-1 min-w-0 space-y-2">
                                                {live && !t.a && (
                                                    <ul className="space-y-1 text-[13px] text-[var(--neu-text-dim)]">
                                                        {(t.steps ?? []).map((s, j) => <li key={`${j}-${s}`} className="flex items-center gap-2"><Check size={14} />{s}</li>)}
                                                        <li className="flex items-center gap-2"><Loader2 size={14} className="animate-spin" />{t.steps?.length ? 'Writing the answer…' : 'Thinking…'}</li>
                                                    </ul>
                                                )}
                                                {t.a && <Markdown text={t.a} />}
                                                {t.sheets?.map((s, j) => <SheetCard key={j} card={s} />)}
                                                {named.length > 0 && <div className={named.length > 1 ? ARTWORK_TILE_GRID : 'max-w-72'}>{named.map((a, j) => <ArtworkTile key={a.id} art={a} index={j} onOpen={() => onArtworkClick(a)} />)}</div>}
                                                {t.stopped && <p className="text-[12px] text-[var(--neu-text-dim)]">Stopped.</p>}
                                                {t.error && <p role="alert" className="text-[13px] text-red-600 dark:text-red-400">{t.error}</p>}
                                                {!live && (t.a || t.error) && (
                                                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                                                        {t.a && <CopyButton text={t.a} />}
                                                        {i === last && (
                                                            <button type="button" onClick={() => { void run(i, t.q, t); }} className="neu-pill text-[12px] inline-flex items-center gap-1" aria-label="Ask the same question again">
                                                                <RefreshCw size={14} />Regenerate
                                                            </button>
                                                        )}
                                                        {i === last && t.a && REFINE.map(([label, ask]) => (
                                                            <button key={label} type="button" onClick={() => { void run(turns.length, ask); }} className="neu-pill text-[12px]">{label}</button>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    <div className="px-3 lg:px-4 pt-1.5 pb-[calc(6rem+var(--safe-bottom-ui))] lg:pb-3">
                        {photos.length > 0 && !question.trim() && !voice && !busy && (
                            <div className="max-w-3xl mx-auto flex flex-wrap gap-1.5 pb-2">
                                {PHOTO_ASKS.map(q => <button key={q} type="button" onClick={() => { void send(q); }} className="neu-pill text-[12px]">{q}</button>)}
                            </div>
                        )}
                        <div className={`max-w-3xl mx-auto rounded-3xl home-glass p-1.5 focus-within:border-[var(--ink-focus)] transition-colors ${dropping ? 'border-[var(--neu-gold)]' : ''}`}>
                            {photos.length > 0 && (
                                <ul className="flex gap-2.5 px-2 pt-2 pb-2.5" aria-label="Photos to ask about">
                                    {photos.map((p, i) => (
                                        <li key={i} className="relative">
                                            <button type="button" onClick={() => setViewing(p)} className="block" aria-label={`Open photo ${i + 1}`}><img src={p.small} alt="" className="w-16 h-16 rounded-xl object-cover" /></button>
                                            <button type="button" onClick={() => setPhotos(list => list.filter(x => x !== p))} className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-black/75 text-white inline-flex items-center justify-center" aria-label={`Remove photo ${i + 1}`}><X size={12} /></button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {voice ? (
                                <div className="flex items-end gap-2 pl-2.5">
                                    <span className="h-9 inline-flex items-center" aria-hidden>
                                        {voice === 'hearing' ? <Loader2 size={18} className="animate-spin text-[var(--neu-text-dim)]" /> : <AudioLines size={18} className={voice === 'listening' ? 'text-red-600 animate-pulse' : 'text-[var(--neu-text-dim)]'} />}
                                    </span>
                                    <span role="status" className="sr-only">{voiceLabel}</span>
                                    <div className="flex-1 min-w-0 self-center py-1 text-[16px] lg:text-[14px] leading-6">
                                        {rec && (voice === 'listening' || voice === 'hearing')
                                            ? <LiveWords key={rec.startedAt} on={voice === 'listening'} soFar={rec.soFar} words={liveWords}><span aria-hidden className="text-[var(--neu-text-dim)]">{voiceLabel}</span></LiveWords>
                                            : <span aria-hidden>{voiceLabel}</span>}
                                    </div>
                                    {voice === 'listening' && talking && <button type="button" onClick={() => rec?.stop()} className="neu-pill text-[12px] self-center">Send now</button>}
                                    {voice === 'listening' && !talking && <>
                                        <button type="button" onClick={() => rec?.stop(true)} className={`${ROUND} ${GHOST}`} aria-label="Throw this away" title="Throw this away"><X size={18} /></button>
                                        <button type="button" onClick={() => rec?.stop()} className={`${ROUND} neu-accent`} aria-label="Stop and ask" title="Stop and ask" autoFocus><ArrowUp size={18} /></button>
                                    </>}
                                    {voice === 'speaking' && <button type="button" onClick={() => speechSynthesis.cancel()} className="neu-pill text-[12px] self-center">Skip</button>}
                                    {talking && <button type="button" onClick={endVoice} className={`${ROUND} bg-red-600 text-white`} aria-label="End voice chat"><X size={16} /></button>}
                                </div>
                            ) : (
                                <form className="flex flex-wrap lg:flex-nowrap items-end gap-1" onSubmit={e => { e.preventDefault(); ask(); }}>
                                    {/* 16px on phones: smaller text makes iOS zoom in on focus. There it has a row of its own. */}
                                    <textarea ref={boxRef} value={question} onChange={e => setQuestion(e.target.value)} rows={1} maxLength={MAX_QUESTION}
                                        placeholder={placeholder} aria-label="Your question"
                                        className="order-first lg:order-1 w-full lg:w-auto lg:flex-1 min-w-0 self-center resize-none bg-transparent px-2.5 py-1 max-h-40 text-[16px] lg:text-[14px] leading-6 text-[var(--neu-text)] placeholder:text-[var(--neu-text-dim)] focus-visible:outline-none"
                                        onPaste={e => {
                                            // Text copied from Excel or Word comes with a picture of itself: the text is what was meant.
                                            const files = e.clipboardData.getData('text/plain') ? [] : [...e.clipboardData.files];
                                            if (files.length) { e.preventDefault(); void addPhotos(files); }
                                        }}
                                        onKeyDown={e => {
                                            // Enter asks; Shift+Enter starts a new line.
                                            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(); }
                                        }} />
                                    <button type="button" disabled={photos.length >= MAX_PHOTOS} onClick={openGallery} className={`${ROUND} ${GHOST} mr-auto lg:mr-0`} aria-label="Add a photo" title="Add a photo"><ImagePlus size={18} /></button>
                                    <button type="button" disabled={busy} onClick={() => { void askByVoice(); }} className={`${ROUND} ${GHOST} lg:order-2`} aria-label="Ask by voice" title="Ask by voice"><Mic size={18} /></button>
                                    <button type="button" disabled={busy} onClick={() => { void talk(); }} className={`${ROUND} ${GHOST} lg:order-2`} aria-label="Voice chat: talk and hear the answers" title="Voice chat"><AudioLines size={18} /></button>
                                    {busy
                                        ? <button type="button" onClick={() => stopRef.current?.abort()} className={`${ROUND} bg-red-600 text-white lg:order-2`} aria-label="Stop the answer"><Square size={14} fill="currentColor" /></button>
                                        : <button type="submit" disabled={!question.trim() && !photos.length} className={`${ROUND} neu-accent lg:order-2`} aria-label="Ask"><ArrowUp size={18} /></button>}
                                </form>
                            )}
                        </div>
                        <p className="max-w-3xl mx-auto mt-1.5 text-center text-[12px] text-[var(--neu-text-dim)]">
                            <span className="hidden sm:inline">It only reads what your role can see. </span>AI can make mistakes: check important numbers.
                        </p>
                    </div>
                </section>
            </div>
            {inputs}
            {viewing && <ImageViewer image={{ url: viewing.full, name: 'photo.jpg', caption: 'Photo' }} onClose={() => setViewing(null)} />}
        </PageRoot>
    );
};
