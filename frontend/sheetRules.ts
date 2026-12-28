// Ask AI's Excel sheets: what one is made from (a recipe, saved with its chat)
// and the table it becomes. Shared by the server (assistantSheets.ts) and the
// app (views/assistant/SheetCard.tsx, services/xlsx.ts).

export type Cell = string | number | null;
export type CellType = 'text' | 'number' | 'money' | 'date';
/** A date is YYYY-MM-DD text, money is in rupees. `total`: added up in a last row. */
export interface SheetColumn { name: string; type: CellType; total?: boolean }
export interface SheetData {
    title: string; columns: SheetColumn[]; rows: Cell[][];
    /** More rows match than one sheet holds. */
    cut?: boolean;
}

/** One of the app's own lists (source, with filters), or a table the AI worked out itself (columns and rows). */
export interface Recipe {
    title: string;
    source?: string; from?: string; to?: string; query?: string; status?: string; by?: string;
    columns?: string[]; rows?: string[][]; totals?: string[];
}

/** What the chat shows of a sheet. */
export interface SheetCard { title: string; count: number; columns: string[]; preview: string[][]; recipe: Recipe }

export const PREVIEW_ROWS = 4;
const MAX_COLUMNS = 40;
const MAX_ROWS = 1000;
const MAX_CELL = 1000;

const line = (v: unknown, max: number) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
const lines = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, MAX_COLUMNS).map(x => line(x, max)) : []);

/** A recipe from the AI or from a saved chat, with everything in it checked and cut to size. */
export function parseRecipe(raw: unknown): Recipe {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const out: Recipe = { title: line(r.title, 80) || 'Sheet' };
    for (const k of ['source', 'from', 'to', 'query', 'status', 'by'] as const) {
        const v = line(r[k], 100);
        if (v) out[k] = v;
    }
    const columns = lines(r.columns, 60);
    if (columns.some(Boolean)) out.columns = columns;
    if (out.source) return out;
    if (Array.isArray(r.rows)) {
        // Some models write a row as { column: value } instead of a list.
        out.rows = r.rows.slice(0, MAX_ROWS).map(row => (Array.isArray(row) ? lines(row, MAX_CELL) : columns.map(c => line((row as Record<string, unknown> | null)?.[c], MAX_CELL))));
    }
    const totals = lines(r.totals, 60).filter(Boolean);
    if (totals.length) out.totals = totals;
    return out;
}

/** "₹1,20,000.50" as a number; null when it isn't one. */
function amount(s: string): number | null {
    const n = s.replaceAll(/[₹,\s]/g, '');
    return /^-?\d{1,10}(\.\d+)?$/.test(n) ? Number(n) : null;
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

/** A column's kind, from its name and what is in it. Phone numbers and codes stay text, so nothing loses a leading zero. */
export function columnType(name: string, cells: readonly string[]): CellType {
    const filled = cells.filter(Boolean);
    if (!filled.length) return 'text';
    if (filled.every(isDate)) return 'date';
    if (filled.some(c => amount(c) === null || /^0\d/.test(c)) || /phone|mobile|whatsapp|code|gstin|\bid\b|\bno\.?$|number$/i.test(name)) return 'text';
    return /₹|rupee|\brs\b|amount|price/i.test(name) || filled.some(c => c.includes('₹')) ? 'money' : 'number';
}

const plain = (s: string) => s.toLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, '');

/** The table the AI worked out itself, with each column's kind found from what is in it. */
export function ownTable(r: Recipe): SheetData {
    const names = r.columns ?? [];
    const written = (r.rows ?? []).filter(row => row.some(Boolean));
    const totals = new Set((r.totals ?? []).map(plain));
    const columns = names.map((name, i): SheetColumn => {
        const type = columnType(name, written.map(row => row[i] ?? ''));
        return { name: name || `Column ${i + 1}`, type, ...((type === 'number' || type === 'money') && totals.has(plain(name)) ? { total: true } : {}) };
    });
    const cell = (v: string, type: CellType): Cell => (!v ? null : type === 'number' || type === 'money' ? amount(v) : v);
    return { title: r.title, columns, rows: written.map(row => columns.map((c, i) => cell(row[i] ?? '', c.type))) };
}

/** A sheet's card back from a saved chat, checked the same way. */
export function parseCard(raw: unknown): SheetCard {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    return {
        title: line(r.title, 80) || 'Sheet', count: Math.max(0, Math.trunc(Number(r.count)) || 0), columns: lines(r.columns, 60),
        preview: (Array.isArray(r.preview) ? r.preview.slice(0, PREVIEW_ROWS) : []).map(row => lines(row, 80)), recipe: parseRecipe(r.recipe),
    };
}

/** Only the columns asked for, in that order ("amount" finds "Amount (₹)"); all of them when none is found. */
export function pickColumns(d: SheetData, wanted: readonly string[] = []): SheetData {
    const find = (w: string) => {
        const p = plain(w);
        if (!p) return -1;
        const exact = d.columns.findIndex(c => plain(c.name) === p);
        return exact >= 0 ? exact : d.columns.findIndex(c => plain(c.name).includes(p) || p.includes(plain(c.name)));
    };
    const at = [...new Set(wanted.map(find))].filter(i => i >= 0);
    return at.length ? { ...d, columns: at.map(i => d.columns[i]), rows: d.rows.map(r => at.map(i => r[i])) } : d;
}

/** The column totals, by name. */
export const totalsOf = (d: SheetData): Record<string, number> => Object.fromEntries(d.columns.flatMap((c, i) =>
    (c.total ? [[c.name, Math.round(d.rows.reduce((sum, r) => sum + (Number(r[i]) || 0), 0) * 100) / 100]] : [])));

/** A cell as people read it: "₹1,20,000", "12 Nov 2026". */
export function shownCell(v: Cell, type: CellType): string {
    if (v === null || v === '') return '';
    if (type === 'money') return `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    if (type === 'date' && isDate(String(v))) return new Date(`${v}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    return String(v);
}

export const cardOf = (d: SheetData, recipe: Recipe): SheetCard => ({
    title: d.title, count: d.rows.length, columns: d.columns.map(c => c.name),
    preview: d.rows.slice(0, PREVIEW_ROWS).map(r => r.map((v, i) => shownCell(v, d.columns[i].type).slice(0, 80))), recipe,
});
