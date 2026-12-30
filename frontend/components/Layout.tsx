import React, { useState, useEffect, useRef, useMemo, useOptimistic, startTransition, createContext, useContext } from 'react';
import { BottomNav } from '../components/BottomNav';
import { Sidebar } from '../components/Sidebar';
import { AdminPanel } from '../components/AdminPanel';
import { CatalogPdfBar } from '../components/CatalogPdfBar';
import { AuthUser } from '../services/authService';
import { ViewState } from '../types';
import { CanFn, makeCan, permissionsOf } from '../access';
import type { AccessLevel, SectionId } from '../permissions';
import type { EventsAdminProps } from '../views/EventsAdmin';
import type { SectionId as AdminSectionId } from './AdminPanel';


/* ------------------------------------------------------------------ */
/*  App chrome context                                                 */
/*                                                                     */
/*  The admin panel and the current user live in the shell, but the    */
/*  buttons that open them belong in each view's own PageHeader (on    */
/*  phones — on desktop the sidebar owns them). Sharing them through   */
/*  context keeps App.tsx from having to thread the props through      */
/*  every view.                                                        */
/* ------------------------------------------------------------------ */

interface AppChrome {
    isAdmin: boolean;
    /** What the signed-in person's role allows: can('inventory', 'edit'). */
    can: CanFn;
    /** Opens Admin, on its menu or straight on one section. */
    openAdmin: (section?: AdminSectionId) => void;
    navigate: (view: ViewState) => void;
}

const AppChromeContext = createContext<AppChrome>({
    isAdmin: false,
    can: () => false,
    openAdmin: () => { },
    navigate: () => { },
});

export const useAppChrome = () => useContext(AppChromeContext);

/**
 * Renders its children only when the signed-in person's role allows it —
 * by default, edit access to the section. For hiding add / edit / import
 * buttons from view-only roles; the server enforces the same rule.
 */
export const IfCan: React.FC<{ section: SectionId; level?: AccessLevel; children?: React.ReactNode }> = ({ section, level = 'edit', children }) =>
    useAppChrome().can(section, level) ? <>{children}</> : null;

const SIDEBAR_KEY = 'vayu.sidebar.collapsed';

const Layout: React.FC<{
  currentView: ViewState;
  onNavigate: (view: ViewState) => void;
  userProfile?: AuthUser | null;
  /** Data and handlers for Admin → Events. */
  events?: EventsAdminProps;
  children?: React.ReactNode;
}> = ({ currentView, onNavigate, userProfile, events, children }) => {
  const [showAdmin, setShowAdmin] = useState(false);
  const [adminSection, setAdminSection] = useState<AdminSectionId | null>(null);
  const isAdmin = userProfile?.role === 'admin';
  const can = useMemo(() => makeCan(permissionsOf(userProfile)), [userProfile]);
  const mainRef = useRef<HTMLElement>(null);

  // Rail vs. full sidebar — remembered per browser, like a desktop app.
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(SIDEBAR_KEY) === '1'; } catch { return false; }
  });

  const toggleCollapsed = () => {
    setCollapsed(prev => {
      const next = !prev;
      try { localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0'); } catch { /* private mode */ }
      return next;
    });
  };

  const chrome = useMemo<AppChrome>(
    () => ({ isAdmin, can, openAdmin: (section?: AdminSectionId) => { setAdminSection(section ?? null); setShowAdmin(true); }, navigate: onNavigate }),
    [isAdmin, can, onNavigate],
  );

  // The tapped tab lights up at once, while its screen is still getting ready.
  const [shownView, setShownView] = useOptimistic(currentView);
  const goTo = (view: ViewState) => startTransition(() => { setShownView(view); onNavigate(view); });

  const isLogin = currentView === 'login';
  // Going to another screen (sidebar, notification) leaves Admin, instead of opening the screen behind it.
  useEffect(() => { setShowAdmin(false); }, [currentView]);

  return (
    <AppChromeContext.Provider value={chrome}>
      <div className="h-app min-h-app home-glow flex items-stretch justify-center transition-colors duration-500">
        <div
          id="app-shell"
          // An open product page (z-60) would otherwise cover the sidebar.
          className="w-full h-full relative overflow-hidden flex flex-col lg:flex-row [&:has([data-artwork-detail])>[data-app-sidebar]]:z-[61]"
        >
          {/* Desktop sidebar navigation (hidden below lg). Sole owner of the
              brand mark, primary nav, admin entry and the profile link. */}
          {!isLogin && (
            <Sidebar
              currentView={shownView}
              onNavigate={goTo}
              isAdmin={isAdmin}
              can={can}
              onOpenAdmin={() => { setAdminSection(null); setShowAdmin(true); }}
              collapsed={collapsed}
              onToggleCollapsed={toggleCollapsed}
              userName={userProfile?.name}
            />
          )}

          {/* Content column — page header (from the view), scroll area, phone dock.
              Deliberately no second title bar: each view's PageHeader is the
              only place its title and actions appear. `min-h-0` lets the
              column shrink to the shell instead of growing to the page's
              content height — without it the dock ends up below the clip. */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0 relative">
            <main
              ref={mainRef}
              className="flex-1 overflow-y-auto no-scrollbar transition-colors duration-500 animate-fade-in overscroll-contain"
              style={{ WebkitOverflowScrolling: 'touch' }}
            >
              {children}
            </main>

            {/* Bottom Navigation (phone only) */}
            {!isLogin && <div className="lg:hidden"><BottomNav currentView={shownView} onChangeView={goTo} can={can} /></div>}
          </div>

          <CatalogPdfBar />

          {/* Admin (full-screen overlay; it shows each person only their sections) */}
          {showAdmin && userProfile && (
            <AdminPanel
              currentUserId={userProfile.id}
              onClose={() => setShowAdmin(false)}
              events={events}
              initialSection={adminSection}
            />
          )}
        </div>
      </div>
    </AppChromeContext.Provider>
  );
};

export default Layout;
