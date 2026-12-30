import { removeBackground } from '@imgly/background-removal';

/**
 * Background removal for catalog PDFs.
 *
 * Cloudflare does it (GET /cutouts/…, worker.ts): BiRefNet cuts cleaner than a
 * model this size can on the device, with nothing to download. If that fails
 * (monthly allowance used up, a photo it can't read, no Images locally), the
 * photo is cut out here instead; the model is downloaded only then.
 *
 * Runs inside the catalog-PDF Web Worker, never on the page: on the main
 * thread each image froze the UI for seconds. So nothing here may touch the
 * DOM — decoding goes through createImageBitmap and drawing through
 * OffscreenCanvas.
 */

/** The photo cut out by Cloudflare, or null when it has to be done here. */
const cutoutFromServer = async (imgUrl: string): Promise<Blob | null> => {
    const url = imgUrl.replace(/^(\/api\/(?:o\/[A-Za-z0-9-]+\/)?)files\//, '$1cutouts/');
    if (url === imgUrl) return null; // not one of our stored photos
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
        if (res.ok) return await res.blob();
        console.warn(`Cutout from the server failed (${res.status}); cutting out on this device.`);
    } catch (e) {
        console.warn('Cutout from the server failed; cutting out on this device.', e);
    }
    return null;
};

/**
 * Try the GPU until a GPU run fails once; then stay on the CPU for this
 * session. Computers only: on phones and tablets the GPU shares the phone's
 * memory, and the GPU model needed well over a gigabyte, which got the app
 * killed after a few pages (reported 2026-09-26); Android's GPUs also gave
 * worse cutouts. Phones use the CPU on every core (cross-origin isolation).
 */
let gpuUsable = !/Android|iPhone|iPad|Mobile/i.test(globalThis.navigator?.userAgent ?? '')
    // iPadOS reports itself as a Mac; a touch screen gives it away.
    && !((globalThis.navigator?.maxTouchPoints ?? 0) > 1 && /Macintosh/.test(globalThis.navigator?.userAgent ?? ''));

/**
 * Phones get the quantized model: half the download (~44MB vs ~88MB) and much
 * faster on a phone CPU, which was too slow with the default fp16 model.
 */
const cpuModel = gpuUsable ? {} : { model: 'isnet_quint8' as const };

/**
 * One model run at a time: each already uses the whole GPU (or every CPU core).
 * The PDF generator still prepares other pages' photos alongside.
 */
let modelQueue: Promise<unknown> = Promise.resolve();
const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const next = modelQueue.then(task, task);
    modelQueue = next.catch(() => undefined);
    return next;
};

const runModel = async (image: Blob): Promise<Blob> => exclusive(async () => {
    if (gpuUsable) {
        try {
            return await removeBackground(image, { device: 'gpu' });
        } catch (e) {
            gpuUsable = false;
            console.warn('Background removal on the GPU failed; using the CPU from now on.', e);
        }
    }
    return removeBackground(image, { ...cpuModel, device: 'cpu' });
});

/** Cutouts made here, kept for the worker's lifetime so regenerating is quick (the browser keeps Cloudflare's). Few: each is a large PNG held in memory. */
const cutoutCache = new Map<string, Blob>();
const MAX_CACHE = 6;

/**
 * The longest side a cutout is made at. A cutout fills at most the 206mm
 * image box, so 2000px is still over 240 dpi. Working on the full photo
 * (12 megapixels and up from a phone camera) held several copies of 48MB+
 * each and was what crashed phones on catalogs of more than a few pages.
 */
export const CUTOUT_MAX_EDGE_PX = 2000;

/**
 * The photo at no more than `maxEdge` on its longest side, EXIF rotation
 * applied, as a JPEG the model can read. Smaller photos are returned as
 * they are. Same picture, only smaller: the product keeps its framing.
 */
async function withinSize(photo: Blob, maxEdge: number): Promise<Blob> {
    const bitmap = await createImageBitmap(photo, { imageOrientation: 'from-image' });
    try {
        const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
        if (scale === 1) return photo;
        const w = Math.max(1, Math.round(bitmap.width * scale));
        const h = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = new OffscreenCanvas(w, h);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Failed to get canvas context');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, 0, 0, w, h);
        return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
    } finally {
        bitmap.close();
    }
}

/** How far apart two aspect ratios may be and still count as the same frame. */
const ASPECT_TOLERANCE = 0.01;

/**
 * Put the cutout on the photo's own canvas: same width, height and framing.
 *
 * The product must keep exactly the size and position it has in the original
 * photo — the page fits whatever image it gets into the same box, so any
 * change to the canvas shows up as the product moving or zooming. (Cropping
 * the cutout to the product, as this used to, made it look zoomed in.)
 *
 * The library returns the whole frame, normally at the source size. A
 * uniformly resized frame is scaled back onto the original canvas; anything
 * else (a different shape: cropped or rotated) is refused rather than
 * stretched, and the caller falls back to the original photo.
 */
async function onOriginalCanvas(cutout: Blob, original: Blob): Promise<Blob> {
    // `from-image` honours EXIF rotation, exactly as the page image is decoded.
    const [cut, photo] = await Promise.all([
        createImageBitmap(cutout, { imageOrientation: 'from-image' }),
        createImageBitmap(original, { imageOrientation: 'from-image' }),
    ]);
    try {
        if (cut.width === photo.width && cut.height === photo.height) return cutout;
        const sameShape = Math.abs(cut.width / cut.height - photo.width / photo.height) <= ASPECT_TOLERANCE * (photo.width / photo.height);
        if (!sameShape) {
            throw new Error(`Cutout is ${cut.width}×${cut.height}, the photo ${photo.width}×${photo.height}: not the same frame.`);
        }
        const canvas = new OffscreenCanvas(photo.width, photo.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Failed to get canvas context');
        ctx.drawImage(cut, 0, 0, photo.width, photo.height);
        return await canvas.convertToBlob({ type: 'image/png' });
    } finally {
        cut.close();
        photo.close();
    }
}

/**
 * Remove the background from an image; returns a transparent image with the
 * photo's own framing and proportions (nothing trimmed), at most
 * CUTOUT_MAX_EDGE_PX on its longest side.
 */
export async function removeBackgroundToBlob(imgUrl: string): Promise<Blob> {
    const ready = cutoutCache.get(imgUrl) ?? await cutoutFromServer(imgUrl);
    if (ready) return ready;

    // In a worker, location is the worker script's URL — same origin, so a
    // root-relative /api/files/… path still resolves to the right place.
    const absoluteUrl = new URL(imgUrl, globalThis.location.href).href;
    const res = await fetch(absoluteUrl);
    if (!res.ok) throw new Error(`Image request failed (${res.status})`);
    // The model and everything after it work on a page-sized copy.
    const original = await withinSize(await res.blob(), CUTOUT_MAX_EDGE_PX);

    const transparentBlob = await runModel(original);
    const result = await onOriginalCanvas(transparentBlob, original);

    if (cutoutCache.size >= MAX_CACHE) {
        const firstKey = cutoutCache.keys().next().value;
        if (firstKey) cutoutCache.delete(firstKey);
    }
    cutoutCache.set(imgUrl, result);
    return result;
}
