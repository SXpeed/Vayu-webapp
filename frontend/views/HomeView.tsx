import React, { useMemo, useState } from 'react';
import { Artwork, CalendarEvent, Inquiry, ViewState, UserProfile } from '../types';
import { eventColor, eventTimeLabel } from '../services/eventService';
import { HandCoins, Eye, EyeOff, ChevronLeft, Palette, CalendarDays, Check, ChevronDown, ChevronRight, User, MapPin, Settings, Settings2, Plus, CalendarClock, Inbox, MessageCircle } from '../components/icons';
import { useInbox } from '../hooks/useInbox';
import { PageRoot, PageHeader, PageBody, GhostIconButton } from '../components/ui';
import { BellButton, PushNudge } from '../components/NotificationBell';
import { useAppChrome } from '../components/Layout';
import { NAV_GROUPS } from '../components/navConfig';
import { canOpenView } from '../access';
import { HIDDEN_AMOUNT, currentMonth, itemsText, rupees, useMonthSales, type MonthSales } from '../components/SalesSummary';
import { shiftMonth } from '../salesRules';
import { TaskBoard } from './tasks/TaskList';
import { CountUp } from '../components/CountUp';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { PhoneHome } from './PhoneHome';

/** One dashboard metric — raised tile, gold glyph, serif figure. */
const StatTile: React.FC<{ icon: React.ReactNode; label: string; onOpen?: () => void; footer?: React.ReactNode; children?: React.ReactNode }> = ({ icon, label, onOpen, footer, children }) => {
    const Tag = onOpen ? 'button' : 'div';
    return (
    <Tag type={onOpen ? 'button' : undefined} onClick={onOpen} className={`neu-card p-3 lg:p-4 w-full h-full text-left flex flex-col justify-start ${onOpen ? 'active-scale hover:border-gold-500 transition-colors' : ''}`}>
        <div className="flex items-center gap-2 mb-1.5">
            {icon}
            <span className="text-[12px] font-medium uppercase tracking-widest text-gray-700 dark:text-gray-300 truncate">{label}</span>
        </div>
        <p className="text-2xl lg:text-[32px] leading-tight font-semibold text-gray-900 dark:text-white">{children}</p>
        {footer && <div className="mt-auto pt-1.5 w-full">{footer}</div>}
    </Tag>
    );
};

/**
 * Sales for one month from the sales ledger, with the month switcher. The
 * amount stays hidden each time Home opens until the eye is tapped. A tap
 * anywhere else on the tile opens the Sales page.
 */
const SalesTile: React.FC<{
    month: string; onMonth: (month: string) => void; sales: MonthSales; hidden: boolean; onToggleHidden: () => void; onOpen: () => void;
}> = ({ month, onMonth, sales, hidden, onToggleHidden, onOpen }) => {
    const atCurrent = month >= currentMonth();
    const summary = sales.data?.summary;
    let figure: React.ReactNode = <span className="text-gray-500 dark:text-gray-400">…</span>;
    if (sales.failed && !summary) figure = <span className="text-sm font-sans text-gray-500 dark:text-gray-400">Couldn’t load</span>;
    else if (summary && hidden) figure = <span className="tracking-wider" aria-label="Amount hidden">{HIDDEN_AMOUNT}</span>;
    else if (summary) figure = <span title={itemsText(summary.count)}><CountUp value={summary.totalAmount} format={rupees} /></span>;
    // The tile's own controls sit above the tap target that opens Sales.
    const arrow = 'relative z-[2] w-8 h-8 shrink-0 rounded-full flex items-center justify-center text-gold-700 dark:text-gold-300 hover:neu-raised-sm active-scale disabled:opacity-30 disabled:pointer-events-none';

    return (
        <div className="neu-card relative p-3 lg:p-4 flex flex-col">
            <button type="button" onClick={onOpen} aria-label="Open Sales" className="absolute inset-0 z-[1] w-full h-full rounded-[inherit] cursor-pointer active-scale" />
            <div className="flex items-center gap-2 mb-1.5">
                <span className="w-7 h-7 rounded-lg flex items-center justify-center home-tint-green"><HandCoins size={14} /></span>
                <span className="text-[12px] font-medium uppercase tracking-widest text-gray-700 dark:text-gray-300 truncate">Sales</span>
                <button type="button" onClick={onToggleHidden} aria-pressed={!hidden}
                    aria-label={hidden ? 'Show sales amounts' : 'Hide sales amounts'} title={hidden ? 'Show amounts' : 'Hide amounts'}
                    className="relative z-[2] ml-auto -my-1.5 -mr-1.5 w-8 h-8 shrink-0 rounded-full flex items-center justify-center text-gray-600 dark:text-gray-300 hover:text-gold-700 dark:hover:text-gold-300 active-scale">
                    {hidden ? <Eye size={16} /> : <EyeOff size={16} />}
                </button>
            </div>
            <p className="text-2xl lg:text-[32px] leading-tight font-semibold tabular-nums text-gray-900 dark:text-white truncate">{figure}</p>
            <div className="mt-auto pt-1 flex items-center gap-1 -mx-1.5 -mb-1.5">
                <button type="button" onClick={() => onMonth(shiftMonth(month, -1))} aria-label="Previous month" className={arrow}>
                    <ChevronLeft size={14} />
                </button>
                <span className="min-w-0 flex-1 text-center text-[12px] text-gray-600 dark:text-gray-400 truncate" aria-live="polite">
                    {new Date(`${month}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' })}
                </span>
                <button type="button" onClick={() => onMonth(shiftMonth(month, 1))} disabled={atCurrent} aria-label="Next month" className={arrow}>
                    <ChevronRight size={14} />
                </button>
            </div>
        </div>
    );
};

export interface HomeViewProps {
    artworks: Artwork[];
    events: CalendarEvent[];
    teamMembers: UserProfile[];
    userProfile: UserProfile;
    onNavigate: (view: ViewState) => void;
    onUpdateEvent: (event: CalendarEvent) => Promise<void>;
    /** Open inquiries whose follow-up day has come, oldest first. */
    followUps?: Inquiry[];
    onOpenInquiry?: (id: string) => void;
}

/** Quick access: every section except Home and the four screens on the phone dock (BottomNav). */
const DOCKED = new Set<ViewState>(['home', 'artworks', 'collections', 'messaging', 'inquiry']);
export const QUICK_ACCESS = NAV_GROUPS.flatMap(g => g.items).filter(i => !DOCKED.has(i.id));

export const MONTHS_SHORT = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export const sameCalendarDay = (a: number, b: number): boolean => {
    const d1 = new Date(a), d2 = new Date(b);
    return d1.getFullYear() === d2.getFullYear() && d1.getMonth() === d2.getMonth() && d1.getDate() === d2.getDate();
};

export const fmtShortDate = (d: number): string => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

/** Beside a follow-up: solid red once its day has passed, quiet when it is today. */
export const DueChip: React.FC<{ at: number }> = ({ at }) => {
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
    return (
        <span className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-semibold tabular-nums ${days > 0 ? 'bg-red-600 text-white' : 'bg-[var(--flow-fill-hi)] text-[var(--neu-text)]'}`}>
            {days > 0 ? `${days} ${days === 1 ? 'day' : 'days'} late` : 'Today'}
        </span>
    );
};
const fmtFull = (d: number): string => new Date(d).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** " · First venue +2" for the row's second line; empty without locations. */
const placeLine = (locations: string[] = []): string => {
    if (locations.length === 0) return '';
    const more = locations.length > 1 ? ` +${locations.length - 1}` : '';
    return ` · ${locations[0]}${more}`;
};

/** Everything about one event, shown when its row on Home is opened. */
export const EventDetails: React.FC<{ ev: CalendarEvent }> = ({ ev }) => {
    const todos = ev.todos || [];
    const head = 'text-[12px] font-semibold uppercase tracking-[0.14em] text-[var(--neu-text-dim)] mb-1';
    return (
        <div id={`event-${ev.id}`} className="pl-[4.25rem] pr-3 pb-3 space-y-3 text-[13px] text-[var(--neu-text)] animate-fade-in">
            <div>
                <p className={head}>When</p>
                <p>{fmtFull(ev.date)}{ev.endDate ? <> – {fmtFull(ev.endDate)}</> : null}</p>
            </div>
            {!!ev.locations?.length && (
                <div>
                    <p className={head}>{ev.locations.length > 1 ? 'Locations' : 'Location'}</p>
                    <ul className="space-y-1">
                        {ev.locations.map(loc => (
                            <li key={loc}>
                                <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(loc)}`} target="_blank" rel="noopener noreferrer"
                                    className="inline-flex items-start gap-1.5 hover:text-gold-700 dark:hover:text-gold-300 underline-offset-2 hover:underline">
                                    <MapPin size={14} className="mt-0.5 shrink-0 text-gold-600 dark:text-gold-400" aria-hidden /> {loc}
                                </a>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {ev.notes && (
                <div>
                    <p className={head}>Notes</p>
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{ev.notes}</p>
                </div>
            )}
            {todos.length > 0 && (
                <div>
                    <p className={head}>Tasks · {todos.filter(t => t.done).length}/{todos.length} done</p>
                    <ul className="space-y-1">
                        {todos.map(t => (
                            <li key={t.id} className="flex items-center gap-2">
                                <span role="img" aria-label={t.done ? 'Done' : 'Not done'} className={`w-[14px] h-[14px] rounded flex items-center justify-center shrink-0 ${t.done ? 'neu-check-on' : 'neu-check'}`}>
                                    {t.done && <Check size={12} />}
                                </span>
                                <span className={`flex-1 min-w-0 ${t.done ? 'line-through text-[var(--neu-text-dim)]' : ''}`}>{t.text}</span>
                                {t.assigneeName && <span className="text-[12px] font-bold text-gold-700 dark:text-gold-300 uppercase tracking-wider shrink-0">{t.assigneeName}</span>}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {ev.createdByName && <p className="text-[12px] text-[var(--neu-text-dim)]">Added by {ev.createdByName}</p>}
        </div>
    );
};

/** "Good morning, Asha": the first name, by the time of day. */
export const greeting = (name: string | undefined): string => {
    const h = new Date().getHours();
    let part = 'Good evening';
    if (h < 12) part = 'Good morning';
    else if (h < 17) part = 'Good afternoon';
    const first = (name ?? '').trim().split(/\s+/)[0];
    return first ? `${part}, ${first}` : part;
};

export const HomeView: React.FC<HomeViewProps> = (props) => {
    // Phones get their own Home (PhoneHome.tsx); this layout is the desktop one.
    return useIsDesktop() ? <DesktopHome {...props} /> : <PhoneHome {...props} />;
};

const DesktopHome: React.FC<HomeViewProps> = ({ artworks, events, teamMembers, userProfile, onNavigate, onUpdateEvent, followUps = [], onOpenInquiry }) => {
    // Admin entry + role come from the shell; on desktop the sidebar shows them
    // instead, so the header only renders these buttons on phones.
    const { isAdmin, openAdmin, can } = useAppChrome();
    // Everything on Home follows the person's role: tiles, shortcuts and sections
    // for sections they can't see are left out, and editing needs edit access.
    const canEditEvents = can('calendar', 'edit');
    const { unreadInquiryIds, unreadChatTotal } = useInbox();
    let followUpNote = '';
    if (followUps.length === 1) followUpNote = ' · 1 follow-up due';
    else if (followUps.length > 1) followUpNote = ` · ${followUps.length} follow-ups due`;
    const availableArtworks = useMemo(() => artworks.filter(a => a.status === 'Available').length, [artworks]);

    // Sales from the ledger, one month at a time. Amounts start hidden every
    // time Home opens; the tile's eye shows them.
    const [salesMonth, setSalesMonth] = useState(currentMonth);
    const [amountsHidden, setAmountsHidden] = useState(true);
    const monthSales = useMonthSales(salesMonth);

    // ── Upcoming events (calendar) ────────────────────────────────────────
    const startOfToday = useMemo(() => {
        const t = new Date();
        t.setHours(0, 0, 0, 0);
        return t.getTime();
    }, []);
    const allUpcomingEvents = useMemo(
        () => events
            .filter(e => (e.endDate ?? e.date) >= startOfToday)
            .sort((a, b) => a.date - b.date),
        [events, startOfToday]
    );
    const [showAllEvents, setShowAllEvents] = useState(false);
    const upcomingEvents = showAllEvents ? allUpcomingEvents : allUpcomingEvents.slice(0, 5);
    const [openEventId, setOpenEventId] = useState<string | null>(null);


    return (
        <PageRoot width="wide">
            {/* The sidebar carries the brand on desktop, so the admin and profile
                buttons here are phone-only — on lg+ they'd repeat the rail. */}
            <PageHeader
                title={greeting(userProfile.name)}
                subtitle={new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}
                actions={
                    <div className="flex items-center gap-2 lg:hidden">
                        <BellButton />
                        {(isAdmin || can('schedule', 'edit') || canEditEvents) && (
                            <GhostIconButton
                                onClick={() => openAdmin()}
                                label="Admin and settings"
                                icon={<Settings size={16} className="text-brand-900 dark:text-gold-400" />}
                            />
                        )}
                        <GhostIconButton
                            onClick={() => onNavigate('profile')}
                            label="Profile"
                            icon={<User size={18} className="text-brand-900 dark:text-gold-400" />}
                        />
                    </div>
                }
            />

            <PageBody space="none">
                {/* Top Stats */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 lg:gap-5 animate-fade-in-up">
                    {can('sales') && (
                        <SalesTile month={salesMonth} onMonth={setSalesMonth} sales={monthSales}
                            hidden={amountsHidden} onToggleHidden={() => setAmountsHidden(h => !h)} onOpen={() => onNavigate('sales')} />
                    )}
                    {can('inventory') && (
                        <StatTile icon={<span className="w-7 h-7 rounded-lg flex items-center justify-center home-tint-blue"><Palette size={14} /></span>} label="Available" onOpen={() => onNavigate('artworks')}
                            footer={<>
                                <span className="block h-1.5 rounded-full neu-inset overflow-hidden" aria-hidden>
                                    <span className="block h-full rounded-full bg-gold-500" style={{ width: `${artworks.length ? Math.round((availableArtworks / artworks.length) * 100) : 0}%` }} />
                                </span>
                                <span className="mt-1.5 block text-[12px] text-gray-600 dark:text-gray-400 truncate">of {artworks.length} pieces</span>
                            </>}>
                            <CountUp value={availableArtworks} />
                        </StatTile>
                    )}
                    {/* Desktop has room for what's waiting; phones see it on the dock's badges. */}
                    {can('inquiries') && (
                        <div className="hidden lg:block">
                            <StatTile icon={<span className="w-7 h-7 rounded-lg flex items-center justify-center home-tint-violet"><Inbox size={14} /></span>} label="Inquiries" onOpen={() => onNavigate('inquiry')}
                                footer={<span className="block text-[12px] text-gray-600 dark:text-gray-400 truncate">unread{followUpNote}</span>}>
                                <CountUp value={unreadInquiryIds.size} />
                            </StatTile>
                        </div>
                    )}
                    {can('messages') && (
                        <div className="hidden lg:block">
                            <StatTile icon={<span className="w-7 h-7 rounded-lg flex items-center justify-center home-tint-teal"><MessageCircle size={14} /></span>} label="Messages" onOpen={() => onNavigate('messaging')}
                                footer={<span className="block text-[12px] text-gray-600 dark:text-gray-400 truncate">unread chats</span>}>
                                <CountUp value={unreadChatTotal} />
                            </StatTile>
                        </div>
                    )}
                </div>

            <PushNudge className="mt-4" />

            <div className="mt-6 lg:mt-8 space-y-8 w-full lg:grid lg:grid-cols-3 lg:gap-x-6 lg:gap-y-8 lg:space-y-0 lg:items-start">
                {/* Quick access: every screen the dock doesn't hold, all in one view (phones; the desktop sidebar lists them). */}
                <section className="lg:hidden animate-fade-in-up space-y-3" style={{ animationDelay: '150ms' }}>
                    <h2 className="text-[16px] lg:text-[18px] font-semibold text-[var(--neu-text)] px-3">Quick access</h2>
                    <div className="grid grid-cols-4 gap-2">
                        {QUICK_ACCESS.filter(i => canOpenView(can, i.id)).map(({ id, label, icon: Icon }) => (
                        <button
                            key={id}
                            onClick={() => onNavigate(id)}
                            className="neu-card min-w-0 h-[68px] px-1 flex flex-col items-center justify-center gap-1.5 hover:border-gold-500 dark:hover:border-gold-500 transition-colors active-scale"
                        >
                            <span className="shrink-0 text-brand-900 dark:text-gold-400"><Icon size={18} /></span>
                            <span className="min-w-0 max-w-full text-[12px] font-medium text-gray-600 dark:text-gray-300 text-center leading-tight line-clamp-2">{label}</span>
                        </button>
                        ))}
                    </div>
                </section>

                {/* Follow-ups due: clients someone promised to get back to, today or earlier. */}
                {followUps.length > 0 && onOpenInquiry && (
                    <section className="animate-fade-in-up lg:col-span-2" aria-labelledby="home-followups">
                        <h2 id="home-followups" className="text-[16px] lg:text-[18px] font-semibold text-[var(--neu-text)] mb-3 px-1">Follow-ups due ({followUps.length})</h2>
                        <ul className="neu-card px-1 py-1">
                            {followUps.slice(0, 6).map(inq => (
                                <li key={inq.id} className="border-b border-[var(--neu-line)] last:border-b-0">
                                    <button type="button" onClick={() => onOpenInquiry(inq.id)} className="w-full min-h-[52px] flex items-center gap-3 px-3 py-2 text-left">
                                        <CalendarClock size={18} aria-hidden="true" className="shrink-0 text-red-600 dark:text-red-400" />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[14px] font-medium text-[var(--neu-text)]">{inq.customerName || inq.inquiryNumber}</span>
                                            <span className="block truncate text-[12px] text-[var(--neu-text-dim)]">{inq.inquiryNumber} · due {new Date(inq.followUpAt!).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>
                                        </span>
                                        <DueChip at={inq.followUpAt!} />
                                        <ChevronRight size={16} aria-hidden="true" className="text-[var(--neu-text-dim)]" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                        {followUps.length > 6 && <button type="button" onClick={() => onNavigate('inquiry')} className="mt-2 px-3 text-[13px] font-medium text-gold-700 dark:text-gold-400">See all inquiries</button>}
                    </section>
                )}

                {/* Upcoming Events (calendar) — read here; added and edited in Admin → Events */}
                {can('calendar') && (
                <section className="animate-fade-in-up lg:col-span-2" style={{ animationDelay: '120ms' }}>
                    <div className="flex justify-between items-end mb-3 px-1">
                        <h2 className="text-[16px] lg:text-[18px] font-semibold text-[var(--neu-text)]">Events</h2>
                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => onNavigate('calendar')}
                                aria-label="Open full calendar"
                                title="Open full calendar"
                                className="text-[12px] font-medium uppercase tracking-wider flex items-center gap-1 px-2 py-2 -my-2 rounded-lg text-gray-700 dark:text-gray-300 hover:text-gold-600 dark:hover:text-gold-400 transition-colors active-scale"
                            >
                                <CalendarDays size={12} /> Calendar
                            </button>
                            {canEditEvents && (
                                <button onClick={() => openAdmin('events')} className="text-[12px] font-medium text-gold-700 dark:text-gold-300 uppercase tracking-wider flex items-center gap-1 px-2 py-2 -my-2 rounded-lg active-scale">
                                    <Settings2 size={12} /> Manage
                                </button>
                            )}
                        </div>
                    </div>
                    {/* One surface, hairlines between events: easier to scan
                        than a card each. Tap an event to open its details. */}
                    {upcomingEvents.length > 0 ? (
                        <ul className="neu-card px-2 py-1">
                            {upcomingEvents.map(ev => {
                                const isRange = !!ev.endDate && !sameCalendarDay(ev.date, ev.endDate);
                                const todos = ev.todos || [];
                                const doneCount = todos.filter(t => t.done).length;
                                const start = new Date(ev.date);
                                const open = openEventId === ev.id;
                                return (
                                    <li key={ev.id} className="task-row">
                                        <button type="button" onClick={() => setOpenEventId(open ? null : ev.id)} aria-expanded={open} aria-controls={`event-${ev.id}`}
                                            className="w-full flex items-center gap-3 px-2 py-2.5 text-left rounded-xl active-scale">
                                            <span className="w-11 shrink-0 text-center">
                                                <span className="block text-[12px] font-semibold uppercase tracking-[0.14em] text-[var(--neu-text-dim)] leading-none">
                                                    {MONTHS_SHORT[start.getMonth()]}
                                                </span>
                                                <span className="block font-serif text-[22px] leading-tight text-[var(--neu-text)] tabular-nums">{start.getDate()}</span>
                                            </span>
                                            <span className="w-[3px] self-stretch rounded-full shrink-0 my-1" style={{ backgroundColor: eventColor(ev) }} aria-hidden />
                                            <span className="flex-1 min-w-0">
                                                <span className={`block font-serif text-[16px] leading-snug text-[var(--neu-text)] ${open ? '' : 'truncate'}`}>{ev.title}</span>
                                                <span className="block mt-0.5 text-[12px] text-[var(--neu-text-dim)] truncate">
                                                    {isRange ? `${fmtShortDate(ev.date)} – ${fmtShortDate(ev.endDate!)}` : eventTimeLabel(ev.date)}
                                                    {placeLine(ev.locations)}
                                                    {todos.length > 0 ? ` · ${doneCount}/${todos.length} tasks` : ''}
                                                </span>
                                            </span>
                                            <ChevronDown size={16} className={`shrink-0 text-[var(--neu-text-dim)] transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
                                        </button>
                                        {open && <EventDetails ev={ev} />}
                                    </li>
                                );
                            })}
                            {allUpcomingEvents.length > 5 && (
                                <li className="task-row">
                                    <button type="button" onClick={() => setShowAllEvents(v => !v)}
                                        className="w-full px-2 py-2.5 text-center text-[12px] font-medium text-gold-700 dark:text-gold-300 active-scale">
                                        {showAllEvents ? 'Show fewer' : `Show ${allUpcomingEvents.length - 5} more`}
                                    </button>
                                </li>
                            )}
                        </ul>
                    ) : (
                        <div className="neu-card px-4 py-2 min-h-[52px] flex items-center justify-between gap-3">
                            <p className="text-[13px] text-[var(--neu-text-dim)]">No upcoming events</p>
                            {canEditEvents && (
                                <button type="button" onClick={() => openAdmin('events')} className="quiet-btn !text-[var(--neu-text)] font-medium"><Plus size={14} /> Add event</button>
                            )}
                        </div>
                    )}
                </section>
                )}

                {/* Tasks: across every event, by when they are due */}
                {can('calendar') && (
                <section className="animate-fade-in-up lg:col-start-3 lg:row-start-1 lg:row-span-2" style={{ animationDelay: '120ms' }} aria-labelledby="home-tasks">
                    <h2 id="home-tasks" className="text-[16px] lg:text-[18px] font-semibold text-[var(--neu-text)] mb-3 px-1">Tasks</h2>
                    <TaskBoard
                        events={events}
                        teamMembers={teamMembers}
                        currentUserId={userProfile.id}
                        canEdit={canEditEvents}
                        onUpdateEvent={onUpdateEvent}
                    />
                </section>
                )}
            </div>
            </PageBody>

        </PageRoot>
    );
};
