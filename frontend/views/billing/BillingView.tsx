// Billing: Proforma · Tax Invoice · Challan · Notes · Reports, with the store
// switcher, the setup (⚙) button and New (+) in the header of every tab.

import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { AlertTriangle, BarChart3, ChevronRight, FileMinus, FilePlus, FileText, Plus, Receipt, Settings, Store, Truck } from '../../components/icons';
import { PageRoot, PageHeader, PageBody, PrimaryIconButton, GhostIconButton, EmptyState, Pill, Button } from '../../components/ui';
import { SearchBar } from '../../components/SearchBar';
import { BillingProvider, useBilling, type BillingHandlers } from './billingContext';
import type { Artwork, Contact } from '../../types';
import {
    balanceOf, displayStatus, docTotals, kindLabel, newDoc, setupProblems, storeOf,
    type BillingDoc, type DocKind,
} from '../../invoicing';
import { rupeesText } from '../../gstRules';
import { PERIODS, periodRange, type Period } from '../../invoicingReports';
import { StatusBadge, shortDate } from './parts';
import { artworkLine, DocEditor } from './DocEditor';
import { DocDetail } from './DocDetail';
import { SettingsSheet, type SettingsSection } from './SettingsSheet';
import { ReportsView } from './ReportsView';
import { handoff } from '../../services/handoff';

export type Tab = 'proforma' | 'tax' | 'challan' | 'notes' | 'reports';
const TAB_KEY = 'vayu.billing.tab';

const readTab = (): Tab => {
    try {
        const t = localStorage.getItem(TAB_KEY);
        return t === 'tax' || t === 'challan' || t === 'notes' || t === 'reports' ? t : 'proforma';
    } catch { return 'proforma'; }
};

const STATUS_FILTERS: Record<Exclude<Tab, 'reports'>, string[]> = {
    proforma: ['Draft', 'Sent', 'Accepted', 'Expired', 'Converted', 'Rejected'],
    tax: ['Draft', 'Unpaid', 'Partly paid', 'Paid', 'Overdue', 'Cancelled'],
    challan: ['Draft', 'Issued', 'Delivered', 'Part returned', 'Returned', 'Invoiced', 'Cancelled'],
    notes: ['Draft', 'Issued', 'Cancelled'],
};

const TAB_LABEL: Record<Tab, string> = { proforma: 'Proforma', tax: 'Tax Invoice', challan: 'Challan', notes: 'Credit / Debit', reports: 'Reports' };
const TAB_KINDS: Record<Tab, DocKind[]> = { proforma: ['proforma'], tax: ['tax'], challan: ['challan'], notes: ['credit', 'debit'], reports: [] };
const DRAFT_LABEL: Partial<Record<DocKind, string>> = { credit: 'Credit note draft', debit: 'Debit note draft' };

/** Each kind's colour and icon, used on the summary and on every row. */
const KIND_LOOK: Record<DocKind, { tint: string; Icon: React.ElementType }> = {
    proforma: { tint: 'home-tint-blue', Icon: FileText },
    tax: { tint: 'home-tint-gold', Icon: Receipt },
    challan: { tint: 'home-tint-teal', Icon: Truck },
    credit: { tint: 'home-tint-rose', Icon: FileMinus },
    debit: { tint: 'home-tint-violet', Icon: FilePlus },
};
const TAB_LOOK: Record<Tab, { tint: string; Icon: React.ElementType }> = { ...KIND_LOOK, notes: KIND_LOOK.credit, reports: { tint: 'home-tint-violet', Icon: BarChart3 } };

/** "December 2026": the month a document's date falls in. */
const monthOf = (ms: number) => new Date(ms).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

/** What each tab is for, on an empty list. */
const TAB_PURPOSE: Record<Exclude<Tab, 'reports'>, string> = {
    proforma: 'A proforma is a price quote: send it before the sale. When the customer agrees, convert it into a tax invoice.',
    tax: 'A tax invoice is the bill for a sale. Issuing it gives it the next number and locks it.',
    challan: 'A challan goes with pieces that leave the gallery without being sold yet: on approval, for an exhibition, or for framing.',
    notes: 'Credit and debit notes correct an issued tax invoice (a return, a discount after the sale). Open the invoice and choose Credit note or Debit note.',
};

/** `onCollectPayment` opens Payments to make a link against a document; `sell` starts a tax invoice for that piece. */
export function BillingView({ onCollectPayment, sell, onSellStarted }: { readonly onCollectPayment?: () => void; readonly sell?: Artwork | null; readonly onSellStarted?: () => void }) {
    const b = useBilling();
    const { settings: s, docs } = b;
    const [tab, setTab] = useState<Tab>(readTab);
    const [storeSel, setStoreSel] = useState<string>('all');
    const [query, setQuery] = useState('');
    const [status, setStatus] = useState('');
    const [period, setPeriod] = useState<Period>('all');
    const [editing, setEditing] = useState<BillingDoc | null>(null);
    const [openId, setOpenId] = useState<string | null>(() => { const id = handoff.docId ?? null; handoff.docId = undefined; return id; });
    const [setup, setSetup] = useState<SettingsSection | null>(null);
    const now = Date.now();

    // The setup holds the bank account invoices ask customers to pay into: admins only.
    const openSetup = (section: SettingsSection) => {
        if (b.isAdmin) setSetup(section);
        else toast('Ask a workspace admin to finish the billing setup.');
    };

    const chooseTab = (t: Tab) => {
        setTab(t);
        setStatus('');
        try { localStorage.setItem(TAB_KEY, t); } catch { /* private mode */ }
    };

    const multiStore = s.stores.length > 1;
    // A store picked earlier that no longer exists falls back to all stores.
    const storeId = storeSel !== 'all' && storeOf(s, storeSel) ? storeSel : 'all';
    const newDocStore = storeId === 'all' ? s.stores[0]?.id ?? '' : storeId;
    const problems = setupProblems(s);
    const range = periodRange(period, now);

    const tabLabel = (t: Tab) => (t === 'tax' ? kindLabel('tax', s.registration) : TAB_LABEL[t]);
    const kindsOf = (t: Tab): DocKind[] => TAB_KINDS[t];
    const storeName = storeId === 'all' ? 'All stores' : storeOf(s, storeId)?.name;

    /** The status shown and filtered on: tax invoices show payment state (and Overdue) once issued. */
    const listStatus = (d: BillingDoc): string => {
        if (d.kind === 'tax' && d.status === 'Issued') {
            const bal = balanceOf(d, docs, s);
            if (bal.state !== 'Paid' && d.dueDate && d.dueDate < now) return 'Overdue';
            return bal.state;
        }
        return displayStatus(d, now);
    };

    const list = useMemo(() => {
        const q = query.trim().toLowerCase();
        return docs
            .filter(d => kindsOf(tab).includes(d.kind))
            .filter(d => storeId === 'all' || d.storeId === storeId)
            .filter(d => d.date >= range[0] && d.date < range[1])
            .filter(d => !status || listStatus(d) === status)
            .filter(d => !q || [d.number, d.party.name, d.party.phone, d.party.gstin, d.party.email].some(v => v.toLowerCase().includes(q)))
            .sort((a, z) => z.date - a.date || z.createdAt - a.createdAt);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [docs, tab, storeId, range[0], range[1], status, query, s]);

    const cards = useMemo(() => summaryCards(tab, list, docs, s, now), [tab, list, docs, s, now]);
    // The list by month, newest first (the list is already sorted by date).
    const months = useMemo(() => {
        const out: { label: string; docs: BillingDoc[]; total: number }[] = [];
        for (const d of list) {
            const label = monthOf(d.date);
            if (out.at(-1)?.label !== label) out.push({ label, docs: [], total: 0 });
            const m = out.at(-1)!;
            m.docs.push(d);
            m.total += docTotals(d, s).total;
        }
        return out;
    }, [list, s]);

    // "Sell this piece" from an artwork: a tax invoice draft with that piece on it.
    useEffect(() => {
        if (!sell || !b.canEdit) return;
        onSellStarted?.();
        chooseTab('tax');
        setEditing({ ...newDoc('tax', s, newDocStore, Date.now()), lines: [artworkLine(sell, s)] });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sell]);

    const startNew = () => setEditing(newDoc(tab === 'notes' || tab === 'reports' ? 'proforma' : tab, s, newDocStore, Date.now()));
    const open = openId ? docs.find(d => d.id === openId) ?? null : null;

    return (
        <PageRoot width="wide">
            <PageHeader
                title="Billing"
                subtitle={multiStore ? storeName : s.tradeName || s.legalName || undefined}
                actions={<>
                    {multiStore && (
                        <label className="relative flex items-center">
                            <span className="sr-only">Store</span>
                            <Store size={14} className="absolute left-2.5 text-gray-500 pointer-events-none" />
                            <select value={storeId} onChange={e => setStoreSel(e.target.value)} className="neu-field !py-1.5 !pl-7 !pr-7 max-w-[9.5rem] text-xs">
                                <option value="all">All stores</option>
                                {s.stores.map(st => <option key={st.id} value={st.id}>{st.name}</option>)}
                            </select>
                        </label>
                    )}
                    {b.isAdmin && <GhostIconButton label="Billing setup" icon={<Settings size={16} className="text-brand-900 dark:text-gold-400" />} onClick={() => openSetup(problems[0]?.[0] as SettingsSection ?? 'business')} />}
                    {b.canEdit && tab !== 'reports' && tab !== 'notes' && (
                        <PrimaryIconButton label={`New ${tabLabel(tab).toLowerCase()}`} icon={<Plus size={16} />} onClick={startNew} />
                    )}
                </>}
            >
                <fieldset className="flex gap-2 overflow-x-auto no-scrollbar neu-scroll-x-fade -mx-1 px-1 py-0.5 border-0 min-w-0">
                    <legend className="sr-only">Billing documents</legend>
                    {(['proforma', 'tax', 'challan', 'notes', 'reports'] as Tab[]).map(t => (
                        <Pill key={t} active={tab === t} onClick={() => chooseTab(t)} className="shrink-0">{tabLabel(t)}</Pill>
                    ))}
                </fieldset>
                {tab !== 'reports' && (
                    <div className="flex flex-wrap gap-2 items-center">
                        <div className="w-full sm:w-auto sm:flex-1"><SearchBar value={query} onChange={setQuery} placeholder="Search bills…" /></div>
                        <select aria-label="Period" value={period} onChange={e => setPeriod(e.target.value as Period)} className="neu-field !py-1.5 !w-auto !text-xs">
                            {PERIODS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                        </select>
                        <select aria-label="Status" value={status} onChange={e => setStatus(e.target.value)} className="neu-field !py-1.5 !w-auto !text-xs">
                            <option value="">Any status</option>
                            {STATUS_FILTERS[tab].map(st => <option key={st} value={st}>{st}</option>)}
                        </select>
                    </div>
                )}
            </PageHeader>

            <PageBody space="md">
                {problems.length > 0 && (
                    <div className="neu-card px-4 py-3 flex items-center gap-3">
                        <AlertTriangle size={16} className="text-gold-600 dark:text-gold-400 shrink-0" />
                        <p className="flex-1 min-w-0 text-[13px] text-gray-800 dark:text-gray-200">Finish setup to issue tax invoices and challans. Proformas work already.</p>
                        {b.isAdmin && <Button variant="primary" onClick={() => openSetup(problems[0][0] as SettingsSection)} className="shrink-0 !py-1.5 !px-3 text-xs">Set up</Button>}
                    </div>
                )}

                {tab === 'reports' ? (
                    <ReportsView docs={storeId === 'all' ? docs : docs.filter(d => d.storeId === storeId)} onOpen={setOpenId} />
                ) : (
                    <>
                        {/* Totals only mean something once there are bills to add up. */}
                        {list.length > 0 && (() => {
                            const { tint, Icon } = TAB_LOOK[tab];
                            const [lead, ...rest] = cards;
                            return (
                                <div className="neu-card p-3.5 lg:p-4 flex flex-wrap items-center gap-x-6 gap-y-3">
                                    <div className="flex items-center gap-3 min-w-0 flex-1 basis-full sm:basis-auto">
                                        <span className={`w-11 h-11 rounded-2xl ${tint} flex items-center justify-center shrink-0`} aria-hidden><Icon size={20} /></span>
                                        <div className="min-w-0">
                                            <p className="text-[12px] text-[var(--neu-text-dim)]">{lead.label}</p>
                                            <p className="text-xl font-semibold text-[var(--neu-text)] truncate tabular-nums">{lead.value}</p>
                                        </div>
                                    </div>
                                    {rest.map(c => (
                                        <div key={c.label} className="min-w-0">
                                            <p className="text-[12px] text-[var(--neu-text-dim)]">{c.label}</p>
                                            <p className="text-[15px] font-medium text-[var(--neu-text)] truncate tabular-nums">{c.value}</p>
                                        </div>
                                    ))}
                                </div>
                            );
                        })()}

                        {months.map(m => (
                            <section key={m.label} className="animate-fade-in-up">
                                <div className="flex items-baseline justify-between gap-3 px-1 mb-1.5">
                                    <h3 className="text-[13px] font-semibold text-[var(--neu-text)]">{m.label}</h3>
                                    <span className="text-[12px] text-[var(--neu-text-dim)] tabular-nums">{m.docs.length} · {rupeesText(m.total)}</span>
                                </div>
                                <ul className="neu-card px-1.5 py-1 divide-y divide-[var(--neu-line)]">
                                    {m.docs.map(d => {
                                        const { tint, Icon } = KIND_LOOK[d.kind];
                                        const total = docTotals(d, s).total;
                                        const st = listStatus(d);
                                        const bal = d.kind === 'tax' && d.status === 'Issued' ? balanceOf(d, docs, s) : null;
                                        return (
                                            <li key={d.id}>
                                                <button type="button" onClick={() => setOpenId(d.id)}
                                                    className="w-full text-left flex items-center gap-3 px-2 py-2.5 rounded-xl active-scale">
                                                    <span className={`w-9 h-9 rounded-xl ${tint} flex items-center justify-center shrink-0`} aria-hidden><Icon size={16} /></span>
                                                    <span className="flex-1 min-w-0">
                                                        <span className="block font-medium text-[14px] text-[var(--neu-text)] truncate">{d.party.name || 'No customer yet'}</span>
                                                        <span className="block text-[12px] text-[var(--neu-text-dim)] truncate">
                                                            {d.number || DRAFT_LABEL[d.kind] || 'Draft'} · {shortDate(d.date)}
                                                            {multiStore && storeId === 'all' && storeOf(s, d.storeId) ? ` · ${storeOf(s, d.storeId)!.name}` : ''}
                                                        </span>
                                                    </span>
                                                    <span className="hidden md:block shrink-0"><StatusBadge text={st} /></span>
                                                    <span className="text-right shrink-0 min-w-[5.5rem]">
                                                        <span className="block font-semibold text-[14px] text-[var(--neu-text)] tabular-nums">{rupeesText(total)}</span>
                                                        {bal && bal.due > 0 && bal.paid > 0
                                                            ? <span className="block text-[11px] text-amber-700 dark:text-amber-400">Due {rupeesText(bal.due)}</span>
                                                            : <span className="md:hidden inline-block mt-0.5"><StatusBadge text={st} /></span>}
                                                    </span>
                                                    <ChevronRight size={16} className="hidden md:block text-[var(--neu-text-dim)] shrink-0" aria-hidden />
                                                </button>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </section>
                        ))}
                        {list.length === 0 && (
                            <EmptyState icon={<FileText size={20} />} title={`No ${tabLabel(tab).toLowerCase()} yet`}
                                message={status || query || period !== 'all' ? 'Nothing matches these filters. Try another status or period.' : TAB_PURPOSE[tab]}
                                action={b.canEdit && tab !== 'notes' && !status && !query && period === 'all' ? <Button variant="primary" icon={<Plus size={14} />} onClick={startNew}>New {tabLabel(tab).toLowerCase()}</Button> : undefined} />
                        )}
                    </>
                )}
            </PageBody>

            {/* Stays open under the editor: closing the editor with Back then needs no new Back step. */}
            {open && (
                <DocDetail doc={open} onClose={() => setOpenId(null)} onEdit={setEditing} onOpen={setOpenId} onSetup={openSetup} onCollectPayment={onCollectPayment} />
            )}
            {editing && (
                <DocEditor initial={editing} onClose={() => setEditing(null)} onSaved={d => { setEditing(null); setOpenId(d.id); chooseTab(d.kind === 'credit' || d.kind === 'debit' ? 'notes' : d.kind); }} onSetup={openSetup} />
            )}
            {setup && <SettingsSheet initialSection={setup} onClose={() => setSetup(null)} />}
        </PageRoot>
    );
}

function summaryCards(tab: Tab, list: BillingDoc[], all: BillingDoc[], s: ReturnType<typeof useBilling>['settings'], now: number): { label: string; value: string }[] {
    const sum = (docs: BillingDoc[]) => docs.reduce((t, d) => t + docTotals(d, s).total, 0);
    if (tab === 'proforma') {
        const open = list.filter(d => ['Draft', 'Sent', 'Accepted'].includes(displayStatus(d, now)));
        return [
            { label: 'Open quotes', value: rupeesText(sum(open)) },
            { label: 'Converted', value: String(list.filter(d => d.status === 'Converted').length) },
            { label: 'Proformas', value: String(list.length) },
        ];
    }
    if (tab === 'tax') {
        const live = list.filter(d => d.status === 'Issued');
        const bal = live.map(d => balanceOf(d, all, s));
        return [
            { label: 'Invoiced', value: rupeesText(sum(live)) },
            { label: 'GST', value: rupeesText(live.reduce((t, d) => t + docTotals(d, s).tax, 0)) },
            { label: 'Received', value: rupeesText(bal.reduce((t, x) => t + x.paid, 0)) },
            { label: 'Balance due', value: rupeesText(bal.reduce((t, x) => t + Math.max(0, x.due), 0)) },
        ];
    }
    if (tab === 'challan') {
        const out = list.filter(d => d.status === 'Issued' || d.status === 'Delivered');
        return [
            { label: 'Goods out', value: String(out.length) },
            { label: 'Overdue returns', value: String(out.filter(d => d.returnBy && d.returnBy < now).length) },
            { label: 'Value out', value: rupeesText(sum(out)) },
            { label: 'Challans', value: String(list.length) },
        ];
    }
    const issued = list.filter(d => d.status === 'Issued');
    return [
        { label: 'Credit notes', value: rupeesText(sum(issued.filter(d => d.kind === 'credit'))) },
        { label: 'Debit notes', value: rupeesText(sum(issued.filter(d => d.kind === 'debit'))) },
    ];
}

/** Billing with its data and actions: what App renders for the Billing screen. */
export function BillingScreen({ docs, artworks, contacts, handlers, onArtworkClick, onCollectPayment, sell, onSellStarted }: {
    readonly docs: BillingDoc[];
    readonly artworks: Artwork[];
    readonly contacts: readonly Contact[];
    readonly handlers: BillingHandlers;
    readonly onArtworkClick?: (artwork: Artwork) => void;
    readonly onCollectPayment?: () => void;
    readonly sell?: Artwork | null;
    readonly onSellStarted?: () => void;
}) {
    return (
        <BillingProvider docs={docs} artworks={artworks} contacts={contacts} handlers={handlers} onArtworkClick={onArtworkClick}>
            <BillingView onCollectPayment={onCollectPayment} sell={sell} onSellStarted={onSellStarted} />
        </BillingProvider>
    );
}
