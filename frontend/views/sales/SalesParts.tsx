import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { HandCoins, Image as ImageIcon, IndianRupee, PackageX, Pencil, ReceiptText, Tag, TrendingUp, X } from '../../components/icons';
import { Button, Pill } from '../../components/ui';
import { useBackClose } from '../../hooks/useBackClose';
import { StatStrip, type Stat } from '../../components/StatStrip';
import { getThumbUrl } from '../../services/storageService';
import type { CombinedSale, PaymentMode, Sale, SalesSummary, TagTotal } from '../../salesRules';
import { itemsText, rupees } from '../../components/SalesSummary';
import { CountUp } from '../../components/CountUp';

// The Sales screen's list, figures and tag filter. The editor and the page
// itself stay in views/SalesView.

export const sameTag = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const chip = 'inline-flex items-center gap-1 rounded-full neu-inset px-2 py-0.5 text-[11px] leading-4 text-[var(--neu-text)]';

/** A sale's tags as small chips. */
export const TagChips: React.FC<{ tags: string[]; className?: string }> = ({ tags, className = 'mt-1 flex flex-wrap gap-1' }) => {
    if (!tags.length) return null;
    return <span className={className}>{tags.map(t => <span key={t} className={chip}><Tag size={12} aria-hidden="true" />{t}</span>)}</span>;
};

/** The item's photo, or what stands in for it: a piece since deleted, or one never in the inventory. */
export const ItemThumb: React.FC<{ sale: Pick<Sale, 'artworkId' | 'inInventory' | 'imageUrl'>; size?: string }> = ({ sale, size = 'w-11 h-11' }) => {
    let inner: React.ReactNode;
    if (sale.imageUrl) inner = <img src={getThumbUrl(sale.imageUrl)} alt="" loading="lazy" decoding="async" className="w-full h-full object-contain p-0.5" />;
    else if (sale.artworkId && !sale.inInventory) inner = <PackageX size={16} aria-hidden="true" />;
    else inner = sale.artworkId ? <ImageIcon size={16} aria-hidden="true" /> : <ReceiptText size={16} aria-hidden="true" />;
    return <span className={`neu-inset tile-backdrop shrink-0 ${size} rounded-xl overflow-hidden flex items-center justify-center text-[var(--neu-text-dim)]`}>{inner}</span>;
};

/** A sale's picture: with several items, up to four of their photos in one tile. */
const SaleThumb: React.FC<{ sale: CombinedSale; size?: string }> = ({ sale, size = 'w-11 h-11' }) => {
    const photos = [...new Set(sale.items.map(i => i.imageUrl).filter((u): u is string => !!u))].slice(0, 4);
    if (photos.length < 2) return <ItemThumb sale={sale} size={size} />;
    return (
        <span className={`neu-inset tile-backdrop shrink-0 ${size} rounded-xl overflow-hidden grid grid-cols-2 gap-px`}>
            {photos.map((u, i) => (
                <img key={u} src={getThumbUrl(u)} alt="" loading="lazy" decoding="async"
                    className={`w-full h-full min-h-0 object-cover ${photos.length === 2 || (photos.length === 3 && i === 0) ? 'row-span-2' : ''}`} />
            ))}
        </span>
    );
};

/** "Removed from inventory" / "Not in inventory", under the item's title. */
export const ItemNote: React.FC<{ sale: Pick<Sale, 'artworkId' | 'inInventory'> }> = ({ sale }) => {
    if (sale.artworkId && !sale.inInventory) return <span className="block text-[12px] sr-open-text">Removed from inventory</span>;
    if (!sale.artworkId) return <span className="block text-[12px] text-[var(--neu-text-dim)]">Not in inventory</span>;
    return null;
};

/** "3 items", "Invoice …" or "Not in inventory" as a short note for the list's meta line, or null. */
function itemNoteText(sale: CombinedSale): string | null {
    const several = sale.items.length > 1 ? itemsText(sale.items.length) : '';
    if (sale.invoiceId) return [several, `Invoice ${sale.referenceNo}`].filter(Boolean).join(' · ');
    if (several) return several;
    if (sale.artworkId && !sale.inInventory) return 'Removed from inventory';
    return sale.artworkId ? null : 'Not in inventory';
}

/** Under an item's title: its sale number, where it came from, and its tags. */
const MetaLine: React.FC<{ sale: CombinedSale; number?: boolean }> = ({ sale, number = true }) => {
    const note = itemNoteText(sale);
    const removed = sale.items.length === 1 && !!sale.artworkId && !sale.inInventory;
    return (
        <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-[var(--neu-text-dim)]">
            {number && <span className="tabular-nums">{sale.saleNumber}</span>}
            {number && note && <span aria-hidden="true">·</span>}
            {note && <span className={removed ? 'sr-open-text' : ''}>{note}</span>}
            <TagChips tags={sale.tags} className="inline-flex flex-wrap gap-1" />
        </span>
    );
};

interface DayGroup { date: string; sales: CombinedSale[]; total: number }

/** The sales in their order, a group per day. */
function groupByDay(sales: CombinedSale[]): DayGroup[] {
    const groups: DayGroup[] = [];
    for (const s of sales) {
        const last = groups.at(-1);
        if (last?.date === s.saleDate) {
            last.sales.push(s);
            last.total += s.amount;
        } else {
            groups.push({ date: s.saleDate, sales: [s], total: s.amount });
        }
    }
    return groups;
}

/** "Tue, 29 Sept", with the year when it isn't this one. */
function groupLabel(iso: string, today: string): string {
    const d = new Date(`${iso}T00:00:00Z`);
    const opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' };
    if (iso.slice(0, 4) !== today.slice(0, 4)) opts.year = 'numeric';
    const text = d.toLocaleDateString('en-IN', opts);
    return iso === today ? `Today · ${text}` : text;
}

const salesText = (n: number): string => `${n} sale${n === 1 ? '' : 's'}`;

/** A day's heading: the date, and its count and takings. */
const DayHeading: React.FC<{ group: DayGroup; today: string }> = ({ group, today }) => (
    <>
        <span className="text-[var(--neu-text)]">{groupLabel(group.date, today)}</span>
        <span className="tabular-nums">{salesText(group.sales.length)} · <span className="text-[var(--neu-text)]">{rupees(group.total)}</span></span>
    </>
);

/** One sale on a phone: item, buyer and mode, and the amount. */
const EditButton: React.FC<{ sale: CombinedSale; onEdit: (s: CombinedSale) => void }> = ({ sale, onEdit }) => (
    <button type="button" onClick={(e) => { e.stopPropagation(); onEdit(sale); }} aria-label={`Edit ${sale.saleNumber}`} title="Edit"
        className="neu-icon-btn-sm active-scale shrink-0"><Pencil size={14} /></button>
);

const PhoneRow: React.FC<{ sale: CombinedSale; onOpen: (s: CombinedSale) => void; onEdit?: (s: CombinedSale) => void }> = ({ sale: s, onOpen, onEdit }) => (
    <li className="flex items-center pr-3">
        <button type="button" onClick={() => onOpen(s)}
            className="min-w-0 flex-1 pl-3 pr-2 py-2.5 flex items-center gap-3 text-left active-scale">
            <SaleThumb sale={s} />
            <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-[14px] text-[var(--neu-text)]">{s.itemTitle}{s.qty > 1 ? ` × ${s.qty}` : ''}</span>
                <span className="block truncate text-[12px] text-[var(--neu-text-dim)]">{s.buyerName} · {s.paymentMode}</span>
                {(s.items.length > 1 || s.tags.length > 0 || !s.artworkId || !s.inInventory) && <MetaLine sale={s} number={false} />}
            </span>
            <span className="shrink-0 text-right">
                <span className="block font-semibold tabular-nums text-[var(--neu-gold)]">{rupees(s.amount)}</span>
                <span className="block text-[11px] tabular-nums text-[var(--neu-text-dim)]">{s.saleNumber}</span>
            </span>
        </button>
        {onEdit && !s.invoiceId && <EditButton sale={s} onEdit={onEdit} />}
    </li>
);

/** One sale in the table. The title is a button too, for the keyboard. */
const TableRow: React.FC<{ sale: CombinedSale; onOpen: (s: CombinedSale) => void; onEdit?: (s: CombinedSale) => void }> = ({ sale: s, onOpen, onEdit }) => (
    <tr onClick={() => onOpen(s)} className="border-t border-[var(--neu-line)] cursor-pointer hover:bg-black/[0.025] dark:hover:bg-white/[0.03]">
        <td className="pl-4 pr-2 py-2.5">
            <span className="flex items-center gap-3 min-w-0">
                <SaleThumb sale={s} size="w-10 h-10" />
                <span className="min-w-0">
                    <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(s); }} className="block max-w-full truncate font-medium text-left hover:underline">{s.itemTitle}{s.qty > 1 ? ` × ${s.qty}` : ''}</button>
                    <MetaLine sale={s} />
                </span>
            </span>
        </td>
        <td className="px-2 py-2.5">
            <span className="block truncate">{s.buyerName}</span>
            {s.buyerPhone && <span className="block truncate text-[12px] text-[var(--neu-text-dim)]">{s.buyerPhone}</span>}
        </td>
        <td className="px-2 py-2.5">
            <span className="block whitespace-nowrap">{s.paymentMode}</span>
            {s.referenceNo && <span className="block truncate text-[12px] text-[var(--neu-text-dim)]">{s.referenceNo}</span>}
        </td>
        <td className="pl-2 pr-2 py-2.5 text-right font-semibold tabular-nums text-[var(--neu-gold)] whitespace-nowrap">{rupees(s.amount)}</td>
        <td className="pr-3 py-2.5 text-right">{onEdit && !s.invoiceId && <EditButton sale={s} onEdit={onEdit} />}</td>
    </tr>
);

/** The sales shown, a group per day: cards on a phone, a table elsewhere. Opening one shows it; editing needs "Record". */
export const SalesList: React.FC<{ sales: CombinedSale[]; phone: boolean; today: string; onOpen: (s: CombinedSale) => void; onEdit?: (s: CombinedSale) => void }> = ({ sales, phone, today, onOpen, onEdit }) => {
    if (!sales.length) return null;
    const groups = groupByDay(sales);
    if (phone) {
        return (
            <div className="space-y-4">
                {groups.map(g => (
                    <section key={g.date} aria-label={groupLabel(g.date, today)}>
                        <h3 className="mb-1.5 px-1 flex items-baseline justify-between gap-3 text-[12px] font-semibold text-[var(--neu-text-dim)]"><DayHeading group={g} today={today} /></h3>
                        <ul className="neu-card overflow-hidden divide-y divide-[var(--neu-line)]">
                            {g.sales.map(s => <PhoneRow key={s.id} sale={s} onOpen={onOpen} onEdit={onEdit} />)}
                        </ul>
                    </section>
                ))}
            </div>
        );
    }
    return (
        <div className="neu-card overflow-hidden">
            <table className="w-full table-fixed text-[13px] text-[var(--neu-text)]">
                <colgroup>
                    <col />
                    <col className="w-[24%]" />
                    <col className="w-[18%]" />
                    <col className="w-[8.5rem]" />
                    <col className="w-12" />
                </colgroup>
                <thead>
                    <tr className="text-left text-[11px] uppercase tracking-widest text-[var(--neu-text-dim)]">
                        <th scope="col" className="pl-4 pr-2 py-3 font-semibold">Item</th>
                        <th scope="col" className="px-2 py-3 font-semibold">Buyer</th>
                        <th scope="col" className="px-2 py-3 font-semibold">Payment</th>
                        <th scope="col" className="pl-2 pr-2 py-3 font-semibold text-right">Amount</th>
                        <th scope="col" className="pr-3 py-3"><span className="sr-only">Edit</span></th>
                    </tr>
                </thead>
                {groups.map(g => (
                    <tbody key={g.date}>
                        <tr className="border-t border-[var(--neu-line)] bg-black/[0.025] dark:bg-white/[0.035]">
                            <th scope="rowgroup" colSpan={5} className="px-4 py-2 text-left text-[12px] font-semibold text-[var(--neu-text-dim)]">
                                <span className="flex items-baseline justify-between gap-3"><DayHeading group={g} today={today} /></span>
                            </th>
                        </tr>
                        {g.sales.map(s => <TableRow key={s.id} sale={s} onOpen={onOpen} onEdit={onEdit} />)}
                    </tbody>
                ))}
            </table>
        </div>
    );
};

const MODE_COLOR: Record<PaymentMode, string> = {
    Cash: 'bg-green-500',
    UPI: 'bg-violet-500',
    Card: 'bg-sky-500',
    'Bank transfer': 'bg-amber-500',
    Cheque: 'bg-rose-400',
    Other: 'bg-slate-400',
};

/** How the takings split across payment modes: one bar of colours and a key, largest first. */
const ModeSplit: React.FC<{ summary: SalesSummary }> = ({ summary }) => {
    const rows = (Object.entries(summary.byMode) as [PaymentMode, { count: number; amount: number }][])
        .filter(([, m]) => m.count > 0)
        .sort((a, b) => b[1].amount - a[1].amount);
    const total = summary.totalAmount;
    return (
        <div className="min-w-0 col-span-2 sm:col-span-3 lg:col-span-1">
            <span className="flex items-center h-4 text-[11px] font-semibold uppercase tracking-widest text-gray-700 dark:text-gray-300">By payment mode</span>
            {rows.length === 0 ? <p className="mt-1.5 text-[12px] text-[var(--neu-text-dim)]">No sales match.</p> : (
                <>
                    <span className="mt-2 flex h-2 gap-0.5 rounded-full overflow-hidden neu-inset" aria-hidden="true">
                        {rows.map(([mode, m]) => (
                            <span key={mode} className={`${MODE_COLOR[mode]} h-full`} style={{ width: `${total > 0 ? Math.max((m.amount / total) * 100, 1.5) : 100 / rows.length}%` }} />
                        ))}
                    </span>
                    <ul className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-x-5 gap-y-1 text-[12px]" aria-label="By payment mode">
                        {rows.map(([mode, m]) => (
                            <li key={mode} className="flex items-center gap-2 min-w-0">
                                <i className={`w-2 h-2 rounded-full shrink-0 ${MODE_COLOR[mode]}`} aria-hidden="true" />
                                <span className="min-w-0 flex-1 truncate text-[var(--neu-text)]">{mode} <span className="text-[var(--neu-text-dim)]">· {m.count}</span></span>
                                <span className="shrink-0 tabular-nums text-[var(--neu-text)]">{rupees(m.amount)}</span>
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </div>
    );
};

/** When filters narrow the figures, says so, with the whole range's total beside. */
function filterNote(activeTag: string | null, all: SalesSummary, shown: SalesSummary): string {
    const which = activeTag === null ? '' : ` tagged “${activeTag || 'Untagged'}”`;
    const rest = all.count === shown.count ? '' : ` All sales in these dates: ${itemsText(all.count)} · ${rupees(all.totalAmount)}.`;
    return `Figures are for the sales shown${which}.${rest}`;
}

/** Per sale, however many items each had. */
function averageText(s: SalesSummary): string {
    const sales = Object.values(s.byMode).reduce((n, m) => n + m.count, 0);
    return sales ? rupees(Math.round(s.totalAmount / sales)) : '—';
}

/** The headline figures: three side by side, or on a phone the takings with the rest under them. */
function salesStats(summary: SalesSummary, phone: boolean): Stat[] {
    const received: Stat = { label: 'Received', Icon: IndianRupee, value: <CountUp value={summary.totalAmount} format={rupees} />, className: 'col-span-2 sm:col-span-1' };
    if (phone) return [{ ...received, sub: summary.count ? `${itemsText(summary.count)} · average ${averageText(summary)}` : itemsText(0) }];
    return [
        received,
        { label: 'Items sold', Icon: HandCoins, value: <CountUp value={summary.count} /> },
        { label: 'Average sale', Icon: TrendingUp, value: averageText(summary) },
    ];
}

/** Received, items sold, the average sale and the split by payment mode, for the sales shown. */
export const SalesFigures: React.FC<{ summary: SalesSummary; all: SalesSummary; filtered: boolean; activeTag: string | null; phone: boolean }> = ({ summary, all, filtered, activeTag, phone }) => (
    <StatStrip
        label="Figures"
        cols="grid-cols-2 sm:grid-cols-3 lg:grid-cols-[repeat(3,minmax(0,0.75fr))_minmax(0,1.5fr)]"
        stats={salesStats(summary, phone)}
        footer={filtered ? filterNote(activeTag, all, summary) : undefined}
    >
        <ModeSplit summary={summary} />
    </StatStrip>
);

/** One button per tag among the sales shown, with its count and takings, to see only that tag's. */
export const TagFilterBar: React.FC<{ byTag: TagTotal[]; allCount: number; activeTag: string | null; onAll: () => void; onPick: (tag: string) => void }> = ({ byTag, allCount, activeTag, onAll, onPick }) => (
    <fieldset className="flex items-center gap-2 overflow-x-auto no-scrollbar -mx-1 px-1 py-1 md:flex-wrap md:overflow-visible" aria-label="Filter by tag">
        <Pill active={activeTag === null} onClick={onAll} className="shrink-0">All sales <span className="opacity-70 tabular-nums">{allCount}</span></Pill>
        {byTag.map(r => (
            <Pill key={r.tag || '(untagged)'} active={activeTag !== null && sameTag(activeTag, r.tag)} onClick={() => onPick(r.tag)} className="shrink-0">
                {r.tag ? <Tag size={12} aria-hidden="true" /> : null}{r.tag || 'Untagged'}
                <span className="opacity-70 tabular-nums">{r.count} · {rupees(r.amount)}</span>
            </Pill>
        ))}
        {activeTag !== null && !byTag.some(r => sameTag(r.tag, activeTag)) && (
            <Pill active onClick={onAll} className="shrink-0">{activeTag || 'Untagged'} <span className="opacity-70">0</span></Pill>
        )}
    </fieldset>
);

const DetailRow: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
    <div className="flex justify-between gap-4 py-2 border-t border-[var(--neu-line)] first:border-t-0">
        <dt className="text-[var(--neu-text-dim)] shrink-0">{label}</dt>
        <dd className="text-right text-[var(--neu-text)] min-w-0 break-words">{children}</dd>
    </div>
);

/** The items of a sale with several, each with its own amount and Edit. */
const SaleItems: React.FC<{ items: Sale[]; onEdit?: (s: Sale) => void }> = ({ items, onEdit }) => (
    <ul className="mt-4 neu-card overflow-hidden divide-y divide-[var(--neu-line)]" aria-label="Items">
        {items.map(i => (
            <li key={i.id} className="flex items-center gap-3 p-2.5">
                <ItemThumb sale={i} size="w-10 h-10" />
                <span className="min-w-0 flex-1">
                    <span className="block text-[14px] text-[var(--neu-text)] break-words">{i.itemTitle}{i.qty > 1 ? ` × ${i.qty}` : ''}</span>
                    <ItemNote sale={i} />
                </span>
                <span className="shrink-0 text-[14px] tabular-nums text-[var(--neu-text)]">{rupees(i.amount)}</span>
                {onEdit && !i.invoiceId && (
                    <button type="button" onClick={() => onEdit(i)} aria-label={`Edit ${i.itemTitle}`} title="Edit" className="neu-icon-btn-sm active-scale shrink-0"><Pencil size={14} /></button>
                )}
            </li>
        ))}
    </ul>
);

/** One sale in a popup: its photos large, and everything recorded about it. */
export const SaleDetails: React.FC<{ sale: CombinedSale; today: string; onClose: () => void; onEdit?: (s: Sale) => void }> = ({ sale: s, today, onClose, onEdit }) => {
    useBackClose(true, onClose);
    const several = s.items.length > 1;
    const photos = [...new Set([s.imageUrl, ...s.photoUrls].filter((u): u is string => !!u))];
    const [shown, setShown] = useState(0);
    useEffect(() => {
        const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        globalThis.addEventListener('keydown', esc);
        return () => globalThis.removeEventListener('keydown', esc);
    }, [onClose]);
    return createPortal(
        <div className="fixed inset-0 z-[90] flex items-end lg:items-center justify-center">
            <button type="button" className="fixed inset-0 neu-scrim border-none p-0 cursor-default" onClick={onClose} aria-label="Close" />
            <div role="dialog" aria-modal="true" aria-label={s.itemTitle}
                className="relative z-10 w-full lg:w-[min(40rem,92vw)] max-h-[92dvh] overflow-y-auto neu-modal rounded-t-3xl lg:rounded-3xl sheet-in pb-[var(--safe-bottom-ui,0px)]">
                <div className="relative tile-backdrop aspect-[4/3] max-h-[55dvh] w-full flex items-center justify-center text-[var(--neu-text-dim)]">
                    {photos.length
                        ? <img src={photos[shown]} alt={s.itemTitle} decoding="async" className="w-full h-full object-contain" />
                        : <ItemThumb sale={s} size="w-20 h-20" />}
                    <button type="button" onClick={onClose} aria-label="Close" className="absolute top-3 right-3 neu-icon-btn active-scale"><X size={18} /></button>
                </div>
                {photos.length > 1 && (
                    <div className="flex gap-2 px-4 pt-3 overflow-x-auto">
                        {photos.map((u, i) => (
                            <button key={u} type="button" onClick={() => setShown(i)} aria-label={`Photo ${i + 1}`} aria-pressed={i === shown}
                                className={`shrink-0 w-14 h-14 rounded-xl overflow-hidden neu-inset ${i === shown ? 'ring-2 ring-[var(--neu-gold)]' : 'opacity-70'}`}>
                                <img src={getThumbUrl(u)} alt="" className="w-full h-full object-contain" />
                            </button>
                        ))}
                    </div>
                )}
                <div className="p-4 sm:p-5">
                    <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                            <h2 className="text-lg font-serif text-[var(--neu-text)] break-words">{several ? itemsText(s.items.length) : s.itemTitle}{s.qty > 1 ? ` × ${s.qty}` : ''}</h2>
                            {!several && <ItemNote sale={s} />}
                            <TagChips tags={s.tags} />
                        </div>
                        <span className="shrink-0 text-xl font-semibold tabular-nums text-[var(--neu-gold)]">{rupees(s.amount)}</span>
                    </div>
                    {several && <SaleItems items={s.items} onEdit={onEdit} />}
                    <dl className="mt-4 text-[13px]">
                        <DetailRow label="Sale">{s.saleNumber}</DetailRow>
                        <DetailRow label="Date">{groupLabel(s.saleDate, today)}</DetailRow>
                        <DetailRow label="Buyer">{s.buyerName || '—'}</DetailRow>
                        {s.buyerPhone && <DetailRow label="Phone"><a href={`tel:${s.buyerPhone}`} className="underline">{s.buyerPhone}</a></DetailRow>}
                        {!several && <DetailRow label="Price">{rupees(s.itemPrice)}{s.qty > 1 ? ` × ${s.qty}` : ''}</DetailRow>}
                        <DetailRow label="Payment">{s.paymentMode}</DetailRow>
                        {s.referenceNo && <DetailRow label="Reference">{s.referenceNo}</DetailRow>}
                        {s.notes && <DetailRow label="Notes"><span className="whitespace-pre-wrap">{s.notes}</span></DetailRow>}
                        {s.createdByName && <DetailRow label="Recorded by">{s.createdByName}</DetailRow>}
                    </dl>
                    {s.invoiceId && <p className="mt-4 text-[13px] text-[var(--neu-text-dim)]">Recorded from tax invoice {s.referenceNo}. To change it, edit or cancel the invoice in Billing.</p>}
                    {onEdit && !several && !s.invoiceId && (
                        <Button variant="primary" onClick={() => onEdit(s)} icon={<Pencil size={14} />} className="mt-4 w-full justify-center">Edit sale</Button>
                    )}
                </div>
            </div>
        </div>,
        document.body,
    );
};
