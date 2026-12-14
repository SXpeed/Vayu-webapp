// Drag-to-select (hooks/useDragSelect.ts): which items a drag covers.
// Plain functions, tested in tests/dragSelect.test.mjs.

/**
 * The selection while a drag runs from `anchor` to `current`: every item
 * between them (in list order, either direction) is added, or removed when
 * the drag started on an already-picked item. Items outside the range keep
 * what they had when the drag began (`base`), so sliding back undoes.
 */
export function dragRange(order: string[], anchor: string, current: string, base: Set<string>, adding: boolean): Set<string> {
    const a = order.indexOf(anchor);
    const c = order.indexOf(current);
    const next = new Set(base);
    if (a < 0 || c < 0) return next;
    for (let i = Math.min(a, c); i <= Math.max(a, c); i++) {
        if (adding) next.add(order[i]);
        else next.delete(order[i]);
    }
    return next;
}

/** How fast the list scrolls by itself while dragging near its top or bottom edge (px per frame; 0 elsewhere). 100px reaches above the floating select bar and the phone dock. */
export function edgeScrollSpeed(y: number, top: number, bottom: number, edge = 100, max = 14): number {
    if (y < top + edge) return -Math.ceil(max * Math.min(1, (top + edge - y) / edge));
    if (y > bottom - edge) return Math.ceil(max * Math.min(1, (y - (bottom - edge)) / edge));
    return 0;
}
