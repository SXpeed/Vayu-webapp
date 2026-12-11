import React, { useEffect, useState } from 'react';
import { apiCall } from '../../services/apiClient';
import { rupees } from '../../components/SalesSummary';

interface Month { month: string; count: number; amount: number }

const monthName = (m: string, style: 'short' | 'long') =>
    new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', style === 'short' ? { month: 'short' } : { month: 'long', year: 'numeric' });

/**
 * The last 12 months of sales as thin bars: one series, so no legend (the title
 * names it). Tap or hover a bar for its month; a table carries the same for
 * screen readers. Hidden while there is nothing to compare.
 */
export const SalesTrend: React.FC<{ hidden?: boolean; refreshKey?: unknown }> = ({ hidden, refreshKey }) => {
    const [months, setMonths] = useState<Month[] | null>(null);
    const [picked, setPicked] = useState<number | null>(null);
    useEffect(() => {
        let live = true;
        apiCall<Month[]>('/sales/monthly').then(m => { if (live) setMonths(m); }, () => { if (live) setMonths(null); });
        return () => { live = false; };
    }, [refreshKey]);
    if (!months || months.filter(m => m.amount > 0).length < 2) return null;

    const max = Math.max(...months.map(m => m.amount));
    const shown = picked ?? months.length - 1;
    const W = 12 * 28;
    const H = 96;
    return (
        <section className="neu-card p-4 lg:p-5" aria-labelledby="sales-trend-title">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 mb-3">
                <h2 id="sales-trend-title" className="text-[12px] font-semibold uppercase tracking-wider text-[var(--neu-text-dim)]">Last 12 months</h2>
                {/* The picked month (this month until one is tapped): the bar's figures in text, never colour alone. */}
                <p className="text-[13px] text-[var(--neu-text)] tabular-nums" aria-live="polite">
                    {monthName(months[shown].month, 'long')} · <span className="font-semibold">{hidden ? '••••' : rupees(months[shown].amount)}</span> · {months[shown].count} sale{months[shown].count === 1 ? '' : 's'}
                </p>
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full h-24 block" role="img" aria-label="Sales per month, last 12 months" onMouseLeave={() => setPicked(null)}>
                <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} stroke="var(--neu-line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                {months.map((m, i) => {
                    const h = max ? Math.max(m.amount ? 3 : 0, (m.amount / max) * (H - 4)) : 0;
                    return (
                        <g key={m.month} onMouseEnter={() => setPicked(i)} onClick={() => setPicked(i)} className="cursor-pointer">
                            {/* Hit area: the whole column, wider and taller than the bar. */}
                            <rect x={i * 28} y="0" width="28" height={H} fill="transparent" />
                            {h > 0 && <rect x={i * 28 + 7} y={H - h} width="14" height={h} rx="2" fill="var(--neu-gold)" opacity={i === shown ? 1 : 0.55} />}
                        </g>
                    );
                })}
            </svg>
            <div aria-hidden="true" className="grid grid-cols-12 mt-1 text-[11px] text-center text-[var(--neu-text-dim)]">
                {months.map(m => <span key={m.month}>{monthName(m.month, 'short').slice(0, 3)}</span>)}
            </div>
            <table className="sr-only">
                <caption>Sales per month</caption>
                <thead><tr><th>Month</th><th>Sales</th><th>Amount</th></tr></thead>
                <tbody>{months.map(m => <tr key={m.month}><td>{monthName(m.month, 'long')}</td><td>{m.count}</td><td>{hidden ? 'hidden' : rupees(m.amount)}</td></tr>)}</tbody>
            </table>
        </section>
    );
};
