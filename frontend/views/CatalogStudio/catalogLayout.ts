import type { Artwork, CatalogTheme, LogoPlacement, PdfOptions } from '../../types';

/* ------------------------------------------------------------------ */
/*  Catalog PDF page layout, shared by the generator and the preview.  */
/*                                                                     */
/*  The studio's live preview used to be its own hand-drawn mock (three */
/*  artworks listed per page), which looked nothing like the PDF — one  */
/*  artwork per page, image on top, text block at the foot. Anything    */
/*  that decides *which* pages exist or *where* things sit now lives    */
/*  here, so the preview and the generator read from the same source.   */
/* ------------------------------------------------------------------ */

/** A4 portrait, in millimetres — the units jsPDF draws in. */
export const PAGE_W_MM = 210;
export const PAGE_H_MM = 297;

/** One page the generator will emit. */
export interface PlannedPage {
    art: Artwork;
    /** Position of the artwork in the catalog — drives the fallback logo letter. */
    artIndex: number;
    /** Image drawn on this page (may be missing when the artwork has none). */
    imgUrl: string | undefined;
    /** 0 = main page (full text block), 1 = 2nd image (description), 2+ = image only. */
    pageIndex: number;
}

/**
 * The pages one artwork produces for the chosen page options.
 *
 * - Main image page when "Main Image" is on, or when nothing is selected.
 * - A 2nd-image page only when the artwork actually has a second image.
 * - "All Image" adds one page per image from the third onward.
 */
export const planArtworkPages = (
    art: Artwork,
    options: Pick<PdfOptions, 'pageOptions'>,
): Array<{ imgUrl: string | undefined; pageIndex: number }> => {
    const pageOpts = options.pageOptions || [];
    const images = art.imageUrls ?? [];
    const pages: Array<{ imgUrl: string | undefined; pageIndex: number }> = [];

    if (pageOpts.includes('Main Image') || pageOpts.length === 0) {
        pages.push({ imgUrl: images[0], pageIndex: 0 });
    }
    // Never emit an image-less page just to carry the description — this is a
    // truthiness check, so an empty-string URL in slot 2 is skipped too.
    if (pageOpts.includes('2nd Image') && images[1]) {
        pages.push({ imgUrl: images[1], pageIndex: 1 });
    }
    if (pageOpts.includes('All Image') && images.length > 2) {
        for (let j = 2; j < images.length; j++) {
            pages.push({ imgUrl: images[j], pageIndex: j });
        }
    }
    return pages;
};

/** Every page of the catalog, in the order the PDF will contain them. */
export const planCatalogPages = (
    artworks: Artwork[],
    options: Pick<PdfOptions, 'pageOptions'>,
): PlannedPage[] =>
    artworks.flatMap((art, artIndex) =>
        planArtworkPages(art, options).map(p => ({ ...p, art, artIndex })),
    );

/* ----------------------------- Colours ------------------------------ */

type Rgb = [number, number, number];

export const rgbCss = ([r, g, b]: Rgb): string => `rgb(${r}, ${g}, ${b})`;

const shift = ([r, g, b]: Rgb, d: number): string =>
    rgbCss([
        Math.max(0, Math.min(255, r + d)),
        Math.max(0, Math.min(255, g + d)),
        Math.max(0, Math.min(255, b + d)),
    ]);

type GradientStyle = NonNullable<PdfOptions['gradientStyle']>;

/**
 * CSS equivalent of one gradient the generator paints (canvas 840×1188),
 * stop for stop. The radial stops are re-expressed against `farthest-corner`,
 * which is what CSS measures percentages from: from the page centre that
 * corner is ~727px on the canvas, and from the Spotlight origin (420,120) it
 * is ~1148px.
 */
const gradientCss = (style: GradientStyle, bg: Rgb): string => {
    const base = rgbCss(bg);
    const lighter = shift(bg, 30);
    const darker = shift(bg, -20);
    const deeper = shift(bg, -45);
    switch (style) {
        case 'Linear':
            return `linear-gradient(to bottom, ${lighter}, ${darker})`;
        case 'Radial':
            // r 0→700 on the canvas; the farthest corner sits at ~727.
            return `radial-gradient(circle farthest-corner at 50% 50%, ${lighter} 0%, ${darker} 96%)`;
        case 'Diagonal':
            // The canvas runs (0,0)→(840,1188). `to bottom right` would tilt the
            // isolines to the other diagonal on a non-square page; 144.7° is
            // that exact vector, and its CSS gradient length (W·sin + H·cos)
            // equals the diagonal, so 0% and 100% land on the same corners.
            return `linear-gradient(144.7deg, ${lighter}, ${base} 50%, ${darker})`;
        case 'Vignette':
            // r 200→1150 with stops at 0 / 0.65 / 1 of that span.
            return `radial-gradient(circle farthest-corner at 50% 50%, ${base} 27%, ${darker} 112%, ${deeper} 158%)`;
        case 'Spotlight':
            // Origin (420,120) = 50% / 10%; r 0→1300 with stops at 0 / 0.45 / 1.
            return `radial-gradient(circle farthest-corner at 50% 10%, ${shift(bg, 50)} 0%, ${base} 51%, ${deeper} 113%)`;
        default:
            return base;
    }
};

/**
 * Which gradient the page gets: the one chosen under Background, or — with
 * Background on Solid and the page colour on the theme's own — the theme's
 * default backdrop (Linen's warm sweep, Noir's spotlight …). Null = a plain
 * colour. The generator and the preview both decide through here.
 */
export const effectiveGradient = (
    themeId: CatalogTheme,
    options: Pick<PdfOptions, 'gradientStyle' | 'colorPalette'>,
): GradientStyle | null => {
    const style = options.gradientStyle ?? 'Solid';
    if (style !== 'Solid') return style;
    const isDefaultColour = !options.colorPalette || options.colorPalette === 'Default';
    return isDefaultColour ? THEME_STYLES[themeId].defaultGradient : null;
};

/** CSS for the page background the generator paints. */
export const pageBackgroundCss = (
    themeId: CatalogTheme,
    bg: Rgb,
    options: Pick<PdfOptions, 'gradientStyle' | 'colorPalette'>,
): string => {
    const gradient = effectiveGradient(themeId, options);
    return gradient ? gradientCss(gradient, bg) : rgbCss(bg);
};

/* ----------------------------- Geometry ----------------------------- */

/** Millimetres → percentage of page width / height. */
export const pctW = (mm: number): string => `${(mm / PAGE_W_MM) * 100}%`;
export const pctH = (mm: number): string => `${(mm / PAGE_H_MM) * 100}%`;

/**
 * Millimetres → container-query width units, for type that must scale with
 * the page. The preview page is a size container, so 1mm = 100/210 cqw.
 */
export const cqw = (mm: number): string => `${(mm / PAGE_W_MM) * 100}cqw`;

/** jsPDF font sizes are points; 1pt = 0.3528mm. */
export const ptToMm = (pt: number): number => pt * 0.3528;

/** Page 0's title: 20pt Times with 2.2mm letter spacing, between 13mm margins. */
export const TITLE_PT = 20;
export const TITLE_SPACING_MM = 2.2;

/**
 * How much to shrink the title (size and spacing together) so it fits the
 * line; 1 when it already does. `textWidthMm` is its width at TITLE_PT
 * without spacing. Long titles used to run off the page edge.
 */
export const titleFit = (textWidthMm: number, chars: number): number =>
    Math.min(1, (PAGE_W_MM - 26) / (textWidthMm + TITLE_SPACING_MM * chars));

/* ------------------------------- Logo ------------------------------- */
/*  Where the logo sits, in millimetres. The generator draws exactly     */
/*  this box and the preview positions the image from it, so the two     */
/*  cannot disagree. Defaults reproduce the original layout: a 32.4mm    */
/*  box 5mm in from the top corner.                                      */

export const LOGO_DEFAULT_SIZE_MM = 32.4;
export const LOGO_MIN_SIZE_MM = 10;
export const LOGO_MAX_SIZE_MM = 90;
/** Offsets reach far enough to move the logo anywhere on the page. */
export const LOGO_MAX_OFFSET_MM = 150;
const LOGO_MARGIN_MM = 5;
/** The page border sits 2mm in; the logo never crosses it. */
const LOGO_BOUND_MM = 2;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The saved size, or the default; always within the allowed range. */
export const logoSizeMm = (options: Pick<PdfOptions, 'logoSize'>): number =>
    clamp(Number.isFinite(options.logoSize) ? Number(options.logoSize) : LOGO_DEFAULT_SIZE_MM, LOGO_MIN_SIZE_MM, LOGO_MAX_SIZE_MM);

const offsetMm = (value: number | undefined): number =>
    clamp(Number.isFinite(value) ? Number(value) : 0, -LOGO_MAX_OFFSET_MM, LOGO_MAX_OFFSET_MM);

type Axis = 'start' | 'center' | 'end';

/** Horizontal and vertical anchor of each placement. */
const PLACEMENT_AXES: Record<LogoPlacement, { h: Axis; v: Axis }> = {
    'Top Left': { h: 'start', v: 'start' },
    'Top Center': { h: 'center', v: 'start' },
    'Top Right': { h: 'end', v: 'start' },
    'Bottom Left': { h: 'start', v: 'end' },
    'Bottom Center': { h: 'center', v: 'end' },
    'Bottom Right': { h: 'end', v: 'end' },
};

/** Anchors of a placement; unknown, retired ('Center') or unset = the original Top Right. */
export const logoAxes = (placement: LogoPlacement | undefined): { h: Axis; v: Axis } =>
    PLACEMENT_AXES[placement ?? 'Top Right'] ?? PLACEMENT_AXES['Top Right'];

/** Where an item of `sizeMm` starts on an axis of `pageMm`, before the offset. */
const anchorStart = (axis: Axis, pageMm: number, sizeMm: number): number => {
    if (axis === 'center') return (pageMm - sizeMm) / 2;
    if (axis === 'end') return pageMm - LOGO_MARGIN_MM - sizeMm;
    return LOGO_MARGIN_MM;
};

/** Keep an item of `sizeMm` starting at `pos` inside the page border. */
const withinBorder = (pos: number, pageMm: number, sizeMm: number): number =>
    clamp(pos, LOGO_BOUND_MM, Math.max(LOGO_BOUND_MM, pageMm - LOGO_BOUND_MM - sizeMm));

type LogoGeometryOptions = Pick<PdfOptions, 'logoPlacement' | 'logoOffsetX' | 'logoOffsetY' | 'logoSize'>;

/**
 * The logo's box on the page for an image of the given natural size: its
 * longer side is the chosen size, the aspect ratio is kept, and the box stays
 * inside the page border.
 */
export const logoBox = (
    options: LogoGeometryOptions,
    naturalW: number,
    naturalH: number,
): { x: number; y: number; w: number; h: number } => {
    const size = logoSizeMm(options);
    const ratio = naturalW > 0 && naturalH > 0 ? Math.min(size / naturalW, size / naturalH) : 0;
    const w = naturalW * ratio;
    const h = naturalH * ratio;
    const axes = logoAxes(options.logoPlacement);
    return {
        x: withinBorder(anchorStart(axes.h, PAGE_W_MM, w) + offsetMm(options.logoOffsetX), PAGE_W_MM, w),
        y: withinBorder(anchorStart(axes.v, PAGE_H_MM, h) + offsetMm(options.logoOffsetY), PAGE_H_MM, h),
        w,
        h,
    };
};

const TEXT_ALIGN: Record<Axis, 'left' | 'center' | 'right'> = { start: 'left', center: 'center', end: 'right' };
/** Times: cap height ≈ 0.66em; "A." ≈ 0.9em wide. */
const CAP_EM = 0.66;
const MARK_EM = 0.9;
/** The original letter mark: 24pt with its baseline 9mm from the top. */
const MARK_DEFAULT_PT = 24;
const MARK_TOP_BASELINE_MM = 9;

/**
 * The letter mark used when there is no logo ("A.", "B." …): Times, sized
 * with the logo (24pt at the default size) and placed like a logo of the
 * mark's own size would be. `x` is the anchor for `align`; `y` is the text
 * baseline. At the defaults this is the original 5mm / 9mm position.
 */
export const letterMark = (options: LogoGeometryOptions) => {
    const pt = MARK_DEFAULT_PT * (logoSizeMm(options) / LOGO_DEFAULT_SIZE_MM);
    const capMm = ptToMm(pt) * CAP_EM;
    const widthMm = ptToMm(pt) * MARK_EM;
    const axes = logoAxes(options.logoPlacement);

    // The mark's box (left edge / cap top), placed and bounded like the logo.
    const left = withinBorder(anchorStart(axes.h, PAGE_W_MM, widthMm) + offsetMm(options.logoOffsetX), PAGE_W_MM, widthMm);
    const topAnchor = axes.v === 'start'
        ? MARK_TOP_BASELINE_MM - ptToMm(MARK_DEFAULT_PT) * CAP_EM // keeps the original baseline
        : anchorStart(axes.v, PAGE_H_MM, capMm);
    const top = withinBorder(topAnchor + offsetMm(options.logoOffsetY), PAGE_H_MM, capMm);

    const align = TEXT_ALIGN[axes.h];
    const anchorX: Record<Axis, number> = { start: left, center: left + widthMm / 2, end: left + widthMm };
    return { x: anchorX[axes.h], y: top + capMm, pt, align };
};

/** Whether this page carries a text block under the image. */
export const pageHasText = (page: Pick<PlannedPage, 'pageIndex' | 'art'>, options: Pick<PdfOptions, 'showDescription'>): boolean =>
    page.pageIndex === 0 || (page.pageIndex === 1 && !!options.showDescription && !!page.art.description);

/* ----------------------------- Palette ------------------------------ */
/*  Page colours, shared by the generator and the preview. Moved here   */
/*  from the generator so the preview can use them without pulling      */
/*  jsPDF into the page bundle.                                         */

export interface ThemePalette {
    bg: [number, number, number];
    isDark: boolean;
    ink: [number, number, number];
    softInk: [number, number, number];
    gold: [number, number, number];
    lineColor: [number, number, number];
}

const hexToRgb = (hex: string): [number, number, number] | null => {
    const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return null;
    const n = Number.parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** Named color-palette presets selectable from the studio. Each entry returns
 *  a complete ThemePalette so the caller can short-circuit. */
const NAMED_PALETTE_PRESETS: Record<string, () => ThemePalette> = {
    'Dark Elegance': () => ({ bg: [24, 24, 27], isDark: true, ink: [240, 240, 240], softInk: [170, 170, 170], gold: [212, 175, 55], lineColor: [60, 60, 60] }),
    'Warm Earth': () => ({ bg: [244, 237, 228], isDark: false, ink: [58, 48, 40], softInk: [110, 95, 80], gold: [184, 115, 51], lineColor: [190, 175, 160] }),
    'Cool Minimal': () => ({ bg: [248, 249, 250], isDark: false, ink: [33, 37, 41], softInk: [108, 117, 125], gold: [108, 117, 125], lineColor: [222, 226, 230] }),
    'Midnight Blue': () => ({ bg: [15, 23, 42], isDark: true, ink: [241, 245, 249], softInk: [148, 163, 184], gold: [203, 172, 102], lineColor: [51, 65, 85] }),
};

/** Build a ThemePalette from a custom hex color, deriving readable text colors
 *  from its brightness. Returns null when the string isn't a usable hex value. */
const buildPaletteFromHex = (hex: string): ThemePalette | null => {
    const rgb = hexToRgb(hex);
    if (!rgb) return null;
    const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    const dark = lum < 0.5;
    return {
        bg: rgb,
        isDark: dark,
        ink: dark ? [250, 250, 250] : [38, 32, 27],
        softInk: dark ? [180, 180, 180] : [90, 82, 74],
        gold: dark ? [201, 168, 76] : [156, 96, 48],
        lineColor: dark ? [110, 110, 110] : [135, 126, 116],
    };
};

/* ------------------------------ Themes ------------------------------ */
/*  Everything a theme decides, in one place, read by the generator and  */
/*  the preview. Classic is the original design, unchanged; the others   */
/*  were redesigned 2026-09-26. Ids are kept, so a saved theme choice    */
/*  opens as the new design of the same number.                          */

export interface ThemeStyle {
    /** Page and type colours when the page colour is left on the theme's own. */
    palette: ThemePalette;
    /** Backdrop painted with Background on Solid and the theme's own colour. */
    defaultGradient: GradientStyle | null;
    /** Photos get softly rounded corners. */
    roundedImages: boolean;
    /** A hairline frame round each photo (not round cutouts). */
    framedImages: boolean;
    /** Default for "Drop shadow" until it is switched either way. */
    shadow: boolean;
    /** Default for "Remove background" until it is switched either way. */
    cutout: boolean;
}

const lightInk = { ink: [38, 32, 27] as Rgb, softInk: [90, 82, 74] as Rgb };

export const THEME_STYLES: Record<CatalogTheme, ThemeStyle> = {
    // Classic — the original: warm white, gold labels, square photos.
    1: {
        palette: { bg: [250, 248, 244], isDark: false, ...lightInk, gold: [156, 96, 48], lineColor: [135, 126, 116] },
        defaultGradient: null, roundedImages: false, framedImages: false, shadow: false, cutout: false,
    },
    // Linen — warm paper falling off to sand, charcoal type, terracotta labels.
    2: {
        palette: { bg: [238, 230, 218], isDark: false, ink: [52, 44, 38], softInk: [104, 92, 80], gold: [160, 82, 45], lineColor: [190, 176, 158] },
        defaultGradient: 'Linear', roundedImages: true, framedImages: false, shadow: true, cutout: false,
    },
    // Gallery — museum white, near-black type, grey labels, framed photos.
    3: {
        palette: { bg: [255, 255, 255], isDark: false, ink: [20, 20, 20], softInk: [95, 95, 95], gold: [112, 112, 112], lineColor: [205, 205, 205] },
        defaultGradient: null, roundedImages: false, framedImages: true, shadow: false, cutout: false,
    },
    // Noir — near-black with a soft light from above, champagne-gold labels.
    4: {
        palette: { bg: [24, 24, 27], isDark: true, ink: [238, 234, 226], softInk: [165, 160, 152], gold: [212, 178, 106], lineColor: [72, 68, 62] },
        defaultGradient: 'Spotlight', roundedImages: false, framedImages: false, shadow: true, cutout: false,
    },
    // Studio Cutout — a white-to-grey studio sweep, products cut out with a shadow.
    5: {
        palette: { bg: [232, 232, 230], isDark: false, ink: [28, 28, 30], softInk: [96, 96, 98], gold: [128, 100, 70], lineColor: [192, 192, 190] },
        defaultGradient: 'Linear', roundedImages: false, framedImages: false, shadow: true, cutout: true,
    },
};

/** Remove background, as switched in the studio or the theme's default. */
export const effectiveCutout = (themeId: CatalogTheme, options: Pick<PdfOptions, 'removeBackground'>): boolean =>
    options.removeBackground ?? THEME_STYLES[themeId].cutout;

/** Drop shadow, as switched in the studio or the theme's default. */
export const effectiveShadow = (themeId: CatalogTheme, options: Pick<PdfOptions, 'imageShadow'>): boolean =>
    options.imageShadow ?? THEME_STYLES[themeId].shadow;

export const getThemePalette = (themeId: CatalogTheme, options?: PdfOptions): ThemePalette => {
    // 1. Custom hex color takes precedence over everything else.
    if (options?.colorPalette?.startsWith('#')) {
        const fromHex = buildPaletteFromHex(options.colorPalette);
        if (fromHex) return fromHex;
    }

    // 2. Named presets (Dark Elegance, Warm Earth, …).
    if (options?.colorPalette && NAMED_PALETTE_PRESETS[options.colorPalette]) {
        const fromPreset = NAMED_PALETTE_PRESETS[options.colorPalette]();
        if (fromPreset) return fromPreset;
    }

    // 3. The theme's own colours.
    return THEME_STYLES[themeId].palette;
};
