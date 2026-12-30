import { startTransition, useState, useEffect, useRef } from 'react';
import { ViewState, Artwork } from '../types';
import { artworkThumb, withSharedElement } from '../appStyle';
import { pathOfView, viewOfPath } from '../components/navConfig';

/**
 * Manages navigation state: current view, selected artwork overlay,
 * browser back-button handling, and the navigateTo helper.
 * Screen changes are React transitions: the old screen stays live while the new one gets
 * ready (no freeze, no spinner), then the new one grows in by itself (PageRoot).
 */
export function useNavigation() {
    const [currentView, setCurrentView] = useState<ViewState>('login');
    const [selectedArtwork, setSelectedArtwork] = useState<Artwork | null>(null);
    /** Finds a piece by id, so Back (or a link) can reopen one; App fills it once artworks load. */
    const findArtwork = useRef<(id: string) => Artwork | undefined>(() => undefined);

    // What was last asked for: a second tap can land before the first screen shows, and
    // notification taps call the first render's navigateTo, whose own state is out of date.
    const askedView = useRef(currentView);
    const openPiece = useRef(selectedArtwork);
    useEffect(() => { askedView.current = currentView; }, [currentView]);
    useEffect(() => { openPiece.current = selectedArtwork; }, [selectedArtwork]);

    // Custom navigation handler to manage browser history
    /** `keepPiece`: leave the open piece's Back step in place, so Back returns to it (Sell). */
    const navigateTo = (view: ViewState, keepPiece = false) => {
        // Re-tapping the open tab closes a piece open on it, and must not add a Back step that goes nowhere.
        if (view === askedView.current) {
            if (openPiece.current) handleCloseArtwork();
            return;
        }
        // A piece open on this screen closes with it; its Back step becomes the new screen's,
        // so Back from there returns to the list, not to the piece.
        const step = openPiece.current && !keepPiece ? 'replaceState' : 'pushState';
        askedView.current = view;
        startTransition(() => { setSelectedArtwork(null); setCurrentView(view); });
        globalThis.history[step]({ view }, '', pathOfView(view));
    };

    const handleArtworkClick = (artwork: Artwork) => {
        // No view transition: the page grows in by itself (PageRoot), which phones run without a pause to snapshot the screen.
        // startTransition: the first time, the list stays on screen while the product screen gets ready, instead of blinking out.
        startTransition(() => setSelectedArtwork(artwork));
        // In the address too, so a refresh or a shared link opens the same piece.
        globalThis.history.pushState({ view: currentView, modal: 'artwork', artworkId: artwork.id }, '', `${pathOfView(currentView)}?piece=${encodeURIComponent(artwork.id)}`);
    };

    const handleCloseArtwork = () => {
        globalThis.history.back(); // This triggers popstate, which clears selectedArtwork
    };

    // Handle Browser/Phone Back Button
    useEffect(() => {
        const handlePopState = (event: PopStateEvent) => {
            const state = event.state;
            let nextView: ViewState | null = null;
            if (state?.view) {
                nextView = state.view;
            } else if (!state && askedView.current !== 'login') {
                // The app's first step: the screen its address names (a bookmark), else Home.
                const first = viewOfPath(globalThis.location.pathname) ?? 'home';
                if (first !== askedView.current) nextView = first;
            }
            // The first step has no state: give it one, with its address.
            if (!state && nextView) globalThis.history.replaceState({ view: nextView }, '', pathOfView(nextView));
            const closingArtwork = !!selectedArtwork && state?.modal !== 'artwork';
            // Back onto a piece's step after leaving it (Sell): open it again.
            const reopen = state?.modal === 'artwork' && !selectedArtwork && typeof state.artworkId === 'string' ? findArtwork.current(state.artworkId) : undefined;

            const changesView = !!nextView && nextView !== askedView.current;
            if (nextView) askedView.current = nextView;
            const update = () => {
                if (nextView) setCurrentView(nextView);
                if (state?.modal !== 'artwork') setSelectedArtwork(null);
                else if (reopen) setSelectedArtwork(reopen);
            };
            // Closing an artwork shrinks its picture back into its tile; anything else grows in or just applies.
            if (closingArtwork && !changesView) withSharedElement(update, artworkThumb(selectedArtwork.id));
            else startTransition(update);
        };

        globalThis.addEventListener('popstate', handlePopState);
        return () => globalThis.removeEventListener('popstate', handlePopState);
    }, [selectedArtwork]);

    return {
        findArtwork,
        currentView,
        setCurrentView,
        selectedArtwork,
        setSelectedArtwork,
        navigateTo,
        handleArtworkClick,
        handleCloseArtwork,
    };
}
