// The signed-in person's bell and unread inquiries (server: inbox.ts), plus
// unread chat counted from the messages already synced. One copy for the
// whole app, shared through InboxContext: sidebar, dock, bell, inquiry list.
//
// The server is the source of truth: it is asked again on start, whenever
// the hub signals this person's inbox or an inquiry change, when the socket
// reconnects and when the tab comes back. Local changes are applied at once
// and then confirmed by that refetch. Switching organisation reloads the page,
// so one organisation's counts never carry into another's.

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Bell } from '../components/icons';
import { apiCall } from '../services/apiClient';
import { realtimeService } from '../services/realtimeService';
import type { Conversation, Message } from '../types';

/** Closes this device's notifications that match; browsers without them do nothing. */
function closeNotifications(match: (n: Notification) => boolean): void {
    navigator.serviceWorker?.getRegistration()
        .then(reg => reg?.getNotifications())
        .then(list => list?.filter(match).forEach(n => n.close()))
        .catch(() => undefined);
}

export interface BellNotification {
    id: string;
    groupKey: string;
    title: string;
    body: string;
    link: Record<string, unknown>;
    createdAt: number;
    /** Already there when the bell was last opened: in the list, not in the count. */
    seen: boolean;
}

interface InboxState {
    notifications: BellNotification[];
    /** The bell's count: things still waiting (not opened or dismissed), from the last 30 days.
     *  Opening the bell no longer clears it — handling each one does. */
    unreadCount: number;
    unreadInquiryIds: ReadonlySet<string>;
    /** Unread chat messages, per conversation. */
    unreadChats: ReadonlyMap<string, number>;
    unreadChatTotal: number;
    /** Seen (the bell was opened): out of the count. Tapped or dismissed: gone from the bell. Nothing else changes. */
    setNotificationsState: (ids: string[], state: 'seen' | 'opened' | 'dismissed') => void;
    /** Details opened (read), or "Mark unread". */
    setInquiryRead: (inquiryId: string, read: boolean) => void;
    /** Goes where a notification leads (the same as tapping its push). */
    openLink: (link: Record<string, unknown>) => void;
}

const EMPTY: InboxState = {
    notifications: [], unreadCount: 0, unreadInquiryIds: new Set(), unreadChats: new Map(), unreadChatTotal: 0,
    setNotificationsState: () => { }, setInquiryRead: () => { }, openLink: () => { },
};

export const InboxContext = createContext<InboxState>(EMPTY);
export const useInbox = () => useContext(InboxContext);

/** The bell keeps a month: older notifications drop out of the list and the count. */
export const RECENT_MS = 30 * 24 * 60 * 60 * 1000;

/** One row per source (one chat, one inquiry): the count counts rows, not pings. */
export const countRows = (list: BellNotification[]): number => new Set(list.map(n => n.groupKey || n.id)).size;

/** Events that can change this person's inbox. */
const INBOX_ENTITIES = new Set(['inbox', 'inquiry']);

/** Unread chat: others' messages I haven't read, in conversations I'm in (admins see others' chats too). */
export function countUnreadChats(conversations: Conversation[], messages: Message[], me: string): Map<string, number> {
    const mine = new Set(conversations.filter(c => c.participantIds.includes(me)).map(c => c.id));
    const counts = new Map<string, number>();
    for (const m of messages) {
        if (m.senderId === me || !mine.has(m.conversationId) || readByMe(m, me)) continue;
        counts.set(m.conversationId, (counts.get(m.conversationId) ?? 0) + 1);
    }
    return counts;
}

/**
 * A chat notification can go once `me` has read the message it shows, here
 * or on another device, as on WhatsApp. One for a message not synced yet stays.
 */
export function chatNotificationRead(tag: string, data: { messageId?: unknown } | null, messages: Message[], me: string): boolean {
    if (!tag.startsWith('conv-')) return false;
    const msg = messages.find(m => m.id === data?.messageId);
    return !!msg && readByMe(msg, me);
}

/** `status: read` flips when anyone reads (a group's first reader), so it only counts for messages from before per-person receipts. */
const readByMe = (m: Message, me: string): boolean => m.readBy ? !!m.readBy[me] : m.status === 'read';

/** A banner for what arrived while the app is open; tapping it goes there. */
function announce(fresh: BellNotification[], open: (link: Record<string, unknown>) => void): void {
    const first = fresh[0];
    const more = countRows(fresh) - 1;
    toast(t => (
        <button type="button" className="text-left min-w-0" onClick={() => { toast.dismiss(t.id); open(first.link); }}>
            <span className="block text-[13px] font-medium text-[var(--neu-text)] truncate max-w-[16rem]">{first.title}</span>
            <span className="block text-[12px] text-[var(--neu-text-dim)] truncate max-w-[16rem]">
                {more > 0 ? `${first.body} · and ${more} more` : first.body}
            </span>
        </button>
    ), { id: 'inbox-arrival', icon: <Bell size={16} className="shrink-0 text-gold-600 dark:text-gold-300" />, duration: 5000 });
}

export function useInboxState(
    userId: string | undefined, conversations: Conversation[], messages: Message[], openLink: InboxState['openLink'],
): InboxState {
    const [notifications, setNotifications] = useState<BellNotification[]>([]);
    const [unreadInquiryIds, setUnreadInquiryIds] = useState<ReadonlySet<string>>(new Set());
    // Only the newest answer counts: a slow, older reply never overwrites a newer one.
    const generation = useRef(0);
    // Ids already shown, so a refresh only announces what's new; null until the first load.
    const known = useRef<Set<string> | null>(null);
    const openRef = useRef(openLink);
    openRef.current = openLink;

    const refresh = useCallback(async () => {
        if (!userId) return;
        const mine = ++generation.current;
        try {
            const box = await apiCall<{ notifications: BellNotification[]; unreadInquiryIds: string[] }>('/inbox');
            if (mine !== generation.current) return;
            const fresh = known.current ? box.notifications.filter(n => !known.current!.has(n.id) && !n.seen) : [];
            known.current = new Set(box.notifications.map(n => n.id));
            if (fresh.length && document.visibilityState === 'visible') announce(fresh, link => openRef.current(link));
            setNotifications(box.notifications);
            setUnreadInquiryIds(new Set(box.unreadInquiryIds));
        } catch {
            /* offline: keep what is shown; the next signal or focus asks again */
        }
    }, [userId]);

    useEffect(() => {
        known.current = null;
        if (!userId) {
            setNotifications([]);
            setUnreadInquiryIds(new Set());
            return;
        }
        void refresh();
        const unsubscribe = realtimeService.subscribe(event => {
            // An empty list means "reconnected": things may have been missed.
            if (event.type === 'invalidate' && (event.events.length === 0 || event.events.some(e => INBOX_ENTITIES.has(e.entity)))) void refresh();
        });
        const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            generation.current++; // drop any reply still on its way
            unsubscribe();
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [userId, refresh]);

    const setNotificationsState = useCallback((ids: string[], state: 'seen' | 'opened' | 'dismissed') => {
        if (ids.length === 0) return;
        const changed = new Set(ids);
        generation.current++; // a reply already on its way would bring them back
        setNotifications(prev => (state === 'seen'
            ? prev.map(n => (changed.has(n.id) ? { ...n, seen: true } : n))
            : prev.filter(n => !changed.has(n.id))));
        apiCall('/inbox/notifications', { method: 'POST', body: JSON.stringify({ ids, state }) })
            .catch(() => undefined)
            .finally(() => void refresh());
    }, [refresh]);

    const setInquiryRead = useCallback((inquiryId: string, read: boolean) => {
        if (read) closeNotifications(n => n.tag === `inquiry-${inquiryId}`);
        generation.current++;
        setUnreadInquiryIds(prev => {
            if (prev.has(inquiryId) !== read) return prev;
            const next = new Set(prev);
            if (read) next.delete(inquiryId); else next.add(inquiryId);
            return next;
        });
        apiCall('/inbox/read', { method: 'POST', body: JSON.stringify({ inquiryId, unread: !read }) })
            .catch(() => undefined)
            .finally(() => void refresh());
    }, [refresh]);

    const unreadChats = useMemo(() => (userId ? countUnreadChats(conversations, messages, userId) : new Map<string, number>()), [conversations, messages, userId]);
    const unreadChatTotal = useMemo(() => [...unreadChats.values()].reduce((a, b) => a + b, 0), [unreadChats]);
    // A month of notifications: older ones stay on the server but leave the bell.
    const recent = useMemo(() => {
        const since = Date.now() - RECENT_MS;
        return notifications.filter(n => n.createdAt >= since);
    }, [notifications]);
    const unreadCount = useMemo(() => countRows(recent), [recent]);

    // A chat's notification goes when its message is read, here or (once synced) elsewhere.
    useEffect(() => {
        if (userId) closeNotifications(n => chatNotificationRead(n.tag, n.data, messages, userId));
    }, [userId, messages]);
    // The bell's row for that message goes too, on every device.
    useEffect(() => {
        if (!userId) return;
        const read = notifications.filter(n => chatNotificationRead(n.groupKey, n.link, messages, userId)).map(n => n.id);
        if (read.length) setNotificationsState(read, 'opened');
    }, [userId, notifications, messages, setNotificationsState]);

    return useMemo(() => ({
        notifications: recent, unreadCount, unreadInquiryIds, unreadChats, unreadChatTotal, setNotificationsState, setInquiryRead, openLink,
    }), [recent, unreadCount, unreadInquiryIds, unreadChats, unreadChatTotal, setNotificationsState, setInquiryRead, openLink]);
}

/** 0 hides; above 99 reads 99+. */
export const badgeText = (count: number): string | null => {
    if (count <= 0) return null;
    return count > 99 ? '99+' : String(count);
};

/** A small count on a nav item; takes no room when there is nothing to count. */
export const CountBadge: React.FC<{ count: number; className?: string }> = ({ count, className = '' }) => {
    const text = badgeText(count);
    if (!text) return null;
    return (
        <span
            aria-label={`${count} unread`}
            className={`min-w-[1.25rem] h-[1.25rem] px-1 rounded-full unread-glow text-[11px] font-semibold leading-none tabular-nums flex items-center justify-center ${className}`}
        >
            {text}
        </span>
    );
};
