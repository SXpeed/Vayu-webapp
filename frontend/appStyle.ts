// App style, chosen in Profile → App Settings: Lite (flat, fades and slides
// only; the default) or Atelier (flat warm surfaces, rise-in motion, page
// transitions). The soft-UI Classic look is retired. Like the UI
// size and theme it belongs to this device: saved in the browser and applied
// before first paint (index.html) as <html data-skin="…">, which
// theme-atelier.css keys on. Layout is the same in both.

import { flushSync } from 'react-dom';

export type AppStyle = 'atelier' | 'lite';

export const APP_STYLES: { value: AppStyle; label: string }[] = [
    { value: 'lite', label: 'Lite' },
    { value: 'atelier', label: 'Atelier' },
];

const KEY = 'vayu_app_style';
const OLED_KEY = 'vayu_oled';

export function getAppStyle(): AppStyle {
    try {
        const saved = localStorage.getItem(KEY);
        return saved === 'atelier' ? saved : 'lite'; // a saved 'classic' becomes Lite
    } catch {
        return 'lite';
    }
}

/** Pure black in dark mode (theme-lite.css), for OLED screens. This device only.
 *  Lite only: Atelier keeps its own dark colours; the choice stays saved for when Lite is picked again. */
export function getOled(): boolean {
    try { return localStorage.getItem(OLED_KEY) === 'on'; } catch { return false; }
}

/** What <html data-oled> says: the saved choice, under Lite only (index.html does the same before first paint). */
const oledShown = (style: AppStyle, on: boolean) => (style === 'lite' && on ? 'on' : 'off');

export function setOled(on: boolean): void {
    try { localStorage.setItem(OLED_KEY, on ? 'on' : 'off'); } catch { /* private mode: applies to this visit only */ }
    document.documentElement.dataset.oled = oledShown(getAppStyle(), on);
    syncThemeColor();
}

export function setAppStyle(value: AppStyle): void {
    try { localStorage.setItem(KEY, value); } catch { /* private mode: applies to this visit only */ }
    document.documentElement.dataset.skin = value;
    document.documentElement.dataset.oled = oledShown(value, getOled());
    syncThemeColor();
}

/** The browser bar (phone status bar) colour: the page's own background, read from the live styles, so it always matches. */
export function syncThemeColor(): void {
    const colour = getComputedStyle(document.documentElement).getPropertyValue('--neu-bg').trim();
    if (colour) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', colour);
}

/** True when this style's motion should run: one of `skins`, and the person hasn't asked for less motion. */
const motionIn = (...skins: string[]): boolean =>
    skins.includes(document.documentElement.dataset.skin ?? '')
    && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** True when the Atelier motion should run. */
export const atelierMotion = (): boolean => motionIn('atelier');

/** Screen changes animate in Atelier and Lite. */
const canTransition = (): boolean => motionIn('atelier', 'lite') && typeof document.startViewTransition === 'function';

/** Where the last tap was, on screen; a key press counts as the middle of its button. */
let tap = { x: 0, y: 0, at: 0 };

/** The point a page grows from: the last tap, or the middle when nothing was just tapped (the phone's Back). */
const tapPoint = () => (Date.now() - tap.at < 1000 ? tap : { x: innerWidth / 2, y: innerHeight / 2 });

/** Makes everything with the `grow-in` class grow out of what was tapped. Called once, at start. */
export function growFromTaps(): void {
    document.addEventListener('click', e => {
        const box = e.detail === 0 && e.target instanceof Element ? e.target.getBoundingClientRect() : null;
        tap = { x: box ? box.x + box.width / 2 : e.clientX, y: box ? box.y + box.height / 2 : e.clientY, at: Date.now() };
    }, true);
    // Fires while the page is still see-through, so setting the origin here doesn't show as a jump.
    document.addEventListener('animationstart', e => {
        if (e.animationName !== 'grow-in' || !(e.target instanceof HTMLElement)) return;
        const box = e.target.getBoundingClientRect();
        const { x, y } = tapPoint();
        e.target.style.transformOrigin = `${growOrigin(x, box.left, box.width)}% ${growOrigin(y, box.top, box.height)}%`;
    });
}

/** How far along a side the point is, in percent, kept within the page. */
export const growOrigin = (point: number, start: number, size: number): number =>
    size > 0 ? Math.round(Math.min(1, Math.max(0, (point - start) / size)) * 100) : 50;

let changing = false;
/** True while a screen change is drawing the new screen. */
export const changingScreen = (): boolean => changing;

function startTransition(update: () => void): ViewTransition {
    const { x, y } = tapPoint();
    document.documentElement.style.setProperty('--grow-from', `${x}px ${y}px`);
    return quiet(document.startViewTransition(() => {
        changing = true;
        try { flushSync(update); } finally { changing = false; }
    }));
}

/**
 * Runs a screen change inside a view transition when Atelier or Lite motion is
 * on; otherwise just runs it.
 */
export function withViewTransition(update: () => void): void {
    if (!canTransition()) { update(); return; }
    startTransition(update);
}

/** A transition cut short by the next tap rejects `ready`: expected, the update itself still ran. */
const quiet = (t: ViewTransition) => { t.ready.catch(() => undefined); return t; };

/**
 * Like withViewTransition, with one element morphing between the screens:
 * `from` (on the old screen) grows into whatever carries
 * view-transition-name: at-art on the new one, or, going back, `to` (on the
 * new screen) is what the named element shrinks into.
 */
export function withSharedElement(update: () => void, ends: { from?: HTMLElement | null; to?: HTMLElement | null }): void {
    if (!canTransition()) { update(); return; }
    const { from, to } = ends;
    if (from) from.style.viewTransitionName = 'at-art';
    const t = startTransition(() => {
        if (from) from.style.viewTransitionName = '';
        update();
        if (to) to.style.viewTransitionName = 'at-art';
    });
    const clear = () => {
        if (from) from.style.viewTransitionName = '';
        if (to) to.style.viewTransitionName = '';
    };
    void t.finished.then(clear, clear);
}

/** The tile picture of this artwork on the current screen, if one is showing. */
export const artworkThumb = (id: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[data-art-thumb="${CSS.escape(id)}"]`);
