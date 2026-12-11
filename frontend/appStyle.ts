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

/** The browser bar colour: the page colour of the current style and light/dark mode. */
const PAGE_COLOUR = {
    atelier: { light: '#ecebe6', dark: '#0e0e0f' },
    lite: { light: '#f2f2f4', dark: '#141416' },
};

export function syncThemeColor(): void {
    const html = document.documentElement;
    const style = html.dataset.skin === 'atelier' ? 'atelier' : 'lite';
    const mode = html.classList.contains('dark') ? 'dark' : 'light';
    const colour = mode === 'dark' && html.dataset.oled === 'on' ? '#000000' : PAGE_COLOUR[style][mode];
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', colour);
}

/** True when this style's motion should run: one of `skins`, and the person hasn't asked for less motion. */
const motionIn = (...skins: string[]): boolean =>
    skins.includes(document.documentElement.dataset.skin ?? '')
    && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** True when the Atelier motion should run. */
export const atelierMotion = (): boolean => motionIn('atelier');

/** Screen changes animate in Atelier and Lite (Lite only cross-fades: theme-lite.css). */
const canTransition = (): boolean => motionIn('atelier', 'lite') && typeof document.startViewTransition === 'function';

/**
 * Runs a screen change inside a view transition when Atelier or Lite motion is
 * on; otherwise just runs it.
 */
export function withViewTransition(update: () => void): void {
    if (!canTransition()) { update(); return; }
    quiet(document.startViewTransition(() => flushSync(update)));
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
    const t = quiet(document.startViewTransition(() => {
        if (from) from.style.viewTransitionName = '';
        flushSync(update);
        if (to) to.style.viewTransitionName = 'at-art';
    }));
    const clear = () => {
        if (from) from.style.viewTransitionName = '';
        if (to) to.style.viewTransitionName = '';
    };
    void t.finished.then(clear, clear);
}

/** The tile picture of this artwork on the current screen, if one is showing. */
export const artworkThumb = (id: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[data-art-thumb="${CSS.escape(id)}"]`);
