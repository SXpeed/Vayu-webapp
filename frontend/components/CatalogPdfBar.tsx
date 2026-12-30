import React from 'react';
import { askOpenStudio, percentDone, useRunningCatalogPdf } from '../services/runningCatalogPdf';

export const CatalogPdfTrack: React.FC<{ pct: number }> = ({ pct }) => (
    <>
        <progress className="sr-only" aria-label="Catalog PDF progress" max={100} value={pct} />
        <div
            aria-hidden="true"
            className="mt-2 h-2 rounded-full bg-gray-300/50 dark:bg-white/10 overflow-hidden"
        >
            <div
                className="h-full rounded-full bg-[var(--neu-text)] transition-[width] duration-500 ease-out"
                style={{ width: `${Math.max(pct, 3)}%` }}
            />
        </div>
    </>
);

/** A small ring that fills as the catalog PDF is made; sized like an icon, so the sidebar can use it as one. */
export const CatalogPdfRing: React.FC<{ size?: number }> = ({ size = 14 }) => {
    const running = useRunningCatalogPdf();
    const pct = running ? percentDone(running.progress) : 0;
    return (
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={3} aria-hidden="true" className="-rotate-90 shrink-0">
            <circle cx="10" cy="10" r="8" opacity={0.2} />
            <circle cx="10" cy="10" r="8" pathLength={100} strokeDasharray={`${Math.max(pct, 3)} 100`} className="transition-[stroke-dasharray] duration-500 ease-out" />
        </svg>
    );
};

/** On phones: how far the catalog PDF is, in the strip between the dock and the page. Tap to return to its studio. */
export const CatalogPdfPill: React.FC<{ onOpen: () => void }> = ({ onOpen }) => {
    const running = useRunningCatalogPdf();
    if (!running) return null;
    const label = `Catalog PDF ${percentDone(running.progress)}%`;
    return (
        <button
            type="button"
            onClick={() => { askOpenStudio(true); onOpen(); }}
            aria-label={`${label}, open`}
            // before: a taller, wider tap area than the pill looks
            className="pointer-events-auto absolute inset-x-0 -top-2 mx-auto w-fit h-6 px-2.5 flex items-center gap-1.5 rounded-full neu-raised-sm text-[12px] font-medium tabular-nums text-[var(--neu-text)] animate-fade-in before:absolute before:-inset-x-4 before:-top-2 before:bottom-0"
        >
            <CatalogPdfRing size={12} />
            {label}
        </button>
    );
};
