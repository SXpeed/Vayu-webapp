// What the assistant's lookups (assistant.ts) and its Excel sheets
// (assistantSheets.ts) share: where they read from, as whom, and how the
// AI's filters become queries.

import { readInventorySettings, storedStock } from './inventory';
import { statusOf, stockLabel } from './inventoryRules';
import type { SectionId } from './permissions';
import { contactLists, text } from './rows';

export type Args = Record<string, unknown>;
export type Row = Record<string, unknown>;

/** Runs one of the app's read requests as the person asking (worker.ts gives this). */
export type ReadAs = (path: string) => Promise<Response>;

/** Where lookups read from: the workspace's database and storage, its read requests as the person asking, and the sections their role can see. */
export interface Lookups { db: D1Database; kv: KVNamespace; files: R2Bucket; read: ReadAs; can: ReadonlySet<SectionId> }

/** Something to tell the person (or the AI) in these words, not a fault of ours. */
export class LookupError extends Error {}

const INDIA_MS = 19_800_000;
export const str = (v: unknown, max = 100) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const like = (v: unknown) => `%${str(v).replaceAll(/[%_]/g, '')}%`;
/** A stored time as its day and its clock time in India, where the galleries are (calendar events are saved at midnight there). */
export const day = (ms: unknown) => (Number(ms) ? new Date(Number(ms) + INDIA_MS).toISOString().slice(0, 10) : '');
export const clock = (ms: unknown) => (Number(ms) ? new Date(Number(ms) + INDIA_MS).toISOString().slice(11, 16) : '');
export const list = (v: unknown): unknown[] => {
    try {
        const p = JSON.parse(text(v) || '[]');
        return Array.isArray(p) ? p : [];
    } catch { return []; }
};
export const rows = async (db: D1Database, sql: string, ...binds: unknown[]) => (await db.prepare(sql).bind(...binds).all<Row>()).results ?? [];

export const isoDay = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(str(v, 10)) ? str(v, 10) : '');
/** A YYYY-MM-DD day in India as epoch ms (`end`: the start of the day after it); NaN when it isn't one. */
export const dayMs = (v: unknown, end = false) => Date.parse(`${isoDay(v)}T00:00:00+05:30`) + (end ? 86_400_000 : 0);

/** from and to as stored times: the start of the first day and the end of the last (in India); an end left out is open. */
export const range = (a: { from?: unknown; to?: unknown }): [number, number] => [dayMs(a.from) || 0, dayMs(a.to, true) || 8.64e15];

/** One of the app's own read requests that answers with a list, as the person asking. */
export async function readList(look: Pick<Lookups, 'read'>, path: string): Promise<Row[]> {
    const res = await look.read(path);
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(data)) throw new LookupError(text((data as Row | null)?.error) || `That lookup failed (${res.status}).`);
    return data as Row[];
}

/** The sales a from/to/query filter means, as SQL (on `s`) and its values. */
export function salesWhere(a: Args): [string, unknown[]] {
    const q = like(a.query);
    return [
        `s.deleted_at IS NULL AND s.sale_date >= ? AND s.sale_date <= ? AND (s.buyer_name LIKE ? OR s.item_title LIKE ? OR s.payment_mode LIKE ? OR s.created_by_name LIKE ?)`,
        [isoDay(a.from) || '0000-00-00', isoDay(a.to) || '9999-12-31', q, q, q, q],
    ];
}

/** Sales added up by month, day, artist, item, buyer, payment mode or staff member, the largest first (days and months in order). */
export const TOTALS_BY = {
    month: 'substr(s.sale_date, 1, 7)', day: 's.sale_date', artist: "COALESCE(NULLIF(a.artist, ''), 'Not in the inventory')", item: 's.item_title',
    buyer: "COALESCE(NULLIF(s.buyer_name, ''), 'No name')", payment: 's.payment_mode', staff: "COALESCE(NULLIF(s.created_by_name, ''), 'Unknown')",
} as const;
export type TotalsBy = keyof typeof TOTALS_BY;
export const totalsBy = (v: unknown): TotalsBy => (Object.hasOwn(TOTALS_BY, str(v)) ? str(v) as TotalsBy : 'month');

export function salesTotals(db: D1Database, a: Args, limit: number): Promise<Row[]> {
    const by = totalsBy(a.by);
    const [where, binds] = salesWhere(a);
    // Only the artist needs the inventory; a workspace that never opened it has no such table.
    const join = by === 'artist' ? ' LEFT JOIN artworks a ON a.id = s.artwork_id' : '';
    return rows(db, `SELECT ${TOTALS_BY[by]} AS name, COUNT(DISTINCT s.sale_number) AS sales, SUM(s.qty) AS pieces, SUM(s.amount) AS rupees FROM sales s${join}
        WHERE ${where} GROUP BY 1 ORDER BY ${by === 'month' || by === 'day' ? '1' : 'rupees DESC'} LIMIT ?`, ...binds, limit);
}

/** The artworks a query/status filter means, newest first, and how each one's status and places read. */
export async function artworkRows({ db, kv }: Pick<Lookups, 'db' | 'kv'>, a: Args, limit: number) {
    const q = like(a.query);
    // Locations by their names now (a rename shows at once): a piece matches when it holds stock at one whose name matches.
    const settings = await readInventorySettings(kv);
    const term = str(a.query).toLowerCase();
    const at = term ? settings.locations.filter(l => l.name.toLowerCase().includes(term)).map(l => `"${l.id}"`) : [];
    // A status people added ("On loan") is stored beside the built-in one it behaves like.
    const named = settings.statuses.find(s => s.name.toLowerCase() === str(a.status).toLowerCase());
    const column = named && named.id !== named.behaves ? 'status_label' : 'status';
    const wanted = named?.id ?? str(a.status);
    // * : a workspace that hasn't saved an artwork since stock locations came has no stock column yet.
    const found = await rows(db, `SELECT * FROM artworks
        WHERE (title LIKE ? OR artist LIKE ? OR custom_id LIKE ? OR medium LIKE ?${at.map(() => ' OR instr(stock, ?) > 0').join('')}) AND (? = '' OR ${column} = ? COLLATE NOCASE) ORDER BY created_at DESC LIMIT ?`,
        q, q, q, q, ...at, wanted, wanted, limit);
    return {
        found,
        status: (r: Row) => statusOf({ status: text(r.status), statusLabel: text(r.status_label) }, settings).name,
        place: (r: Row) => (r.stock == null ? text(r.location) : stockLabel(storedStock(r.stock), settings)),
    };
}

/** The contacts a query means: a name, phone, email, a word from the notes, or a tag. */
export async function contactRows(db: D1Database, a: Args, limit: number) {
    const q = like(a.query);
    const tags = await rows(db, 'SELECT id, name FROM contact_tags').catch((): Row[] => []); // none made yet
    const tagName = new Map(tags.map(x => [text(x.id), text(x.name)]));
    const term = str(a.query).toLowerCase();
    const tagged = term ? [...tagName].filter(([, name]) => name.toLowerCase().includes(term)).map(([id]) => `"${id}"`) : [];
    const found = await rows(db, `SELECT * FROM contacts WHERE name LIKE ? OR phone LIKE ? OR email LIKE ? OR phones LIKE ? OR emails LIKE ? OR notes LIKE ?${tagged.map(() => ' OR instr(tags, ?) > 0').join('')}
        ORDER BY name LIMIT ?`, q, q, q, q, q, q, ...tagged, limit);
    return found.map(r => {
        const { phones, emails, tags: ids } = contactLists(r);
        return { name: text(r.name), phones, emails, tags: ids.map(id => tagName.get(id) ?? '').filter(Boolean), notes: text(r.notes), source: text(r.source) };
    });
}
