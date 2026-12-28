// Which AI model does each job (Ask AI, meeting summaries, other meeting work,
// speech to text), chosen in the control centre for every organization: the AI
// bill is the platform's. The service, its key and the models used until one is
// chosen are set in wrangler.jsonc (docs/MEETINGS.md).

import { AI_JOBS, canDo, readModels, type AiJob, type AiModel, type AiModels } from '../aiModels';
import type { Env } from '../workerEnv';
import { auditStmt } from './audit';
import { OrgError, type Actor } from './orgs';

export interface AiTarget { url: string; key: string; model: string }

const KEY = 'ai_models';
const CHOSEN_MS = 30_000;
const LIST_MS = 60 * 60_000;
let chosen: { at: number; value: AiModels } | null = null;
let listed: { at: number; from: string; value: AiModel[] } | null = null;

const noTrailingSlash = (url: string) => (url.endsWith('/') ? url.slice(0, -1) : url);

/** The AI service, and the one for speech to text (the same unless another is set). */
function services(env: Env) {
  const text = { url: noTrailingSlash(env.MEETING_AI_URL ?? ''), key: env.MEETING_AI_KEY ?? '' };
  return { text, speech: { url: noTrailingSlash(env.MEETING_TRANSCRIBE_URL ?? '') || text.url, key: env.MEETING_TRANSCRIBE_KEY || text.key } };
}

const defaults = (env: Env): AiModels => ({
  assistant: env.MEETING_TEXT_MODEL,
  summary: env.MEETING_SUMMARY_MODEL || env.MEETING_TEXT_MODEL,
  meetings: env.MEETING_TEXT_MODEL,
  transcribe: env.MEETING_TRANSCRIBE_MODEL,
});

async function readChosen(db: D1Database): Promise<AiModels> {
  const row = await db.prepare('SELECT value FROM platform_settings WHERE key = ?').bind(KEY).first<{ value: string }>();
  return row ? JSON.parse(row.value) as AiModels : {};
}

/** The models chosen in the control centre; a change reaches every isolate within CHOSEN_MS. */
async function chosenModels(env: Env): Promise<AiModels> {
  if (!env.PLATFORM_DB || (chosen && Date.now() - chosen.at < CHOSEN_MS)) return chosen?.value ?? {};
  try {
    chosen = { at: Date.now(), value: await readChosen(env.PLATFORM_DB) };
  } catch (e) {
    // AI goes on with the last known choice, or the defaults.
    console.error('Reading the chosen AI models failed', e);
  }
  return chosen?.value ?? {};
}

const targetFor = (env: Env, job: AiJob, model: string | undefined): AiTarget | null => {
  const s = services(env)[job === 'transcribe' ? 'speech' : 'text'];
  return s.url && s.key && model ? { ...s, model } : null;
};

/** The service and model for each job; null where AI isn't set up. */
export async function aiTargets(env: Env): Promise<Record<AiJob, AiTarget | null>> {
  const models = { ...defaults(env), ...await chosenModels(env) };
  return Object.fromEntries(AI_JOBS.map(job => [job, targetFor(env, job, models[job])])) as Record<AiJob, AiTarget | null>;
}

export async function getAiSettings(env: Env) {
  return { chosen: await chosenModels(env), defaults: defaults(env), ready: !!targetFor(env, 'assistant', 'any') };
}

/** Every model the AI service offers for these jobs, read from it at most once an hour. */
export async function listAiModels(env: Env): Promise<AiModel[]> {
  const { text, speech } = services(env);
  if (!text.url || !text.key) throw new OrgError(503, 'ai_not_set_up', 'AI is not set up yet: add the MEETING_AI_KEY secret first.');
  const from = `${text.url} ${speech.url}`;
  if (listed?.from === from && Date.now() - listed.at < LIST_MS) return listed.value;
  const read = async (s: { url: string; key: string }, query: string) => {
    const res = await fetch(`${s.url}/models${query}`, { headers: { Authorization: `Bearer ${s.key}` }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    const models = res?.ok ? readModels(await res.json().catch(() => null), !!query) : [];
    if (!models.length) throw new OrgError(502, 'ai_list_failed', 'The AI service’s list of models could not be loaded. Try again in a minute.');
    return models;
  };
  const value = (await Promise.all([read(text, ''), read(speech, '?output_modalities=transcription')])).flat();
  listed = { at: Date.now(), from, value };
  return value;
}

// Less than half a second of a hummed note, recorded the way browsers do (WebM, Opus): what a speech model must be able to read.
const SAMPLE = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAIeEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgddNu4xTq4QcU7trU6yCAgzsrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYRDrIFITYCGQ2hyb21lV0GGQ2hyb21lFlSua7+uvdeBAXPFhw+Ze0TIB7aDgQKGhkFfT1BVU2Oik09wdXNIZWFkAQIAAIC7AAAAAADhjbWERzuAAJ+BAmJkgSAfQ7Z1AQAAAAAAASnngQCjtIEAAIAY4Jb+m31KZ3ARPI1LioUOKoWK9QhDilguc29ZmMUhP4O3n7UCtS7bzbNZyXsbmcqjp4EALoAY51d6Q0nKtCiFHwm4gAqvgp6JrhBw3Abt3g9IAbMHkXBc6KOpgQBfgBjnV3gTxlpL9WnkZaiuC/xqbCAlXCD+SzKNHAnJRnr6A3RoasSjqYEAkoAY51d4E8ZaR5C21z4AGa3AhY2SE4SVLTam3YTNJ1H741eTe0oxo6aBAMKAGOdVOv1V5CxJAk2jvM3JaZsLolYMleU6tAbcyjSHA0A8aKOigQEogBjnVS2DtUFi6NoL+NzaTgZgp7+wbrI2YMn7E9+AXqOjgQFZgBjnVTsBFgVd1OAwRjF7KGd3V0r7juCf2rxFoV/rVEAcU7trjbuLs4EAt4b3gQHxgdc=';

/** One tiny request made the way the job makes them; the service's own words when it can't, else null. */
async function problemWith(t: AiTarget, job: AiJob): Promise<string | null> {
  const headers = { Authorization: `Bearer ${t.key}` };
  const signal = AbortSignal.timeout(45_000);
  let sent: Promise<Response>;
  if (job === 'transcribe') {
    const form = new FormData();
    form.append('file', new File([Uint8Array.from(atob(SAMPLE), c => c.codePointAt(0)!)], 'sample.webm', { type: 'audio/webm' }));
    form.append('model', t.model);
    sent = fetch(`${t.url}/audio/transcriptions`, { method: 'POST', headers, body: form, signal });
  } else {
    const tools = [{ type: 'function', function: { name: 'today', description: 'The date today.', parameters: { type: 'object', properties: {} } } }];
    sent = fetch(`${t.url}/chat/completions`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ model: t.model, messages: [{ role: 'user', content: 'Reply with the word OK.' }], temperature: 0.1, ...(job === 'assistant' ? { tools } : {}) }),
    });
  }
  const res = await sent.catch(() => null);
  if (!res) return 'it did not answer in time';
  const body = await res.json<{ choices?: unknown[]; text?: string; error?: { message?: string } }>().catch(() => null);
  if (res.ok && !body?.error && (job === 'transcribe' ? typeof body?.text === 'string' : body?.choices?.length)) return null;
  return `${res.status}${body?.error?.message ? `: ${String(body.error.message).slice(0, 200)}` : ''}`;
}

/** { job, model }: the model for one job, everywhere; null goes back to the default. Tried before it is saved. */
export async function setAiModel(env: Env, db: D1Database, body: Record<string, unknown>, actor: Actor) {
  const job = AI_JOBS.find(j => j === body.job);
  if (!job) throw new OrgError(400, 'invalid', 'Unknown kind of AI work.');
  const before = await readChosen(db);
  const next: AiModels = { ...before };
  if (body.model === null) delete next[job];
  else {
    const model = (await listAiModels(env)).find(m => m.id === body.model);
    if (!model || !canDo(job, model)) throw new OrgError(400, 'invalid', 'Pick a model from the list.');
    const problem = await problemWith(targetFor(env, job, model.id)!, job);
    if (problem) throw new OrgError(400, 'ai_model_failed', `${model.name} could not do a small test (${problem}). Nothing was changed.`);
    next[job] = model.id;
  }
  await db.batch([
    db.prepare(
      `INSERT INTO platform_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    ).bind(KEY, JSON.stringify(next), Date.now(), actor.userId),
    auditStmt(db, {
      actorUserId: actor.userId, actorKind: 'provider_admin', action: 'settings.ai.update', targetType: 'platform_settings', targetId: KEY,
      details: { job, before: before[job] ?? null, after: next[job] ?? null }, ip: actor.ip,
    }),
  ]);
  chosen = { at: Date.now(), value: next };
  return getAiSettings(env);
}
