// Chat rules shared by the app and the server: the reaction emoji (the quick
// row shown when a message is held, the fuller picker behind "+", and the
// check the server makes before storing one), and how long a message can
// still be edited or deleted.

/** Its sender may edit a message this long after sending it (WhatsApp: 15 minutes). */
export const EDIT_WINDOW_MS = 15 * 60_000;
/** Its sender may delete it for everyone this long after (WhatsApp: about 2 days). Admins in the chat: any time. */
export const DELETE_WINDOW_MS = 2 * 24 * 60 * 60_000;

/** The row that opens when a message is held (WhatsApp's six). */
export const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;

/** Behind the "+" in that row. */
export const MORE_REACTIONS = [
    '🔥', '🎉', '👏', '😍', '🤩', '😊', '😁', '😅', '🙂', '😎',
    '🥳', '🤔', '😬', '😴', '🙌', '🤝', '💪', '👌', '✅', '💯',
    '✨', '⭐', '🌸', '🎨', '🖼️', '💰', '📦', '❗', '❓', '👀',
] as const;

const ALLOWED = new Set<string>([...QUICK_REACTIONS, ...MORE_REACTIONS]);

/** One of the offered emoji, and nothing else. */
export function isReactionEmoji(value: unknown): value is string {
    return typeof value === 'string' && ALLOWED.has(value);
}

/**
 * Why this person may not edit (or delete) this message, or null when they
 * may. `ageMs` is how long ago it was sent. Its sender within the windows;
 * an admin may delete anyone's message (their own too) at any time.
 */
export function messageChangeRefusal(change: 'edit' | 'delete', mine: boolean, isAdmin: boolean, ageMs: number): string | null {
    if (change === 'edit') {
        if (!mine) return 'You can only edit your own messages';
        return ageMs > EDIT_WINDOW_MS ? 'Messages can only be edited for 15 minutes after sending' : null;
    }
    if (isAdmin) return null;
    if (!mine) return 'Only its sender or an admin can delete this message';
    return ageMs > DELETE_WINDOW_MS ? 'Messages can only be deleted for everyone for 2 days after sending' : null;
}
