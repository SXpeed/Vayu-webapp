// An Excel sheet Ask AI made: its first rows, and the file. The file is made on
// this device from rows read at that moment, so nothing is stored for it and a
// sheet in an old chat downloads with today's data.
import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { Download, Loader2, Table } from '../../components/icons';
import { Button } from '../../components/ui';
import { assistantService } from '../../services/assistantService';
import { saveBlob } from '../../services/saveFile';
import { writeXlsx } from '../../services/xlsx';
import type { SheetCard as Card } from '../../sheetRules';

const number = (n: number) => n.toLocaleString('en-IN');

export const SheetCard: React.FC<{ card: Card }> = ({ card }) => {
    const [busy, setBusy] = useState(false);
    const download = async () => {
        setBusy(true);
        try {
            const data = await assistantService.sheet(card.recipe);
            await saveBlob(await writeXlsx(data), `${card.title.replaceAll(/[\\/:*?"<>|]+/g, ' ').trim() || 'Sheet'}.xlsx`);
            if (data.cut) toast(`Only ${number(data.rows.length)} rows fit in one sheet. Ask for a shorter period to get the rest.`);
        } catch (e) {
            if ((e as Error).name !== 'AbortError') toast.error((e as Error).message || 'That didn’t work. Try again.');
        } finally { setBusy(false); }
    };
    const more = card.count - card.preview.length;
    return (
        <section aria-label={`Excel sheet: ${card.title}`} className="home-glass rounded-2xl p-3 space-y-2.5">
            <div className="flex items-center gap-3">
                <span className="w-10 h-10 shrink-0 rounded-[12px] inline-flex items-center justify-center home-tint-green" aria-hidden><Table size={22} /></span>
                <div className="flex-1 min-w-0">
                    <p className="text-[14px] font-semibold truncate">{card.title}</p>
                    <p className="text-[12px] text-[var(--neu-text-dim)]">Excel · {number(card.count)} {card.count === 1 ? 'row' : 'rows'} · {card.columns.length} {card.columns.length === 1 ? 'column' : 'columns'}</p>
                </div>
                <Button type="button" variant="primary" disabled={busy} onClick={() => { void download(); }} aria-label={`Download ${card.title} as Excel`}
                    icon={busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}>Download</Button>
            </div>
            <div className="overflow-x-auto">
                <table className="w-full text-[12px] border-collapse whitespace-nowrap">
                    <thead><tr>{card.columns.map((c, i) => <th key={i} scope="col" className="text-left font-semibold px-2 py-1 border-b border-black/10 dark:border-white/15">{c}</th>)}</tr></thead>
                    <tbody>{card.preview.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} className="px-2 py-1 border-b border-black/5 dark:border-white/10 max-w-52 truncate">{v}</td>)}</tr>)}</tbody>
                </table>
            </div>
            {more > 0 && <p className="text-[12px] text-[var(--neu-text-dim)]">and {number(more)} more in the file</p>}
        </section>
    );
};
