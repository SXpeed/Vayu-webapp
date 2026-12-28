// Excel sheets made in Ask AI. The app's own figures never pass through the AI:
// it names a list (SOURCES) and filters, and the server reads the rows itself,
// in full, as the person asking: once for the card in the chat, and again when
// they download it. Only a table the AI worked out itself is taken from it.
// The app turns the rows into the .xlsx file (services/xlsx.ts).

import {
    artworkRows, clock, contactRows, day, isoDay, like, list, LookupError, range, readList, rows, salesTotals, salesWhere, str, totalsBy, TOTALS_BY,
    type Lookups, type Row, type TotalsBy,
} from './assistantData';
import type { SectionId } from './permissions';
import { text } from './rows';
import { ownTable, pickColumns, type Cell, type Recipe, type SheetColumn, type SheetData } from './sheetRules';

/** Rows one sheet holds: years of sales for a gallery, and still a file that opens at once. */
export const MAX_SHEET_ROWS = 10_000;

interface Source {
    section: SectionId;
    /** For the AI: what is in it, and which filters it takes. */
    about: string;
    columns: SheetColumn[] | ((r: Recipe) => SheetColumn[]);
    /** The rows, one more than a sheet holds when there are more. */
    load: (look: Lookups, r: Recipe) => Promise<Cell[][]>;
}

const LIMIT = MAX_SHEET_ROWS + 1;
const t = (name: string): SheetColumn => ({ name, type: 'text' });
const date = (name: string): SheetColumn => ({ name, type: 'date' });
const money = (name: string, total = true): SheetColumn => ({ name, type: 'money', total });
const count = (name: string, total = true): SheetColumn => ({ name, type: 'number', total });
const joined = (v: unknown) => list(v).filter((x): x is string => typeof x === 'string').join(', ');

const BY_LABEL: Record<TotalsBy, string> = { month: 'Month', day: 'Date', artist: 'Artist', item: 'Item', buyer: 'Buyer', payment: 'Paid by', staff: 'Recorded by' };
const BILL_KIND: Partial<Record<string, string>> = { proforma: 'Proforma', tax: 'Tax invoice', challan: 'Delivery challan', credit: 'Credit note', debit: 'Debit note' };

const SOURCES: Record<string, Source> = {
    sales: {
        section: 'sales', about: 'every sale (from, to, query)',
        columns: [t('Sale no.'), date('Date'), t('Item'), t('Artist'), count('Qty'), money('Amount (₹)'), t('Buyer'), t('Phone'), t('Paid by'), t('Reference'), t('Tags'), t('Notes'), t('Recorded by')],
        load: async ({ db }, r) => {
            const [where, binds] = salesWhere({ ...r });
            return (await rows(db, `SELECT s.*, a.artist FROM sales s LEFT JOIN artworks a ON a.id = s.artwork_id WHERE ${where} ORDER BY s.sale_date, s.seq LIMIT ?`, ...binds, LIMIT))
                .map(s => [text(s.sale_number), text(s.sale_date), text(s.item_title), text(s.artist), Number(s.qty), Number(s.amount), text(s.buyer_name), text(s.buyer_phone),
                    text(s.payment_mode), text(s.reference_no), joined(s.tags), text(s.notes), text(s.created_by_name)]);
        },
    },
    sales_totals: {
        section: 'sales', about: 'sales added up (by, from, to, query)',
        columns: r => [totalsBy(r.by) === 'day' ? date('Date') : t(BY_LABEL[totalsBy(r.by)]), count('Sales'), count('Pieces'), money('Amount (₹)')],
        load: async ({ db }, r) => (await salesTotals(db, { ...r }, LIMIT)).map(s => [text(s.name), Number(s.sales), Number(s.pieces), Number(s.rupees)]),
    },
    inventory: {
        section: 'inventory', about: 'artworks and stock (query, status)',
        columns: [t('Code'), t('Title'), t('Artist'), t('Year'), t('Medium'), t('Size'), t('Status'), t('Location'), count('In stock'), money('Price (₹)', false), t('Plus GST'), money('Stock value (₹)')],
        load: async (look, r) => {
            const { found, status, place } = await artworkRows(look, { ...r }, LIMIT);
            return found.map(a => {
                const units = a.quantity == null ? Number(a.status !== 'Sold') : Number(a.quantity);
                const price = Number(a.price) || 0;
                return [text(a.custom_id), text(a.title), text(a.artist), text(a.artwork_year), text(a.medium), text(a.dimensions),
                    status(a), place(a), units, price, a.plus_gst ? 'Yes' : 'No', price * units];
            });
        },
    },
    contacts: {
        section: 'contacts', about: 'people (query: also a tag)',
        columns: [t('Name'), t('Phone'), t('Email'), t('Tags'), t('Notes')],
        load: async ({ db }, r) => (await contactRows(db, { ...r }, LIMIT)).map(c => [c.name, c.phones.join(', '), c.emails.join(', '), c.tags.join(', '), c.notes]),
    },
    inquiries: {
        section: 'inquiries', about: 'leads (from, to, query, status)',
        columns: [t('Inquiry no.'), date('Date'), t('Customer'), t('Phone'), t('Email'), t('Status'), t('Source'), t('Artworks'), t('Notes'), date('Follow up'), t('Added by')],
        load: async ({ db }, r) => {
            const q = like(r.query);
            const found = await rows(db, `SELECT * FROM inquiries WHERE (customer_name LIKE ? OR customer_phone LIKE ? OR inquiry_number LIKE ? OR notes LIKE ?) AND (? = '' OR status = ? COLLATE NOCASE)
                AND date >= ? AND date < ? ORDER BY date DESC LIMIT ?`, q, q, q, q, str(r.status), str(r.status), ...range(r), LIMIT);
            const titles = new Map((await rows(db, 'SELECT id, title FROM artworks')).map(a => [a.id, text(a.title)]));
            return found.map(x => [text(x.inquiry_number), day(x.date), text(x.customer_name), text(x.customer_phone), text(x.customer_email), text(x.status), text(x.source),
                list(x.artwork_ids).map(id => titles.get(id) ?? 'a removed artwork').join(', '), text(x.notes), day(x.follow_up_at) || null, text(x.created_by_name)]);
        },
    },
    bills: {
        section: 'invoices', about: 'billing documents (from, to, status, query: a customer, a number, or proforma, tax, challan, credit or debit)',
        // Different kinds don't add up (a proforma and its invoice are one sale), so there is a total only for one kind.
        columns: r => [t('Number'), t('Type'), date('Date'), t('Customer'), t('GSTIN'), t('Status'), money('GST (₹)', !!BILL_KIND[str(r.query).toLowerCase()]), money('Total (₹)', !!BILL_KIND[str(r.query).toLowerCase()])],
        load: async ({ db }, r) => {
            const q = like(r.query);
            return (await rows(db, `SELECT invoice_number, customer_name, status, kind, date, json_extract(data, '$.party.gstin') AS gstin, json_extract(data, '$.taxPaise') AS tax, json_extract(data, '$.totalPaise') AS total
                FROM invoices WHERE (invoice_number LIKE ? OR customer_name LIKE ? OR kind = ?) AND (? = '' OR status = ? COLLATE NOCASE) AND date >= ? AND date < ? ORDER BY date LIMIT ?`,
                q, q, str(r.query).toLowerCase(), str(r.status), str(r.status), ...range(r), LIMIT))
                .map(b => {
                    const paise = b.status === 'Cancelled' ? 0 : 1; // counts for nothing, as in Billing's own register
                    return [text(b.invoice_number) || 'Draft', BILL_KIND[text(b.kind)] ?? text(b.kind), day(b.date), text(b.customer_name), text(b.gstin), text(b.status), paise * Number(b.tax ?? 0) / 100, paise * Number(b.total ?? 0) / 100];
                });
        },
    },
    attendance: {
        section: 'attendance', about: 'check-ins and hours (from, to, query)',
        columns: [date('Date'), t('Name'), t('Check-in'), t('Check-out'), count('Hours')],
        load: async (look, r) => (await readList(look, `/attendance/records?from=${range(r)[0]}&to=${range(r)[1]}`))
            .filter(a => text(a.employeeName).toLowerCase().includes(str(r.query).toLowerCase()))
            .sort((a, b) => Number(a.checkInAt) - Number(b.checkInAt))
            .map(a => [day(a.checkInAt), text(a.employeeName), clock(a.checkInAt), clock(a.checkOutAt),
                a.checkOutAt ? Math.round((Number(a.checkOutAt) - Number(a.checkInAt)) / 36_000) / 100 : null]),
    },
    payment_links: {
        section: 'payments', about: 'payment links (from, to, query, status)',
        columns: [date('Date'), t('Customer'), t('Phone'), t('For'), money('Amount (₹)'), t('Status'), date('Paid on'), money('Received (₹)'), money('Refunded (₹)'), t('Made by')],
        load: async (look, r) => {
            const [q, status] = [str(r.query).toLowerCase(), str(r.status).toLowerCase().replace(' ', '_')];
            const [from, to] = range(r);
            // Test links are not money.
            return (await readList(look, '/payments/links'))
                .filter(l => l.mode !== 'test' && Number(l.createdAt) >= from && Number(l.createdAt) < to && (!status || l.status === status) && `${text(l.customerName)} ${text(l.customerPhone)} ${text(l.description)}`.toLowerCase().includes(q))
                .map(l => [day(l.createdAt), text(l.customerName), text(l.customerPhone), text(l.description), Number(l.amount) / 100, text(l.status).replace('_', ' '), day(l.paidAt) || null,
                    Number(l.amountPaid ?? (l.status === 'paid' ? l.amount : 0)) / 100, Number(l.refundedPaise ?? 0) / 100, text(l.createdByName)]);
        },
    },
    tasks: {
        section: 'calendar', about: 'to-dos (from, to, query, status Open or Done)',
        columns: [date('Due'), t('Task'), t('Assigned to'), t('Status'), t('Event'), t('Notes')],
        load: async ({ db }, r) => {
            const [q, status] = [str(r.query).toLowerCase(), str(r.status).toLowerCase()];
            return (await rows(db, 'SELECT title, event_date, todos FROM events ORDER BY event_date'))
                .flatMap(e => (list(e.todos) as Row[]).map(x => [text(x.due) || day(e.event_date), text(x.text), text(x.assigneeName), x.done ? 'Done' : 'Open', text(e.title), text(x.notes)]))
                .filter(x => (!isoDay(r.from) || x[0] >= isoDay(r.from)) && (!isoDay(r.to) || x[0] <= isoDay(r.to)) && (!status || x[3].toLowerCase() === status) && x.join(' ').toLowerCase().includes(q))
                .sort((a, b) => a[0].localeCompare(b[0]));
        },
    },
};

const mayRead = (can: ReadonlySet<SectionId>) => Object.entries(SOURCES).filter(([, s]) => can.has(s.section));

/** The make_sheet tool as this person may use it: only the lists their role can see. */
export function sheetTool(can: ReadonlySet<SectionId>) {
    const open = mayRead(can);
    const texts = { type: 'array', items: { type: 'string' } };
    return {
        description: 'Makes an Excel file (.xlsx) the person can download, and shows it under your answer. Use it whenever they ask for a sheet, Excel, a spreadsheet, an export or a report to download.',
        params: {
            title: { type: 'string', description: 'A short file name, e.g. "Sales December 2026".' },
            ...(open.length ? {
                source: { type: 'string', enum: open.map(([name]) => name), description: `The app's own list to put in it; the app fills in every row, exact and complete. Always use one when it fits: ${open.map(([name, s]) => `${name} = ${s.about}`).join('; ')}.` },
                from: { type: 'string', description: 'With a source: first day, YYYY-MM-DD.' },
                to: { type: 'string', description: 'With a source: last day, YYYY-MM-DD.' },
                query: { type: 'string', description: 'With a source: only rows with this word (a name, an item, a payment mode…).' },
                status: { type: 'string', description: 'With a source: only this status.' },
                by: { type: 'string', enum: Object.keys(TOTALS_BY), description: 'With sales_totals: what to add up by.' },
            } : {}),
            columns: { ...texts, description: 'With a source: only these columns, in this order; leave out for all of them. Without one: the column names, with (₹) after the name of an amount.' },
            rows: { type: 'array', items: texts, description: 'Only without a source, for a table you worked out yourself: the rows, one text per column. Numbers as plain digits, dates as YYYY-MM-DD. Leave out any total row.' },
            totals: { ...texts, description: 'Only without a source: the columns to add up in a last row.' },
        },
    };
}

/** The table a recipe means, read now as the person asking. Throws a LookupError to show. */
export async function buildSheet(look: Lookups, r: Recipe): Promise<SheetData> {
    if (!r.source) {
        if (!r.columns?.length || !r.rows?.length) throw new LookupError('A sheet needs a list from the app, or columns and rows.');
        return ownTable(r);
    }
    const source = Object.hasOwn(SOURCES, r.source) ? SOURCES[r.source] : undefined;
    if (!source) throw new LookupError(`There is no list called ${r.source}.`);
    if (!look.can.has(source.section)) throw new LookupError('Your role can’t see that list.');
    // Dropped quietly, a bad day would put every year in a sheet called "December".
    for (const d of [r.from, r.to]) if (d && !isoDay(d)) throw new LookupError(`Give days as YYYY-MM-DD, not ${d}.`);
    const columns = typeof source.columns === 'function' ? source.columns(r) : source.columns;
    let found: Cell[][] = [];
    try {
        found = await source.load(look, r);
    } catch (e) {
        // A table is made on first use: a workspace that never used a section has none yet.
        if (!/no such table/i.test((e as Error).message)) throw e;
    }
    return pickColumns({ title: r.title, columns, rows: found.slice(0, MAX_SHEET_ROWS), ...(found.length > MAX_SHEET_ROWS ? { cut: true } : {}) }, r.columns);
}
