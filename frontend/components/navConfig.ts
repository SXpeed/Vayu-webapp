import type React from 'react';
import {
    Home, Image, Library, BookOpen, MessageCircle, Inbox, Users, CalendarDays, Clock,
    FileText, CreditCard, CalendarClock, HandCoins, Mic, Sparkles, Megaphone, UserRound,
} from 'lucide-react';
import type { ViewState } from '../types';

export interface NavItem {
    id: ViewState;
    label: string;
    icon: React.ElementType;
}

/** Every screen, grouped the way people think about the work. The desktop
 *  sidebar and the phone's More sheet both read this, so they never drift. */
export const NAV_GROUPS: { title: string; items: NavItem[] }[] = [
    {
        title: 'Studio',
        items: [
            { id: 'home', label: 'Home', icon: Home },
            { id: 'artworks', label: 'Inventory', icon: Image },
            { id: 'collections', label: 'Collections', icon: Library },
            { id: 'catalogs', label: 'Catalogs', icon: BookOpen },
            { id: 'assistant', label: 'Ask AI', icon: Sparkles },
        ],
    },
    {
        title: 'Clients',
        items: [
            { id: 'contacts', label: 'Contacts', icon: Users },
            { id: 'inquiry', label: 'Inquiries', icon: Inbox },
            { id: 'messaging', label: 'Messages', icon: MessageCircle },
            { id: 'social', label: 'Invites', icon: Megaphone },
        ],
    },
    {
        title: 'Money',
        items: [
            { id: 'sales', label: 'Sales', icon: HandCoins },
            { id: 'invoice', label: 'Billing', icon: FileText },
            { id: 'payments', label: 'Payment links', icon: CreditCard },
        ],
    },
    {
        title: 'Team',
        items: [
            { id: 'calendar', label: 'Calendar', icon: CalendarDays },
            { id: 'attendance', label: 'Attendance', icon: Clock },
            { id: 'schedule', label: 'Staff roster', icon: CalendarClock },
            { id: 'meetings', label: 'Meetings', icon: Mic },
            { id: 'myspace', label: 'My Space', icon: UserRound },
        ],
    },
];

/** Each screen's own address, so a page can be refreshed, bookmarked and shared. */
const VIEW_PATHS: Record<ViewState, string> = {
    login: '/', home: '/', artworks: '/inventory', collections: '/collections', catalogs: '/catalogs',
    assistant: '/ask', contacts: '/contacts', inquiry: '/inquiries', messaging: '/messages', social: '/invites',
    sales: '/sales', invoice: '/billing', payments: '/payment-links', calendar: '/calendar',
    attendance: '/attendance', schedule: '/roster', meetings: '/meetings', myspace: '/my-space',
    profile: '/profile', activity: '/activity',
};

export const pathOfView = (view: ViewState): string => VIEW_PATHS[view];

/** Addresses screens had before, so old bookmarks keep working. */
const OLD_PATHS: Record<string, ViewState> = { '/social': 'social', '/inquiry': 'inquiry' };

/** The screen an address names; null for `/` and unknown paths. */
export const viewOfPath = (path: string): ViewState | null => {
    const clean = path.replace(/\/+$/, '') || '/';
    if (clean === '/') return null;
    if (OLD_PATHS[clean]) return OLD_PATHS[clean];
    const hit = (Object.keys(VIEW_PATHS) as ViewState[]).find(v => VIEW_PATHS[v] === clean);
    return hit ?? null;
};

const LABELS: Partial<Record<ViewState, string>> = Object.fromEntries(
    NAV_GROUPS.flatMap(g => g.items).map(i => [i.id, i.label]),
);

/** The tab title's page name. */
export const labelOfView = (view: ViewState): string =>
    LABELS[view] ?? (view === 'profile' ? 'Profile' : view === 'activity' ? 'Activity' : 'Sign in');
