import React, { useEffect, useRef, useState } from 'react';
import { Home, Image, MessageCircle, Inbox, LayoutGrid, X, Bell, User, ShieldCheck } from 'lucide-react';
import { ViewState } from '../types';
import { CanFn, canOpenView } from '../access';
import { CountBadge, useInbox } from '../hooks/useInbox';
import { useBackClose } from '../hooks/useBackClose';
import { FullScreenPortal } from './FullScreenPortal';
import { NAV_GROUPS } from './navConfig';
import { NotificationSheet } from './NotificationBell';
import { useAppChrome } from './Layout';

interface BottomNavProps {
    currentView: ViewState;
    onChangeView: (view: ViewState) => void;
    /** Tabs the person's role can't open are left out. */
    can: CanFn;
}

const MORE = 'more' as const;
type DockId = ViewState | typeof MORE;

// Four daily screens plus More, which holds every other one: five tabs keep
// each label readable, and no screen is reachable only from a Home tile.
const NAV_ITEMS: { id: DockId; label: string; icon: React.ElementType }[] = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'artworks', label: 'Inventory', icon: Image },
    { id: 'inquiry', label: 'Inquiry', icon: Inbox },
    { id: 'messaging', label: 'Messages', icon: MessageCircle },
    { id: MORE, label: 'More', icon: LayoutGrid },
];

/** Every screen the dock doesn't hold, grouped as in the desktop sidebar. */
const MoreSheet: React.FC<{ currentView: ViewState; can: CanFn; docked: Set<DockId>; onPick: (v: ViewState) => void; onClose: () => void; onBell: () => void }> = ({ currentView, can, docked, onPick, onClose, onBell }) => {
    useBackClose(true, onClose);
    const { isAdmin, openAdmin } = useAppChrome();
    const { unreadCount } = useInbox();
    // You: what the phone otherwise only reaches from Home's header.
    const you: { key: string; label: string; icon: React.ElementType; count?: number; active?: boolean; onClick: () => void }[] = [
        { key: 'bell', label: 'Notifications', icon: Bell, count: unreadCount, onClick: onBell },
        { key: 'profile', label: 'Profile', icon: User, active: currentView === 'profile', onClick: () => onPick('profile') },
        ...(isAdmin || can('schedule', 'edit') || can('calendar', 'edit')
            ? [{ key: 'admin', label: 'Admin', icon: ShieldCheck, onClick: () => { onClose(); openAdmin(); } }] : []),
    ];
    const closeRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        closeRef.current?.focus();
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    const groups = NAV_GROUPS
        .map(g => ({ ...g, items: g.items.filter(i => !docked.has(i.id) && canOpenView(can, i.id)) }))
        .filter(g => g.items.length > 0);

    return (
        <FullScreenPortal>
            <dialog open aria-modal="true" aria-label="All sections" className="neu-sheet z-50 animate-fade-in-up">
                <div className="flex justify-between items-center p-3 pt-[calc(1.75rem+var(--safe-top))]">
                    <h2 className="pl-2 text-lg font-serif text-gold-700 dark:text-gold-300">All sections</h2>
                    <button ref={closeRef} onClick={onClose} className="neu-icon-btn text-gray-700 dark:text-gray-300 active-scale" aria-label="Close">
                        <X size={20} />
                    </button>
                </div>
                <div className="flex-1 overflow-y-auto no-scrollbar px-4 pb-[calc(1.5rem+var(--safe-bottom-ui,0px))] space-y-5">
                    <section>
                        <h3 className="px-1 mb-2 text-[11px] font-medium tracking-[0.12em] uppercase text-gray-500 dark:text-gray-400">You</h3>
                        <div className="grid grid-cols-3 gap-2.5">
                            {you.map(({ key, label, icon: Icon, count = 0, active, onClick }) => (
                                <button key={key} onClick={onClick} aria-current={active ? 'page' : undefined}
                                    className={`neu-card active-scale relative flex flex-col items-center justify-center gap-1.5 h-[76px] px-1 text-center ${active ? 'neu-inset text-gold-700 dark:text-gold-300' : 'text-gray-700 dark:text-gray-200'}`}>
                                    <span className="relative">
                                        <Icon size={20} strokeWidth={active ? 2.1 : 1.7} />
                                        <CountBadge count={count} className="absolute -top-2 left-3" />
                                    </span>
                                    <span className="text-xs leading-tight">{label}</span>
                                </button>
                            ))}
                        </div>
                    </section>
                    {groups.map(g => (
                        <section key={g.title}>
                            <h3 className="px-1 mb-2 text-[11px] font-medium tracking-[0.12em] uppercase text-gray-500 dark:text-gray-400">{g.title}</h3>
                            <div className="grid grid-cols-3 gap-2.5">
                                {g.items.map(({ id, label, icon: Icon }) => {
                                    const active = id === currentView;
                                    return (
                                        <button
                                            key={id}
                                            onClick={() => onPick(id)}
                                            aria-current={active ? 'page' : undefined}
                                            className={`neu-card active-scale flex flex-col items-center justify-center gap-1.5 h-[76px] px-1 text-center ${active ? 'neu-inset text-gold-700 dark:text-gold-300' : 'text-gray-700 dark:text-gray-200'}`}
                                        >
                                            <Icon size={20} strokeWidth={active ? 2.1 : 1.7} />
                                            <span className="text-xs leading-tight">{label}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </section>
                    ))}
                </div>
            </dialog>
        </FullScreenPortal>
    );
};

/** Neumorphic phone dock: an extruded bar whose single concave well glides to
 *  the active tab (styles: `.neu-dock*` in index.css). Pages clear it via
 *  PageBody's bottom padding. It sits just clear of the iPhone home indicator
 *  (inset − 18px + 6px ≈ 22pt), not a full inset + 10px above it: the 34pt
 *  inset is generous and the extra float read as dead space. */
export const BottomNav: React.FC<BottomNavProps> = ({ currentView, onChangeView, can }) => {
    const items = NAV_ITEMS.filter(item => item.id === MORE || canOpenView(can, item.id));
    const docked = new Set<DockId>(items.map(i => i.id));
    // A screen off the dock lights up More, so there's always a "you are here".
    const activeId: DockId = docked.has(currentView) ? currentView : MORE;
    const activeIndex = items.findIndex((item) => item.id === activeId);
    const { unreadInquiryIds, unreadChatTotal, unreadCount } = useInbox();
    // More carries the bell's count: on phones it's the one door to notifications from every page.
    const unreadOf: Partial<Record<DockId, number>> = { inquiry: unreadInquiryIds.size, messaging: unreadChatTotal, more: unreadCount };
    const [moreOpen, setMoreOpen] = useState(false);
    const [bellOpen, setBellOpen] = useState(false);

    return (
        <nav
            aria-label="Primary"
            className="neu-dock-scrim absolute bottom-0 inset-x-0 z-40 px-3 pt-5 pb-[calc(max(var(--safe-bottom-ui)-18px,0px)+6px)] pointer-events-none"
        >
            <div
                className="neu-dock pointer-events-auto mx-auto max-w-md flex p-[5px]"
                style={{ '--dock-count': items.length, '--dock-index': Math.max(activeIndex, 0) } as React.CSSProperties}
            >
                <span aria-hidden="true" className="neu-dock-well" />
                {items.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeId === item.id;
                    return (
                        <button
                            key={item.id}
                            onClick={() => (item.id === MORE ? setMoreOpen(true) : onChangeView(item.id))}
                            aria-current={isActive ? 'page' : undefined}
                            aria-haspopup={item.id === MORE ? 'dialog' : undefined}
                            className="neu-dock-item relative flex-1 min-w-0 h-[52px] flex flex-col items-center justify-center gap-[5px]"
                        >
                            <span className="relative">
                                <Icon size={19} strokeWidth={isActive ? 2.2 : 1.8} className="neu-dock-icon" />
                                <CountBadge count={unreadOf[item.id] ?? 0} className="absolute -top-1.5 left-3" />
                            </span>
                            <span className={`max-w-full truncate text-[10.5px] leading-[1.35] -my-[0.175em] ${isActive ? 'font-semibold' : 'font-medium'}`}>
                                {item.label}
                            </span>
                        </button>
                    );
                })}
            </div>
            {moreOpen && (
                <MoreSheet
                    currentView={currentView}
                    can={can}
                    docked={docked}
                    onClose={() => setMoreOpen(false)}
                    onPick={(v) => { setMoreOpen(false); onChangeView(v); }}
                    onBell={() => { setMoreOpen(false); setBellOpen(true); }}
                />
            )}
            {bellOpen && <NotificationSheet onClose={() => setBellOpen(false)} />}
        </nav>
    );
};
