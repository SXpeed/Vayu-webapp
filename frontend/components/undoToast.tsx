import React from 'react';
import toast from 'react-hot-toast';
import { apiCall } from '../services/apiClient';

export type UndoableEntity = 'artwork' | 'collection' | 'catalog' | 'inquiry' | 'event' | 'contact';

/** Deletes close together (a bulk delete), to show one note for them. */
let burst = { count: 0, at: 0 };

/**
 * "Deleted … · Undo" after a delete has reached the server. Undo asks the
 * server to restore it (the deleter, within 10 minutes) and then shows it
 * again here at once; other devices get it with the next sync.
 */
export function showUndo(what: string, entity: UndoableEntity, entityId: string, putBack: () => unknown): void {
    // Several deletes in quick succession (a bulk delete): one note, no per-item Undo.
    const now = Date.now();
    burst = now - burst.at < 2500 ? { count: burst.count + 1, at: now } : { count: 1, at: now };
    if (burst.count > 1) {
        toast(`Deleted ${burst.count} items. An admin can restore them from Deleted items.`, { id: 'undo', duration: 6000 });
        return;
    }
    toast(t => (
        <span className="flex items-center gap-3">
            <span>Deleted {what}</span>
            <button type="button" className="font-semibold underline underline-offset-2 min-h-9 px-1"
                onClick={async () => {
                    toast.dismiss(t.id);
                    try {
                        await apiCall('/deleted-items/undo', { method: 'POST', body: JSON.stringify({ entity, entityId }) });
                        await putBack();
                        toast.success(`Restored ${what}`);
                    } catch (e) {
                        toast.error((e as Error).message || 'Couldn’t undo that.');
                    }
                }}>
                Undo
            </button>
        </span>
    ), { duration: 8000, id: 'undo' });
}
