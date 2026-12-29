// The sales ledger's shared rules: the record's shape, the payment modes, field
// checks and the summary maths. Pure and dependency-free, so the Worker
// (sales.ts), the app and the unit tests all use the same ones.

export const PAYMENT_MODES = ['Cash', 'Card', 'UPI', 'Bank transfer', 'Cheque', 'Other'] as const;
export type PaymentMode = typeof PAYMENT_MODES[number];

export const isPaymentMode = (v: unknown): v is PaymentMode => (PAYMENT_MODES as readonly unknown[]).includes(v);

/** One recorded sale, as the API returns it. */
export interface Sale {
    id: string;
    /** "SAL-001", assigned by the server when the sale reaches it. */
    saleNumber: string;
    /** The inventory piece sold, or null for an item that was never in the inventory. */
    artworkId: string | null;
    /** False once the linked piece has been deleted from the inventory (the sale keeps its snapshot). */
    inInventory: boolean;
    /** The picture to show: the piece's first photo while it is in the inventory, else the sale's own first photo. */
    imageUrl: string | null;
    /** Photos of an item that isn't in the inventory (none for inventory pieces: they have their own). */
    photoUrls: string[];
    /** Labels to group sales by, such as the event they were made at. */
    tags: string[];
    /** Snapshots taken when the sale was recorded: they outlive the piece. */
    itemTitle: string;
    itemPrice: number;
    /** Units sold; taken out of the piece's stock. */
    qty: number;
    /** The stock location the units came from (an inventory piece). */
    locationId?: string | null;
    /** The tax invoice this sale came from; it changes only with that invoice. */
    invoiceId?: string | null;
    contactId: string | null;
    buyerName: string;
    buyerPhone: string;
    /** The day of the sale (YYYY-MM-DD), which may be before the day it was recorded. */
    saleDate: string;
    recordedAt: number;
    amount: number;
    paymentMode: PaymentMode;
    referenceNo: string;
    notes: string;
    createdByName: string;
    updatedAt: number;
}

/** What the app sends to record or change a sale. */
export interface SaleInput {
    artworkId: string | null;
    /** Used only when artworkId is null (the server snapshots the piece itself). */
    itemTitle: string;
    itemPrice: number;
    /** Units sold, a whole number from 1. */
    qty: number;
    /** Where an inventory piece's units come from; none: the default location, else the fullest. */
    locationId?: string | null;
    contactId: string | null;
    buyerName: string;
    buyerPhone: string;
    saleDate: string;
    amount: number;
    paymentMode: PaymentMode;
    referenceNo: string;
    notes: string;
    tags: string[];
    /** Used only when artworkId is null. */
    photoUrls: string[];
    /** The same for items sold together: they share one sale number. */
    groupId?: string;
}

/** Items sold together, shown as one sale: the first item's record with every item's name and the whole amount. */
export interface CombinedSale extends Sale { items: Sale[] }

/**
 * The ledger's rows (newest first) as sales: items sharing a sale number, or a tax
 * invoice, are one, in the place of their newest item.
 */
export function combineSales(sales: readonly Sale[]): CombinedSale[] {
    const groups = new Map<string, Sale[]>();
    for (const s of sales) {
        const key = s.invoiceId ?? s.saleNumber;
        const items = groups.get(key);
        if (items) items.unshift(s); else groups.set(key, [s]);
    }
    return [...groups.values()].map(items => {
        const [first] = items;
        if (items.length === 1) return { ...first, items };
        // Invoices from before items shared a number have one for each line.
        const last = items.at(-1)!.saleNumber;
        return {
            ...first, items,
            saleNumber: last === first.saleNumber ? last : `${first.saleNumber}–${last}`,
            itemTitle: items.map(i => (i.qty > 1 ? `${i.itemTitle} × ${i.qty}` : i.itemTitle)).join(', '),
            qty: 1,
            amount: items.reduce((sum, i) => addRupees(sum, i.amount), 0),
            imageUrl: items.find(i => i.imageUrl)?.imageUrl ?? null,
            photoUrls: [...new Set(items.flatMap(i => [i.imageUrl, ...i.photoUrls]).filter((u): u is string => !!u))],
        };
    });
}

export interface SalesSummary {
    /** Items sold. */
    count: number;
    totalAmount: number;
    /** Only the modes that have sales in the range; their count is of sales, not items. */
    byMode: Partial<Record<PaymentMode, { count: number; amount: number }>>;
}

export const MAX_AMOUNT = 1_000_000_000;
export const MAX_TAGS = 10;
export const MAX_TAG_LENGTH = 40;
export const MAX_PHOTOS = 10;

/**
 * Tags as they are stored: trimmed, inner spaces collapsed, at most
 * MAX_TAG_LENGTH characters, no repeats (ignoring case; the first spelling
 * wins), at most MAX_TAGS. Anything that isn't a list of text gives none.
 */
export function cleanTags(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const tag = item.replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_LENGTH).trim();
        if (!tag || seen.has(tag.toLowerCase())) continue;
        seen.add(tag.toLowerCase());
        out.push(tag);
        if (out.length === MAX_TAGS) break;
    }
    return out;
}

/** An uploaded file's address, as storage gives it: /api/files/… or /api/o/<organization>/files/… */
export const isFileUrl = (v: unknown): v is string =>
    typeof v === 'string' && v.length <= 512 && /^\/api\/(?:o\/[A-Za-z0-9-]+\/)?files\/[^?#\s]+$/.test(v);

export interface TagTotal { tag: string; count: number; amount: number }

/**
 * Totals per tag, largest first; untagged sales last, under the tag ''. A sale
 * with two tags counts under both, so the rows can add up to more than the
 * whole.
 */
export function summarizeByTag(sales: readonly Pick<Sale, 'amount' | 'tags'>[]): TagTotal[] {
    const rows = new Map<string, TagTotal>();
    const add = (key: string, tag: string, amount: number) => {
        const row = rows.get(key) ?? { tag, count: 0, amount: 0 };
        rows.set(key, { tag: row.tag, count: row.count + 1, amount: addRupees(row.amount, amount) });
    };
    for (const s of sales) {
        if (!s.tags.length) add('', '', s.amount);
        for (const tag of s.tags) add(tag.toLowerCase(), tag, s.amount);
    }
    // Largest first, untagged always last.
    return [...rows.values()].sort((a, b) => Number(a.tag === '') - Number(b.tag === '') || b.amount - a.amount);
}

export const isIsoDate = (s: unknown): s is string =>
    typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
    && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** Rupees with at most two decimals, from 0 up to MAX_AMOUNT. */
export const isAmount = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_AMOUNT && Math.abs(Math.round(v * 100) - v * 100) < 1e-6;

/** Money adds up in paise, so ₹0.10 + ₹0.20 is ₹0.30 and not 0.30000000000000004. */
const addRupees = (a: number, b: number): number => (Math.round(a * 100) + Math.round(b * 100)) / 100;

export function summarize(sales: readonly Pick<Sale, 'amount' | 'paymentMode' | 'saleNumber'>[]): SalesSummary {
    const byMode: SalesSummary['byMode'] = {};
    const counted = new Set<string>();
    let totalAmount = 0;
    for (const s of sales) {
        totalAmount = addRupees(totalAmount, s.amount);
        const m = byMode[s.paymentMode] ?? { count: 0, amount: 0 };
        byMode[s.paymentMode] = { count: m.count + Number(!counted.has(s.saleNumber)), amount: addRupees(m.amount, s.amount) };
        counted.add(s.saleNumber);
    }
    return { count: sales.length, totalAmount, byMode };
}

/** Problems with a sale's fields, most important first; empty when it can be saved. */
export function saleFieldErrors(s: SaleInput): string[] {
    const errors: string[] = [];
    if (!s.artworkId && !s.itemTitle.trim()) errors.push('Choose the piece sold, or type what it was.');
    if (!s.buyerName.trim()) errors.push('Enter the buyer’s name.');
    if (!isIsoDate(s.saleDate)) errors.push('Choose the day of the sale.');
    else if (s.saleDate > todayIso(1)) errors.push('The sale date is in the future.');
    if (!isAmount(s.amount) || s.amount <= 0) errors.push('Enter the amount received.');
    if (!isPaymentMode(s.paymentMode)) errors.push('Choose how it was paid.');
    if (!isAmount(s.itemPrice)) errors.push('Enter a valid price for the item.');
    if (!Number.isInteger(s.qty) || s.qty < 1 || s.qty > 1_000_000) errors.push('Enter how many were sold (a whole number from 1).');
    if (s.photoUrls.length > MAX_PHOTOS) errors.push(`Add at most ${MAX_PHOTOS} photos.`);
    else if (!s.photoUrls.every(isFileUrl)) errors.push('A photo didn’t upload properly. Remove it and add it again.');
    return errors;
}

/**
 * Problems with several items sold together (one sale, sharing the buyer,
 * day and mode): the shared ones once, then each item's own, named when there
 * are several. `stockProblems[i]` is item i's stock problem, '' for none.
 */
export function cartErrors(inputs: SaleInput[], names: string[], stockProblems: string[]): string[] {
    if (!inputs.length) return ['Add the item sold: type it under Custom, or pick a piece under Inventory.'];
    // Each check with the other half made valid, so nothing is reported twice.
    const shared = saleFieldErrors({ ...inputs[0], artworkId: 'x', qty: 1, amount: 1, itemPrice: 0, photoUrls: [] });
    const own = inputs.flatMap((s, i) => [...saleFieldErrors({ ...s, buyerName: 'x', saleDate: todayIso(), paymentMode: 'Cash' }), stockProblems[i]]
        .filter(Boolean)
        .map(e => (inputs.length > 1 ? `${names[i] || 'Item ' + (i + 1)}: ${e}` : e)));
    return [...shared, ...own];
}

/**
 * Today as YYYY-MM-DD in local time, give or take some days. The server runs
 * in UTC, so it allows a day of slack for a sale recorded just after midnight
 * in India.
 */
export function todayIso(offsetDays = 0): string {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** First and last day of the month that contains this date. */
export function monthRange(iso: string): [string, string] {
    const [y, m] = iso.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const mm = String(m).padStart(2, '0');
    return [`${y}-${mm}-01`, `${y}-${mm}-${String(last).padStart(2, '0')}`];
}

/** The first day of the month `by` months away. */
export function shiftMonth(iso: string, by: number): string {
    const [y, m] = iso.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + by, 1));
    return d.toISOString().slice(0, 10);
}

