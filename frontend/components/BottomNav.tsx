import React, { useState } from 'react';
import { Home, Image, Library, MessageCircle, Inbox, Sparkles } from './icons';
import { ViewState } from '../types';
import { CanFn, canOpenView } from '../access';
import { CountBadge, useInbox } from '../hooks/useInbox';
import { CatalogPdfPill } from './CatalogPdfBar';

interface BottomNavProps {
    currentView: ViewState;
    onChangeView: (view: ViewState) => void;
    /** Tabs the person's role can't open are left out. */
    can: CanFn;
}

// Every other screen is one tap away in Home's Quick access.
const NAV_ITEMS: { id: ViewState; label: string; icon: React.ElementType }[] = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'artworks', label: 'Inventory', icon: Image },
    { id: 'collections', label: 'Collections', icon: Library },
    { id: 'messaging', label: 'Messages', icon: MessageCircle },
    { id: 'inquiry', label: 'Inquiries', icon: Inbox },
];

/** Neumorphic phone dock: an extruded bar whose single concave well glides to
 *  the active tab (styles: `.neu-dock*` in index.css). Pages clear it via
 *  PageBody's bottom padding. It sits just clear of the iPhone home indicator
 *  (inset − 18px + 6px ≈ 22pt), not a full inset + 10px above it: the 34pt
 *  inset is generous and the extra float read as dead space. */
export const BottomNav: React.FC<BottomNavProps> = ({ currentView, onChangeView, can }) => {
    const items = NAV_ITEMS.filter(item => canOpenView(can, item.id));
    const activeIndex = items.findIndex((item) => item.id === currentView);
    const { unreadInquiryIds, unreadChatTotal } = useInbox();
    const unreadOf: Partial<Record<ViewState, number>> = { inquiry: unreadInquiryIds.size, messaging: unreadChatTotal };

    // Where the well sits. Off-dock views (Profile, Calendar…) fade it out in
    // place, so coming back it reappears there instead of sweeping from tab 0.
    const [wellIndex, setWellIndex] = useState(Math.max(activeIndex, 0));
    if (activeIndex >= 0 && activeIndex !== wellIndex) setWellIndex(activeIndex);

    return (
        <nav
            aria-label="Primary"
            className="neu-dock-scrim absolute bottom-0 inset-x-0 z-40 px-3 pt-5 pb-[calc(max(var(--safe-bottom-ui)-18px,0px)+6px)] pointer-events-none"
        >
            <CatalogPdfPill onOpen={() => onChangeView('catalogs')} />
            <div className="mx-auto max-w-md flex items-center gap-2">
            <div
                className="neu-dock pointer-events-auto flex-1 min-w-0 flex p-[5px]"
                style={{ '--dock-count': items.length, '--dock-index': wellIndex } as React.CSSProperties}
            >
                <span aria-hidden="true" className="neu-dock-well" style={{ opacity: activeIndex >= 0 ? 1 : 0 }} />
                {items.map((item) => {
                    const Icon = item.icon;
                    const isActive = currentView === item.id;
                    return (
                        <button
                            key={item.id}
                            onClick={() => onChangeView(item.id)}
                            aria-current={isActive ? 'page' : undefined}
                            className="neu-dock-item relative flex-1 min-w-0 h-[52px] flex flex-col items-center justify-center gap-[5px]"
                        >
                            <span className="relative">
                                <Icon size={19} strokeWidth={isActive ? 2.5 : 2} className="neu-dock-icon" />
                                <CountBadge count={unreadOf[item.id] ?? 0} className="absolute -top-1.5 left-3" />
                            </span>
                            <span className={`max-w-full truncate text-[11px] leading-[1.35] -my-[0.175em] ${isActive ? 'font-semibold' : 'font-medium'}`}>
                                {item.label}
                            </span>
                        </button>
                    );
                })}
            </div>
            {/* Ask AI: its own round button beside the dock, one tap from every page. */}
            {canOpenView(can, 'assistant') && (
                <button
                    type="button"
                    onClick={() => onChangeView('assistant')}
                    aria-current={currentView === 'assistant' ? 'page' : undefined}
                    className="pointer-events-auto shrink-0 w-[62px] h-[62px] rounded-full neu-mark flex flex-col items-center justify-center gap-0.5 shadow-lg active-scale"
                >
                    <Sparkles size={18} aria-hidden />
                    <span className="text-[11px] font-semibold leading-none">Ask AI</span>
                </button>
            )}
            </div>
        </nav>
    );
};
