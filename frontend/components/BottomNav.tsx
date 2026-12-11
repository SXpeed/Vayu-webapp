import React, { useState } from 'react';
import { Home, Image, MessageCircle, Inbox, LayoutGrid, Search } from 'lucide-react';
import { openAppSearch } from './AppSearch';
import { ViewState } from '../types';
import { CanFn, canOpenView } from '../access';
import { CountBadge, useInbox } from '../hooks/useInbox';
import { NAV_GROUPS } from './navConfig';
import { Sheet } from './Sheet';

interface BottomNavProps {
    currentView: ViewState;
    onChangeView: (view: ViewState) => void;
    /** Tabs the person's role can't open are left out. */
    can: CanFn;
}

const DOCK: { id: ViewState; label: string; icon: React.ElementType }[] = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'artworks', label: 'Inventory', icon: Image },
    { id: 'inquiry', label: 'Inquiries', icon: Inbox },
    { id: 'messaging', label: 'Messages', icon: MessageCircle },
];
const DOCKED = new Set(DOCK.map(d => d.id));

/** Every other screen, grouped as in the desktop sidebar. */
const MoreSheet: React.FC<{ currentView: ViewState; can: CanFn; onPick: (view: ViewState) => void; onClose: () => void }> = ({ currentView, can, onPick, onClose }) => (
    <Sheet label="All screens" onClose={onClose}>
        <div className="px-4 pt-3 pb-2">
            <div aria-hidden="true" className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--neu-text-dim)] opacity-30" />
            <button type="button" onClick={() => { onClose(); openAppSearch(); }}
                className="w-full mb-4 flex items-center gap-2 neu-inset rounded-full px-4 h-12 text-left text-[var(--neu-text-dim)]">
                <Search size={18} aria-hidden="true" />
                <span>Search everything</span>
            </button>
            {NAV_GROUPS.map(group => {
                const items = group.items.filter(i => !DOCKED.has(i.id) && canOpenView(can, i.id));
                if (!items.length) return null;
                return (
                    <section key={group.title} className="mb-4">
                        <h2 className="px-1 mb-2 text-[12px] font-semibold uppercase tracking-wider text-[var(--neu-text-dim)]">{group.title}</h2>
                        <div className="grid grid-cols-4 gap-2">
                            {items.map(({ id, label, icon: Icon }) => (
                                <button key={id} type="button" onClick={() => onPick(id)} aria-current={currentView === id ? 'page' : undefined}
                                    className={`neu-card min-h-[72px] flex flex-col items-center justify-center gap-1.5 px-1 py-2 rounded-2xl text-[12px] font-medium text-center leading-tight active-scale ${currentView === id ? 'ring-2 ring-gold-500' : ''}`}>
                                    <Icon size={20} aria-hidden="true" />
                                    <span className="line-clamp-2">{label}</span>
                                </button>
                            ))}
                        </div>
                    </section>
                );
            })}
        </div>
    </Sheet>
);

/** Neumorphic phone dock: an extruded bar whose single concave well glides to
 *  the active tab (styles: `.neu-dock*` in index.css). Four screens and More,
 *  which holds every other screen. Pages clear it via PageBody's bottom padding.
 *  It sits just clear of the iPhone home indicator. */
export const BottomNav: React.FC<BottomNavProps> = ({ currentView, onChangeView, can }) => {
    const [moreOpen, setMoreOpen] = useState(false);
    const items = DOCK.filter(item => canOpenView(can, item.id));
    const onMore = !DOCKED.has(currentView);
    const activeIndex = onMore ? items.length : items.findIndex(item => item.id === currentView);
    const { unreadInquiryIds, unreadChatTotal } = useInbox();
    const unreadOf: Partial<Record<ViewState, number>> = { inquiry: unreadInquiryIds.size, messaging: unreadChatTotal };

    const tab = (key: string, label: string, Icon: React.ElementType, isActive: boolean, onClick: () => void, count = 0) => (
        <button
            key={key}
            type="button"
            onClick={onClick}
            aria-current={isActive ? 'page' : undefined}
            className="neu-dock-item relative flex-1 min-w-0 h-[52px] flex flex-col items-center justify-center gap-[5px]"
        >
            <span className="relative">
                <Icon size={20} className="neu-dock-icon" />
                <CountBadge count={count} className="absolute -top-1.5 left-3" />
            </span>
            <span className={`max-w-full truncate text-[11px] leading-[1.35] -my-[0.175em] ${isActive ? 'font-semibold' : 'font-medium'}`}>
                {label}
            </span>
        </button>
    );

    return (
        <nav
            aria-label="Primary"
            className="neu-dock-scrim absolute bottom-0 inset-x-0 z-40 px-3 pt-5 pb-[calc(max(var(--safe-bottom-ui)-18px,0px)+6px)] pointer-events-none"
        >
            <div
                className="neu-dock pointer-events-auto mx-auto max-w-md flex p-[5px]"
                style={{ '--dock-count': items.length + 1, '--dock-index': Math.max(activeIndex, 0) } as React.CSSProperties}
            >
                <span aria-hidden="true" className="neu-dock-well" />
                {items.map(item => tab(item.id, item.label, item.icon, currentView === item.id, () => onChangeView(item.id), unreadOf[item.id] ?? 0))}
                {tab('more', 'More', LayoutGrid, onMore, () => setMoreOpen(true))}
            </div>
            {moreOpen && (
                <MoreSheet currentView={currentView} can={can}
                    onPick={view => { setMoreOpen(false); onChangeView(view); }} onClose={() => setMoreOpen(false)} />
            )}
        </nav>
    );
};
