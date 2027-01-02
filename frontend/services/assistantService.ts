import { apiCall as call, authHeaders, parseApiResponse } from './apiClient';
import { apiBase } from './workspace';
import type { Asked } from './meetingService';
import type { Recipe, SheetCard, SheetData } from '../sheetRules';

/** A question and its answer, with its photos (data URLs) the Excel sheets made for it and the ids of the artworks shown. */
export interface AskTurn extends Asked { photos?: string[]; sheets?: SheetCard[]; artworks?: string[] }
/** One step of an answer being made: a lookup, some words, an Excel sheet, artworks to show, or a problem. */
export type AskEvent = { step: string } | { text: string } | { sheet: SheetCard } | { artworks: string[] } | { error: string };
export interface ChatSummary { id: string; title: string; updatedAt: number }
export interface Chat extends ChatSummary { turns: AskTurn[] }

export const assistantService = {
    /** Asks, and reports the answer as it is written. Abort the signal to stop it. */
    async ask(question: string, photos: string[], history: AskTurn[], on: (e: AskEvent) => void, signal?: AbortSignal): Promise<void> {
        let res: Response;
        try {
            res = await fetch(`${apiBase()}/assistant/ask`, { method: 'POST', headers: authHeaders(), body: JSON.stringify({ question, photos, history }), signal });
        } catch (e) {
            if ((e as Error).name === 'AbortError') return;
            throw new Error('Cannot reach the server. Check your connection and try again.');
        }
        if (!res.ok || !res.body) return void await parseApiResponse(res); // throws the server's message
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '';
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                const lines = (buf + value).split('\n');
                buf = lines.pop() ?? '';
                for (const l of lines) if (l.trim()) on(JSON.parse(l) as AskEvent);
            }
        } catch (e) {
            if ((e as Error).name !== 'AbortError') throw new Error('The answer was cut off. Try again.');
        }
    },
    /** A spoken question as text; `live` while it is still being spoken. */
    async transcribe(audio: Blob, live = false): Promise<string> {
        const type = audio.type.split(';')[0] || 'audio/webm';
        return (await call<{ text: string }>(`/assistant/transcribe${live ? '/live' : ''}`, { method: 'POST', headers: { 'Content-Type': type }, body: audio })).text;
    },
    /** A sheet's rows, read now. */
    sheet: (recipe: Recipe) => call<SheetData>('/assistant/sheet', { method: 'POST', body: JSON.stringify({ recipe }) }),
    async chats(): Promise<ChatSummary[]> {
        return (await call<{ chats: ChatSummary[] }>('/assistant/chats')).chats;
    },
    chat: (id: string) => call<Chat>(`/assistant/chats/${encodeURIComponent(id)}`),
    save: (id: string, turns: AskTurn[]) => call<ChatSummary>(`/assistant/chats/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ turns }) }),
    remove: (id: string) => call<{ ok: true }>(`/assistant/chats/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    clear: () => call<{ ok: true }>('/assistant/chats', { method: 'DELETE' }),
};
