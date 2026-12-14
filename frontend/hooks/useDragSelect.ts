// iPhone-Photos-style multi-select for a list or grid:
//   - outside select mode, a long press on an item starts it with that item picked;
//   - in select mode, press an item and slide across others to pick them all
//     (or unpick, when the first was picked); sliding back undoes;
//   - near the scroller's top or bottom edge the list scrolls by itself.
// Phones: a sideways slide starts the drag, an up/down swipe still scrolls
// (items get touch-action: pan-y). Mouse: press and drag.
// The range rules live in dragSelectRules.ts (tested).
import type React from 'react';
import { useEffect, useRef } from 'react';
import { dragRange, edgeScrollSpeed } from '../dragSelectRules';

const HOLD_MS = 450;
const SLOP = 8;

interface Options {
    selecting: boolean;
    selected: Set<string>;
    setSelected: (next: Set<string>) => void;
    /** Long press outside select mode: start selecting with this item. */
    onLongPress?: (id: string) => void;
}

interface Drag {
    id: string;
    x: number;
    y: number;
    pointerType: string;
    started: boolean;
    base: Set<string>;
    adding: boolean;
    timer?: ReturnType<typeof setTimeout>;
}

const scrollerOf = (el: Element | null): HTMLElement | null => {
    for (let n = el?.parentElement; n; n = n.parentElement) {
        const oy = getComputedStyle(n).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n;
    }
    return null;
};

export function useDragSelect(group: string, opts: Options) {
    const latest = useRef(opts);
    latest.current = opts;
    const drag = useRef<Drag | null>(null);
    const eatClick = useRef(false);
    const pointer = useRef({ x: 0, y: 0 });
    const frame = useRef(0);
    const startRef = useRef<(d: Drag) => void>(() => undefined);

    useEffect(() => {
        const order = () => [...document.querySelectorAll<HTMLElement>(`[data-select-group="${group}"]`)].map(el => el.dataset.selectId ?? '');
        const itemAt = (x: number, y: number) =>
            document.elementFromPoint(x, y)?.closest<HTMLElement>(`[data-select-group="${group}"]`)?.dataset.selectId;

        const apply = () => {
            const d = drag.current;
            if (!d?.started) return;
            const over = itemAt(pointer.current.x, pointer.current.y);
            if (over) latest.current.setSelected(dragRange(order(), d.id, over, d.base, d.adding));
        };

        // Auto-scroll while the finger rests near an edge; the pick follows the content moving under it.
        const tick = () => {
            frame.current = 0;
            const d = drag.current;
            if (!d?.started) return;
            const anchor = document.querySelector(`[data-select-group="${group}"][data-select-id="${CSS.escape(d.id)}"]`);
            const scroller = scrollerOf(anchor);
            if (!scroller) return;
            const r = scroller.getBoundingClientRect();
            const speed = edgeScrollSpeed(pointer.current.y, r.top, r.bottom);
            if (speed === 0) return;
            scroller.scrollTop += speed;
            apply();
            frame.current = requestAnimationFrame(tick);
        };

        const start = (d: Drag) => {
            d.started = true;
            eatClick.current = true;
            apply();
        };
        startRef.current = start;

        const onMove = (e: PointerEvent) => {
            const d = drag.current;
            if (!d) return;
            pointer.current = { x: e.clientX, y: e.clientY };
            const dx = Math.abs(e.clientX - d.x);
            const dy = Math.abs(e.clientY - d.y);
            if (!d.started) {
                if (dx < SLOP && dy < SLOP) return;
                clearTimeout(d.timer);
                const sideways = dx > dy;
                // Not selecting yet, or a touch that went up/down: that was a scroll or a tap, not a drag.
                if (!latest.current.selecting || (d.pointerType !== 'mouse' && !sideways)) { drag.current = null; return; }
                start(d);
                return;
            }
            e.preventDefault();
            apply();
            frame.current ||= requestAnimationFrame(tick);
        };

        const onUp = () => {
            if (drag.current) clearTimeout(drag.current.timer);
            drag.current = null;
            cancelAnimationFrame(frame.current);
            frame.current = 0;
        };

        globalThis.addEventListener('pointermove', onMove, { passive: false });
        globalThis.addEventListener('pointerup', onUp);
        globalThis.addEventListener('pointercancel', onUp);
        return () => {
            globalThis.removeEventListener('pointermove', onMove);
            globalThis.removeEventListener('pointerup', onUp);
            globalThis.removeEventListener('pointercancel', onUp);
            onUp();
        };
    }, [group]);

    /** Spread onto each item. */
    return (id: string) => ({
        'data-select-group': group,
        'data-select-id': id,
        onPointerDown: (e: React.PointerEvent) => {
            if (e.button !== 0) return;
            eatClick.current = false;
            const { selecting, selected, onLongPress } = latest.current;
            pointer.current = { x: e.clientX, y: e.clientY };
            const d: Drag = { id, x: e.clientX, y: e.clientY, pointerType: e.pointerType, started: false, base: new Set(selected), adding: !selected.has(id) };
            if (!selecting && onLongPress) {
                d.timer = setTimeout(() => {
                    // Held still: select mode starts with this item, and the same press can go on dragging.
                    onLongPress(id);
                    d.base = new Set();
                    d.adding = true;
                    drag.current = d;
                    startRef.current(d);
                    navigator.vibrate?.(10);
                }, HOLD_MS);
            }
            drag.current = d;
        },
        // The press that started a drag or long press must not also open or toggle the item.
        onClickCapture: (e: React.MouseEvent) => {
            if (!eatClick.current) return;
            eatClick.current = false;
            e.preventDefault();
            e.stopPropagation();
        },
        onContextMenu: (e: React.MouseEvent) => { if (latest.current.selecting || drag.current?.started) e.preventDefault(); },
        // The browser's own "drag this photo" would cancel the pointer and end the pick half-way.
        onDragStart: (e: React.DragEvent) => e.preventDefault(),
        style: opts.selecting ? { touchAction: 'pan-y', userSelect: 'none', WebkitUserSelect: 'none', WebkitTouchCallout: 'none' } as React.CSSProperties : { WebkitTouchCallout: 'none' } as React.CSSProperties,
    });
}
