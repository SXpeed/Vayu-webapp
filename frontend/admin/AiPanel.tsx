// Which AI model does each job, for every organization. The models, their
// prices and what each can do are read live from the AI service.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { AI_JOBS, canDo, typicalCost, type AiJob, type AiModel, type AiModels } from '../aiModels';
import { AudioLines, ListChecks, NotebookText, RotateCcw, Search, Sparkles } from '../components/icons';
import { Button, Input } from '../components/ui';
import { api, type ApiError } from './api';
import { Drawer, EmptyState, Section, Segmented, SkeletonRows, StatusPill, useDialogs } from './kit';

interface AiSettings { chosen: AiModels; defaults: AiModels; ready: boolean }

const JOBS: Record<AiJob, { label: string; hint: string; icon: React.ElementType }> = {
    assistant: { label: 'Ask AI', hint: 'Answers questions, reads photos and makes Excel sheets.', icon: Sparkles },
    summary: { label: 'Meeting summaries', hint: 'Summaries and action items.', icon: ListChecks },
    meetings: { label: 'Other meeting work', hint: 'Translation, who said what, questions about meetings.', icon: NotebookText },
    transcribe: { label: 'Speech to text', hint: 'Meeting recordings and spoken questions.', icon: AudioLines },
};

const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const price = (m: AiModel) => (m.input === null || m.output === null ? '' : `$${m.input} in, $${m.output} out per million tokens`);

const EndsNote: React.FC<{ model?: AiModel }> = ({ model }) => (model?.ends
    ? <p className="text-[12px] text-[var(--ac-warn)]">May be switched off on {day(model.ends)}. Pick another before then.</p>
    : null);

export const AiPanel: React.FC<{ canChange: boolean }> = ({ canChange }) => {
    const dialogs = useDialogs();
    const [settings, setSettings] = useState<AiSettings | null>(null);
    const [models, setModels] = useState<AiModel[] | null>(null);
    const [problem, setProblem] = useState('');
    const [picking, setPicking] = useState<AiJob | null>(null);
    const [q, setQ] = useState('');
    const [sort, setSort] = useState('newest');
    const [busy, setBusy] = useState(false);

    const loadModels = useCallback(async () => {
        setProblem('');
        try { setModels((await api<{ models: AiModel[] }>('/admin/settings/ai/models')).models); }
        catch (e) { setProblem((e as ApiError).message); }
    }, []);
    useEffect(() => {
        api<AiSettings>('/admin/settings/ai').then(setSettings, (e: ApiError) => toast.error(e.message));
        void loadModels();
    }, [loadModels]);

    const shown = useMemo(() => {
        if (!models || !picking) return [];
        const words = q.trim().toLowerCase().split(/\s+/);
        const fit = models.filter(m => canDo(picking, m) && words.every(w => `${m.name} ${m.id}`.toLowerCase().includes(w)));
        // The service lists the newest first.
        return sort === 'cheapest' ? [...fit].sort((a, b) => (a.input ?? 0) + (a.output ?? 0) - (b.input ?? 0) - (b.output ?? 0)) : fit;
    }, [models, picking, q, sort]);

    if (!settings) return <Section title="Models in use"><SkeletonRows rows={4} /></Section>;

    const find = (id?: string) => models?.find(m => m.id === id);
    const nameOf = (id?: string) => find(id)?.name ?? id ?? 'Not set';
    const inUse = (job: AiJob) => settings.chosen[job] ?? settings.defaults[job];
    const costOf = (job: AiJob, id?: string) => { const m = find(id); return m ? typicalCost(job, m) : ''; };

    /** Puts a model to work everywhere (null: back to the default), after asking. */
    const choose = async (job: AiJob, id: string | null) => {
        const target = id ?? settings.defaults[job];
        const [cost, now] = [costOf(job, target), costOf(job, inUse(job))];
        const body = `${cost ? `It costs ${cost}${now ? ` (now ${now.replace(/ for .*/, '')})` : ''}. ` : ''}Every organization gets it within a minute. It has to pass a small test first.`;
        if (!(await dialogs.confirm({ title: `Use ${nameOf(target)} for ${JOBS[job].label}?`, body, confirmLabel: 'Use it' }))) return;
        setBusy(true);
        try {
            setSettings(await api<AiSettings>('/admin/settings/ai', { method: 'PUT', body: JSON.stringify({ job, model: id }) }));
            toast.success(`${JOBS[job].label} now uses ${nameOf(target)}`);
            setPicking(null);
        } catch (e) { toast.error((e as ApiError).message); } finally { setBusy(false); }
    };

    return (
        <div className="space-y-6">
            {!settings.ready && (
                <p className="rounded-xl px-3 py-2 text-[13px] bg-[var(--ac-warn-bg)] text-[var(--ac-warn)]">
                    AI is not set up yet: the MEETING_AI_KEY secret is missing, so Ask AI and the AI in Meetings are off everywhere.
                </p>
            )}
            <Section title="Models in use" description="The same for every organization. A change takes effect within a minute.">
                <ul className="ac-divide -mx-2">
                    {AI_JOBS.map(job => {
                        const { label, hint, icon: Icon } = JOBS[job];
                        const id = inUse(job);
                        const cost = costOf(job, id);
                        return (
                            <li key={job} className="px-2 py-3.5 grid items-center gap-x-4 gap-y-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_auto]">
                                <div className="flex items-start gap-3 min-w-0">
                                    <Icon size={18} className="mt-0.5 shrink-0 text-gold-600 dark:text-gold-300" />
                                    <div className="min-w-0">
                                        <p className="text-sm font-medium">{label}</p>
                                        <p className="text-[12px] font-light ac-faint">{hint}</p>
                                    </div>
                                </div>
                                <div className="min-w-0 pl-[30px] sm:pl-0">
                                    <p className="text-sm break-words">{nameOf(id)}{' '}{!settings.chosen[job] && <StatusPill>Default</StatusPill>}</p>
                                    {cost && <p className="text-[12px] font-light ac-faint">{cost}</p>}
                                    <EndsNote model={find(id)} />
                                </div>
                                {canChange && (
                                    <div className="pl-[30px] sm:pl-0">
                                        <Button type="button" onClick={() => { setQ(''); setPicking(job); }} disabled={!settings.ready} aria-label={`Change the model for ${label}`}>Change</Button>
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            </Section>
            <p className="text-[12px] font-light leading-relaxed ac-faint">
                Costs are estimates from the AI service’s own prices for a typical question or meeting; your AI account has the exact bill.
                What people ask, with the customer details needed to answer, goes to the company behind the model you pick.
            </p>

            <Drawer open={!!picking} onClose={() => { if (!busy) setPicking(null); }} title={picking ? `Model for ${JOBS[picking].label}` : ''} subtitle={picking ? `In use: ${nameOf(inUse(picking))}` : ''}>
                {picking && (
                    <>
                        <div className="space-y-3">
                            <Input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search, e.g. Claude, Gemini, GPT" aria-label="Search models" />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                {picking !== 'transcribe' && <Segmented value={sort} onChange={setSort} options={[{ value: 'newest', label: 'Newest' }, { value: 'cheapest', label: 'Cheapest' }]} />}
                                {settings.chosen[picking] && (
                                    <Button type="button" onClick={() => { void choose(picking, null); }} disabled={busy} icon={<RotateCcw size={14} />}>Back to the default</Button>
                                )}
                            </div>
                        </div>
                        {busy && <p role="status" className="text-[13px] ac-muted">Trying the model with a small test…</p>}
                        {problem && <EmptyState icon={<Search size={20} />} title="The list didn’t load" body={problem} action={<Button type="button" onClick={() => { void loadModels(); }}>Try again</Button>} />}
                        {!models && !problem && <SkeletonRows rows={8} />}
                        {models && !shown.length && <EmptyState icon={<Search size={20} />} title="No model matches" body="Try a shorter word." />}
                        <ul className="ac-divide">
                            {shown.map(m => {
                                const current = m.id === inUse(picking);
                                return (
                                    <li key={m.id}>
                                        <button type="button" disabled={busy || current} aria-current={current ? 'true' : undefined} onClick={() => { void choose(picking, m.id); }}
                                            className="w-full text-left py-3 px-2 -mx-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/5 disabled:hover:bg-transparent">
                                            <span className="flex flex-wrap items-center gap-2 text-sm font-medium">{m.name}{current && <StatusPill tone="ok">In use</StatusPill>}</span>
                                            <span className="block text-[12px] ac-muted">{typicalCost(picking, m)}</span>
                                            <span className="block text-[12px] font-light ac-faint break-words">{[m.id, price(m)].filter(Boolean).join(' · ')}</span>
                                        </button>
                                        <EndsNote model={m} />
                                    </li>
                                );
                            })}
                        </ul>
                    </>
                )}
            </Drawer>
        </div>
    );
};
