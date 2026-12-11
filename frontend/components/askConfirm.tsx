import React from 'react';
import { createRoot } from 'react-dom/client';
import { Sheet } from './Sheet';

interface ConfirmOptions {
    /** The button that goes ahead; defaults to "OK". */
    confirm?: string;
    /** Red button, for removing things or spending money. */
    danger?: boolean;
}

/**
 * The app's own yes/no question, in place of the browser's confirm(): that box
 * shows the site address in the installed iPhone app and can't be styled.
 * Resolves true only for the confirm button; Back, Escape or a tap outside mean no.
 */
export function askConfirm(question: string, { confirm = 'OK', danger = false }: ConfirmOptions = {}): Promise<boolean> {
    return new Promise(resolve => {
        const host = document.createElement('div');
        document.body.append(host);
        const root = createRoot(host);
        let done = false;
        const finish = (yes: boolean) => {
            if (done) return;
            done = true;
            resolve(yes);
            // After this tick, so the sheet's Back-step cleanup runs on a mounted tree.
            setTimeout(() => { root.unmount(); host.remove(); });
        };
        root.render(
            <Sheet label="Confirm" onClose={() => finish(false)} width="lg:w-[min(26rem,92vw)]">
                <div className="p-5 pt-6">
                    <p className="text-[15px] leading-relaxed whitespace-pre-line">{question}</p>
                    <div className="mt-5 flex gap-2 justify-end">
                        <button type="button" className="neu-button min-h-11 px-5" onClick={() => finish(false)}>Cancel</button>
                        <button type="button" autoFocus className={`neu-button neu-button-primary min-h-11 px-5 ${danger ? '!bg-red-600 !text-white' : ''}`} onClick={() => finish(true)}>{confirm}</button>
                    </div>
                </div>
            </Sheet>,
        );
    });
}
