import React from 'react';

/** A screen file from an older version that the server no longer has (after a deploy). */
const STALE_CHUNK = /dynamically imported module|Importing a module script failed|error loading dynamically|Failed to fetch dynamically/i;
const isStaleChunk = (e: unknown) => STALE_CHUNK.test(e instanceof Error ? e.message : '');

const RELOADED_KEY = 'vayu_stale_reload';
// A page that has run a while loaded fine: the next deploy may reload it again.
setTimeout(() => { try { sessionStorage.removeItem(RELOADED_KEY); } catch { /* storage off */ } }, 15_000);

/** Reloads once for a stale screen file; true when it did. A second failure shows the error screen instead of looping. */
export function reloadForStaleChunk(e: unknown): boolean {
    if (!isStaleChunk(e)) return false;
    try {
        if (sessionStorage.getItem(RELOADED_KEY)) return false;
        sessionStorage.setItem(RELOADED_KEY, '1');
    } catch { return false; }
    location.reload();
    return true;
}

interface Props {
    children: React.ReactNode;
    /** Changing it (e.g. the open screen) clears the error, so leaving a broken screen recovers. */
    resetKey?: unknown;
    /** Whole-page fallback, for errors outside the app frame. */
    fullScreen?: boolean;
}

/** Shows a calm error screen instead of a blank app when a screen throws. */
export class ErrorBoundary extends React.Component<Props, { error: unknown; key: unknown }> {
    state = { error: null as unknown, key: this.props.resetKey };

    static getDerivedStateFromError(error: unknown) { return { error }; }

    static getDerivedStateFromProps(props: Props, state: { error: unknown; key: unknown }) {
        return props.resetKey === state.key ? null : { error: null, key: props.resetKey };
    }

    componentDidCatch(error: unknown) {
        console.error('Screen failed:', error);
        reloadForStaleChunk(error);
    }

    render() {
        if (!this.state.error) return this.props.children;
        return (
            <div role="alert" className={`${this.props.fullScreen ? 'min-h-dvh' : 'h-full'} flex items-center justify-center p-6 text-center bg-[var(--neu-bg,#f2f2f4)] text-[var(--neu-text,#1c1917)]`}>
                <div className="max-w-sm space-y-3">
                    <h1 className="text-lg font-semibold">Something went wrong on this screen</h1>
                    <p className="text-sm opacity-75">Your saved work is safe. Reload to try again.</p>
                    <div className="flex gap-2 justify-center pt-2">
                        <button type="button" className="neu-button neu-button-primary" onClick={() => location.reload()}>Reload</button>
                        {!this.props.fullScreen && <button type="button" className="neu-button" onClick={() => { location.href = '/'; }}>Go to Home</button>}
                    </div>
                </div>
            </div>
        );
    }
}
