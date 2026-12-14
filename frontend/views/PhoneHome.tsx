// Home on phones: greeting, two figures, quick actions, what's on now, then
// Upcoming or Today's tasks. The desktop Home is DesktopHome in HomeView.tsx.
import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff, Settings, Wind, CalendarClock } from 'lucide-react';
import type { CalendarEvent } from '../types';
import { eventColor } from '../services/eventService';
import { PageRoot, PageBody } from '../components/ui';
import { BellButton, PushNudge } from '../components/NotificationBell';
import { useAppChrome } from '../components/Layout';
import { canOpenView } from '../access';
import { HIDDEN_AMOUNT, currentMonth, rupees, useMonthSales } from '../components/SalesSummary';
import { shiftMonth } from '../salesRules';
import { TaskBoard } from './tasks/TaskList';
import { CountUp } from '../components/CountUp';
import {
    EventDetails, MONTHS_SHORT, QUICK_ACCESS, fmtShortDate, greeting, sameCalendarDay, type HomeViewProps,
} from './HomeView';

/** Quick actions in this order (the first four show before "All"); the rest follow in menu order. */
const FIRST = ['payments', 'attendance', 'invoice', 'contacts', 'catalogs'];
const monthName = (m: string, style: 'short' | 'long' = 'short') =>
    new Date(`${m}T00:00:00Z`).toLocaleDateString('en-IN', { month: style, timeZone: 'UTC' });

const rangeText = (ev: CalendarEvent) =>
    ev.endDate && !sameCalendarDay(ev.date, ev.endDate) ? `${fmtShortDate(ev.date)} – ${fmtShortDate(ev.endDate)}` : fmtShortDate(ev.date);

/** Running total through the month, as a small line (no axes). */
const Sparkline: React.FC<{ points: number[] }> = ({ points }) => {
    if (points.length < 2 || points.at(-1) === 0) return null;
    const max = Math.max(...points);
    const d = points.map((v, i) => `${(i / (points.length - 1)) * 56},${18 - (v / max) * 16}`).join(' ');
    return (
        <svg viewBox="0 0 56 20" className="w-14 h-5 shrink-0" aria-hidden>
            <polyline points={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
};

export const PhoneHome: React.FC<HomeViewProps> = ({ artworks, events, teamMembers, userProfile, onNavigate, onUpdateEvent, followUps = [], onOpenInquiry }) => {
    const { isAdmin, openAdmin, can } = useAppChrome();
    const canEditEvents = can('calendar', 'edit');

    // ── Figures ──────────────────────────────────────────────────────────
    const month = currentMonth();
    const sales = useMonthSales(month);
    const lastMonth = useMonthSales(shiftMonth(month, -1));
    const [hidden, setHidden] = useState(true);
    const total = sales.data?.summary.totalAmount ?? null;
    const before = lastMonth.data?.summary.totalAmount ?? 0;
    const change = total !== null && before > 0 ? Math.round(((total - before) / before) * 100) : null;
    // shortcut: the line uses the sales the month's list holds (the latest when it is truncated); fine for a hint.
    const spark = useMemo(() => {
        const byDay = new Array<number>(Number(new Date().getDate())).fill(0);
        for (const s of sales.data?.sales ?? []) {
            const day = Number(s.saleDate.slice(8, 10)) - 1;
            if (day >= 0 && day < byDay.length) byDay[day] += s.amount;
        }
        let run = 0;
        return byDay.map(v => (run += v));
    }, [sales.data]);
    const available = useMemo(() => artworks.filter(a => a.status === 'Available').length, [artworks]);
    const availablePct = artworks.length ? Math.round((available / artworks.length) * 1000) / 10 : 0;

    // ── Quick actions ────────────────────────────────────────────────────
    const actions = useMemo(() => {
        // Ask AI has its own button beside the dock.
        const list = QUICK_ACCESS.filter(i => i.id !== 'assistant' && canOpenView(can, i.id));
        return [...list].sort((a, b) => (FIRST.indexOf(a.id) + 1 || 99) - (FIRST.indexOf(b.id) + 1 || 99));
    }, [can]);
    const [allActions, setAllActions] = useState(false);

    // ── Events: on now, and coming up ────────────────────────────────────
    const now = Date.now();
    const startOfToday = useMemo(() => { const t = new Date(); t.setHours(0, 0, 0, 0); return t.getTime(); }, []);
    const live = useMemo(() => events.find(e => e.date <= now && (e.endDate ?? e.date) >= startOfToday), [events, now, startOfToday]);
    const upcoming = useMemo(
        () => events.filter(e => e.id !== live?.id && (e.endDate ?? e.date) >= startOfToday).sort((a, b) => a.date - b.date),
        [events, live, startOfToday],
    );
    const [tab, setTab] = useState<'upcoming' | 'tasks'>('upcoming');
    const [openEventId, setOpenEventId] = useState<string | null>(null);

    let salesFigure: React.ReactNode = '…';
    if (total !== null) salesFigure = hidden ? <span aria-label="Amount hidden">{HIDDEN_AMOUNT}</span> : <CountUp value={total} format={rupees} />;

    const initial = (userProfile.name ?? '').trim().charAt(0).toUpperCase() || '?';
    const chip = 'px-2 py-0.5 rounded-full text-[12px] font-medium tabular-nums';

    return (
        <PageRoot>
            <PageBody space="none">
                {/* Greeting */}
                <header className="flex items-center gap-3 animate-fade-in-up">
                    <span aria-hidden className="w-12 h-12 shrink-0 rounded-2xl neu-accent flex items-center justify-center"><Wind size={20} /></span>
                    <div className="min-w-0 flex-1">
                        <h1 className="font-semibold text-[20px] leading-tight text-[var(--neu-text)] truncate">{greeting(userProfile.name).replace(/^Good \w+/, 'Hi')}</h1>
                        <p className="text-[13px] text-[var(--neu-text-dim)] truncate">
                            {new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}
                        </p>
                    </div>
                    <div className="home-glass shrink-0 flex items-center gap-0.5 rounded-full p-1">
                        <BellButton className="w-9 h-9 text-[var(--neu-text)]" />
                        {(isAdmin || can('schedule', 'edit') || canEditEvents) && (
                            <button type="button" onClick={() => openAdmin()} aria-label="Admin and settings" className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--neu-text)] active-scale">
                                <Settings size={18} />
                            </button>
                        )}
                        <button type="button" onClick={() => onNavigate('profile')} aria-label="Profile" className="w-9 h-9 rounded-full neu-accent flex items-center justify-center font-semibold text-[15px] active-scale">
                            {initial}
                        </button>
                    </div>
                </header>

                {/* Figures */}
                <div className="mt-4 grid grid-cols-2 gap-3 animate-fade-in-up">
                    {can('sales') && (
                        <div className="home-glass relative rounded-3xl p-3.5 flex flex-col min-h-[124px]">
                            <button type="button" onClick={() => onNavigate('sales')} aria-label="Open Sales" className="absolute inset-0 rounded-[inherit] active-scale" />
                            <div className="flex items-center text-[13px] text-[var(--neu-text-dim)]">
                                <span className="flex-1 truncate">Sales · {monthName(month)}</span>
                                <button type="button" onClick={() => setHidden(h => !h)} aria-pressed={!hidden} aria-label={hidden ? 'Show sales amounts' : 'Hide sales amounts'}
                                    className="relative -m-2 w-9 h-9 flex items-center justify-center active-scale">
                                    {hidden ? <Eye size={16} /> : <EyeOff size={16} />}
                                </button>
                            </div>
                            <p className="mt-1.5 text-[22px] font-semibold tabular-nums text-[var(--neu-text)] truncate">
                                {salesFigure}
                            </p>
                            <div className="mt-auto pt-2 flex items-end justify-between gap-2 text-gold-600 dark:text-gold-300">
                                {change !== null && !hidden
                                    ? <span className={`${chip} ${change >= 0 ? 'home-tint-green' : 'home-tint-rose'}`}>{change >= 0 ? '+' : ''}{change}% vs {monthName(shiftMonth(month, -1))}</span>
                                    : <span />}
                                {!hidden && <Sparkline points={spark} />}
                            </div>
                        </div>
                    )}
                    {can('inventory') && (
                        <button type="button" onClick={() => onNavigate('artworks')} className="home-glass rounded-3xl p-3.5 flex flex-col text-left min-h-[124px] active-scale">
                            <span className="w-full flex items-center justify-between gap-2 text-[13px] text-[var(--neu-text-dim)]">
                                Available
                                <span className={`${chip} home-tint-green`}>{availablePct}%</span>
                            </span>
                            <span className="mt-1.5 text-[22px] font-semibold tabular-nums text-[var(--neu-text)]">
                                <CountUp value={available} />{' '}<span className="text-[14px] font-normal text-[var(--neu-text-dim)]">/ {artworks.length}</span>
                            </span>
                            <span className="mt-auto w-full block h-1.5 rounded-full neu-inset overflow-hidden" aria-hidden>
                                <span className="block h-full rounded-full bg-gold-500" style={{ width: `${availablePct}%` }} />
                            </span>
                        </button>
                    )}
                </div>

                <PushNudge className="mt-3" />

                {/* Quick actions */}
                {actions.length > 0 && (
                    <section className="mt-5 animate-fade-in-up" aria-labelledby="home-actions">
                        <div className="flex items-center justify-between mb-2 px-1">
                            <h2 id="home-actions" className="text-[16px] font-semibold text-[var(--neu-text)]">Quick actions</h2>
                            {actions.length > 4 && (
                                <button type="button" onClick={() => setAllActions(v => !v)} aria-expanded={allActions}
                                    className="home-glass rounded-full px-3 py-1 text-[13px] font-medium text-gold-700 dark:text-gold-300 flex items-center gap-1 active-scale">
                                    {allActions ? 'Fewer' : `All ${actions.length}`} <ChevronDown size={14} className="transition-transform duration-300 ease-[var(--ease-out)]" style={{ transform: allActions ? 'rotate(180deg)' : 'none' }} />
                                </button>
                            )}
                        </div>
                        {/* The rest glide open under the first four (reveal-rows: the height
                            animates; each new tile fades and rises in a little after the last). */}
                        <div className="home-glass rounded-3xl p-2">
                            <div className="grid grid-cols-4 gap-2">
                                {actions.slice(0, 4).map(({ id, label, icon: Icon, tint }) => (
                                    <button key={id} type="button" onClick={() => onNavigate(id)}
                                        className="home-tile min-w-0 rounded-2xl py-2.5 px-1 flex flex-col items-center gap-1.5 active-scale">
                                        <span className={`w-10 h-10 rounded-full flex items-center justify-center ${tint}`}><Icon size={18} /></span>
                                        <span className="max-w-full truncate text-[13px] text-[var(--neu-text)]">{label}</span>
                                    </button>
                                ))}
                            </div>
                            {actions.length > 4 && (
                                <div className="reveal-rows" data-open={allActions || undefined} inert={!allActions || undefined}>
                                    <div>
                                        <div className="grid grid-cols-4 gap-2 pt-2">
                                            {actions.slice(4).map(({ id, label, icon: Icon, tint }, i) => (
                                                <div key={id} className="home-pop min-w-0 flex" data-open={allActions || undefined} style={{ '--i': i } as React.CSSProperties}>
                                                    <button type="button" onClick={() => onNavigate(id)}
                                                        className="home-tile flex-1 w-full min-w-0 rounded-2xl py-2.5 px-1 flex flex-col items-center gap-1.5 active-scale">
                                                        <span className={`w-10 h-10 rounded-full flex items-center justify-center ${tint}`}><Icon size={18} /></span>
                                                        <span className="max-w-full truncate text-[13px] text-[var(--neu-text)]">{label}</span>
                                                    </button>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    </section>
                )}

                {/* On now */}
                {live && can('calendar') && (
                    <button type="button" onClick={() => onNavigate('calendar')} className="home-live mt-4 w-full rounded-3xl p-3 flex items-center gap-3 text-left active-scale animate-fade-in-up">
                        <span className="w-14 h-14 shrink-0 rounded-2xl bg-rose-600 text-white flex flex-col items-center justify-center leading-none">
                            <span className="text-[13px] font-medium">{MONTHS_SHORT[new Date(live.date).getMonth()]}</span>
                            <span className="text-[20px] font-semibold mt-0.5">{new Date(live.date).getDate()}</span>
                        </span>
                        <span className="min-w-0 flex-1">
                            <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-medium home-tint-rose">
                                <span className="w-1.5 h-1.5 rounded-full bg-rose-600" aria-hidden /> Live
                            </span>
                            <span className="block mt-1 text-[16px] font-semibold text-[var(--neu-text)] truncate">{live.title}</span>
                            <span className="block text-[13px] text-[var(--neu-text-dim)] truncate">{rangeText(live)}{live.locations?.[0] ? ` · ${live.locations[0]}` : ''}</span>
                        </span>
                        <span className="w-10 h-10 shrink-0 rounded-full home-glass flex items-center justify-center text-[var(--neu-text)]"><ChevronRight size={18} /></span>
                    </button>
                )}

                {/* Follow-ups due */}
                {followUps.length > 0 && onOpenInquiry && (
                    <section className="mt-4 animate-fade-in-up" aria-labelledby="home-followups">
                        <h2 id="home-followups" className="text-[16px] font-semibold text-[var(--neu-text)] mb-2 px-1">Follow-ups due ({followUps.length})</h2>
                        <ul className="home-glass rounded-3xl px-1 py-1">
                            {followUps.slice(0, 4).map(inq => (
                                <li key={inq.id} className="border-b border-[var(--neu-line)] last:border-b-0">
                                    <button type="button" onClick={() => onOpenInquiry(inq.id)} className="w-full min-h-[52px] flex items-center gap-3 px-3 py-2 text-left">
                                        <CalendarClock size={18} aria-hidden className="shrink-0 text-red-600 dark:text-red-400" />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[14px] font-medium text-[var(--neu-text)]">{inq.customerName || inq.inquiryNumber}</span>
                                            <span className="block truncate text-[12px] text-[var(--neu-text-dim)]">{inq.inquiryNumber} · due {fmtShortDate(inq.followUpAt!)}</span>
                                        </span>
                                        <ChevronRight size={16} aria-hidden className="text-[var(--neu-text-dim)]" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {/* Upcoming | Tasks */}
                {can('calendar') && (
                    <section className="mt-4 animate-fade-in-up">
                        <div role="tablist" aria-label="Calendar" className="home-glass relative rounded-full p-1 grid grid-cols-2">
                            {/* One pill that slides to the chosen tab. */}
                            <span aria-hidden className="home-tab-on absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-full transition-transform duration-300 ease-[var(--ease-out)]" style={{ transform: tab === 'tasks' ? 'translateX(100%)' : 'none' }} />
                            {(['upcoming', 'tasks'] as const).map(t => (
                                <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                                    className={`relative rounded-full py-2.5 text-[14px] font-medium transition-opacity ${tab === t ? 'text-[var(--neu-text)]' : 'text-[var(--neu-text-dim)] opacity-80'}`}>
                                    {t === 'upcoming' ? `Upcoming (${upcoming.length})` : 'Tasks · Today'}
                                </button>
                            ))}
                        </div>

                        {tab === 'upcoming' ? (
                            <div key="upcoming" className="home-glass mt-3 rounded-3xl overflow-hidden home-rise">
                                <div className="flex items-center justify-between px-4 pt-3 pb-2 border-b border-[var(--neu-line)]">
                                    <span className="text-[14px] text-[var(--neu-text-dim)]">Calendar</span>
                                    <button type="button" onClick={() => onNavigate('calendar')} className="text-[14px] font-medium text-gold-700 dark:text-gold-300">View all</button>
                                </div>
                                {upcoming.length === 0 && (
                                    <p className="px-4 py-5 text-[13px] text-[var(--neu-text-dim)] text-center">
                                        Nothing coming up.{canEditEvents && <> <button type="button" onClick={() => openAdmin('events')} className="font-medium text-gold-700 dark:text-gold-300">Add an event</button></>}
                                    </p>
                                )}
                                <ul>
                                    {upcoming.slice(0, 5).map(ev => {
                                        const open = openEventId === ev.id;
                                        const d = new Date(ev.date);
                                        return (
                                            <li key={ev.id} className="border-b border-[var(--neu-line)] last:border-b-0">
                                                <button type="button" onClick={() => setOpenEventId(open ? null : ev.id)} aria-expanded={open} aria-controls={`event-${ev.id}`}
                                                    className="w-full flex items-center gap-3 px-4 py-3 text-left">
                                                    <span className="w-12 h-12 shrink-0 rounded-2xl flex flex-col items-center justify-center leading-none"
                                                        style={{ backgroundColor: `color-mix(in srgb, ${eventColor(ev)} 22%, transparent)`, color: 'var(--neu-text)' }}>
                                                        <span className="text-[12px] font-medium">{MONTHS_SHORT[d.getMonth()]}</span>
                                                        <span className="text-[17px] font-semibold mt-0.5">{d.getDate()}</span>
                                                    </span>
                                                    <span className="min-w-0 flex-1">
                                                        <span className={`block text-[16px] font-semibold text-[var(--neu-text)] ${open ? '' : 'truncate'}`}>{ev.title}</span>
                                                        <span className="block text-[13px] text-[var(--neu-text-dim)] truncate">{rangeText(ev)}</span>
                                                    </span>
                                                    <ChevronDown size={18} aria-hidden className="shrink-0 text-[var(--neu-text-dim)] transition-transform duration-300 ease-[var(--ease-out)]" style={{ transform: open ? 'rotate(180deg)' : 'none' }} />
                                                </button>
                                                <div className="reveal-rows" data-open={open || undefined} inert={!open || undefined}>
                                                    <div><EventDetails ev={ev} /></div>
                                                </div>
                                            </li>
                                        );
                                    })}
                                </ul>
                                {upcoming.length > 5 && (
                                    <button type="button" onClick={() => onNavigate('calendar')} className="w-full py-3 text-[13px] font-medium text-gold-700 dark:text-gold-300 border-t border-[var(--neu-line)]">
                                        {upcoming.length - 5} more in the calendar
                                    </button>
                                )}
                            </div>
                        ) : (
                            <div key="tasks" className="mt-3 home-rise">
                                <TaskBoard events={events} teamMembers={teamMembers} currentUserId={userProfile.id} canEdit={canEditEvents} onUpdateEvent={onUpdateEvent} />
                            </div>
                        )}
                    </section>
                )}

            </PageBody>
        </PageRoot>
    );
};
