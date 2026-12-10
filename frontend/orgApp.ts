// The app, per organization.
//
// Requests to /api/o/<organization id>/<path> run the app's normal routes for
// that organization. On the way in (openOrgRequest):
//
//   1. The organization must exist and be active.
//   2. The caller's platform sign-in (Better Auth cookie) is checked, and so
//      is their membership, on every request: removing someone takes effect
//      at once. Signed in but not a member, or no such organization: the same
//      404, so the address reveals nothing. Private viewing rooms are the only
//      routes that work without a sign-in (a client with a link).
//   3. The request gets that organization's storage (orgStorageEnv): its own
//      database, files and settings, or, for the organization that owns the
//      original app's data, the original ones.
//   4. The member's record in the app (name, app role, store) is found or
//      created, and becomes the request's session, so every existing handler
//      and permission check works unchanged.
//
// Requests to /api/<path> without an organization keep working exactly as
// before, with the original app's own sign-in, for installed copies of the
// app that have not signed in again yet.

import { getAuth, resolveAuthOrigin } from './platform/auth';
import { getEffectiveLoginMethods } from './platform/settings';
import { resolveEntitlements } from './platform/plans';
import { fromTrustedPage } from './sessionCookies';
import { orgDatabase, orgFilePrefix, orgKvPrefix, prefixedBucket, prefixedKv } from './orgStorage';
import { text } from './rows';
import type { Env, SessionData } from './workerEnv';
import type { SectionId } from './permissions';
import type { StoredUser } from './workerRoles';
import { deviceLabel, type DeviceSummary } from './deviceSessions';

export const ORG_PATH = /^\/api\/o\/([A-Za-z0-9-]{1,64})(\/[^?]*)?$/;

export type AppStorage = 'own' | 'original';
export type MemberRole = 'owner' | 'admin' | 'manager' | 'staff';

interface OrgRow {
  id: string;
  name: string;
  status: string;
  app_storage: AppStorage;
  role: MemberRole | null;
  member_status: string | null;
  app_user_id: string | null;
}

/** The bindings the app's handlers use, pointed at one organization's storage. */
export function orgStorageEnv(env: Env, org: { id: string; app_storage: AppStorage }): Env {
  if (org.app_storage === 'original') {
    return { ...env, ORG_ID: org.id, ORG_STORAGE: 'original', FILES_BASE: '/api/files/', SHARED_KV: env.VAYU_KV };
  }
  if (!env.ORG_APP_DB) throw new Error('Organization app storage (ORG_APP_DB) is not configured.');
  return {
    ...env,
    ORG_ID: org.id,
    ORG_STORAGE: 'own',
    VAYU_DB: orgDatabase(env.ORG_APP_DB, org.id),
    VAYU_KV: prefixedKv(env.VAYU_KV, orgKvPrefix(org.id)),
    SHARED_KV: env.VAYU_KV,
    VAYU_R2: prefixedBucket(env.VAYU_R2, orgFilePrefix(org.id)),
    // Realtime: one hub per organization, so updates never cross over.
    WORKSPACE_ID: `org-${org.id}`,
    FILES_BASE: `/api/o/${org.id}/files/`,
  };
}

/** The app role a new member starts with: owners and admins run the app. */
export function defaultAppRole(role: MemberRole): string {
  return role === 'owner' || role === 'admin' ? 'admin' : 'user';
}

/**
 * The member's record in the organization's app data, created on first use.
 * Holds what the app needs (name, app role, store); sign-in stays with the
 * platform account, so there is no password here.
 */
export async function ensureAppUser(
  orgEnv: Env,
  member: { appUserId: string; name: string; email: string; role: MemberRole; appRole?: string },
): Promise<StoredUser> {
  const key = `auth:user:${member.appUserId}`;
  const raw = await orgEnv.VAYU_KV.get(key);
  const email = member.email.toLowerCase();
  if (raw) {
    const existing = JSON.parse(raw) as StoredUser;
    if (existing.email?.toLowerCase() === email) return existing;
    // The account's email changed (platform/accountEmail.ts): follow it.
    const moved: StoredUser = { ...existing, email };
    await orgEnv.VAYU_KV.put(key, JSON.stringify(moved));
    await orgEnv.VAYU_KV.put(`auth:email:${email}`, member.appUserId);
    const old = existing.email?.toLowerCase();
    if (old && (await orgEnv.VAYU_KV.get(`auth:email:${old}`)) === member.appUserId) await orgEnv.VAYU_KV.delete(`auth:email:${old}`);
    return moved;
  }
  const record: StoredUser = {
    id: member.appUserId,
    name: member.name || email,
    email,
    hashedPassword: '',
    role: member.appRole ?? defaultAppRole(member.role),
    createdAt: Date.now(),
  };
  await orgEnv.VAYU_KV.put(key, JSON.stringify(record));
  await orgEnv.VAYU_KV.put(`auth:email:${email}`, member.appUserId);
  return record;
}

/** Routes a client reaches with a private link and no account. */
function isPublicPath(rest: string): boolean {
  return rest.startsWith('/viewing/');
}

const notFound = () => Response.json({ error: 'Not found' }, { status: 404 });

// Whether the organization's plan lets it work (active, trialing, or no plan
// yet), and which plan-gated sections it leaves out, remembered for a minute
// per organization: it changes rarely, and every request asks.
const planMemo = new Map<string, { at: number; active: boolean; sectionsOff: SectionId[] }>();

/**
 * Plan modules that switch a whole app section on or off (planFields.ts).
 * The staff roster and meetings so far: the older modules are shown on plans but not yet
 * enforced (docs/PLANS.md), and switching them on now would lock
 * organizations out of screens they use today.
 */
export const PLAN_GATED_SECTIONS: { module: string; section: SectionId }[] = [
  { module: 'staffRoster', section: 'schedule' },
  { module: 'meetings', section: 'meetings' },
];

/** After a plan payment, so this isolate lets the organization in at once (others within a minute). */
export function forgetPlanActive(orgId: string): void {
  planMemo.delete(orgId);
}

/**
 * What a member can still reach while the plan isn't active: the plan, and
 * paying for it (owners and admins), and signing out.
 */
function reachableWithoutPlan(rest: string): boolean {
  return rest === '/plan' || rest === '/billing' || rest.startsWith('/billing/') || rest === '/auth/logout';
}
async function planState(db: D1Database, orgId: string): Promise<{ active: boolean; sectionsOff: SectionId[] }> {
  const hit = planMemo.get(orgId);
  if (hit && Date.now() - hit.at < 60_000) return hit;
  const { active, limits } = await resolveEntitlements(db, orgId);
  const sectionsOff = PLAN_GATED_SECTIONS.filter(g => limits.modules[g.module] === false).map(g => g.section);
  if (planMemo.size > 1000) planMemo.clear();
  const state = { at: Date.now(), active, sectionsOff };
  planMemo.set(orgId, state);
  return state;
}

// ── A short memory of the access check ──────────────────────────────────────
// Every request used to ask the database who is signed in, whether they are a
// member and what their app record says: about 0.7 s of each request in
// production (2026-10). A confirmed answer is now reused for ACCESS_MEMO_MS on
// this isolate. The cost, agreed with the owner: a removed member, a disabled
// account or a signed-out device can keep working for up to that long on
// other isolates. On the isolate that made the change it applies at once
// (forgetOrgAccess, called by the router on every change to accounts,
// members, roles or sign-ins).
const ACCESS_MEMO_MS = 30_000;

type PlatformSignIn = { user: { id: string; name: string; email: string } | null; expiresAt: number; sessionId?: string };
const signInMemo = new Map<string, { at: number; value: PlatformSignIn }>();
const memberMemo = new Map<string, { at: number; value: OrgRow }>();
const appUserMemo = new Map<string, { at: number; value: StoredUser }>();

function recall<T>(memo: Map<string, { at: number; value: T }>, key: string): T | undefined {
  const hit = memo.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at < ACCESS_MEMO_MS) return hit.value;
  memo.delete(key);
  return undefined;
}

function remember<T>(memo: Map<string, { at: number; value: T }>, key: string, value: T): void {
  if (memo.size > 2000) memo.clear();
  memo.set(key, { at: Date.now(), value });
}

/** Drops everything this isolate remembers about sign-ins, members and plans. */
export function forgetOrgAccess(): void {
  signInMemo.clear();
  memberMemo.clear();
  appUserMemo.clear();
  planMemo.clear();
}

/** The Better Auth session cookie's value (prefix "as", with or without __Secure-). */
function sessionCookie(request: Request): string | null {
  const match = /(?:^|;\s*)(?:__Secure-)?as\.session_token=([^;]+)/.exec(request.headers.get('Cookie') ?? '');
  return match ? match[1] : null;
}

/** The platform account signed in on this request (Better Auth cookie), if any. */
async function platformSignIn(request: Request, env: Env, db: D1Database): Promise<PlatformSignIn> {
  const cookie = sessionCookie(request);
  const known = cookie ? recall(signInMemo, cookie) : undefined;
  if (known && known.expiresAt > Date.now()) return known;
  if (!cookie) return lookUpSignIn(request, env, db, null);
  // The app opens with several requests at once: they share one lookup instead of each making it.
  const pending = signInPending.get(cookie);
  if (pending) return pending;
  const lookup = lookUpSignIn(request, env, db, cookie);
  signInPending.set(cookie, lookup);
  try { return await lookup; } finally { signInPending.delete(cookie); }
}

const signInPending = new Map<string, Promise<PlatformSignIn>>();

async function lookUpSignIn(request: Request, env: Env, db: D1Database, cookie: string | null): Promise<PlatformSignIn> {
  const authOrigin = resolveAuthOrigin(env, new URL(request.url));
  if (!authOrigin) return { user: null, expiresAt: 0 };
  const auth = await getAuth(env, db, authOrigin, await getEffectiveLoginMethods(env, db));
  const signedIn = await auth.api.getSession({ headers: request.headers, query: { disableRefresh: true } });
  if (!signedIn) return { user: null, expiresAt: 0 };
  const value = { user: signedIn.user, expiresAt: new Date(signedIn.session.expiresAt).getTime(), sessionId: signedIn.session.id };
  // Only a confirmed sign-in is remembered: a signed-out answer is asked again.
  if (cookie) remember(signInMemo, cookie, value);
  return value;
}

/** The organization, with the caller's membership in it (remembered while active). */
async function orgMembership(db: D1Database, orgId: string, userId: string | null): Promise<OrgRow | null> {
  const key = `${orgId}|${userId ?? ''}`;
  const known = userId ? recall(memberMemo, key) : undefined;
  if (known) return known;
  const row = await db.prepare(
    `SELECT o.id, o.name, o.status, o.app_storage, m.role, m.status AS member_status, m.app_user_id
     FROM organizations o LEFT JOIN memberships m ON m.org_id = o.id AND m.user_id = ?
     WHERE o.id = ?`,
  ).bind(userId ?? '', orgId).first<OrgRow>();
  // Only an active member of an active organization is remembered: anything
  // else (paused, removed, not a member) is asked again every time.
  if (row && userId && row.status === 'active' && row.member_status === 'active') remember(memberMemo, key, row);
  return row;
}

export interface OpenedOrg {
  env: Env;
  session: SessionData | null;
  orgId: string;
}

/**
 * Who may not open this organization: someone signed in but not a member
 * gets the same answer as for no such organization, and only members learn
 * that it is paused.
 */
function accessRefusal(row: OrgRow, signedIn: boolean, member: string | null, rest: string): Response | null {
  if (signedIn && !member && !isPublicPath(rest)) return notFound();
  if (row.status === 'active') return null;
  if (!member) return notFound();
  return Response.json({ error: 'This workspace is paused. Contact support to restore it.', code: 'org_inactive' }, { status: 403 });
}

export async function openOrgRequest(request: Request, env: Env, orgId: string, rest: string): Promise<Response | OpenedOrg> {
  const db = env.PLATFORM_DB;
  if (!db || !env.BETTER_AUTH_SECRET) return notFound();

  // Changes only from our own pages: a trusted Origin, or (a browser that
  // sent none) Sec-Fetch-Site: same-origin. A missing Origin is no longer
  // waved through. The session cookie is SameSite=Lax too.
  if (!fromTrustedPage(request, env)) {
    return Response.json({ error: 'Forbidden', code: 'csrf_origin' }, { status: 403 });
  }

  const { user, expiresAt, sessionId } = await platformSignIn(request, env, db);
  // Signed out: the same answer whether or not the organization exists, and
  // before looking it up (only the public viewing pages work signed out).
  if (!user && !isPublicPath(rest)) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  // Asked alongside the membership (each is a database round trip); used only once membership is confirmed.
  const planLookup = user ? planState(db, orgId) : null;
  planLookup?.catch(() => {}); // a refusal below never reads it; its error must not go unhandled
  const row = await orgMembership(db, orgId, user?.id ?? null);
  if (!row) return notFound();

  const member = user && row.role && row.member_status === 'active' ? row.role : null;
  const refused = accessRefusal(row, !!user, member, rest);
  if (refused) return refused;

  const storageEnv = orgStorageEnv(env, row);
  const appUser = async (signedIn: NonNullable<PlatformSignIn['user']>, role: MemberRole): Promise<StoredUser> => {
    const key = `${orgId}|${row.app_user_id ?? signedIn.id}|${signedIn.email.toLowerCase()}`;
    const known = recall(appUserMemo, key);
    if (known) return known;
    const record = await ensureAppUser(storageEnv, { appUserId: row.app_user_id ?? signedIn.id, name: signedIn.name, email: signedIn.email, role });
    remember(appUserMemo, key, record);
    return record;
  };
  // Side by side: the plan and the member's app record don't depend on each other.
  const [plan, record] = user && member
    ? await Promise.all([planLookup ?? planState(db, orgId), appUser(user, member)])
    : [null, null];
  if (plan && !reachableWithoutPlan(rest) && !plan.active) {
    return Response.json({ error: 'This workspace opens once its plan is active (payment or renewal). Contact us if this is unexpected.', code: 'subscription_inactive' }, { status: 402 });
  }

  const orgEnv: Env = { ...storageEnv, SECTIONS_OFF: plan?.sectionsOff ?? [] };
  let session: SessionData | null = null;
  if (user && member && record) {
    session = {
      userId: record.id, email: record.email, name: record.name, role: record.role, expiresAt,
      platformUserId: user.id, platformSessionId: sessionId, orgRole: member,
    };
  }
  return { env: orgEnv, session, orgId };
}

/**
 * The organization's active members, as the app's user records (created for
 * anyone who has not opened the app yet), for the team list and pickers.
 */
export async function orgMemberRecords(env: Env): Promise<StoredUser[]> {
  const db = env.PLATFORM_DB;
  if (!db || !env.ORG_ID) return [];
  const { results } = await db.prepare(
    `SELECT m.role, m.app_user_id, u.id AS user_id, u.name, u.email FROM memberships m
     JOIN "user" u ON u.id = m.user_id WHERE m.org_id = ? AND m.status = 'active'`,
  ).bind(env.ORG_ID).all<{ role: MemberRole; app_user_id: string | null; user_id: string; name: string; email: string }>();
  return Promise.all(results.map(m => ensureAppUser(env, {
    appUserId: m.app_user_id ?? m.user_id, name: m.name, email: m.email, role: m.role,
  })));
}

// Members sign in with platform accounts, so their devices are platform
// sessions: the app's own device index only knows the original sign-in.

/** D1 keeps Better Auth's dates as ISO text. */
const sessionTime = (value: unknown): number => {
  const ms = typeof value === 'number' ? value : Date.parse(text(value));
  return Number.isFinite(ms) ? ms : 0;
};

/** Each active member's signed-in devices, keyed by app user id. */
export async function orgMemberDevices(env: Env, currentSessionId?: string): Promise<Map<string, DeviceSummary[]>> {
  const byUser = new Map<string, DeviceSummary[]>();
  const db = env.PLATFORM_DB;
  if (!db || !env.ORG_ID) return byUser;
  const { results } = await db.prepare(
    `SELECT COALESCE(m.app_user_id, m.user_id) AS app_id, s.id, s.userAgent, s.createdAt, s.updatedAt
     FROM memberships m JOIN session s ON s.userId = m.user_id
     WHERE m.org_id = ? AND m.status = 'active' AND s.expiresAt > ?
     ORDER BY s.updatedAt DESC`,
  ).bind(env.ORG_ID, new Date().toISOString()).all<{ app_id: string; id: string; userAgent: string | null; createdAt: unknown; updatedAt: unknown }>();
  for (const r of results) {
    const device: DeviceSummary = {
      id: r.id, label: deviceLabel(r.userAgent), createdAt: sessionTime(r.createdAt), lastUsedAt: sessionTime(r.updatedAt),
    };
    if (currentSessionId) device.current = r.id === currentSessionId;
    byUser.set(r.app_id, [...(byUser.get(r.app_id) ?? []), device]);
  }
  return byUser;
}

/**
 * Admin: sign a member out of one device (`only`, a session id) or all of
 * them. A platform session is that person's sign-in everywhere, so this
 * signs the device out of every workspace. The admin's own current device
 * (`keepSessionId`) is never signed out here. Returns how many were.
 */
export async function signOutOrgMemberDevices(env: Env, appUserId: string, keepSessionId: string | undefined, only?: string): Promise<number | null> {
  const db = env.PLATFORM_DB;
  if (!db || !env.ORG_ID) return null;
  const member = await db.prepare(
    'SELECT user_id FROM memberships WHERE org_id = ? AND COALESCE(app_user_id, user_id) = ?',
  ).bind(env.ORG_ID, appUserId).first<{ user_id: string }>();
  if (!member) return null;
  const keep = keepSessionId ?? '';
  const result = only
    ? await db.prepare('DELETE FROM session WHERE id = ? AND userId = ? AND id <> ?').bind(only, member.user_id, keep).run()
    : await db.prepare('DELETE FROM session WHERE userId = ? AND id <> ?').bind(member.user_id, keep).run();
  return result.meta.changes ?? 0;
}
