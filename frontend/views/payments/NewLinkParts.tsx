import React from 'react';
import { FlaskConical, ShieldAlert } from '../../components/icons';
import { Field, Input, Select, ToggleRow } from '../../components/ui';
import { formatRupees } from '../../components/PaymentAttempts';
import { StatStrip } from '../../components/StatStrip';
import type { Invoice, PaymentAccountInfo, PaymentLink, PaymentSummary } from '../../types';
import { docTotals, linkProblem } from '../../invoicing';
import { useBillingSettings } from '../../services/invoiceService';

// Pieces of the "New payment link" form: which account and mode it uses, the
// invoice it can collect against, and an admin's override. The server
// decides every one of these (docs/PAYMENT_SECURITY.md); this only asks.

/** Typed rupees as whole paise: at most two decimals, else null. */
export function rupeesToPaise(text: string): number | null {
    const m = /^\s*(\d{1,11})(?:\.(\d{1,2}))?\s*$/.exec(text);
    if (!m) return null;
    return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}


/** Which account and mode links are made in; for a test account, the confirmation. */
export const AccountNotice: React.FC<{ info: PaymentAccountInfo | null; confirmTest: boolean; onConfirmTest: (v: boolean) => void }> = ({ info, confirmTest, onConfirmTest }) => {
    if (!info) return null;
    if (!info.ready) {
        return (
            <div role="alert" className="flex gap-2.5 rounded-2xl neu-inset p-3 text-[13px] text-red-700 dark:text-red-400">
                <ShieldAlert size={16} className="shrink-0 mt-0.5" aria-hidden="true" />
                <span>{info.error ?? 'Payment links can’t be made with this account right now.'}</span>
            </div>
        );
    }
    if (info.mode !== 'test') return null;
    return (
        <div className="rounded-2xl p-3 space-y-2 border border-amber-500/60 bg-amber-500/10 text-[13px] text-amber-900 dark:text-amber-200">
            <p className="flex gap-2.5 font-semibold">
                <FlaskConical size={16} className="shrink-0 mt-0.5" aria-hidden="true" />
                TEST mode: customers won’t be charged, and nothing reaches the bank.
            </p>
            <ToggleRow title="This is a test link" checked={confirmTest} onChange={() => onConfirmTest(!confirmTest)} />
        </div>
    );
};

/** Proformas and issued tax invoices a link can collect against (the server applies the same rule). */
export const InvoiceField: React.FC<{ invoices: Invoice[]; value: string; onChange: (id: string) => void }> = ({ invoices, value, onChange }) => {
    const settings = useBillingSettings();
    const open = invoices.filter(i => !linkProblem(i));
    if (open.length === 0) return null;
    return (
        <Field label="For invoice" htmlFor="pay-invoice" hint="The server works out what’s still to pay from the invoice.">
            <Select id="pay-invoice" value={value} onChange={e => onChange(e.target.value)}>
                <option value="">None: enter any amount</option>
                {open.map(i => (
                    <option key={i.id} value={i.id}>{`${i.number || 'Draft proforma'} · ${i.party.name} · ${formatRupees(docTotals(i, settings).total)}`}</option>
                ))}
            </Select>
        </Field>
    );
};

/**
 * An admin's override against an invoice: settling it for less (a discount),
 * or collecting more than is outstanding. Both need a reason, kept with the link.
 */
export const OverrideFields: React.FC<{
    isAdmin: boolean; settles: boolean; onSettles: (v: boolean) => void;
    reasonShown: boolean; reason: string; onReason: (v: string) => void;
}> = ({ isAdmin, settles, onSettles, reasonShown, reason, onReason }) => {
    if (!isAdmin) return null;
    return (
        <>
            <ToggleRow title="This amount settles the invoice (discount)" checked={settles} onChange={() => onSettles(!settles)} />
            {(settles || reasonShown) && (
                <Field label="Reason for the change *" htmlFor="pay-override" hint="Kept with the link and in the activity log.">
                    <Input id="pay-override" value={reason} maxLength={300} onChange={e => onReason(e.target.value)} placeholder="e.g. Agreed 10% for a returning client" />
                </Field>
            )}
        </>
    );
};

/** "1 test link", "3 test links". */
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * This month's money from live links: collected, refunded (processed only)
 * and net. Test links are never in these figures; a note says how many were
 * left out.
 */
/** Before the figures arrive it shows dashes at the same size, so the list below doesn't jump. */
export const SummaryStrip: React.FC<{ summary: PaymentSummary | null }> = ({ summary }) => {
    if (!summary) {
        return (
            <div className="mb-4">
                <StatStrip label="This month" cols="grid-cols-3" stats={[
                    { label: 'Collected', value: '—', sub: ' ' },
                    { label: 'Refunded', value: '—' },
                    { label: 'Net', value: '—' },
                ]} />
            </div>
        );
    }
    const { live, excluded } = summary;
    const left = [
        excluded.testLinks ? plural(excluded.testLinks, 'test link') : '',
        excluded.unknownMode ? plural(excluded.unknownMode, 'older link') + ' not yet confirmed live' : '',
    ].filter(Boolean).join(' and ');
    const pending = live.pendingRefundPaise ? `${formatRupees(live.pendingRefundPaise)} pending` : '';
    return (
        <div className="mb-4">
            <StatStrip
                label="This month"
                cols="grid-cols-3"
                stats={[
                    // The month is spelled out: links below paid in earlier months don't count here.
                    { label: 'Collected', value: formatRupees(live.collectedPaise), sub: `${live.paidCount} paid in ${new Date().toLocaleDateString('en-IN', { month: 'long' })}` },
                    { label: 'Refunded', value: formatRupees(live.refundedPaise), sub: pending },
                    { label: 'Net', value: formatRupees(live.netPaise) },
                ]}
                footer={left ? `Live payments only; ${left} left out.` : undefined}
            />
        </div>
    );
};

/** " · Refunded ₹500" on a link with refunds (processed), and what's still pending. */
export const RefundNote: React.FC<{ link: PaymentLink }> = ({ link }) => {
    if (!link.refundedPaise && !link.refundPendingPaise) return null;
    const parts = [
        link.refundedPaise ? `Refunded ${formatRupees(link.refundedPaise)}` : '',
        link.refundPendingPaise ? `refund of ${formatRupees(link.refundPendingPaise)} pending` : '',
    ].filter(Boolean).join(', ');
    return <span className="block text-amber-800 dark:text-amber-300">{parts}</span>;
};

/** "TEST" on a test-mode link, so it's never mistaken for real money. */
export const TestBadge: React.FC<{ mode?: 'test' | 'live' }> = ({ mode }) => (mode === 'test'
    ? <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/70 px-1.5 py-0.5 text-[12px] font-bold tracking-wider text-amber-800 dark:text-amber-300"><FlaskConical size={12} aria-hidden="true" />TEST</span>
    : null);
