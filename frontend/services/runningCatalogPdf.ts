// The catalog PDF being made, if any. Kept outside the Catalogs page, so the
// app can show how far it is after leaving the studio or the page itself.

import { useSyncExternalStore } from 'react';
import type { CatalogPdfProgress } from '../views/CatalogStudio/catalogPdf';

interface RunningCatalogPdf {
    catalogId: string;
    progress: CatalogPdfProgress;
    /** The progress pill was tapped: Catalogs opens this catalog's studio, then clears it. */
    openStudio?: boolean;
}

let running: RunningCatalogPdf | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => { listeners.delete(l); };
};

/** Merged, so a progress update doesn't drop a tap Catalogs has not answered yet. */
export const setRunningCatalogPdf = (next: RunningCatalogPdf | null): void => {
    running = next && { ...running, ...next };
    listeners.forEach(l => l());
};

export const askOpenStudio = (openStudio: boolean): void => {
    if (running) setRunningCatalogPdf({ ...running, openStudio });
};

export const useRunningCatalogPdf = () => useSyncExternalStore(subscribe, () => running);

/** The whole job, 0–100. Pages take nearly all of the time. */
export const percentDone = (progress: CatalogPdfProgress): number => {
    switch (progress.stage) {
        case 'pages': return Math.round(progress.total ? 86 * progress.done / progress.total : 0);
        case 'assembling': return 89;
        case 'saving': return 96;
        default: return 0;
    }
};

/** What the current step is doing, in plain words. */
export const stepDetail = (progress: CatalogPdfProgress): string => {
    switch (progress.stage) {
        case 'pages': {
            const page = Math.min(progress.done + 1, progress.total);
            return `Page ${page} of ${progress.total}${progress.title ? ' · ' + progress.title : ''}`;
        }
        case 'assembling':
            return 'Putting the pages together';
        case 'saving':
            return 'Uploading so it appears in Catalogs';
        default:
            return 'Getting started…';
    }
};
