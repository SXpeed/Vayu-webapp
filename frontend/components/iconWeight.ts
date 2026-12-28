import type { IconWeight } from '@phosphor-icons/react';

/** Phosphor draws weights, not stroke widths: the old Lucide props pick the nearest one.
 *  A filled shape (fill="currentColor") is the solid weight; a heavy line is bold, a hairline light. */
export function iconWeight(strokeWidth?: number | string, fill?: string): IconWeight {
    if (fill && fill !== 'none' && fill !== 'transparent') return 'fill';
    const width = Number(strokeWidth ?? 2);
    if (width >= 2.5) return 'bold';
    return width < 1.75 ? 'light' : 'regular';
}
