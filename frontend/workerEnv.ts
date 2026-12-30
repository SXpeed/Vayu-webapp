// Shared worker-side types and small helpers. Lives in its own module so the
// Durable Object (frontend/realtime.ts) and the delta-sync endpoint
// (frontend/deltaSync.ts) can import the same Env without a circular import
// back into worker.ts.

import type { SectionId } from './permissions';

export interface Env {
  /** Sign-in attempts per IP address, per minute (wrangler.json "ratelimits"). */
  LOGIN_IP_LIMITER?: RateLimit;
  /** Sign-in attempts per email address, per minute. */
  LOGIN_EMAIL_LIMITER?: RateLimit;
  /** API calls per signed-in device, per minute. */
  API_LIMITER?: RateLimit;
  // Costly routes and webhook ingress (frontend/rateLimits.ts).
  PAYMENT_LINK_LIMITER?: RateLimit;
  COSTLY_USER_LIMITER?: RateLimit;
  COSTLY_ORG_LIMITER?: RateLimit;
  WEBHOOK_INGRESS_LIMITER?: RateLimit;
  VAYU_KV: KVNamespace;
  VAYU_R2: R2Bucket;
  /** Cloudflare Images, for cutouts. Absent locally: the app then cuts out on the device. */
  IMAGES?: ImagesBinding;
  VAYU_DB: D1Database;
  // Razorpay credentials — set via `wrangler secret put <NAME>`.
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;
  // Rotating the shared webhook secret: the old one (a secret) still verifies
  // Razorpay's retries until this time (ISO 8601, a var; at most a day after
  // the change is enough: Razorpay retries for 24 hours).
  RAZORPAY_WEBHOOK_SECRET_PREVIOUS?: string;
  RAZORPAY_WEBHOOK_SECRET_PREVIOUS_UNTIL?: string;
  // Calendarific (Indian public holidays & festivals) — set via `wrangler secret put`.
  CALENDARIFIC_API_KEY?: string;
  // HMAC secret shared by the Worker and the SyncHub Durable Object. Used for
  // realtime connection tickets. Set via `wrangler secret put REALTIME_SECRET`
  // (at least 32 characters). Without it realtime stays off — see realtimeEnabled().
  REALTIME_SECRET?: string;
  // Bindings added for the sync/realtime rollout. Optional in the type so the
  // worker still typechecks (and runs) before the wrangler config is updated.
  SYNC_HUB?: DurableObjectNamespace;
  ANALYTICS?: AnalyticsEngineDataset;
  WORKSPACE_ID?: string;
  // Extra allowed origin(s) for the WebSocket handshake, comma-separated.
  // Same-origin always works; set this only if the app is served from another
  // origin than the API.
  REALTIME_ALLOWED_ORIGIN?: string;

  // ── Platform (SaaS) layer — see frontend/platform/ ──────────────────────
  // Central platform database: identity, provider admins, settings, audit.
  // Absent until the database is created; /api/v2 then answers 503.
  PLATFORM_DB?: D1Database;
  // Better Auth signing/encryption secret (`wrangler secret put
  // BETTER_AUTH_SECRET`), at least 32 characters, different per environment.
  BETTER_AUTH_SECRET?: string;
  // Comma-separated origins the auth layer serves, e.g.
  // "https://app.ateliersupport.com,https://admin.ateliersupport.com".
  // A request's origin must be one of these, or auth fails closed.
  AUTH_ORIGINS?: string;
  // Google OAuth client. Google sign-in stays unavailable until both are set
  // AND a provider admin switches it on in the control panel.
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  // Cloudflare Turnstile on sign-up and "Forgot password?" (platform/auth.ts).
  // Off until both are set: the site key is public, the secret is a secret.
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  // Tests only: a stand-in for Cloudflare's siteverify endpoint.
  TURNSTILE_VERIFY_URL?: string;
  // Host the provider control panel is served on (e.g.
  // admin.ateliersupport.com). When set, admin APIs answer only there. This
  // is defense in depth; the provider_admins check is the real boundary.
  ADMIN_HOST?: string;
  // Tests only, honoured only with PLATFORM_ENV=development: a local
  // stand-in for https://api.razorpay.com (platform/payments.ts).
  RAZORPAY_API_BASE?: string;
  // Tests only, honoured only with PLATFORM_ENV=development: a local
  // stand-in for https://control.msg91.com (social.ts).
  MSG91_API_BASE?: string;
  // The API's own address (https://api.ateliersupport.com), for addresses
  // given to outside callers such as the Razorpay webhook. Unset, those use
  // the address the request came in on.
  API_ORIGIN?: string;
  // Tests only, development only: how long "an hour" is for Social's resend delay and WhatsApp's 24-hour reply window.
  SOCIAL_HOUR_MS?: string;
  // "development" relaxes nothing security-relevant except letting a single
  // AUTH_ORIGINS entry stand in for the dev proxy's rewritten Host header.
  PLATFORM_ENV?: string;
  // "off" lets provider admins work without 2FA. Only for local development.
  ADMIN_REQUIRE_2FA?: string;
  // Encrypts organizations' own payment-provider credentials at rest
  // (frontend/platform/secrets.ts): 32 random bytes, base64, a Worker secret.
  // Without it, connecting a Razorpay account is refused.
  PAYMENT_SECRETS_KEY?: string;
  // Key rotation (secrets.ts): further keys as JSON {"k1":"<base64>"} (Worker
  // secret), and which key id encrypts new values (default "k0", the key above).
  PAYMENT_SECRETS_KEYS?: string;
  PAYMENT_SECRETS_ACTIVE_KID?: string;
  // "on": the original app (no organization, /api) may still make payment
  // links, in the shared RAZORPAY_* account only. Off or unset: that route
  // answers 410 and links are made from a workspace (/api/o/<org>).
  LEGACY_PAYMENT_LINKS?: string;
  // The old sign-in token kept by JavaScript (Authorization: Bearer) is still
  // accepted, and exchanged for the cookie session, until this date (ISO
  // 8601). Unset or past: refused; those devices sign in again.
  LEGACY_BEARER_UNTIL?: string;
  // "on": the shared account may make links with TEST keys in production
  // (they can't take real money). Organizations' accounts have their own
  // switch in the control centre. Local development always allows test keys.
  SHARED_RAZORPAY_ALLOW_TEST?: string;
  // Optional business ceiling for one payment link, in paise (integer).
  PAYMENT_LINK_MAX_PAISE?: string;
  // Cloudflare Email Service (`send_email` binding named EMAIL). The sending
  // domain must be onboarded in the dashboard (Email Service → Onboard
  // domain). Absent, nothing is sent and notices wait in the outbox.
  EMAIL?: SendEmail;
  // Sender and reply-to addresses; the sender must be on the onboarded domain.
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  // "off" stops all email even with the binding (a kill switch; the local
  // test config starts with it off so tests opt in).
  EMAIL_SENDING?: string;

  // The nightly backup (platform/backup.ts, docs/RECOVERY.md): the bucket's
  // address (https://<account>.r2.cloudflarestorage.com/<bucket>, in another
  // account) and its access key. All three are secrets; unset, no backup runs.
  BACKUP_URL?: string;
  BACKUP_KEY_ID?: string;
  BACKUP_KEY_SECRET?: string;
  // Recovery only: the backup (a folder name under data/) the cron puts into
  // this empty deployment, instead of its usual jobs.
  RESTORE_FROM?: string;

  // Meetings AI (meetings.ts, docs/MEETINGS.md): any OpenAI-compatible
  // service. Unset, meetings still record and save; the AI buttons explain.
  MEETING_AI_URL?: string;
  MEETING_AI_KEY?: string; // secret
  MEETING_TEXT_MODEL?: string;
  MEETING_SUMMARY_MODEL?: string; // summaries and action items; falls back to MEETING_TEXT_MODEL
  MEETING_TRANSCRIBE_MODEL?: string;
  // Speech-to-text from a different service than the text model (optional).
  MEETING_TRANSCRIBE_URL?: string;
  MEETING_TRANSCRIBE_KEY?: string; // secret

  // ── The app per organization (frontend/orgApp.ts) ───────────────────────
  // One Durable Object per organization holding its app database
  // (frontend/orgStorage.ts, OrgAppDb).
  ORG_APP_DB?: DurableObjectNamespace;
  // Set on requests under /api/o/<id>/: the organization being worked in.
  ORG_ID?: string;
  // Where this organization's files are served from ('/api/files/' for the
  // original app's data, '/api/o/<id>/files/' for an organization's own).
  FILES_BASE?: string;
  // 'own' when this organization has its own storage, 'original' for the
  // one that owns the original app's data (orgApp.ts).
  ORG_STORAGE?: 'own' | 'original';
  // The whole KV namespace, unprefixed, inside an organization's requests
  // (VAYU_KV is then that organization's own slice). For records that span
  // organizations: which person a push device belongs to.
  SHARED_KV?: KVNamespace;
  // App sections this organization's plan leaves out (plan modules that gate
  // a section: the staff roster so far). Nobody reaches them, admins included.
  SECTIONS_OFF?: SectionId[];
}

/** The address a stored file is served at, for this request's organization. */
export function fileUrl(env: Env, key: string): string {
  return `${env.FILES_BASE ?? '/api/files/'}${key}`;
}

/** The storage key in a file address, in either form; null if it isn't one. */
export function fileKeyFromUrl(url: string): string | null {
  const match = /^\/api\/(?:o\/[A-Za-z0-9-]+\/)?files\/(.+)$/.exec(url);
  return match ? decodeURIComponent(match[1]) : null;
}

/** Per-request context, shared by the router and the route handlers. */
export interface Ctx {
  request: Request;
  env: Env;
  url: URL;
  path: string;
  method: string;
  execCtx: ExecutionContext;
}

/**
 * Names the database a D1-shaped object reads and writes: an organization's
 * own database carries its key (orgAppDb.ts); the original app's is 'original'.
 */
export const DB_KEY = Symbol.for('ateliersupport.databaseKey');
export function databaseKey(db: D1Database): string {
  return (db as unknown as Record<symbol, string | undefined>)[DB_KEY] ?? 'original';
}

// ── Per-request metrics (Analytics Engine) ─────────────────────────────────
// Counters a request accumulates on its way through (D1 rows, KV ops) so the
// telemetry data point can include them without extra round trips.

interface RequestMetrics {
  d1RowsRead: number;
  d1RowsWritten: number;
  kvOps: number;
  /** Database calls, and the time spent waiting on them (summed: side-by-side calls each count). */
  d1Queries: number;
  d1Ms: number;
  /** Time spent waiting on KV (summed). */
  kvMs: number;
  /** The organization access check (sign-in, membership, plan), before any route runs. */
  gateMs: number;
}

const metricsByRequest = new WeakMap<Request, RequestMetrics>();

export function requestMetrics(request: Request): RequestMetrics {
  let metrics = metricsByRequest.get(request);
  if (!metrics) {
    metrics = { d1RowsRead: 0, d1RowsWritten: 0, kvOps: 0, d1Queries: 0, d1Ms: 0, kvMs: 0, gateMs: 0 };
    metricsByRequest.set(request, metrics);
  }
  return metrics;
}

export function addD1Usage(request: Request, rowsRead: number, rowsWritten: number): void {
  const metrics = requestMetrics(request);
  metrics.d1RowsRead += rowsRead;
  metrics.d1RowsWritten += rowsWritten;
}

/**
 * A per-request view of the bindings that counts KV operations and D1 rows as
 * handlers use them, so the analytics data point can include real usage
 * numbers without instrumenting every call site. Handlers keep using
 * ctx.env.VAYU_KV / ctx.env.VAYU_DB exactly as before.
 */
export function trackedEnv(request: Request, env: Env): Env {
  const metrics = requestMetrics(request);
  /** Adds the wait for a promise to one of the timers. */
  const timed = async <T>(pending: Promise<T>, timer: 'd1Ms' | 'kvMs'): Promise<T> => {
    const startedAt = Date.now();
    try {
      return await pending;
    } finally {
      metrics[timer] += Date.now() - startedAt;
    }
  };
  /** Adds a finished D1 result's row counts. */
  const countRows = (result: unknown): void => {
    const meta = (result as { meta?: { rows_read?: number; rows_written?: number } } | null)?.meta;
    if (meta) {
      metrics.d1RowsRead += meta.rows_read ?? 0;
      metrics.d1RowsWritten += meta.rows_written ?? 0;
    }
  };
  const track = <T>(result: T | Promise<T>): T | Promise<T> => { // NOSONAR: hands back whatever D1 gave, a result or its promise
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      metrics.d1Queries += 1;
      return timed(result as Promise<T>, 'd1Ms').then(value => { countRows(value); return value; });
    }
    countRows(result);
    return result;
  };
  // batch() must receive the binding's own statement objects — D1 can't
  // serialize a wrapper — so every wrapper remembers the statement it wraps.
  const originals = new WeakMap<object, D1PreparedStatement>();
  const wrapStatement = (stmt: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = {
      bind: (...args: unknown[]) => wrapStatement(stmt.bind(...(args as never[]))),
      run: () => track(stmt.run()),
      first: (colName?: string) => track(stmt.first(colName as never)),
      all: () => track(stmt.all()),
      raw: () => track(stmt.raw()),
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, stmt);
    return wrapped;
  };
  const kvCall = <T>(pending: Promise<T>): Promise<T> => { metrics.kvOps += 1; return timed(pending, 'kvMs'); };
  const kv = {
    get: (...args: Parameters<KVNamespace['get']>) => kvCall(env.VAYU_KV.get(...args)),
    put: (...args: Parameters<KVNamespace['put']>) => kvCall(env.VAYU_KV.put(...args)),
    delete: (...args: Parameters<KVNamespace['delete']>) => kvCall(env.VAYU_KV.delete(...args)),
    list: (...args: Parameters<KVNamespace['list']>) => kvCall(env.VAYU_KV.list(...args)),
    getWithMetadata: (...args: Parameters<KVNamespace['getWithMetadata']>) => kvCall(env.VAYU_KV.getWithMetadata(...args)),
  } as KVNamespace;
  const db = {
    // Which database this is, so per-database setup is remembered per database.
    [DB_KEY]: databaseKey(env.VAYU_DB),
    prepare: (query: string) => wrapStatement(env.VAYU_DB.prepare(query)),
    batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
      const unwrapped = statements.map(stmt => originals.get(stmt) ?? stmt);
      metrics.d1Queries += 1;
      const result = await timed(env.VAYU_DB.batch(unwrapped), 'd1Ms');
      for (const r of result) countRows(r);
      return result as D1Result<T>[];
    },
  } as unknown as D1Database;
  return { ...env, VAYU_KV: kv, VAYU_DB: db };
}

export interface SessionData {
  userId: string;
  email: string;
  name: string;
  /** Refreshed from the user record on every request (see getSession). */
  role: string;
  expiresAt: number;
  /** Inside an organization: the platform account behind this app user. */
  platformUserId?: string;
  /** Inside an organization: the platform sign-in (device) making the request. */
  platformSessionId?: string;
  /** Inside an organization: the member's role there (owner, admin, manager, staff). */
  orgRole?: string;
}

/** One committed change, as announced to the hub and to clients. */
export interface ChangeEvent {
  entity: string;
  id: string;
  op: 'put' | 'delete';
  /** Conversation id for chat-scoped rows, so the hub can filter recipients. */
  conversationId?: string;
}

/**
 * The workspace this deployment belongs to. There is no organization model in
 * the product yet: this is a SINGLE private workspace, resolved server-side
 * only. The value exists so the change log and the hub routing are already
 * keyed by workspace when multi-workspace support is ever built. A browser-
 * supplied workspace id is never accepted as authorization.
 */
export function workspaceId(env: Env): string {
  const id = (env.WORKSPACE_ID || 'default').trim();
  return id || 'default';
}

/** Constant-time string comparison, for signatures and secrets. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a.codePointAt(i) ?? 0) ^ (b.codePointAt(i) ?? 0);
  return diff === 0;
}

const MIN_REALTIME_SECRET_LENGTH = 32;
let unconfiguredSecret: string | null = null;

/** True when REALTIME_SECRET is set and long enough to sign tickets with. */
export function realtimeSecretConfigured(env: Env): boolean {
  return (env.REALTIME_SECRET?.length ?? 0) >= MIN_REALTIME_SECRET_LENGTH;
}

/** Realtime is live only with the hub bound AND a real secret. */
export function realtimeEnabled(env: Env): boolean {
  return !!env.SYNC_HUB && realtimeSecretConfigured(env);
}

/**
 * The raw shared secret. The Worker and the hub compare this string on
 * internal calls; the HMAC key below is derived from it. Rotating
 * REALTIME_SECRET invalidates outstanding tickets, which is what a rotation
 * wants.
 *
 * Fails closed: with no proper secret this is a random value private to the
 * isolate (created lazily — Workers forbid randomness at global scope), so
 * nothing signed with it verifies anywhere else. There is deliberately no
 * predictable fallback: one in source would let anyone mint tickets.
 */
export function rawRealtimeSecret(env: Env): string {
  if (realtimeSecretConfigured(env)) return env.REALTIME_SECRET!;
  unconfiguredSecret ??= `${crypto.randomUUID()}${crypto.randomUUID()}`;
  return unconfiguredSecret;
}

/** 32-byte signing key derived from the raw secret. */
export function resolveRealtimeSecret(env: Env): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw', new TextEncoder().encode(rawRealtimeSecret(env)),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'],
  );
}
