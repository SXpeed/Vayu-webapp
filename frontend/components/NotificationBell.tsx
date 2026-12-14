import React, { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Bell, BellRing, X, MessageCircle, Inbox, IndianRupee, CalendarClock, Megaphone, CheckCheck } from 'lucide-react';
import { FullScreenPortal } from './FullScreenPortal';
import { CountBadge, useInbox, type BellNotification } from '../hooks/useInbox';
import { useBackClose } from '../hooks/useBackClose';
import { pushService } from '../services/pushService';

/** Notifications about one source (one inquiry, one chat) shown as one row. */
interface Group { key: string; newest: BellNotification; ids: string[]; unseen: boolean }

function groupNotifications(list: BellNotification[]): Group[] {
    const groups = new Map<string, Group>();
    for (const n of list) { // newest first, as the server sends them
        const key = n.groupKey || n.id;
        const group = groups.get(key);
        if (group) { group.ids.push(n.id); group.unseen ||= !n.seen; }
        else groups.set(key, { key, newest: n, ids: [n.id], unseen: !n.seen });
    }
    return [...groups.values()];
}

/** What a notification is about, from where it leads. */
type Kind = 'chat' | 'inquiry' | 'payment' | 'roster' | 'social' | 'other';
const KIND_OF_VIEW: Record<string, Kind> = { messaging: 'chat', inquiry: 'inquiry', payments: 'payment', schedule: 'roster', social: 'social' };
const kindOf = (n: BellNotification): Kind => KIND_OF_VIEW[String(n.link?.view ?? '')] ?? 'other';
const KINDS: Record<Kind, { label: string; icon: React.ElementType }> = {
    chat: { label: 'Chats', icon: MessageCircle },
    inquiry: { label: 'Inquiries', icon: Inbox },
    payment: { label: 'Payments', icon: IndianRupee },
    roster: { label: 'Roster', icon: CalendarClock },
    social: { label: 'Invites', icon: Megaphone },
    other: { label: 'Other', icon: Bell },
};

function timeAgo(at: number): string {
    const minutes = Math.round((Date.now() - at) / 60_000);
    if (minutes < 1) return 'now';
    if (minutes < 60) return `${minutes}m`;
    if (minutes < 24 * 60) return `${Math.round(minutes / 60)}h`;
    return new Date(at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

/** Today / Yesterday / Earlier, by the newest notification in the row. */
function dayLabel(at: number): string {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    if (at >= start.getTime()) return 'Today';
    if (at >= start.getTime() - 86_400_000) return 'Yesterday';
    return 'Earlier';
}

/** Push is off on this device but could be on: offer it, once, until turned on or waved away. */
const NUDGE_KEY = 'vayu.pushNudge.dismissed';
export function usePushNudge(): { show: boolean; turnOn: () => void; dismiss: () => void } {
    const [show, setShow] = useState(false);
    useEffect(() => {
        let dismissed = false;
        try { dismissed = localStorage.getItem(NUDGE_KEY) === '1'; } catch { /* private mode */ }
        if (dismissed || !pushService.isSupported() || globalThis.Notification?.permission === 'denied') return;
        pushService.isEnabled().then(on => setShow(!on)).catch(() => undefined);
    }, []);
    const dismiss = () => {
        setShow(false);
        try { localStorage.setItem(NUDGE_KEY, '1'); } catch { /* private mode */ }
    };
    const turnOn = () => {
        pushService.enable()
            .then(() => { setShow(false); toast.success('Notifications turned on'); })
            .catch(e => toast.error((e as Error).message || 'Could not turn on notifications'));
    };
    return { show, turnOn, dismiss };
}

/** "Get notified on this device" — on Home and at the top of the bell. */
export const PushNudge: React.FC<{ className?: string }> = ({ className = '' }) => {
    const { show, turnOn, dismiss } = usePushNudge();
    if (!show) return null;
    return (
        <div className={`neu-card flex items-center gap-3 p-3 ${className}`}>
            <span className="w-9 h-9 shrink-0 rounded-full neu-inset flex items-center justify-center text-gold-700 dark:text-gold-300"><BellRing size={18} /></span>
            <span className="flex-1 min-w-0">
                <span className="block text-[13px] font-medium text-[var(--neu-text)]">Notifications are off</span>
                <span className="block text-[12px] text-[var(--neu-text-dim)] line-clamp-2">Get inquiries, chats and payments on this device.</span>
            </span>
            <button type="button" onClick={turnOn} className="shrink-0 h-9 px-3.5 rounded-full neu-accent neu-btn text-[13px] font-medium active-scale">Turn on</button>
            <button type="button" onClick={dismiss} aria-label="Not now" className="shrink-0 -mr-1 w-9 h-9 rounded-full flex items-center justify-center text-[var(--neu-text-dim)]"><X size={16} /></button>
        </div>
    );
};

/** The bell's list. Tapping a row opens what it is about; × clears it from here. */
export const NotificationSheet: React.FC<{ onClose: () => void }> = ({ onClose }) => {
    const { notifications, setNotificationsState, openLink } = useInbox();
    const groups = useMemo(() => groupNotifications(notifications), [notifications]);
    // The rows' "new" marks are what was unseen when the bell opened; marking them seen must not wipe that.
    const [newKeys] = useState(() => new Set(groups.filter(g => g.unseen).map(g => g.key)));
    const [filter, setFilter] = useState<Kind | 'all'>('all');
    const kinds = useMemo(() => [...new Set(groups.map(g => kindOf(g.newest)))], [groups]);
    const shown = filter === 'all' ? groups : groups.filter(g => kindOf(g.newest) === filter);
    const closeRef = useRef<HTMLButtonElement>(null);
    useBackClose(true, onClose);

    // Looking at the bell is seeing what's in it: next time these aren't marked new.
    useEffect(() => {
        const unseen = notifications.filter(n => !n.seen).map(n => n.id);
        if (unseen.length) setNotificationsState(unseen, 'seen');
    }, [notifications, setNotificationsState]);

    useEffect(() => {
        closeRef.current?.focus();
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);

    const markAllRead = () => setNotificationsState(shown.flatMap(g => g.ids), 'opened');

    let lastDay = '';
    let row = 0;
    return (
        <FullScreenPortal>
            <dialog open aria-modal="true" aria-label="Notifications" className="neu-sheet lg:w-[min(440px,94%)]! z-50 bell-panel-in">
                <div className="flex items-center gap-2 p-3 pl-5 pt-[calc(1.75rem+var(--safe-top))] lg:pt-4">
                    <h2 className="flex-1 text-lg font-serif text-gold-700 dark:text-gold-300">Notifications</h2>
                    {shown.length > 0 && (
                        <button type="button" onClick={markAllRead} className="h-9 px-3 rounded-full flex items-center gap-1.5 text-[12px] font-medium text-[var(--neu-text)] neu-raised-sm neu-btn active-scale">
                            <CheckCheck size={14} /> Mark all read
                        </button>
                    )}
                    <button ref={closeRef} onClick={onClose} className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale" aria-label="Close">
                        <X size={20} />
                    </button>
                </div>
                {kinds.length > 1 && (
                    <div role="tablist" aria-label="Show" className="flex gap-2 overflow-x-auto no-scrollbar neu-scroll-x-fade px-4 pb-2">
                        {(['all', ...kinds] as const).map(k => (
                            <button key={k} type="button" role="tab" aria-selected={filter === k} onClick={() => setFilter(k)}
                                className={`shrink-0 h-8 px-3 rounded-full text-[12px] font-medium ${filter === k ? 'neu-inset text-gold-700 dark:text-gold-300' : 'neu-raised-sm text-[var(--neu-text-dim)]'}`}>
                                {k === 'all' ? 'All' : KINDS[k].label}
                            </button>
                        ))}
                    </div>
                )}
                <ul className="flex-1 overflow-y-auto no-scrollbar px-3 pb-[calc(1rem+var(--safe-bottom-ui,0px))]">
                    <li className="list-none"><PushNudge className="mb-3" /></li>
                    {shown.map(({ key, newest, ids }) => {
                        const day = dayLabel(newest.createdAt);
                        const heading = day !== lastDay ? day : null;
                        lastDay = day;
                        const { icon: Icon } = KINDS[kindOf(newest)];
                        const isNew = newKeys.has(key);
                        return (
                            <React.Fragment key={key}>
                                {heading && <li className="list-none px-2 pt-2 pb-1.5 text-[11px] font-medium uppercase tracking-[0.12em] text-[var(--neu-text-dim)]">{heading}</li>}
                                <li className="group neu-card bell-row-in flex items-start gap-3 p-3 mb-2 transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.035]" style={{ '--i': row++ } as React.CSSProperties}>
                                    <span className="relative w-9 h-9 shrink-0 rounded-full neu-inset flex items-center justify-center text-gold-700 dark:text-gold-300 transition-colors duration-200 group-hover:bg-green-600 group-hover:text-white dark:group-hover:bg-green-500">
                                        <Icon size={16} />
                                        {isNew && <span aria-label="New" className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-green-500 ring-2 ring-[var(--neu-bg)]" />}
                                    </span>
                                    <button
                                        type="button"
                                        className="flex-1 min-w-0 text-left"
                                        onClick={() => {
                                            setNotificationsState(ids, 'opened');
                                            onClose();
                                            openLink(newest.link);
                                        }}
                                    >
                                        <span className="flex items-baseline gap-2">
                                            <span className={`flex-1 min-w-0 truncate text-[14px] text-[var(--neu-text)] ${isNew ? 'font-semibold' : 'font-medium'}`}>{newest.title}</span>
                                            <span className="shrink-0 text-[11px] text-[var(--neu-text-dim)] tabular-nums">{timeAgo(newest.createdAt)}</span>
                                        </span>
                                        <span className="mt-0.5 flex items-center gap-2">
                                            <span className="flex-1 min-w-0 line-clamp-2 text-[12px] text-[var(--neu-text-dim)]">{newest.body}</span>
                                            {ids.length > 1 && <span className="shrink-0 text-[11px] font-medium text-green-700 dark:text-green-400">{ids.length} new</span>}
                                        </span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setNotificationsState(ids, 'dismissed')}
                                        aria-label={`Dismiss: ${newest.title}`}
                                        className="shrink-0 -mr-1.5 -mt-1.5 w-10 h-10 rounded-full flex items-center justify-center text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
                                    >
                                        <X size={14} />
                                    </button>
                                </li>
                            </React.Fragment>
                        );
                    })}
                    {shown.length === 0 && (
                        <li className="list-none py-16 flex flex-col items-center gap-2 text-sm text-[var(--neu-text-dim)]">
                            <CheckCheck size={24} className="text-gold-600 dark:text-gold-300" />
                            You're all caught up.
                        </li>
                    )}
                </ul>
            </dialog>
        </FullScreenPortal>
    );
};

/** A round bell button with its count, for page headers on phones. */
export const BellButton: React.FC<{ className?: string }> = ({ className = 'w-10 h-10 neu-raised-sm neu-btn text-brand-900 dark:text-gold-400' }) => {
    const { unreadCount } = useInbox();
    const [open, setOpen] = useState(false);
    return (
        <>
            <button
                type="button"
                onClick={() => setOpen(true)}
                aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'}
                className={`relative rounded-full flex items-center justify-center active-scale ${className}`}
            >
                <Bell size={18} />
                <CountBadge count={unreadCount} className="absolute -top-1 -right-1" />
            </button>
            {open && <NotificationSheet onClose={() => setOpen(false)} />}
        </>
    );
};
