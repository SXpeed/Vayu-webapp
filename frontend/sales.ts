// The sales ledger: sales made in the store and paid offline (cash, card, UPI,
// bank transfer, cheque), recorded by the accounts team, with the month's
// figures on the Home page.
//
// Who can do what comes from the "Sales" permission (permissions.ts):
//   view   — see the ledger and the month's figures
//   edit   — record, change and delete sales
//
// Selling an inventory piece marks it Sold with a conditional update (only if
// it is still Available), so two people selling the same piece at the same
// moment can't both succeed: the second is told it is already sold
// (docs/ORG_DATABASES.md, "Concurrent edits"). The piece's title and price are
// copied onto the sale, so the ledger reads the same after the piece is
// deleted. Deleting a sale archives it (the row stays, marked deleted, so its
// number is never reused) and puts the piece back to Available.
//
// Sale numbers (SAL-001, …) are assigned here, never by the app: a sale
// recorded offline carries only its id until it reaches the server, and that
// id makes a retried upload return the same sale instead of a second one.
// Items sold together are a row each (stock and photos are per item) with one
// group_id and one sale number; the app shows them as one sale.
//
// Storage: one table in the workspace's own database, created on first use.
// Like the staff roster, sales don't go through change_log: a change sends a
// signal-only "sales" invalidate and an open ledger refetches. The piece's
// status change does go through change_log, so every inventory list updates.

import { changeLogStmt, ensureChangeLogTable } from './deltaSync';
import { err, json, runSetupOnce, text } from './rows';
import {
    MAX_AMOUNT, cleanTags, isAmount, isIsoDate, isPaymentMode, saleFieldErrors,
    type PaymentMode, type Sale, type SaleInput, type SalesSummary,
} from './salesRules';
import type { ChangeEvent, Ctx, SessionData } from './workerEnv';
import { getSession } from './workerRoles';
import { addStockStmt, historyStmt, pathOf, readInventorySettings, recountStmt, storedStock } from './inventory';
import { defaultLocation, pickLocation, totalOf } from './inventoryRules';

const MAX_RANGE_DAYS = 366;
const MAX_ROWS = 2000;

export function ensureSalesTable(db: D1Database): Promise<void> {
    return runSetupOnce(db, 'salesTable', async () => {
        await db.prepare(`CREATE TABLE IF NOT EXISTS sales (
            id              TEXT PRIMARY KEY,
            seq             INTEGER NOT NULL UNIQUE,
            sale_number     TEXT NOT NULL,
            artwork_id      TEXT,
            item_title      TEXT NOT NULL DEFAULT '',
            item_price      REAL NOT NULL DEFAULT 0,
            qty             INTEGER NOT NULL DEFAULT 1,
            contact_id      TEXT,
            buyer_name      TEXT NOT NULL DEFAULT '',
            buyer_phone     TEXT NOT NULL DEFAULT '',
            sale_date       TEXT NOT NULL,
            recorded_at     INTEGER NOT NULL,
            amount          REAL NOT NULL DEFAULT 0,
            payment_mode    TEXT NOT NULL,
            reference_no    TEXT NOT NULL DEFAULT '',
            notes           TEXT NOT NULL DEFAULT '',
            tags            TEXT NOT NULL DEFAULT '[]',
            photo_urls      TEXT NOT NULL DEFAULT '[]',
            created_by      TEXT,
            created_by_name TEXT NOT NULL DEFAULT '',
            updated_at      INTEGER NOT NULL,
            updated_by      TEXT,
            deleted_at      INTEGER,
            deleted_by      TEXT,
            deleted_by_name TEXT NOT NULL DEFAULT ''
        )`).run();
        await db.prepare('CREATE INDEX IF NOT EXISTS idx_sales_date ON sales (sale_date)').run();
        await db.prepare('CREATE INDEX IF NOT EXISTS idx_sales_artwork ON sales (artwork_id)').run();
        // Tables made before a column existed get it here.
        const have = new Set(((await db.prepare('PRAGMA table_info(sales)').all<{ name: string }>()).results || []).map(c => c.name));
        for (const [column, definition] of Object.entries(ADDED_COLUMNS)) {
            if (have.has(column)) continue;
            try {
                await db.prepare(`ALTER TABLE sales ADD COLUMN ${column} ${definition}`).run(); // NOSONAR: schema steps run one at a time
            } catch (e) {
                // Another isolate may have added it at the same moment.
                if (!/duplicate column/i.test((e as Error).message)) throw e;
            }
        }
    }, JSON.stringify(ADDED_COLUMNS));
}

/** Columns added after the table first shipped (2026-09-29), with their definitions. */
const ADDED_COLUMNS: Record<string, string> = {
    tags: "TEXT NOT NULL DEFAULT '[]'",
    photo_urls: "TEXT NOT NULL DEFAULT '[]'",
    qty: 'INTEGER NOT NULL DEFAULT 1',
    location_id: 'TEXT',
    /** The tax invoice this sale was recorded from (invoices.ts); such a sale changes only with its invoice. */
    invoice_id: 'TEXT',
    /** The same for items sold together. */
    group_id: 'TEXT',
};

/**
 * The next row's place (n) and sale number: the group's number if the group has one, else the next.
 * Binds the group id. shortcut: reads the whole table, index the number once a workspace has ~100,000 sales.
 */
const NUMBERED = `(SELECT COALESCE(MAX(seq), 0) + 1 AS n, COALESCE(
    (SELECT sale_number FROM sales WHERE group_id = ? LIMIT 1),
    printf('SAL-%03d', COALESCE(MAX(CAST(substr(sale_number, 5) AS INTEGER)), 0) + 1)) AS number FROM sales)`;

// ── Rows ────────────────────────────────────────────────────────────────────

function stringList(raw: unknown): string[] {
    if (typeof raw !== 'string') return [];
    try {
        const list = JSON.parse(raw) as unknown;
        return Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : [];
    } catch { return []; }
}

/** A sales row, optionally LEFT JOINed with its artwork (art_id, art_images). */
function rowToSale(r: Record<string, unknown>): Sale {
    const artworkId = text(r.artwork_id) || null;
    const inInventory = !!artworkId && !!r.art_id;
    const photoUrls = artworkId ? [] : stringList(r.photo_urls);
    return {
        id: text(r.id),
        saleNumber: text(r.sale_number),
        artworkId,
        inInventory,
        imageUrl: (inInventory ? stringList(r.art_images)[0] : photoUrls[0]) ?? null,
        photoUrls,
        tags: stringList(r.tags),
        itemTitle: text(r.item_title),
        itemPrice: Number(r.item_price) || 0,
        qty: Number(r.qty) || 1,
        locationId: text(r.location_id) || null,
        invoiceId: text(r.invoice_id) || null,
        contactId: text(r.contact_id) || null,
        buyerName: text(r.buyer_name),
        buyerPhone: text(r.buyer_phone),
        saleDate: text(r.sale_date),
        recordedAt: Number(r.recorded_at) || 0,
        amount: Number(r.amount) || 0,
        paymentMode: (isPaymentMode(r.payment_mode) ? r.payment_mode : 'Other') as PaymentMode,
        referenceNo: text(r.reference_no),
        notes: text(r.notes),
        createdByName: text(r.created_by_name),
        updatedAt: Number(r.updated_at) || 0,
    };
}

const SELECT_SALE = `SELECT s.*, a.id AS art_id, a.image_urls AS art_images
    FROM sales s LEFT JOIN artworks a ON a.id = s.artwork_id`;

/** The range's totals from the database, so they cover every sale and not only the rows listed. */
function summaryOf(rows: Record<string, unknown>[]): SalesSummary {
    const byMode: SalesSummary['byMode'] = {};
    let count = 0; // items; each mode counts sales
    let paise = 0;
    for (const r of rows) {
        const mode: PaymentMode = isPaymentMode(r.payment_mode) ? r.payment_mode : 'Other';
        const m = byMode[mode] ?? { count: 0, amount: 0 };
        byMode[mode] = { count: m.count + Number(r.count), amount: (Math.round(m.amount * 100) + Number(r.paise)) / 100 };
        count += Number(r.items);
        paise += Number(r.paise);
    }
    return { count, totalAmount: paise / 100, byMode };
}

// ── Routes ──────────────────────────────────────────────────────────────────

type Handler = (ctx: Ctx) => Promise<Response>;
const FROM_INVOICE = 'This sale comes from a tax invoice. Change or cancel the invoice in Billing.';

/** Indian date of a moment, as the sales ledger stores days. */
const istDay = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);

/**
 * The sales an issued tax invoice records: one per line, amounts with tax, in
 * rupees, under one sale number. Stock is NOT taken here (the invoice takes it). Any earlier sales of
 * the same invoice are archived first, so issuing twice can't double them.
 * Call ensureSalesTable first; then signal { entity: 'sales' } so screens refresh.
 */
export function invoiceSaleStmts(db: D1Database, session: SessionData,
    doc: { id: string; number: string; date: number; party: { name: string; phone: string }; lines: { artworkId: string; description: string; qty: number; ratePaise: number }[] },
    lineTotalsPaise: number[]): D1PreparedStatement[] {
    const now = Date.now();
    const day = istDay(doc.date);
    const groupId = `inv_${doc.id}_${now}`;
    return [
        invoiceSaleRemoveStmt(db, session, doc.id),
        ...doc.lines.map((line, i) => db.prepare(
            `INSERT INTO sales (id, seq, sale_number, artwork_id, item_title, item_price, contact_id, buyer_name, buyer_phone,
                sale_date, recorded_at, amount, payment_mode, reference_no, notes, tags, photo_urls, created_by, created_by_name, updated_at, updated_by, qty, location_id, invoice_id, group_id)
             SELECT ?, n, number, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'Other', ?, ?, '[]', '[]', ?, ?, ?, ?, ?, NULL, ?, ?
             FROM ${NUMBERED}`,
        ).bind(`${groupId}_${i}`, line.artworkId || null, line.description.slice(0, 200) || 'Item', line.ratePaise / 100,
            doc.party.name.slice(0, 120), doc.party.phone.slice(0, 40), day, now, (lineTotalsPaise[i] ?? 0) / 100, doc.number,
            `From tax invoice ${doc.number}`, session.userId, session.name, now, session.userId, Math.max(1, Math.round(line.qty)), doc.id, groupId, groupId)),
    ];
}

/** Archives the sales a tax invoice recorded (when it is cancelled, or before re-recording them). */
export function invoiceSaleRemoveStmt(db: D1Database, session: SessionData, invoiceId: string): D1PreparedStatement {
    return db.prepare('UPDATE sales SET deleted_at = ?, deleted_by = ?, deleted_by_name = ? WHERE invoice_id = ? AND deleted_at IS NULL')
        .bind(Date.now(), session.userId, session.name, invoiceId);
}

export interface SalesRoute { method: string; match: (path: string) => boolean; handler: Handler }

/** What these routes borrow from worker.ts. */
export interface SalesDeps {
    logChange: (ctx: Ctx, session: SessionData, action: string, entity: string, id: string, details: string) => void;
    notify: (ctx: Ctx, events: ChangeEvent[]) => void;
    /** Adds the artworks table's newer columns and stock locations before stock is counted. */
    ensureArtworks: (ctx: Ctx) => Promise<void>;
}

const SALE_PATH = /^\/sales\/([A-Za-z0-9_-]{1,64})$/;
const CLIENT_ID = /^sale_[A-Za-z0-9_-]{8,56}$/;

const cleanText = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const newId = () => `sale_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`;
const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

async function body(ctx: Ctx): Promise<Record<string, unknown> | null> {
    const parsed = await ctx.request.json().catch(() => null);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
}

/** The fields a request may set, cleaned; the checks come after (saleFieldErrors). */
function readInput(raw: Record<string, unknown>): SaleInput {
    return {
        artworkId: typeof raw.artworkId === 'string' && raw.artworkId ? raw.artworkId.slice(0, 128) : null,
        itemTitle: cleanText(raw.itemTitle, 200),
        itemPrice: raw.itemPrice === undefined || raw.itemPrice === null || raw.itemPrice === '' ? 0 : Number(raw.itemPrice),
        // Older apps send none: one piece.
        qty: raw.qty === undefined ? 1 : Number(raw.qty),
        locationId: typeof raw.locationId === 'string' && /^loc_[a-z0-9]{4,40}$/.test(raw.locationId) ? raw.locationId : null,
        contactId: typeof raw.contactId === 'string' && raw.contactId ? raw.contactId.slice(0, 128) : null,
        buyerName: cleanText(raw.buyerName, 120),
        buyerPhone: cleanText(raw.buyerPhone, 40),
        saleDate: text(raw.saleDate),
        amount: typeof raw.amount === 'number' ? raw.amount : Number.NaN,
        paymentMode: raw.paymentMode as PaymentMode,
        referenceNo: cleanText(raw.referenceNo, 80),
        notes: cleanText(raw.notes, 1000),
        tags: cleanTags(raw.tags),
        // Checked by saleFieldErrors (isFileUrl, at most MAX_PHOTOS).
        photoUrls: Array.isArray(raw.photoUrls) ? [...new Set(raw.photoUrls as string[])] : [],
        groupId: typeof raw.groupId === 'string' && CLIENT_ID.test(raw.groupId) ? raw.groupId : undefined,
    };
}

/** Every tag in use, most recently used first: suggestions for the next sale. */
async function tagsInUse(db: D1Database): Promise<string[]> {
    const rows = (await db.prepare("SELECT tags FROM sales WHERE deleted_at IS NULL AND tags <> '[]' ORDER BY recorded_at DESC LIMIT 5000").all()).results || [];
    const seen = new Map<string, string>();
    for (const tag of rows.flatMap(r => stringList(r.tags))) if (!seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
    return [...seen.values()].slice(0, 200);
}

async function caller(ctx: Ctx): Promise<SessionData | Response> {
    const session = await getSession(ctx.request, ctx.env.VAYU_KV);
    if (!session) return err('Unauthorized', 401);
    await ensureSalesTable(ctx.env.VAYU_DB);
    return session;
}

async function loadSale(db: D1Database, id: string): Promise<Sale | null> {
    const row = await db.prepare(`${SELECT_SALE} WHERE s.id = ? AND s.deleted_at IS NULL`).bind(id).first<Record<string, unknown>>();
    return row ? rowToSale(row) : null;
}

/** A contact id must name a contact; the buyer's name and phone are kept either way. */
async function contactExists(db: D1Database, id: string): Promise<boolean> {
    try {
        return !!(await db.prepare('SELECT 1 FROM contacts WHERE id = ?').bind(id).first());
    } catch {
        return false; // no contacts table yet
    }
}

/** An inventory piece's title and price, for the sale's snapshot. */
async function pieceSnapshot(db: D1Database, artworkId: string): Promise<{ title: string; price: number } | Response> {
    const art = await db.prepare('SELECT title, custom_id, price FROM artworks WHERE id = ?').bind(artworkId)
        .first<{ title: string; custom_id: string; price: number }>();
    if (!art) return err('That piece is no longer in the inventory.', 404);
    return { title: String(art.title || art.custom_id || 'Untitled'), price: Number(art.price) || 0 };
}

/**
 * Which location a sale takes from (set on `input`), or why none can: the one
 * asked for must have enough; else the default, else the fullest one.
 */
async function saleLocation(ctx: Ctx, input: SaleInput): Promise<Response | null> {
    const db = ctx.env.VAYU_DB;
    const row = await db.prepare('SELECT status, stock FROM artworks WHERE id = ?').bind(input.artworkId).first<{ status: string; stock: string | null }>();
    if (!row) return err('That piece is no longer in the inventory.', 404);
    const stock = storedStock(row.stock);
    const settings = await readInventorySettings(ctx.env.VAYU_KV);
    const at = pickLocation(stock, input.qty, defaultLocation(settings).id, input.locationId);
    if (at) { input.locationId = at; return null; }
    if (row.status !== 'Available' || totalOf(stock) < input.qty) return notForSale(db, input.artworkId!);
    const name = (id: string) => settings.locations.find(l => l.id === id)?.name ?? 'that location';
    const where = Object.entries(stock).map(([id, n]) => `${n} at ${name(id)}`).join(', ');
    return json({ error: input.locationId
        ? `Only ${stock[input.locationId] ?? 0} at ${name(input.locationId)} (${where}). Choose another location.`
        : `No one location has ${input.qty} (${where}). Record a sale for each location.`, code: 'low_stock' }, 409);
}

/** Why a piece couldn't be sold: it went, someone reserved or sold it first, or fewer are in stock. */
async function notForSale(db: D1Database, artworkId: string): Promise<Response> {
    const now = await db.prepare('SELECT status, quantity FROM artworks WHERE id = ?').bind(artworkId).first<{ status: string; quantity: number }>();
    if (!now) return err('That piece is no longer in the inventory.', 404);
    if (now.status === 'Reserved') return json({ error: 'That piece is reserved. Mark it available first.', code: 'reserved' }, 409);
    if (now.status === 'Available') {
        return json({ error: now.quantity > 0 ? `Only ${now.quantity} left in stock.` : 'None left in stock. Set its quantity in the inventory first.', code: 'low_stock' }, 409);
    }
    return json({ error: 'That piece is already sold', code: 'already_sold' }, 409);
}

/**
 * Saves the sale with the next number (or its group's), in a single statement so two sales
 * recorded at once can't share one (seq is UNIQUE besides). Deleted sales
 * keep theirs: numbers are never reused. Selling an inventory piece marks it
 * Sold (only if still Available) in the same batch, and the sale is saved
 * only if that worked: both commit or neither does, even if the request is
 * cut off. Returns false when the piece was no longer Available.
 */
async function insertSale(ctx: Ctx, session: SessionData, id: string, input: SaleInput, item: { title: string; price: number }): Promise<boolean> {
    const db = ctx.env.VAYU_DB;
    const now = Date.now();
    // An inventory piece shows its own photos; the sale keeps none of its own.
    const photoUrls = input.artworkId ? [] : input.photoUrls;
    await ensureChangeLogTable(db);
    const stmts: D1PreparedStatement[] = [];
    const at = input.artworkId ? input.locationId! : null;
    // Takes the units out of that location, only while enough are there and it is Available.
    // Each next statement runs only if the one before changed a row (changes() = 1): stock, then history, then the sale.
    if (input.artworkId) stmts.push(
        db.prepare(`UPDATE artworks SET stock = json_set(stock, ?3, json_extract(stock, ?3) - ?1)
            WHERE id = ?2 AND status = 'Available' AND COALESCE(json_extract(stock, ?3), 0) >= ?1`).bind(input.qty, input.artworkId, pathOf(at!)),
        historyStmt(db, session, input.artworkId, { [at!]: -input.qty }, `Sold to ${input.buyerName}`.slice(0, 200), 'WHERE changes() = 1'),
    );
    stmts.push(db.prepare(
        `INSERT INTO sales (id, seq, sale_number, artwork_id, item_title, item_price, contact_id, buyer_name, buyer_phone,
            sale_date, recorded_at, amount, payment_mode, reference_no, notes, tags, photo_urls, created_by, created_by_name, updated_at, updated_by, qty, location_id, group_id)
         SELECT ?, n, number, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         FROM ${NUMBERED}${input.artworkId ? ' WHERE changes() = 1' : ''}`,
    ).bind(id, input.artworkId, item.title, item.price, input.contactId, input.buyerName, input.buyerPhone,
        input.saleDate, now, input.amount, input.paymentMode, input.referenceNo, input.notes,
        JSON.stringify(input.tags), JSON.stringify(photoUrls), session.userId, session.name, now, session.userId, input.qty, at, input.groupId ?? null, input.groupId ?? null));
    // The total follows the locations; the last unit makes it Sold.
    if (input.artworkId) stmts.push(recountStmt(db, input.artworkId), changeLogStmt(db, ctx.env, 'artwork', input.artworkId, 'put', { actorId: session.userId }));
    const results = await db.batch(stmts);
    return results[input.artworkId ? 2 : 0].meta.changes === 1;
}

/**
 * The id for a new sale. The app names new sales itself, so an upload
 * retried after a dropped connection finds the first one (answered as
 * it is) instead of recording it twice.
 */
async function newSaleId(db: D1Database, raw: Record<string, unknown>): Promise<{ id: string } | Response> {
    if (raw.id === undefined) return { id: newId() };
    if (typeof raw.id !== 'string' || !CLIENT_ID.test(raw.id)) return err('Invalid sale id.');
    const existing = await db.prepare('SELECT id, deleted_at FROM sales WHERE id = ?').bind(raw.id).first<{ deleted_at: number | null }>();
    if (!existing) return { id: raw.id };
    if (existing.deleted_at) return err('This sale was deleted.', 410);
    return json(await loadSale(db, raw.id), 200);
}

export function salesRoutes(deps: SalesDeps): SalesRoute[] {
    const signal = (ctx: Ctx, id: string, artworkId?: string | null) =>
        deps.notify(ctx, [{ entity: 'sales', id, op: 'put' }, ...(artworkId ? [{ entity: 'artwork', id: artworkId, op: 'put' as const }] : [])]);

    /** GET /sales?from=&to= — the sales in a date range (the day of the sale), their totals, and every tag in use. */
    /** GET /sales/monthly — the last 12 months' totals (with this one), for the trend chart. */
    const monthly: Handler = async (ctx) => {
        const session = await caller(ctx);
        if (session instanceof Response) return session;
        const db = ctx.env.VAYU_DB;
        await ensureSalesTable(db);
        const now = new Date(Date.now() + 330 * 60_000);
        const months = Array.from({ length: 12 }, (_, i) => {
            const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + i, 1));
            return d.toISOString().slice(0, 7);
        });
        const rows = await db.prepare(
            `SELECT substr(sale_date, 1, 7) AS month, COUNT(DISTINCT sale_number) AS count, COALESCE(SUM(amount), 0) AS amount
             FROM sales WHERE deleted_at IS NULL AND sale_date >= ? GROUP BY month`,
        ).bind(`${months[0]}-01`).all<{ month: string; count: number; amount: number }>();
        const by = new Map((rows.results || []).map(r => [r.month, r]));
        return json(months.map(m => ({ month: m, count: Number(by.get(m)?.count ?? 0), amount: Number(by.get(m)?.amount ?? 0) })));
    };

    const list: Handler = async (ctx) => {
        const session = await caller(ctx);
        if (session instanceof Response) return session;
        const today = new Date().toISOString().slice(0, 10);
        const from = ctx.url.searchParams.get('from') ?? `${today.slice(0, 7)}-01`;
        const to = ctx.url.searchParams.get('to') ?? today;
        if (!isIsoDate(from) || !isIsoDate(to) || to < from) return err('Give a valid date range.');
        if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_RANGE_DAYS) return err(`Ask for at most ${MAX_RANGE_DAYS} days at a time.`);
        const db = ctx.env.VAYU_DB;
        // One row past the limit tells the screen there are more than it shows.
        const [listed, totals] = await db.batch<Record<string, unknown>>([
            db.prepare(`${SELECT_SALE} WHERE s.deleted_at IS NULL AND s.sale_date >= ? AND s.sale_date <= ? ORDER BY s.sale_date DESC, s.seq DESC LIMIT ${MAX_ROWS + 1}`).bind(from, to),
            db.prepare(`SELECT payment_mode, COUNT(*) AS items, COUNT(DISTINCT sale_number) AS count, SUM(ROUND(amount * 100)) AS paise FROM sales
                WHERE deleted_at IS NULL AND sale_date >= ? AND sale_date <= ? GROUP BY payment_mode`).bind(from, to),
        ]);
        const rows = listed.results || [];
        const sales = rows.slice(0, MAX_ROWS).map(rowToSale);
        return json({ from, to, sales, truncated: rows.length > MAX_ROWS, summary: summaryOf(totals.results || []), allTags: await tagsInUse(db) });
    };

    /** POST /sales — record a sale. An inventory piece is marked Sold, only if it is still Available. */
    const create: Handler = async (ctx) => {
        const session = await caller(ctx);
        if (session instanceof Response) return session;
        const db = ctx.env.VAYU_DB;
        const raw = await body(ctx);
        if (!raw) return err('Invalid request body');
        const named = await newSaleId(db, raw);
        if (named instanceof Response) return named;
        const { id } = named;

        const input = readInput(raw);
        const errors = saleFieldErrors(input);
        if (errors.length) return err(errors[0]);
        if (input.contactId && !(await contactExists(db, input.contactId))) input.contactId = null;

        let item = { title: input.itemTitle, price: input.itemPrice };
        if (input.artworkId) {
            await deps.ensureArtworks(ctx);
            const piece = await pieceSnapshot(db, input.artworkId);
            if (piece instanceof Response) return piece;
            item = piece;
            const located = await saleLocation(ctx, input);
            if (located) return located;
        }
        if (!isAmount(item.price) || item.price > MAX_AMOUNT) item.price = 0;
        if (!(await insertSale(ctx, session, id, input, item))) return notForSale(db, input.artworkId!);

        const sale = await loadSale(db, id);
        if (!sale) return err('The sale could not be saved. Please try again.', 500);
        deps.logChange(ctx, session, 'created', 'sale', id, `Recorded sale ${sale.saleNumber}: "${item.title}" to ${sale.buyerName} for ${rupees(sale.amount)} (${sale.paymentMode})`);
        signal(ctx, id, input.artworkId);
        return json(sale, 201);
    };

    /**
     * PUT /sales/:id — change the buyer, date, amount, payment or notes. The
     * piece sold stays as it is: to correct it, delete the sale and record it
     * again (which puts the first piece back on sale). What items sold together
     * share (buyer, day, payment, notes, tags) changes for all of them.
     */
    const update: Handler = async (ctx) => {
        const session = await caller(ctx);
        if (session instanceof Response) return session;
        const db = ctx.env.VAYU_DB;
        const id = SALE_PATH.exec(ctx.path)?.[1];
        const existing = id ? await loadSale(db, id) : null;
        if (!id || !existing) return err('That sale no longer exists.', 404);
        if (existing.invoiceId) return err(FROM_INVOICE, 409);
        const raw = await body(ctx);
        if (!raw) return err('Invalid request body');
        const input = readInput(raw);
        input.artworkId = existing.artworkId;
        input.qty = existing.qty; // like the piece: delete and record again to change it
        // A piece's title and price are its snapshot; a free-text item's can be corrected, and its photos changed.
        if (existing.artworkId) { input.itemTitle = existing.itemTitle; input.itemPrice = existing.itemPrice; input.photoUrls = []; }
        const errors = saleFieldErrors(input);
        if (errors.length) return err(errors[0]);
        if (input.contactId && !(await contactExists(db, input.contactId))) input.contactId = null;
        await db.batch([
            db.prepare('UPDATE sales SET item_title = ?, item_price = ?, amount = ?, photo_urls = ? WHERE id = ? AND deleted_at IS NULL')
                .bind(input.itemTitle, input.itemPrice, input.amount, JSON.stringify(input.photoUrls), id),
            db.prepare(
                `UPDATE sales SET contact_id = ?, buyer_name = ?, buyer_phone = ?, sale_date = ?, payment_mode = ?, reference_no = ?, notes = ?, tags = ?,
                   updated_at = ?, updated_by = ? WHERE sale_number = ? AND deleted_at IS NULL`,
            ).bind(input.contactId, input.buyerName, input.buyerPhone, input.saleDate, input.paymentMode, input.referenceNo, input.notes,
                JSON.stringify(input.tags), Date.now(), session.userId, existing.saleNumber),
        ]);
        const sale = await loadSale(db, id);
        if (!sale) return err('That sale no longer exists.', 404);
        deps.logChange(ctx, session, 'updated', 'sale', id, `Changed sale ${sale.saleNumber} ("${sale.itemTitle}", ${rupees(sale.amount)})`);
        signal(ctx, id);
        return json(sale);
    };

    /** DELETE /sales/:id — archive the sale and put its piece back to Available. */
    const remove: Handler = async (ctx) => {
        const session = await caller(ctx);
        if (session instanceof Response) return session;
        const db = ctx.env.VAYU_DB;
        const id = SALE_PATH.exec(ctx.path)?.[1];
        const existing = id ? await loadSale(db, id) : null;
        if (!id || !existing) return err('That sale no longer exists.', 404);
        // Its invoice took the stock: deleting here would put it back a second time.
        if (existing.invoiceId) return err(FROM_INVOICE, 409);
        await ensureChangeLogTable(db);
        const stmts: D1PreparedStatement[] = [
            db.prepare('UPDATE sales SET deleted_at = ?, deleted_by = ?, deleted_by_name = ? WHERE id = ? AND deleted_at IS NULL')
                .bind(Date.now(), session.userId, session.name, id),
        ];
        if (existing.artworkId) {
            await deps.ensureArtworks(ctx);
            // Its units go back where they came from; a Sold piece is Available again, a reserved one stays reserved.
            const at = existing.locationId ?? defaultLocation(await readInventorySettings(ctx.env.VAYU_KV)).id;
            stmts.push(
                addStockStmt(db, existing.artworkId, at, existing.qty),
                recountStmt(db, existing.artworkId, "CASE WHEN status = 'Sold' THEN 'Available' ELSE status END"),
                historyStmt(db, session, existing.artworkId, { [at]: existing.qty }, `Sale ${existing.saleNumber} deleted`),
                changeLogStmt(db, ctx.env, 'artwork', existing.artworkId, 'put', { actorId: session.userId }),
            );
        }
        await db.batch(stmts);
        deps.logChange(ctx, session, 'deleted', 'sale', id,
            `Deleted sale ${existing.saleNumber} ("${existing.itemTitle}", ${rupees(existing.amount)})${existing.inInventory ? '; ' + existing.qty + ' back in stock' : ''}`);
        signal(ctx, id, existing.artworkId);
        return json({ success: true });
    };

    return [
        { method: 'GET', match: p => p === '/sales', handler: list },
        { method: 'GET', match: p => p === '/sales/monthly', handler: monthly },
        { method: 'POST', match: p => p === '/sales', handler: create },
        { method: 'PUT', match: p => SALE_PATH.test(p), handler: update },
        { method: 'DELETE', match: p => SALE_PATH.test(p), handler: remove },
    ];
}

