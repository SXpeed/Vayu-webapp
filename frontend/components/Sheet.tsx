import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useBackClose } from '../hooks/useBackClose';

/**
 * A panel that rises from the bottom on phones and sits centred on computers.
 * Back, Escape and a tap outside close it. Clears the iPhone home indicator.
 */
export const Sheet: React.FC<{
    label: string;
    onClose: () => void;
    children: React.ReactNode;
    /** Width on computers; phones always use the full width. */
    width?: string;
    className?: string;
}> = ({ label, onClose, children, width = 'lg:w-[min(40rem,92vw)]', className = '' }) => {
    useBackClose(true, onClose);
    useEffect(() => {
        const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        globalThis.addEventListener('keydown', esc);
        return () => globalThis.removeEventListener('keydown', esc);
    }, [onClose]);
    return createPortal(
        <div className="fixed inset-0 z-[90] flex items-end lg:items-center justify-center">
            <button type="button" className="fixed inset-0 neu-scrim border-none p-0 cursor-default" onClick={onClose} aria-label="Close" />
            <div role="dialog" aria-modal="true" aria-label={label}
                className={`relative z-10 w-full ${width} max-h-[92dvh] overflow-y-auto overscroll-contain neu-modal rounded-t-3xl lg:rounded-3xl sheet-in pb-[max(var(--safe-bottom-ui,0px),12px)] text-[var(--neu-text)] ${className}`}>
                {children}
            </div>
        </div>,
        document.body,
    );
};
