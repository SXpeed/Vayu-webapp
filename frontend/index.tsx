import './index.css';
import './theme-atelier.css';
import './theme-lite.css';
import './theme-revamp.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { growFromTaps } from './appStyle';
import { APP_ORIGIN, LEGACY_APP_HOSTS, MOVED_NOTICE } from './brand';
import { MovedNotice } from './components/MovedNotice';
import { JoinView } from './views/JoinView';
import { ErrorBoundary, reloadForStaleChunk } from './components/ErrorBoundary';

growFromTaps();

const rootElement = document.getElementById('root');
if (!rootElement) {
    throw new Error("Could not find root element to mount to");
}

const onOldAddress = MOVED_NOTICE && LEGACY_APP_HOSTS.includes(location.hostname);
const installed = globalThis.matchMedia?.('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** An invitation link opens its own page; everything else is the app. */
function page() {
    if (onOldAddress) return <MovedNotice />;
    if (location.pathname.startsWith('/join/')) return <JoinView />;
    return <App />;
}

// A preloaded screen file missing after a deploy: reload once onto the new version.
globalThis.addEventListener('vite:preloadError', (e) => { if (reloadForStaleChunk((e as Event & { payload?: unknown }).payload)) e.preventDefault(); });

if (onOldAddress && !installed) {
    // A browser tab: just go to the new address, keeping the path.
    // Not an open redirect: the host is the fixed APP_ORIGIN and pathname always starts with '/'.
    location.replace(APP_ORIGIN + location.pathname + location.search + location.hash); // NOSONAR
} else {
    ReactDOM.createRoot(rootElement).render(
        <React.StrictMode>
            <ErrorBoundary fullScreen>{page()}</ErrorBoundary>
        </React.StrictMode>
    );
}
