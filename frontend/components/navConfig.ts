import type React from 'react';
import {
    Home, Image, Library, BookOpen, MessageCircle, Inbox, Users, CalendarDays, Clock,
    FileText, CreditCard, CalendarClock, HandCoins, Mic, Sparkles, Megaphone,
} from 'lucide-react';
import type { ViewState } from '../types';

export interface NavItem {
    id: ViewState;
    label: string;
    icon: React.ElementType;
    /** Colour of the icon's well (home-tint-* in index.css / theme-revamp.css). */
    tint: string;
}

/** Every screen, grouped the way people think about the work. The desktop
 *  sidebar and the phone's More sheet both read this, so they never drift. */
export const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
    // Untitled: the two places people start from sit above the groups.
    {
        title: '',
        items: [
            { id: 'home', label: 'Home', icon: Home, tint: 'home-tint-gold' },
            { id: 'assistant', label: 'Ask AI', icon: Sparkles, tint: 'home-tint-violet' },
        ],
    },
    {
        title: 'Studio',
        items: [
            { id: 'artworks', label: 'Inventory', icon: Image, tint: 'home-tint-blue' },
            { id: 'collections', label: 'Collections', icon: Library, tint: 'home-tint-amber' },
            { id: 'catalogs', label: 'Catalogs', icon: BookOpen, tint: 'home-tint-teal' },
        ],
    },
    {
        title: 'Clients',
        items: [
            { id: 'contacts', label: 'Contacts', icon: Users, tint: 'home-tint-violet' },
            { id: 'inquiry', label: 'Inquiries', icon: Inbox, tint: 'home-tint-blue' },
            { id: 'messaging', label: 'Messages', icon: MessageCircle, tint: 'home-tint-green' },
            { id: 'social', label: 'Invites', icon: Megaphone, tint: 'home-tint-rose' },
        ],
    },
    {
        title: 'Money',
        items: [
            { id: 'sales', label: 'Sales', icon: HandCoins, tint: 'home-tint-green' },
            { id: 'invoice', label: 'Billing', icon: FileText, tint: 'home-tint-amber' },
            { id: 'payments', label: 'Payment links', icon: CreditCard, tint: 'home-tint-teal' },
        ],
    },
    {
        title: 'Team',
        items: [
            { id: 'calendar', label: 'Calendar', icon: CalendarDays, tint: 'home-tint-rose' },
            { id: 'attendance', label: 'Attendance', icon: Clock, tint: 'home-tint-blue' },
            { id: 'schedule', label: 'Staff roster', icon: CalendarClock, tint: 'home-tint-violet' },
            { id: 'meetings', label: 'Meetings', icon: Mic, tint: 'home-tint-teal' },
        ],
    },
];

/** Each screen's own address, so a page can be refreshed, bookmarked and shared. */
const VIEW_PATHS: Record<ViewState, string> = {
    login: '/', home: '/', artworks: '/inventory', collections: '/collections', catalogs: '/catalogs',
    assistant: '/ask', contacts: '/contacts', inquiry: '/inquiries', messaging: '/messages', social: '/invites',
    sales: '/sales', invoice: '/billing', payments: '/payment-links', calendar: '/calendar',
    attendance: '/attendance', schedule: '/roster', meetings: '/meetings',
    profile: '/profile', activity: '/activity',
};

export const pathOfView = (view: ViewState): string => VIEW_PATHS[view];

/** Addresses screens had before, so old bookmarks keep working. */
const OLD_PATHS: Record<string, ViewState> = { '/social': 'social', '/inquiry': 'inquiry' };

/** The screen an address names; null for `/` and unknown paths. */
export const viewOfPath = (path: string): ViewState | null => {
    let clean = path;
    while (clean.length > 1 && clean.endsWith('/')) clean = clean.slice(0, -1);
    if (clean === '/') return null;
    if (OLD_PATHS[clean]) return OLD_PATHS[clean];
    const hit = (Object.keys(VIEW_PATHS) as ViewState[]).find(v => VIEW_PATHS[v] === clean);
    return hit ?? null;
};

const LABELS: Partial<Record<ViewState, string>> = {
    ...Object.fromEntries(NAV_GROUPS.flatMap(g => g.items).map(i => [i.id, i.label])),
    profile: 'Profile',
    activity: 'Activity',
};

/** The tab title's page name. */
export const labelOfView = (view: ViewState): string =>
    LABELS[view] ?? 'Sign in';
