// Response helpers and D1 row mappers shared by worker.ts and the delta-sync
// endpoint (frontend/deltaSync.ts). Extracted so both can import them without
// a circular import between the two modules.
import { databaseKey } from './workerEnv';
import { cleanStock } from './inventoryRules';
import { toBillingDoc, type BillingDoc } from './invoicing';

/**
 * No cross-origin access to the API. Every browser page calls it on its own
 * address (docs/HOSTING.md), so none needs CORS, and the session is now a
 * cookie: a wildcard origin must never be sent with it. (Stored files set
 * their own header for image loading, without credentials.)
 */
export const CORS: HeadersInit = {};

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff', ...CORS },
  });
}

export function err(message: string, status = 400): Response {
  return json({ error: message }, status);
}

/** A stored or sent value as text: strings as they are, numbers written out, anything else empty. */
export function text(v: unknown): string {
  if (typeof v === 'string') return v;
  return typeof v === 'number' ? String(v) : '';
}

// ── D1 row mappers ──────────────────────────────────────────────────────────

export function rowToConversation(row: Record<string, unknown>): any {
  return {
    id: row.id as string,
    participantIds: JSON.parse(row.participant_ids as string),
    participantNames: JSON.parse(row.participant_names as string),
    lastMessage: row.last_message as string,
    lastMessageTime: row.last_message_time as number,
    unreadCount: row.unread_count as number,
    title: row.title || undefined,
    reason: row.reason || undefined,
    note: row.note || undefined,
    isGroup: !!row.is_group,
    groupName: row.group_name || undefined,
    isPinned: !!row.is_pinned,
    isArchived: !!row.is_archived,
    isPrivate: !!row.is_private,
    createdBy: row.created_by || undefined,
  };
}

export function rowToMessage(row: Record<string, unknown>): any {
  return {
    id: row.id as string,
    conversationId: row.conversation_id as string,
    senderId: row.sender_id as string,
    senderName: row.sender_name as string,
    text: row.text as string,
    tags: JSON.parse(row.tags as string),
    timestamp: row.timestamp as number,
    status: row.status as string,
    replyTo: row.reply_to ? JSON.parse(row.reply_to as string) : undefined,
    attachment: row.attachment ? JSON.parse(row.attachment as string) : undefined,
    // Per person (messageReceipts.ts): who has read it, and each one's reaction.
    readBy: userMap(row.read_by, (v): v is number => typeof v === 'number'),
    reactions: userMap(row.reactions, (v): v is string => typeof v === 'string'),
    editedAt: (row.edited_at as number | null) ?? undefined,
    deletedAt: (row.deleted_at as number | null) ?? undefined,
    deletedBy: (row.deleted_by as string | null) ?? undefined,
    forwarded: row.forwarded ? true : undefined,
  };
}

/** A stored { userId: value } JSON map, or undefined when empty or unreadable. */
function userMap<T>(raw: unknown, valid: (v: unknown) => v is T): Record<string, T> | undefined {
  if (typeof raw !== 'string' || raw === '') return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const out: Record<string, T> = {};
    for (const [key, value] of Object.entries(parsed)) if (valid(value)) out[key] = value;
    return Object.keys(out).length ? out : undefined;
  } catch {
    return undefined;
  }
}

export function rowToArtwork(row: Record<string, unknown>): any {
  return {
    id: row.id as string,
    customId: row.custom_id as string,
    title: row.title as string,
    description: row.description as string,
    dimensions: row.dimensions as string,
    medium: row.medium as string,
    status: row.status as string,
    location: row.location as string,
    price: row.price as number,
    imageUrls: JSON.parse(row.image_urls as string),
    createdAt: row.created_at as number,
    artist: (row.artist as string) || undefined,
    artworkYear: (row.artwork_year as string) || undefined,
    descriptionTitle: (row.description_title as string) || undefined,
    plusGst: !!row.plus_gst,
    edition: row.edition ? JSON.parse(row.edition as string) : undefined,
    // A database not yet given the column: one piece, none once sold.
    quantity: row.quantity == null ? Number(row.status !== 'Sold') : Number(row.quantity),
    // Not yet set up (inventory.ts seedStock): the app counts it all at the default location.
    stock: row.stock == null ? undefined : cleanStock(row.stock) ?? {},
    statusLabel: (row.status_label as string) || undefined,
    gstRate: Number(row.gst_rate) || undefined,
    // Removed before it leaves the server for roles that can't see cost prices.
    costPrice: Number(row.cost_price) || 0,
  };
}

/** An artwork's edition as stored: JSON of trimmed strings, or '' for a unique work. */
export function editionColumn(edition: unknown): string {
  const e = (edition && typeof edition === 'object' ? edition : {}) as Record<string, unknown>;
  const t = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 20) : '');
  const size = t(e.size);
  return size ? JSON.stringify({ size, proofs: t(e.proofs), number: t(e.number) }) : '';
}

export function rowToCollection(row: Record<string, unknown>): any {
  return {
    id: row.id as string,
    name: row.name as string,
    description: row.description as string,
    artworkIds: JSON.parse(row.artwork_ids as string),
    coverImageUrl: (row.cover_image_url as string) || undefined,
    createdAt: row.created_at as number,
  };
}

export function rowToCatalog(row: Record<string, unknown>): any {
  return {
    id: row.id as string,
    name: row.name as string,
    description: row.description as string,
    artworkIds: JSON.parse(row.artwork_ids as string),
    coverImageUrl: row.cover_image_url as string,
    pdfUrl: (row.pdf_url as string) || undefined,
    source: (row.source as string) || undefined,
    createdAt: row.created_at as number,
  };
}

export function rowToInquiry(row: Record<string, unknown>): any {
  return {
    id: row.id as string,
    inquiryNumber: row.inquiry_number as string,
    customerName: row.customer_name as string,
    customerPhone: row.customer_phone as string,
    customerEmail: row.customer_email as string,
    customerAddress: (row.customer_address as string) || undefined,
    artworkIds: JSON.parse(row.artwork_ids as string),
    notes: row.notes as string,
    source: row.source as string,
    status: row.status as string,
    catalogShared: !!row.catalog_shared,
    date: row.date as number,
    createdBy: (row.created_by as string) || undefined,
    createdByName: (row.created_by_name as string) || undefined,
    imageUrls: row.image_urls ? JSON.parse(row.image_urls as string) : [],
    contactId: (row.contact_id as string) || undefined,
    contactMatches: parseList(row.contact_matches),
    followUpAt: row.follow_up_at == null ? undefined : Number(row.follow_up_at),
  };
}

export function rowToInquiryMessage(row: Record<string, unknown>): any {
  return {
    id: row.id as string,
    inquiryId: row.inquiry_id as string,
    senderId: row.sender_id as string,
    senderName: row.sender_name as string,
    text: row.text as string,
    tags: JSON.parse(row.tags as string),
    timestamp: row.timestamp as number,
    status: row.status as string,
    replyTo: row.reply_to ? JSON.parse(row.reply_to as string) : undefined,
    attachment: row.attachment ? JSON.parse(row.attachment as string) : undefined,
    reactions: userMap(row.reactions, (v): v is string => typeof v === 'string'),
  };
}

/** The whole document lives in the `data` column; proformas from before Billing are converted. */
export function rowToInvoice(row: Record<string, unknown>): BillingDoc {
  return toBillingDoc(JSON.parse(row.data as string));
}

export function rowToEvent(row: Record<string, unknown>): any {
  let todos: any[] = [];
  try { todos = row.todos ? JSON.parse(row.todos as string) : []; } catch { todos = []; }
  return {
    id: row.id as string,
    title: (row.title as string) || '',
    date: row.event_date as number,
    endDate: (row.end_date as number) || undefined,
    locations: parseList(row.locations),
    notes: row.notes || undefined,
    color: (row.color as string) || undefined,
    todos,
    createdAt: row.created_at as number,
    createdBy: row.created_by || undefined,
    createdByName: row.created_by_name || undefined,
  };
}

const parseList = (raw: unknown): string[] => {
  try {
    const list = JSON.parse(text(raw) || '[]');
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
};

/** A contact row's phones/emails; rows from before the lists hold one of each. */
export function contactLists(row: Record<string, unknown>): { phones: string[]; emails: string[]; tags: string[] } {
  const phones = parseList(row.phones);
  const emails = parseList(row.emails);
  return {
    phones: phones.length > 0 ? phones : [text(row.phone)].filter(Boolean),
    emails: emails.length > 0 ? emails : [text(row.email)].filter(Boolean),
    tags: parseList(row.tags),
  };
}

export function rowToContact(row: Record<string, unknown>): any {
  const { phones, emails, tags } = contactLists(row);
  return {
    id: row.id as string,
    name: (row.name as string) || '',
    phone: phones[0] ?? '',
    email: emails[0] || undefined,
    phones,
    emails,
    tags,
    notes: row.notes || undefined,
    source: (row.source as string) || 'manual',
    createdAt: row.created_at as number,
    createdBy: row.created_by || undefined,
    createdByName: row.created_by_name || undefined,
    updatedAt: (row.updated_at as number) || 0,
    lastInteractionAt: (row.last_interaction_at as number) || undefined,
  };
}

export function rowToStore(row: Record<string, unknown>): any {
  return {
    id: row.id as string,
    name: (row.name as string) || '',
    latitude: row.latitude as number,
    longitude: row.longitude as number,
    gpsRadius: row.gps_radius as number,
    createdAt: row.created_at as number,
  };
}

export function rowToAttendance(row: Record<string, unknown>): any {
  return {
    id: row.id as string,
    employeeId: row.employee_id as string,
    employeeName: (row.employee_name as string) || '',
    storeId: row.store_id as string,
    checkInAt: row.check_in_at as number | null,
    checkInLat: row.check_in_lat as number | null,
    checkInLng: row.check_in_lng as number | null,
    checkInAccuracy: row.check_in_accuracy as number | null,
    checkOutAt: row.check_out_at as number | null,
    checkOutLat: row.check_out_lat as number | null,
    checkOutLng: row.check_out_lng as number | null,
    checkOutAccuracy: row.check_out_accuracy as number | null,
    connectionType: (row.connection_type as string) || 'unknown',
    status: row.status as string,
    createdAt: row.created_at as number,
  };
}

// ── Route normalisation for metrics ────────────────────────────────────────
// /artworks/abc_123 → /artworks/:id. Record ids are UUID-ish TEXT values, so
// anything that is not a known literal segment collapses to :id. Only the
// normalized route is recorded — never the query string.

const LITERAL_SEGMENTS = new Set([
  'auth', 'status', 'setup', 'login', 'logout', 'me', 'users', 'team', 'roles',
  'presence', 'heartbeat', 'offline', 'activity-logs', 'upload', 'files',
  'files-missing-thumbs', 'files-thumbs', 'conversations', 'messages',
  'status-batch', 'artworks', 'collections', 'catalogs', 'inquiries',
  'inquiry-messages', 'events', 'invoices', 'contacts', 'import',
  'deleted-items', 'restore', 'settings', 'push', 'public-key', 'subscribe',
  'unsubscribe', 'holidays', 'attendance', 'stores', 'records', 'check-in',
  'check-out', 'payments', 'link', 'links', 'webhook', 'sync', 'realtime',
  'ticket', 'ws', 'sales',
  'staff-roster', 'shifts', 'publish', 'leaves', 'titles',
  'social', 'whatsapp', 'email', 'templates', 'audience', 'test', 'invites', 'retry', 'reach',
  'people', 'resend', 'resend-settings', 'replies',
  'meetings', 'transcribe', 'summarize', 'translate', 'parts', 'finish', 'speakers', 'ask', 'assistant',
]);

export function normalizeRoute(path: string): string {
  const clean = path.split('?')[0].replace(/^\/api/, '');
  const parts = clean.split('/').filter(Boolean);
  const out = parts.map(part => (LITERAL_SEGMENTS.has(part) ? part : ':id'));
  const route = '/' + out.join('/');
  return route.length > 80 ? route.slice(0, 80) : route;
}

/**
 * Run a table's one-time schema setup (CREATE TABLE / ALTER TABLE) at most
 * once per isolate — remembering only a *completed* setup.
 *
 * These used to cache the in-flight promise in a module variable and share
 * it with later requests. On Workers, I/O belongs to the request that started
 * it: when that first request was cancelled (the app closed mid-load), its
 * database calls were cancelled too, the shared promise never settled, and
 * every later request awaiting it hung forever on that isolate — which is
 * how GET /catalogs and /events stopped answering. Now each request does its
 * own (idempotent) setup until one finishes.
 *
 * A finished setup is also recorded in KV, so a fresh isolate skips it with
 * one KV read instead of 3–5 database round trips (~250 ms each) — with few
 * users most requests land on a fresh isolate. The record is keyed by the
 * setup's code (plus `version` for setups driven by data, like a column
 * list), so editing a setup runs it again everywhere.
 */
const setupDone = new Set<string>();
let setupStore: KVNamespace | null = null;
/** The shared, unprefixed KV namespace; set once per request by the Worker. */
export function useSetupStore(kv: KVNamespace): void { setupStore = kv; }

const fnv1a = (text: string) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ (text.codePointAt(i) ?? 0), 16777619);
  return (h >>> 0).toString(36);
};

export async function runSetupOnce(db: D1Database, key: string, setup: () => Promise<unknown>, version = ''): Promise<void> {
  // Per database: one isolate serves many organizations, each with its own.
  const done = `${databaseKey(db)}|${key}`;
  if (setupDone.has(done)) return;
  const record = `schema-setup:${done}:${fnv1a(setup.toString() + version)}`;
  if (setupStore && await setupStore.get(record, { cacheTtl: 86400 }).catch(() => null)) {
    setupDone.add(done);
    return;
  }
  await setup();
  setupDone.add(done);
  await setupStore?.put(record, '1').catch(() => { /* next fresh isolate just runs the setup again */ });
}

