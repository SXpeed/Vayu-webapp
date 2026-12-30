import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Settings, Wind, Bell, Search, PanelLeftClose, PanelLeftOpen } from './icons';
import { openAppSearch } from './AppSearch';
import { ViewState } from '../types';
import { CanFn, canOpenView } from '../access';
import { useBranding } from '../useBranding';
import { toBodyPx } from '../uiSize';
import { CountBadge, useInbox } from '../hooks/useInbox';
import { NotificationSheet } from './NotificationBell';
import { NAV_GROUPS } from './navConfig';
import { CatalogPdfRing } from './CatalogPdfBar';
import { askOpenStudio, percentDone, useRunningCatalogPdf } from '../services/runningCatalogPdf';

interface SidebarProps {
    currentView: ViewState;
    onNavigate: (view: ViewState) => void;
    isAdmin?: boolean;
    /** Sections the person's role can't open are left out. */
    can: CanFn;
    onOpenAdmin?: () => void;
    /** Icon-only rail instead of the full sidebar. */
    collapsed?: boolean;
    onToggleCollapsed?: () => void;
    /** Shown on the profile card when expanded. */
    userName?: string;
}

/**
 * Desktop navigation (lg+; phones use BottomNav). The only chrome in the app:
 * brand, navigation, search, notifications, admin and profile live here, so
 * no page repeats them. A floating glass panel; every page has its own
 * coloured icon (navConfig.ts), and the current page sits on an accent pill.
 */
export const Sidebar: React.FC<SidebarProps> = ({
    currentView, onNavigate, isAdmin = false, can, onOpenAdmin,
    collapsed = false, onToggleCollapsed, userName,
}) => {
    const branding = useBranding();
    // Only what this role can open; groups left empty disappear.
    const groups = NAV_GROUPS
        .map(g => ({ ...g, items: g.items.filter(item => canOpenView(can, item.id)) }))
        .filter(g => g.items.length > 0);
    // Collapsed rail: one floating label beside the hovered/focused icon,
    // rendered fixed so the list's scroll clip can't cut it off.
    const [tip, setTip] = useState<{ label: string; top: number; left: number } | null>(null);
    const showTip = (label: string) => (e: React.SyntheticEvent<HTMLElement>) => {
        if (!collapsed) return;
        const r = e.currentTarget.getBoundingClientRect();
        setTip({ label, top: toBodyPx(r.top + r.height / 2), left: toBodyPx(r.right) + 12 });
    };
    const hideTip = () => setTip(null);
    const tipProps = (label: string) => ({ onMouseEnter: showTip(label), onMouseLeave: hideTip, onFocus: showTip(label), onBlur: hideTip });
    const { unreadCount, unreadInquiryIds, unreadChatTotal } = useInbox();
    const [bellOpen, setBellOpen] = useState(false);
    const catalogPdf = useRunningCatalogPdf();
    const unreadOf: Partial<Record<ViewState, number>> = { inquiry: unreadInquiryIds.size, messaging: unreadChatTotal };
    const words = (userName ?? '').trim().split(/\s+/).filter(Boolean);
    const initials = (words.length > 1 ? words[0][0] + words.at(-1)![0] : words[0]?.[0] ?? '?').toUpperCase();

    /** One row for pages, notifications and admin: a coloured icon well and a label. */
    const renderRow = (
        { label, icon: Icon, tint, isActive, onClick, key, a11yLabel, count = 0 }:
            { label: string; icon: React.ElementType; tint: string; isActive: boolean; onClick: () => void; key: string; a11yLabel?: string; count?: number },
    ) => (
        <button
            key={key}
            type="button"
            onClick={onClick}
            {...tipProps(a11yLabel ?? label)}
            aria-label={a11yLabel ?? label}
            aria-current={isActive ? 'page' : undefined}
            className={`relative flex items-center rounded-xl transition-colors active-scale text-left
                ${collapsed ? 'justify-center w-11 h-11 mx-auto' : 'w-full gap-2.5 px-1.5 py-1'}
                ${isActive ? 'side-row-active font-semibold' : 'text-[var(--neu-text)] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'}`}
        >
            <span className={`w-8 h-8 shrink-0 rounded-[10px] flex items-center justify-center ${tint}`}>
                <Icon size={18} strokeWidth={isActive ? 2.5 : 2} />
            </span>
            {!collapsed && <span className="flex-1 min-w-0 text-[14px] leading-[1.35] truncate">{label}</span>}
            {count > 0 && (collapsed
                ? <span aria-label={`${count} unread`} className="absolute top-1 right-1 w-2.5 h-2.5 rounded-full unread-glow" />
                : <CountBadge count={count} className="shrink-0" />)}
        </button>
    );

    const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
    const toggle = onToggleCollapsed && (
        <button
            type="button"
            onClick={() => { hideTip(); onToggleCollapsed(); }}
            {...tipProps('Expand sidebar')}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            className={`shrink-0 w-9 h-9 rounded-xl flex items-center justify-center text-[var(--neu-text-dim)] hover:text-[var(--neu-text)] hover:bg-black/[0.04] dark:hover:bg-white/[0.05] active-scale ${collapsed ? 'mx-auto' : ''}`}
        >
            <ToggleIcon size={18} />
        </button>
    );

    return (
        <aside
            data-app-sidebar
            className={`hidden lg:flex relative shrink-0 h-full z-30 py-3 pl-3 transition-[width] duration-300 ease-out ${collapsed ? 'w-[5.25rem]' : 'w-[15.5rem]'}`}
        >
            <div className="home-glass flex-1 min-w-0 rounded-3xl flex flex-col px-2.5 py-3">
                {/* Brand, and the collapse button beside it (under it on the rail). */}
                <div className={`flex items-center gap-2.5 ${collapsed ? 'flex-col' : 'px-0.5'}`}>
                    <button
                        type="button"
                        onClick={() => onNavigate('home')}
                        {...tipProps(`${branding.appName} · Home`)}
                        aria-label="Go to home"
                        className="w-10 h-10 shrink-0 rounded-xl neu-mark flex items-center justify-center active-scale"
                    >
                        <Wind size={19} />
                    </button>
                    {!collapsed && <p className="flex-1 min-w-0 font-semibold text-[15px] leading-tight text-[var(--neu-text)] truncate">{branding.appName}</p>}
                    {toggle}
                </div>

                {/* Search everything: a field on the full sidebar, an icon on the rail. */}
                <div className="mt-3">
                    {collapsed ? renderRow({
                        key: 'search', label: 'Search', a11yLabel: 'Search everything (Ctrl+K)', icon: Search, tint: 'home-tint-gray', isActive: false, onClick: openAppSearch,
                    }) : (
                        <button
                            type="button"
                            onClick={openAppSearch}
                            aria-label="Search everything (Ctrl+K)"
                            className="w-full h-9 px-3 flex items-center gap-2.5 rounded-xl home-tile text-[13px] text-[var(--neu-text-dim)] hover:text-[var(--neu-text)] transition-colors"
                        >
                            <Search size={15} className="shrink-0" />
                            <span className="flex-1 text-left">Search</span>
                            <kbd className="text-[12px] font-sans px-1.5 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08]">Ctrl K</kbd>
                        </button>
                    )}
                </div>

                {/* Pages, grouped. The list scrolls on short screens; its ends fade. */}
                <nav
                    onScroll={hideTip}
                    className="mt-2 flex-1 min-h-0 overflow-y-auto no-scrollbar py-1 space-y-2.5 [mask-image:linear-gradient(to_bottom,transparent,#000_8px,#000_calc(100%-8px),transparent)]"
                >
                    {groups.map((group, gi) => (
                        <div key={group.title || 'start'}>
                            {collapsed
                                ? gi > 0 && <div className="h-px w-7 mx-auto mb-2.5 bg-[var(--neu-line)]" />
                                : group.title && <p className="px-2 mb-1 text-[12px] font-semibold text-[var(--neu-text-dim)]">{group.title}</p>}
                            <div className="space-y-0.5">
                                {group.items.map(item => renderRow({
                                    key: item.id,
                                    label: item.label,
                                    icon: item.icon,
                                    tint: item.tint,
                                    isActive: currentView === item.id,
                                    onClick: () => onNavigate(item.id),
                                    count: unreadOf[item.id],
                                }))}
                            </div>
                        </div>
                    ))}
                </nav>

                {/* Notifications, admin, and who is signed in. */}
                <div className="mt-2 pt-2 space-y-0.5 border-t border-[var(--neu-line)]">
                    {catalogPdf && renderRow({
                        key: 'catalog-pdf', label: `Catalog PDF ${percentDone(catalogPdf.progress)}%`, icon: CatalogPdfRing, tint: '', isActive: false,
                        onClick: () => { askOpenStudio(true); onNavigate('catalogs'); },
                    })}
                    {renderRow({
                        key: 'notifications', label: 'Notifications', icon: Bell, tint: 'home-tint-amber', isActive: bellOpen, onClick: () => setBellOpen(true), count: unreadCount,
                    })}
                    {(isAdmin || can('schedule', 'edit') || can('calendar', 'edit')) && onOpenAdmin && renderRow({
                        key: 'admin', label: 'Admin', icon: Settings, tint: 'home-tint-gray', isActive: false, onClick: onOpenAdmin,
                    })}
                    <button
                        type="button"
                        onClick={() => onNavigate('profile')}
                        {...tipProps('Profile')}
                        aria-label="Profile"
                        aria-current={currentView === 'profile' ? 'page' : undefined}
                        className={`mt-1.5 flex items-center rounded-2xl active-scale text-left transition-colors
                            ${collapsed ? 'justify-center w-11 h-11 mx-auto' : 'w-full gap-2.5 p-1.5 home-tile'}
                            ${currentView === 'profile' ? 'side-row-active' : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'}`}
                    >
                        <span aria-hidden className="w-8 h-8 shrink-0 rounded-full neu-mark flex items-center justify-center font-semibold text-[12px]">{initials}</span>
                        {!collapsed && (
                            <span className="min-w-0 flex-1">
                                <span className="block text-[13px] font-medium leading-[1.35] truncate text-[var(--neu-text)]">{userName || 'Profile'}</span>
                                {userName && <span className="block text-[12px] leading-[1.35] text-[var(--neu-text-dim)]">View profile</span>}
                            </span>
                        )}
                    </button>
                </div>
            </div>

            {bellOpen && <NotificationSheet onClose={() => setBellOpen(false)} />}

            {/* Portalled out of the sidebar: inside it, the label widened the sidebar's
                view-transition snapshot and the rail stretched on every page change. */}
            {collapsed && tip && createPortal(
                <span
                    role="tooltip"
                    className="fixed z-[90] pointer-events-none -translate-y-1/2 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-medium home-glass text-[var(--neu-text)] animate-fade-in"
                    style={{ top: tip.top, left: tip.left }}
                >
                    {tip.label}
                </span>,
                document.body,
            )}
        </aside>
    );
};
