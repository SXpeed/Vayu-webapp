import React from 'react';
import { percentDone, stepDetail, useRunningCatalogPdf } from '../services/runningCatalogPdf';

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

/** How far the catalog PDF is, on every screen but the studio (which shows its own steps). */
export const CatalogPdfBar: React.FC = () => {
    const running = useRunningCatalogPdf();
    if (!running) return null;
    const pct = percentDone(running.progress);
    return (
        <div className="fixed inset-x-0 z-40 px-3 bottom-[calc(5.5rem+var(--safe-bottom-ui))] lg:bottom-6 flex justify-center pointer-events-none [#app-shell:has([data-catalog-studio])_&]:hidden">
            <div className="neu-raised rounded-2xl p-3.5 w-full max-w-sm">
                <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 truncate text-xs font-semibold text-[var(--neu-text)]">Creating “{running.name}”</p>
                    <p className="text-sm font-semibold tabular-nums text-[var(--neu-text)]">{pct}%</p>
                </div>
                <CatalogPdfTrack pct={pct} />
                <p className="mt-2 text-[12px] text-[var(--neu-text-dim)] truncate">{stepDetail(running.progress)}</p>
            </div>
        </div>
    );
};
