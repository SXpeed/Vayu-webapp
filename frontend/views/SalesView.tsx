import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { ChevronLeft, ChevronRight, CloudOff, HandCoins, Loader2, Plus, RotateCcw, Tag, Trash2, X } from '../components/icons';
import { ArtworkPicker } from '../components/ArtworkPicker';
import { ContactSuggest } from '../components/ContactSuggest';
import { PhotoAttachments } from '../components/PhotoAttachments';
import { SearchBar } from '../components/SearchBar';
import { TypeDeleteDialog } from '../components/TypeDeleteDialog';
import { Button, EmptyState, Field, Input, PageBody, PageHeader, PageRoot, Pill, PrimaryIconButton, Select, Textarea } from '../components/ui';
import { useAppChrome } from '../components/Layout';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { realtimeService } from '../services/realtimeService';
import { db } from '../services/db';
import { newSaleId, salesService, type PendingSale, type SalesData } from '../services/salesService';
import {
    MAX_PHOTOS, MAX_TAG_LENGTH, MAX_TAGS, PAYMENT_MODES, cartErrors, cleanTags, combineSales, monthRange, saleFieldErrors, shiftMonth, summarize, summarizeByTag, todayIso,
    type CombinedSale, type PaymentMode, type Sale, type SaleInput, type SalesSummary,
} from '../salesRules';
import { addDays, mondayOf } from '../staffRosterRules';
import { stockOf, type Artwork, type Contact } from '../types';
import { useInventorySettings } from '../services/inventorySettingsService';
import { defaultLocation, pickLocation, stockByLocation, type InventorySettings, type Stock } from '../inventoryRules';
import { Drawer, Msg } from './staffRoster/Panels';
import { SalesTrend } from './sales/SalesTrend';
import { itemsText, rupees, saleDayLabel as dayLabel } from '../components/SalesSummary';
import { ItemNote, ItemThumb, SaleDetails, SalesFigures, SalesList, TagChips, TagFilterBar, sameTag } from './sales/SalesParts';

interface SalesViewProps {
    artworks: Artwork[];
    contacts: Contact[];
    /** "Sell" on a piece: opens a new sale with it already chosen. */
    sell?: Artwork | null;
    onSellStarted?: () => void;
}

const REFERENCE_HINT: Record<PaymentMode, string> = {
    Cash: 'Receipt number (optional)',
    Card: 'Approval code or last 4 digits',
    UPI: 'UPI transaction ID',
    'Bank transfer': 'UTR number',
    Cheque: 'Cheque number and bank',
    Other: 'Reference (optional)',
};

const monthLabel = (first: string, short = false): string =>
    new Date(`${first}T00:00:00Z`).toLocaleDateString('en-IN', { month: short ? 'short' : 'long', year: 'numeric', timeZone: 'UTC' });
const yearOf = (iso: string): string => iso.slice(0, 4);

type RangeKind = 'week' | 'month' | 'custom';
interface Range { kind: RangeKind; from: string; to: string }

const MAX_CUSTOM_DAYS = 366;
const RANGE_TABS: [RangeKind, string][] = [['week', 'Week'], ['month', 'Month'], ['custom', 'Custom']];

/** The week (Monday to Sunday) or month around a day. */
function rangeAround(kind: 'week' | 'month', day: string): Range {
    if (kind === 'week') {
        const from = mondayOf(day);
        return { kind, from, to: addDays(from, 6) };
    }
    const [from, to] = monthRange(day);
    return { kind, from, to };
}

/** The dates as words; `short` shortens the month's name, for phones. */
function rangeLabel(r: Range, short = false): string {
    if (r.kind === 'month') return monthLabel(r.from, short);
    const sameYear = yearOf(r.from) === yearOf(r.to);
    return `${dayLabel(r.from)}${sameYear ? '' : ' ' + yearOf(r.from)} – ${dayLabel(r.to)} ${yearOf(r.to)}`;
}

const daysBetween = (from: string, to: string): number => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

/** A tag filter: every sale, or one tag ('' = untagged sales). */
type TagFilter = { kind: 'all' } | { kind: 'tag'; tag: string };
const hasTag = (s: Pick<Sale, 'tags'>, tag: string): boolean => (tag === '' ? s.tags.length === 0 : s.tags.some(t => sameTag(t, tag)));


/** Sales recorded on this device that haven't reached the server yet. */
const PendingSection: React.FC<{ pending: PendingSale[]; artworks: Artwork[]; canRecord: boolean; onRetry: (p: PendingSale) => void; onDiscard: (p: PendingSale) => void }> = ({ pending, artworks, canRecord, onRetry, onDiscard }) => {
    if (!pending.length) return null;
    return (
        <section className="neu-card p-4 lg:p-5 space-y-2.5" aria-label="Waiting to upload">
            <h2 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-[var(--neu-text-dim)]"><CloudOff size={14} /> Waiting to upload</h2>
            {pending.map(p => (
                <div key={p.id} className="flex flex-wrap items-center gap-3 text-[13px]">
                    <ItemThumb sale={{ artworkId: p.input.artworkId, inInventory: true, imageUrl: artworks.find(a => a.id === p.input.artworkId)?.imageUrls[0] ?? p.input.photoUrls?.[0] ?? null }} size="w-9 h-9" />
                    <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{p.input.itemTitle || artworks.find(a => a.id === p.input.artworkId)?.title || 'Inventory piece'}</span>
                        <span className="block text-[12px] text-[var(--neu-text-dim)]">{dayLabel(p.input.saleDate)} · {p.input.buyerName} · {p.input.paymentMode} · {rupees(p.input.amount)}</span>
                        <TagChips tags={p.input.tags ?? []} />
                        {p.error && <span className="block text-[12px] sr-bad-text">Not saved: {p.error}</span>}
                    </span>
                    {p.error && canRecord && <Button onClick={() => onRetry(p)} icon={<RotateCcw size={14} />}>Try again</Button>}
                    {canRecord && <Button variant="danger" onClick={() => onDiscard(p)} icon={<Trash2 size={14} />}>Discard</Button>}
                </div>
            ))}
            <p className="text-[12px] text-[var(--neu-text-dim)]">These get their sale numbers when they reach the server. They aren’t in the totals yet.</p>
        </section>
    );
};

/** Week / Month / Custom. */
const RangeTabs: React.FC<{ kind: RangeKind; onKind: (k: RangeKind) => void }> = ({ kind, onKind }) => (
    <div className="flex gap-0.5 p-1 rounded-full neu-inset shrink-0 max-sm:order-2 max-sm:w-full" role="tablist" aria-label="Dates">
        {RANGE_TABS.map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={kind === k} onClick={() => onKind(k)}
                className={`rounded-full px-3 py-1.5 text-[12px] font-semibold max-sm:flex-1 ${kind === k ? 'neu-raised-sm text-gold-700 dark:text-gold-300' : 'text-[var(--neu-text-dim)]'}`}>
                {label}
            </button>
        ))}
    </div>
);

/** The two custom dates. */
const CustomDates: React.FC<{ today: string; draft: { from: string; to: string }; onCustom: (from: string, to: string) => void }> = ({ today, draft, onCustom }) => (
    <div className="flex items-center gap-1.5 h-10 max-sm:order-1 max-sm:w-full sm:w-[22rem] sm:flex-none">
        <label className="sr-only" htmlFor="sales-from">From</label>
        <Input id="sales-from" type="date" value={draft.from} max={today} onChange={e => onCustom(e.target.value, draft.to)} className="!h-10 !py-0 !text-[13px] flex-1 min-w-0" />
        <span className="text-[var(--neu-text-dim)]" aria-hidden="true">–</span>
        <label className="sr-only" htmlFor="sales-to">To</label>
        <Input id="sales-to" type="date" value={draft.to} max={today} onChange={e => onCustom(draft.from, e.target.value)} className="!h-10 !py-0 !text-[13px] flex-1 min-w-0" />
    </div>
);

/** Moving through weeks or months, and back to the current one. */
const RangeStepper: React.FC<{ range: Range; today: string; current: boolean; phone: boolean; onMove: (by: number) => void; onReset: () => void }> = ({ range, today, current, phone, onMove, onReset }) => {
    const unit = range.kind === 'week' ? 'week' : 'month';
    return (
        <div className="flex items-center gap-1 h-10 min-w-0 max-sm:order-1 max-sm:w-full sm:w-[22rem] sm:flex-none">
            <button type="button" onClick={() => onMove(-1)} aria-label={`Previous ${unit}`} className="neu-icon-btn-sm active-scale"><ChevronLeft size={16} /></button>
            <span className="min-w-0 flex-1 truncate text-center text-[13px] font-semibold text-[var(--neu-text)]" aria-live="polite">{rangeLabel(range, phone)}</span>
            <button type="button" onClick={() => onMove(1)} disabled={range.to >= today} aria-label={`Next ${unit}`} className="neu-icon-btn-sm active-scale disabled:opacity-40"><ChevronRight size={16} /></button>
            {!current && (
                <button type="button" onClick={onReset} aria-label={`This ${unit}`} title={`This ${unit}`} className="neu-pill shrink-0 ml-1">
                    <RotateCcw size={12} aria-hidden="true" /><span className="hidden sm:inline">This {unit}</span>
                </button>
            )}
        </div>
    );
};

/**
 * The header's tools: the dates, then the payment mode and search. One row on
 * wide screens; on phones the dates, Week/Month/Custom, then mode and search.
 */
const SalesTools: React.FC<{
    range: Range; today: string; current: boolean; phone: boolean; draft: { from: string; to: string }; problem: string | null;
    mode: 'all' | PaymentMode; query: string;
    onKind: (k: RangeKind) => void; onMove: (by: number) => void; onCustom: (from: string, to: string) => void; onReset: () => void;
    onMode: (m: 'all' | PaymentMode) => void; onQuery: (q: string) => void;
}> = ({ range, today, current, phone, draft, problem, mode, query, onKind, onMove, onCustom, onReset, onMode, onQuery }) => (
    <>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <RangeTabs kind={range.kind} onKind={onKind} />
            {range.kind === 'custom'
                ? <CustomDates today={today} draft={draft} onCustom={onCustom} />
                : <RangeStepper range={range} today={today} current={current} phone={phone} onMove={onMove} onReset={onReset} />}
            <div className="flex items-center gap-2 w-full max-sm:order-3 xl:w-auto xl:flex-1 xl:justify-end min-w-0">
                <label className="sr-only" htmlFor="sales-mode">Payment mode</label>
                <Select id="sales-mode" value={mode} onChange={e => onMode(e.target.value as 'all' | PaymentMode)} className="!w-auto !h-10 !py-0 !pr-8 !rounded-full !text-[13px] shrink-0">
                    <option value="all">All modes</option>
                    {PAYMENT_MODES.map(m => <option key={m} value={m}>{m}</option>)}
                </Select>
                <SearchBar value={query} onChange={onQuery} placeholder={phone ? 'Search sales' : 'Search buyer, item or tag'} className="flex-1 min-w-0 xl:max-w-sm" />
            </div>
        </div>
        {range.kind === 'custom' && problem && <p className="text-[12px] sr-bad-text" role="alert">{problem}</p>}
    </>
);

const OfflineNote: React.FC<{ savedAt: number | null; canRecord: boolean }> = ({ savedAt, canRecord }) => (
    <Msg kind="warn">
        You’re offline. {savedAt ? `Showing the copy saved on this device at ${new Date(savedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}.` : 'Nothing for these dates is saved on this device yet.'}
        {canRecord ? ' Sales you record now upload when you’re back online.' : ''}
    </Msg>
);


/** An inventory piece already sold by this sale: shown, not changeable. */
const LinkedItem: React.FC<{ sale: Sale }> = ({ sale }) => (
    <div className="neu-inset rounded-2xl p-3 flex items-center gap-3">
        <ItemThumb sale={sale} />
        <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-[14px]">{sale.itemTitle}</span>
            <ItemNote sale={sale} />
            <span className="block text-[12px] text-[var(--neu-text-dim)]">Listed at {rupees(sale.itemPrice)}</span>
        </span>
    </div>
);

/** An item that isn't in the inventory: what it was, its price and photos. */
const FreeTextItem: React.FC<{
    title: string; priceText: string; photoUrls: string[];
    onTitle: (v: string) => void; onPrice: (v: string) => void; onAddPhotos: (urls: string[]) => void; onRemovePhoto: (url: string) => void;
    onUploading: (busy: boolean) => void;
}> = ({ title, priceText, photoUrls, onTitle, onPrice, onAddPhotos, onRemovePhoto, onUploading }) => (
    <div className="space-y-3">
        <Field label="What was sold" htmlFor="sale-item">
            <Input id="sale-item" value={title} onChange={e => onTitle(e.target.value)} placeholder="e.g. Framed print, gift card" maxLength={200} data-autofocus />
        </Field>
        <Field label="Its price (optional)" htmlFor="sale-item-price">
            <Input id="sale-item-price" type="number" inputMode="decimal" min={0} step="0.01" value={priceText} onChange={e => onPrice(e.target.value)} />
        </Field>
        <ItemPhotos urls={photoUrls} onAdd={onAddPhotos} onRemove={onRemovePhoto} onUploading={onUploading} />
    </div>
);

const ItemPhotos: React.FC<{ urls: string[]; onAdd: (urls: string[]) => void; onRemove: (url: string) => void; onUploading: (busy: boolean) => void }> = ({ urls, onAdd, onRemove, onUploading }) => (
    <div>
        <span className="neu-label">Photos (optional)</span>
        <PhotoAttachments urls={urls} onAdd={onAdd} onRemove={onRemove} onUploadingChange={onUploading} />
        <p className="mt-1 text-[11px] text-[var(--neu-text-dim)]">Up to {MAX_PHOTOS}. Photos need a connection to upload.</p>
    </div>
);

/** One item of a new sale: an inventory piece or something typed in, how many, and what was paid for it. */
interface Line {
    key: string;
    artworkId: string | null;
    itemTitle: string;
    itemPrice: number;
    qty: number;
    amountText: string;
    /** The amount was typed, so a new quantity leaves it alone. */
    touched: boolean;
    locationId: string | null;
    photoUrls: string[];
}

const newLine = (art: Artwork | null, title = ''): Line => ({
    key: crypto.randomUUID(), artworkId: art?.id ?? null, itemTitle: art ? '' : title, itemPrice: art?.price ?? 0,
    qty: 1, amountText: numberText(art?.price ?? 0), touched: false, locationId: null, photoUrls: [],
});

/** What is recorded for one item: the shared buyer, day and payment, and the item's own fields. */
function lineInput(s: SaleInput, l: Line): SaleInput {
    const amount = l.amountText.trim() ? Number(l.amountText) : 0;
    const piece = !!l.artworkId;
    return {
        ...s, artworkId: l.artworkId, locationId: piece ? l.locationId : null, qty: l.qty, amount,
        itemTitle: piece ? '' : l.itemTitle,
        // A typed-in item's price is the price each, from what was paid.
        itemPrice: piece ? l.itemPrice : Math.round((amount / Math.max(1, l.qty || 1)) * 100) / 100,
        photoUrls: piece ? [] : l.photoUrls,
    };
}

type Source = ReturnType<typeof saleSource>;

/** One item in a new sale: what it is, how many, the amount, and where a piece is taken from. */
const CartLine: React.FC<{
    line: Line; art: Artwork | null; source: Source;
    /** A change, or one worked out from the line as it is then (photos finish uploading one by one). */
    onChange: (patch: Partial<Line> | ((l: Line) => Partial<Line>)) => void; onRemove: () => void; onUploading: (busy: boolean) => void;
}> = ({ line, art, source, onChange, onRemove, onUploading }) => {
    const id = line.key;
    const split = source.holding.length > 1;
    return (
        <li className="neu-inset rounded-2xl p-2.5 space-y-2.5">
            <div className="flex items-center gap-2.5">
                <ItemThumb sale={{ artworkId: line.artworkId, inInventory: true, imageUrl: art?.imageUrls[0] ?? line.photoUrls[0] ?? null }} size="w-10 h-10" />
                <span className="min-w-0 flex-1">
                    {art ? (
                        <>
                            <span className="block truncate font-medium text-[14px] text-[var(--neu-text)]">{art.title}</span>
                            <span className="block truncate text-[12px] text-[var(--neu-text-dim)]">{rupees(art.price)} each · {source.inStock} {split ? 'there' : 'in stock'}</span>
                        </>
                    ) : (
                        // Added by a tap, so the title is the next thing to type.
                        <Input aria-label="What was sold" value={line.itemTitle} onChange={e => onChange({ itemTitle: e.target.value })} autoFocus={!line.itemTitle}
                            placeholder="What was sold, e.g. Framed print" maxLength={200} className="!h-10 !py-0 !text-[14px]" />
                    )}
                </span>
                <button type="button" onClick={onRemove} aria-label={`Remove ${art?.title || line.itemTitle || 'this item'}`} className="neu-icon-btn-sm active-scale shrink-0"><X size={14} /></button>
            </div>
            <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
                <Field label="Quantity" htmlFor={`sale-qty-${id}`}>
                    <Input id={`sale-qty-${id}`} type="number" inputMode="numeric" min={1} max={art ? source.inStock : undefined} step={1} value={line.qty || ''} onChange={e => onChange({ qty: Number(e.target.value) })} />
                </Field>
                <Field label="Amount received" htmlFor={`sale-amount-${id}`}>
                    <Input id={`sale-amount-${id}`} type="number" inputMode="decimal" min={0} step="0.01" value={line.amountText} onChange={e => onChange({ amountText: e.target.value, touched: true })} />
                </Field>
            </div>
            {split && (
                <Field label="Take from" htmlFor={`sale-location-${id}`}>
                    <Select id={`sale-location-${id}`} value={source.from ?? ''} onChange={e => onChange({ locationId: e.target.value })}>
                        {source.holding.map(l => <option key={l.id} value={l.id}>{l.name} ({source.stock[l.id]})</option>)}
                    </Select>
                </Field>
            )}
            {!art && (
                <ItemPhotos urls={line.photoUrls} onUploading={onUploading}
                    onAdd={urls => onChange(l => {
                        if (l.photoUrls.length + urls.length > MAX_PHOTOS) toast.error(`Up to ${MAX_PHOTOS} photos: the extra ones weren’t added.`);
                        return { photoUrls: [...l.photoUrls, ...urls].slice(0, MAX_PHOTOS) };
                    })}
                    onRemove={url => onChange(l => ({ photoUrls: l.photoUrls.filter(u => u !== url) }))} />
            )}
        </li>
    );
};

/** A sale against the payment-mode filter and the search words. */
function matchesFilters(s: Sale, mode: 'all' | PaymentMode, q: string): boolean {
    if (mode !== 'all' && s.paymentMode !== mode) return false;
    return !q || [s.buyerName, s.buyerPhone, s.itemTitle, s.saleNumber, s.referenceNo, ...s.tags].some(v => v.toLowerCase().includes(q));
}

/** "Kala Ghoda Fair: 12 items · ₹40,000 · 1 waiting to upload" */
function subtitleFor(summary: SalesSummary | null, activeTag: string | null, pendingCount: number): string {
    let text = 'Store sales by week, month or any dates';
    if (summary) {
        text = `${itemsText(summary.count)} · ${rupees(summary.totalAmount)}`;
        if (activeTag !== null) text = `${activeTag || 'Untagged'}: ${text}`;
    }
    return pendingCount ? `${text} · ${pendingCount} waiting to upload` : text;
}

/** What is wrong with custom dates, or null when they can be shown (or aren't both chosen yet). */
function customRangeProblem(from: string, to: string): string | null {
    if (!from || !to) return null;
    if (to < from) return 'The end date is before the start date.';
    return daysBetween(from, to) > MAX_CUSTOM_DAYS ? 'Choose at most a year at a time.' : null;
}

/** The page's main content: the load failing, loading, nothing in the dates, nothing matching, or the sales. */
const SalesBody: React.FC<{
    error: string | null; data: SalesData | null; shown: Sale[]; rangeText: string; canRecord: boolean;
    onRetryLoad: () => void; onShowAll: () => void; children: React.ReactNode;
}> = ({ error, data, shown, rangeText, canRecord, onRetryLoad, onShowAll, children }) => {
    if (!data) {
        if (error) return <EmptyState icon={<HandCoins size={24} />} title="The sales didn’t load" message={error} action={<Button onClick={onRetryLoad}>Try again</Button>} />;
        return <div className="py-20 flex justify-center text-[var(--neu-text-dim)]"><Loader2 size={24} className="animate-spin" /></div>;
    }
    if (data.pending.length) return <>{children}</>;
    if (!data.sales.length) {
        return (
            <EmptyState
                icon={<HandCoins size={24} />}
                title={`No sales in ${rangeText}`}
                message={canRecord ? 'Record one with “Record sale” above.' : 'Sales recorded by the accounts team show here.'}
            />
        );
    }
    if (!shown.length) return <EmptyState icon={<HandCoins size={24} />} title="No sales match" message="Try another tag, payment mode or search." action={<Button onClick={onShowAll}>Show all</Button>} />;
    return <>{children}</>;
};


type Editor = { sale: Sale | null; piece?: Artwork } | null;

/**
 * The sales ledger: store sales paid offline, month by month. Everyone with
 * the Sales permission sees it; "Record" adds, changes and deletes sales.
 * Recording works offline too: the sale waits on this device and gets its
 * number when it reaches the server.
 */
export const SalesView: React.FC<SalesViewProps> = ({ artworks, contacts, sell, onSellStarted }) => {
    const { can } = useAppChrome();
    const canRecord = can('sales', 'edit');
    const isPhone = useMediaQuery('(max-width: 767px)');
    const [range, setRange] = useState<Range>(() => rangeAround('month', todayIso()));
    const [data, setData] = useState<SalesData | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [mode, setMode] = useState<'all' | PaymentMode>('all');
    const [tagFilter, setTagFilter] = useState<TagFilter>({ kind: 'all' });
    const [query, setQuery] = useState('');
    const [editor, setEditor] = useState<Editor>(null);
    const [viewing, setViewing] = useState<CombinedSale | null>(null);
    useEffect(() => {
        if (!sell || !canRecord) return;
        onSellStarted?.();
        setEditor({ sale: null, piece: sell });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sell]);
    const [customProblem, setCustomProblem] = useState<string | null>(null);
    // The custom dates as typed; the range changes only once they make sense.
    const [customDraft, setCustomDraft] = useState({ from: '', to: '' });

    const { from, to } = range;
    const loadedAt = useRef(0);
    const showing = useRef(`${from}|${to}`);
    showing.current = `${from}|${to}`;
    const load = useCallback(async () => {
        try {
            const next = await salesService.load(from, to);
            // A slow answer for dates already left behind mustn't replace the ones on screen.
            if (showing.current !== `${from}|${to}`) return;
            setData(next);
            setError(null);
            loadedAt.current = Date.now();
        } catch (e) {
            if (showing.current !== `${from}|${to}`) return;
            const err = e as Error & { code?: string };
            setError(err.code === 'module_off' ? 'Sales aren’t part of this workspace’s plan.' : err.message || 'Could not load the sales');
        }
    }, [from, to]);

    // Custom starts from the dates on screen (cut at today), so their sales stay up while it reloads.
    const keepShown = useRef(false);
    useEffect(() => {
        if (!keepShown.current) setData(null);
        keepShown.current = false;
        void load();
    }, [load]);
    useEffect(() => {
        const unsubscribe = realtimeService.subscribe(event => {
            if (event.type === 'invalidate' && event.events.some(e => e.entity === 'sales') && document.visibilityState === 'visible') void load();
        });
        const onVisible = () => { if (document.visibilityState === 'visible' && Date.now() - loadedAt.current > 30_000) void load(); };
        const onOnline = () => { void load(); };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('online', onOnline);
        return () => { unsubscribe(); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('online', onOnline); };
    }, [load]);

    const q = query.trim().toLowerCase();
    // Mode and search first; the tag breakdown shows every tag among these.
    const combined = useMemo(() => combineSales(data?.sales ?? []), [data]);
    const matching = useMemo(() => combined.filter(s => matchesFilters(s, mode, q)), [combined, mode, q]);
    const shown = useMemo(() => (tagFilter.kind === 'all' ? matching : matching.filter(s => hasTag(s, tagFilter.tag))), [matching, tagFilter]);
    const byTag = useMemo(() => summarizeByTag(matching), [matching]);
    const anyTagged = byTag.some(r => r.tag !== '');
    const filtered = mode !== 'all' || !!q || tagFilter.kind !== 'all';
    // The figures follow the filters, so choosing an event's tag gives that event's takings.
    // Unfiltered, the server's totals count every sale, past the listed rows too.
    const summary = useMemo(() => {
        if (!data) return null;
        return filtered ? summarize(shown.flatMap(s => s.items)) : data.summary;
    }, [data, shown, filtered]);
    const activeTag = tagFilter.kind === 'tag' ? tagFilter.tag : null;

    const today = todayIso();
    const pendingCount = data?.pending.length ?? 0;
    const subtitle = subtitleFor(summary, activeTag, pendingCount);

    const move = (by: number) => setRange(r => (r.kind === 'week'
        ? rangeAround('week', addDays(r.from, by * 7))
        : rangeAround('month', shiftMonth(r.from, by))));
    const pickKind = (kind: RangeKind) => {
        setCustomProblem(null);
        if (kind === range.kind) return;
        if (kind === 'custom') {
            // Custom starts from the dates on screen, to adjust from there.
            const next: Range = { kind, from: range.from, to: range.to > today ? today : range.to }; // NOSONAR: ISO date strings; Math.min doesn't apply
            setCustomDraft({ from: next.from, to: next.to });
            keepShown.current = next.to !== range.to;
            setRange(next);
            return;
        }
        setRange(rangeAround(kind, today));
    };
    const setCustom = (nextFrom: string, nextTo: string) => {
        setCustomDraft({ from: nextFrom, to: nextTo });
        const problem = customRangeProblem(nextFrom, nextTo);
        setCustomProblem(problem);
        if (!problem && nextFrom && nextTo) setRange({ kind: 'custom', from: nextFrom, to: nextTo });
    };
    const current = range.kind !== 'custom' && range.from === rangeAround(range.kind, today).from;
    const pickTag = (tag: string) => setTagFilter(f => (f.kind === 'tag' && sameTag(f.tag, tag) ? { kind: 'all' } : { kind: 'tag', tag }));
    const showAll = () => { setTagFilter({ kind: 'all' }); setMode('all'); setQuery(''); };
    const resetRange = () => setRange(rangeAround(range.kind === 'week' ? 'week' : 'month', today));

    const discard = (p: PendingSale) => {
        salesService.discardPending(p.id);
        toast.success('Removed from this device');
        void load();
    };
    const retry = async (p: PendingSale) => {
        await salesService.retryPending(p.id).catch(() => undefined);
        void load();
    };

    return (
        <PageRoot width="wide">
            <PageHeader
                title="Sales"
                subtitle={subtitle}
                actions={canRecord ? <PrimaryIconButton onClick={() => setEditor({ sale: null })} label="Record sale" icon={<Plus size={16} />} /> : undefined}
            >
                <SalesTools range={range} today={today} current={current} phone={isPhone} draft={customDraft} problem={customProblem}
                    mode={mode} query={query} onKind={pickKind} onMove={move} onCustom={setCustom} onReset={resetRange} onMode={setMode} onQuery={setQuery} />
            </PageHeader>

            <PageBody space="md">
                {data?.offline && <OfflineNote savedAt={data.savedAt} canRecord={canRecord} />}
                {data?.truncated && <Msg kind="info">Showing the latest {data.sales.length.toLocaleString('en-IN')} items sold. The totals count all {data.summary.count.toLocaleString('en-IN')}; choose shorter dates to see the rest.</Msg>}

                {anyTagged && <TagFilterBar byTag={byTag} allCount={matching.length} activeTag={activeTag} onAll={() => setTagFilter({ kind: 'all' })} onPick={pickTag} />}

                {summary && data && data.sales.length > 0 && (
                    <SalesFigures summary={summary} all={data.summary} filtered={filtered} activeTag={activeTag} phone={isPhone} />
                )}
                {/* After the list: an empty key first would fetch the months twice. */}
                {data && <SalesTrend refreshKey={data.summary.totalAmount} />}

                <SalesBody error={error} data={data} shown={shown} rangeText={rangeLabel(range)} canRecord={canRecord} onRetryLoad={() => { void load(); }} onShowAll={showAll}>
                    <PendingSection pending={data?.pending ?? []} artworks={artworks} canRecord={canRecord} onRetry={p => { void retry(p); }} onDiscard={discard} />
                    <SalesList sales={shown} phone={isPhone} today={today} onOpen={setViewing}
                        // With several items, the sale opens so the one to change can be chosen.
                        onEdit={canRecord ? s => (s.items.length > 1 ? setViewing(s) : setEditor({ sale: s })) : undefined} />
                </SalesBody>
            </PageBody>

            {viewing && !editor && (
                <SaleDetails sale={viewing} today={today} onClose={() => setViewing(null)}
                    onEdit={canRecord ? s => { setViewing(null); setEditor({ sale: s }); } : undefined} />
            )}
            {editor && (
                <SaleEditor
                    key={editor.sale?.id ?? 'new'}
                    sale={editor.sale}
                    together={combined.find(c => c.items.some(i => i.id === editor.sale?.id))?.items.length ?? 1}
                    piece={editor.piece}
                    artworks={artworks}
                    contacts={contacts}
                    allTags={data?.allTags ?? []}
                    reserved={new Set(data?.pending.map(p => p.input.artworkId).filter((id): id is string => !!id))}
                    onClose={() => setEditor(null)}
                    onSaved={() => { setEditor(null); void load(); }}
                />
            )}
        </PageRoot>
    );
};

/**
 * Where a new sale's units leave from (the server picks the same way when none is chosen),
 * how many are there, and why the quantity is too many ('' when it isn't).
 */
function saleSource(picked: Artwork | null, settings: InventorySettings, wanted: string | null | undefined, qty: number) {
    if (!picked) return { stock: {} as Stock, holding: [], from: null, inStock: 0, short: '' };
    const stock = stockByLocation(picked, settings);
    const holding = settings.locations.filter(l => stock[l.id]);
    const from = wanted ?? pickLocation(stock, Math.max(1, qty || 1), defaultLocation(settings).id) ?? holding[0]?.id ?? null;
    const split = holding.length > 1 && !!from;
    const inStock = split ? stock[from] ?? 0 : stockOf(picked);
    if (qty <= inStock) return { stock, holding, from, inStock, short: '' };
    const where = split ? `at ${settings.locations.find(l => l.id === from)?.name ?? ''}` : 'in stock';
    return { stock, holding, from, inStock, short: `Only ${inStock} ${where}.` };
}

const inputOf = (s: Sale): SaleInput => ({
    artworkId: s.artworkId, itemTitle: s.itemTitle, itemPrice: s.itemPrice, qty: s.qty, contactId: s.contactId, buyerName: s.buyerName,
    buyerPhone: s.buyerPhone, saleDate: s.saleDate, amount: s.amount, paymentMode: s.paymentMode, referenceNo: s.referenceNo, notes: s.notes,
    tags: s.tags, photoUrls: s.photoUrls,
});

const EMPTY: SaleInput = {
    artworkId: null, itemTitle: '', itemPrice: 0, qty: 1, contactId: null, buyerName: '', buyerPhone: '',
    saleDate: '', amount: 0, paymentMode: 'Cash', referenceNo: '', notes: '', tags: [], photoUrls: [],
};

/** The tags of the last sale recorded on this device: at an event, every sale carries the event's tag. */
// Per workspace (db): one organization's event tag must never pre-fill another's sale.
const lastTags = (): string[] => {
    try { return cleanTags(db.getLastSaleTags()); } catch { return []; }
};
const rememberTags = (tags: string[]) => db.setLastSaleTags(tags);

/** Chips for the sale's tags, a field to add one, and the tags already in use to tap. */
const TagEditor: React.FC<{ tags: string[]; allTags: string[]; onChange: (tags: string[]) => void; carried: boolean }> = ({ tags, allTags, onChange, carried }) => {
    const [draft, setDraft] = useState('');
    const add = (text: string) => {
        const next = cleanTags([...tags, ...text.split(',')]);
        if (next.length !== tags.length) onChange(next);
        setDraft('');
    };
    const suggestions = allTags.filter(t => !tags.some(x => sameTag(x, t))).slice(0, 8);
    const full = tags.length >= MAX_TAGS;
    return (
        <div>
            <label className="neu-label" htmlFor="sale-tag">Tags (optional)</label>
            {tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-2">
                    {tags.map(t => (
                        <span key={t} className="inline-flex items-center gap-1 rounded-full neu-inset pl-2.5 pr-1 py-1 text-[12px] text-[var(--neu-text)]">
                            <Tag size={12} aria-hidden="true" />{t}
                            <button type="button" onClick={() => onChange(tags.filter(x => x !== t))} aria-label={`Remove tag ${t}`}
                                className="w-5 h-5 rounded-full flex items-center justify-center text-[var(--neu-text-dim)] hover:text-[var(--neu-text)]"><X size={12} /></button>
                        </span>
                    ))}
                </div>
            )}
            <div className="flex gap-2">
                <Input id="sale-tag" value={draft} disabled={full} maxLength={MAX_TAG_LENGTH + 20} list={allTags.length ? 'sale-tag-list' : undefined} autoComplete="off"
                    placeholder={full ? `Up to ${MAX_TAGS} tags` : 'e.g. an event: Kala Ghoda Fair 2026'}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => { if ((e.key === 'Enter' || e.key === ',') && draft.trim()) { e.preventDefault(); add(draft); } }}
                    onBlur={() => { if (draft.trim()) add(draft); }} />
                <Button onClick={() => add(draft)} disabled={!draft.trim() || full}>Add</Button>
            </div>
            {allTags.length > 0 && <datalist id="sale-tag-list">{allTags.map(t => <option key={t} value={t} />)}</datalist>}
            {suggestions.length > 0 && !full && (
                <fieldset className="mt-2 flex flex-wrap gap-1.5" aria-label="Tags in use">
                    {suggestions.map(t => <Pill key={t} onClick={() => onChange(cleanTags([...tags, t]))} className="!py-1 !text-[12px]">+ {t}</Pill>)}
                </fieldset>
            )}
            <p className="mt-1.5 text-[11px] text-[var(--neu-text-dim)]">
                {carried ? 'Kept from your last sale, for the next sale at the same event. Remove it if this one is different.' : 'Group sales by event or anything else, then see each tag’s takings.'}
            </p>
        </div>
    );
};

/** Numbers typed into a field: '' while empty, so the field can be cleared. */
const numberText = (n: number): string => (n ? String(n) : '');

/** The form's starting point: the sale being changed, or a new one for today with the last sale's tags. */
function firstDraft(sale: Sale | null, carriedTags: string[]): SaleInput {
    return sale ? inputOf(sale) : { ...EMPTY, saleDate: todayIso(), tags: carriedTags };
}

/** What an edited sale sends: the typed numbers read, and only the fields that belong to the kind of item. */
function buildInput(s: SaleInput, priceText: string, amountText: string): SaleInput {
    const freeText = !s.artworkId;
    return {
        ...s,
        locationId: null,
        itemTitle: freeText ? s.itemTitle : '',
        itemPrice: freeText ? (Number(priceText) || 0) : s.itemPrice,
        amount: amountText.trim() ? Number(amountText) : 0,
        // Photos belong to items that aren't in the inventory; a piece shows its own.
        photoUrls: freeText ? s.photoUrls : [],
    };
}

/** Contacts by name (lower case), the first of each name. */
function contactIndex(contacts: Contact[]): Map<string, Contact> {
    const seen = new Map<string, Contact>();
    for (const c of contacts) {
        const key = c.name?.toLowerCase();
        if (key && !seen.has(key)) seen.set(key, c);
    }
    return seen;
}

/** The buyer's name as typed; a contact's name also links the contact and fills an empty phone. */
function withBuyer(s: SaleInput, name: string, contacts: Map<string, Contact>): Partial<SaleInput> {
    const contact = contacts.get(name.trim().toLowerCase());
    if (!contact) return { buyerName: name, contactId: null };
    return { buyerName: name, contactId: contact.id, buyerPhone: s.buyerPhone || contact.phone || '' };
}

/**
 * Records each item in order; their shared groupId makes them one sale. A failure stops there and hands back the
 * items not recorded yet, so trying again can't record one twice.
 */
async function recordAll(lines: Line[], inputs: SaleInput[]): Promise<{ numbers: string[]; waiting: number; left: Line[]; error?: string }> {
    const numbers: string[] = [];
    let waiting = 0;
    for (const [i, input] of inputs.entries()) {
        try {
            const result = await salesService.record(input);
            if ('pending' in result) waiting++;
            else if (!numbers.includes(result.sale.saleNumber)) numbers.push(result.sale.saleNumber);
        } catch (e) {
            return { numbers, waiting, left: lines.slice(i), error: (e as Error).message || 'Could not save the sale' };
        }
    }
    return { numbers, waiting, left: [] };
}

/** "Sale SAL-012 recorded.", and what waits on this device. */
function recordedMessage(numbers: string[], waiting: number): string {
    const parts: string[] = [];
    if (numbers.length) parts.push(`Sale ${numbers.join(', ')} recorded.`);
    if (waiting) parts.push('Saved on this device. It uploads, and gets its number, when you’re back online.');
    return parts.join(' ');
}

const piecesBack = (sale: Sale | null): boolean => !!sale?.artworkId && sale.inInventory;

/** Buyer name and phone; both suggest saved contacts, and picking one fills both and links it. */
const BuyerFields: React.FC<{ s: SaleInput; contacts: readonly Contact[]; onBuyer: (name: string) => void; onPhone: (phone: string) => void; onPick: (c: Contact) => void }> = ({ s, contacts, onBuyer, onPhone, onPick }) => (
    <>
        <Field label="Buyer" htmlFor="sale-buyer" hint={s.contactId ? 'From your contacts' : undefined}>
            <ContactSuggest contacts={contacts} query={s.buyerName} onPick={onPick}>
                {p => <Input id="sale-buyer" value={s.buyerName} onChange={e => onBuyer(e.target.value)} autoComplete="off" maxLength={120} {...p} />}
            </ContactSuggest>
        </Field>
        <Field label="Buyer’s phone (optional)" htmlFor="sale-phone">
            <ContactSuggest contacts={contacts} query={s.buyerPhone} onPick={onPick}>
                {p => <Input id="sale-phone" type="tel" inputMode="tel" value={s.buyerPhone} onChange={e => onPhone(e.target.value)} maxLength={40} {...p} />}
            </ContactSuggest>
        </Field>
    </>
);

/** The day, the amount (a saved sale's; a new sale has one per item), how it was paid and the reference. */
const PaymentFields: React.FC<{ s: SaleInput; amountText?: string; onAmount: (v: string) => void; set: (patch: Partial<SaleInput>) => void }> = ({ s, amountText, onAmount, set }) => (
    <>
        <div className="grid grid-cols-2 gap-3">
            <Field label="Day of sale" htmlFor="sale-date">
                <Input id="sale-date" type="date" max={todayIso()} value={s.saleDate} onChange={e => set({ saleDate: e.target.value })} />
            </Field>
            {amountText !== undefined && (
                <Field label="Amount received" htmlFor="sale-amount">
                    <Input id="sale-amount" type="number" inputMode="decimal" min={0} step="0.01" value={amountText} onChange={e => onAmount(e.target.value)} />
                </Field>
            )}
        </div>
        <div>
            <span className="neu-label" id="sale-mode-label">Paid by</span>
            <fieldset className="flex flex-wrap gap-2" aria-labelledby="sale-mode-label">
                {PAYMENT_MODES.map(m => <Pill key={m} active={s.paymentMode === m} onClick={() => set({ paymentMode: m })}>{m}</Pill>)}
            </fieldset>
        </div>
        <Field label="Reference" htmlFor="sale-ref">
            <Input id="sale-ref" value={s.referenceNo} onChange={e => set({ referenceNo: e.target.value })} placeholder={REFERENCE_HINT[s.paymentMode]} maxLength={80} />
        </Field>
    </>
);

const EditorFooter: React.FC<{ isNew: boolean; count: number; busy: boolean; uploading: boolean; onDelete: () => void; onSave: () => void }> = ({ isNew, count, busy, uploading, onDelete, onSave }) => {
    let label = isNew ? 'Record sale' : 'Save';
    if (isNew && count > 1) label = `Record sale · ${count} items`;
    if (uploading) label = 'Uploading photos…';
    const waiting = busy || uploading;
    return (
        <>
            {!isNew && <Button variant="danger" onClick={onDelete} disabled={busy} icon={<Trash2 size={14} />}>Delete</Button>}
            <Button variant="primary" onClick={onSave} disabled={waiting} className="ml-auto" icon={waiting ? <Loader2 size={14} className="animate-spin" /> : undefined}>
                {label}
            </Button>
        </>
    );
};

/** When and by whom an existing sale was recorded. */
const RecordedNote: React.FC<{ sale: Sale }> = ({ sale }) => (
    <p className="text-[12px] text-[var(--neu-text-dim)]">
        Recorded {new Date(sale.recordedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}{sale.createdByName ? ' by ' + sale.createdByName : ''}.
    </p>
);

/** A typed-in item nothing has been entered for yet: left out when the sale is recorded. */
const isBlank = (l: Line): boolean => !l.artworkId && !l.itemTitle.trim() && !l.amountText.trim() && !l.photoUrls.length;

type CartTab = 'custom' | 'inventory' | 'selected';

/**
 * The items of a new sale: Custom (typed in, the default), Inventory (pieces to
 * pick) and Selected (everything chosen so far), with the total.
 */
const Cart: React.FC<{
    lines: Line[]; artworks: Artwork[]; available: Artwork[]; settings: InventorySettings;
    onChange: (key: string, patch: Partial<Line> | ((l: Line) => Partial<Line>)) => void; onRemove: (key: string) => void;
    onTogglePiece: (id: string) => void; onAddFree: (title: string) => void; onUploading: (key: string, busy: boolean) => void;
}> = ({ lines, artworks, available, settings, onChange, onRemove, onTogglePiece, onAddFree, onUploading }) => {
    // A sale started from a piece ("Sell") opens on it, not on an empty Custom tab.
    const [tab, setTab] = useState<CartTab>(() => (lines.some(l => l.artworkId) ? 'selected' : 'custom'));
    const chosen = lines.filter(l => !isBlank(l));
    const total = chosen.reduce((sum, l) => sum + (Number(l.amountText) || 0), 0);
    const addFree = (title: string) => { onAddFree(title); setTab('custom'); };
    let shown = chosen;
    if (tab === 'custom') shown = lines.filter(l => !l.artworkId);
    if (tab === 'inventory') shown = lines.filter(l => l.artworkId);
    const tabs: [CartTab, string][] = [['custom', 'Custom'], ['inventory', 'Inventory'], ['selected', `Selected · ${chosen.length}`]];
    return (
        <section aria-label="Items sold" className="space-y-2.5">
            <h3 className="neu-label flex items-baseline justify-between gap-3">
                <span>Items sold</span>
                {chosen.length > 1 && <span className="tabular-nums normal-case tracking-normal text-[var(--neu-text)]">Total {rupees(total)}</span>}
            </h3>
            <div className="flex gap-0.5 p-1 rounded-full neu-inset" role="tablist" aria-label="Items">
                {tabs.map(([k, label]) => (
                    <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                        className={`flex-1 rounded-full px-3 py-1.5 text-[12px] font-semibold whitespace-nowrap ${tab === k ? 'neu-raised-sm text-gold-700 dark:text-gold-300' : 'text-[var(--neu-text-dim)]'}`}>
                        {label}
                    </button>
                ))}
            </div>
            {shown.length > 0 && (
                <ul className="space-y-2">
                    {shown.map(l => {
                        const art = artworks.find(a => a.id === l.artworkId) ?? null;
                        return <CartLine key={l.key} line={l} art={art} source={saleSource(art, settings, l.locationId, l.qty)}
                            onChange={patch => onChange(l.key, patch)} onRemove={() => onRemove(l.key)} onUploading={busy => onUploading(l.key, busy)} />;
                    })}
                </ul>
            )}
            {tab === 'custom' && (
                <button type="button" onClick={() => addFree('')} className="neu-pill w-full justify-center !py-2 text-[13px] font-semibold text-gold-700 dark:text-gold-300">
                    <Plus size={14} aria-hidden="true" /> {shown.length ? 'Add another item' : 'Add an item'}
                </button>
            )}
            {tab === 'inventory' && (available.length > 0 ? (
                <ArtworkPicker
                    artworks={available}
                    selected={new Set(lines.map(l => l.artworkId).filter((id): id is string => !!id))}
                    onToggle={onTogglePiece}
                    filters={false}
                    scroll
                    detail={a => [a.customId, rupees(a.price), `${stockOf(a)} in stock`].filter(Boolean).join(' · ')}
                    searchPlaceholder="Search available pieces…"
                    belowSearch={q => q && (
                        <button type="button" onClick={() => addFree(q)} className="neu-pill w-full justify-center !py-2 text-[13px] font-semibold text-gold-700 dark:text-gold-300">
                            <Plus size={14} aria-hidden="true" /><span className="truncate">Add “{q}” as a custom item</span>
                        </button>
                    )}
                />
            ) : <p className="neu-inset rounded-2xl p-4 text-center text-[13px] text-[var(--neu-text-dim)]">Nothing in stock to pick. Use Custom for items not in the inventory.</p>)}
            {tab === 'selected' && !shown.length && <p className="neu-inset rounded-2xl p-4 text-center text-[13px] text-[var(--neu-text-dim)]">Nothing chosen yet.</p>}
        </section>
    );
};

/** Record a sale (one item or several), or change one. Recording needs "Record"; the server checks again. */
const SaleEditor: React.FC<{
    sale: Sale | null;
    /** How many items the sale being changed has. */
    together: number;
    /** A new sale starts with this piece chosen. */
    piece?: Artwork;
    artworks: Artwork[];
    contacts: Contact[];
    /** Every tag in use, for suggestions. */
    allTags: string[];
    /** Pieces in sales still waiting to upload: not offered again. */
    reserved: ReadonlySet<string>;
    onClose: () => void;
    onSaved: () => void;
}> = ({ sale, together, piece, artworks, contacts, allTags, reserved, onClose, onSaved }) => {
    const isNew = !sale;
    const settings = useInventorySettings();
    const [carriedTags] = useState(() => (sale ? [] : lastTags()));
    // Kept while the editor is open, so items tried again after a failure join the ones already recorded.
    const [groupId] = useState(newSaleId);
    const [s, setS] = useState<SaleInput>(() => firstDraft(sale, carriedTags));
    const available = useMemo(() => artworks.filter(a => a.status === 'Available' && stockOf(a) > 0 && !reserved.has(a.id)), [artworks, reserved]);
    // A new sale's items; it opens on Custom with one to type in.
    const [lines, setLines] = useState<Line[]>(() => (sale ? [] : [newLine(piece ?? null)]));
    const chosen = lines.filter(l => !isBlank(l));
    // Items (or 'edit') with photos still uploading.
    const [uploading, setUploading] = useState<ReadonlySet<string>>(new Set());
    const [amountText, setAmountText] = useState(numberText(sale?.amount ?? 0));
    const [priceText, setPriceText] = useState(numberText(sale && !sale.artworkId ? sale.itemPrice : 0));
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    // Some items were recorded before one failed: closing must still refresh the list.
    const [recordedSome, setRecordedSome] = useState(false);
    const contactsByName = useMemo(() => contactIndex(contacts), [contacts]);

    const set = (patch: Partial<SaleInput>) => setS(prev => ({ ...prev, ...patch }));
    const artOf = (l: Line) => artworks.find(a => a.id === l.artworkId) ?? null;
    const inputs = sale ? [buildInput(s, priceText, amountText)] : chosen.map(l => ({ ...lineInput(s, l), groupId }));
    const errors = sale
        ? saleFieldErrors(inputs[0])
        : cartErrors(inputs, chosen.map(l => artOf(l)?.title || l.itemTitle), chosen.map(l => saleSource(artOf(l), settings, l.locationId, l.qty).short));

    const markUploading = (key: string, on: boolean) => setUploading(prev => {
        const next = new Set(prev);
        if (on) next.add(key); else next.delete(key);
        return next;
    });
    const changeLine = (key: string, patch: Partial<Line> | ((l: Line) => Partial<Line>)) => setLines(prev => prev.map(l => {
        if (l.key !== key) return l;
        const next = { ...l, ...(typeof patch === 'function' ? patch(l) : patch) };
        // A piece's amount follows its quantity until it is typed.
        if (next.artworkId && !next.touched && next.qty !== l.qty) next.amountText = numberText(next.itemPrice * next.qty);
        return next;
    }));
    const removeLine = (key: string) => {
        setLines(prev => prev.filter(l => l.key !== key));
        markUploading(key, false);
    };
    const togglePiece = (id: string) => {
        const line = lines.find(l => l.artworkId === id);
        if (line) { removeLine(line.key); return; }
        const art = artworks.find(a => a.id === id);
        if (art) setLines(prev => [...prev, newLine(art)]);
    };
    const addPhotos = (urls: string[]) => setS(prev => {
        const next = [...prev.photoUrls, ...urls];
        if (next.length > MAX_PHOTOS) toast.error(`Up to ${MAX_PHOTOS} photos: the extra ones weren’t added.`);
        return { ...prev, photoUrls: next.slice(0, MAX_PHOTOS) };
    });
    const removePhoto = (url: string) => setS(prev => ({ ...prev, photoUrls: prev.photoUrls.filter(u => u !== url) }));

    const update = async (current: Sale) => {
        try {
            await salesService.update(current.id, inputs[0]);
            toast.success('Sale saved');
            onSaved();
        } catch (e) {
            toast.error((e as Error).message || 'Could not save the sale');
            setBusy(false);
        }
    };
    const record = async () => {
        const { numbers, waiting, left, error } = await recordAll(chosen, inputs);
        if (numbers.length || waiting) { rememberTags(s.tags); setRecordedSome(true); }
        const done = recordedMessage(numbers, waiting);
        if (!error) {
            toast.success(done, waiting ? { duration: 5000 } : undefined);
            onSaved();
            return;
        }
        setLines(left);
        toast.error(`${done ? done + ' ' : ''}Not recorded: ${error}`, { duration: 6000 });
        setBusy(false);
    };
    const save = async () => {
        setTried(true);
        if (errors.length || busy) return;
        if (uploading.size) { toast.error('Wait for the photos to finish uploading.'); return; }
        setBusy(true);
        await (sale ? update(sale) : record());
    };

    const remove = async () => {
        if (!sale) return;
        setConfirmDelete(false);
        setBusy(true);
        try {
            await salesService.remove(sale.id);
            toast.success(`${together > 1 ? 'Item' : 'Sale'} deleted${piecesBack(sale) ? '. The piece is back in stock.' : ''}`);
            onSaved();
        } catch (e) {
            toast.error((e as Error).message || 'Could not delete the sale');
            setBusy(false);
        }
    };

    const carried = isNew && carriedTags.length > 0 && carriedTags.every(t => s.tags.includes(t));

    return (
        <Drawer
            title={sale ? `Sale ${sale.saleNumber}` : 'Record sale'}
            onClose={recordedSome ? onSaved : onClose}
            footer={<EditorFooter isNew={isNew} count={chosen.length} busy={busy} uploading={uploading.size > 0} onDelete={() => setConfirmDelete(true)} onSave={() => { void save(); }} />}
        >
            {sale ? (
                <section aria-label="Item" className="space-y-2">
                    <h3 className="neu-label">Item sold</h3>
                    {sale.artworkId ? <LinkedItem sale={sale} /> : (
                        <FreeTextItem title={s.itemTitle} priceText={priceText} photoUrls={s.photoUrls}
                            onTitle={v => set({ itemTitle: v })} onPrice={setPriceText} onAddPhotos={addPhotos} onRemovePhoto={removePhoto} onUploading={on => markUploading('edit', on)} />
                    )}
                    {sale.qty > 1 && <p className="text-[13px]">Quantity: <strong className="font-medium">{sale.qty}</strong></p>}
                    {sale.artworkId && <p className="text-[12px] text-[var(--neu-text-dim)]">To change the piece, delete this sale (the piece goes back on sale) and record it again.</p>}
                </section>
            ) : (
                <Cart lines={lines} artworks={artworks} available={available} settings={settings}
                    onChange={changeLine} onRemove={removeLine} onTogglePiece={togglePiece}
                    onAddFree={title => setLines(prev => [...prev, newLine(null, title)])} onUploading={markUploading} />
            )}

            {together > 1 && <Msg kind="info">This sale has {together} items. The buyer, day, payment, tags and notes below change for all of them.</Msg>}
            <BuyerFields s={s} contacts={contacts} onBuyer={name => set(withBuyer(s, name, contactsByName))} onPhone={buyerPhone => set({ buyerPhone })}
                onPick={c => set({ buyerName: c.name, buyerPhone: c.phone || s.buyerPhone, contactId: c.id })} />
            <PaymentFields s={s} amountText={sale ? amountText : undefined} onAmount={setAmountText} set={set} />
            <TagEditor tags={s.tags} allTags={allTags} onChange={tags => set({ tags })} carried={carried} />

            <Field label="Notes (optional)" htmlFor="sale-notes">
                <Textarea id="sale-notes" rows={2} value={s.notes} onChange={e => set({ notes: e.target.value })} maxLength={1000} />
            </Field>

            {tried && errors.length > 0 && <Msg kind="error">{errors[0]}</Msg>}
            {sale && <RecordedNote sale={sale} />}

            <TypeDeleteDialog
                isOpen={confirmDelete}
                onClose={() => setConfirmDelete(false)}
                title={together > 1 ? 'Delete this item from the sale?' : 'Delete this sale?'}
                itemName={`${sale?.saleNumber ?? ''} · ${sale?.itemTitle ?? ''}`}
                message={`${piecesBack(sale) ? 'The piece goes back into stock in the inventory. ' : ''}${together > 1 ? 'The sale’s other items stay.' : 'The sale is archived and its number isn’t reused.'}`}
                onConfirm={() => { void remove(); }}
            />
        </Drawer>
    );
};
