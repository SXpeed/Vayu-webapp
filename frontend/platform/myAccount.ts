// A person's own account: download what we hold about them, or delete it
// (India's DPDP Act 2023: access and erasure on request).
//
// Records they made inside a workspace (artworks, sales, messages) belong to
// that business and stay; their name on them is a snapshot.

import { auditStmt } from './audit';
import type { PlatformAuth } from './auth';
import { OrgAccessError } from './orgApi';

/** A Google-only account has no password to re-enter: it needs a sign-in this recent instead. */
const FRESH_SIGN_IN_MS = 10 * 60_000;

async function me(auth: PlatformAuth, request: Request) {
  const session = await auth.api.getSession({ headers: request.headers, query: { disableRefresh: true } });
  if (!session) throw new OrgAccessError(401, 'unauthenticated', 'Sign in first.');
  return session;
}

/** GET /me/export — everything the platform keeps about this person, as one JSON file. */
export async function exportMyData(db: D1Database, auth: PlatformAuth, request: Request): Promise<Response> {
  const { user } = await me(auth, request);
  const [account, memberships, sessions, applications, signIns] = await Promise.all([
    db.prepare('SELECT id, name, email, emailVerified, image, createdAt, updatedAt, twoFactorEnabled FROM "user" WHERE id = ?').bind(user.id).first(),
    db.prepare(`SELECT o.name AS organization, m.role, m.status, m.created_at AS joined_at
                FROM memberships m JOIN organizations o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY m.created_at`).bind(user.id).all(),
    db.prepare('SELECT createdAt, updatedAt, expiresAt, ipAddress, userAgent FROM "session" WHERE userId = ? ORDER BY createdAt DESC').bind(user.id).all(),
    db.prepare('SELECT business_name, business_type, owner_name, review_status, submitted_at, decided_at FROM applications WHERE user_id = ?').bind(user.id).all(),
    db.prepare('SELECT providerId, createdAt FROM account WHERE userId = ?').bind(user.id).all(),
  ]);
  const body = JSON.stringify({
    exportedAt: new Date().toISOString(),
    account,
    signInMethods: signIns.results,
    organizations: memberships.results,
    devices: sessions.results,
    applications: applications.results,
  }, null, 2);
  return new Response(body, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="my-account-data.json"',
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * POST /me/delete { password } — deletes the account and everything tied to it
 * (devices, sign-in methods, memberships, applications). Refused while they are
 * an organization's only owner, or the platform's last owner: someone must keep
 * charge of the business.
 */
export async function deleteMyAccount(db: D1Database, auth: PlatformAuth, request: Request, body: Record<string, unknown>, limiter?: RateLimit): Promise<{ deleted: true }> {
  const { user, session } = await me(auth, request);
  // A password check made here skips the sign-in limits: a few tries a minute, as on the sign-in form.
  const allowed = limiter ? await limiter.limit({ key: `delete-account:${user.id}` }).then(r => r.success, () => true) : true;
  if (!allowed) throw new OrgAccessError(429, 'rate_limited', 'Too many tries. Wait a minute and try again.');
  const hasPassword = !!(await db.prepare("SELECT 1 FROM account WHERE userId = ? AND providerId = 'credential'").bind(user.id).first());
  if (hasPassword) {
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password) throw new OrgAccessError(400, 'password_required', 'Enter your password to delete your account.');
    try {
      await auth.api.verifyPassword({ body: { password }, headers: request.headers });
    } catch {
      throw new OrgAccessError(403, 'wrong_password', 'That password is not right.');
    }
  } else if (Date.now() - new Date(session.createdAt).getTime() > FRESH_SIGN_IN_MS) {
    throw new OrgAccessError(403, 'reauth_required', 'Sign in again, then delete your account within 10 minutes.');
  }

  const soleOwner = await db.prepare(`
    SELECT o.name FROM memberships m JOIN organizations o ON o.id = m.org_id
    WHERE m.user_id = ? AND m.role = 'owner' AND m.status = 'active' AND o.status != 'closed'
      AND NOT EXISTS (SELECT 1 FROM memberships x WHERE x.org_id = m.org_id AND x.user_id != m.user_id AND x.role = 'owner' AND x.status = 'active')
    LIMIT 1`).bind(user.id).first<{ name: string }>();
  if (soleOwner) throw new OrgAccessError(409, 'sole_owner', `You are the only owner of ${soleOwner.name}. Make someone else an owner first, or ask us to close it.`);
  const lastPlatformOwner = await db.prepare(`
    SELECT 1 FROM provider_admins WHERE user_id = ? AND role = 'owner' AND status = 'active'
      AND (SELECT COUNT(*) FROM provider_admins WHERE role = 'owner' AND status = 'active') = 1`).bind(user.id).first();
  if (lastPlatformOwner) throw new OrgAccessError(409, 'last_owner', 'You are the platform’s last owner. Add another owner first.');

  const ip = request.headers.get('cf-connecting-ip') ?? undefined;
  await db.batch([
    auditStmt(db, { actorUserId: user.id, actorKind: 'user', action: 'account.delete', targetType: 'user', targetId: user.id, details: {}, ip }),
    db.prepare('DELETE FROM "user" WHERE id = ?').bind(user.id),
  ]);
  return { deleted: true };
}
