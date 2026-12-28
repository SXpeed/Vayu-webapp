// The AI models the apps can use: the jobs that need one, and the AI service's
// own model list made small. Shared by the server (platform/aiSettings.ts) and
// the control centre (admin/AiPanel.tsx).

export const AI_JOBS = ['assistant', 'summary', 'meetings', 'transcribe'] as const;
export type AiJob = typeof AI_JOBS[number];
/** The model chosen for each job; a job left out uses the one set in wrangler.jsonc. */
export type AiModels = Partial<Record<AiJob, string>>;

export interface AiModel {
    id: string;
    name: string;
    /** US dollars per million tokens (one token is about ¾ of a word); null when the service doesn't say. */
    input: number | null;
    output: number | null;
    images: boolean;
    tools: boolean;
    speech: boolean;
    /** The day the service may switch it off, YYYY-MM-DD. */
    ends?: string;
}

type Raw = {
    id?: unknown; name?: unknown; expiration_date?: unknown; supported_parameters?: string[];
    pricing?: { prompt?: string; completion?: string }; architecture?: { input_modalities?: string[] };
};

/** A price per token, as the service writes it, per million tokens. */
const perMillion = (v?: string) => (v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 1e10) / 1e4);

/**
 * The service's model list (OpenAI-style, with OpenRouter's extra fields).
 * Left out: batch models (they answer hours later), free ones (their hosts may
 * keep what they are sent) and routers that pick a model themselves (a price
 * below zero). A service that doesn't say what a model can do is taken to say yes.
 */
export function readModels(raw: unknown, speech = false): AiModel[] {
    const data = (raw as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) return [];
    return (data as Raw[]).flatMap(m => {
        const id = typeof m?.id === 'string' ? m.id : '';
        const input = perMillion(m?.pricing?.prompt);
        if (!id || /:(batch|free)$/.test(id) || (!speech && input !== null && input <= 0)) return [];
        return [{
            id, name: typeof m.name === 'string' && m.name ? m.name : id,
            // Speech models are priced by the second, the minute or the token, and don't say which.
            input: speech ? null : input, output: speech ? null : perMillion(m.pricing?.completion),
            images: m.architecture?.input_modalities?.includes('image') ?? true,
            tools: m.supported_parameters?.includes('tools') ?? true,
            speech,
            ...(typeof m.expiration_date === 'string' ? { ends: m.expiration_date.slice(0, 10) } : {}),
        }];
    });
}

/** Ask AI looks things up and reads photos, so its model must do both. */
export const canDo = (job: AiJob, m: AiModel): boolean =>
    (job === 'transcribe' ? m.speech : !m.speech && (job !== 'assistant' || (m.tools && m.images)));

/** What each job typically reads and writes (tokens), to turn prices into something to compare. */
const TYPICAL: Record<Exclude<AiJob, 'transcribe'>, { reads: number; writes: number; times: number; unit: string }> = {
    assistant: { reads: 10_000, writes: 500, times: 1000, unit: '1,000 questions' },
    summary: { reads: 25_000, writes: 2_000, times: 100, unit: '100 one-hour meetings' },
    meetings: { reads: 15_000, writes: 12_000, times: 100, unit: '100 one-hour meetings' },
};

/** "about $1.25 for 1,000 questions"; '' when the price isn't known. */
export function typicalCost(job: AiJob, m: AiModel): string {
    if (job === 'transcribe' || m.input === null || m.output === null) return '';
    const t = TYPICAL[job];
    const dollars = (t.reads * m.input + t.writes * m.output) * t.times / 1e6;
    const shown = dollars < 10 ? dollars.toFixed(2) : Math.round(dollars).toLocaleString('en-US');
    return `about $${shown} for ${t.unit}`;
}
