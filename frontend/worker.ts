import { getOrCreateVapidKeys, sendWebPush, type StoredPushSubscription } from './webpush';
import {
  ADMIN_ROLE_ID, STAFF_ROLE_ID, atLeast, normalizePermissions, withoutSections,
  type AccessLevel, type Permissions, type RoleDef, type SectionId,
} from './permissions';
import { staffRosterRoutes } from './staffRoster';
import { meetingRoutes } from './meetings';
import { assistantRoutes } from './assistant';
import { deliverDueInvites, handleSocialPublic, socialRoutes } from './social';
import { autoResendDue, socialInboxRoutes } from './socialInbox';
import { salesRoutes } from './sales';
import { ensureStockSeeded, historyStmt, inventoryRoutes, readInventorySettings, seedStock, storedStock } from './inventory';
import { cleanGstRate, cleanStock, defaultLocation, stockLabel, totalOf, type Stock } from './inventoryRules';
import { ensureInvoicesTable, invoiceRoutes } from './invoices';
import { paymentLinkRoutes, reconcileAllWorkspaces, routeOrgPaymentEvent } from './paymentLinks';
import {
  CORS, json, err, normalizeRoute, rowToConversation, rowToMessage, rowToArtwork, editionColumn,
  rowToCollection, rowToCatalog, rowToInquiry, rowToInquiryMessage, rowToEvent,
  rowToContact, rowToStore, rowToAttendance, runSetupOnce, useSetupStore, contactLists, text,
} from './rows';
import {
  fileKeyFromUrl, fileUrl, rawRealtimeSecret, realtimeEnabled, requestMetrics, resolveRealtimeSecret,
  trackedEnv, workspaceId,
  type ChangeEvent, type Ctx, type Env, type SessionData,
} from './workerEnv';
import {
  bearerToken, getSession, getRoles, permissionsFor, primeSession, saveRoles, SESSION_TTL_DAYS,
  type StoredUser,
} from './workerRoles';
import { originalNeedsCode, originalSignInOpen } from './platform/originalSignIn';
import { verifyLegacyPbkdf2 } from './platform/auth';
import { ORG_PATH, forgetOrgAccess, forgetPlanActive, openOrgRequest, orgMemberDevices, orgMemberRecords, signOutOrgMemberDevices } from './orgApp';
import { orgAccountRoutes } from './orgTeam';
import { orgKvPrefix } from './orgStorage';
import { sectionRecipients, staleRegistration, type PushOwner } from './pushRules';
import {
  ackStatus, changeLogStmt, changeLogStmts, ensureChangeLogTable, handleSync, queueHubNotify,
  statusUpgradeStmts,
} from './deltaSync';
import { handleInbox, handleInboxNotifications, handleInboxRead, recordNotifications } from './inbox';
import { cleanList, contactKeys, emailKey, phoneKey, tagNameKey } from './contactKeys';
import { ensureContactSchema, isUniqueViolation, keyOwners, linkInquiryContact, orgCountry, replaceKeyStmts } from './contactStore';
import { signTicket, TICKET_TTL_MS } from './realtimeTickets';
import {
  fileAccessAllowed, fileCacheHeaders, fileCookieClearHeaders,
  fileCookieToken, fileCookieValid, forgetFileToken, issueFileCookie,
} from './fileAuth';
import { ensureMessageColumns, reactionStmts, readReceiptStmts, userPath } from './messageReceipts';
import { isReactionEmoji, messageChangeRefusal } from './chatReactions';
import { makeDocumentNumber } from './services/documentNumber';
import { SNIFF_BYTES, delivery, downloadName, isRasterImage, safeExtension, storedContentType } from './fileTypes';
import { APP_ORIGIN } from './brand';
import {
  conversationScope, ensurePrivateRoomColumns, mayManageRoom, mayUseConversation, roomAccessOf, type RoomAccess,
} from './privateRooms';
import {
  EXPIRY_DAY_CHOICES, MAX_ROOM_ARTWORKS, ROOM_TOKEN_RE, VIEWING_ROOMS_TABLE_SQL, cleanIds, cleanText,
  clientArtwork, hashPasscode, issuePass, newPasscode, newRoomToken, newSecretHex, passValid, passcodeMatches,
  looksLikeEmail, roomImageKeys, roomStatus, staffRoom,
} from './viewingRooms';
import { handlePlatformRequest } from './platform/routes';
import { runRotationBatch } from './platform/secretRotation';
import { secretsConfigured } from './platform/secrets';
import {
  AUTH_KIND_HEADER, clearedSessionCookies, cookieNames, csrfProblem, normalizeAuth, readCookie, sessionCookies, trustedOrigins, type AuthKind,
} from './sessionCookies';
import { costlyGroup, limitKeys } from './rateLimits';
import { safeError } from './platform/webhookHealth';
import {
  billingOptions, confirmCheckout, listOrgPayments, orgNameOf, paymentView, recheckOrgPayment, startCheckout, type Reconciled,
} from './platform/billing';
import { OrgError } from './platform/orgs';
import { planAndUsage } from './planUsage';
import { deliverOutbox } from './platform/notify';
import { recordRun, runJob } from './platform/jobs';
import { runBackup, runRestore } from './platform/backup';
import { emailConfigured } from './platform/email';
import {
  deviceLimit, enforceDeviceLimit, forgetAllDevices, forgetDevice, listDevices,
  parseMaxDevices, registerDevice, revokedReason, signOutDevices, touchDevice, type DeviceSummary,
} from './deviceSessions';

// Durable Object classes must be exported from the entry module.
export { SyncHub } from './realtime';
export { OrgAppDb } from './orgAppDb';

type FormField = File | string | null;

interface PublicUser {
  id: string;
  name: string;
  email: string;
  phone?: string;
  address?: string;
  role: string;
  createdAt: number;
  isOnline?: boolean;
  lastSeen?: number;
  notificationsEnabled?: boolean;
  maxDevices?: number;
  /** Effective limit (null = unlimited); admin user list only. */
  deviceLimit?: number | null;
  devices?: DeviceSummary[];
}

interface ActivityLog {
  id: string;
  userId: string;
  userName: string;
  action: string;
  entity: string;
  entityId: string;
  details: string;
  timestamp: number;
}

// ── Presence helpers ──────────────────────────────────────────────────────
// Presence is stored in KV with a short TTL. Keys: presence:<userId>
const PRESENCE_TTL_SECONDS = 7 * 60; // Five-minute heartbeat with two minutes of grace

async function setPresence(kv: KVNamespace, userId: string): Promise<void> {
  await kv.put(`presence:${userId}`, JSON.stringify({ lastSeen: Date.now() }), {
    expirationTtl: PRESENCE_TTL_SECONDS,
  });
}

async function getPresenceMap(kv: KVNamespace): Promise<Record<string, { isOnline: boolean; lastSeen: number }>> {
  const list = await kv.list({ prefix: 'presence:' });
  const map: Record<string, { isOnline: boolean; lastSeen: number }> = {};
  const raws = await Promise.all(list.keys.map(key => kv.get(key.name)));
  for (const [i, key] of list.keys.entries()) {
    const userId = key.name.slice('presence:'.length);
    const raw = raws[i];
    if (raw) {
      const data = JSON.parse(raw);
      map[userId] = { isOnline: true, lastSeen: data.lastSeen || Date.now() };
    }
  }
  return map;
}

// ── Activity log helper ───────────────────────────────────────────────────
async function logActivity(db: D1Database, userId: string, userName: string, action: string, entity: string, entityId: string, details: string): Promise<void> {
  try {
    await db.prepare(
      `INSERT OR REPLACE INTO activity_logs (id, user_id, user_name, action, entity, entity_id, details, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      `log_${Date.now()}_${crypto.randomUUID()}`,
      userId, userName, action, entity, entityId, details, Date.now()
    ).run();
  } catch (e) {
    console.error('Failed to log activity:', e);
  }
}

// ── Crypto helpers ─────────────────────────────────────────────────────────

function b64(arr: Uint8Array): string {
  return btoa(String.fromCodePoint(...arr));
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100_000 },
    key, 256
  );
  return `${b64(salt)}.${b64(new Uint8Array(bits))}`;
}

/** New and changed passwords; existing ones keep working until changed. */
const MIN_PASSWORD_LENGTH = 10;
const PASSWORD_TOO_SHORT = `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;

/**
 * A well-formed stored hash that matches no password. Checking against it
 * costs the same as a real check, so a sign-in for an email with no account
 * takes as long as one with a wrong password — the timing no longer tells
 * which emails have accounts.
 */
const NO_ACCOUNT_HASH = `${'A'.repeat(22)}==.${'A'.repeat(43)}=`;

/**
 * True while `key` is under its limit. Fails open: if the limiter itself is
 * missing or errors, requests are served rather than refused.
 */
async function underLimit(limiter: RateLimit | undefined, key: string): Promise<boolean> {
  if (!limiter) return true;
  try {
    return (await limiter.limit({ key })).success;
  } catch {
    return true;
  }
}

function tooMany(message: string): Response {
  const res = json({ error: message, code: 'rate_limited' }, 429);
  res.headers.set('Retry-After', '60');
  return res;
}

/**
 * Public webhook addresses, per client IP and before any signature or
 * database work: a flood from one address is refused (429) without costing
 * anything. Generous, because Razorpay retries whatever it can't deliver for
 * 24 hours, so a refusal delays an event rather than losing it. Deliberately
 * NOT per organization: an attacker could otherwise use up an organization's
 * allowance and block its real payment notices.
 */
async function webhookIngressLimit(request: Request, env: Env): Promise<Response | null> {
  if (request.method !== 'POST') return null;
  const path = new URL(request.url).pathname;
  if (!/^\/api\/(v2\/webhooks\/|payments\/webhook$)/.test(path)) return null;
  const ip = request.headers.get('cf-connecting-ip') ?? 'local';
  return (await underLimit(env.WEBHOOK_INGRESS_LIMITER, `webhook:${ip}`)) ? null : tooMany('Too many requests.');
}

/**
 * Costly routes (rateLimits.ts): a limit per person and per workspace, after
 * the access check has read the (memoised) session and before the handler
 * does any real work. Null when the request may go ahead.
 */
async function costlyLimit(ctx: Ctx, env: Env): Promise<Response | null> {
  const group = costlyGroup(ctx.method, ctx.path);
  if (!group) return null;
  const session = await getSession(ctx.request, env.VAYU_KV);
  if (!session) return null; // the handler answers 401
  const keys = limitKeys(group, session.userId, env.ORG_ID);
  const personal = group === 'payment_link' ? env.PAYMENT_LINK_LIMITER : env.COSTLY_USER_LIMITER;
  if (!(await underLimit(personal, keys.user)) || !(await underLimit(env.COSTLY_ORG_LIMITER, keys.org))) {
    return tooMany('Too many of these in a short time. Wait a minute and try again.');
  }
  return null;
}

function generateToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// ── Roles & access ──────────────────────────────────────────────────────────
// Sessions and role storage live in ./workerRoles; this section keeps the
// route-level access decisions.

/** Left out by the workspace's plan: closed to everyone, admins included. */
const sectionOff = (ctx: Ctx, section: SectionId): boolean => !!ctx.env.SECTIONS_OFF?.includes(section);

/** A role that no longer exists grants nothing. */
async function sessionCan(ctx: Ctx, session: SessionData, section: SectionId, level: AccessLevel): Promise<boolean> {
  if (sectionOff(ctx, section)) return false;
  if (session.role === ADMIN_ROLE_ID) return true;
  return atLeast(permissionsFor(await getRoles(ctx.env.VAYU_KV), session.role)[section], level);
}

/** Public user plus what the app needs to decide what to show. */
async function withAccess(ctx: Ctx, user: StoredUser): Promise<PublicUser & { roleName: string; permissions: Permissions; sectionsOff: SectionId[] }> {
  const roles = await getRoles(ctx.env.VAYU_KV);
  const sectionsOff = ctx.env.SECTIONS_OFF ?? [];
  return {
    ...stripPassword(user),
    roleName: roles.find(r => r.id === user.role)?.name || 'No role',
    permissions: withoutSections(permissionsFor(roles, user.role), sectionsOff),
    // Admins' permissions are "everything" on the app's side; this tells it what the plan leaves out.
    sectionsOff,
  };
}

interface AccessRule {
  section: SectionId;
  level: AccessLevel;
  /** For reads only: other sections whose screens need this data too. */
  readableBy?: SectionId[];
}

/**
 * Which section guards a route. GET needs "view"; anything that changes data
 * needs "edit". Routes not listed (auth, uploads, files, push, presence,
 * deleted items) have no section: their handlers do their own
 * checks.
 */
/** Attendance: your own check-in/out and history need "view"; managing the team and stores needs "edit". */
const ATTENDANCE_OWN = new Set(['/attendance/me', '/attendance/check-in', '/attendance/check-out']);
const ATTENDANCE_OWN_READS = new Set(['/attendance/stores', '/attendance/records']);

type AccessEntry =
  | { prefixes: string[]; section: SectionId; readableBy?: SectionId[] }
  | { prefixes: string[]; rule: (path: string, method: string) => AccessRule | null };

/**
 * Route prefixes and the section that guards them; the first match wins, so
 * a longer prefix comes before a shorter one. `readableBy`: other sections
 * whose screens read this data too. A few routes have a rule of their own.
 */
const ACCESS_TABLE: AccessEntry[] = [
  // Collections, catalogs, inquiries, invoices and sales all show artworks.
  { prefixes: ['/artworks', '/inventory-settings'], section: 'inventory', readableBy: ['collections', 'catalogs', 'inquiries', 'invoices', 'sales'] },
  { prefixes: ['/collections'], section: 'collections' },
  // Staff roster: asking for (or withdrawing) your own leave only needs
  // "view"; deciding on leave and everything else that changes it, "edit".
  { prefixes: ['/staff-roster/leaves'], rule: (_path, method) => ({ section: 'schedule', level: method === 'PATCH' ? 'edit' : 'view' }) },
  { prefixes: ['/staff-roster'], section: 'schedule' },
  { prefixes: ['/catalogs'], section: 'catalogs' },
  // Shared app settings: today only Catalog Studio's designs.
  { prefixes: ['/settings'], section: 'catalogs' },
  // Private viewing rooms are shared catalogs. (/viewing/:token is the
  // client's side: no account, checked by its own handlers.)
  { prefixes: ['/viewing-rooms'], section: 'catalogs' },
  { prefixes: ['/contacts', '/contact-tags'], section: 'contacts', readableBy: ['inquiries', 'invoices', 'payments'] },
  { prefixes: ['/inquiries', '/inquiry-messages'], section: 'inquiries' },
  { prefixes: ['/invoices'], section: 'invoices' },
  { prefixes: ['/payments/webhook'], rule: () => null }, // Razorpay calls this, no session
  { prefixes: ['/payments'], section: 'payments' },
  { prefixes: ['/sales'], section: 'sales' },
  { prefixes: ['/social'], section: 'social' },
  // Meetings: asking about them only needs "view"; recording and the other AI steps, "edit".
  // The assistant uses the meetings AI and its switch; each lookup checks its own section (assistant.ts).
  { prefixes: ['/assistant'], rule: () => ({ section: 'meetings', level: 'view' }) },
  { prefixes: ['/meetings'], rule: (path, method) => ({ section: 'meetings', level: method === 'GET' || path.endsWith('/ask') ? 'view' : 'edit' }) },
  { prefixes: ['/events', '/holidays'], section: 'calendar' },
  { prefixes: ['/conversations', '/messages'], section: 'messages' },
  { prefixes: ['/activity-logs'], rule: (_path, method) => (method === 'GET' ? { section: 'activity', level: 'view' } : null) },
  {
    prefixes: ['/attendance'],
    rule: (path, method) => {
      const own = ATTENDANCE_OWN.has(path) || (method === 'GET' && ATTENDANCE_OWN_READS.has(path));
      return { section: 'attendance', level: own ? 'view' : 'edit' };
    },
  },
];

function accessRule(path: string, method: string): AccessRule | null {
  const under = (prefix: string) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}?`);
  const entry = ACCESS_TABLE.find(e => e.prefixes.some(under));
  if (!entry) return null;
  if ('rule' in entry) return entry.rule(path, method);
  const read = method === 'GET';
  return { section: entry.section, level: read ? 'view' : 'edit', readableBy: read ? entry.readableBy : undefined };
}

/** Router gate: a 403 response when the caller's role doesn't allow this route. */
async function checkAccess(ctx: Ctx): Promise<Response | null> {
  const rule = accessRule(ctx.path, ctx.method);
  if (!rule) return null;
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return null; // handlers answer 401 themselves
  if (sectionOff(ctx, rule.section)) {
    return json({ error: "This workspace's plan doesn't include this. Ask the owner about upgrading.", code: 'module_off' }, 403);
  }
  if (session.role === ADMIN_ROLE_ID) return null;
  const perms = withoutSections(permissionsFor(await getRoles(ctx.env.VAYU_KV), session.role), ctx.env.SECTIONS_OFF);
  if (atLeast(perms[rule.section], rule.level)) return null;
  if (rule.readableBy?.some(s => atLeast(perms[s], 'view'))) return null;
  return err("Your role doesn't have access to this", 403);
}

function stripPassword(user: StoredUser): PublicUser {
  const pub: Partial<StoredUser> = { ...user };
  delete pub.hashedPassword;
  return pub as PublicUser;
}

// ── Row mappers moved to ./rows (shared with the delta-sync endpoint) ──────

// The catalogs table predates pdf_url/source — add them lazily (once per
// isolate) so no manual D1 migration is required.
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
 */
function ensureCatalogsColumns(db: D1Database): Promise<void> {
  return ensureColumns(db, 'catalogs');
}



// ── Web Push notifications ─────────────────────────────────────────────────
// Subscriptions live in KV under `push:sub:<userId>:<endpointHash>`.
// Turning notifications ON subscribes the device; OFF removes it.

const VAPID_SUBJECT = 'mailto:roshni@viveksahnidesign.com';

interface PushPayload {
  title: string;
  body: string;
  tag?: string;
  data?: { view?: string;[k: string]: unknown };
}

async function endpointHash(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(digest).slice(0, 12))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

async function deliverPush(env: Env, subs: Array<{ key: string; sub: StoredPushSubscription }>, payload: PushPayload): Promise<void> {
  if (subs.length === 0) return;
  const vapid = await getOrCreateVapidKeys(env.VAYU_KV);
  await Promise.allSettled(subs.map(async ({ key, sub }) => {
    try {
      // Addressed to its person in its organization: a device now signed in
      // as someone else, signed out, or working in another organization (a
      // person's id is the same in every one) does not show it (sw.js).
      const body = JSON.stringify({ ...payload, data: { ...payload.data, to: sub.userId, org: env.ORG_ID ?? null } });
      const status = await sendWebPush(sub, body, vapid, VAPID_SUBJECT);
      // 404/410 mean the browser dropped the subscription — clean it up.
      if (status === 404 || status === 410) await env.VAYU_KV.delete(key);
    } catch (e) {
      console.error('Push delivery failed:', e);
    }
  }));
}

async function collectSubs(env: Env, prefix: string): Promise<Array<{ key: string; sub: StoredPushSubscription }>> {
  const list = await env.VAYU_KV.list({ prefix });
  const subs: Array<{ key: string; sub: StoredPushSubscription }> = [];
  const raws = await Promise.all(list.keys.map(key => env.VAYU_KV.get(key.name)));
  for (const [i, key] of list.keys.entries()) {
    const raw = raws[i];
    if (raw) subs.push({ key: key.name, sub: JSON.parse(raw) });
  }
  return subs;
}

/** The people among these who still have an account here, with their role. */
async function currentMembers(env: Env, userIds: Iterable<string>): Promise<Map<string, string>> {
  const roles = new Map<string, string>();
  await Promise.all([...new Set(userIds)].map(async id => {
    const raw = await env.VAYU_KV.get(`auth:user:${id}`);
    if (raw) roles.set(id, (JSON.parse(raw) as StoredUser).role);
  }));
  return roles;
}

/** These people's devices; someone removed from the team gets nothing. */
async function sendPushToUsers(env: Env, userIds: string[], payload: PushPayload): Promise<void> {
  const members = await currentMembers(env, userIds);
  await recordNotifications(env, [...members.keys()], payload).catch(e => console.error('Bell notify failed:', e));
  const subs = (await Promise.all([...members.keys()].map(userId => collectSubs(env, `push:sub:${userId}:`)))).flat();
  await deliverPush(env, subs, payload);
}

/**
 * Everyone whose role can see `section` (inquiries, payments), except one
 * person. It used to go to every subscribed device, so people without
 * access to inquiries or payments were told about them too.
 */
async function sendPushToSection(env: Env, section: SectionId, exceptUserId: string, payload: PushPayload): Promise<void> {
  // The bell: everyone the section concerns, whether or not they turned push on.
  await sectionMemberIds(env, section, exceptUserId)
    .then(ids => recordNotifications(env, ids, payload))
    .catch(e => console.error('Bell notify failed:', e));
  const all = await collectSubs(env, 'push:sub:');
  const members = await currentMembers(env, all.map(({ sub }) => sub.userId));
  const chosen = new Set(sectionRecipients(all.map(({ sub }) => sub), members, await getRoles(env.VAYU_KV), section, exceptUserId));
  await deliverPush(env, all.filter(({ sub }) => chosen.has(sub)), payload);
}

/** The people whose role can see `section`, except one. */
async function sectionMemberIds(env: Env, section: SectionId, exceptUserId: string): Promise<string[]> {
  const users = await userRecords(env);
  const roleOf = new Map(users.map(u => [u.id, u.role]));
  return sectionRecipients(users.map(u => ({ userId: u.id })), roleOf, await getRoles(env.VAYU_KV), section, exceptUserId)
    .map(r => r.userId);
}

function attachmentPreviewText(msg: any): string {
  if (!msg.attachment) return msg.text || 'New message';
  return msg.attachment.type === 'image' ? '📷 Photo' : `📎 ${msg.attachment.name || 'Attachment'}`;
}

/** Notify the other participants of a conversation about a new message. */
async function notifyConversationMessage(env: Env, msg: any, session: SessionData): Promise<void> {
  try {
    const conv = await env.VAYU_DB.prepare(
      'SELECT participant_ids, is_group, group_name FROM conversations WHERE id = ?'
    ).bind(msg.conversationId).first();
    if (!conv) return;
    const participantIds: string[] = JSON.parse(conv.participant_ids as string);
    const senderId = msg.senderId || session.userId;
    const recipients = participantIds.filter(id => id !== senderId);
    if (recipients.length === 0) return;
    const senderName = msg.senderName || session.name;
    const groupName = conv.is_group ? conv.group_name as string : '';
    // The chat first (a phone cuts long titles short), then who said what, as in WhatsApp.
    await sendPushToUsers(env, recipients, {
      title: groupName || senderName,
      body: groupName ? `${senderName}: ${attachmentPreviewText(msg)}` : attachmentPreviewText(msg),
      tag: `conv-${msg.conversationId}`,
      data: { view: 'messaging', conversationId: msg.conversationId, messageId: msg.id },
    });
  } catch (e) {
    console.error('Push notify (message) failed:', e);
  }
}

/** Notify the rest of the team about a new message on an inquiry. */
async function notifyInquiryMessage(env: Env, msg: any, session: SessionData): Promise<void> {
  try {
    const inq = await env.VAYU_DB.prepare(
      'SELECT inquiry_number, customer_name FROM inquiries WHERE id = ?'
    ).bind(msg.inquiryId).first();
    // The inquiry first (a phone cuts long titles short): its client, then its number.
    const label = [inq?.customer_name, inq?.inquiry_number].filter(Boolean).join(' · ') || 'Inquiry';
    const senderName = msg.senderName || session.name;
    const senderId = msg.senderId || session.userId;
    await sendPushToSection(env, 'inquiries', senderId, {
      title: label,
      body: `${senderName}: ${attachmentPreviewText(msg)}`,
      tag: `inquiry-${msg.inquiryId}`,
      data: { view: 'inquiry', inquiryId: msg.inquiryId, chat: true },
    });
  } catch (e) {
    console.error('Push notify (inquiry message) failed:', e);
  }
}

/** Notify the rest of the team when a new inquiry is logged. */
async function notifyNewInquiry(env: Env, inq: any, session: SessionData): Promise<void> {
  try {
    await sendPushToSection(env, 'inquiries', session.userId, {
      title: `New inquiry: ${inq.customerName || inq.inquiryNumber || 'no name yet'}`,
      body: [inq.inquiryNumber, inq.notes || `Source: ${inq.source || 'Other'}`].filter(Boolean).join(' · '),
      tag: `inquiry-${inq.id}`,
      data: { view: 'inquiry', inquiryId: inq.id },
    });
  } catch (e) {
    console.error('Push notify (new inquiry) failed:', e);
  }
}

async function handlePushPublicKey(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const vapid = await getOrCreateVapidKeys(ctx.env.VAYU_KV);
  return json({ publicKey: vapid.publicKey });
}

async function handlePushSubscribe(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json<{
    endpoint?: string; keys?: { p256dh?: string; auth?: string };
  }>();
  if (!body.endpoint?.startsWith('https://') || !body.keys?.p256dh || !body.keys?.auth) {
    return err('A valid push subscription (endpoint, keys.p256dh, keys.auth) is required');
  }
  const id = await endpointHash(body.endpoint);
  // A device endpoint belongs to whoever is logged in on it — remove any
  // mapping of this endpoint to other users (e.g. after switching accounts).
  const existing = await ctx.env.VAYU_KV.list({ prefix: 'push:sub:' });
  await Promise.all(existing.keys
    .filter(key => key.name.endsWith(`:${id}`) && key.name !== `push:sub:${session.userId}:${id}`)
    .map(key => ctx.env.VAYU_KV.delete(key.name)));
  // …and in every other organization too: each keeps its own list, so a
  // phone that moved to another workspace (or another person signed in
  // there) used to go on getting the old one's notifications.
  await claimPushDevice(ctx.env, id, session.userId);
  const sub: StoredPushSubscription = {
    userId: session.userId,
    endpoint: body.endpoint,
    keys: { p256dh: body.keys.p256dh, auth: body.keys.auth },
    createdAt: Date.now(),
  };
  await ctx.env.VAYU_KV.put(`push:sub:${session.userId}:${id}`, JSON.stringify(sub));
  return json({ success: true }, 201);
}

async function handlePushUnsubscribe(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json<{ endpoint?: string }>();
  if (!body.endpoint) return err('endpoint is required');
  const id = await endpointHash(body.endpoint);
  await ctx.env.VAYU_KV.delete(`push:sub:${session.userId}:${id}`);
  await releasePushDevice(ctx.env, id, session.userId);
  return json({ success: true });
}

/** Where this request's push subscriptions live in the shared KV: an organization's own slice, or the top level. */
function pushScope(env: Env): string {
  return env.ORG_STORAGE === 'own' && env.ORG_ID ? orgKvPrefix(env.ORG_ID) : '';
}

/**
 * Records that this device now belongs to this person in this workspace,
 * and removes the device from whoever held it before, wherever that was.
 */
async function claimPushDevice(env: Env, deviceId: string, userId: string): Promise<void> {
  const shared = env.SHARED_KV ?? env.VAYU_KV;
  const ownerKey = `push:owner:${deviceId}`;
  const scope = pushScope(env);
  const raw = await shared.get(ownerKey);
  const stale = staleRegistration(raw ? JSON.parse(raw) as PushOwner : null, { scope, userId }, deviceId);
  if (stale) await shared.delete(stale);
  await shared.put(ownerKey, JSON.stringify({ scope, userId } satisfies PushOwner));
}

/** Signed out, or notifications turned off: the device belongs to no one. */
async function releasePushDevice(env: Env, deviceId: string, userId: string): Promise<void> {
  const shared = env.SHARED_KV ?? env.VAYU_KV;
  const ownerKey = `push:owner:${deviceId}`;
  const raw = await shared.get(ownerKey);
  const owner = raw ? JSON.parse(raw) as PushOwner : null;
  if (owner?.scope === pushScope(env) && owner.userId === userId) await shared.delete(ownerKey);
}

/** GET /plan — the organization's plan and its usage of each limit (admins; Admin → Plan). */
async function handlePlanUsage(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (session.role !== ADMIN_ROLE_ID) return err('Forbidden', 403);
  // The original app on its own (no organization) has no plan.
  if (ctx.env.ORG_ID) await ensureInvoicesTable(ctx.env.VAYU_DB).catch(() => undefined);
  return json((await planAndUsage(ctx.env)) ?? { plan: null, usage: [] });
}

// ── Plan payments (Admin → Plan → Upgrade) ─────────────────────────────────
// The organization pays the platform for its plan, into the platform's own
// Razorpay account (platform/billing.ts). Owners and admins only; reachable
// even when the plan has lapsed, so a blocked workspace can pay to reopen.

async function billingCaller(ctx: Ctx): Promise<{ session: SessionData; db: D1Database; orgId: string } | Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (!ctx.env.ORG_ID || !ctx.env.PLATFORM_DB) return err('This workspace has no plan to pay for.', 404);
  if (session.orgRole !== 'owner' && session.orgRole !== 'admin') {
    return json({ error: "Only the workspace's owners and admins can change or pay for the plan.", code: 'billing_forbidden' }, 403);
  }
  return { session, db: ctx.env.PLATFORM_DB, orgId: ctx.env.ORG_ID };
}

/** Runs a billing call, turning its refusals into the app's error shape. */
async function billingReply(work: () => Promise<unknown>, status = 200): Promise<Response> {
  try {
    return json(await work(), status);
  } catch (e) {
    if (e instanceof OrgError) return json({ error: e.message, code: e.code }, e.status);
    throw e;
  }
}

function reconciledReply(out: Reconciled) {
  if (out.applied) forgetPlanActive(out.payment.org_id);
  return { payment: paymentView(out.payment, 'org'), checked: out.checked, applied: out.applied, reason: out.reason ?? null };
}

/** GET /billing — plans that can be paid for, and this workspace's plan payments. */
async function handleBillingGet(ctx: Ctx): Promise<Response> {
  const caller = await billingCaller(ctx);
  if (caller instanceof Response) return caller;
  return billingReply(async () => ({
    ...await billingOptions(ctx.env, caller.db, caller.orgId),
    orgName: await orgNameOf(caller.db, caller.orgId),
    payments: await listOrgPayments(caller.db, caller.orgId),
  }));
}

/** POST /billing/checkout { planKey, period } — a Razorpay order to open the checkout with. */
async function handleBillingCheckout(ctx: Ctx): Promise<Response> {
  const caller = await billingCaller(ctx);
  if (caller instanceof Response) return caller;
  const body = await ctx.request.json<Record<string, unknown>>().catch(() => ({}));
  const { session } = caller;
  return billingReply(() => startCheckout(ctx.env, caller.db, caller.orgId, body, {
    userId: session.platformUserId ?? session.userId, name: session.name, email: session.email,
    ip: ctx.request.headers.get('cf-connecting-ip'),
  }), 201);
}

/** POST /billing/confirm — Razorpay checkout's signed result; the plan changes once Razorpay agrees. */
async function handleBillingConfirm(ctx: Ctx): Promise<Response> {
  const caller = await billingCaller(ctx);
  if (caller instanceof Response) return caller;
  const body = await ctx.request.json<Record<string, unknown>>().catch(() => ({}));
  return billingReply(async () => reconciledReply(await confirmCheckout(ctx.env, caller.db, caller.orgId, body)));
}

const BILLING_RECHECK_PATH = /^\/billing\/payments\/([A-Za-z0-9-]{1,64})\/recheck$/;

/** POST /billing/payments/:id/recheck — ask Razorpay again about one plan payment. */
async function handleBillingRecheck(ctx: Ctx): Promise<Response> {
  const caller = await billingCaller(ctx);
  if (caller instanceof Response) return caller;
  const id = BILLING_RECHECK_PATH.exec(ctx.path)?.[1] ?? '';
  return billingReply(async () => reconciledReply(await recheckOrgPayment(ctx.env, caller.db, caller.orgId, id)));
}

// ── Route infrastructure ───────────────────────────────────────────────────


type RouteHandler = (ctx: Ctx) => Response | Promise<Response>;

interface Route {
  method: string;
  match: (path: string) => boolean;
  handler: RouteHandler;
}

// ── Auth route handlers ─────────────────────────────────────────────────────

/** Whether any account exists. Not the auth:count counter: concurrent adds lose increments, so it can read 0 while an admin exists. */
async function hasAnyUser(kv: KVNamespace): Promise<boolean> {
  return (await kv.list({ prefix: 'auth:user:', limit: 1 })).keys.length > 0;
}

async function handleAuthStatus(ctx: Ctx): Promise<Response> {
  return json({ needsSetup: !(await hasAnyUser(ctx.env.VAYU_KV)) });
}

async function handleAuthSetup(ctx: Ctx): Promise<Response> {
  if (await hasAnyUser(ctx.env.VAYU_KV)) return err('Setup already complete', 403);
  const body = await ctx.request.json();
  const { name, email, password } = body as { name?: string; email?: string; password?: string };
  if (!name || !email || !password) return err('name, email and password are required');
  if (password.length < MIN_PASSWORD_LENGTH) return err(PASSWORD_TOO_SHORT);
  const id = `admin_${Date.now()}`;
  const user: StoredUser = {
    id, name, email: email.toLowerCase().trim(),
    hashedPassword: await hashPassword(password),
    role: 'admin', createdAt: Date.now(),
  };
  await ctx.env.VAYU_KV.put(`auth:user:${id}`, JSON.stringify(user));
  await ctx.env.VAYU_KV.put(`auth:email:${user.email}`, id);
  await ctx.env.VAYU_KV.put('auth:count', '1');
  return json({ success: true });
}

async function handleAuthLogin(ctx: Ctx): Promise<Response> {
  const loginBody = await ctx.request.json();
  const { email, password } = loginBody as { email?: string; password?: string };
  if (!email || !password) return err('email and password are required');
  const emailKey = email.toLowerCase().trim();
  // Password guessing: a few tries a minute per address and per account.
  const ip = ctx.request.headers.get('cf-connecting-ip') ?? 'local';
  if (!(await underLimit(ctx.env.LOGIN_IP_LIMITER, `ip:${ip}`))
    || !(await underLimit(ctx.env.LOGIN_EMAIL_LIMITER, `email:${emailKey}`))) {
    return tooMany('Too many sign-in attempts. Wait a minute and try again.');
  }
  const userId = await ctx.env.VAYU_KV.get(`auth:email:${emailKey}`);
  const raw = userId ? await ctx.env.VAYU_KV.get(`auth:user:${userId}`) : null;
  if (!raw) {
    await verifyLegacyPbkdf2(password, NO_ACCOUNT_HASH);
    return err('Invalid email or password', 401);
  }
  const user: StoredUser = JSON.parse(raw);
  if (!await verifyLegacyPbkdf2(password, user.hashedPassword)) return err('Invalid email or password', 401);
  if (await originalNeedsCode(ctx.env.PLATFORM_DB, emailKey, user.id)) {
    return json({ error: 'This account uses two-step sign-in. Sign in with your current password and a code.', code: 'two_factor_required' }, 403);
  }
  const token = generateToken();
  const session: SessionData = {
    userId: user.id, email: user.email, name: user.name,
    role: user.role, expiresAt: Date.now() + SESSION_TTL_DAYS * 86_400_000,
  };
  await ctx.env.VAYU_KV.put(`auth:session:${token}`, JSON.stringify(session), {
    expirationTtl: SESSION_TTL_DAYS * 86_400,
  });
  // Over the device limit: the device used longest ago is signed out. Its
  // hub socket closes too (the others reconnect with fresh tickets).
  const signedOut = await registerDevice(ctx.env.VAYU_KV, user, token, session.expiresAt, ctx.request.headers.get('User-Agent'));
  if (signedOut > 0) revokeHubAsync(ctx, user.id);
  // The session lives in an HttpOnly cookie; the body carries no credential.
  const res = json({ user: await withAccess(ctx, user) });
  for (const c of await sessionCookies(ctx.request, token, SESSION_TTL_DAYS * 86_400)) res.headers.append('Set-Cookie', c);
  // Same-origin HttpOnly capability cookie so <img>/jsPDF loads (which cannot
  // send headers) still authenticate.
  res.headers.append('Set-Cookie', await issueFileCookie(ctx, user.id));
  return res;
}

/**
 * POST /auth/session — swaps the old sign-in token (kept by JavaScript, sent
 * as a bearer token) for a cookie session, once: a new token in an HttpOnly
 * cookie, the old one revoked. Only while LEGACY_BEARER_UNTIL allows bearer
 * tokens; afterwards those devices sign in again.
 */
async function handleAuthSessionExchange(ctx: Ctx): Promise<Response> {
  const kind = ctx.request.headers.get(AUTH_KIND_HEADER);
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  const raw = session ? await ctx.env.VAYU_KV.get(`auth:user:${session.userId}`) : null;
  if (!session || !raw) return json({ error: 'Sign in again.', code: 'legacy_token_retired' }, 401);
  const user = JSON.parse(raw) as StoredUser;
  if (kind === 'cookie') return json({ user: await withAccess(ctx, user), exchanged: false });
  if (kind !== 'bearer') return json({ error: 'Sign in again.', code: 'legacy_token_retired' }, 401);
  const oldToken = bearerToken(ctx.request)!;
  const token = generateToken();
  const next: SessionData = { ...session, expiresAt: Date.now() + SESSION_TTL_DAYS * 86_400_000 };
  await ctx.env.VAYU_KV.put(`auth:session:${token}`, JSON.stringify(next), { expirationTtl: SESSION_TTL_DAYS * 86_400 });
  await ctx.env.VAYU_KV.delete(`auth:session:${oldToken}`);
  await forgetDevice(ctx.env.VAYU_KV, user.id, oldToken);
  await registerDevice(ctx.env.VAYU_KV, user, token, next.expiresAt, ctx.request.headers.get('User-Agent'));
  const res = json({ user: await withAccess(ctx, user), exchanged: true });
  for (const c of await sessionCookies(ctx.request, token, SESSION_TTL_DAYS * 86_400)) res.headers.append('Set-Cookie', c);
  res.headers.append('Set-Cookie', await issueFileCookie(ctx, user.id));
  return res;
}

async function handleAuthMe(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const raw = await ctx.env.VAYU_KV.get(`auth:user:${session.userId}`);
  if (!raw) return err('User not found', 404);
  const res = json(await withAccess(ctx, JSON.parse(raw)));
  const meToken = bearerToken(ctx.request);
  if (meToken) {
    ctx.execCtx.waitUntil(touchDevice(ctx.env.VAYU_KV, session.userId, meToken, ctx.request.headers.get('User-Agent'))
      .catch(e => console.error('touchDevice failed:', e)));
  }
  // Re-issue only when the cookie is missing or its KV token expired — the
  // bearer session is always valid here, so it can't be the test.
  if (!(await fileCookieValid(ctx))) {
    res.headers.append('Set-Cookie', await issueFileCookie(ctx, session.userId));
  }
  const cookieSession = meToken && ctx.request.headers.get(AUTH_KIND_HEADER) === 'cookie';
  if (cookieSession && session.expiresAt - Date.now() < SESSION_TTL_DAYS * 43_200_000) {
    // In use and past half its life: renewed, so a daily user isn't signed out 30 days after signing in.
    const expiresAt = Date.now() + SESSION_TTL_DAYS * 86_400_000;
    await ctx.env.VAYU_KV.put(`auth:session:${meToken}`, JSON.stringify({ ...session, expiresAt }), { expirationTtl: SESSION_TTL_DAYS * 86_400 });
    for (const c of await sessionCookies(ctx.request, meToken, SESSION_TTL_DAYS * 86_400)) res.headers.append('Set-Cookie', c);
  } else if (cookieSession && !readCookie(ctx.request, cookieNames(ctx.request).csrf)) {
    // A cookie session whose CSRF cookie went missing gets it back (same expiry).
    const left = Math.max(Math.floor((session.expiresAt - Date.now()) / 1000), 60);
    for (const c of await sessionCookies(ctx.request, meToken, left)) res.headers.append('Set-Cookie', c);
  }
  return res;
}

/** Trimmed, length-capped string field; undefined when the value isn't a string. */
function profileText(value: unknown, maxLength: number): string | undefined {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : undefined;
}

// Lets any signed-in user edit their own name and contact details. Email and
// role stay admin-managed (PUT /auth/users/:id) since email is the login.
async function handleAuthMeUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const userKey = `auth:user:${session.userId}`;
  const raw = await ctx.env.VAYU_KV.get(userKey);
  if (!raw) return err('User not found', 404);
  const existing: StoredUser = JSON.parse(raw);
  const body = await ctx.request.json<{ name?: unknown; phone?: unknown; address?: unknown }>();
  const updated: StoredUser = {
    ...existing,
    name: profileText(body.name, 100) || existing.name,
    phone: profileText(body.phone, 40) ?? existing.phone,
    address: profileText(body.address, 500) ?? existing.address,
  };
  await ctx.env.VAYU_KV.put(userKey, JSON.stringify(updated));

  // Keep this device's session in step so records it creates carry the new name.
  const token = bearerToken(ctx.request);
  if (token && updated.name !== session.name) {
    await ctx.env.VAYU_KV.put(`auth:session:${token}`, JSON.stringify({ ...session, name: updated.name }), {
      expiration: Math.floor(session.expiresAt / 1000),
    });
  }
  logEntityChange(ctx, session, 'updated', 'user', updated.id, `Updated own profile (${updated.name})`);
  return json(stripPassword(updated));
}

/** GET /auth/devices — the devices the caller is signed in on, and their limit. */
async function handleAuthDevices(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const raw = await ctx.env.VAYU_KV.get(`auth:user:${session.userId}`);
  if (!raw) return err('User not found', 404);
  const user: StoredUser = JSON.parse(raw);
  const token = bearerToken(ctx.request);
  const devices = await listDevices(ctx.env.VAYU_KV, session.userId, token);
  // A session created in a lost race may be missing from the index; the
  // caller is certainly signed in here, so never show an empty list.
  if (token && !devices.some(d => d.current)) {
    await touchDevice(ctx.env.VAYU_KV, session.userId, token, ctx.request.headers.get('User-Agent'));
    return json({ limit: deviceLimit(user), devices: await listDevices(ctx.env.VAYU_KV, session.userId, token) });
  }
  return json({ limit: deviceLimit(user), devices });
}

/**
 * POST /auth/devices/signout { id } — sign one of your other devices out.
 * POST /auth/devices/signout-others — sign out every device but this one.
 */
async function handleAuthDevicesSignOut(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const token = bearerToken(ctx.request);
  let only: string | undefined;
  if (ctx.path === '/auth/devices/signout') {
    const body = await ctx.request.json().catch(() => ({})) as { id?: unknown };
    if (typeof body.id !== 'string' || !/^[0-9a-f]{24}$/.test(body.id)) return err('Device id is required');
    only = body.id;
  }
  const signedOut = await signOutDevices(ctx.env.VAYU_KV, session.userId, token, only);
  if (only !== undefined && signedOut === 0) return err('That device is not signed in (or is this device)', 404);
  // Their live connections drop; this device's socket reconnects on its own.
  if (signedOut > 0) revokeHubAsync(ctx, session.userId);
  logEntityChange(ctx, session, 'updated', 'user', session.userId,
    only === undefined ? `Signed out ${signedOut} other device(s)` : 'Signed out another device');
  return json({ signedOut });
}

/**
 * POST /auth/users/:id/devices/signout { id? } — admin: sign out one of a
 * person's devices, or (no id) all of them. On their own account an admin
 * never signs out the device they're using.
 */
async function handleAuthUserDevicesSignOut(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (session.role !== ADMIN_ROLE_ID) return err('Forbidden', 403);
  const userId = decodeURIComponent(ctx.path.slice('/auth/users/'.length, -'/devices/signout'.length));
  if (ctx.env.ORG_ID) return signOutWorkspaceMemberDevices(ctx, session, userId);
  const raw = await ctx.env.VAYU_KV.get(`auth:user:${userId}`);
  if (!raw) return err('User not found', 404);
  const user: StoredUser = JSON.parse(raw);
  const body = await ctx.request.json().catch(() => ({})) as { id?: unknown };
  let only: string | undefined;
  if (body.id !== undefined) {
    if (typeof body.id !== 'string' || !/^[0-9a-f]{24}$/.test(body.id)) return err('Invalid device id');
    only = body.id;
  }
  const keep = userId === session.userId ? bearerToken(ctx.request) : null;
  const signedOut = await signOutDevices(ctx.env.VAYU_KV, userId, keep, only, 'signed-out-by-admin');
  if (only !== undefined && signedOut === 0) return err('That device is no longer signed in', 404);
  if (signedOut > 0) revokeHubAsync(ctx, userId);
  logEntityChange(ctx, session, 'updated', 'user', userId,
    only === undefined
      ? `Signed out all devices of "${user.name}" (${signedOut})`
      : `Signed out a device of "${user.name}"`);
  return json({ signedOut, devices: await listDevices(ctx.env.VAYU_KV, userId, keep) });
}

/** The workspace form of the above: members' devices are platform sessions. */
async function signOutWorkspaceMemberDevices(ctx: Ctx, session: SessionData, userId: string): Promise<Response> {
  const body = await ctx.request.json().catch(() => ({})) as { id?: unknown };
  let only: string | undefined;
  if (body.id !== undefined) {
    if (typeof body.id !== 'string' || !/^[\w-]{8,64}$/.test(body.id)) return err('Invalid device id');
    only = body.id;
  }
  const keep = userId === session.userId ? session.platformSessionId : undefined;
  const signedOut = await signOutOrgMemberDevices(ctx.env, userId, keep, only);
  if (signedOut === null) return err('User not found', 404);
  if (only !== undefined && signedOut === 0) return err('That device is no longer signed in', 404);
  if (signedOut > 0) revokeHubAsync(ctx, userId);
  logEntityChange(ctx, session, 'updated', 'user', userId,
    only === undefined ? `Signed out all devices of a team member (${signedOut})` : 'Signed out a device of a team member');
  const devices = (await orgMemberDevices(ctx.env, session.platformSessionId)).get(userId) ?? [];
  return json({ signedOut, devices });
}

async function handleAuthLogout(ctx: Ctx): Promise<Response> {
  const auth = ctx.request.headers.get('Authorization');
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (auth?.startsWith('Bearer ')) {
    const logoutToken = auth.slice(7).trim();
    await ctx.env.VAYU_KV.delete(`auth:session:${logoutToken}`);
    if (session) await forgetDevice(ctx.env.VAYU_KV, session.userId, logoutToken);
  }
  // Drop the file capability token and revoke any live hub connection.
  if (session) {
    const fileToken = fileCookieToken(ctx);
    if (fileToken) {
      forgetFileToken(fileToken);
      await ctx.env.VAYU_KV.delete(`auth:filetoken:${fileToken}`);
    }
    revokeHubAsync(ctx, session.userId);
  }
  const res = json({ success: true });
  // The session and CSRF cookies go too, cleared with the attributes they were set with.
  for (const c of clearedSessionCookies(ctx.request)) res.headers.append('Set-Cookie', c);
  for (const [name, value] of Object.entries(fileCookieClearHeaders())) {
    res.headers.append(name, value);
  }
  return res;
}

/**
 * The people in this workspace: every stored user of the original app, or,
 * inside an organization, its active members (orgApp.ts).
 */
async function userRecords(env: Env): Promise<StoredUser[]> {
  if (env.ORG_ID) return orgMemberRecords(env);
  const list = await env.VAYU_KV.list({ prefix: 'auth:user:' });
  const raws = await Promise.all(list.keys.map(key => env.VAYU_KV.get(key.name)));
  return raws.filter((raw): raw is string => raw !== null).map(raw => JSON.parse(raw) as StoredUser);
}

async function handleAuthUsersList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (session.role !== 'admin') return err('Forbidden', 403);

  const records = await userRecords(ctx.env);
  const pushSubs = await ctx.env.VAYU_KV.list({ prefix: 'push:sub:' });
  const usersWithPush = new Set<string>();
  for (const key of pushSubs.keys) {
    const parts = key.name.split(':');
    if (parts.length >= 3) usersWithPush.add(parts[2]);
  }

  // A workspace's members sign in with platform accounts: their devices are
  // platform sessions, with no per-person limit.
  const orgDevices = ctx.env.ORG_ID ? await orgMemberDevices(ctx.env, session.platformSessionId) : null;
  const users: PublicUser[] = [];
  for (const stored of records) {
    const pub = stripPassword(stored);
    pub.notificationsEnabled = usersWithPush.has(pub.id);
    if (orgDevices) {
      pub.deviceLimit = null;
      pub.devices = orgDevices.get(pub.id) ?? [];
    } else {
      pub.deviceLimit = deviceLimit(stored);
      // In turn: the first call may run the one-time device-index migration.
      pub.devices = await listDevices(ctx.env.VAYU_KV, pub.id, pub.id === session.userId ? bearerToken(ctx.request) : null); // NOSONAR
    }
    users.push(pub);
  }
  users.sort((a, b) => a.createdAt - b.createdAt);
  return json(users);
}

async function handleAuthTeam(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const records = await userRecords(ctx.env);
  const presenceMap = await combinedPresence(ctx);
  const users: PublicUser[] = [];
  for (const stored of records) {
    const pub = stripPassword(stored);
    const presence = presenceMap[pub.id];
    pub.isOnline = !!presence?.isOnline;
    pub.lastSeen = presence?.lastSeen;
    users.push(pub);
  }
  users.sort((a, b) => a.createdAt - b.createdAt);
  return json(users);
}

async function handleAuthUsersCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (session.role !== 'admin') return err('Forbidden', 403);
  const addBody = await ctx.request.json();
  const { name, email, password, role, maxDevices } = addBody as {
    name?: string; email?: string; password?: string; role?: string; maxDevices?: unknown;
  };
  if (!name || !email || !password) return err('name, email and password are required');
  const createLimit = parseMaxDevices(maxDevices);
  if (!createLimit.ok) return err('Max devices must be a whole number from 1 to 10');
  if (password.length < MIN_PASSWORD_LENGTH) return err(PASSWORD_TOO_SHORT);
  const emailKey = `auth:email:${email.toLowerCase().trim()}`;
  if (await ctx.env.VAYU_KV.get(emailKey)) return err('A user with this email already exists', 409);
  const roles = await getRoles(ctx.env.VAYU_KV);
  const roleId = role && roles.some(r => r.id === role) ? role : STAFF_ROLE_ID;
  const id = `user_${Date.now()}`;
  const user: StoredUser = {
    id, name, email: email.toLowerCase().trim(),
    hashedPassword: await hashPassword(password),
    role: roleId,
    createdAt: Date.now(),
    ...(typeof createLimit.value === 'number' ? { maxDevices: createLimit.value } : {}),
  };
  await ctx.env.VAYU_KV.put(`auth:user:${id}`, JSON.stringify(user));
  await ctx.env.VAYU_KV.put(emailKey, id);
  const countRaw = await ctx.env.VAYU_KV.get('auth:count');
  await ctx.env.VAYU_KV.put('auth:count', String((countRaw ? Number.parseInt(countRaw, 10) : 0) + 1));
  await logActivity(ctx.env.VAYU_DB, session.userId, session.name, 'created', 'user', id, `Created user "${name}" (${email}) with role "${roles.find(r => r.id === roleId)?.name ?? roleId}"`);
  return json({ ...stripPassword(user), deviceLimit: deviceLimit(user), devices: [] }, 201);
}

async function handleAuthUsersDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (session.role !== 'admin') return err('Forbidden', 403);
  const userId = ctx.path.slice('/auth/users/'.length);
  if (userId === session.userId) return err('Cannot delete your own account', 400);
  const raw = await ctx.env.VAYU_KV.get(`auth:user:${userId}`);
  if (!raw) return err('User not found', 404);
  const user: StoredUser = JSON.parse(raw);
  // Users live in KV, which can't share a database batch: the snapshot is saved
  // first, so a delete never happens without it. Full user (incl. password hash)
  // so an admin undo fully restores the login.
  await ctx.env.VAYU_DB.batch(await archiveStmts(ctx.env.VAYU_DB, session, 'user', userId, `User "${user.name}" (${user.email})`, user));
  await ctx.env.VAYU_KV.delete(`auth:user:${userId}`);
  await ctx.env.VAYU_KV.delete(`auth:email:${user.email}`);
  const countRaw = await ctx.env.VAYU_KV.get('auth:count');
  if (countRaw) await ctx.env.VAYU_KV.put('auth:count', String(Math.max(0, Number.parseInt(countRaw, 10) - 1)));
  await logActivity(ctx.env.VAYU_DB, session.userId, session.name, 'deleted', 'user', userId, `Deleted user "${user.name}" (${user.email})`);
  // Every device they're signed in on is signed out, and open hub
  // connections close immediately.
  await forgetAllDevices(ctx.env.VAYU_KV, userId);
  revokeHubAsync(ctx, userId);
  return json({ success: true });
}

/** A new email for a user, moving the email index; refused if another user has it. */
async function changeUserEmail(kv: KVNamespace, userId: string, current: string, requested: string | undefined): Promise<{ email: string } | Response> {
  const email = requested ? requested.toLowerCase().trim() : current;
  if (email === current) return { email };
  const holder = await kv.get(`auth:email:${email}`);
  if (holder && holder !== userId) return err('A user with this email already exists', 409);
  await kv.delete(`auth:email:${current}`);
  await kv.put(`auth:email:${email}`, userId);
  return { email };
}

/** A new role for a user: it must exist, and an admin can't take their own admin role away. */
async function changeUserRole(kv: KVNamespace, session: SessionData, userId: string, current: string, requested: string | undefined): Promise<{ role: string } | Response> {
  if (requested === undefined || requested === current) return { role: current };
  const roles = await getRoles(kv);
  if (!roles.some(r => r.id === requested)) return err('That role does not exist', 400);
  if (userId === session.userId && current === ADMIN_ROLE_ID) return err("You can't remove your own admin role", 400);
  return { role: requested };
}

async function handleAuthUsersUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (session.role !== 'admin') return err('Forbidden', 403);
  const userId = ctx.path.slice('/auth/users/'.length);
  const raw = await ctx.env.VAYU_KV.get(`auth:user:${userId}`);
  if (!raw) return err('User not found', 404);
  const existing: StoredUser = JSON.parse(raw);
  const editBody = await ctx.request.json();
  const { name, email, role, password, storeId, maxDevices } = editBody as {
    name?: string; email?: string; role?: string; password?: string; storeId?: string; maxDevices?: unknown;
  };
  const editLimit = parseMaxDevices(maxDevices);
  if (!editLimit.ok) return err('Max devices must be a whole number from 1 to 10');
  const emailChange = await changeUserEmail(ctx.env.VAYU_KV, userId, existing.email, email);
  if (emailChange instanceof Response) return emailChange;
  const newEmail = emailChange.email;
  const roleChange = await changeUserRole(ctx.env.VAYU_KV, session, userId, existing.role, role);
  if (roleChange instanceof Response) return roleChange;
  const resolvedRole = roleChange.role;
  if (password && password.length < MIN_PASSWORD_LENGTH) return err(PASSWORD_TOO_SHORT);
  const updated: StoredUser = {
    ...existing,
    name: name || existing.name,
    email: newEmail,
    role: resolvedRole,
    storeId: typeof storeId === 'string' ? storeId : existing.storeId,
    hashedPassword: password ? await hashPassword(password) : existing.hashedPassword,
  };
  if (editLimit.value === null) delete updated.maxDevices;
  else if (editLimit.value !== undefined) updated.maxDevices = editLimit.value;
  await ctx.env.VAYU_KV.put(`auth:user:${userId}`, JSON.stringify(updated));
  await endOtherSessions(ctx, session, userId, !!password);
  // A lower limit (or a role change away from admin) applies right away.
  if (deviceLimit(updated) !== deviceLimit(existing)) {
    const signedOut = await enforceDeviceLimit(ctx.env.VAYU_KV, updated);
    if (signedOut > 0) revokeHubAsync(ctx, userId);
  }
  await logActivity(ctx.env.VAYU_DB, session.userId, session.name, 'updated', 'user', userId, `Updated user "${updated.name}" (${updated.email})`);
  const pub = stripPassword(updated);
  pub.deviceLimit = deviceLimit(updated);
  pub.devices = await listDevices(ctx.env.VAYU_KV, userId);
  return json(pub);
}

/** A new password ends that person's other sessions (a security change); the admin's own stays. */
async function endOtherSessions(ctx: Ctx, session: SessionData, userId: string, passwordChanged: boolean): Promise<void> {
  if (!passwordChanged) return;
  const keep = userId === session.userId ? bearerToken(ctx.request) : null;
  if (await signOutDevices(ctx.env.VAYU_KV, userId, keep, undefined, 'signed-out-by-admin') > 0) revokeHubAsync(ctx, userId);
}

// ── Roles (admin only) ─────────────────────────────────────────────────────

async function requireAdmin(ctx: Ctx): Promise<SessionData | Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (session.role !== ADMIN_ROLE_ID) return err('Forbidden', 403);
  return session;
}

function readRoleName(value: unknown, roles: RoleDef[], exceptId?: string): { name: string } | Response {
  const name = typeof value === 'string' ? value.trim().slice(0, 40) : '';
  if (!name) return err('Give the role a name', 400);
  if (roles.some(r => r.id !== exceptId && r.name.toLowerCase() === name.toLowerCase())) {
    return err('A role with that name already exists', 409);
  }
  return { name };
}

async function handleRolesList(ctx: Ctx): Promise<Response> {
  const session = await requireAdmin(ctx);
  if (session instanceof Response) return session;
  return json(await getRoles(ctx.env.VAYU_KV));
}

async function handleRolesCreate(ctx: Ctx): Promise<Response> {
  const session = await requireAdmin(ctx);
  if (session instanceof Response) return session;
  const body = await ctx.request.json() as { name?: unknown; permissions?: unknown };
  const roles = await getRoles(ctx.env.VAYU_KV);
  const read = readRoleName(body.name, roles);
  if (read instanceof Response) return read;
  const role: RoleDef = {
    id: `role_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`,
    name: read.name,
    permissions: normalizePermissions(body.permissions),
  };
  await saveRoles(ctx.env.VAYU_KV, [...roles, role]);
  logEntityChange(ctx, session, 'created', 'role', role.id, `Created role "${role.name}"`);
  return json(role, 201);
}

async function handleRolesUpdate(ctx: Ctx): Promise<Response> {
  const session = await requireAdmin(ctx);
  if (session instanceof Response) return session;
  const roleId = ctx.path.slice('/auth/roles/'.length);
  if (roleId === ADMIN_ROLE_ID) return err('The Admin role always has full access and can’t be changed', 400);
  const roles = await getRoles(ctx.env.VAYU_KV);
  const existing = roles.find(r => r.id === roleId);
  if (!existing) return err('Role not found', 404);
  const body = await ctx.request.json() as { name?: unknown; permissions?: unknown };
  const read = body.name === undefined ? { name: existing.name } : readRoleName(body.name, roles, roleId);
  if (read instanceof Response) return read;
  const updated: RoleDef = {
    ...existing,
    name: read.name,
    permissions: body.permissions === undefined ? existing.permissions : normalizePermissions(body.permissions),
  };
  await saveRoles(ctx.env.VAYU_KV, roles.map(r => (r.id === roleId ? updated : r)));
  logEntityChange(ctx, session, 'updated', 'role', roleId, `Updated role "${updated.name}"`);
  return json(updated);
}

async function handleRolesDelete(ctx: Ctx): Promise<Response> {
  const session = await requireAdmin(ctx);
  if (session instanceof Response) return session;
  const roleId = ctx.path.slice('/auth/roles/'.length);
  const roles = await getRoles(ctx.env.VAYU_KV);
  const role = roles.find(r => r.id === roleId);
  if (!role) return err('Role not found', 404);
  if (role.builtIn) return err('Built-in roles can’t be deleted', 400);
  // Refuse while anyone still has it: they'd silently lose all access.
  const members = (await userRecords(ctx.env)).filter(u => u.role === roleId).length;
  if (members > 0) {
    return err(`${members} ${members === 1 ? 'person has' : 'people have'} this role. Move them to another role first.`, 409);
  }
  await saveRoles(ctx.env.VAYU_KV, roles.filter(r => r.id !== roleId));
  logEntityChange(ctx, session, 'deleted', 'role', roleId, `Deleted role "${role.name}"`);
  return json({ success: true });
}

async function handleAuthPresence(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  return json(await combinedPresence(ctx));
}

async function handleAuthPresenceHeartbeat(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await setPresence(ctx.env.VAYU_KV, session.userId);
  return json({ success: true });
}

async function handleAuthPresenceOffline(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await ctx.env.VAYU_KV.delete(`presence:${session.userId}`);
  return json({ success: true });
}

// ── Activity log route handlers ─────────────────────────────────────────────

async function handleActivityLogsList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (!await sessionCan(ctx, session, 'activity', 'view')) return err('Forbidden', 403);
  const limit = Math.min(Number.parseInt(ctx.url.searchParams.get('limit') || '100', 10), 500);
  const results = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM activity_logs ORDER BY timestamp DESC LIMIT ?'
  ).bind(limit).all();
  const logs = (results.results || []).map((row): ActivityLog => ({
    id: row.id as string,
    userId: row.user_id as string,
    userName: row.user_name as string,
    action: row.action as string,
    entity: row.entity as string,
    entityId: row.entity_id as string,
    details: row.details as string,
    timestamp: row.timestamp as number,
  }));
  return json(logs);
}

async function handleActivityLogsCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  // The server records activity itself as things change; the app never
  // posts here. Letting anyone write entries would let them pad or muddy
  // the history, so only an admin may add one by hand.
  if (session.role !== ADMIN_ROLE_ID) return err('Activity is recorded automatically', 403);
  const body = await ctx.request.json();
  const { action, entity, entityId, details } = body as {
    action?: string; entity?: string; entityId?: string; details?: string;
  };
  if (!action || !entity) return err('action and entity are required');
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  await logActivity(ctx.env.VAYU_DB, session.userId, session.name, text(action, 100), text(entity, 50), text(entityId, 128), text(details, 2000));
  return json({ success: true }, 201);
}

// ── Upload & file route handlers ────────────────────────────────────────────

async function handleUpload(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const formData = await ctx.request.formData();
  const file = formData.get('file') as FormField;
  if (!file || typeof file === 'string') return err('No file provided');
  if (file.size > 100 * 1024 * 1024) return err('File too large (max 100MB)');
  // The type is judged from the file's own bytes, not from what the browser
  // claims (see fileTypes.ts): a file that would run in a browser must never
  // be stored as something that is shown.
  const head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
  const ext = safeExtension(file.name);
  const key = `uploads/${session.userId}/${Date.now()}-${crypto.randomUUID()}${ext ? '.' + ext : ''}`;
  await ctx.env.VAYU_R2.put(key, file.stream(), {
    httpMetadata: { contentType: storedContentType(file.type, head) },
  });

  // Optional small preview generated client-side, stored alongside the
  // original under a derivable key so grids can load it without schema changes.
  // Only a real image is accepted as one.
  const thumb = formData.get('thumb') as FormField;
  if (thumb && typeof thumb !== 'string') {
    const thumbHead = new Uint8Array(await thumb.slice(0, SNIFF_BYTES).arrayBuffer());
    if (isRasterImage(thumbHead)) {
      await ctx.env.VAYU_R2.put(`${key}__thumb`, thumb.stream(), {
        httpMetadata: { contentType: storedContentType(thumb.type, thumbHead) },
      });
    }
  }

  return json({ key, url: fileUrl(ctx.env, key), thumbUrl: fileUrl(ctx.env, `${key}__thumb`) });
}

async function handleFileGet(ctx: Ctx): Promise<Response> {
  const key = decodeURIComponent(ctx.path.slice('/files/'.length));
  // The original app sees the whole bucket; organizations' files are theirs alone.
  if (!key || (!ctx.env.ORG_ID && key.startsWith('orgs/'))) return err('File not found', 404);
  // An unguessable R2 key is not authorization — require the
  // file capability cookie (img/PDF flows) or a bearer session (fetch flows).
  if (!(await fileAccessAllowed(ctx))) {
    return err('Unauthorized', 401);
  }
  let obj = await ctx.env.VAYU_R2.get(key);
  // Thumbnail requested but none exists (older uploads): serve the original.
  let previewStandIn = false;
  if (!obj && key.endsWith('__thumb')) {
    obj = await ctx.env.VAYU_R2.get(key.slice(0, -'__thumb'.length));
    previewStandIn = !!obj;
  }
  if (!obj) return err('File not found', 404);
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  // Never let a stored file run as the app: whatever type it was saved
  // under (older uploads kept the uploader's claim), only images, PDFs and
  // plain text are shown; everything else downloads inside a sandbox.
  const how = delivery(obj.httpMetadata?.contentType);
  headers.set('Content-Type', how.contentType);
  headers.set('Content-Disposition', `${how.disposition}; filename="${downloadName(key)}"`);
  headers.set('X-Content-Type-Options', 'nosniff');
  if (how.csp) headers.set('Content-Security-Policy', how.csp);
  // Private: this browser may reuse it, no shared cache may. Repeat views
  // then cost no Worker request, no R2 read and no CPU.
  headers.set('Cache-Control', fileCacheHeaders(previewStandIn));
  // The app's saved photos (sw.js) keep a stand-in only as long as the browser would.
  if (previewStandIn) headers.set('X-Preview-Stand-In', '1');
  headers.set('Access-Control-Allow-Origin', '*');
  return new Response(obj.body, { status: 200, headers });
}

// ── Who may change a stored file ─────────────────────────────────────────────
// Uploads live under uploads/<uploaderId>/. Nothing else in the bucket (the
// platform logo, for one) can be removed or overwritten through these routes.

const UPLOADS_PREFIX = 'uploads/';

const isUploadKey = (key: string) => key.startsWith(UPLOADS_PREFIX) && !key.includes('..');
const ownsUpload = (session: SessionData, key: string) => key.startsWith(`${UPLOADS_PREFIX}${session.userId}/`);

/**
 * Removing an upload: its uploader, an admin, or, for a photo an artwork
 * shows, anyone who may edit the inventory (artwork photos are shared work:
 * removing one from an artwork someone else photographed is part of editing it).
 */
async function mayRemoveUpload(ctx: Ctx, session: SessionData, key: string): Promise<boolean> {
  if (!isUploadKey(key)) return false;
  if (session.role === ADMIN_ROLE_ID || ownsUpload(session, key)) return true;
  if (!(await sessionCan(ctx, session, 'inventory', 'edit'))) return false;
  // Only a photo an artwork shows, not someone's chat attachment or PDF. Either address form: /api/files/ or /api/o/<id>/files/.
  return !!(await ctx.env.VAYU_DB.prepare('SELECT 1 FROM artworks WHERE instr(image_urls, ?) > 0 LIMIT 1').bind(`/files/${key}"`).first());
}

/**
 * GET /cutouts/<key>: an uploaded photo without its background, for catalog
 * PDFs. Made once by Cloudflare Images (BiRefNet), then kept beside the photo.
 * On any failure the app cuts the photo out on the device instead
 * (services/imageCutoutService.ts).
 */
async function handleCutoutGet(ctx: Ctx): Promise<Response> {
  const key = decodeURIComponent(ctx.path.slice('/cutouts/'.length));
  if (!isUploadKey(key) || /__(thumb|cutout)$/.test(key)) return err('File not found', 404);
  if (!(await fileAccessAllowed(ctx))) return err('Unauthorized', 401);
  const headers = { 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': fileCacheHeaders() };
  const saved = await ctx.env.VAYU_R2.get(`${key}__cutout`);
  if (saved) return new Response(saved.body, { headers });

  if (!ctx.env.IMAGES) return err('Cutouts are not set up here', 503);
  // Limited here, not in rateLimits.ts: only making one costs anything, and a big catalog reads many saved ones.
  if (!(await underLimit(ctx.env.COSTLY_ORG_LIMITER, `cutout:o:${ctx.env.ORG_ID ?? 'original'}`))) {
    return tooMany('Too many of these in a short time. Wait a minute and try again.');
  }
  const photo = await ctx.env.VAYU_R2.get(key);
  if (!photo) return err('File not found', 404);
  try {
    // 2000px: over 240 dpi in the catalog's photo box.
    const made = await ctx.env.IMAGES.input(photo.body)
      .transform({ segment: 'foreground', width: 2000, height: 2000, fit: 'scale-down' })
      .output({ format: 'image/webp', quality: 90 });
    const cutout = await made.response().arrayBuffer();
    ctx.execCtx.waitUntil(ctx.env.VAYU_R2.put(`${key}__cutout`, cutout, { httpMetadata: { contentType: 'image/webp' } })
      .catch(e => console.error('Saving a cutout failed:', e)));
    return new Response(cutout, { headers });
  } catch (e) {
    console.error('Cutout failed:', e);
    return err('Could not remove the background', 502);
  }
}

// Backfill support: originals uploaded before thumbnails existed. Each person
// sees (and backfills) only their own uploads; an admin sees all of them.
async function handleFilesMissingThumbs(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const prefix = session.role === ADMIN_ROLE_ID ? UPLOADS_PREFIX : `${UPLOADS_PREFIX}${session.userId}/`;

  const originals: string[] = [];
  const thumbs = new Set<string>();
  let cursor: string | undefined;
  do {
    const res = await ctx.env.VAYU_R2.list({ prefix, cursor, limit: 1000 }); // NOSONAR: each page needs the previous page's cursor
    for (const obj of res.objects) {
      if (obj.key.endsWith('__thumb')) thumbs.add(obj.key);
      else if (!obj.key.endsWith('__cutout')) originals.push(obj.key);
    }
    cursor = res.truncated ? res.cursor : undefined;
  } while (cursor);

  const missing = originals.filter(k => !thumbs.has(`${k}__thumb`));
  return json({ missing });
}

async function handleThumbBackfillUpload(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const formData = await ctx.request.formData();
  const key = formData.get('key');
  const thumb = formData.get('thumb') as FormField;
  if (!key || typeof key !== 'string' || !thumb || typeof thumb === 'string') {
    return err('key and thumb are required');
  }
  // Only the uploader (or an admin) may replace a file's thumbnail.
  if (!isUploadKey(key) || (session.role !== ADMIN_ROLE_ID && !ownsUpload(session, key))) {
    return err('You can only add thumbnails to your own files', 403);
  }
  // Only attach thumbnails to files that actually exist, and only images.
  const original = await ctx.env.VAYU_R2.head(key);
  if (!original) return err('File not found', 404);
  const thumbHead = new Uint8Array(await thumb.slice(0, SNIFF_BYTES).arrayBuffer());
  if (!isRasterImage(thumbHead)) return err('A thumbnail must be an image');
  await ctx.env.VAYU_R2.put(`${key}__thumb`, thumb.stream(), {
    httpMetadata: { contentType: storedContentType(thumb.type, thumbHead) },
  });
  return json({ success: true });
}

async function handleFileDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const key = decodeURIComponent(ctx.path.slice('/files/'.length));
  if (!key) return err('File not found', 404);
  if (!(await mayRemoveUpload(ctx, session, key))) return err("You can't remove this file", 403);
  const obj = await ctx.env.VAYU_R2.head(key);
  if (!obj) return err('File not found', 404);
  // Delete the thumbnail and cutout too (no-op when none exists).
  await ctx.env.VAYU_R2.delete([key, `${key}__thumb`, `${key}__cutout`]);
  return json({ success: true });
}

// ── Messaging route handlers ────────────────────────────────────────────────

/**
 * A conversation's members, privacy and creator, or null when there is no
 * such conversation. Every read or change of a single conversation checks
 * this: knowing its id is not permission (ids used to be a bare timestamp, so
 * they could be guessed). SELECT * keeps working before the private-room
 * columns exist.
 */
async function conversationAccess(db: D1Database, id: string): Promise<RoomAccess | null> {
  const row = await db.prepare('SELECT * FROM conversations WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return row ? roomAccessOf(row) : null;
}

/** Members may use a conversation; admins may use any except a private room they are not in. */
function inConversation(session: SessionData, room: RoomAccess): boolean {
  return mayUseConversation(session.userId, session.role === ADMIN_ROLE_ID, room);
}

/** Rename, change members, delete: for a private room, only its managers (privateRooms.ts). */
function managesConversation(session: SessionData, room: RoomAccess): boolean {
  return mayManageRoom(session.userId, session.role === ADMIN_ROLE_ID, room);
}

const NOT_A_MANAGER = "Only the room's creator or an admin in it can change this private room";

const NOT_A_MEMBER = 'You are not part of this conversation';

async function handleConversationsList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const showAll = ctx.url.searchParams.get('all') === 'true' && session.role === 'admin';
  const results = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM conversations ORDER BY is_pinned DESC, last_message_time DESC'
  ).all();
  const rows = results.results || [];
  const convos = rows.map(rowToConversation);
  // Admin advance view: every conversation except private rooms the admin is
  // not in; otherwise the user's own conversations.
  if (showAll) return json(convos.filter(c => !c.isPrivate || c.participantIds.includes(session.userId)));
  return json(convos.filter(c => c.participantIds.includes(session.userId)));
}

/** A new conversation's id and members: a sane id, and the writer among its members (admins excepted). */
function conversationShapeProblem(session: SessionData, conv: { id?: unknown; participantIds?: unknown }): Response | null {
  if (!conv.id || !conv.participantIds) return err('id and participantIds are required');
  if (typeof conv.id !== 'string' || conv.id.length > 128) return err('Invalid conversation id');
  const members = Array.isArray(conv.participantIds) ? conv.participantIds : null;
  if (!members || (!members.includes(session.userId) && session.role !== ADMIN_ROLE_ID)) {
    return err('You can only start chats you are part of', 403);
  }
  return null;
}

/**
 * A private room is created by an admin, as a group they are in. Once it
 * exists, it stays private with the same creator, and only its managers
 * may write it again (privateRooms.ts).
 */
function privateRoomProblem(
  session: SessionData, conv: { isGroup?: unknown; participantIds: string[] },
  existing: Awaited<ReturnType<typeof conversationAccess>>, isPrivate: boolean,
): Response | null {
  if (existing) return existing.isPrivate && !managesConversation(session, existing) ? err(NOT_A_MANAGER, 403) : null;
  if (!isPrivate) return null;
  if (session.role !== ADMIN_ROLE_ID) return err('Only admins can create private rooms', 403);
  if (!conv.isGroup) return err('A private room is a group conversation');
  if (!conv.participantIds.includes(session.userId)) return err('You must be in the private room you create');
  return null;
}

async function handleConversationsCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const conv = body as any;
  const shapeProblem = conversationShapeProblem(session, conv);
  if (shapeProblem) return shapeProblem;
  // This is an upsert, so an id that already exists belongs to that
  // conversation: only its own members may write it again (a retried
  // create). Anyone else would replace it and make themselves a member.
  const existing = await conversationAccess(ctx.env.VAYU_DB, conv.id);
  if (existing && !inConversation(session, existing)) return err(NOT_A_MEMBER, 403);
  const isPrivate = existing ? existing.isPrivate : conv.isPrivate === true;
  const privateProblem = privateRoomProblem(session, conv, existing, isPrivate);
  if (privateProblem) return privateProblem;
  const createdBy = existing ? existing.createdBy : session.userId;
  await ensurePrivateRoomColumns(ctx.env.VAYU_DB);
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  // Conversation write + change-log row commit atomically.
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `INSERT OR REPLACE INTO conversations
       (id, participant_ids, participant_names, last_message, last_message_time,
        unread_count, title, reason, note, is_group, group_name, is_pinned, is_archived, created_at,
        is_private, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      conv.id,
      JSON.stringify(conv.participantIds),
      JSON.stringify(conv.participantNames || []),
      conv.lastMessage || '',
      conv.lastMessageTime || Date.now(),
      conv.unreadCount || 0,
      conv.title || null,
      conv.reason || null,
      conv.note || null,
      conv.isGroup ? 1 : 0,
      conv.groupName || null,
      conv.isPinned ? 1 : 0,
      conv.isArchived ? 1 : 0,
      Date.now(),
      isPrivate ? 1 : 0,
      createdBy,
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'conversation', conv.id, 'put',
      { scope: conversationScope(conv.participantIds, isPrivate), actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'conversation', id: conv.id, op: 'put', conversationId: conv.id }]);
  return json({ ...conv, isPrivate, createdBy: createdBy ?? undefined }, 201);
}

async function handleConversationsUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const convId = ctx.path.slice('/conversations/'.length);
  const current = await ctx.env.VAYU_DB.prepare('SELECT * FROM conversations WHERE id = ?').bind(convId).first<Record<string, unknown>>();
  if (!current) return err('Conversation not found', 404);
  const room = roomAccessOf(current);
  if (!inConversation(session, room)) return err(NOT_A_MEMBER, 403);
  const body = await ctx.request.json();
  const conv = body as any;
  let participantIds: string[] = Array.isArray(conv.participantIds) ? conv.participantIds : room.members;
  // Members pin, archive and bump the last message through this route too.
  // In a private room only its managers may change who is in it or its name:
  // for everyone else those fields stay as stored. Privacy and creator are
  // never changed here.
  if (room.isPrivate && !managesConversation(session, room)) {
    participantIds = room.members;
    let storedNames: unknown = [];
    try { storedNames = JSON.parse(text(current.participant_names) || '[]'); } catch { /* malformed row */ }
    conv.participantNames = storedNames;
    conv.groupName = current.group_name ?? undefined;
  }
  if (room.isPrivate) conv.isGroup = true;
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `UPDATE conversations SET
         participant_ids = ?, participant_names = ?, last_message = ?,
         last_message_time = ?, unread_count = ?, title = ?, reason = ?,
         note = ?, is_group = ?, group_name = ?, is_pinned = ?, is_archived = ?
       WHERE id = ?`
    ).bind(
      JSON.stringify(participantIds),
      JSON.stringify(conv.participantNames || []),
      conv.lastMessage || '',
      conv.lastMessageTime || Date.now(),
      conv.unreadCount || 0,
      conv.title || null,
      conv.reason || null,
      conv.note || null,
      conv.isGroup ? 1 : 0,
      conv.groupName || null,
      conv.isPinned ? 1 : 0,
      conv.isArchived ? 1 : 0,
      convId
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'conversation', convId, 'put',
      { scope: conversationScope(participantIds, room.isPrivate), actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'conversation', id: convId, op: 'put', conversationId: convId }]);
  return json({ ...conv, participantIds, isPrivate: room.isPrivate, createdBy: room.createdBy ?? undefined });
}

async function handleConversationsDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const convId = ctx.path.slice('/conversations/'.length);
  const conv = await ctx.env.VAYU_DB.prepare('SELECT * FROM conversations WHERE id = ?').bind(convId).first<Record<string, unknown>>();
  const room = conv ? roomAccessOf(conv) : null;
  if (room) {
    if (!inConversation(session, room)) return err(NOT_A_MEMBER, 403);
    if (!managesConversation(session, room)) return err(NOT_A_MANAGER, 403);
  }
  const isPrivate = room?.isPrivate ?? false;
  const msgRows = (await ctx.env.VAYU_DB.prepare(
    'SELECT id FROM messages WHERE conversation_id = ?'
  ).bind(convId).all<{ id: string }>()).results ?? [];
  const msgCount = { n: msgRows.length };
  const messageIds = msgRows.map(r => r.id);
  let participants: string[] = [];
  try { participants = conv ? JSON.parse((conv as Record<string, unknown>).participant_ids as string) : []; } catch { /* malformed row */ }
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  const label = conv ? text(conv.group_name) || text(conv.title) || 'conversation' : '';
  // The archive is for admins, who must not see into a private room: nothing of it is kept.
  const snapshot = conv && !isPrivate
    ? await archiveStmts(ctx.env.VAYU_DB, session, 'conversation', convId, `Conversation "${label}" (${msgCount.n} messages)`, { conversation: conv, messageCount: msgCount.n })
    : [];
  // Conversation delete, its messages, its undo snapshot and every tombstone commit atomically.
  await ctx.env.VAYU_DB.batch([
    ...snapshot,
    ctx.env.VAYU_DB.prepare('DELETE FROM messages WHERE conversation_id = ?').bind(convId),
    ctx.env.VAYU_DB.prepare('DELETE FROM conversations WHERE id = ?').bind(convId),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'conversation', convId, 'delete',
      { scope: conversationScope(participants, isPrivate), actorId: session.userId }),
    ...changeLogStmts(ctx.env.VAYU_DB, ctx.env, 'message', messageIds, 'delete',
      { scope: conversationScope(participants, isPrivate), actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [
    { entity: 'conversation', id: convId, op: 'delete', conversationId: convId },
    ...messageIds.map(id => ({ entity: 'message', id, op: 'delete' as const, conversationId: convId })),
  ]);
  if (conv && isPrivate) {
    // The activity log is for admins too: it names no private room.
    logEntityChange(ctx, session, 'deleted', 'conversation', convId, 'Deleted a private room');
  } else if (conv) {
    logEntityChange(ctx, session, 'deleted', 'conversation', convId, `Deleted conversation "${label}" (${msgCount.n} messages)`);
  }
  return json({ success: true });
}

async function handleMessagesList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const conversationId = ctx.url.searchParams.get('conversationId');
  const showAll = ctx.url.searchParams.get('all') === 'true' && session.role === 'admin';
  let results;
  if (conversationId) {
    const room = await conversationAccess(ctx.env.VAYU_DB, conversationId);
    if (!room) return json([]);
    if (!inConversation(session, room)) return err(NOT_A_MEMBER, 403);
    results = await ctx.env.VAYU_DB.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? ORDER BY timestamp ASC'
    ).bind(conversationId).all();
  } else if (showAll) {
    // Admin advance view: every message except those in private rooms the
    // admin is not in (messages whose chat is gone stay visible, as before).
    await ensurePrivateRoomColumns(ctx.env.VAYU_DB);
    results = await ctx.env.VAYU_DB.prepare(
      `SELECT m.* FROM messages m LEFT JOIN conversations c ON c.id = m.conversation_id
       WHERE c.id IS NULL OR IFNULL(c.is_private, 0) = 0
          OR EXISTS (SELECT 1 FROM json_each(c.participant_ids) p WHERE p.value = ?)
       ORDER BY m.timestamp ASC`
    ).bind(session.userId).all();
  } else {
    // Fetch all messages for conversations the user is part of
    results = await fetchUserMessages(ctx, session.userId);
  }
  const messages = (results.results || []).map(rowToMessage);
  return json(messages);
}

async function fetchUserMessages(ctx: Ctx, userId: string): Promise<{ results: any[] }> {
  const convResults = await ctx.env.VAYU_DB.prepare('SELECT id, participant_ids FROM conversations').all();
  const convRows = convResults.results || [];
  const userConvIds = convRows
    .filter(r => {
      try { return JSON.parse(r.participant_ids as string).includes(userId); }
      catch { return false; }
    })
    .map(r => r.id as string);
  if (userConvIds.length === 0) return { results: [] };
  const placeholders = userConvIds.map(() => '?').join(',');
  return await ctx.env.VAYU_DB.prepare(
    `SELECT * FROM messages WHERE conversation_id IN (${placeholders}) ORDER BY timestamp ASC`
  ).bind(...userConvIds).all();
}

async function handleMessagesCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const msg = body as any;
  if (!msg.id || !msg.conversationId) return err('id and conversationId are required');
  // The chat must exist and the sender must be in it. Messages used to be
  // stored into missing chats (or chats the sender wasn't part of), then
  // never returned to anyone, so they silently vanished from the app.
  const room = await conversationAccess(ctx.env.VAYU_DB, msg.conversationId);
  if (!room) return err('This chat no longer exists on the server — start a new one', 404);
  if (!inConversation(session, room)) return err("You're not a member of this chat", 403);
  const members = room.members;
  const scope = conversationScope(members, room.isPrivate);
  // Sender is whoever is signed in — never trust the id the app sends.
  msg.senderId = session.userId;
  msg.senderName = session.name;
  // Detect re-syncs/migrations of existing messages so they don't re-notify.
  const alreadyExists = await ctx.env.VAYU_DB.prepare(
    'SELECT 1 FROM messages WHERE id = ?'
  ).bind(msg.id).first();
  const lastMsgPreview = chatListPreview(msg.attachment, msg.text);
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ensureMessageColumns(ctx.env.VAYU_DB);
  // Message insert, conversation bump and both change-log rows commit atomically.
  await ctx.env.VAYU_DB.batch([
    // An upsert, not INSERT OR REPLACE: a re-sent message keeps its read
    // receipts and reactions (messageReceipts.ts), which REPLACE would wipe.
    // A late re-send never brings back the old words of an edited or deleted
    // message, and keeps created_at (the server's clock the edit/delete windows run on).
    ctx.env.VAYU_DB.prepare(
      `INSERT INTO messages
       (id, conversation_id, sender_id, sender_name, text, tags, timestamp,
        status, reply_to, attachment, created_at, forwarded)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         conversation_id = excluded.conversation_id, sender_id = excluded.sender_id,
         sender_name = excluded.sender_name, text = excluded.text, tags = excluded.tags,
         timestamp = excluded.timestamp, status = excluded.status, reply_to = excluded.reply_to,
         attachment = excluded.attachment, forwarded = excluded.forwarded
       WHERE messages.edited_at IS NULL AND messages.deleted_at IS NULL`
    ).bind(
      msg.id,
      msg.conversationId,
      msg.senderId,
      msg.senderName || '',
      msg.text || '',
      JSON.stringify(msg.tags || []),
      msg.timestamp || Date.now(),
      msg.status || 'sent',
      msg.replyTo ? JSON.stringify(msg.replyTo) : null,
      msg.attachment ? JSON.stringify(msg.attachment) : null,
      Date.now(),
      msg.forwarded ? 1 : null
    ),
    ctx.env.VAYU_DB.prepare(
      `UPDATE conversations SET last_message = ?, last_message_time = ? WHERE id = ?`
    ).bind(lastMsgPreview, msg.timestamp || Date.now(), msg.conversationId),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'message', msg.id, 'put',
      { scope, actorId: session.userId }),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'conversation', msg.conversationId, 'put',
      { scope, actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [
    { entity: 'message', id: msg.id, op: 'put', conversationId: msg.conversationId },
    { entity: 'conversation', id: msg.conversationId, op: 'put', conversationId: msg.conversationId },
  ]);

  if (!alreadyExists) {
    ctx.execCtx.waitUntil(notifyConversationMessage(ctx.env, msg, session));
  }

  return json(msg, 201);
}

/** What the chat list shows for a message. */
function chatListPreview(attachment: { type?: string; name?: string } | null | undefined, text: string): string {
  if (!attachment) return text;
  return attachment.type === 'image' ? '📷 Photo' : `📎 ${attachment.name}`;
}

/**
 * PUT /messages/:id/text { text } edits your own message; DELETE /messages/:id
 * deletes it for everyone. A deleted message keeps its place in the thread
 * (shown as "This message was deleted") but loses its words, file and
 * reactions. Its sender, while still in the chat and within the windows in
 * chatReactions.ts (timed by the server's arrival time, not the app's
 * clock); an admin in the chat may also delete anyone's message, any time.
 */
/** An edit's new words, trimmed; a refusal when the body has none. */
async function editedText(request: Request): Promise<string | Response> {
  const body = await request.json().catch(() => null) as { text?: unknown } | null;
  return typeof body?.text === 'string' ? body.text.trim() : err('text is required');
}

/** The chat list's line after an edit or a delete. */
function changedPreview(deleting: boolean, attachment: string | null, text: string): string {
  if (deleting) return '🚫 Message deleted';
  return chatListPreview(attachment ? JSON.parse(attachment) : null, text);
}

async function handleMessageChange(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const deleting = ctx.request.method === 'DELETE';
  const msgId = deleting ? ctx.path.slice('/messages/'.length) : ctx.path.slice('/messages/'.length, -'/text'.length);
  const text = deleting ? '' : await editedText(ctx.request);
  if (text instanceof Response) return text;
  const db = ctx.env.VAYU_DB;
  await ensureMessageColumns(db);
  const row = await db.prepare('SELECT conversation_id, sender_id, timestamp, created_at, attachment, deleted_at FROM messages WHERE id = ?')
    .bind(msgId).first<{ conversation_id: string; sender_id: string; timestamp: number; created_at: number | null; attachment: string | null; deleted_at: number | null }>();
  if (!row || row.deleted_at) return err('This message no longer exists', 404);
  const room = await conversationAccess(db, row.conversation_id);
  if (!room?.members.includes(session.userId)) return err(NOT_A_MEMBER, 403);
  const refusal = messageChangeRefusal(deleting ? 'delete' : 'edit', row.sender_id === session.userId,
    session.role === ADMIN_ROLE_ID, Date.now() - (row.created_at ?? row.timestamp));
  if (refusal) return err(refusal, 403);
  if (!deleting && !text && !row.attachment) return err('A message needs some words');
  const scope = conversationScope(room.members, room.isPrivate);
  const now = Date.now();
  const preview = changedPreview(deleting, row.attachment, text);
  await ensureChangeLogTable(db);
  await db.batch([
    deleting
      ? db.prepare("UPDATE messages SET text = '', tags = '[]', attachment = NULL, reactions = NULL, deleted_at = ?, deleted_by = ? WHERE id = ?").bind(now, session.userId, msgId)
      : db.prepare('UPDATE messages SET text = ?, edited_at = ? WHERE id = ?').bind(text, now, msgId),
    // The chat list's line follows only when this was the chat's latest message.
    db.prepare('UPDATE conversations SET last_message = ? WHERE id = ? AND last_message_time = ?').bind(preview, row.conversation_id, row.timestamp),
    changeLogStmt(db, ctx.env, 'message', msgId, 'put', { scope, actorId: session.userId }),
    changeLogStmt(db, ctx.env, 'conversation', row.conversation_id, 'put', { scope, actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [
    { entity: 'message', id: msgId, op: 'put', conversationId: row.conversation_id },
    { entity: 'conversation', id: row.conversation_id, op: 'put', conversationId: row.conversation_id },
  ]);
  const updated = await db.prepare('SELECT * FROM messages WHERE id = ?').bind(msgId).first<Record<string, unknown>>();
  return json(updated ? rowToMessage(updated) : null);
}

async function handleMessageStatusUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const msgId = ctx.path.slice('/messages/'.length, -'/status'.length);
  const body = await ctx.request.json();
  const { status } = body as { status?: string };
  if (!status) return err('status is required');
  await applyMessageStatus(ctx, session, [msgId], status);
  return json({ success: true });
}

async function handleMessageStatusBatch(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const { messageIds, status } = body as { messageIds?: string[]; status?: string };
  if (!messageIds || !status) return err('messageIds and status are required');
  await applyMessageStatus(ctx, session, messageIds, status);
  return json({ success: true });
}

/**
 * Forward-only status upgrades for chat messages, with the change-log row in
 * the same atomic batch. Idempotent: re-sending an ack changes nothing and
 * announces nothing, so status flows can't loop.
 */
async function applyMessageStatus(ctx: Ctx, session: SessionData, messageIds: string[], status: string): Promise<void> {
  const to = ackStatus(status);
  const ids = uniqueIds(messageIds);
  if (!to || ids.length === 0) return;
  const db = ctx.env.VAYU_DB;
  await ensureChangeLogTable(db);
  await ensurePrivateRoomColumns(db);
  if (to === 'read') {
    // Reads are recorded per person (who read it, and when), so a group
    // shows exactly who has seen each message.
    await ensureMessageColumns(db);
    const pairs = ids.map(id => readReceiptStmts(db, ctx.env, id, session.userId)).filter(p => p !== null);
    if (pairs.length === 0) return;
    const results = await db.batch(pairs.flat());
    queueHubNotify(ctx, changedMessages(results, pairs.length));
    return;
  }
  // Receipts come from conversation participants; admins may act on any
  // conversation except a private room they are not in.
  const who = session.role === ADMIN_ROLE_ID ? { adminId: session.userId } : { memberId: session.userId };
  const results = await db.batch(ids.flatMap(id =>
    statusUpgradeStmts(db, ctx.env, 'messages', id, to, { actorId: session.userId, ...who })));
  // Only rows that actually changed get a change-log entry and a hub signal.
  const events: ChangeEvent[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (const row of (results[i * 2].results ?? []) as { id: string; conversation_id: string }[]) {
      events.push({ entity: 'message', id: row.id, op: 'put', conversationId: row.conversation_id });
    }
  }
  queueHubNotify(ctx, events);
}

/** The messages an (UPDATE … RETURNING, change_log) pair batch changed, as hub events. */
function changedMessages(results: D1Result[], pairs: number): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  for (let i = 0; i < pairs; i++) {
    for (const row of (results[i * 2].results ?? []) as { id: string; conversation_id: string }[]) {
      events.push({ entity: 'message', id: row.id, op: 'put', conversationId: row.conversation_id });
    }
  }
  return events;
}

/**
 * PUT /messages/:id/reaction { emoji } — sets the signed-in person's
 * reaction (one per person, replacing any earlier one); { emoji: null }
 * removes it. Only members of the conversation can react. Answers with the
 * message as it now stands.
 */
async function handleMessageReaction(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const msgId = ctx.path.slice('/messages/'.length, -'/reaction'.length);
  const body = await ctx.request.json().catch(() => null) as { emoji?: unknown } | null;
  const emoji = body?.emoji ?? null;
  if (emoji !== null && !isReactionEmoji(emoji)) return err('That reaction is not available');
  const db = ctx.env.VAYU_DB;
  await ensureMessageColumns(db);
  const row = await db.prepare('SELECT conversation_id FROM messages WHERE id = ?').bind(msgId).first<{ conversation_id: string }>();
  if (!row) return err('This message no longer exists', 404);
  const room = await conversationAccess(db, row.conversation_id);
  // Members only: an admin reading a chat from outside it doesn't react in it.
  if (!room?.members.includes(session.userId)) return err(NOT_A_MEMBER, 403);
  const pair = reactionStmts(db, ctx.env, msgId, session.userId, emoji);
  if (!pair) return err('Your account cannot react here', 400);
  await ensureChangeLogTable(db);
  await ensurePrivateRoomColumns(db); // the change_log scope SQL reads is_private
  const results = await db.batch(pair);
  queueHubNotify(ctx, changedMessages(results, 1));
  const updated = await db.prepare('SELECT * FROM messages WHERE id = ?').bind(msgId).first<Record<string, unknown>>();
  return json(updated ? rowToMessage(updated) : null);
}

/**
 * PUT /inquiry-messages/:id/reaction { emoji | null } — one reaction per
 * person, as on chat messages (messageReceipts.ts). A repeat writes nothing.
 */
async function handleInquiryMessageReaction(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const msgId = ctx.path.slice('/inquiry-messages/'.length, -'/reaction'.length);
  const body = await ctx.request.json().catch(() => null) as { emoji?: unknown } | null;
  const emoji = body?.emoji ?? null;
  if (emoji !== null && !isReactionEmoji(emoji)) return err('That reaction is not available');
  const path = userPath(session.userId);
  if (!path) return err('Your account cannot react here', 400);
  const db = ctx.env.VAYU_DB;
  await ensureColumns(db, 'inquiry_messages');
  await ensureChangeLogTable(db);
  if (!await db.prepare('SELECT 1 FROM inquiry_messages WHERE id = ?').bind(msgId).first()) return err('This message no longer exists', 404);
  const update = emoji === null
    ? db.prepare("UPDATE inquiry_messages SET reactions = json_remove(IFNULL(reactions, '{}'), ?) WHERE id = ? AND json_extract(IFNULL(reactions, '{}'), ?) IS NOT NULL")
      .bind(path, msgId, path)
    : db.prepare("UPDATE inquiry_messages SET reactions = json_set(IFNULL(reactions, '{}'), ?, ?) WHERE id = ? AND json_extract(IFNULL(reactions, '{}'), ?) IS NOT ?")
      .bind(path, emoji, msgId, path, emoji);
  const [changed] = await db.batch([
    update,
    db.prepare("INSERT INTO change_log (workspace_id, entity, entity_id, op, changed_at, actor_id, scope) SELECT ?, 'inquiry_message', ?, 'put', ?, ?, NULL WHERE changes() > 0")
      .bind(workspaceId(ctx.env), msgId, Date.now(), session.userId),
  ]);
  if (changed.meta?.changes) queueHubNotify(ctx, [{ entity: 'inquiry_message', id: msgId, op: 'put' }]);
  const updated = await db.prepare('SELECT * FROM inquiry_messages WHERE id = ?').bind(msgId).first<Record<string, unknown>>();
  return json(updated ? rowToInquiryMessage(updated) : null);
}

/** Receipt batches are bounded so one request's D1 batch stays small. */
const MAX_STATUS_IDS = 100;

/** String ids only, deduplicated and capped. */
function uniqueIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const valid = ids.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 128);
  return [...new Set(valid)].slice(0, MAX_STATUS_IDS);
}

// ── Schema migrations ───────────────────────────────────────────────────────
// Databases created from an older schema.sql lack columns added since. Each
// table's missing columns are added once per isolate, before its first write.

const COLUMN_MIGRATIONS = {
  artworks: {
    artist: "TEXT DEFAULT ''",
    artwork_year: "TEXT DEFAULT ''",
    description_title: "TEXT DEFAULT ''",
    plus_gst: 'INTEGER DEFAULT 0',
    edition: "TEXT DEFAULT ''",
    quantity: 'INTEGER DEFAULT 1',
    stock: 'TEXT', // JSON units by location id (inventory.ts seeds it)
    cost_price: 'REAL DEFAULT 0',
    status_label: "TEXT DEFAULT ''",
    gst_rate: 'REAL DEFAULT 0', // GST % from the inventory rate card; 0 = none chosen
  },
  collections: {
    cover_image_url: "TEXT DEFAULT ''",
  },
  inquiry_messages: {
    reactions: 'TEXT',
  },
  catalogs: {
    pdf_url: 'TEXT',
    source: "TEXT NOT NULL DEFAULT 'generated'",
  },
  events: {
    end_date: 'INTEGER',
    todos: "TEXT NOT NULL DEFAULT '[]'",
    color: 'TEXT',
    locations: "TEXT NOT NULL DEFAULT '[]'",
  },
  inquiries: {
    customer_address: "TEXT DEFAULT ''",
    created_by: "TEXT DEFAULT ''",
    created_by_name: "TEXT DEFAULT ''",
    image_urls: "TEXT DEFAULT '[]'",
    /** When to get back to the client (ms); null when none is set. */
    follow_up_at: 'INTEGER',
  },
} as const;

type MigratedTable = keyof typeof COLUMN_MIGRATIONS;

/**
 * Adds a table's missing columns at most once per isolate, remembering only a
 * finished setup (runSetupOnce). It used to share the in-flight promise with
 * later requests, the pattern that hung GET /catalogs and /events: a request
 * cancelled mid-setup left it unsettled, and every later request awaiting it
 * on that isolate hung.
 */
function ensureColumns(db: D1Database, table: MigratedTable): Promise<void> {
  return runSetupOnce(db, `columns:${table}`, () => addMissingColumns(db, table), JSON.stringify(COLUMN_MIGRATIONS[table]));
}

async function addMissingColumns(db: D1Database, table: MigratedTable): Promise<void> {
  const { results } = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  const existing = new Set(results.map(c => c.name));
  for (const [column, definition] of Object.entries(COLUMN_MIGRATIONS[table])) {
    if (existing.has(column)) continue;
    try {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run(); // NOSONAR: schema steps run one at a time
      // Stock arrives as 1 per piece; one already sold has none left.
      if (table === 'artworks' && column === 'quantity') await db.prepare("UPDATE artworks SET quantity = 0 WHERE status = 'Sold'").run(); // NOSONAR
    } catch (e) {
      // Another isolate may have added it concurrently.
      if (!/duplicate column/i.test((e as Error).message)) throw e;
    }
  }
}

/** Deletes uploaded files (and their thumbnails and cutouts) behind file URLs. */
async function deleteUploadedFiles(r2: R2Bucket, urls: string[]): Promise<void> {
  // The bucket is this organization's own view (orgStorage.ts), so a URL
  // naming another organization can only ever reach this one's files.
  const keys = urls
    .map(fileKeyFromUrl)
    .filter((key): key is string => key !== null)
    .flatMap(key => [key, `${key}__thumb`, `${key}__cutout`]);
  if (keys.length === 0) return;
  try {
    await r2.delete(keys);
  } catch (e) {
    console.error('R2 cleanup failed:', e);
  }
}

/**
 * My Space was removed (2026-12-14) with its Expenses and My Notes: their
 * tables and receipt photos are erased from each workspace on its next
 * request. Safe to delete once every workspace has been used since.
 */
function eraseMySpaceData(env: Pick<Env, 'VAYU_DB' | 'VAYU_R2'>): Promise<void> {
  const db = env.VAYU_DB;
  return runSetupOnce(db, 'mySpaceErased', async () => {
    let receipts: string[] = [];
    try {
      const { results } = await db.prepare("SELECT receipts FROM expenses WHERE receipts <> '[]'").all<{ receipts: string }>();
      receipts = results.flatMap(r => { try { return JSON.parse(r.receipts) as string[]; } catch { return []; } });
    } catch (e) {
      if (!/no such table/i.test((e as Error).message)) throw e;
    }
    const keys = receipts.map(fileKeyFromUrl).filter((k): k is string => k !== null).flatMap(k => [k, `${k}__thumb`]);
    // R2 deletes at most 1000 keys a call; a failure throws, so the erase runs again next time.
    const batches = Array.from({ length: Math.ceil(keys.length / 1000) }, (_, i) => keys.slice(i * 1000, (i + 1) * 1000));
    await Promise.all(batches.map(batch => env.VAYU_R2.delete(batch)));
    await db.prepare('DROP TABLE IF EXISTS expenses').run();
    await db.prepare('DROP TABLE IF EXISTS notes').run();
  });
}

/** Records a create/update/delete in the admin activity log without delaying the response. */
function logEntityChange(ctx: Ctx, session: SessionData, action: string, entity: string, entityId: string, details: string): void {
  ctx.execCtx.waitUntil(logActivity(ctx.env.VAYU_DB, session.userId, session.name, action, entity, entityId, details));
}

// ── Deleted Items archive ───────────────────────────────────────────────────
// Every destructive delete snapshots the record into `deleted_items` so admins
// can audit what was removed, by whom and when (Admin → Deleted).

function ensureDeletedItemsTable(db: D1Database): Promise<void> {
  return runSetupOnce(db, 'deletedItemsTable', () => db.prepare(`
      CREATE TABLE IF NOT EXISTS deleted_items (
        id TEXT PRIMARY KEY,
        entity TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        payload TEXT,
        deleted_at INTEGER NOT NULL DEFAULT 0,
        deleted_by TEXT,
        deleted_by_name TEXT
      )
    `).run().then(() => undefined));
}

/**
 * The snapshot of a record about to be deleted, as statements for the delete's
 * own batch: both commit or neither, so an admin's undo is never lost. Empty
 * when there is nothing to snapshot (the record was already gone).
 */
async function archiveStmts(db: D1Database, session: SessionData, entity: string, entityId: string, summary: string, payload: unknown): Promise<D1PreparedStatement[]> {
  if (!payload) return [];
  await ensureDeletedItemsTable(db);
  return [db.prepare(
    'INSERT INTO deleted_items (id, entity, entity_id, summary, payload, deleted_at, deleted_by, deleted_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(crypto.randomUUID(), entity, entityId, summary, JSON.stringify(payload), Date.now(), session.userId, session.name)];
}

async function handleDeletedItemsList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (session.role !== 'admin') return err('Forbidden', 403);
  await ensureDeletedItemsTable(ctx.env.VAYU_DB);
  const results = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM deleted_items ORDER BY deleted_at DESC LIMIT 200'
  ).all();
  const items = (results.results || []).map((row: Record<string, unknown>) => {
    let payload: unknown = null;
    try { payload = row.payload ? JSON.parse(row.payload as string) : null; } catch { payload = null; }
    return {
      id: row.id as string,
      entity: row.entity as string,
      entityId: row.entity_id as string,
      summary: (row.summary as string) || '',
      payload,
      deletedAt: row.deleted_at as number,
      deletedBy: row.deleted_by as string | undefined,
      deletedByName: (row.deleted_by_name as string) || undefined,
    };
  });
  return json(items);
}

/** Removes R2 files belonging to an archived record — only called on permanent purge. */
async function cleanupArchivedFiles(r2: R2Bucket, entity: string, payload: Record<string, unknown> | null): Promise<void> {
  try {
    if (!payload) return;
    if (entity === 'artwork' && typeof payload.image_urls === 'string') {
      await deleteUploadedFiles(r2, JSON.parse(payload.image_urls || '[]'));
    } else if (entity === 'catalog' && typeof payload.cover_image_url === 'string' && payload.cover_image_url) {
      await deleteUploadedFiles(r2, [payload.cover_image_url]);
    } else if (entity === 'inquiry' && typeof payload.image_urls === 'string') {
      await deleteUploadedFiles(r2, JSON.parse(payload.image_urls || '[]'));
    } else if (entity === 'invoice' && typeof payload.data === 'string') {
      // Photos of items not in the inventory belong to the document alone (`items`: proformas from before Billing).
      const saved = JSON.parse(payload.data || '{}') as { items?: { photoUrls?: unknown }[]; lines?: { photoUrls?: unknown }[] };
      const items = [...(saved.items ?? []), ...(saved.lines ?? [])];
      await deleteUploadedFiles(r2, items.flatMap(i => (Array.isArray(i.photoUrls) ? i.photoUrls.filter((u): u is string => typeof u === 'string') : [])));
    }
  } catch (e) {
    console.error('Failed to clean up archived files:', e);
  }
}

const RESTORABLE_TABLES: Record<string, string> = {
  artwork: 'artworks',
  collection: 'collections',
  catalog: 'catalogs',
  inquiry: 'inquiries',
  event: 'events',
  contact: 'contacts',
  conversation: 'conversations',
  invoice: 'invoices',
};

/** POST /deleted-items/:id/restore — puts an archived record back into its table. Admin only. */
/** An archived row's snapshot, or null when it has none (or it can't be read). */
function archivedPayload(row: Record<string, unknown>): Record<string, unknown> | null {
  if (!row.payload) return null;
  try { return JSON.parse(row.payload as string) as Record<string, unknown>; } catch { return null; }
}

/** Puts back a KV-backed user: the login and the email lookup. A refusal comes back as the response. */
async function restoreArchivedUser(kv: KVNamespace, payload: Record<string, unknown>): Promise<Response | null> {
  const userId = text(payload.id);
  if (!userId || !payload.email) return err('Archived user snapshot is incomplete');
  const emailKey = `auth:email:${text(payload.email)}`;
  if (await kv.get(emailKey)) return err('A user with this email already exists', 409);
  if (await kv.get(`auth:user:${userId}`)) return err('This user already exists', 409);
  await kv.put(`auth:user:${userId}`, JSON.stringify(payload));
  await kv.put(emailKey, userId);
  const countRaw = await kv.get('auth:count');
  await kv.put('auth:count', String((countRaw ? Number.parseInt(countRaw, 10) : 0) + 1));
  return null;
}

/** Puts back a row into its table. A refusal comes back as the response. */
async function restoreArchivedRow(ctx: Ctx, session: SessionData, entity: string, payload: Record<string, unknown>): Promise<Response | null> {
  const table = RESTORABLE_TABLES[entity];
  if (!table) return err(`Cannot restore entity type "${entity}"`);
  const cols = Object.keys(payload).filter(k => typeof payload[k] !== 'object' || payload[k] === null);
  if (cols.length === 0 || !payload.id) return err('Archived snapshot is incomplete');
  if (table === 'artworks') await ensureArtworksReady(ctx);
  const existing = await ctx.env.VAYU_DB.prepare(`SELECT id FROM ${table} WHERE id = ?`).bind(text(payload.id)).first();
  if (existing) return err('An item with this id already exists — restore aborted', 409);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
    ).bind(...cols.map(c => (payload[c] === undefined ? null : payload[c]) as string | number | null)),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, entity, text(payload.id), 'put', { actorId: session.userId }),
  ]);
  // A snapshot from before stock locations: its stock goes to its location now.
  if (table === 'artworks') await seedStock(ctx.env.VAYU_DB, ctx.env.VAYU_KV);
  queueHubNotify(ctx, [{ entity, id: text(payload.id), op: 'put' }]);
  return null;
}

async function handleDeletedItemsRestore(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (session.role !== 'admin') return err('Forbidden', 403);
  await ensureDeletedItemsTable(ctx.env.VAYU_DB);
  const id = ctx.path.slice('/deleted-items/'.length).replace(/\/restore$/, '');
  if (!id) return err('Archived item not found', 404);

  const row = await ctx.env.VAYU_DB.prepare('SELECT * FROM deleted_items WHERE id = ?').bind(id).first();
  if (!row) return err('Archived item not found', 404);
  const entity = row.entity as string;
  const payload = archivedPayload(row);
  if (!payload) return err('Archived item has no restorable snapshot');
  const refused = entity === 'user'
    ? await restoreArchivedUser(ctx.env.VAYU_KV, payload)
    : await restoreArchivedRow(ctx, session, entity, payload);
  if (refused) return refused;

  await ctx.env.VAYU_DB.prepare('DELETE FROM deleted_items WHERE id = ?').bind(id).run();
  logEntityChange(ctx, session, 'updated', entity, text(payload.id) || id, `Restored deleted ${entity} from archive`);
  return json({ success: true });
}

/** How long the person who deleted something can undo it themselves. */
const UNDO_WINDOW_MS = 10 * 60_000;
/** What each undoable record needs: edit access to its section. */
const UNDO_SECTION: Partial<Record<string, SectionId>> = {
  artwork: 'inventory', collection: 'collections', catalog: 'catalogs', inquiry: 'inquiries', event: 'calendar', contact: 'contacts',
};

/**
 * POST /deleted-items/undo { entity, entityId } — the "Undo" after a delete:
 * only the person who deleted it, only within UNDO_WINDOW_MS, and only while
 * they may still edit that section. Older ones stay for an admin to restore.
 */
async function handleDeletedItemsUndo(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json().catch(() => null) as { entity?: unknown; entityId?: unknown } | null;
  const entity = typeof body?.entity === 'string' ? body.entity : '';
  const entityId = typeof body?.entityId === 'string' ? body.entityId.slice(0, 200) : '';
  const section = UNDO_SECTION[entity];
  if (!section || !entityId) return err('This can’t be undone here.');
  if (!(await sessionCan(ctx, session, section, 'edit'))) return err("Your role doesn't have access to this", 403);
  await ensureDeletedItemsTable(ctx.env.VAYU_DB);
  const row = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM deleted_items WHERE entity = ? AND entity_id = ? AND deleted_by = ? AND deleted_at > ? ORDER BY deleted_at DESC LIMIT 1',
  ).bind(entity, entityId, session.userId, Date.now() - UNDO_WINDOW_MS).first();
  if (!row) return err('It’s too late to undo this here. An admin can still restore it from Deleted items.', 404);
  const payload = archivedPayload(row);
  if (!payload) return err('Archived item has no restorable snapshot');
  const refused = await restoreArchivedRow(ctx, session, entity, payload);
  if (refused) return refused;
  await ctx.env.VAYU_DB.prepare('DELETE FROM deleted_items WHERE id = ?').bind(row.id).run();
  logEntityChange(ctx, session, 'updated', entity, entityId, `Undid deleting ${entity}`);
  return json({ success: true });
}

/** Purges archived items: DELETE /deleted-items (all) or DELETE /deleted-items/:id (one). Admin only. */
async function handleDeletedItemsPurge(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (session.role !== 'admin') return err('Forbidden', 403);
  await ensureDeletedItemsTable(ctx.env.VAYU_DB);
  const id = ctx.path.slice('/deleted-items'.length).replace(/^\//, '');
  // Permanent removal: now the uploaded files go too.
  const rows = id
    ? [await ctx.env.VAYU_DB.prepare('SELECT * FROM deleted_items WHERE id = ?').bind(id).first()].filter(r => r !== null)
    : ((await ctx.env.VAYU_DB.prepare('SELECT * FROM deleted_items').all()).results || []);
  await Promise.all((rows as Record<string, unknown>[]).map(row => cleanupArchivedFiles(ctx.env.VAYU_R2, row.entity as string, archivedPayload(row))));
  if (id) {
    await ctx.env.VAYU_DB.prepare('DELETE FROM deleted_items WHERE id = ?').bind(id).run();
    logEntityChange(ctx, session, 'deleted', 'deleted item', id, 'Permanently purged an archived item');
  } else {
    await ctx.env.VAYU_DB.prepare('DELETE FROM deleted_items').run();
    logEntityChange(ctx, session, 'deleted', 'deleted items', '', 'Purged the entire deleted-items archive');
  }
  return json({ success: true });
}

// ── Artwork route handlers ──────────────────────────────────────────────────

async function handleArtworksList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await ensureArtworksReady(ctx);
  const results = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM artworks ORDER BY created_at DESC'
  ).all();
  const costs = await sessionCan(ctx, session, 'costs', 'view');
  const artworks = (results.results || []).map(row => withoutCost(rowToArtwork(row), costs));
  return json(artworks);
}

/** Columns, then stock locations from the old free-text Location (once). */
async function ensureArtworksReady(ctx: Ctx): Promise<void> {
  await ensureColumns(ctx.env.VAYU_DB, 'artworks');
  await ensureStockSeeded(ctx.env.VAYU_DB, ctx.env.VAYU_KV);
}

/** Cost prices only reach people whose role can see them. */
const withoutCost = <T extends { costPrice?: number }>(art: T, costs: boolean): T => {
  if (costs) return art;
  const { costPrice: _hidden, ...rest } = art;
  return rest as T;
};

const LABEL_ID = /^st_[a-z0-9]{4,40}$/;
const sameName = (a: string, b: string) => a.trim().replaceAll(/\s+/g, ' ').toLowerCase() === b.trim().replaceAll(/\s+/g, ' ').toLowerCase();

/**
 * The stock an artwork save leaves: what the app sent, or (an app from before
 * locations, which sends only a quantity) that quantity at its one location.
 * A Sold piece holds none.
 */
async function stockToSave(ctx: Ctx, art: any, stored: Stock | null): Promise<{ stock: Stock; names: string }> {
  const settings = await readInventorySettings(ctx.env.VAYU_KV);
  const sent = cleanStock(art.stock, new Set(settings.locations.map(l => l.id)));
  const qty = stockSent(art.quantity);
  let stock: Stock;
  if (sent) stock = sent;
  else if (stored && (qty === null || Object.keys(stored).length > 1)) stock = stored; // shortcut: an old app's quantity edit of a split piece is ignored; old apps update themselves on reload
  else {
    const at = (stored && Object.keys(stored)[0])
      || settings.locations.find(l => typeof art.location === 'string' && sameName(l.name, art.location))?.id
      || defaultLocation(settings).id;
    const units = qty ?? 1;
    stock = units > 0 ? { [at]: units } : {};
  }
  if (art.status === 'Sold') stock = {};
  return { stock, names: stockLabel(stock, settings, false) };
}

/** Units by location from one stock to another, or null when nothing moved. */
function stockChange(before: Stock, after: Stock): Record<string, number> | null {
  const change: Record<string, number> = {};
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const d = (after[id] ?? 0) - (before[id] ?? 0);
    if (d) change[id] = d;
  }
  return Object.keys(change).length ? change : null;
}

const stockNoteOf = (art: any, fallback: string) => (typeof art.stockNote === 'string' && art.stockNote.trim() ? art.stockNote.trim().slice(0, 200) : fallback);

/** Column values shared by artwork INSERT and UPDATE, in column order. */
function artworkValues(art: any): unknown[] {
  return [
    art.customId || '',
    art.title || '',
    art.artist || '',
    art.artworkYear || '',
    art.descriptionTitle || '',
    art.description || '',
    art.dimensions || '',
    art.medium || '',
    art.status || 'Available',
    art.location || '',
    art.price || 0,
    art.plusGst ? 1 : 0,
    editionColumn(art.edition),
    JSON.stringify(art.imageUrls || []),
  ];
}

/** The artwork's GST % as sent, or 0 (none). */
const gstRateOf = (art: any): number => { const r = cleanGstRate(art.gstRate); return Number.isNaN(r) ? 0 : r; };

/** Units in stock as sent, or null to keep what is stored (older apps don't send it). */
const stockSent = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000 ? v as number : null);

const artworkLabel = (art: { title?: string; customId?: string; id?: string }) =>
  `"${art.title || art.customId || art.id}"`;

async function handleArtworksCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const art = body as any;
  if (!art.id) return err('id is required');
  await ensureArtworksReady(ctx);
  const db = ctx.env.VAYU_DB;
  // Re-syncs of existing artworks shouldn't show up as new in the activity log.
  const alreadyExists = await db.prepare(
    'SELECT stock, cost_price FROM artworks WHERE id = ?'
  ).bind(art.id).first<{ stock: string | null; cost_price: number | null }>();
  const before = alreadyExists ? storedStock(alreadyExists.stock) : null;
  const { stock, names } = await stockToSave(ctx, art, before);
  const cost = await sessionCan(ctx, session, 'costs', 'edit') && Number.isFinite(art.costPrice) && art.costPrice >= 0
    ? Number(art.costPrice) : Number(alreadyExists?.cost_price) || 0;
  const label = typeof art.statusLabel === 'string' && LABEL_ID.test(art.statusLabel) ? art.statusLabel : '';
  const change = stockChange(before ?? {}, stock);
  await ensureChangeLogTable(db);
  await db.batch([
    db.prepare(
      `INSERT OR REPLACE INTO artworks
       (id, custom_id, title, artist, artwork_year, description_title, description,
        dimensions, medium, status, location, price, plus_gst, edition, image_urls, created_at, quantity, stock, cost_price, status_label, gst_rate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(art.id, ...artworkValues({ ...art, location: names }), art.createdAt || Date.now(), totalOf(stock), JSON.stringify(stock), cost, label, gstRateOf(art)),
    ...(change ? [historyStmt(db, session, art.id, change, stockNoteOf(art, before ? 'Edited' : 'Added'))] : []),
    changeLogStmt(db, ctx.env, 'artwork', art.id, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'artwork', id: art.id, op: 'put' }]);
  if (!alreadyExists) {
    logEntityChange(ctx, session, 'created', 'artwork', art.id, `Added artwork ${artworkLabel(art)}`);
  }
  return json(art, 201);
}

async function handleArtworksUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const art = body as any;
  const artId = ctx.path.slice('/artworks/'.length);
  // What the edit form opened with: if a sale or invoice has changed status or
  // stock since, those stay as stored and only the other fields are saved.
  const seenStatus = typeof art.stockSeen?.status === 'string' ? art.stockSeen.status : null;
  const seenQty = seenStatus === null ? null : stockSent(art.stockSeen.quantity);
  const unchanged = `(?16 IS NULL OR (status = ?16 AND COALESCE(quantity, status <> 'Sold') = ?17))`;
  await ensureArtworksReady(ctx);
  const db = ctx.env.VAYU_DB;
  const stored = await db.prepare('SELECT stock FROM artworks WHERE id = ?').bind(artId).first<{ stock: string | null }>();
  if (!stored) return json(art); // deleted meanwhile: nothing to update
  const before = storedStock(stored.stock);
  const { stock, names } = await stockToSave(ctx, art, before);
  const canCost = await sessionCan(ctx, session, 'costs', 'edit') && Number.isFinite(art.costPrice) && art.costPrice >= 0;
  const label = typeof art.statusLabel === 'string' && LABEL_ID.test(art.statusLabel) ? art.statusLabel : '';
  const change = stockChange(before, stock);
  await ensureChangeLogTable(db);
  await db.batch([
    // History first: it checks the same "nothing sold since the form opened" as the update.
    ...(change ? [historyStmt(db, session, artId, change, stockNoteOf(art, 'Edited'),
      `WHERE EXISTS (SELECT 1 FROM artworks WHERE id = ?7 AND (?8 IS NULL OR (status = ?8 AND COALESCE(quantity, status <> 'Sold') = ?9)))`, artId, seenStatus, seenQty)] : []),
    db.prepare(
      `UPDATE artworks SET
         custom_id = ?1, title = ?2, artist = ?3, artwork_year = ?4, description_title = ?5,
         description = ?6, dimensions = ?7, medium = ?8,
         price = ?11, plus_gst = ?12, edition = ?13, image_urls = ?14,
         location = CASE WHEN ${unchanged} THEN ?10 ELSE location END,
         status = CASE WHEN ${unchanged} THEN ?9 ELSE status END,
         quantity = CASE WHEN ${unchanged} THEN ?15 ELSE quantity END,
         stock = CASE WHEN ${unchanged} THEN ?19 ELSE stock END,
         status_label = CASE WHEN ${unchanged} THEN ?20 ELSE status_label END,
         cost_price = CASE WHEN ?21 THEN ?22 ELSE cost_price END,
         gst_rate = COALESCE(?23, gst_rate)
       WHERE id = ?18`
    ).bind(...artworkValues({ ...art, location: names }), totalOf(stock), seenStatus, seenQty, artId, JSON.stringify(stock), label, canCost ? 1 : 0, canCost ? Number(art.costPrice) : 0,
      // Older apps don't send it: keep what is stored.
      art.gstRate === undefined ? null : gstRateOf(art)),
    changeLogStmt(db, ctx.env, 'artwork', artId, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'artwork', id: artId, op: 'put' }]);
  logEntityChange(ctx, session, 'updated', 'artwork', artId, `Updated artwork ${artworkLabel({ ...art, id: artId })}`);
  return json(art);
}

async function handleArtworksDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const artId = ctx.path.slice('/artworks/'.length);

  // Snapshot the full row so the admin can restore it later. R2 files are NOT
  // deleted here — they are only removed on permanent purge, so an undo keeps images.
  const result = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM artworks WHERE id = ?'
  ).bind(artId).first();

  await ensureChangeLogTable(ctx.env.VAYU_DB);
  const label = result ? artworkLabel({ title: (result as any).title, customId: (result as any).custom_id, id: artId }) : '';
  await ctx.env.VAYU_DB.batch([
    ...await archiveStmts(ctx.env.VAYU_DB, session, 'artwork', artId, `Artwork ${label}`, result),
    ctx.env.VAYU_DB.prepare('DELETE FROM artworks WHERE id = ?').bind(artId),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'artwork', artId, 'delete', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'artwork', id: artId, op: 'delete' }]);
  if (result) logEntityChange(ctx, session, 'deleted', 'artwork', artId, `Deleted artwork ${label}`);
  return json({ success: true });
}

// ── Collection route handlers ───────────────────────────────────────────────

async function handleCollectionsList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const results = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM collections ORDER BY created_at DESC'
  ).all();
  const collections = (results.results || []).map(rowToCollection);
  return json(collections);
}

async function handleCollectionsCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const col = body as any;
  if (!col.id) return err('id is required');
  await ensureColumns(ctx.env.VAYU_DB, 'collections');
  const alreadyExists = await ctx.env.VAYU_DB.prepare(
    'SELECT 1 FROM collections WHERE id = ?'
  ).bind(col.id).first();
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `INSERT OR REPLACE INTO collections
       (id, name, description, artwork_ids, cover_image_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(
      col.id,
      col.name || '',
      col.description || '',
      JSON.stringify(col.artworkIds || []),
      col.coverImageUrl || '',
      col.createdAt || Date.now()
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'collection', col.id, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'collection', id: col.id, op: 'put' }]);
  if (!alreadyExists) {
    logEntityChange(ctx, session, 'created', 'collection', col.id, `Created collection "${col.name || col.id}"`);
  }
  return json(col, 201);
}

async function handleCollectionsUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const col = body as any;
  const colId = ctx.path.slice('/collections/'.length);
  await ensureColumns(ctx.env.VAYU_DB, 'collections');
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `UPDATE collections SET
         name = ?, description = ?, artwork_ids = ?, cover_image_url = ?
       WHERE id = ?`
    ).bind(
      col.name || '',
      col.description || '',
      JSON.stringify(col.artworkIds || []),
      col.coverImageUrl || '',
      colId
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'collection', colId, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'collection', id: colId, op: 'put' }]);
  logEntityChange(ctx, session, 'updated', 'collection', colId, `Updated collection "${col.name || colId}"`);
  return json(col);
}

async function handleCollectionsDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const colId = ctx.path.slice('/collections/'.length);
  const result = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM collections WHERE id = ?'
  ).bind(colId).first();
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ...await archiveStmts(ctx.env.VAYU_DB, session, 'collection', colId, `Collection "${(result as any)?.name || colId}"`, result),
    ctx.env.VAYU_DB.prepare('DELETE FROM collections WHERE id = ?').bind(colId),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'collection', colId, 'delete', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'collection', id: colId, op: 'delete' }]);
  if (result) {
    logEntityChange(ctx, session, 'deleted', 'collection', colId, `Deleted collection "${(result as any).name || colId}"`);
  }
  return json({ success: true });
}

// ── Catalog route handlers ──────────────────────────────────────────────────

async function handleCatalogsList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await ensureCatalogsColumns(ctx.env.VAYU_DB);
  const results = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM catalogs ORDER BY created_at DESC'
  ).all();
  const catalogs = (results.results || []).map(rowToCatalog);
  return json(catalogs);
}

async function handleCatalogsCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const cat = body as any;
  if (!cat.id) return err('id is required');
  await ensureCatalogsColumns(ctx.env.VAYU_DB);
  const alreadyExists = await ctx.env.VAYU_DB.prepare(
    'SELECT 1 FROM catalogs WHERE id = ?'
  ).bind(cat.id).first();
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `INSERT OR REPLACE INTO catalogs
       (id, name, description, artwork_ids, cover_image_url, pdf_url, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      cat.id,
      cat.name || '',
      cat.description || '',
      JSON.stringify(cat.artworkIds || []),
      cat.coverImageUrl || '',
      cat.pdfUrl || null,
      cat.source || 'generated',
      cat.createdAt || Date.now()
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'catalog', cat.id, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'catalog', id: cat.id, op: 'put' }]);
  if (!alreadyExists) {
    logEntityChange(ctx, session, 'created', 'catalog', cat.id, `Created catalog "${cat.name || cat.id}"`);
  }
  return json(cat, 201);
}

async function handleCatalogsUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const cat = body as any;
  const catId = ctx.path.slice('/catalogs/'.length);
  await ensureCatalogsColumns(ctx.env.VAYU_DB);
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `UPDATE catalogs SET
         name = ?, description = ?, artwork_ids = ?, cover_image_url = ?, pdf_url = ?, source = ?
       WHERE id = ?`
    ).bind(
      cat.name || '',
      cat.description || '',
      JSON.stringify(cat.artworkIds || []),
      cat.coverImageUrl || '',
      cat.pdfUrl || null,
      cat.source || 'generated',
      catId
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'catalog', catId, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'catalog', id: catId, op: 'put' }]);
  logEntityChange(ctx, session, 'updated', 'catalog', catId, `Updated catalog "${cat.name || catId}"`);
  return json(cat);
}

async function handleCatalogsDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const catId = ctx.path.slice('/catalogs/'.length);

  // Full-row snapshot for undo; R2 cleanup is deferred to permanent purge.
  const result = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM catalogs WHERE id = ?'
  ).bind(catId).first();

  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ...await archiveStmts(ctx.env.VAYU_DB, session, 'catalog', catId, `Catalog "${(result as any)?.name || catId}"`, result),
    ctx.env.VAYU_DB.prepare('DELETE FROM catalogs WHERE id = ?').bind(catId),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'catalog', catId, 'delete', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'catalog', id: catId, op: 'delete' }]);
  if (result) {
    logEntityChange(ctx, session, 'deleted', 'catalog', catId, `Deleted catalog "${(result as any).name || catId}"`);
  }
  return json({ success: true });
}

// ── Inquiry route handlers ──────────────────────────────────────────────────

async function handleInquiriesList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const results = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM inquiries ORDER BY date DESC'
  ).all();
  const inquiries = (results.results || []).map(rowToInquiry);
  return json(inquiries);
}

function inquiryLabel(inq: { inquiryNumber?: string; customerName?: string; id?: string }): string {
  const number = inq.inquiryNumber || inq.id || '';
  return inq.customerName ? `${number} (${inq.customerName})` : number;
}

/** A follow-up time from the app: a sensible moment in ms, else none. */
const followUpOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 946_684_800_000 && v < 4_102_444_800_000 ? v : null;

async function handleInquiriesCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const inq = body as any;
  if (!inq.id) return err('id is required');
  await ensureColumns(ctx.env.VAYU_DB, 'inquiries');
  // Detect re-syncs/migrations of existing inquiries so they don't re-notify
  // and keep their original creator.
  await ensureContactSchema(ctx.env);
  const existing = await ctx.env.VAYU_DB.prepare(
    'SELECT created_by, created_by_name, contact_id, contact_matches FROM inquiries WHERE id = ?'
  ).bind(inq.id).first<{ created_by: string | null; created_by_name: string | null; contact_id: string | null; contact_matches: string }>();
  // The creator comes from the session, never from the request body.
  const createdBy = existing ? existing.created_by || '' : session.userId;
  const createdByName = existing ? existing.created_by_name || '' : session.name;
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `INSERT OR REPLACE INTO inquiries
       (id, inquiry_number, customer_name, customer_phone, customer_email, customer_address,
        artwork_ids, notes, source, status, catalog_shared, date,
        created_by, created_by_name, image_urls, contact_id, contact_matches, follow_up_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      inq.id,
      inq.inquiryNumber || '',
      inq.customerName || '',
      inq.customerPhone || '',
      inq.customerEmail || '',
      inq.customerAddress || '',
      JSON.stringify(inq.artworkIds || []),
      inq.notes || '',
      inq.source || 'Other',
      inq.status || 'New',
      inq.catalogShared ? 1 : 0,
      inq.date || Date.now(),
      createdBy,
      createdByName,
      JSON.stringify(inq.imageUrls || []),
      existing?.contact_id ?? null,
      existing?.contact_matches ?? '[]',
      followUpOf(inq.followUpAt)
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'inquiry', inq.id, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'inquiry', id: inq.id, op: 'put' }]);
  if (existing?.contact_id == null) ctx.execCtx.waitUntil(linkInquiryContact(ctx.env, inq.id).catch(e => console.error('Linking inquiry contact failed:', e)));

  if (!existing) {
    ctx.execCtx.waitUntil(notifyNewInquiry(ctx.env, inq, session));
    logEntityChange(ctx, session, 'created', 'inquiry', inq.id, `Added inquiry ${inquiryLabel(inq)}`);
  }

  return json({ ...inq, createdBy: createdBy || undefined, createdByName: createdByName || undefined }, 201);
}

async function handleInquiriesUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const inq = body as any;
  const inqId = ctx.path.slice('/inquiries/'.length);
  await ensureColumns(ctx.env.VAYU_DB, 'inquiries');
  await ensureContactSchema(ctx.env);
  const before = await ctx.env.VAYU_DB.prepare('SELECT customer_phone, customer_email, contact_id FROM inquiries WHERE id = ?')
    .bind(inqId).first<{ customer_phone: string; customer_email: string; contact_id: string | null }>();
  // Someone picked the contact (the inquiry matched two): it must exist here.
  const chosen = typeof inq.chooseContactId === 'string' && inq.chooseContactId ? inq.chooseContactId : null;
  if (chosen && !await ctx.env.VAYU_DB.prepare('SELECT 1 FROM contacts WHERE id = ?').bind(chosen).first()) return err('Contact not found', 404);
  const relink = !chosen && !!before && (before.customer_phone !== (inq.customerPhone || '') || before.customer_email !== (inq.customerEmail || ''));
  // created_by is deliberately not updatable.
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ...(chosen || relink ? [ctx.env.VAYU_DB.prepare("UPDATE inquiries SET contact_id = ?, contact_matches = '[]' WHERE id = ?").bind(chosen, inqId)] : []),
    ctx.env.VAYU_DB.prepare(
      `UPDATE inquiries SET
         inquiry_number = ?, customer_name = ?, customer_phone = ?,
         customer_email = ?, customer_address = ?, artwork_ids = ?, notes = ?, source = ?,
         status = ?, catalog_shared = ?, image_urls = ?, follow_up_at = ?
       WHERE id = ?`
    ).bind(
      inq.inquiryNumber || '',
      inq.customerName || '',
      inq.customerPhone || '',
      inq.customerEmail || '',
      inq.customerAddress || '',
      JSON.stringify(inq.artworkIds || []),
      inq.notes || '',
      inq.source || 'Other',
      inq.status || 'New',
      inq.catalogShared ? 1 : 0,
      JSON.stringify(inq.imageUrls || []),
      followUpOf(inq.followUpAt),
      inqId
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'inquiry', inqId, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'inquiry', id: inqId, op: 'put' }]);
  if (relink) ctx.execCtx.waitUntil(linkInquiryContact(ctx.env, inqId).catch(e => console.error('Linking inquiry contact failed:', e)));
  logEntityChange(ctx, session, 'updated', 'inquiry', inqId, `Updated inquiry ${inquiryLabel({ ...inq, id: inqId })}`);
  return json(inq);
}

async function handleInquiriesDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const inqId = ctx.path.slice('/inquiries/'.length);
  const result = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM inquiries WHERE id = ?'
  ).bind(inqId).first();
  // Also delete associated inquiry messages and uploaded photos
  const inquiryMessageIds = (await ctx.env.VAYU_DB.prepare(
    'SELECT id FROM inquiry_messages WHERE inquiry_id = ?'
  ).bind(inqId).all<{ id: string }>()).results?.map(r => r.id) ?? [];
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ...await archiveStmts(ctx.env.VAYU_DB, session, 'inquiry', inqId, result ? `Inquiry ${inquiryLabel(rowToInquiry(result))}` : '', result),
    ctx.env.VAYU_DB.prepare('DELETE FROM inquiry_messages WHERE inquiry_id = ?').bind(inqId),
    ctx.env.VAYU_DB.prepare('DELETE FROM inquiries WHERE id = ?').bind(inqId),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'inquiry', inqId, 'delete', { actorId: session.userId }),
    ...changeLogStmts(ctx.env.VAYU_DB, ctx.env, 'inquiry_message', inquiryMessageIds, 'delete',
      { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [
    { entity: 'inquiry', id: inqId, op: 'delete' },
    ...inquiryMessageIds.map(id => ({ entity: 'inquiry_message', id, op: 'delete' as const })),
  ]);
  if (result) {
    const inq = rowToInquiry(result);
    logEntityChange(ctx, session, 'deleted', 'inquiry', inqId, `Deleted inquiry ${inquiryLabel(inq)}`);
  }
  return json({ success: true });
}

// ── Inquiry message route handlers ──────────────────────────────────────────

async function handleInquiryMessagesList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const inquiryId = ctx.url.searchParams.get('inquiryId');
  let results;
  if (inquiryId) {
    results = await ctx.env.VAYU_DB.prepare(
      'SELECT * FROM inquiry_messages WHERE inquiry_id = ? ORDER BY timestamp ASC'
    ).bind(inquiryId).all();
  } else {
    results = await ctx.env.VAYU_DB.prepare(
      'SELECT * FROM inquiry_messages ORDER BY timestamp ASC'
    ).all();
  }
  const messages = (results.results || []).map(rowToInquiryMessage);
  return json(messages);
}

async function handleInquiryMessagesCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const msg = body as any;
  if (!msg.id || !msg.inquiryId) return err('id and inquiryId are required');
  // Detect re-syncs/migrations of existing messages so they don't re-notify.
  const alreadyExists = await ctx.env.VAYU_DB.prepare(
    'SELECT 1 FROM inquiry_messages WHERE id = ?'
  ).bind(msg.id).first();
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `INSERT OR REPLACE INTO inquiry_messages
       (id, inquiry_id, sender_id, sender_name, text, tags, timestamp,
        status, reply_to, attachment, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      msg.id,
      msg.inquiryId,
      msg.senderId,
      msg.senderName || '',
      msg.text || '',
      JSON.stringify(msg.tags || []),
      msg.timestamp || Date.now(),
      msg.status || 'sent',
      msg.replyTo ? JSON.stringify(msg.replyTo) : null,
      msg.attachment ? JSON.stringify(msg.attachment) : null,
      Date.now()
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'inquiry_message', msg.id, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'inquiry_message', id: msg.id, op: 'put' }]);

  if (!alreadyExists) {
    ctx.execCtx.waitUntil(notifyInquiryMessage(ctx.env, msg, session));
  }

  return json(msg, 201);
}

async function handleInquiryMessageStatusUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const msgId = ctx.path.slice('/inquiry-messages/'.length, -'/status'.length);
  const body = await ctx.request.json();
  const { status } = body as { status?: string };
  if (!status) return err('status is required');
  await applyInquiryMessageStatus(ctx, session, [msgId], status);
  return json({ success: true });
}

async function handleInquiryMessageStatusBatch(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const { messageIds, status } = body as { messageIds?: string[]; status?: string };
  if (!messageIds || !status) return err('messageIds and status are required');
  await applyInquiryMessageStatus(ctx, session, messageIds, status);
  return json({ success: true });
}

/** Forward-only inquiry-message status upgrades; same contract as chat acks. */
async function applyInquiryMessageStatus(ctx: Ctx, session: SessionData, messageIds: string[], status: string): Promise<void> {
  const to = ackStatus(status);
  const ids = uniqueIds(messageIds);
  if (!to || ids.length === 0) return;
  const db = ctx.env.VAYU_DB;
  await ensureChangeLogTable(db);
  const results = await db.batch(ids.flatMap(id =>
    statusUpgradeStmts(db, ctx.env, 'inquiry_messages', id, to, { actorId: session.userId })));
  const changed = ids.filter((_, i) => (results[i * 2].results?.length ?? 0) > 0);
  queueHubNotify(ctx, changed.map(id => ({ entity: 'inquiry_message', id, op: 'put' as const })));
}

// ── Public holidays route handler ───────────────────────────────────────────
// Indian public holidays & festivals via Calendarific, cached per year in KV
// (they don't change) so the provider is called at most a few times a year.

async function handleHolidaysGet(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const year = Number.parseInt(ctx.url.searchParams.get('year') || String(new Date().getFullYear()), 10);
  if (!Number.isInteger(year) || year < 1970 || year > 2100) return err('Invalid year');

  const cacheKey = `holidays:in:${year}`;
  const cached = await ctx.env.VAYU_KV.get(cacheKey);
  if (cached) return json(JSON.parse(cached));

  const apiKey = ctx.env.CALENDARIFIC_API_KEY;
  if (!apiKey) return json([]); // not configured yet — calendar works without holidays

  const res = await fetch(
    `https://calendarific.com/api/v2/holidays?api_key=${encodeURIComponent(apiKey)}&country=IN&year=${year}`
  );
  const data = await res.json() as {
    response?: { holidays?: Array<{ date?: { iso?: string }; name?: string; local_name?: string }> };
  };
  const list = data?.response?.holidays;
  if (!Array.isArray(list)) return err('Holiday provider error', 502);

  const holidays = list
    .filter(h => h?.date?.iso && (h.name || h.local_name))
    .map(h => ({ date: h.date!.iso as string, name: (h.name || h.local_name) as string }));

  await ctx.env.VAYU_KV.put(cacheKey, JSON.stringify(holidays), { expirationTtl: 60 * 60 * 24 * 30 });
  return json(holidays);
}

// ── Calendar event route handlers ───────────────────────────────────────────


// The events table is created lazily (once per isolate) so no manual D1
// migration is required before first use. Column ALTERs handle tables created
// before end_date/todos existed.
function ensureEventsTable(db: D1Database): Promise<void> {
  return runSetupOnce(db, 'eventsTable', () => db.prepare(`
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        event_date INTEGER NOT NULL DEFAULT 0,
        end_date INTEGER,
        todos TEXT NOT NULL DEFAULT '[]',
        notes TEXT NOT NULL DEFAULT '',
        color TEXT,
        locations TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_by_name TEXT
      )
    `).run()
    // Tables created before end_date/todos/color/locations existed. A failure here is not
    // remembered as done: the next request tries again.
    .then(() => addMissingColumns(db, 'events')));
}

async function handleEventsList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await ensureEventsTable(ctx.env.VAYU_DB);
  const results = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM events ORDER BY event_date ASC'
  ).all();
  const events = (results.results || []).map(rowToEvent);
  return json(events);
}

async function handleEventsCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json();
  const ev = body as any;
  if (!ev.id) return err('id is required');
  if (!ev.title || !String(ev.title).trim()) return err('title is required');
  if (!ev.date) return err('date is required');
  await ensureEventsTable(ctx.env.VAYU_DB);
  // Preserve the original creator on re-syncs/migrations, mirroring inquiries.
  const existing = await ctx.env.VAYU_DB.prepare(
    'SELECT created_by, created_by_name FROM events WHERE id = ?'
  ).bind(ev.id).first<{ created_by: string | null; created_by_name: string | null }>();
  const createdBy = existing ? existing.created_by || '' : session.userId;
  const createdByName = existing ? existing.created_by_name || '' : session.name;
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `INSERT OR REPLACE INTO events
       (id, title, event_date, end_date, todos, notes, color, locations, created_at, created_by, created_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      ev.id,
      String(ev.title).trim(),
      ev.date,
      ev.endDate ?? null,
      JSON.stringify(ev.todos || []),
      ev.notes || '',
      ev.color || null,
      JSON.stringify(cleanList(ev.locations, () => null, 20)),
      ev.createdAt || Date.now(),
      createdBy,
      createdByName
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'event', ev.id, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'event', id: ev.id, op: 'put' }]);
  if (!existing) {
    logEntityChange(ctx, session, 'created', 'event', ev.id, `Added event "${String(ev.title).trim()}"`);
  }
  return json({ ...ev, createdBy: createdBy || undefined, createdByName: createdByName || undefined }, 201);
}

async function handleEventsUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const evId = ctx.path.slice('/events/'.length);
  if (!evId) return err('Event not found', 404);
  const body = await ctx.request.json() as any;
  if (!body.date) return err('date is required');
  await ensureEventsTable(ctx.env.VAYU_DB);
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `UPDATE events SET
         title = ?, event_date = ?, end_date = ?, notes = ?, todos = ?, color = ?, locations = ?
       WHERE id = ?`
    ).bind(
      String(body.title || '').trim(),
      body.date,
      body.endDate ?? null,
      body.notes || '',
      JSON.stringify(body.todos || []),
      body.color || null,
      JSON.stringify(cleanList(body.locations, () => null, 20)),
      evId
    ),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'event', evId, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'event', id: evId, op: 'put' }]);
  logEntityChange(ctx, session, 'updated', 'event', evId, `Updated event "${String(body.title || '').trim()}"`);
  return json(body);
}

async function handleEventsDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const evId = ctx.path.slice('/events/'.length);
  if (!evId) return err('Event not found', 404);
  await ensureEventsTable(ctx.env.VAYU_DB);
  const result = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM events WHERE id = ?'
  ).bind(evId).first();
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ...await archiveStmts(ctx.env.VAYU_DB, session, 'event', evId, result ? `Event "${rowToEvent(result).title}"` : '', result),
    ctx.env.VAYU_DB.prepare('DELETE FROM events WHERE id = ?').bind(evId),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'event', evId, 'delete', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'event', id: evId, op: 'delete' }]);
  if (result) {
    const ev = rowToEvent(result);
    logEntityChange(ctx, session, 'deleted', 'event', evId, `Deleted event "${ev.title}"`);
  }
  return json({ success: true });
}

// ── Contact route handlers ──────────────────────────────────────────────────
// Saved contacts, each with any number of phones and emails, and tags.
// Inquiries find or create their contact themselves (contactStore.ts). One
// phone or email belongs to one contact only (contact_keys).

/** A contact as the app sends it; older apps send one phone and email. */
function contactInput(body: any, country: string): { name: string; phones: string[]; emails: string[]; tags: string[]; notes: string } {
  return {
    name: String(body?.name ?? '').trim().slice(0, 200),
    phones: cleanList(Array.isArray(body?.phones) ? body.phones : [body?.phone], p => phoneKey(p, country)),
    emails: cleanList(Array.isArray(body?.emails) ? body.emails : [body?.email], emailKey),
    tags: cleanList(body?.tags, () => null, 50),
    notes: String(body?.notes ?? '').slice(0, 5000),
  };
}

/** What's wrong with a contact typed in by hand, or null. */
function contactProblem(c: ReturnType<typeof contactInput>, country: string): string | null {
  if (!c.name) return 'name is required';
  if (c.phones.some(p => !phoneKey(p, country))) return 'That phone number does not look right';
  if (c.emails.some(e => !emailKey(e))) return 'That email address does not look right';
  return null;
}

/** 409 naming the contact that already has one of these phones or emails, or null. */
async function duplicateContact(db: D1Database, keys: string[], selfId: string): Promise<Response | null> {
  for (const [key, ownerId] of await keyOwners(db, keys)) {
    if (ownerId === selfId) continue;
    const owner = await db.prepare('SELECT name FROM contacts WHERE id = ?').bind(ownerId).first<{ name: string }>();
    const what = key.startsWith('p:') ? 'this phone number' : 'this email address';
    return json({ error: `${owner?.name || 'Another contact'} already has ${what}`, contactId: ownerId }, 409);
  }
  return null;
}

/** Only tags that exist in this organisation. */
async function existingTagIds(db: D1Database, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { results } = await db.prepare(`SELECT id FROM contact_tags WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: string }>();
  const found = new Set(results.map(r => r.id));
  return ids.filter(id => found.has(id));
}

async function handleContactsList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await ensureContactSchema(ctx.env);
  const results = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM contacts ORDER BY created_at DESC'
  ).all();
  const contacts = (results.results || []).map(rowToContact);
  return json(contacts);
}

async function handleContactsCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json() as any;
  const id = typeof body?.id === 'string' ? body.id.slice(0, 128) : '';
  if (!id) return err('id is required');
  const country = await orgCountry(ctx.env);
  const c = contactInput(body, country);
  const problem = contactProblem(c, country);
  if (problem) return err(problem);
  const db = ctx.env.VAYU_DB;
  await ensureContactSchema(ctx.env);
  await ensureChangeLogTable(db);
  const keys = contactKeys(c.phones, c.emails, country);
  const duplicate = await duplicateContact(db, keys, id);
  if (duplicate) return duplicate;
  const tags = await existingTagIds(db, c.tags);
  const now = Date.now();
  try {
    await db.batch([
      db.prepare(
        `INSERT OR REPLACE INTO contacts
         (id, name, phone, email, phones, emails, tags, notes, source, created_at, created_by, created_by_name, updated_at, last_interaction_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
      ).bind(id, c.name, c.phones[0] ?? '', c.emails[0] ?? '', JSON.stringify(c.phones), JSON.stringify(c.emails),
        JSON.stringify(tags), c.notes, body.source === 'import' ? 'import' : 'manual', body.createdAt || now,
        session.userId, session.name, now),
      ...replaceKeyStmts(db, id, keys),
      changeLogStmt(db, ctx.env, 'contact', id, 'put', { actorId: session.userId }),
    ]);
  } catch (e) {
    // Someone saved the same number in the moment between the check and the write.
    if (isUniqueViolation(e)) return (await duplicateContact(db, keys, id)) ?? err('That phone or email is already saved', 409);
    throw e;
  }
  queueHubNotify(ctx, [{ entity: 'contact', id, op: 'put' }]);
  logEntityChange(ctx, session, 'created', 'contact', id, `Added contact "${c.name}"`);
  const saved = await db.prepare('SELECT * FROM contacts WHERE id = ?').bind(id).first();
  return json(saved ? rowToContact(saved) : { id }, 201);
}

async function handleContactsImport(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json() as any;
  const list: any[] = Array.isArray(body?.contacts) ? body.contacts : [];
  if (list.length === 0) return err('contacts array is required');
  if (list.length > 500) return err('Too many contacts (max 500 per import)');
  const db = ctx.env.VAYU_DB;
  await ensureContactSchema(ctx.env);
  await ensureChangeLogTable(db);
  const now = Date.now();
  const country = await orgCountry(ctx.env);
  // A row whose phone or email is already saved, or came earlier in this
  // list, is skipped. Rows with neither can't be matched and are added.
  const rows = list.map(raw => {
    const c = contactInput(raw, country);
    return { raw, c, keys: contactKeys(c.phones, c.emails, country) };
  });
  const owners = await keyOwners(db, [...new Set(rows.flatMap(r => r.keys))]);
  const seen = new Map<string, string>(); // key → the contact an earlier row with it ended up as
  const duplicates: { id: string; contactId: string }[] = [];
  const fresh = rows.filter(({ raw, keys }) => {
    const id = String(raw.id);
    const owner = (k: string) => (owners.get(k) === id ? undefined : owners.get(k)); // own id: a retried batch
    const match = keys.map(k => seen.get(k) ?? owner(k)).find(Boolean);
    keys.forEach(k => { if (!seen.has(k)) seen.set(k, match ?? id); });
    if (match) duplicates.push({ id, contactId: match });
    return !match;
  });
  const ids = fresh.map(({ raw }) => String(raw.id));
  if (fresh.length === 0) return json({ imported: 0, skipped: list.length, ids, duplicates }, 201);
  const stmts = fresh.flatMap(({ raw, c, keys }) => [
      db.prepare(
        `INSERT OR REPLACE INTO contacts
         (id, name, phone, email, phones, emails, tags, notes, source, created_at, created_by, created_by_name, updated_at, last_interaction_at)
         VALUES (?, ?, ?, ?, ?, ?, '[]', ?, 'import', ?, ?, ?, ?, 0)`
      ).bind(String(raw.id), c.name, c.phones[0] ?? '', c.emails[0] ?? '', JSON.stringify(c.phones), JSON.stringify(c.emails),
        c.notes, raw.createdAt || now, session.userId, session.name, now),
      ...keys.map(key =>
        db.prepare('INSERT OR IGNORE INTO contact_keys (key, contact_id) VALUES (?, ?)').bind(key, String(raw.id))),
  ]);
  // Import rows and their change-log entries commit in one atomic batch.
  await db.batch([
    ...stmts,
    ...changeLogStmts(db, ctx.env, 'contact', ids, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, ids.map(id => ({ entity: 'contact', id, op: 'put' as const })));
  logEntityChange(ctx, session, 'created', 'contact', 'import', `Imported ${ids.length} contact(s)`);
  return json({ imported: ids.length, skipped: duplicates.length, ids, duplicates }, 201);
}

async function handleContactsDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const contactId = ctx.path.slice('/contacts/'.length);
  if (!contactId) return err('Contact not found', 404);
  const db = ctx.env.VAYU_DB;
  await ensureContactSchema(ctx.env);
  const result = await db.prepare('SELECT * FROM contacts WHERE id = ?').bind(contactId).first();
  await ensureChangeLogTable(db);
  await db.batch([
    ...await archiveStmts(db, session, 'contact', contactId, result ? `Contact "${rowToContact(result).name}"` : '', result),
    db.prepare('DELETE FROM contacts WHERE id = ?').bind(contactId),
    db.prepare('DELETE FROM contact_keys WHERE contact_id = ?').bind(contactId),
    // '' (not NULL): its inquiries don't bring the contact straight back.
    db.prepare("UPDATE inquiries SET contact_id = '' WHERE contact_id = ?").bind(contactId),
    changeLogStmt(db, ctx.env, 'contact', contactId, 'delete', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'contact', id: contactId, op: 'delete' }]);
  if (result) {
    const c = rowToContact(result);
    logEntityChange(ctx, session, 'deleted', 'contact', contactId, `Deleted contact "${c.name}"`);
  }
  return json({ success: true });
}

async function handleContactsUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const contactId = ctx.path.slice('/contacts/'.length);
  if (!contactId) return err('Contact not found', 404);
  const body = await ctx.request.json() as any;
  const country = await orgCountry(ctx.env);
  const c = contactInput(body, country);
  const problem = contactProblem(c, country);
  if (problem) return err(problem);
  const db = ctx.env.VAYU_DB;
  await ensureContactSchema(ctx.env);
  await ensureChangeLogTable(db);
  const current = await db.prepare('SELECT updated_at FROM contacts WHERE id = ?').bind(contactId).first<{ updated_at: number }>();
  if (!current) return err('Contact not found', 404);
  // Saved from an older copy: someone else's change would be lost.
  if (typeof body.updatedAt === 'number' && current.updated_at && body.updatedAt !== current.updated_at) {
    return json({ error: 'Someone else changed this contact just now. Open it again to see their changes.', code: 'stale' }, 409);
  }
  const keys = contactKeys(c.phones, c.emails, country);
  const duplicate = await duplicateContact(db, keys, contactId);
  if (duplicate) return duplicate;
  const tags = await existingTagIds(db, c.tags);
  try {
    await db.batch([
      db.prepare(
        'UPDATE contacts SET name = ?, phone = ?, email = ?, phones = ?, emails = ?, tags = ?, notes = ?, updated_at = ? WHERE id = ?'
      ).bind(c.name, c.phones[0] ?? '', c.emails[0] ?? '', JSON.stringify(c.phones), JSON.stringify(c.emails),
        JSON.stringify(tags), c.notes, Math.max(Date.now(), (current.updated_at || 0) + 1), contactId),
      ...replaceKeyStmts(db, contactId, keys),
      changeLogStmt(db, ctx.env, 'contact', contactId, 'put', { actorId: session.userId }),
    ]);
  } catch (e) {
    if (isUniqueViolation(e)) return (await duplicateContact(db, keys, contactId)) ?? err('That phone or email is already saved', 409);
    throw e;
  }
  queueHubNotify(ctx, [{ entity: 'contact', id: contactId, op: 'put' }]);
  const updated = await db.prepare('SELECT * FROM contacts WHERE id = ?').bind(contactId).first();
  logEntityChange(ctx, session, 'updated', 'contact', contactId, `Updated contact "${c.name}"`);
  return json(updated ? rowToContact(updated) : { id: contactId });
}

/** POST /contacts/bulk-tags { contactIds, add, remove } — tags for many contacts at once. */
async function handleContactsBulkTags(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json().catch(() => null) as any;
  const ids = cleanList(body?.contactIds, () => null, 500);
  if (ids.length === 0) return err('contactIds are required');
  const db = ctx.env.VAYU_DB;
  await ensureContactSchema(ctx.env);
  await ensureChangeLogTable(db);
  const add = await existingTagIds(db, cleanList(body?.add, () => null, 50));
  const remove = new Set(cleanList(body?.remove, () => null, 50));
  const chunks = Array.from({ length: Math.ceil(ids.length / 90) }, (_, i) => ids.slice(i * 90, (i + 1) * 90));
  const rows = (await Promise.all(chunks.map(chunk =>
    db.prepare(`SELECT id, tags FROM contacts WHERE id IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all<Record<string, unknown>>()))).flatMap(r => r.results);
  const now = Date.now();
  const changed = rows.flatMap(row => {
    const before = contactLists(row).tags;
    const after = [...new Set([...before.filter(t => !remove.has(t)), ...add])];
    return after.join() === before.join() ? [] : [{ id: String(row.id), tags: after }];
  });
  if (changed.length > 0) {
    await db.batch(changed.flatMap(({ id, tags }) => [
      db.prepare('UPDATE contacts SET tags = ?, updated_at = ? WHERE id = ?').bind(JSON.stringify(tags), now, id),
      changeLogStmt(db, ctx.env, 'contact', id, 'put', { actorId: session.userId }),
    ]));
    queueHubNotify(ctx, changed.map(({ id }) => ({ entity: 'contact', id, op: 'put' as const })));
    logEntityChange(ctx, session, 'updated', 'contact', 'bulk-tags', `Changed tags on ${changed.length} contact(s)`);
  }
  return json({ updated: changed.length });
}

// ── Contact tags ────────────────────────────────────────────────────────────
// The organisation's own labels (VIP, Architect…), each with a colour.

const TAG_COLORS = new Set(['gray', 'gold', 'red', 'orange', 'green', 'teal', 'blue', 'purple', 'pink']);

function tagInput(body: any): { name: string; color: string } | string {
  const name = String(body?.name ?? '').trim().replaceAll(/\s+/g, ' ').slice(0, 40);
  if (!name) return 'Give the tag a name';
  const color = TAG_COLORS.has(body?.color) ? body.color : 'gray';
  return { name, color };
}

const rowToTag = (r: Record<string, unknown>) => ({ id: r.id, name: r.name, color: r.color, createdAt: r.created_at });

async function handleContactTagsList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await ensureContactSchema(ctx.env);
  const { results } = await ctx.env.VAYU_DB.prepare('SELECT * FROM contact_tags ORDER BY name_key').all<Record<string, unknown>>();
  return json(results.map(rowToTag));
}

async function handleContactTagsSave(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const input = tagInput(await ctx.request.json().catch(() => null));
  if (typeof input === 'string') return err(input);
  const db = ctx.env.VAYU_DB;
  await ensureContactSchema(ctx.env);
  const id = ctx.method === 'PUT' ? ctx.path.slice('/contact-tags/'.length) : `tag_${crypto.randomUUID()}`;
  try {
    const res = ctx.method === 'PUT'
      ? await db.prepare('UPDATE contact_tags SET name = ?, name_key = ?, color = ? WHERE id = ?').bind(input.name, tagNameKey(input.name), input.color, id).run()
      : await db.prepare('INSERT INTO contact_tags (id, name, name_key, color, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, input.name, tagNameKey(input.name), input.color, Date.now()).run();
    if (ctx.method === 'PUT' && !res.meta?.changes) return err('Tag not found', 404);
  } catch (e) {
    if (isUniqueViolation(e)) return err(`There is already a tag called "${input.name}"`, 409);
    throw e;
  }
  queueHubNotify(ctx, [{ entity: 'contact_tag', id, op: 'put' }]);
  logEntityChange(ctx, session, ctx.method === 'PUT' ? 'updated' : 'created', 'contact_tag', id, `Tag "${input.name}"`);
  const saved = await db.prepare('SELECT * FROM contact_tags WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return json(saved ? rowToTag(saved) : { id }, ctx.method === 'PUT' ? 200 : 201);
}

/** Deleting a tag takes it off every contact; the contacts stay. */
async function handleContactTagsDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const id = ctx.path.slice('/contact-tags/'.length);
  const db = ctx.env.VAYU_DB;
  await ensureContactSchema(ctx.env);
  await ensureChangeLogTable(db);
  const tag = await db.prepare('SELECT name FROM contact_tags WHERE id = ?').bind(id).first<{ name: string }>();
  if (!tag) return err('Tag not found', 404);
  const { results } = await db.prepare('SELECT contacts.id FROM contacts, json_each(contacts.tags) t WHERE t.value = ?').bind(id).all<{ id: string }>();
  const tagged = results.map(r => r.id);
  await db.batch([
    db.prepare('DELETE FROM contact_tags WHERE id = ?').bind(id),
    db.prepare(`UPDATE contacts SET tags = (SELECT json_group_array(value) FROM json_each(contacts.tags) WHERE value != ?)
      WHERE EXISTS (SELECT 1 FROM json_each(contacts.tags) WHERE value = ?)`).bind(id, id),
    ...changeLogStmts(db, ctx.env, 'contact', tagged, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'contact_tag', id, op: 'delete' }, ...tagged.map(cid => ({ entity: 'contact', id: cid, op: 'put' as const }))]);
  logEntityChange(ctx, session, 'deleted', 'contact_tag', id, `Deleted tag "${tag.name}"`);
  return json({ success: true });
}

// ── Attendance: stores & check-in/out ───────────────────────────────────────
// Geofenced employee attendance. ALL validation happens here on the server:
// GPS radius check (haversine), GPS accuracy gate, and every timestamp is the SERVER clock — the phone's clock is never trusted.

const MAX_GPS_ACCURACY = 100; // meters — reject fixes worse than this



/** Great-circle distance between two points, in meters. */
function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (d: number): number => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function ensureStoresTable(db: D1Database): Promise<void> {
  return runSetupOnce(db, 'storesTable', () => db.prepare(`
      CREATE TABLE IF NOT EXISTS stores (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        latitude REAL NOT NULL DEFAULT 0,
        longitude REAL NOT NULL DEFAULT 0,
        gps_radius INTEGER NOT NULL DEFAULT 150,
        created_at INTEGER NOT NULL DEFAULT 0
      )
    `).run().then(() => undefined));
}

function ensureAttendanceTable(db: D1Database): Promise<void> {
  return runSetupOnce(db, 'attendanceTable', () => db.prepare(`
      CREATE TABLE IF NOT EXISTS attendance (
        id TEXT PRIMARY KEY,
        employee_id TEXT NOT NULL,
        employee_name TEXT DEFAULT '',
        store_id TEXT NOT NULL,
        check_in_at INTEGER,
        check_in_lat REAL,
        check_in_lng REAL,
        check_in_accuracy REAL,
        check_out_at INTEGER,
        check_out_lat REAL,
        check_out_lng REAL,
        check_out_accuracy REAL,
        connection_type TEXT DEFAULT 'unknown',
        status TEXT NOT NULL DEFAULT 'checked-in',
        created_at INTEGER NOT NULL DEFAULT 0
      )
    `).run().then(() => undefined));
}

/** Shared pre-flight validation for check-in AND check-out. */
/** The submitted position, if it is a real one and precise enough to check the geofence. */
function gpsFix(body: { lat?: unknown; lng?: unknown; accuracy?: unknown }): { lat: number; lng: number } | Response {
  const lat = typeof body.lat === 'number' ? body.lat : Number.NaN;
  const lng = typeof body.lng === 'number' ? body.lng : Number.NaN;
  const accuracy = typeof body.accuracy === 'number' ? body.accuracy : Number.NaN;
  const onEarth = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  if (!onEarth) return err('GPS coordinates are required — enable location and retry', 422);
  if (!Number.isFinite(accuracy) || accuracy <= 0 || accuracy > MAX_GPS_ACCURACY) {
    return err('GPS accuracy too low — move to an open area and retry', 422);
  }
  return { lat, lng };
}

async function validateAttendanceContext(
  ctx: Ctx,
  session: SessionData,
  body: { storeId?: unknown; lat?: unknown; lng?: unknown; accuracy?: unknown }
): Promise<{ ok: true; store: any } | { ok: false; response: Response }> {
  const storeId = typeof body.storeId === 'string' ? body.storeId : '';
  if (!storeId) return { ok: false, response: err('Store is required', 400) };
  const fix = gpsFix(body);
  if (fix instanceof Response) return { ok: false, response: fix };
  const { lat, lng } = fix;

  await ensureStoresTable(ctx.env.VAYU_DB);
  await ensureAttendanceTable(ctx.env.VAYU_DB);
  const storeRow = await ctx.env.VAYU_DB.prepare('SELECT * FROM stores WHERE id = ?').bind(storeId).first();
  if (!storeRow) return { ok: false, response: err('Store not found', 404) };
  const store = rowToStore(storeRow);

  // Assigned-store enforcement: employee identity comes from the session, and
  // their assigned store (if any) is read from the server-side user record.
  const userRaw = await ctx.env.VAYU_KV.get(`auth:user:${session.userId}`);
  const assignedStoreId = userRaw ? ((JSON.parse(userRaw) as StoredUser).storeId || '') : '';
  if (assignedStoreId && assignedStoreId !== storeId) {
    return { ok: false, response: err('You can only check in at your assigned store', 403) };
  }

  // GPS geofence — computed server-side from the submitted coordinates.
  const distance = haversineMeters(lat, lng, store.latitude, store.longitude);
  if (distance > store.gpsRadius) {
    return { ok: false, response: err('You are outside the store', 422) };
  }
  return { ok: true, store };
}

async function handleStoresList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await ensureStoresTable(ctx.env.VAYU_DB);
  const results = await ctx.env.VAYU_DB.prepare('SELECT * FROM stores ORDER BY name ASC').all();
  return json((results.results || []).map(rowToStore));
}

function readStoreBody(body: Record<string, unknown>): { error: Response } | { data: { name: string; latitude: number; longitude: number; gpsRadius: number } } {
  const name = text(body.name).trim();
  const latitude = typeof body.latitude === 'number' ? body.latitude : Number.parseFloat(String(body.latitude));
  const longitude = typeof body.longitude === 'number' ? body.longitude : Number.parseFloat(String(body.longitude));
  const gpsRadius = Number.parseInt(text(body.gpsRadius ?? 150), 10);
  if (!name) return { error: err('Store name is required', 400) };
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return { error: err('Valid store latitude and longitude are required', 400) };
  if (!Number.isFinite(gpsRadius) || gpsRadius < 20 || gpsRadius > 5000) return { error: err('GPS radius must be between 20 and 5000 meters', 400) };
  return {
    data: {
      name,
      latitude,
      longitude,
      gpsRadius,
    },
  };
}

async function handleStoresCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (!await sessionCan(ctx, session, 'attendance', 'edit')) return err('Forbidden', 403);
  await ensureStoresTable(ctx.env.VAYU_DB);
  const parsed = readStoreBody(await ctx.request.json() as Record<string, unknown>);
  if ('error' in parsed) return parsed.error;
  const { data } = parsed;
  const id = `store_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      'INSERT INTO stores (id, name, latitude, longitude, gps_radius, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(id, data.name, data.latitude, data.longitude, data.gpsRadius, Date.now()),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'store', id, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'store', id, op: 'put' }]);
  logEntityChange(ctx, session, 'created', 'store', id, `Created store "${data.name}"`);
  return json(rowToStore({ id, ...data, created_at: Date.now() }), 201);
}

async function handleStoresUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (!await sessionCan(ctx, session, 'attendance', 'edit')) return err('Forbidden', 403);
  const storeId = ctx.path.slice('/attendance/stores/'.length);
  await ensureStoresTable(ctx.env.VAYU_DB);
  const parsed = readStoreBody(await ctx.request.json() as Record<string, unknown>);
  if ('error' in parsed) return parsed.error;
  const { data } = parsed;
  const result = await ctx.env.VAYU_DB.prepare(
    'UPDATE stores SET name = ?, latitude = ?, longitude = ?, gps_radius = ? WHERE id = ?'
  ).bind(data.name, data.latitude, data.longitude, data.gpsRadius, storeId).run();
  if (!result.meta.changes) return err('Store not found', 404);
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'store', storeId, 'put', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'store', id: storeId, op: 'put' }]);
  logEntityChange(ctx, session, 'updated', 'store', storeId, `Updated store "${data.name}"`);
  return json(rowToStore({ id: storeId, ...data, created_at: Date.now() }));
}

async function handleStoresDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (!await sessionCan(ctx, session, 'attendance', 'edit')) return err('Forbidden', 403);
  const storeId = ctx.path.slice('/attendance/stores/'.length);
  await ensureStoresTable(ctx.env.VAYU_DB);
  const result = await ctx.env.VAYU_DB.prepare('DELETE FROM stores WHERE id = ?').bind(storeId).run();
  if (!result.meta.changes) return err('Store not found', 404);
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'store', storeId, 'delete', { actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'store', id: storeId, op: 'delete' }]);
  logEntityChange(ctx, session, 'deleted', 'store', storeId, 'Deleted a store');
  return json({ success: true });
}

/** GET /attendance/me — the caller's open record + recent history. */
async function handleAttendanceMe(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await ensureStoresTable(ctx.env.VAYU_DB);
  await ensureAttendanceTable(ctx.env.VAYU_DB);
  const openRow = await ctx.env.VAYU_DB.prepare(
    "SELECT * FROM attendance WHERE employee_id = ? AND status = 'checked-in' ORDER BY check_in_at DESC LIMIT 1"
  ).bind(session.userId).first();
  const recent = await ctx.env.VAYU_DB.prepare(
    'SELECT * FROM attendance WHERE employee_id = ? ORDER BY check_in_at DESC LIMIT 10'
  ).bind(session.userId).all();
  const userRaw = await ctx.env.VAYU_KV.get(`auth:user:${session.userId}`);
  const assignedStoreId = userRaw ? ((JSON.parse(userRaw) as StoredUser).storeId || '') : '';
  return json({
    open: openRow ? rowToAttendance(openRow) : null,
    recent: (recent.results || []).map(rowToAttendance),
    assignedStoreId: assignedStoreId || null,
  });
}

async function handleAttendanceCheckIn(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json() as Record<string, unknown>;
  const validated = await validateAttendanceContext(ctx, session, body);
  if (!validated.ok) return validated.response;
  const { store } = validated;
  await ensureAttendanceTable(ctx.env.VAYU_DB);
  const open = await ctx.env.VAYU_DB.prepare(
    "SELECT id FROM attendance WHERE employee_id = ? AND status = 'checked-in'"
  ).bind(session.userId).first();
  if (open) return err('You are already checked in', 409);

  const id = `att_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const serverNow = Date.now(); // SERVER timestamp — the phone clock is never trusted
  const record: Record<string, unknown> = {
    id, employee_id: session.userId, employee_name: session.name, store_id: store.id,
    check_in_at: serverNow, check_in_lat: body.lat as number, check_in_lng: body.lng as number, check_in_accuracy: body.accuracy as number,
    check_out_at: null, check_out_lat: null, check_out_lng: null, check_out_accuracy: null,
    connection_type: text(body.connectionType) || 'unknown', status: 'checked-in', created_at: serverNow,
  };
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `INSERT INTO attendance
       (id, employee_id, employee_name, store_id, check_in_at, check_in_lat, check_in_lng, check_in_accuracy, check_out_at, check_out_lat, check_out_lng, check_out_accuracy, connection_type, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, 'checked-in', ?)`
    ).bind(
      id, session.userId, session.name, store.id,
      serverNow, body.lat, body.lng, body.accuracy,
      text(body.connectionType) || 'unknown', serverNow
    ),
    // Scoped to the employee: only they (and attendance managers) see the row
    // through sync — see the attendance rule in deltaSync.
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'attendance', id, 'put',
      { scope: [session.userId], actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'attendance', id, op: 'put' }]);
  logEntityChange(ctx, session, 'created', 'attendance', id, `Checked in at "${store.name}"`);
  return json({ record: rowToAttendance(record), message: 'Check-in successful' }, 201);
}

async function handleAttendanceCheckOut(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json() as Record<string, unknown>;
  const validated = await validateAttendanceContext(ctx, session, body);
  if (!validated.ok) return validated.response;
  const { store } = validated;
  await ensureAttendanceTable(ctx.env.VAYU_DB);
  const openRow = await ctx.env.VAYU_DB.prepare(
    "SELECT * FROM attendance WHERE employee_id = ? AND status = 'checked-in' ORDER BY check_in_at DESC LIMIT 1"
  ).bind(session.userId).first();
  if (!openRow) return err('You are not checked in', 409);
  const open = openRow as Record<string, unknown>;
  if ((open.store_id as string) !== store.id) {
    return err('You must check out from the same store you checked in at', 422);
  }

  const serverNow = Date.now(); // SERVER timestamp
  const record: Record<string, unknown> = {
    ...open,
    check_out_at: serverNow, check_out_lat: body.lat as number, check_out_lng: body.lng as number, check_out_accuracy: body.accuracy as number,
    connection_type: text(body.connectionType) || 'unknown', status: 'checked-out',
  };
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      `UPDATE attendance SET
         check_out_at = ?, check_out_lat = ?, check_out_lng = ?, check_out_accuracy = ?, connection_type = ?, status = 'checked-out'
       WHERE id = ?`
    ).bind(serverNow, body.lat, body.lng, body.accuracy, text(body.connectionType) || 'unknown', open.id as string),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'attendance', open.id as string, 'put',
      { scope: [session.userId], actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'attendance', id: open.id as string, op: 'put' }]);
  logEntityChange(ctx, session, 'updated', 'attendance', open.id as string, `Checked out from "${store.name}"`);
  return json({ record: rowToAttendance(record), message: 'Check-out successful' });
}

/**
 * GET /attendance/records — attendance managers see everyone; others their own.
 * Optional filters: storeId, employeeId (admins), and from / to (epoch ms,
 * matched against check-in time) so a month or custom range isn't cut off
 * by the row limit.
 */
async function handleAttendanceRecords(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await ensureAttendanceTable(ctx.env.VAYU_DB);
  const params = ctx.url.searchParams;
  const where: string[] = [];
  const binds: (string | number)[] = [];
  const canManage = await sessionCan(ctx, session, 'attendance', 'edit');
  if (canManage) {
    const storeId = params.get('storeId');
    const employeeId = params.get('employeeId');
    if (storeId) { where.push('store_id = ?'); binds.push(storeId); }
    if (employeeId) { where.push('employee_id = ?'); binds.push(employeeId); }
  } else {
    where.push('employee_id = ?');
    binds.push(session.userId);
  }
  const from = Number(params.get('from'));
  const to = Number(params.get('to'));
  if (params.get('from') && Number.isFinite(from)) { where.push('check_in_at >= ?'); binds.push(from); }
  if (params.get('to') && Number.isFinite(to)) { where.push('check_in_at < ?'); binds.push(to); }
  // shortcut: a month is one request of up to 10,000 rows (about 320 people checking in daily; the register warns at the cap), page it when a workspace gets there
  const managerLimit = params.get('from') && params.get('to') ? 10_000 : 1000;
  const limit = canManage ? managerLimit : 300;
  const filter = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const sql = `SELECT * FROM attendance${filter} ORDER BY check_in_at DESC LIMIT ${limit}`;
  const results = await ctx.env.VAYU_DB.prepare(sql).bind(...binds).all();
  return json((results.results || []).map(rowToAttendance));
}

/**
 * PATCH /attendance/records/:id — admin closes a check-in someone forgot to
 * check out of, with a check-out time the admin sets. Must be after the
 * check-in and not in the future; no location is recorded for it.
 */
async function handleAttendanceRecordClose(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  if (!await sessionCan(ctx, session, 'attendance', 'edit')) return err('Forbidden', 403);
  await ensureAttendanceTable(ctx.env.VAYU_DB);
  const recordId = ctx.path.slice('/attendance/records/'.length);
  const body = await ctx.request.json() as { checkOutAt?: unknown };
  const checkOutAt = typeof body.checkOutAt === 'number' ? body.checkOutAt : Number.NaN;
  const row = await ctx.env.VAYU_DB.prepare('SELECT * FROM attendance WHERE id = ?').bind(recordId).first();
  if (!row) return err('Record not found', 404);
  const rec = row as Record<string, unknown>;
  if (rec.status !== 'checked-in') return err('This record is already checked out', 409);
  const checkInAt = rec.check_in_at as number;
  if (!Number.isFinite(checkOutAt) || checkOutAt <= checkInAt) return err('Check-out time must be after the check-in time', 400);
  if (checkOutAt > Date.now()) return err('Check-out time cannot be in the future', 400);
  await ensureChangeLogTable(ctx.env.VAYU_DB);
  await ctx.env.VAYU_DB.batch([
    ctx.env.VAYU_DB.prepare(
      "UPDATE attendance SET check_out_at = ?, check_out_lat = NULL, check_out_lng = NULL, check_out_accuracy = NULL, status = 'checked-out' WHERE id = ?"
    ).bind(checkOutAt, recordId),
    changeLogStmt(ctx.env.VAYU_DB, ctx.env, 'attendance', recordId, 'put',
      { scope: [rec.employee_id as string], actorId: session.userId }),
  ]);
  queueHubNotify(ctx, [{ entity: 'attendance', id: recordId, op: 'put' }]);
  logEntityChange(ctx, session, 'updated', 'attendance', recordId,
    `Closed ${(rec.employee_name as string) || 'an employee'}'s open check-in (check-out set by admin)`);
  return json(rowToAttendance({ ...rec, check_out_at: checkOutAt, check_out_lat: null, check_out_lng: null, check_out_accuracy: null, status: 'checked-out' }));
}

// ── Private viewing rooms ───────────────────────────────────────────────────
// A curated set of artworks shared with one client on a secret link with a
// passcode and an expiry (viewingRooms.ts has the security model). Staff
// routes sit under the Catalogs permission (accessRule); the client's routes
// under /viewing/:token need no account and check the room themselves.

function ensureViewingRoomsTable(db: D1Database): Promise<void> {
  return runSetupOnce(db, 'viewingRoomsTable', async () => {
    await db.prepare(VIEWING_ROOMS_TABLE_SQL).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_viewing_rooms_created ON viewing_rooms(created_at DESC)').run();
  });
}

/** Artwork rows for these ids, in the order given; missing (deleted) ones are skipped. */
async function artworksByIds(db: D1Database, ids: string[]): Promise<ReturnType<typeof rowToArtwork>[]> {
  if (ids.length === 0) return [];
  await ensureColumns(db, 'artworks');
  const found = new Map<string, ReturnType<typeof rowToArtwork>>();
  const chunks = Array.from({ length: Math.ceil(ids.length / 90) }, (_, i) => ids.slice(i * 90, (i + 1) * 90));
  for (const res of await Promise.all(chunks.map(chunk => db.prepare(`SELECT * FROM artworks WHERE id IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all()))) {
    for (const row of res.results || []) found.set(String(row.id), rowToArtwork(row));
  }
  return ids.map(id => found.get(id)).filter((a): a is ReturnType<typeof rowToArtwork> => !!a);
}

interface RoomInput {
  name: string; clientName: string; clientPhone: string; clientEmail: string; message: string;
  artworkIds: string[]; showPrices: boolean;
}

/** Validates the staff form; returns an error message or the cleaned input. */
async function readRoomInput(db: D1Database, body: Record<string, unknown>): Promise<RoomInput | string> {
  const input: RoomInput = {
    name: cleanText(body.name, 120),
    clientName: cleanText(body.clientName, 120),
    clientPhone: cleanText(body.clientPhone, 40),
    clientEmail: cleanText(body.clientEmail, 200),
    message: cleanText(body.message, 2000),
    artworkIds: cleanIds(body.artworkIds),
    showPrices: body.showPrices === true,
  };
  if (!input.name) return 'Give the room a name';
  if (input.clientEmail && !looksLikeEmail(input.clientEmail)) return 'That email address does not look right';
  if (input.artworkIds.length === 0) return 'Choose at least one artwork';
  if (input.artworkIds.length > MAX_ROOM_ARTWORKS) return `A room can hold up to ${MAX_ROOM_ARTWORKS} artworks`;
  const existing = await artworksByIds(db, input.artworkIds);
  if (existing.length !== input.artworkIds.length) return 'Some of those artworks no longer exist';
  return input;
}

function expiryFrom(days: unknown, now = Date.now()): number | null {
  const n = Number(days);
  return (EXPIRY_DAY_CHOICES as readonly number[]).includes(n) ? now + n * 86_400_000 : null;
}

/** A fresh passcode and the columns that store it (salt, hash, and a new grant key that cancels old passes). */
async function passcodeColumns(): Promise<{ passcode: string; hash: string; salt: string; grantKey: string }> {
  const passcode = newPasscode();
  const salt = newSecretHex(16);
  return { passcode, salt, hash: await hashPasscode(passcode, salt), grantKey: newSecretHex(32) };
}

async function handleViewingRoomsList(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  await ensureViewingRoomsTable(ctx.env.VAYU_DB);
  const res = await ctx.env.VAYU_DB.prepare('SELECT * FROM viewing_rooms ORDER BY created_at DESC LIMIT 500').all();
  return json((res.results || []).map(row => staffRoom(row)));
}

async function handleViewingRoomsCreate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const db = ctx.env.VAYU_DB;
  await ensureViewingRoomsTable(db);
  const body = await ctx.request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return err('Send the room as JSON');
  const input = await readRoomInput(db, body);
  if (typeof input === 'string') return err(input);
  const now = Date.now();
  const expiresAt = expiryFrom(body.expiresInDays, now);
  if (!expiresAt) return err(`Choose how long the link works: ${EXPIRY_DAY_CHOICES.join(', ')} days`);
  const secret = await passcodeColumns();
  const id = `vr_${crypto.randomUUID()}`;
  const token = newRoomToken();
  await db.prepare(
    `INSERT INTO viewing_rooms (id, token, name, client_name, client_phone, client_email, message, artwork_ids,
       show_prices, passcode_hash, passcode_salt, grant_key, expires_at, is_active, created_by, created_by_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  ).bind(id, token, input.name, input.clientName, input.clientPhone, input.clientEmail, input.message,
    JSON.stringify(input.artworkIds), input.showPrices ? 1 : 0, secret.hash, secret.salt, secret.grantKey,
    expiresAt, session.userId, session.name, now, now).run();
  logEntityChange(ctx, session, 'created', 'viewing_room', id,
    `Created private room "${input.name}"${input.clientName ? ' for ' + input.clientName : ''} (${input.artworkIds.length} artworks)`);
  const row = await db.prepare('SELECT * FROM viewing_rooms WHERE id = ?').bind(id).first();
  // The passcode is only ever shown now (and when a new one is made).
  return json({ ...staffRoom(row!), passcode: secret.passcode }, 201);
}

interface RoomUpdate { sets: string[]; binds: unknown[]; changes: string[] }

/**
 * Adds the requested changes to a private room's UPDATE (columns, values and
 * words for the activity log). Gives the new passcode, if one was made, or
 * the reason a change can't be made.
 */
async function gatherRoomChanges(db: D1Database, body: Record<string, unknown>, now: number, u: RoomUpdate): Promise<{ passcode?: string } | { problem: string }> {
  if (body.details) {
    const input = await readRoomInput(db, body.details as Record<string, unknown>);
    if (typeof input === 'string') return { problem: input };
    u.sets.push('name = ?', 'client_name = ?', 'client_phone = ?', 'client_email = ?', 'message = ?', 'artwork_ids = ?', 'show_prices = ?');
    u.binds.push(input.name, input.clientName, input.clientPhone, input.clientEmail, input.message, JSON.stringify(input.artworkIds), input.showPrices ? 1 : 0);
    u.changes.push('details');
  }
  if (typeof body.isActive === 'boolean') {
    u.sets.push('is_active = ?');
    u.binds.push(body.isActive ? 1 : 0);
    u.changes.push(body.isActive ? 'switched on' : 'switched off');
  }
  if (body.expiresInDays !== undefined) {
    const expiresAt = expiryFrom(body.expiresInDays, now);
    if (!expiresAt) return { problem: `Choose how long the link works: ${EXPIRY_DAY_CHOICES.join(', ')} days` };
    u.sets.push('expires_at = ?');
    u.binds.push(expiresAt);
    u.changes.push(`link valid ${text(body.expiresInDays)} more days`);
  }
  if (body.newPasscode !== true) return {};
  const secret = await passcodeColumns();
  u.sets.push('passcode_hash = ?', 'passcode_salt = ?', 'grant_key = ?');
  u.binds.push(secret.hash, secret.salt, secret.grantKey);
  u.changes.push('new passcode');
  return { passcode: secret.passcode };
}

async function handleViewingRoomsUpdate(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const db = ctx.env.VAYU_DB;
  await ensureViewingRoomsTable(db);
  const id = decodeURIComponent(ctx.path.slice('/viewing-rooms/'.length));
  const row = await db.prepare('SELECT * FROM viewing_rooms WHERE id = ?').bind(id).first();
  if (!row) return err('Private room not found', 404);
  const body = await ctx.request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return err('Send the change as JSON');
  const now = Date.now();
  const update: RoomUpdate = { sets: [], binds: [], changes: [] };
  const gathered = await gatherRoomChanges(db, body, now, update);
  if ('problem' in gathered) return err(gathered.problem);
  const { passcode } = gathered;
  const { sets, binds, changes } = update;
  if (sets.length === 0) return err('Nothing to change');
  sets.push('updated_at = ?');
  binds.push(now, id);
  await db.prepare(`UPDATE viewing_rooms SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
  logEntityChange(ctx, session, 'updated', 'viewing_room', id, `Private room "${String(row.name)}": ${changes.join(', ')}`);
  const updated = await db.prepare('SELECT * FROM viewing_rooms WHERE id = ?').bind(id).first();
  return json({ ...staffRoom(updated!), ...(passcode ? { passcode } : {}) });
}

async function handleViewingRoomsDelete(ctx: Ctx): Promise<Response> {
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const db = ctx.env.VAYU_DB;
  await ensureViewingRoomsTable(db);
  const id = decodeURIComponent(ctx.path.slice('/viewing-rooms/'.length));
  const row = await db.prepare('SELECT name FROM viewing_rooms WHERE id = ?').bind(id).first<{ name: string }>();
  if (!row) return err('Private room not found', 404);
  await db.prepare('DELETE FROM viewing_rooms WHERE id = ?').bind(id).run();
  logEntityChange(ctx, session, 'deleted', 'viewing_room', id, `Deleted private room "${row.name}"`);
  return json({ success: true });
}

// ── The client's side (no account) ──

const ROOM_UNAVAILABLE = 'This private room is no longer available. Please contact the gallery for a new link.';

/** The room behind a link, when it exists and is on and unexpired. */
async function openRoomByToken(ctx: Ctx, token: string): Promise<Record<string, unknown> | Response> {
  if (!ROOM_TOKEN_RE.test(token)) return err(ROOM_UNAVAILABLE, 404);
  await ensureViewingRoomsTable(ctx.env.VAYU_DB);
  const row = await ctx.env.VAYU_DB.prepare('SELECT * FROM viewing_rooms WHERE token = ?').bind(token).first();
  if (!row || roomStatus({ is_active: Number(row.is_active), expires_at: Number(row.expires_at) }) !== 'active') {
    return err(ROOM_UNAVAILABLE, 404);
  }
  return row;
}

function viewingTokenOf(path: string, suffix: string): string {
  return path.slice('/viewing/'.length, path.length - suffix.length);
}

/**
 * POST /viewing/:token/open { passcode } | { pass } — the room and a (new)
 * pass for its photos. Re-opening with a still-valid pass (a page reload)
 * needs no passcode and is not rate limited; passcode tries are.
 */
async function handleViewingOpen(ctx: Ctx): Promise<Response> {
  const token = viewingTokenOf(ctx.path, '/open');
  const body = await ctx.request.json().catch(() => null) as { passcode?: unknown; pass?: unknown } | null;
  const heldPass = typeof body?.pass === 'string' ? body.pass : null;
  if (!heldPass) {
    // Guessing: at most a few tries a minute per room and per address.
    const ip = ctx.request.headers.get('cf-connecting-ip') ?? 'local';
    if (!(await underLimit(ctx.env.LOGIN_EMAIL_LIMITER, `room:${token}`)) || !(await underLimit(ctx.env.LOGIN_IP_LIMITER, `room-ip:${ip}`))) {
      return tooMany('Too many tries. Wait a minute and try again.');
    }
  }
  const found = await openRoomByToken(ctx, token);
  if (found instanceof Response) return found;
  const row = found;
  if (heldPass) {
    if (!(await passValid(heldPass, String(row.grant_key), token))) return err('Enter the passcode again', 401);
  } else {
    const passcode = typeof body?.passcode === 'string' ? body.passcode.replace(/\s/g, '') : '';
    if (!(await passcodeMatches(passcode, row as { passcode_hash: string; passcode_salt: string }))) {
      return err("That passcode doesn't match. Check the message you received.", 403);
    }
  }
  let artworkIds: string[] = [];
  try { artworkIds = JSON.parse(String(row.artwork_ids)); } catch { /* malformed */ }
  const artworks = await artworksByIds(ctx.env.VAYU_DB, artworkIds);
  const { pass, expiresAt } = await issuePass(String(row.grant_key), token);
  const showPrices = Number(row.show_prices) === 1;
  ctx.execCtx.waitUntil(ctx.env.VAYU_DB.prepare(
    'UPDATE viewing_rooms SET view_count = view_count + 1, last_viewed_at = ? WHERE id = ?',
  ).bind(Date.now(), row.id).run().catch(() => { /* a missed view count is fine */ }));
  const res = json({
    room: {
      name: String(row.name),
      clientName: text(row.client_name),
      message: text(row.message),
      sharedBy: text(row.created_by_name),
      showPrices,
      expiresAt: Number(row.expires_at),
    },
    artworks: artworks.map(art => clientArtwork(art, token, pass, showPrices, ctx.env.ORG_ID ? `/api/o/${ctx.env.ORG_ID}` : '/api')),
    pass,
    passExpiresAt: expiresAt,
  });
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

/** GET /viewing/:token/image?k=<R2 key>&p=<pass> — one of the room's own photos. */
async function handleViewingImage(ctx: Ctx): Promise<Response> {
  const token = viewingTokenOf(ctx.path, '/image');
  const found = await openRoomByToken(ctx, token);
  if (found instanceof Response) return found;
  const row = found;
  if (!(await passValid(ctx.url.searchParams.get('p'), String(row.grant_key), token))) return err('Open the room again', 401);
  const key = ctx.url.searchParams.get('k') ?? '';
  let artworkIds: string[] = [];
  try { artworkIds = JSON.parse(String(row.artwork_ids)); } catch { /* malformed */ }
  if (!roomImageKeys(await artworksByIds(ctx.env.VAYU_DB, artworkIds)).has(key)) return err('Not found', 404);
  let obj = await ctx.env.VAYU_R2.get(key);
  if (!obj && key.endsWith('__thumb')) obj = await ctx.env.VAYU_R2.get(key.slice(0, -'__thumb'.length));
  if (!obj) return err('Not found', 404);
  const how = delivery(obj.httpMetadata?.contentType);
  // Photos only: anything else stays behind the staff app.
  if (!how.contentType.startsWith('image/') || how.disposition !== 'inline') return err('Not found', 404);
  const headers = new Headers();
  headers.set('Content-Type', how.contentType);
  headers.set('X-Content-Type-Options', 'nosniff');
  if (how.csp) headers.set('Content-Security-Policy', how.csp);
  headers.set('Cache-Control', 'private, max-age=3600');
  return new Response(obj.body, { status: 200, headers });
}

/** POST /viewing/:token/interest — the client's "I'm interested", recorded as an inquiry. */
async function handleViewingInterest(ctx: Ctx): Promise<Response> {
  const token = viewingTokenOf(ctx.path, '/interest');
  const ip = ctx.request.headers.get('cf-connecting-ip') ?? 'local';
  if (!(await underLimit(ctx.env.LOGIN_IP_LIMITER, `room-interest:${ip}`))) {
    return tooMany('Too many requests. Wait a minute and try again.');
  }
  const found = await openRoomByToken(ctx, token);
  if (found instanceof Response) return found;
  const row = found;
  const body = await ctx.request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || !(await passValid(typeof body.pass === 'string' ? body.pass : null, String(row.grant_key), token))) {
    return err('Open the room again', 401);
  }
  const name = cleanText(body.name, 120);
  const phone = cleanText(body.phone, 40);
  const email = cleanText(body.email, 200);
  const message = cleanText(body.message, 2000);
  if (!name) return err('Please add your name');
  if (!phone && !email) return err('Please add a phone number or an email address so we can reply');
  if (email && !looksLikeEmail(email)) return err('That email address does not look right');
  let roomArtworkIds: string[] = [];
  try { roomArtworkIds = JSON.parse(String(row.artwork_ids)); } catch { /* malformed */ }
  const artworkIds = cleanIds(body.artworkIds).filter(id => roomArtworkIds.includes(id));
  if (artworkIds.length === 0) return err('Choose at least one artwork you are interested in');

  const db = ctx.env.VAYU_DB;
  await ensureColumns(db, 'inquiries');
  await ensureChangeLogTable(db);
  const now = Date.now();
  const inquiry = {
    id: `inq_${now}_${crypto.randomUUID()}`,
    inquiryNumber: makeDocumentNumber('INQ'),
    customerName: name,
    customerPhone: phone,
    customerEmail: email,
    artworkIds,
    notes: [`From private room "${String(row.name)}".`, message].filter(Boolean).join('\n\n'),
    source: 'Private room',
    status: 'New',
    date: now,
  };
  const actorName = `${name} (private room)`;
  await db.batch([
    db.prepare(
      `INSERT INTO inquiries (id, inquiry_number, customer_name, customer_phone, customer_email, customer_address,
         artwork_ids, notes, source, status, catalog_shared, date, created_by, created_by_name, image_urls)
       VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, 0, ?, ?, ?, '[]')`,
    ).bind(inquiry.id, inquiry.inquiryNumber, name, phone, email, JSON.stringify(artworkIds), inquiry.notes,
      inquiry.source, inquiry.status, now, text(row.created_by), actorName),
    changeLogStmt(db, ctx.env, 'inquiry', inquiry.id, 'put', { actorId: 'viewing-room' }),
    db.prepare('UPDATE viewing_rooms SET inquiry_count = inquiry_count + 1 WHERE id = ?').bind(row.id),
  ]);
  queueHubNotify(ctx, [{ entity: 'inquiry', id: inquiry.id, op: 'put' }]);
  ctx.execCtx.waitUntil(linkInquiryContact(ctx.env, inquiry.id).catch(e => console.error('Linking inquiry contact failed:', e)));
  ctx.execCtx.waitUntil(sendPushToSection(ctx.env, 'inquiries', '', {
    title: `New inquiry: ${name}`,
    body: `${inquiry.inquiryNumber} · from private room "${String(row.name)}": ${artworkIds.length} artwork${artworkIds.length === 1 ? '' : 's'}`,
    tag: `inquiry-${inquiry.id}`,
    data: { view: 'inquiry', inquiryId: inquiry.id },
  }).catch(e => console.error('Push notify (room inquiry) failed:', e)));
  ctx.execCtx.waitUntil(logActivity(db, 'viewing-room', actorName, 'created', 'inquiry', inquiry.id,
    `Inquiry ${inquiry.inquiryNumber} from private room "${String(row.name)}"`));
  return json({ success: true }, 201);
}

// ── Request dispatch ────────────────────────────────────────────────────────

/** Runs the route this request names: rate limit, access check, handler; or 404. */
async function dispatch(ctx: Ctx, env: Env, orgUser: string | null | undefined): Promise<Response> {
  // Inside an organization, its account and team routes come first (orgTeam.ts).
  const route = (env.ORG_ID ? orgAppRoutes : routes).find(r => r.method === ctx.method && r.match(ctx.path));
  if (!route) return json({ error: 'Not found' }, 404);
  // Floods and enumeration from one device: far above normal use.
  // A sign-in token is cut short (no secret in the limiter); a workspace key ("<org>:<session>") is kept
  // whole: cut to 32 characters it was only the organization's id, so a whole team shared one limit.
  const token = bearerToken(ctx.request);
  const device = token ? token.slice(0, 32) : orgUser?.slice(0, 128);
  if (device && !(await underLimit(env.API_LIMITER, `device:${device}`))) {
    return tooMany('Too many requests. Slow down and try again in a minute.');
  }
  const denied = await checkAccess(ctx) ?? await costlyLimit(ctx, env);
  return denied ?? route.handler(ctx);
}

/**
 * A GET of this API as the person who made ctx's request, through the same
 * access checks: the assistant's lookups (assistant.ts) see only what that
 * person could open themselves.
 */
async function readAs(ctx: Ctx, path: string): Promise<Response> {
  const url = new URL(`/api${path}`, ctx.url);
  const request = new Request(url, { headers: ctx.request.headers });
  primeSession(request, await getSession(ctx.request, ctx.env.VAYU_KV));
  return dispatch({ ...ctx, request, url, path: url.pathname.replace(/^\/api/, ''), method: 'GET' }, ctx.env, undefined);
}

/**
 * A device signed out by the device limit learns why, so the app can say so
 * instead of failing with a bare "Unauthorized".
 */
async function explainSignedOut(response: Response, request: Request, env: Env): Promise<Response> {
  if (response.status !== 401) return response;
  const token = bearerToken(request);
  const reason = token ? await revokedReason(env.VAYU_KV, token).catch(() => null) : null;
  return reason ? json({ error: 'Unauthorized', reason }, 401) : response;
}

// ── Route table ─────────────────────────────────────────────────────────────

const isExact = (p: string) => (path: string) => path === p;
const isPrefix = (p: string) => (path: string) => path.startsWith(p);

const routes: Route[] = [
  // Staff roster (staffRoster.ts)
  ...staffRosterRoutes({
    people: ctx => userRecords(ctx.env),
    stores: async (ctx) => {
      await ensureStoresTable(ctx.env.VAYU_DB);
      const { results } = await ctx.env.VAYU_DB.prepare('SELECT id, name FROM stores ORDER BY name ASC').all<{ id: string; name: string }>();
      return results.map(r => ({ id: String(r.id), name: String(r.name) }));
    },
    canManage: (ctx, session) => sessionCan(ctx, session, 'schedule', 'edit'),
    managerIds: async (ctx) => {
      const roles = await getRoles(ctx.env.VAYU_KV);
      return (await userRecords(ctx.env))
        .filter(u => u.role === ADMIN_ROLE_ID || atLeast(permissionsFor(roles, u.role).schedule, 'edit'))
        .map(u => u.id);
    },
    push: (ctx, userIds, payload) => ctx.execCtx.waitUntil(sendPushToUsers(ctx.env, userIds, payload).catch(e => console.error('Staff roster push failed:', e))),
    logChange: logEntityChange,
    notify: queueHubNotify,
  }),

  // Meetings: recordings, AI summaries and translation (meetings.ts)
  ...meetingRoutes,

  // The assistant: questions about the workspace's data, typed or spoken (assistant.ts)
  ...assistantRoutes(readAs),

  // Social: WhatsApp invites through the workspace's MSG91 account (social.ts)
  ...socialRoutes,
  ...socialInboxRoutes,

  // Sales ledger (sales.ts)
  ...salesRoutes({ logChange: logEntityChange, notify: queueHubNotify, ensureArtworks: ensureArtworksReady }),
  ...inventoryRoutes({ ensureArtworks: ensureArtworksReady }),

  { method: 'GET', match: isExact('/viewing-rooms'), handler: handleViewingRoomsList },
  { method: 'POST', match: isExact('/viewing-rooms'), handler: handleViewingRoomsCreate },
  { method: 'PATCH', match: isPrefix('/viewing-rooms/'), handler: handleViewingRoomsUpdate },
  { method: 'DELETE', match: isPrefix('/viewing-rooms/'), handler: handleViewingRoomsDelete },
  { method: 'POST', match: (p) => p.startsWith('/viewing/') && p.endsWith('/open'), handler: handleViewingOpen },
  { method: 'GET', match: (p) => p.startsWith('/viewing/') && p.endsWith('/image'), handler: handleViewingImage },
  { method: 'POST', match: (p) => p.startsWith('/viewing/') && p.endsWith('/interest'), handler: handleViewingInterest },
  // Auth
  { method: 'GET', match: isExact('/auth/status'), handler: handleAuthStatus },
  { method: 'POST', match: isExact('/auth/setup'), handler: handleAuthSetup },
  { method: 'POST', match: isExact('/auth/login'), handler: handleAuthLogin },
  { method: 'GET', match: isExact('/auth/me'), handler: handleAuthMe },
  { method: 'POST', match: isExact('/auth/session'), handler: handleAuthSessionExchange },
  { method: 'PUT', match: isExact('/auth/me'), handler: handleAuthMeUpdate },
  { method: 'POST', match: isExact('/auth/logout'), handler: handleAuthLogout },
  { method: 'GET', match: isExact('/auth/users'), handler: handleAuthUsersList },
  { method: 'GET', match: isExact('/auth/devices'), handler: handleAuthDevices },
  { method: 'POST', match: isExact('/auth/devices/signout'), handler: handleAuthDevicesSignOut },
  { method: 'POST', match: isExact('/auth/devices/signout-others'), handler: handleAuthDevicesSignOut },
  { method: 'GET', match: isExact('/auth/team'), handler: handleAuthTeam },
  { method: 'GET', match: isExact('/auth/roles'), handler: handleRolesList },
  { method: 'POST', match: isExact('/auth/roles'), handler: handleRolesCreate },
  { method: 'PUT', match: isPrefix('/auth/roles/'), handler: handleRolesUpdate },
  { method: 'DELETE', match: isPrefix('/auth/roles/'), handler: handleRolesDelete },
  { method: 'POST', match: isExact('/auth/users'), handler: handleAuthUsersCreate },
  { method: 'POST', match: (p) => /^\/auth\/users\/[^/]+\/devices\/signout$/.test(p), handler: handleAuthUserDevicesSignOut },
  { method: 'DELETE', match: isPrefix('/auth/users/'), handler: handleAuthUsersDelete },
  { method: 'PUT', match: isPrefix('/auth/users/'), handler: handleAuthUsersUpdate },
  { method: 'GET', match: isExact('/auth/presence'), handler: handleAuthPresence },
  { method: 'POST', match: isExact('/auth/presence/heartbeat'), handler: handleAuthPresenceHeartbeat },
  { method: 'POST', match: isExact('/auth/presence/offline'), handler: handleAuthPresenceOffline },

  // Activity logs
  { method: 'GET', match: isExact('/activity-logs'), handler: handleActivityLogsList },
  { method: 'POST', match: isExact('/activity-logs'), handler: handleActivityLogsCreate },

  // Upload & files
  { method: 'POST', match: isExact('/upload'), handler: handleUpload },
  { method: 'GET', match: isExact('/files-missing-thumbs'), handler: handleFilesMissingThumbs },
  { method: 'POST', match: isExact('/files-thumbs'), handler: handleThumbBackfillUpload },
  { method: 'GET', match: isPrefix('/files/'), handler: handleFileGet },
  { method: 'DELETE', match: isPrefix('/files/'), handler: handleFileDelete },
  { method: 'GET', match: isPrefix('/cutouts/'), handler: handleCutoutGet },

  // Messaging
  { method: 'GET', match: isExact('/conversations'), handler: handleConversationsList },
  { method: 'POST', match: isExact('/conversations'), handler: handleConversationsCreate },
  { method: 'PUT', match: isPrefix('/conversations/'), handler: handleConversationsUpdate },
  { method: 'DELETE', match: isPrefix('/conversations/'), handler: handleConversationsDelete },
  { method: 'GET', match: isExact('/messages'), handler: handleMessagesList },
  { method: 'POST', match: isExact('/messages'), handler: handleMessagesCreate },
  { method: 'PUT', match: (p) => p.startsWith('/messages/') && p.endsWith('/status'), handler: handleMessageStatusUpdate },
  { method: 'PUT', match: (p) => p.startsWith('/messages/') && p.endsWith('/reaction'), handler: handleMessageReaction },
  { method: 'PUT', match: isExact('/messages/status-batch'), handler: handleMessageStatusBatch },
  { method: 'PUT', match: (p) => p.startsWith('/messages/') && p.endsWith('/text'), handler: handleMessageChange },
  { method: 'DELETE', match: (p) => /^\/messages\/[^/]+$/.test(p), handler: handleMessageChange },

  // Artworks
  { method: 'GET', match: isExact('/artworks'), handler: handleArtworksList },
  { method: 'POST', match: isExact('/artworks'), handler: handleArtworksCreate },
  { method: 'PUT', match: isPrefix('/artworks/'), handler: handleArtworksUpdate },
  { method: 'DELETE', match: isPrefix('/artworks/'), handler: handleArtworksDelete },

  // Collections
  { method: 'GET', match: isExact('/collections'), handler: handleCollectionsList },
  { method: 'POST', match: isExact('/collections'), handler: handleCollectionsCreate },
  { method: 'PUT', match: isPrefix('/collections/'), handler: handleCollectionsUpdate },
  { method: 'DELETE', match: isPrefix('/collections/'), handler: handleCollectionsDelete },

  // Catalogs
  { method: 'GET', match: isExact('/catalogs'), handler: handleCatalogsList },
  { method: 'POST', match: isExact('/catalogs'), handler: handleCatalogsCreate },
  { method: 'PUT', match: isPrefix('/catalogs/'), handler: handleCatalogsUpdate },
  { method: 'DELETE', match: isPrefix('/catalogs/'), handler: handleCatalogsDelete },

  // The bell and unread inquiries: each person's own (inbox.ts)
  { method: 'GET', match: isExact('/inbox'), handler: handleInbox },
  { method: 'POST', match: isExact('/inbox/notifications'), handler: handleInboxNotifications },
  { method: 'POST', match: isExact('/inbox/read'), handler: handleInboxRead },

  // Inquiries
  { method: 'GET', match: isExact('/inquiries'), handler: handleInquiriesList },
  { method: 'POST', match: isExact('/inquiries'), handler: handleInquiriesCreate },
  { method: 'PUT', match: isPrefix('/inquiries/'), handler: handleInquiriesUpdate },
  { method: 'DELETE', match: isPrefix('/inquiries/'), handler: handleInquiriesDelete },

  // Inquiry messages
  { method: 'GET', match: isExact('/inquiry-messages'), handler: handleInquiryMessagesList },
  { method: 'POST', match: isExact('/inquiry-messages'), handler: handleInquiryMessagesCreate },
  { method: 'PUT', match: (p) => p.startsWith('/inquiry-messages/') && p.endsWith('/status'), handler: handleInquiryMessageStatusUpdate },
  { method: 'PUT', match: (p) => p.startsWith('/inquiry-messages/') && p.endsWith('/reaction'), handler: handleInquiryMessageReaction },
  { method: 'PUT', match: isExact('/inquiry-messages/status-batch'), handler: handleInquiryMessageStatusBatch },

  // Calendar events
  { method: 'GET', match: isExact('/events'), handler: handleEventsList },
  { method: 'POST', match: isExact('/events'), handler: handleEventsCreate },
  { method: 'PUT', match: isPrefix('/events/'), handler: handleEventsUpdate },
  { method: 'DELETE', match: isPrefix('/events/'), handler: handleEventsDelete },

  // Contacts
  // Billing: proformas, tax invoices, challans, notes and the billing setup (invoices.ts).
  ...invoiceRoutes({ logChange: logEntityChange, notify: queueHubNotify, archive: archiveStmts, ensureArtworks: ensureArtworksReady }),
  { method: 'GET', match: isExact('/contacts'), handler: handleContactsList },
  { method: 'POST', match: isExact('/contacts'), handler: handleContactsCreate },
  { method: 'POST', match: isExact('/contacts/import'), handler: handleContactsImport },
  { method: 'POST', match: isExact('/contacts/bulk-tags'), handler: handleContactsBulkTags },
  { method: 'GET', match: isExact('/contact-tags'), handler: handleContactTagsList },
  { method: 'POST', match: isExact('/contact-tags'), handler: handleContactTagsSave },
  { method: 'PUT', match: isPrefix('/contact-tags/'), handler: handleContactTagsSave },
  { method: 'DELETE', match: isPrefix('/contact-tags/'), handler: handleContactTagsDelete },
  { method: 'PUT', match: isPrefix('/contacts/'), handler: handleContactsUpdate },
  { method: 'DELETE', match: isPrefix('/contacts/'), handler: handleContactsDelete },

  // Deleted items archive (admin)
  { method: 'GET', match: isExact('/deleted-items'), handler: handleDeletedItemsList },
  { method: 'POST', match: isExact('/deleted-items/undo'), handler: handleDeletedItemsUndo },
  { method: 'POST', match: isPrefix('/deleted-items/'), handler: handleDeletedItemsRestore },
  { method: 'DELETE', match: isPrefix('/deleted-items'), handler: handleDeletedItemsPurge },

  // Settings
  { method: 'GET', match: isExact('/settings'), handler: handleSettingsGet },
  { method: 'POST', match: isExact('/settings'), handler: handleSettingsUpdate },

  // Push notifications
  { method: 'GET', match: isExact('/push/public-key'), handler: handlePushPublicKey },
  { method: 'POST', match: isExact('/push/subscribe'), handler: handlePushSubscribe },
  { method: 'POST', match: isExact('/push/unsubscribe'), handler: handlePushUnsubscribe },

  // Public holidays (India)
  { method: 'GET', match: isExact('/holidays'), handler: handleHolidaysGet },

  // Attendance (geofenced check-in/out)
  { method: 'GET', match: isExact('/attendance/stores'), handler: handleStoresList },
  { method: 'POST', match: isExact('/attendance/stores'), handler: handleStoresCreate },
  { method: 'PUT', match: isPrefix('/attendance/stores/'), handler: handleStoresUpdate },
  { method: 'DELETE', match: isPrefix('/attendance/stores/'), handler: handleStoresDelete },
  { method: 'GET', match: isExact('/attendance/me'), handler: handleAttendanceMe },
  { method: 'POST', match: isExact('/attendance/check-in'), handler: handleAttendanceCheckIn },
  { method: 'POST', match: isExact('/attendance/check-out'), handler: handleAttendanceCheckOut },
  { method: 'GET', match: isExact('/attendance/records'), handler: handleAttendanceRecords },
  { method: 'PATCH', match: isPrefix('/attendance/records/'), handler: handleAttendanceRecordClose },

  // Razorpay payment links (paymentLinks.ts)
  ...paymentLinkRoutes({ logActivity, sendPushToSection, ensureInvoicesTable }),
  { method: 'GET', match: isExact('/plan'), handler: handlePlanUsage },
  { method: 'GET', match: isExact('/billing'), handler: handleBillingGet },
  { method: 'POST', match: isExact('/billing/checkout'), handler: handleBillingCheckout },
  { method: 'POST', match: isExact('/billing/confirm'), handler: handleBillingConfirm },
  { method: 'POST', match: (p) => BILLING_RECHECK_PATH.test(p), handler: handleBillingRecheck },

  // Delta sync + realtime hub
  { method: 'GET', match: isExact('/sync'), handler: handleSync },
  { method: 'POST', match: isExact('/realtime/ticket'), handler: handleRealtimeTicket },
  { method: 'GET', match: isExact('/realtime/ws'), handler: handleRealtimeWs },
];

// Inside an organization: sign-in is the platform account's and the team is
// its memberships, so these replace the original account routes there.
const orgAppRoutes: Route[] = [
  ...orgAccountRoutes({
    publicUser: stripPassword,
    logChange: logEntityChange,
    closeConnections: revokeHubAsync,
    updateMe: handleAuthMeUpdate,
  }),
  ...routes,
];

// ── App Settings ──────────────────────────────────────────────────────────

/**
 * Catalog Studio's shared designs, one KV entry per setting, so saving one
 * can't overwrite another saved at the same time. 'global_settings' held
 * them all in one entry before; it is still read underneath.
 */
const SETTING_CHECKS: Record<string, (v: unknown) => boolean> = {
  customLogo1: v => typeof v === 'string' && v.length <= 2000,
  customLogo2: v => typeof v === 'string' && v.length <= 2000,
  endPageDesigns: v => Array.isArray(v) && v.length <= 50 && v.every(d => typeof d === 'string' && d.length <= 2000),
};

async function readSettings(kv: KVNamespace): Promise<Record<string, unknown>> {
  const names = Object.keys(SETTING_CHECKS);
  const [legacy, ...values] = await Promise.all([kv.get('global_settings'), ...names.map(n => kv.get(`global_settings:${n}`))]);
  const settings: Record<string, unknown> = legacy ? JSON.parse(legacy) : {};
  names.forEach((n, i) => { if (values[i] !== null) settings[n] = JSON.parse(values[i] as string); });
  return settings;
}

async function handleSettingsGet(ctx: Ctx) {
  if (!(await getSession(ctx.request, ctx.env.VAYU_KV))) return err('Unauthorized', 401);
  return json(await readSettings(ctx.env.VAYU_KV));
}

async function handleSettingsUpdate(ctx: Ctx) {
  // Signed in with Catalogs "edit" (ACCESS_TABLE): they are the catalog designs.
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const body = await ctx.request.json().catch(() => null);
  const entries = body && typeof body === 'object' && !Array.isArray(body) ? Object.entries(body) : [];
  if (entries.length === 0 || !entries.every(([k, v]) => Object.hasOwn(SETTING_CHECKS, k) && SETTING_CHECKS[k](v))) return err('Unknown or invalid setting');
  await Promise.all(entries.map(([k, v]) => ctx.env.VAYU_KV.put(`global_settings:${k}`, JSON.stringify(v))));
  return json(await readSettings(ctx.env.VAYU_KV));
}


// ── Main handler ───────────────────────────────────────────────────────────

// ── Realtime hub plumbing ───────────────────────────────────────────────

function hubStub(env: Env): DurableObjectStub | null {
  if (!env.SYNC_HUB) return null;
  return env.SYNC_HUB.get(env.SYNC_HUB.idFromName(workspaceId(env)));
}

/** Ask the hub to close every connection of a user (logout, removal). */
function revokeHubAsync(ctx: Ctx, userId: string): void {
  const stub = hubStub(ctx.env);
  if (!stub || !realtimeEnabled(ctx.env)) return;
  ctx.execCtx.waitUntil(stub.fetch('https://hub.internal/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-hub-key': rawRealtimeSecret(ctx.env) },
    body: JSON.stringify({ userId }),
  }).catch(() => undefined));
}

/** Connection-based presence from the hub, or null when unavailable. */
async function hubPresence(ctx: Ctx): Promise<Record<string, { isOnline: boolean; lastSeen: number }> | null> {
  const stub = hubStub(ctx.env);
  if (!stub || !realtimeEnabled(ctx.env)) return null;
  const res = await stub.fetch('https://hub.internal/presence', {
    headers: { 'x-hub-key': rawRealtimeSecret(ctx.env) },
  });
  if (!res.ok) return null;
  const body = await res.json<{ presence?: Record<string, { isOnline: boolean; lastSeen: number }> }>();
  return body.presence ?? null;
}

/**
 * Who is online: anyone with a live hub socket OR a recent KV heartbeat.
 * Both are needed while clients are mixed — app versions from before realtime
 * (and clients whose socket is down) only send heartbeats, and must not show
 * as offline just because the hub is up.
 */
async function combinedPresence(ctx: Ctx): Promise<Record<string, { isOnline: boolean; lastSeen: number }>> {
  const [hub, kv] = await Promise.all([
    hubPresence(ctx).catch(() => null),
    getPresenceMap(ctx.env.VAYU_KV),
  ]);
  if (!hub) return kv;
  const merged = { ...kv };
  for (const [userId, entry] of Object.entries(hub)) {
    merged[userId] = { isOnline: true, lastSeen: Math.max(entry.lastSeen, kv[userId]?.lastSeen ?? 0) };
  }
  return merged;
}

/** POST /realtime/ticket — a short-lived single-use connection ticket. */
async function handleRealtimeTicket(ctx: Ctx): Promise<Response> {
  if (!realtimeEnabled(ctx.env)) return err('Not found', 404);
  const session = await getSession(ctx.request, ctx.env.VAYU_KV);
  if (!session) return err('Unauthorized', 401);
  const now = Date.now();
  const ticket = await signTicket({
    jti: crypto.randomUUID(),
    uid: session.userId,
    wid: workspaceId(ctx.env),
    role: session.role,
    name: session.name,
    iat: now,
    exp: now + TICKET_TTL_MS,
  }, await resolveRealtimeSecret(ctx.env));
  return json({ ticket, ttlMs: TICKET_TTL_MS });
}

/**
 * GET /realtime/ws?ticket=... — upgrade into the workspace hub after Origin
 * validation. Browsers cannot set an Authorization header on a WebSocket
 * handshake, which is why the credential is the single-use ticket (never the
 * bearer token).
 */
function handleRealtimeWs(ctx: Ctx): Response | Promise<Response> {
  if (!realtimeEnabled(ctx.env)) return err('Not found', 404);
  if (ctx.request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return err('WebSocket upgrade required', 426);
  }
  // Origin check: same host, or an explicitly configured allowed origin.
  const origin = ctx.request.headers.get('Origin');
  if (!origin) return err('Origin required', 403);
  const allowed = new Set<string>([ctx.url.origin]);
  for (const extra of (ctx.env.REALTIME_ALLOWED_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean)) {
    allowed.add(extra);
  }
  if (!allowed.has(origin)) return err('Origin not allowed', 403);
  const ticket = ctx.url.searchParams.get('ticket') ?? '';
  if (!ticket) return err('ticket is required', 401);
  const stub = hubStub(ctx.env)!;
  return stub.fetch(`https://hub.internal/connect?ticket=${encodeURIComponent(ticket)}`, {
    headers: {
      'Upgrade': 'websocket',
      'x-hub-key': rawRealtimeSecret(ctx.env),
      'Origin': origin,
    },
  });
}

/**
 * This Worker is the API only; the pages are other Workers (docs/HOSTING.md).
 * A browser opening a page on its own address (api.) is sent to the app.
 */
function pageVisit(request: Request): Response | null {
  if (request.headers.get('Sec-Fetch-Mode') !== 'navigate') return null;
  const page = new URL(request.url);
  if (/^\/api(\/|$)/.test(page.pathname)) return null;
  return Response.redirect(APP_ORIGIN + page.pathname + page.search, 302);
}

// ── Analytics Engine instrumentation ────────────────────────────────────
// One data point per request, written inside the request (no extra browser
// telemetry call). Records the normalized route — never tokens, cookies,
// bodies, emails or query strings. Wall-clock duration, which is deliberately
// different from Worker CPU time. Telemetry failure never fails the request.

function writeAnalytics(
  env: Env, request: Request, route: string,
  status: number, durationMs: number, isWebSocket: boolean,
): void {
  if (!env.ANALYTICS) return;
  try {
    const metrics = requestMetrics(request);
    env.ANALYTICS.writeDataPoint({
      // How it signed in: cookie, bearer (the old token, until LEGACY_BEARER_UNTIL), none, or platform.
      blobs: [route, request.method, workspaceId(env), isWebSocket ? 'ws' : 'http', request.headers.get(AUTH_KIND_HEADER) ?? 'platform'],
      doubles: [
        status,
        durationMs,
        metrics.d1RowsRead,
        metrics.d1RowsWritten,
        metrics.kvOps,
        // Where the time went (summed waits; side-by-side calls each count).
        metrics.gateMs,
        metrics.d1Ms,
        metrics.kvMs,
        metrics.d1Queries,
      ],
    });
  } catch {
    /* telemetry must never break the request */
  }
}

/**
 * The same timings as a Server-Timing header, readable in the browser's
 * network panel. Durations only: no names, ids or queries.
 */
function withServerTiming(response: Response, request: Request, totalMs: number): Response {
  if (response.status === 101) return response;
  const m = requestMetrics(request);
  try {
    response.headers.set('Server-Timing', `gate;dur=${m.gateMs}, d1;dur=${m.d1Ms}, kv;dur=${m.kvMs}, total;dur=${totalMs}`);
    // An organization's data is never kept by a browser or shared cache;
    // responses that set their own policy (files) keep it.
    if (!response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'no-store');
  } catch {
    // Immutable headers (a response passed through as is): skip the timing.
  }
  return response;
}

/**
 * A change to accounts, members, roles or sign-ins. This isolate then stops
 * trusting the access answers it remembered (orgApp.ts, ACCESS_MEMO_MS), so
 * the change applies here at once. Presence heartbeats change none of that.
 */
function changesAccess(request: Request): boolean {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return false;
  const path = new URL(request.url).pathname;
  if (/\/auth\/presence(\/|$)/.test(path)) return false;
  return path.startsWith('/api/v2/') || /^\/api\/(o\/[^/]+\/)?(auth|team)(\/|$)/.test(path);
}

/** Signing in, or swapping the old token: no session to protect yet, so a trusted origin is enough. */
const CSRF_TOKEN_EXEMPT = new Set(['/api/auth/login', '/api/auth/setup', '/api/auth/session']);

async function legacyCsrfProblem(request: Request, env: Env, auth: { kind: AuthKind; token: string | null }): Promise<{ error: string; code: string } | null> {
  // Signing in (no session to ride on yet): a browser always sends Origin on
  // a cross-site POST, so only a present, untrusted Origin is refused.
  // Callers outside a browser send none and are fine.
  if (CSRF_TOKEN_EXEMPT.has(new URL(request.url).pathname)) {
    const origin = request.headers.get('Origin');
    return origin && !trustedOrigins(request, env).has(origin) ? { code: 'csrf_origin', error: 'This request came from a page that is not allowed.' } : null;
  }
  return csrfProblem(request, env, auth.kind, auth.token);
}

/**
 * For /api/o/<id>/…: the request as the app's routes expect it (/api/…), that
 * organization's storage, and the member's session. Other requests pass
 * through unchanged.
 */
async function organizationScope(request: Request, env: Env): Promise<Response | { request: Request; env: Env; orgUser: string | null }> {
  const orgMatch = ORG_PATH.exec(new URL(request.url).pathname);
  if (!orgMatch) return { request, env, orgUser: null };
  let opened: Awaited<ReturnType<typeof openOrgRequest>>;
  try {
    opened = await openOrgRequest(request, env, orgMatch[1], orgMatch[2] ?? '/');
  } catch (e) {
    console.error('Opening an organization failed:', e);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
  if (opened instanceof Response) return opened;
  const inner = new URL(request.url);
  inner.pathname = `/api${orgMatch[2] ?? '/'}`;
  const scoped = new Request(inner, request);
  primeSession(scoped, opened.session);
  // Keyed by the signed-in device (its session), so someone's phone and laptop don't share one request limit.
  const device = opened.session ? opened.session.platformSessionId ?? opened.session.userId : null;
  return { request: scoped, env: opened.env, orgUser: device ? `${opened.orgId}:${device}` : null };
}

/**
 * The original app's sign-in: cookie (or, until the cutoff, the old bearer
 * token), and CSRF checks on cookie-signed changes. A refusal comes back as
 * the response; `closed` marks a session that counts as signed out.
 */
async function originalSignInGate(request: Request, env: Env): Promise<Response | { request: Request; closed: boolean }> {
  const auth = normalizeAuth(request, env);
  const problem = await legacyCsrfProblem(auth.request, env, auth);
  if (problem) {
    // Read the refused body first: leaving it unread on a rebuilt request
    // upsets the connection for the caller's next request.
    await auth.request.arrayBuffer().catch(() => undefined);
    return json(problem, 403);
  }
  // Closed from the control centre (platform/originalSignIn.ts): no new
  // original session, and an existing one counts as signed out, so the
  // app shows its sign-in screen, which uses the platform account.
  if (await originalSignInOpen(env.PLATFORM_DB)) return { request: auth.request, closed: false };
  if (CSRF_TOKEN_EXEMPT.has(new URL(auth.request.url).pathname)) {
    await auth.request.arrayBuffer().catch(() => undefined);
    return json({ error: 'Sign in with your email account on the sign-in screen.', code: 'original_signin_closed' }, 403);
  }
  if (!auth.token) return { request: auth.request, closed: false };
  primeSession(auth.request, null);
  return { request: auth.request, closed: true };
}

/** Runs the route; an unexpected error becomes a plain 500 (the details go to the logs only). */
async function safeDispatch(ctx: Ctx, env: Env, orgUser: Parameters<typeof dispatch>[2], route: string): Promise<Response> {
  try {
    const response = await dispatch(ctx, env, orgUser);
    // A refused request whose body nobody read: let it go, so the connection stays usable.
    if (ctx.request.body && !ctx.request.bodyUsed) await ctx.request.arrayBuffer().catch(() => undefined);
    return response;
  } catch (e) {
    // Internal messages can reveal table names, queries or other internals.
    console.error(`Unhandled error on ${ctx.request.method} ${route}:`, e);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
}

export default {
  async fetch(request: Request, env: Env, execCtx: ExecutionContext): Promise<Response> {
    // Putting a backup back (platform/backup.ts): nothing else may read or write until it is done.
    if (env.RESTORE_FROM) return json({ error: 'We are restoring the app. Please try again later.' }, 503);
    const startedAt = Date.now();
    useSetupStore(env.VAYU_KV);
    const accessChange = changesAccess(request);
    const ingress = await webhookIngressLimit(request, env);
    if (ingress) return ingress;
    // MSG91's delivery reports and WhatsApp fetching an invite's picture: no sign-in (social.ts).
    const social = await handleSocialPublic(request, env);
    if (social) return social;
    // Platform (SaaS) API. Handled first so the legacy wildcard CORS below
    // never applies to cookie-authenticated routes.
    const early = pageVisit(request) ?? await handlePlatformRequest(request, env, {
      waitUntil: work => execCtx.waitUntil(work),
      // The organization whose account the app's payment links use: its
      // webhook updates those links, as the shared account's webhook does.
      // Razorpay events for an organization's own account. A payment link
      // lives where it was made: in the organization's own workspace, or, for
      // the organization chosen for the original app's links, in the original
      // storage. Unknown links (made on Razorpay's dashboard) are recorded in
      // the workspace the account belongs to.
      onPaymentEvent: (orgId, event) => routeOrgPaymentEvent(request, env, execCtx, orgId, event),
    });
    if (early) {
      if (accessChange) forgetOrgAccess();
      return early;
    }
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    // An organization's app: /api/o/<id>/<path> runs the same routes on that
    // organization's storage, signed in with a platform account (orgApp.ts).
    // The original app's sign-in: cookie (or, until the cutoff, the old
    // bearer token), and CSRF checks on cookie-signed changes. Organization
    // requests use the platform session and are checked in openOrgRequest.
    let originalClosed = false;
    if (!ORG_PATH.test(new URL(request.url).pathname)) {
      const gate = await originalSignInGate(request, env);
      if (gate instanceof Response) return gate;
      ({ request, closed: originalClosed } = gate);
    }
    const gateStartedAt = Date.now();
    const scope = await organizationScope(request, env);
    if (scope instanceof Response) return scope;
    ({ request, env } = scope);
    requestMetrics(request).gateMs = Date.now() - gateStartedAt;
    const orgUser = scope.orgUser;

    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api/, '');
    // Per-request bindings view that counts KV ops and D1 rows as handlers
    // use them; everything downstream keeps using ctx.env unchanged.
    const tracked = trackedEnv(request, env);
    const ctx: Ctx = { request, env: tracked, url, path, method: request.method, execCtx };
    execCtx.waitUntil(eraseMySpaceData(env).catch(e => console.error('My Space data erase failed:', e)));

    const route = normalizeRoute(path);
    let response = await safeDispatch(ctx, env, orgUser, route);
    response = originalClosed && response.status === 401
      ? json({ error: 'Unauthorized', reason: 'original-signin-closed' }, 401)
      : await explainSignedOut(response, request, env);
    if (accessChange) forgetOrgAccess();
    const totalMs = Date.now() - startedAt;
    // 101 marks the WebSocket upgrade; everything else is an ordinary call.
    execCtx.waitUntil(Promise.resolve().then(() =>
      writeAnalytics(env, request, route, response.status, totalMs, response.status === 101),
    ));
    return withServerTiming(response, request, totalMs);
  },

  /**
   * Every 10 minutes: send notices that are due (including earlier failures),
   * and carry on a started payment-key rotation one batch at a time. Each job
   * fails on its own; one failing never stops the others.
   */
  scheduled(_controller: ScheduledController, env: Env, execCtx: ExecutionContext): void {
    // Recovering into an empty deployment (docs/RECOVERY.md), instead of the usual jobs.
    if (env.RESTORE_FROM) {
      execCtx.waitUntil(runRestore(env).catch(e => console.error('restore failed:', e)));
      return;
    }
    const db = env.PLATFORM_DB;
    if (!db) {
      execCtx.waitUntil(reconcileAllWorkspaces(env, execCtx).catch(e => console.error('scheduled payment reconciliation failed', safeError(e))));
      return;
    }
    // Each job's outcome is recorded, shown in System health, and a failure
    // is emailed to the provider (platform/jobs.ts).
    execCtx.waitUntil(recordRun(db));
    if (emailConfigured(env)) {
      execCtx.waitUntil(runJob(db, 'email', async () => {
        const r = await deliverOutbox(env, db, 50);
        if (r.sent || r.failed) console.log(`outbox: ${r.sent} sent, ${r.failed} failed`);
      }));
    }
    if (secretsConfigured(env)) {
      execCtx.waitUntil(runJob(db, 'key-rotation', () => runRotationBatch(env, db, null)));
    }
    execCtx.waitUntil(runJob(db, 'payment-reconciliation', () => reconcileAllWorkspaces(env, execCtx)));
    execCtx.waitUntil(runJob(db, 'invites', () => deliverDueInvites(env)));
    execCtx.waitUntil(runJob(db, 'invite-resend', () => autoResendDue(env)));
    execCtx.waitUntil(runJob(db, 'backup', () => runBackup(env, db)));
  },
};
