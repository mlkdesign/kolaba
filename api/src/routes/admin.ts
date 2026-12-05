// Admin panel API (/v1/admin/*). A separate auth system: admins + admin_sessions (never users / sessions), short
// sessions (8 h absolute, 60 min idle), bearer token kept only in the admin tab's memory. Every change is written to
// admin_logs. All SQL is parameterised; every body is validated with zod; request bodies are capped at 16 KB.
import { eraseAccount, erasureOf } from '../lib/erase';
import { DEFAULT_PLAN_CONFIG, jobPostsUsage, loadPlanConfig, validPlanConfig } from '../lib/entitlements';
import { surveyAdmin } from './survey';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { AdminSession, AppEnv, Env } from '../env';
import { clientIP, rateLimit } from '../lib/auth';
import { avatarJoin, card, cardColumns, type CardRow, mediaColumns, mediaJSON, type MediaRow, notify, notifyAccount } from '../lib/cards';
import { hashPassword, verifyPassword } from '../lib/password';
import { fail, newId, newToken, now, sha256Hex, timingSafeEqual } from '../lib/util';
import { jobsJSON } from './jobs';
import { signedMediaURL, signedVoiceURL } from './media';
import { emailHash } from '../lib/moderation';
import { deleteComment } from './comments';

const SESSION_MS = 8 * 3_600_000;
const IDLE_MS = 60 * 60_000;
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60_000;
const MIN_PASSWORD = 12;

const admin = new Hono<AppEnv>();

admin.use('*', bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: { code: 'payload_too_large' } }, 413) }));

// ─── helpers ───

const allowedAdmins = (env: Env) => (env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

function bearer(c: Context): string | null {
  const match = /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(c.req.header('Authorization') ?? '');
  return match ? match[1] : null;
}

const current = (c: Context<AppEnv>): AdminSession => c.get('admin') ?? fail(401, 'admin_auth_required');

async function log(env: Env, entry: { admin?: AdminSession | null; email?: string | null; action: string; entityType?: string | null;
  entityId?: string | null; result?: 'success' | 'failure'; reason?: string | null; detail?: Record<string, unknown>; ip?: string }) {
  await env.DB.prepare(`INSERT INTO admin_logs (admin_id, admin_email, action, entity_type, entity_id, result, reason, detail, ip, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(entry.admin?.id ?? null, entry.admin?.email ?? entry.email ?? null, entry.action, entry.entityType ?? null, entry.entityId ?? null,
          entry.result ?? 'success', entry.reason ?? null, entry.detail ? JSON.stringify(entry.detail) : null, entry.ip ?? null, now())
    .run();
}

const audit = (c: Context<AppEnv>, action: string, entityType: string, entityId: string, reason?: string | null,
               detail?: Record<string, unknown>) =>
  log(c.env, { admin: current(c), action, entityType, entityId, reason: reason ?? null, detail, ip: clientIP(c) });

function page(c: Context, fallback = 20) {
  const limit = Math.min(Math.max(Math.trunc(Number(c.req.query('limit') ?? fallback)) || fallback, 1), 100);
  const pageNo = Math.max(Math.trunc(Number(c.req.query('page') ?? 1)) || 1, 1);
  return { limit, offset: (pageNo - 1) * limit, page: pageNo };
}

const q = (c: Context) => (c.req.query('q') ?? '').trim().toLowerCase().slice(0, 80);
const like = (text: string) => `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
const appLink = (env: Env, kind: 'profile' | 'job', id: string) => `${env.APP_URL.replace(/\/?$/, '/')}#/${kind}/${encodeURIComponent(id)}`;

const Reason = z.string().trim().min(3).max(500);

// ─── auth middleware ───

const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = bearer(c) ?? fail(401, 'admin_auth_required');
  const id = await sha256Hex(token!);
  const row = await c.env.DB.prepare(`SELECT s.id, s.expires_at, s.last_seen_at, a.id AS admin_id, a.email, a.must_change_password
      FROM admin_sessions s JOIN admins a ON a.id = s.admin_id WHERE s.id = ?`).bind(id)
    .first<{ id: string; expires_at: number; last_seen_at: number; admin_id: string; email: string; must_change_password: number }>();
  const t = now();
  if (!row || row.expires_at < t || row.last_seen_at + IDLE_MS < t || !allowedAdmins(c.env).includes(row.email.toLowerCase())) {
    if (row) await c.env.DB.prepare(`DELETE FROM admin_sessions WHERE id = ?`).bind(row.id).run();
    fail(401, 'session_expired');
  }
  c.set('admin', { id: row!.admin_id, email: row!.email, sessionId: row!.id, mustChangePassword: row!.must_change_password === 1 });
  if (t - row!.last_seen_at > 60_000) {
    c.executionCtx.waitUntil(c.env.DB.prepare(`UPDATE admin_sessions SET last_seen_at = ? WHERE id = ?`).bind(t, row!.id).run());
  }
  // The initial password must be replaced before anything else is allowed.
  const path = c.req.path.replace(/^\/v1\/admin/, '');
  if (row!.must_change_password === 1 && !['/me', '/password', '/logout'].includes(path)) fail(403, 'password_change_required');
  await next();
};

// ─── login / session ───

admin.post('/login', async (c) => {
  const ip = clientIP(c);
  await rateLimit(c, 'RL_AUTH', `admin-login:${ip}`);
  const { email, password } = z.object({ email: z.string().trim().toLowerCase().email().max(254), password: z.string().min(1).max(200) })
    .parse(await c.req.json());
  await rateLimit(c, 'RL_AUTH', `admin-login:${email}`);

  const allowed = allowedAdmins(c.env).includes(email);
  type AdminRow = { id: string; email: string; password_hash: string; password_salt: string; password_scheme: string;
                    must_change_password: number; failed_logins: number; locked_until: number | null };
  let row = allowed ? await c.env.DB.prepare(`SELECT * FROM admins WHERE email = ?`).bind(email).first<AdminRow>() : null;

  // First sign-in: the administrator row is created from the ADMIN_INITIAL_PASSWORD secret (Cloudflare Secrets).
  // Once the row exists the secret is never read again.
  if (allowed && !row && c.env.ADMIN_INITIAL_PASSWORD) {
    const matches = timingSafeEqual(await sha256Hex(password), await sha256Hex(c.env.ADMIN_INITIAL_PASSWORD));
    if (matches) {
      const { hash, salt, scheme } = await hashPassword(password);
      await c.env.DB.prepare(`INSERT OR IGNORE INTO admins (id, email, password_hash, password_salt, password_scheme, must_change_password,
          created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`).bind(newId('adm'), email, hash, salt, scheme, now(), now()).run();
      row = await c.env.DB.prepare(`SELECT * FROM admins WHERE email = ?`).bind(email).first<AdminRow>();
      await log(c.env, { email, action: 'admin.bootstrap', entityType: 'admin', entityId: row?.id ?? null, ip });
    }
  }

  if (row?.locked_until && row.locked_until > now()) {
    await log(c.env, { email, action: 'login', result: 'failure', reason: 'locked', ip });
    fail(429, 'account_locked');
  }
  const ok = row ? await verifyPassword(password, row.password_hash, row.password_salt, row.password_scheme)
                 : (await hashPassword(password), false); // same work either way
  if (!ok || !row) {
    if (row) {
      const failed = row.failed_logins + 1;
      await c.env.DB.prepare(`UPDATE admins SET failed_logins = ?, locked_until = ? WHERE id = ?`)
        .bind(failed >= MAX_FAILED ? 0 : failed, failed >= MAX_FAILED ? now() + LOCK_MS : null, row.id).run();
    }
    await log(c.env, { email: email.slice(0, 254), action: 'login', result: 'failure', reason: 'invalid_credentials', ip });
    fail(401, 'invalid_credentials');
  }
  const token = newToken();
  const t = now();
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE admins SET failed_logins = 0, locked_until = NULL WHERE id = ?`).bind(row!.id),
    c.env.DB.prepare(`DELETE FROM admin_sessions WHERE admin_id = ? AND (expires_at < ? OR last_seen_at < ?)`).bind(row!.id, t, t - IDLE_MS),
    c.env.DB.prepare(`INSERT INTO admin_sessions (id, admin_id, created_at, expires_at, last_seen_at, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(await sha256Hex(token), row!.id, t, t + SESSION_MS, t, (c.req.header('User-Agent') ?? '').slice(0, 200), ip),
  ]);
  await log(c.env, { admin: { id: row!.id, email: row!.email, sessionId: '', mustChangePassword: false }, action: 'login', ip });
  return c.json({ token, expiresAt: t + SESSION_MS, admin: { email: row!.email, mustChangePassword: row!.must_change_password === 1 } });
});

admin.use('*', requireAdmin);
admin.route('/survey', surveyAdmin);

admin.get('/me', (c) => {
  const a = current(c);
  return c.json({ admin: { email: a.email, mustChangePassword: a.mustChangePassword } });
});

admin.post('/logout', async (c) => {
  const a = current(c);
  await c.env.DB.prepare(`DELETE FROM admin_sessions WHERE id = ?`).bind(a.sessionId).run();
  await audit(c, 'logout', 'admin', a.id);
  return c.json({ status: 'signed_out' });
});

admin.post('/password', async (c) => {
  const a = current(c);
  const body = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) }).parse(await c.req.json());
  if (body.newPassword.length < MIN_PASSWORD) fail(422, 'password_too_short');
  if (body.newPassword === body.currentPassword) fail(422, 'password_unchanged');
  const row = await c.env.DB.prepare(`SELECT password_hash, password_salt, password_scheme FROM admins WHERE id = ?`).bind(a.id)
    .first<{ password_hash: string; password_salt: string; password_scheme: string }>();
  if (!row || !(await verifyPassword(body.currentPassword, row.password_hash, row.password_salt, row.password_scheme))) {
    await log(c.env, { admin: a, action: 'password.change', entityType: 'admin', entityId: a.id, result: 'failure', reason: 'wrong current password', ip: clientIP(c) });
    fail(403, 'invalid_credentials');
  }
  const { hash, salt, scheme } = await hashPassword(body.newPassword);
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE admins SET password_hash = ?, password_salt = ?, password_scheme = ?, must_change_password = 0,
        password_changed_at = ?, updated_at = ? WHERE id = ?`).bind(hash, salt, scheme, now(), now(), a.id),
    c.env.DB.prepare(`DELETE FROM admin_sessions WHERE admin_id = ? AND id <> ?`).bind(a.id, a.sessionId), // other sessions out
  ]);
  await audit(c, 'password.change', 'admin', a.id);
  return c.json({ status: 'password_changed' });
});

// ─── dashboard ───

const PRO_SQL = `EXISTS (SELECT 1 FROM subscriptions s WHERE s.profile_id = p.id AND s.status = 'active'
                 AND (s.expires_at IS NULL OR s.expires_at > ?))`;

admin.get('/dashboard', async (c) => {
  const t = now();
  const stats = await c.env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM users WHERE status <> 'deleted') AS total_users,
      (SELECT COUNT(*) FROM users WHERE status = 'suspended') AS blocked_users,
      (SELECT COUNT(*) FROM profiles WHERE type = 'creator' AND status <> 'deleted') AS creator_profiles,
      (SELECT COUNT(*) FROM profiles WHERE type = 'business' AND status <> 'deleted') AS business_profiles,
      (SELECT COUNT(*) FROM jobs WHERE published_at IS NOT NULL AND moderation_status IS NULL) AS total_jobs,
      (SELECT COUNT(*) FROM jobs WHERE status = 'published' AND (deadline IS NULL OR deadline > ?1)) AS active_jobs,
      (SELECT COUNT(*) FROM jobs WHERE moderation_status = 'hidden') AS hidden_jobs,
      (SELECT COUNT(DISTINCT p.owner_user_id) FROM profiles p JOIN users u ON u.id = p.owner_user_id AND u.status <> 'deleted'
         WHERE p.status <> 'deleted' AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.profile_id = p.id AND s.status = 'active'
         AND (s.expires_at IS NULL OR s.expires_at > ?1))) AS pro_accounts`).bind(t).first<Record<string, number>>();
  const recent = await c.env.DB.prepare(`SELECT * FROM (
        SELECT 'user.registered' AS type, u.id AS entity_id, u.email AS title,
               (SELECT p.display_name FROM profiles p WHERE p.owner_user_id = u.id ORDER BY p.created_at LIMIT 1) AS subtitle,
               u.created_at AS at FROM users u ORDER BY u.created_at DESC LIMIT 8)
      UNION ALL SELECT * FROM (
        SELECT 'job.published' AS type, j.id, j.title, p.display_name, j.published_at FROM jobs j
          JOIN profiles p ON p.id = j.owner_profile_id WHERE j.published_at IS NOT NULL ORDER BY j.published_at DESC LIMIT 8)
      ORDER BY at DESC LIMIT 12`).all<{ type: string; entity_id: string; title: string; subtitle: string | null; at: number }>();
  return c.json({
    stats: {
      totalUsers: stats!.total_users, blockedUsers: stats!.blocked_users, creatorProfiles: stats!.creator_profiles,
      businessProfiles: stats!.business_profiles, totalJobs: stats!.total_jobs, activeJobs: stats!.active_jobs,
      hiddenJobs: stats!.hidden_jobs, proAccounts: stats!.pro_accounts,
    },
    recent: recent.results.map((r) => ({ type: r.type, id: r.entity_id, title: r.title, subtitle: r.subtitle, at: r.at })),
  });
});

// ─── storage ───

/** What the stored files are, by their R2 key: `u/<profile>/<purpose>/…` (media), `files/…` (chat files), `voice/…`. */
function storageGroup(key: string): string {
  if (key.startsWith('files/') || key.startsWith('voice/')) return 'chat';
  const purpose = key.startsWith('u/') ? key.split('/')[2] : '';
  switch (purpose) {
    case 'portfolio': case 'intro': case 'collection': case 'poster': return 'portfolio';
    case 'avatar': return 'profile';
    case 'job': return 'jobs';
    case 'application': return 'applications';
    case 'chat': case 'review': return 'chat';
    default: return 'other';
  }
}

// GET /admin/storage — how much the project stores now: every file in R2 (listed, summed by kind) and the D1 database.
admin.get('/storage', async (c) => {
  const groups = new Map<string, { bytes: number; files: number }>();
  let truncated = false;
  if (c.env.MEDIA) {
    let cursor: string | undefined;
    for (let page = 0; ; page++) {
      if (page >= 100) { truncated = true; break; }
      const list = await c.env.MEDIA.list({ cursor, limit: 1000 });
      for (const object of list.objects) {
        const group = groups.get(storageGroup(object.key)) ?? { bytes: 0, files: 0 };
        group.bytes += object.size; group.files += 1;
        groups.set(storageGroup(object.key), group);
      }
      if (!list.truncated) break;
      cursor = list.cursor;
    }
  }
  const probe = await c.env.DB.prepare('SELECT 1').run();
  const databaseBytes = Number((probe.meta as { size_after?: number }).size_after ?? 0);
  const order = ['portfolio', 'profile', 'jobs', 'applications', 'chat', 'other'];
  const items = order.filter((k) => groups.has(k)).map((k) => ({ key: k, ...groups.get(k)! }));
  const filesBytes = items.reduce((sum, g) => sum + g.bytes, 0);
  const limitGb = Number(c.env.STORAGE_LIMIT_GB ?? 10);
  return c.json({
    files: { bytes: filesBytes, count: items.reduce((sum, g) => sum + g.files, 0), groups: items, available: Boolean(c.env.MEDIA) },
    database: { bytes: databaseBytes },
    limitBytes: (Number.isFinite(limitGb) && limitGb > 0 ? limitGb : 10) * 1024 ** 3,
    truncated,
    measuredAt: now(),
  });
});

// ─── users ───

const userStatus = (s: string) => (s === 'suspended' ? 'blocked' : s);

/** Lifts every block an administrator put on an account — Block, Suspend or a permanent Ban: it can sign in again, its
 *  profiles hidden by the ban come back, its e-mail may register again. (A deleted account is Restore's, not this.) */
async function liftBlock(env: Env, userId: string, email: string) {
  const t = now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE users SET status = 'active', blocked_reason = NULL, blocked_at = NULL, banned_at = NULL, failed_logins = 0,
        locked_until = NULL, updated_at = ? WHERE id = ? AND status = 'suspended'`).bind(t, userId),
    env.DB.prepare(`UPDATE profiles SET status = 'active', admin_hidden_at = NULL, updated_at = ? WHERE owner_user_id = ?
        AND admin_hidden_at IS NOT NULL AND status = 'hidden'`).bind(t, userId),
    env.DB.prepare(`DELETE FROM banned_identities WHERE email_hash = ?`).bind(await emailHash(email)),
  ]);
}

type ProfileRow = CardRow & { owner_user_id: string; created_at: number; bio: string; website: string | null; visibility: string };

async function profilesFor(env: Env, userIds: string[]) {
  if (!userIds.length) return new Map<string, ReturnType<typeof profileJSON>[]>();
  const rows = await env.DB.prepare(`SELECT ${cardColumns}, p.owner_user_id, p.created_at, p.bio, p.website, p.visibility
      FROM profiles p ${avatarJoin} WHERE p.owner_user_id IN (${userIds.map(() => '?').join(',')}) AND p.status <> 'deleted'
      ORDER BY p.type = 'business', p.created_at`).bind(...userIds).all<ProfileRow>();
  const byUser = new Map<string, ReturnType<typeof profileJSON>[]>();
  for (const r of rows.results) byUser.set(r.owner_user_id, [...(byUser.get(r.owner_user_id) ?? []), profileJSON(env, r)]);
  return byUser;
}

function profileJSON(env: Env, r: ProfileRow) {
  return { ...card(env, r), status: r.status, bio: r.bio, website: r.website, visibility: r.visibility, createdAt: r.created_at,
           publicUrl: r.status === 'active' ? appLink(env, 'profile', r.id) : null };
}

function accountType(profiles: { type: string }[]) {
  const c = profiles.some((p) => p.type === 'creator');
  const b = profiles.some((p) => p.type === 'business');
  return c && b ? 'both' : c ? 'creator' : b ? 'business' : 'none';
}

admin.get('/users', async (c) => {
  const { limit, offset, page: pageNo } = page(c);
  const t = now();
  const where: string[] = ['1 = 1'];
  const params: unknown[] = [];
  const text = q(c);
  if (text) {
    where.push(`(lower(u.email) LIKE ? ESCAPE '\\' OR lower(COALESCE(u.released_email, '')) LIKE ? ESCAPE '\\' OR u.id = ? OR EXISTS (SELECT 1 FROM profiles p WHERE p.owner_user_id = u.id
      AND (lower(p.display_name) LIKE ? ESCAPE '\\' OR lower(p.username) LIKE ? ESCAPE '\\' OR p.id = ?)))`);
    params.push(like(text), like(text), text, like(text), like(text.replace(/^@/, '')), text);
  }
  const hasType = (type: string) => `EXISTS (SELECT 1 FROM profiles p WHERE p.owner_user_id = u.id AND p.type = '${type}' AND p.status <> 'deleted')`;
  const type = c.req.query('type');
  if (type === 'creator') where.push(`${hasType('creator')} AND NOT ${hasType('business')}`);
  else if (type === 'business') where.push(`${hasType('business')} AND NOT ${hasType('creator')}`);
  else if (type === 'both') where.push(`${hasType('creator')} AND ${hasType('business')}`);
  const plan = c.req.query('plan');
  const proExists = `EXISTS (SELECT 1 FROM profiles p WHERE p.owner_user_id = u.id AND p.status <> 'deleted' AND ${PRO_SQL})`;
  if (plan === 'pro') { where.push(proExists); params.push(t); }
  else if (plan === 'free') { where.push(`NOT ${proExists}`); params.push(t); }
  const status = c.req.query('status');
  if (status === 'active') where.push(`u.status = 'active'`);
  else if (status === 'blocked') where.push(`u.status = 'suspended'`);
  else if (status === 'deleted') where.push(`u.status = 'deleted'`);
  const order = c.req.query('sort') === 'oldest' ? 'u.created_at ASC, u.id ASC' : 'u.created_at DESC, u.id DESC';

  const [total, rows] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM users u WHERE ${where.join(' AND ')}`).bind(...params).first<{ n: number }>(),
    c.env.DB.prepare(`SELECT u.id, u.email, u.released_email, u.status, u.is_demo, u.created_at, u.blocked_reason, u.erased_at FROM users u
        WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...params, limit, offset)
      .all<{ id: string; email: string; released_email: string | null; status: string; is_demo: number; created_at: number;
             blocked_reason: string | null; erased_at: number | null }>(),
  ]);
  const profiles = await profilesFor(c.env, rows.results.map((r) => r.id));
  return c.json({
    total: total?.n ?? 0, page: pageNo, limit,
    items: rows.results.map((u) => {
      const ps = profiles.get(u.id) ?? [];
      // FIX 131: an erased account has no e-mail any more — "Deleted account".
      return { id: u.id, email: u.erased_at ? 'Deleted account' : u.released_email ?? u.email, erased: Boolean(u.erased_at),
               emailReused: Boolean(u.released_email), status: userStatus(u.status), isDemo: u.is_demo === 1, createdAt: u.created_at,
               blockedReason: u.blocked_reason, accountType: accountType(ps), isPro: ps.some((p) => p.isPro), profiles: ps };
    }),
  });
});

admin.get('/users/:id', async (c) => {
  const id = c.req.param('id');
  const u = await c.env.DB.prepare(`SELECT id, email, released_email, status, is_demo, created_at, updated_at, email_verified_at, email_verification,
      blocked_reason, blocked_at, deleted_at, deleted_reason, banned_at, restricted_until, restriction_reason, erased_at FROM users WHERE id = ?`).bind(id).first<Record<string, any>>();
  if (!u) fail(404, 'user_not_found');
  const ps = (await profilesFor(c.env, [id])).get(id) ?? [];
  const ids = ps.map((p) => p.id);
  const marks = ids.map(() => '?').join(',') || "''";
  const [counts, subs, logs] = await Promise.all([
    c.env.DB.prepare(`SELECT
        (SELECT COUNT(*) FROM jobs WHERE owner_profile_id IN (${marks}) AND published_at IS NOT NULL) AS jobs,
        (SELECT COUNT(*) FROM media WHERE owner_profile_id IN (${marks}) AND status = 'ready' AND purpose NOT IN ('chat', 'application')) AS media,
        (SELECT COUNT(*) FROM sessions WHERE user_id = ? AND expires_at > ?) AS sessions`).bind(...ids, ...ids, id, now())
      .first<{ jobs: number; media: number; sessions: number }>(),
    ids.length ? c.env.DB.prepare(`SELECT profile_id, plan, source, started_at, expires_at FROM subscriptions WHERE profile_id IN (${marks})
        AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)`).bind(...ids, now()).all<Record<string, any>>() : { results: [] },
    c.env.DB.prepare(`SELECT id, admin_email, action, result, reason, created_at FROM admin_logs
        WHERE entity_id = ? OR entity_id IN (${marks}) ORDER BY created_at DESC LIMIT 10`).bind(id, ...ids).all(),
  ]);
  const subByProfile = new Map(subs.results.map((s) => [s.profile_id, s]));
  // FEATURE 130: the account's job-post slots (shared by all its business profiles) — only when it has a business.
  const business = ps.find((p) => p.type === 'business');
  const slots = business ? await jobPostsUsage(c.env, { id: business.id, type: 'business', ownerUserId: id }) : null;
  return c.json({
    jobPosts: slots && { limit: slots.limit, used: slots.used, remaining: slots.remaining, unlimited: slots.unlimited,
                         bonus: slots.bonus ?? 0, resetsAt: slots.resetsAt ?? null, countedSince: slots.periodStart ?? null },
    // FEATURE 135: a deleted account whose address a new account took: its own e-mail stays visible here.
    id: u!.id, email: u!.erased_at ? 'Deleted account' : u!.released_email ?? u!.email, emailReused: Boolean(u!.released_email),
    status: userStatus(u!.status), isDemo: u!.is_demo === 1, createdAt: u!.created_at,
    // FIX 131: Delete all data — the erasure's technical state (files removed / left, a retry when it stopped).
    erased: Boolean(u!.erased_at), erasure: await erasureOf(c.env, id),
    emailVerifiedAt: u!.email_verified_at, emailVerification: u!.email_verification, blockedReason: u!.blocked_reason,
    blockedAt: u!.blocked_at, deletedAt: u!.deleted_at, deletedReason: u!.deleted_reason, accountType: accountType(ps),
    bannedAt: u!.banned_at ?? null,
    restrictedUntil: u!.restricted_until && u!.restricted_until > now() ? u!.restricted_until : null,
    restrictionReason: u!.restriction_reason ?? null,
    isPro: ps.some((p) => p.isPro), counts,
    profiles: ps.map((p) => {
      const s = subByProfile.get(p.id);
      return { ...p, subscription: s ? { plan: s.plan, source: s.source, startedAt: s.started_at, expiresAt: s.expires_at } : null };
    }),
    logs: logs.results,
  });
});

const ProfileEdit = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._]{3,30}$/, 'invalid_username').optional(),
  bio: z.string().max(1000).optional(),
  category: z.string().trim().max(60).nullable().optional(),
  city: z.string().trim().max(60).nullable().optional(),
  country: z.string().trim().max(60).nullable().optional(),
  website: z.string().trim().max(300).nullable().optional(),
}).strict();

admin.patch('/profiles/:id', async (c) => {
  const id = c.req.param('id');
  const body = ProfileEdit.parse(await c.req.json());
  const old = await c.env.DB.prepare(`SELECT id, display_name, username, bio, category, city, country, website FROM profiles WHERE id = ? AND status <> 'deleted'`)
    .bind(id).first<Record<string, any>>();
  if (!old) fail(404, 'profile_not_found');
  if (body.username && body.username !== old!.username.toLowerCase()) {
    const taken = await c.env.DB.prepare(`SELECT 1 AS ok FROM profiles WHERE username = ? AND id <> ?`).bind(body.username, id).first();
    if (taken) fail(409, 'username_taken');
  }
  if (body.website) {
    const text = body.website.includes('://') ? body.website : `https://${body.website}`;
    try { if (!['https:', 'http:'].includes(new URL(text).protocol)) fail(422, 'invalid_link'); body.website = new URL(text).toString(); }
    catch { fail(422, 'invalid_link'); }
  }
  const columns: Record<string, string> = { displayName: 'display_name', username: 'username', bio: 'bio', category: 'category',
                                            city: 'city', country: 'country', website: 'website' };
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, col] of Object.entries(columns)) {
    const value = (body as Record<string, unknown>)[key];
    if (value === undefined) continue;
    const next = value === '' && key !== 'bio' && key !== 'displayName' ? null : value;
    if ((old![col] ?? null) === (next ?? null)) continue;
    sets.push(`${col} = ?`);
    values.push(next);
    changes[key] = { from: old![col], to: next };
  }
  if (sets.length) {
    await c.env.DB.prepare(`UPDATE profiles SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...values, now(), id).run();
    await audit(c, 'profile.edit', 'profile', id, null, { changes });
  }
  return c.json({ status: 'saved', changed: Object.keys(changes) });
});

// POST /admin/users/:id/erasure/retry — carries on with an erasure that stopped (files R2 didn't remove).
admin.post('/users/:id/erasure/retry', async (c) => {
  const id = c.req.param('id');
  const op = await erasureOf(c.env, id);
  if (!op) fail(404, 'erasure_not_found');
  const result = await eraseAccount(c.env, id, c.get('admin')!.id);
  await audit(c, 'user.erase_retry', 'user', id, null, { erasure: result });
  return c.json({ erasure: result });
});

admin.patch('/users/:id/status', async (c) => {
  const id = c.req.param('id');
  const body = z.object({ action: z.enum(['block', 'unblock', 'delete', 'restore']), reason: Reason.optional(),
                          deleteAllData: z.boolean().optional() }).parse(await c.req.json());
  const u = await c.env.DB.prepare(`SELECT status, email, is_demo, erased_at FROM users WHERE id = ?`).bind(id)
    .first<{ status: string; email: string; is_demo: number; erased_at: number | null }>();
  if (!u) fail(404, 'user_not_found');
  // FIX 131: an erased account is a tombstone — nothing to block, restore or delete again (a stopped erasure: Retry).
  if (u!.erased_at && body.action !== 'delete') fail(409, 'account_erased', 'This account was erased; it cannot be changed.');
  if (body.action === 'delete' && body.deleteAllData) {
    if (!body.reason) fail(422, 'reason_required');
    if (u!.is_demo) fail(403, 'demo_account');
    const admin = c.get('admin');
    const result = await eraseAccount(c.env, id, admin!.id);
    await audit(c, 'user.erase', 'user', id, body.reason ?? null, { erasure: result });
    return c.json({ status: 'deleted', erased: true, erasure: result });
  }
  if (u!.erased_at) fail(409, 'account_erased', 'This account was erased; it cannot be changed.');
  const t = now();
  const db = c.env.DB;
  if ((body.action === 'block' || body.action === 'delete') && !body.reason) fail(422, 'reason_required');
  if (body.action === 'block') {
    if (u!.status !== 'active') fail(409, 'invalid_transition');
    await db.batch([
      db.prepare(`UPDATE users SET status = 'suspended', blocked_reason = ?, blocked_at = ?, updated_at = ? WHERE id = ?`).bind(body.reason, t, t, id),
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(id), // signed out everywhere at once
      db.prepare(`DELETE FROM device_tokens WHERE user_id = ?`).bind(id),
    ]);
  } else if (body.action === 'unblock') {
    if (u!.status !== 'suspended') fail(409, 'invalid_transition');
    await liftBlock(c.env, id, u!.email);
  } else if (body.action === 'delete') {
    if (u!.status === 'deleted') fail(409, 'invalid_transition');
    // Soft delete: nothing is erased. Sign-in stops, profiles disappear from the app; Restore brings everything back.
    await db.batch([
      db.prepare(`UPDATE users SET status = 'deleted', deleted_at = ?, deleted_reason = ?, updated_at = ? WHERE id = ?`).bind(t, body.reason, t, id),
      db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(id),
      db.prepare(`UPDATE profiles SET status = 'hidden', admin_hidden_at = ?, updated_at = ? WHERE owner_user_id = ? AND status = 'active'`).bind(t, t, id),
    ]);
  } else {
    if (u!.status !== 'deleted') fail(409, 'invalid_transition');
    // FEATURE 135: its e-mail was taken by a new account meanwhile — the old one can't come back under it.
    const released = await db.prepare(`SELECT released_email FROM users WHERE id = ?`).bind(id).first<{ released_email: string | null }>();
    if (released?.released_email) {
      const taken = await db.prepare(`SELECT 1 AS ok FROM users WHERE email = ? AND id <> ?`).bind(released.released_email, id).first();
      if (taken) fail(409, 'email_reused', 'A new account uses this e-mail now.');
      await db.prepare(`UPDATE users SET email = ?, released_email = NULL WHERE id = ?`).bind(released.released_email, id).run();
    }
    await db.batch([
      db.prepare(`UPDATE users SET status = 'active', deleted_at = NULL, deleted_reason = NULL, blocked_reason = NULL, blocked_at = NULL,
          updated_at = ? WHERE id = ?`).bind(t, id),
      db.prepare(`UPDATE profiles SET status = 'active', admin_hidden_at = NULL, updated_at = ? WHERE owner_user_id = ? AND admin_hidden_at IS NOT NULL`)
        .bind(t, id),
    ]);
  }
  await audit(c, `user.${body.action}`, 'user', id, body.reason ?? null);
  const after = await db.prepare(`SELECT status FROM users WHERE id = ?`).bind(id).first<{ status: string }>();
  return c.json({ status: userStatus(after!.status) });
});

/** One calendar month later in UTC, at the same time; a day the next month lacks becomes its last day (Jan 31 → Feb 28/29). */
export function addMonthUTC(t: number, months = 1): number {
  const d = new Date(t);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + months;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

const proName = (plan: string) => (plan === 'creator_pro' ? 'CREATOR.PRO' : 'BUSINESS.PRO');

// POST /v1/admin/notifications — a message from the kolaba team, to one ACCOUNT (once, shown on all its profiles) or one
// PROFILE (Creator or a Business — never its siblings). Always from "kolaba." (no actor: it can't pose as another
// user's Apply, review or request). `requestKey` makes a repeated submit a no-op. Audited.
admin.post('/notifications', async (c) => {
  const body = z.object({
    scope: z.enum(['account', 'profile']),
    userId: z.string().optional(),
    profileId: z.string().optional(),
    title: z.string().trim().min(1).max(80),
    message: z.string().trim().min(1).max(500),
    requestKey: z.string().trim().min(8).max(80),
    // The app's notification categories: where it's filed and which icon it gets in the profile's feed.
    category: z.enum(['jobs', 'contacts', 'reviews', 'content', 'pro', 'account']).default('account'),
  }).parse(await c.req.json());
  if (body.scope === 'account') {
    const u = await c.env.DB.prepare(`SELECT id FROM users WHERE id = ? AND status <> 'deleted'`).bind(body.userId ?? '').first<{ id: string }>();
    if (!u) fail(404, 'user_not_found');
    await notifyAccount(c.env, u!.id, 'account_message', { title: body.title, message: body.message },
                        { dedupKey: `admin:${body.requestKey}`, push: { title: body.title, body: body.message } });
    await audit(c, 'notification.send', 'user', u!.id, null, { scope: 'account', title: body.title, requestKey: body.requestKey });
    return c.json({ sent: true });
  }
  const p = await c.env.DB.prepare(`SELECT id FROM profiles WHERE id = ? AND status <> 'deleted'`).bind(body.profileId ?? '').first<{ id: string }>();
  if (!p) fail(404, 'profile_not_found');
  // Its push follows the profile's switch for that category (PRO and account notices always go).
  const setting = body.category === 'jobs' ? 'jobs' : body.category === 'contacts' ? 'contacts'
    : body.category === 'reviews' || body.category === 'content' ? 'activity' : null;
  await notify(c.env, p!.id, 'profile_message', null, { title: body.title, message: body.message, category: body.category },
               { dedupKey: `admin:${body.requestKey}`, push: { title: body.title, body: body.message }, setting });
  await audit(c, 'notification.send', 'profile', p!.id, null,
              { scope: 'profile', category: body.category, title: body.title, requestKey: body.requestKey });
  return c.json({ sent: true });
});

// PATCH /v1/admin/profiles/:id/pro — FEATURE 115: free PRO for ONE profile (never the account's other profiles).
//   grant  — one month from now (UTC, server clock); refused while this profile already has PRO (no duplicate grant)
//   extend — one more month after the current admin grant ends
//   revoke — ends the administrator's grant now (a paid App Store subscription is never touched here)
// `requestKey` (the admin form's id) makes a repeated submit a no-op: no second grant, no second notification.
// The old body {enabled} still works: true = grant, false = revoke.
admin.patch('/profiles/:id/pro', async (c) => {
  const id = c.req.param('id');
  const body = z.object({
    action: z.enum(['grant', 'extend', 'revoke']).optional(),
    enabled: z.boolean().optional(),
    months: z.number().int().min(1).max(12).default(1),
    reason: z.string().trim().max(500).optional(),
    requestKey: z.string().trim().min(8).max(80).optional(),
  }).parse(await c.req.json());
  const action = body.action ?? (body.enabled === false ? 'revoke' : body.enabled === true ? 'grant' : fail(422, 'action_required'));
  const p = await c.env.DB.prepare(`SELECT type FROM profiles WHERE id = ? AND status <> 'deleted'`).bind(id).first<{ type: string }>();
  if (!p) fail(404, 'profile_not_found');
  const plan = p!.type === 'creator' ? 'creator_pro' : 'business_pro';
  const t = now();
  if (body.requestKey) {
    const done = await c.env.DB.prepare(`SELECT id, expires_at FROM pro_grants WHERE request_key = ?`).bind(body.requestKey)
      .first<{ id: string; expires_at: number }>();
    if (done) return c.json({ isPro: true, grantId: done.id, expiresAt: done.expires_at, repeated: true });
  }
  const active = await c.env.DB.prepare(`SELECT id, source, expires_at FROM subscriptions WHERE profile_id = ? AND status = 'active'
      AND (expires_at IS NULL OR expires_at > ?) ORDER BY source = 'admin' DESC, started_at DESC`).bind(id, t)
    .all<{ id: string; source: string; expires_at: number | null }>();
  const adminSub = active.results.find((s) => s.source === 'admin');
  const paid = active.results.find((s) => s.source === 'app_store');
  const who = current(c);

  if (action === 'revoke') {
    // FIX 127: removing PRO by hand always says why (kept in the audit log and shown to the person).
    if (!body.reason) fail(422, 'reason_required', 'A reason is required to remove PRO.');
    if (!adminSub) return c.json({ isPro: Boolean(paid), changed: false });
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE subscriptions SET status = 'cancelled', expires_at = ? WHERE id = ?`).bind(t, adminSub.id),
      c.env.DB.prepare(`UPDATE pro_grants SET status = 'revoked' WHERE subscription_id = ? AND status = 'active'`).bind(adminSub.id),
    ]);
    await audit(c, 'pro.revoke', 'profile', id, body.reason || null, { plan, subscriptionId: adminSub.id });
    // Only this profile, once per removed grant (a repeated submit finds nothing active and returns above).
    const title = 'PRO status removed';
    const message = `Your ${proName(plan)} status has been removed by a kolaba administrator.`;
    await notify(c.env, id, 'pro_removed', null, { plan, title, message, reason: body.reason, subscriptionId: adminSub.id },
                 { push: { title, body: message }, dedupKey: `pro_removed:${adminSub.id}`, targetType: 'profile', targetId: id });
    return c.json({ isPro: Boolean(paid), changed: true });
  }

  if (paid) fail(409, 'paid_subscription_active', 'This profile has a paid subscription — it is not changed from here.');
  if (action === 'grant' && adminSub) fail(409, 'pro_already_active', 'This profile already has PRO. Use Extend instead.');
  if (action === 'extend' && !adminSub) fail(409, 'no_active_grant', 'There is no active grant to extend.');

  const grantId = newId('grant');
  let subscriptionId: string;
  let startedAt = t;
  let expiresAt: number;
  const statements = [];
  if (action === 'extend') {
    subscriptionId = adminSub!.id;
    startedAt = adminSub!.expires_at ?? t;
    expiresAt = addMonthUTC(Math.max(startedAt, t), body.months);
    statements.push(c.env.DB.prepare(`UPDATE subscriptions SET expires_at = ? WHERE id = ?`).bind(expiresAt, subscriptionId));
  } else {
    subscriptionId = newId('sub');
    expiresAt = addMonthUTC(t, body.months);
    statements.push(c.env.DB.prepare(`INSERT INTO subscriptions (id, profile_id, plan, status, source, started_at, expires_at)
        VALUES (?, ?, ?, 'active', 'admin', ?, ?)`).bind(subscriptionId, id, plan, t, expiresAt));
  }
  statements.push(c.env.DB.prepare(`INSERT INTO pro_grants (id, profile_id, plan, source, subscription_id, started_at, expires_at,
      granted_by, status, request_key, created_at) VALUES (?, ?, ?, 'admin_grant', ?, ?, ?, ?, 'active', ?, ?)`)
    .bind(grantId, id, plan, subscriptionId, startedAt, expiresAt, who.email, body.requestKey ?? null, t));
  await c.env.DB.batch(statements);
  await audit(c, action === 'extend' ? 'pro.extend' : 'pro.grant', 'profile', id, body.reason || null,
              { plan, grantId, subscriptionId, months: body.months, startedAt, expiresAt, source: 'admin_grant' });
  // The recipient hears once per real grant (a repeated submit returned above).
  const title = 'Congratulations!';
  // English only until notifications are localized (never two languages in one notification).
  const message = `Congratulations! You've received ${body.months === 1 ? '1 month' : `${body.months} months`} of ${proName(plan)} from kolaba.`;
  await notify(c.env, id, 'pro_granted', null, { grantId, plan, months: body.months, expiresAt, title, message,
                                                  messageKey: 'pro_granted' },
               { push: { title, body: message }, dedupKey: `pro_granted:${grantId}`, targetType: 'profile', targetId: id });
  return c.json({ isPro: true, grantId, expiresAt, changed: true });
});

// ─── plan limits (Entitlements & Usage Limits) ───

// GET /v1/admin/plan-config — the plans' limits in force (stored, or the defaults). null = unlimited.
admin.get('/plan-config', async (c) => {
  const row = await c.env.DB.prepare(`SELECT updated_at, updated_by FROM plan_config WHERE id = 'current'`)
    .first<{ updated_at: number; updated_by: string | null }>();
  return c.json({ config: await loadPlanConfig(c.env), defaults: DEFAULT_PLAN_CONFIG, updatedAt: row?.updated_at ?? null,
                  updatedBy: row?.updated_by ?? null });
});

// PUT /v1/admin/plan-config {config, reason} — takes effect on the next request; no app or Worker release needed.
admin.put('/plan-config', async (c) => {
  const a = c.get('admin')!;
  const body = z.object({ config: z.unknown(), reason: Reason }).parse(await c.req.json());
  const config = validPlanConfig(body.config);
  await c.env.DB.prepare(`INSERT INTO plan_config (id, config, updated_at, updated_by) VALUES ('current', ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .bind(JSON.stringify(config), now(), a.email).run();
  await audit(c, 'plan_config.update', 'plan_config', 'current', body.reason, { config });
  return c.json({ config });
});

// ─── jobs ───

const jobState = (j: Record<string, any>) => j.moderation_status ?? j.status;

admin.get('/jobs/categories', async (c) => {
  const rows = await c.env.DB.prepare(`SELECT DISTINCT category FROM jobs WHERE category IS NOT NULL AND category <> '' ORDER BY category`).all<{ category: string }>();
  return c.json({ items: rows.results.map((r) => r.category) });
});

admin.get('/jobs', async (c) => {
  const { limit, offset, page: pageNo } = page(c);
  const where: string[] = ['1 = 1'];
  const params: unknown[] = [];
  const text = q(c);
  if (text) {
    where.push(`(lower(j.title) LIKE ? ESCAPE '\\' OR j.id = ? OR lower(o.display_name) LIKE ? ESCAPE '\\' OR lower(o.username) LIKE ? ESCAPE '\\')`);
    params.push(like(text), text, like(text), like(text.replace(/^@/, '')));
  }
  const status = c.req.query('status');
  if (status === 'hidden' || status === 'deleted') { where.push(`j.moderation_status = ?`); params.push(status); }
  else if (status && ['published', 'closed', 'draft'].includes(status)) { where.push(`j.status = ? AND j.moderation_status IS NULL`); params.push(status); }
  const category = c.req.query('category');
  if (category) { where.push(`j.category = ?`); params.push(category); }
  const owner = c.req.query('owner');
  if (owner) { where.push(`(j.owner_profile_id = ? OR o.owner_user_id = ?)`); params.push(owner, owner); }
  const from = Number(c.req.query('from'));
  const to = Number(c.req.query('to'));
  if (from) { where.push(`COALESCE(j.published_at, j.created_at) >= ?`); params.push(from); }
  if (to) { where.push(`COALESCE(j.published_at, j.created_at) < ?`); params.push(to); }
  const order = c.req.query('sort') === 'oldest' ? 'sort_at ASC, j.id ASC' : 'sort_at DESC, j.id DESC';
  const base = `FROM jobs j JOIN profiles o ON o.id = j.owner_profile_id WHERE ${where.join(' AND ')}`;
  const [total, rows] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS n ${base}`).bind(...params).first<{ n: number }>(),
    c.env.DB.prepare(`SELECT j.id, j.title, j.category, j.status, j.moderation_status, j.moderation_reason, j.published_at, j.created_at,
        j.owner_profile_id, COALESCE(j.published_at, j.created_at) AS sort_at,
        (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id AND a.status = 'submitted') AS applications,
        (SELECT jm.media_id FROM job_media jm JOIN media m ON m.id = jm.media_id WHERE jm.job_id = j.id ORDER BY jm.position LIMIT 1) AS thumb_id
        ${base} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...params, limit, offset).all<Record<string, any>>(),
  ]);
  const ownerIds = [...new Set(rows.results.map((r) => r.owner_profile_id))];
  const thumbIds = rows.results.map((r) => r.thumb_id).filter(Boolean);
  const [owners, thumbs] = await Promise.all([
    ownerIds.length ? c.env.DB.prepare(`SELECT ${cardColumns}, p.owner_user_id FROM profiles p ${avatarJoin} WHERE p.id IN (${ownerIds.map(() => '?').join(',')})`)
      .bind(...ownerIds).all<CardRow & { owner_user_id: string }>() : { results: [] },
    thumbIds.length ? c.env.DB.prepare(`SELECT ${mediaColumns} FROM media m WHERE m.id IN (${thumbIds.map(() => '?').join(',')})`)
      .bind(...thumbIds).all<MediaRow>() : { results: [] },
  ]);
  const ownerMap = new Map(owners.results.map((o) => [o.id, { ...card(c.env, o), userId: o.owner_user_id }]));
  const thumbMap = new Map(thumbs.results.map((m) => [m.id, mediaJSON(c.env, m)]));
  return c.json({
    total: total?.n ?? 0, page: pageNo, limit,
    items: rows.results.map((j) => {
      const thumb = j.thumb_id ? thumbMap.get(j.thumb_id) : null;
      return { id: j.id, title: j.title, category: j.category, status: jobState(j), moderationReason: j.moderation_reason,
               publishedAt: j.published_at, createdAt: j.created_at, applicationsCount: j.applications,
               thumbnailUrl: thumb ? (thumb.kind === 'video' ? thumb.posterUrl : thumb.url) : null, author: ownerMap.get(j.owner_profile_id) ?? null };
    }),
  });
});

admin.get('/jobs/:id', async (c) => {
  const id = c.req.param('id');
  const row = await c.env.DB.prepare(`SELECT j.*, p.owner_user_id FROM jobs j JOIN profiles p ON p.id = j.owner_profile_id WHERE j.id = ?`)
    .bind(id).first<Record<string, any>>();
  if (!row) fail(404, 'job_not_found');
  const [json] = await jobsJSON(c.env, [row!], null);
  const [apps, logs] = await Promise.all([
    c.env.DB.prepare(`SELECT COALESCE(SUM(status = 'submitted'), 0) AS submitted, SUM(status = 'withdrawn') AS withdrawn FROM applications WHERE job_id = ?`).bind(id)
      .first<{ submitted: number; withdrawn: number | null }>(),
    c.env.DB.prepare(`SELECT id, admin_email, action, result, reason, created_at FROM admin_logs WHERE entity_id = ? ORDER BY created_at DESC LIMIT 10`)
      .bind(id).all(),
  ]);
  const state = jobState(row as { status: string; moderation_status: string | null });
  return c.json({
    ...json, status: state, ownerUserId: row!.owner_user_id, moderationStatus: row!.moderation_status, moderationReason: row!.moderation_reason,
    moderatedAt: row!.moderated_at, applicationsTotal: apps?.submitted ?? 0, applicationsWithdrawn: apps?.withdrawn ?? 0,
    liveUrl: state === 'published' || state === 'closed' ? appLink(c.env, 'job', id) : null, logs: logs.results,
  });
});

const JobEdit = z.object({
  title: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(2000).optional(),
  category: z.string().trim().max(60).nullable().optional(),
  location: z.string().trim().max(120).optional(),
}).strict();

admin.patch('/jobs/:id', async (c) => {
  const id = c.req.param('id');
  const body = JobEdit.parse(await c.req.json());
  const old = await c.env.DB.prepare(`SELECT title, description, category, location FROM jobs WHERE id = ?`).bind(id).first<Record<string, any>>();
  if (!old) fail(404, 'job_not_found');
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const key of ['title', 'description', 'category', 'location'] as const) {
    const value = body[key];
    if (value === undefined) continue;
    const next = key === 'category' && value === '' ? null : value;
    if ((old![key] ?? null) === (next ?? null)) continue;
    sets.push(`${key} = ?`);
    values.push(next);
    changes[key] = { from: key === 'description' ? `${String(old![key]).slice(0, 80)}…` : old![key], to: key === 'description' ? `${String(next).slice(0, 80)}…` : next };
  }
  if (sets.length) {
    await c.env.DB.prepare(`UPDATE jobs SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...values, now(), id).run();
    await audit(c, 'job.edit', 'job', id, null, { changes });
  }
  return c.json({ status: 'saved', changed: Object.keys(changes) });
});

admin.patch('/jobs/:id/status', async (c) => {
  const id = c.req.param('id');
  const body = z.object({ action: z.enum(['hide', 'restore', 'delete']), reason: Reason.optional() }).parse(await c.req.json());
  if (body.action !== 'restore' && !body.reason) fail(422, 'reason_required');
  const j = await c.env.DB.prepare(`SELECT status, moderation_status, pre_moderation_status FROM jobs WHERE id = ?`).bind(id)
    .first<{ status: string; moderation_status: string | null; pre_moderation_status: string | null }>();
  if (!j) fail(404, 'job_not_found');
  const t = now();
  if (body.action === 'restore') {
    if (!j!.moderation_status) fail(409, 'invalid_transition');
    await c.env.DB.prepare(`UPDATE jobs SET status = COALESCE(pre_moderation_status, 'published'), moderation_status = NULL, moderation_reason = NULL,
        moderated_at = ?, pre_moderation_status = NULL, updated_at = ? WHERE id = ?`).bind(t, t, id).run();
  } else {
    const target = body.action === 'hide' ? 'hidden' : 'deleted';
    if (j!.moderation_status === target) fail(409, 'invalid_transition');
    if (!j!.moderation_status && j!.status === 'removed') fail(409, 'invalid_transition');
    // 'removed' hides the job from every public query; the files and applications stay untouched.
    await c.env.DB.prepare(`UPDATE jobs SET pre_moderation_status = COALESCE(pre_moderation_status, status), status = 'removed',
        moderation_status = ?, moderation_reason = ?, moderated_at = ?, updated_at = ? WHERE id = ?`).bind(target, body.reason, t, t, id).run();
  }
  await audit(c, `job.${body.action}`, 'job', id, body.reason ?? null);
  const after = await c.env.DB.prepare(`SELECT status, moderation_status FROM jobs WHERE id = ?`).bind(id).first<{ status: string; moderation_status: string | null }>();
  return c.json({ status: jobState(after!) });
});

// ─── media (public library only: chat and application attachments are private and never listed) ───

const mediaState = (m: Record<string, any>) => m.moderation_status ?? m.status;

admin.get('/media', async (c) => {
  const { limit, offset, page: pageNo } = page(c, 24);
  const where = [`m.purpose NOT IN ('chat', 'application')`, `(m.status = 'ready' OR m.moderation_status IS NOT NULL)`];
  const params: unknown[] = [];
  const text = q(c);
  if (text) {
    where.push(`(lower(COALESCE(m.title, '')) LIKE ? ESCAPE '\\' OR m.id = ? OR lower(p.display_name) LIKE ? ESCAPE '\\' OR lower(p.username) LIKE ? ESCAPE '\\')`);
    params.push(like(text), text, like(text), like(text.replace(/^@/, '')));
  }
  const kind = c.req.query('kind');
  if (kind === 'photo' || kind === 'video') { where.push(`m.kind = ?`); params.push(kind); }
  const purpose = c.req.query('purpose');
  if (purpose && ['avatar', 'portfolio', 'intro', 'collection', 'job', 'poster'].includes(purpose)) { where.push(`m.purpose = ?`); params.push(purpose); }
  const status = c.req.query('status');
  if (status === 'hidden') where.push(`m.moderation_status = 'hidden'`);
  else if (status === 'visible') where.push(`m.moderation_status IS NULL`);
  const owner = c.req.query('owner');
  if (owner) { where.push(`(m.owner_profile_id = ? OR p.owner_user_id = ?)`); params.push(owner, owner); }
  const base = `FROM media m JOIN profiles p ON p.id = m.owner_profile_id WHERE ${where.join(' AND ')}`;
  const order = c.req.query('sort') === 'oldest' ? 'm.created_at ASC, m.id ASC' : 'm.created_at DESC, m.id DESC';
  const [total, rows] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS n ${base}`).bind(...params).first<{ n: number }>(),
    c.env.DB.prepare(`SELECT ${mediaColumns}, m.status, m.moderation_status, m.moderation_reason, m.is_public, m.bytes,
        (SELECT jm.job_id FROM job_media jm WHERE jm.media_id = m.id LIMIT 1) AS job_id ${base} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .bind(...params, limit, offset).all<MediaRow & Record<string, any>>(),
  ]);
  const ownerIds = [...new Set(rows.results.map((r) => r.owner_profile_id))];
  const owners = ownerIds.length ? await c.env.DB.prepare(`SELECT ${cardColumns}, p.owner_user_id FROM profiles p ${avatarJoin}
      WHERE p.id IN (${ownerIds.map(() => '?').join(',')})`).bind(...ownerIds).all<CardRow & { owner_user_id: string }>() : { results: [] };
  const ownerMap = new Map(owners.results.map((o) => [o.id, { ...card(c.env, o), userId: o.owner_user_id }]));
  return c.json({
    total: total?.n ?? 0, page: pageNo, limit,
    items: rows.results.map((m) => {
      const state = mediaState(m);
      const json = mediaJSON(c.env, m);
      // Hidden R2 files are not served (status ≠ ready); external demo URLs still preview for the admin.
      const previewable = state === 'ready' || m.provider === 'external';
      return { ...json, url: previewable && m.is_public ? json.url : null, posterUrl: previewable ? json.posterUrl : null,
               status: state === 'ready' ? 'visible' : state, moderationReason: m.moderation_reason, bytes: m.bytes,
               jobId: m.job_id, owner: ownerMap.get(m.owner_profile_id) ?? null,
               publicUrl: state === 'ready' && m.job_id ? appLink(c.env, 'job', m.job_id) : state === 'ready' ? appLink(c.env, 'profile', m.owner_profile_id) : null };
    }),
  });
});

admin.patch('/media/:id/status', async (c) => {
  const id = c.req.param('id');
  const body = z.object({ action: z.enum(['hide', 'restore']), reason: Reason.optional() }).parse(await c.req.json());
  if (body.action === 'hide' && !body.reason) fail(422, 'reason_required');
  const m = await c.env.DB.prepare(`SELECT status, moderation_status, purpose FROM media WHERE id = ?`).bind(id)
    .first<{ status: string; moderation_status: string | null; purpose: string }>();
  if (!m || ['chat', 'application'].includes(m.purpose)) fail(404, 'media_not_found');
  if (body.action === 'hide') {
    if (m!.status !== 'ready' || m!.moderation_status) fail(409, 'invalid_transition');
    // The object stays in R2: the app just stops serving / listing it.
    await c.env.DB.prepare(`UPDATE media SET pre_moderation_status = status, status = 'deleted', moderation_status = 'hidden',
        moderation_reason = ? WHERE id = ?`).bind(body.reason, id).run();
  } else {
    if (m!.moderation_status !== 'hidden') fail(409, 'invalid_transition');
    await c.env.DB.prepare(`UPDATE media SET status = COALESCE(pre_moderation_status, 'ready'), moderation_status = NULL, moderation_reason = NULL,
        pre_moderation_status = NULL WHERE id = ?`).bind(id).run();
  }
  await audit(c, `media.${body.action}`, 'media', id, body.reason ?? null);
  return c.json({ status: body.action === 'hide' ? 'hidden' : 'visible' });
});

// ─── activity logs ───

admin.get('/logs', async (c) => {
  const { limit, offset, page: pageNo } = page(c, 25);
  const where: string[] = ['1 = 1'];
  const params: unknown[] = [];
  const text = q(c);
  if (text) {
    where.push(`(lower(action) LIKE ? ESCAPE '\\' OR lower(COALESCE(entity_id, '')) LIKE ? ESCAPE '\\' OR lower(COALESCE(reason, '')) LIKE ? ESCAPE '\\'
      OR lower(COALESCE(admin_email, '')) LIKE ? ESCAPE '\\')`);
    params.push(like(text), like(text), like(text), like(text));
  }
  const action = c.req.query('action');
  if (action) { where.push(`action LIKE ? ESCAPE '\\'`); params.push(`${action.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`); }
  const result = c.req.query('result');
  if (result === 'success' || result === 'failure') { where.push(`result = ?`); params.push(result); }
  const [total, rows] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM admin_logs WHERE ${where.join(' AND ')}`).bind(...params).first<{ n: number }>(),
    c.env.DB.prepare(`SELECT id, admin_email, action, entity_type, entity_id, result, reason, detail, created_at FROM admin_logs
        WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).bind(...params, limit, offset).all<Record<string, any>>(),
  ]);
  return c.json({
    total: total?.n ?? 0, page: pageNo, limit,
    items: rows.results.map((r) => ({ id: r.id, adminEmail: r.admin_email, action: r.action, entityType: r.entity_type, entityId: r.entity_id,
                                      result: r.result, reason: r.reason, detail: r.detail ? JSON.parse(r.detail) : null, createdAt: r.created_at })),
  });
});

// ─── moderation (reports, sanctions) ───
// Moderators see only what a report shares: the reported item, and for messages only the copy the reporter agreed to
// share (report_evidence) — never a conversation itself. Opening shared messages is written to admin_logs.

const TAB_TYPES: Record<string, string[]> = {
  profiles: ['user'], posts: ['post'], media: ['media'], messages: ['message', 'conversation'], reviews: ['review'], comments: ['comment'],
};
const REPORT_CATEGORIES = ['spam', 'sexual', 'violence', 'harassment', 'hate', 'scam', 'impersonation', 'copyright', 'illegal', 'other'];

admin.get('/moderation/stats', async (c) => {
  const t = now();
  const s = await c.env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM reports WHERE status = 'pending') AS pending,
      (SELECT COUNT(*) FROM reports WHERE status = 'under_review') AS under_review,
      (SELECT COUNT(*) FROM reports WHERE status = 'resolved') AS resolved,
      (SELECT COUNT(*) FROM reports WHERE status = 'dismissed') AS dismissed,
      (SELECT COUNT(*) FROM reports WHERE status IN ('pending', 'under_review') AND priority = 'urgent') AS urgent,
      (SELECT COUNT(*) FROM users WHERE (restricted_until > ?1) OR status = 'suspended') AS restricted_users,
      (SELECT COUNT(*) FROM media WHERE status = 'ready' AND review_status = 'pending') AS pending_media,
      (SELECT COUNT(*) FROM media WHERE status = 'ready' AND review_status = 'flagged') AS flagged_media,
      (SELECT COUNT(*) FROM jobs WHERE review_status = 'flagged' AND status <> 'removed') AS flagged_posts,
      (SELECT COUNT(*) FROM reviews WHERE review_status = 'flagged') AS flagged_reviews,
      (SELECT COUNT(*) FROM feedback WHERE status = 'open') AS open_feedback`).bind(t).first<Record<string, number>>();
  return c.json({
    pendingReports: s!.pending, underReview: s!.under_review, resolved: s!.resolved, rejectedReports: s!.dismissed, urgent: s!.urgent,
    restrictedUsers: s!.restricted_users, pendingMedia: s!.pending_media, flaggedMedia: s!.flagged_media,
    flaggedPosts: s!.flagged_posts, flaggedReviews: s!.flagged_reviews, openFeedback: s!.open_feedback,
  });
});

async function reportCards(env: Env, rows: Record<string, any>[]) {
  const ids = [...new Set(rows.flatMap((r) => [r.reporter_profile_id, r.target_profile_id]).filter(Boolean))] as string[];
  if (!ids.length) return new Map<string, Record<string, unknown>>();
  const res = await env.DB.prepare(`SELECT ${cardColumns}, p.owner_user_id FROM profiles p ${avatarJoin} WHERE p.id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids).all<CardRow & { owner_user_id: string }>();
  return new Map(res.results.map((r) => [r.id, { ...card(env, r), userId: r.owner_user_id }]));
}

function reportJSON(r: Record<string, any>, cards: Map<string, Record<string, unknown>>) {
  return {
    id: r.id, source: r.source, targetType: r.target_type, targetId: r.target_id, category: r.category, details: r.details,
    priority: r.priority, status: r.status, resolution: r.resolution, createdAt: r.created_at, updatedAt: r.updated_at,
    handledAt: r.handled_at, handledBy: r.handled_by, context: JSON.parse(r.context || '{}'),
    reporter: r.reporter_profile_id ? cards.get(r.reporter_profile_id) ?? { id: r.reporter_profile_id } : null,
    reportedUser: r.target_profile_id ? cards.get(r.target_profile_id) ?? { id: r.target_profile_id } : null,
    targetUserId: r.target_user_id, sharedMessages: r.consent_shared_messages === 1,
  };
}

admin.get('/reports', async (c) => {
  const { limit, offset, page: pageNo } = page(c, 25);
  const where: string[] = ['1 = 1'];
  const params: unknown[] = [];
  const types = TAB_TYPES[c.req.query('tab') ?? ''];
  if (types) { where.push(`r.target_type IN (${types.map(() => '?').join(',')})`); params.push(...types); }
  const category = c.req.query('category');
  if (category && REPORT_CATEGORIES.includes(category)) { where.push(`r.category = ?`); params.push(category); }
  const status = c.req.query('status');
  if (status && ['pending', 'under_review', 'resolved', 'dismissed'].includes(status)) { where.push(`r.status = ?`); params.push(status); }
  else if (status === 'open') where.push(`r.status IN ('pending', 'under_review')`);
  const from = Number(c.req.query('from') ?? 0);
  if (from > 0) { where.push(`r.created_at >= ?`); params.push(from); }
  const to = Number(c.req.query('to') ?? 0);
  if (to > 0) { where.push(`r.created_at <= ?`); params.push(to); }
  const userId = c.req.query('user');
  if (userId) { where.push(`(r.target_user_id = ? OR r.reporter_user_id = ? OR r.target_profile_id = ? OR r.reporter_profile_id = ?)`); params.push(userId, userId, userId, userId); }
  const text = q(c);
  if (text) {
    where.push(`(r.id = ? OR r.target_id = ? OR r.target_user_id = ? OR r.reporter_user_id = ? OR EXISTS (SELECT 1 FROM profiles p
        WHERE p.id IN (r.target_profile_id, r.reporter_profile_id) AND (lower(p.display_name) LIKE ? ESCAPE '\\' OR lower(p.username) LIKE ? ESCAPE '\\')))`);
    params.push(text, text, text, text, like(text), like(text.replace(/^@/, '')));
  }
  const sort = c.req.query('sort');
  const order = sort === 'oldest' ? 'r.created_at ASC'
    : sort === 'priority' ? `CASE r.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, r.created_at ASC` : 'r.created_at DESC';
  const base = `FROM reports r WHERE ${where.join(' AND ')}`;
  const [total, rows] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS n ${base}`).bind(...params).first<{ n: number }>(),
    c.env.DB.prepare(`SELECT r.* ${base} ORDER BY ${order}, r.id LIMIT ? OFFSET ?`).bind(...params, limit, offset).all<Record<string, any>>(),
  ]);
  const cards = await reportCards(c.env, rows.results);
  return c.json({ total: total?.n ?? 0, page: pageNo, limit, items: rows.results.map((r) => reportJSON(r, cards)) });
});

/** What the moderator needs to judge the target (only the reported item). */
async function targetDetail(env: Env, type: string, id: string) {
  switch (type) {
    case 'user': {
      const p = await env.DB.prepare(`SELECT ${cardColumns}, p.bio, p.owner_user_id, u.email, u.status AS user_status, u.restricted_until,
          u.warnings_count, u.banned_at FROM profiles p ${avatarJoin} JOIN users u ON u.id = p.owner_user_id WHERE p.id = ?`).bind(id)
        .first<CardRow & Record<string, any>>();
      return p ? { kind: 'profile', profile: { ...card(env, p), bio: p.bio, status: p.status }, publicUrl: p.status === 'active' ? appLink(env, 'profile', id) : null } : null;
    }
    case 'post': {
      const j = await env.DB.prepare(`SELECT * FROM jobs WHERE id = ?`).bind(id).first<Record<string, any>>();
      if (!j) return null;
      const [json] = await jobsJSON(env, [j], null);
      return { kind: 'post', post: { ...json, reviewStatus: j.review_status, autoFlags: j.auto_flags ? JSON.parse(j.auto_flags) : null },
               publicUrl: j.status === 'published' && j.review_status === 'approved' ? appLink(env, 'job', id) : null };
    }
    case 'media': {
      const m = await env.DB.prepare(`SELECT ${mediaColumns}, m.status, m.is_public FROM media m WHERE m.id = ?`).bind(id).first<MediaRow & Record<string, any>>();
      if (!m) return null;
      const json = mediaJSON(env, m);
      if (m.provider === 'r2') json.url = await signedMediaURL(env, m.id);
      return { kind: 'media', media: { ...json, status: m.status }, publicUrl: appLink(env, 'profile', m.owner_profile_id) };
    }
    case 'review': {
      const r = await env.DB.prepare(`SELECT * FROM reviews WHERE id = ?`).bind(id).first<Record<string, any>>();
      return r ? { kind: 'review', review: { id: r.id, comment: r.comment, quality: r.quality, speed: r.speed, contact: r.contact,
                   authorProfileId: r.author_profile_id, recipientProfileId: r.recipient_profile_id, reviewStatus: r.review_status,
                   createdAt: r.created_at }, publicUrl: appLink(env, 'profile', r.recipient_profile_id) } : null;
    }
    case 'comment': {
      // FEATURE 134: the comment, its author, its video and the thread around it.
      const cm = await env.DB.prepare(`SELECT * FROM media_comments WHERE id = ?`).bind(id).first<Record<string, any>>();
      if (!cm) return null;
      const author = await env.DB.prepare(`SELECT ${cardColumns} FROM profiles p ${avatarJoin} WHERE p.id = ?`).bind(cm.author_profile_id)
        .first<CardRow>();
      const m = await env.DB.prepare(`SELECT ${mediaColumns}, m.status FROM media m WHERE m.id = ?`).bind(cm.media_id).first<MediaRow & Record<string, any>>();
      const video = m ? mediaJSON(env, m) : null;
      if (m && video && m.provider === 'r2') video.url = await signedMediaURL(env, m.id);
      const thread = await env.DB.prepare(`SELECT id, author_profile_id, body, status, created_at FROM media_comments
          WHERE id = ?1 OR parent_id = ?1 OR id = ?2 OR parent_id = ?2 ORDER BY created_at LIMIT 30`)
        .bind(cm.parent_id ?? cm.id, cm.id).all<Record<string, any>>();
      return { kind: 'comment',
               comment: { id: cm.id, text: cm.body, status: cm.status, mediaId: cm.media_id, parentId: cm.parent_id, createdAt: cm.created_at,
                          author: author ? card(env, author) : null },
               media: video, thread: thread.results.map((r) => ({ id: r.id, authorProfileId: r.author_profile_id, text: r.body,
                                                                 status: r.status, createdAt: r.created_at })),
               publicUrl: m ? appLink(env, 'profile', m.owner_profile_id) : null };
    }
    default:
      return { kind: type };  // message / conversation: only the shared copy (evidence) is shown
  }
}

admin.get('/reports/:id', async (c) => {
  const id = c.req.param('id');
  const r = await c.env.DB.prepare(`SELECT * FROM reports WHERE id = ?`).bind(id).first<Record<string, any>>();
  if (!r) fail(404, 'report_not_found');
  const [cards, target, history, actions, evidenceRows] = await Promise.all([
    reportCards(c.env, [r!]),
    targetDetail(c.env, r!.target_type, r!.target_id),
    c.env.DB.prepare(`SELECT id, category, status, created_at, source FROM reports WHERE id <> ? AND ((target_type = ? AND target_id = ?)
        OR (target_user_id IS NOT NULL AND target_user_id = ?)) ORDER BY created_at DESC LIMIT 20`)
      .bind(id, r!.target_type, r!.target_id, r!.target_user_id ?? '').all<Record<string, any>>(),
    c.env.DB.prepare(`SELECT * FROM moderation_actions WHERE report_id = ? OR (target_type = ? AND target_id = ?)
        OR (target_user_id IS NOT NULL AND target_user_id = ?) ORDER BY created_at DESC LIMIT 30`)
      .bind(id, r!.target_type, r!.target_id, r!.target_user_id ?? '').all<Record<string, any>>(),
    c.env.DB.prepare(`SELECT * FROM report_evidence WHERE report_id = ? ORDER BY sent_at`).bind(id).all<Record<string, any>>(),
  ]);
  let evidence: unknown[] = [];
  if (evidenceRows.results.length) {
    const senders = await reportCards(c.env, evidenceRows.results.map((e) => ({ reporter_profile_id: e.sender_profile_id })));
    evidence = await Promise.all(evidenceRows.results.map(async (e) => ({
      messageId: e.message_id, isReported: e.is_reported === 1, body: e.body, sentAt: e.sent_at,
      sender: senders.get(e.sender_profile_id) ?? { id: e.sender_profile_id },
      attachments: await Promise.all((JSON.parse(e.attachments || '[]') as { mediaId?: string; voiceMessageId?: string; kind: string }[])
        .map(async (a) => ({ kind: a.kind, url: a.mediaId ? await signedMediaURL(c.env, a.mediaId) : a.voiceMessageId ? await signedVoiceURL(c.env, a.voiceMessageId) : null }))),
    })));
    // Access to shared private messages is always on record.
    await audit(c, 'report.evidence_view', 'report', id, null, { messages: evidence.length });
  }
  return c.json({
    report: reportJSON(r!, cards), target, evidence,
    history: history.results.map((h) => ({ id: h.id, category: h.category, status: h.status, source: h.source, createdAt: h.created_at })),
    actions: actions.results.map((a) => ({ id: a.id, reportId: a.report_id, action: a.action, reason: a.reason, adminEmail: a.admin_email,
                                           detail: a.detail ? JSON.parse(a.detail) : null, createdAt: a.created_at })),
  });
});

type Sanction = 'warn' | 'restrict' | 'unrestrict' | 'suspend' | 'unsuspend' | 'ban';

/** Hides / restores the reported item itself (nothing is erased: rows and files stay for appeals and evidence). */
/** The owner of a removed / restored item hears it: a job's business ("Your job has been removed"), a review's author,
 *  a photo's / video's profile. The moderator's reason is shown; nothing else of the report (never who reported). */
async function notifyContentDecision(env: Env, type: string, id: string, removed: boolean, reason: string | null) {
  const owner = type === 'post'
    ? await env.DB.prepare(`SELECT owner_profile_id AS p FROM jobs WHERE id = ?`).bind(id).first<{ p: string }>()
    : type === 'media'
      ? await env.DB.prepare(`SELECT owner_profile_id AS p FROM media WHERE id = ?`).bind(id).first<{ p: string }>()
      : type === 'review'
        ? await env.DB.prepare(`SELECT author_profile_id AS p FROM reviews WHERE id = ?`).bind(id).first<{ p: string }>()
        : null;
  if (!owner?.p) return;
  const notice = removed ? (type === 'post' ? 'job_removed' : type === 'review' ? 'review_rejected' : 'content_removed') : 'content_restored';
  await notify(env, owner.p, notice, null, { targetType: type, targetId: id, reason },
               { dedupKey: `${notice}:${type}:${id}:${now()}`, targetType: type === 'post' ? 'job' : type, targetId: id });
}

/** FIX 128: a review removed by moderation takes its attachments with it — the links go, and each file nothing else
 *  uses (another review, a message, a job, a collection, a profile) is deleted from storage. The review row stays
 *  (removed: out of the profile and its rating), and the decision is in the audit log with the report. */
export async function purgeReviewMedia(env: Env, reviewId: string) {
  const linked = await env.DB.prepare(`SELECT m.id, m.storage_key, m.poster_media_id FROM review_media rm JOIN media m ON m.id = rm.media_id
      WHERE rm.review_id = ?`).bind(reviewId).all<{ id: string; storage_key: string | null; poster_media_id: string | null }>();
  await env.DB.prepare(`DELETE FROM review_media WHERE review_id = ?`).bind(reviewId).run();
  for (const m of linked.results) {
    const used = await env.DB.prepare(`SELECT
        EXISTS (SELECT 1 FROM review_media WHERE media_id = ?1) OR EXISTS (SELECT 1 FROM message_attachments WHERE media_id = ?1)
        OR EXISTS (SELECT 1 FROM job_media WHERE media_id = ?1)
        OR EXISTS (SELECT 1 FROM collection_items WHERE media_id = ?1) OR EXISTS (SELECT 1 FROM collections WHERE cover_media_id = ?1)
        OR EXISTS (SELECT 1 FROM profiles WHERE avatar_media_id = ?1 OR intro_video_media_id = ?1) AS used`).bind(m.id).first<{ used: number }>();
    if (used?.used) continue;
    await env.DB.prepare(`UPDATE media SET status = 'deleted', deleted_at = ? WHERE id = ?`).bind(now(), m.id).run();
    if (m.storage_key && env.MEDIA) await env.MEDIA.delete(m.storage_key).catch(() => undefined);
  }
}

async function setContentRemoved(env: Env, type: string, id: string, removed: boolean, reason: string | null) {
  await notifyContentDecision(env, type, id, removed, reason);
  const t = now();
  switch (type) {
    case 'post':
      await env.DB.prepare(`UPDATE jobs SET review_status = ?, review_reason = ?, updated_at = ? WHERE id = ?`)
        .bind(removed ? 'removed' : 'approved', removed ? reason : null, t, id).run(); return;
    case 'media':
      await env.DB.prepare(`UPDATE media SET review_status = ?, review_reason = ?, reviewed_at = ? WHERE id = ?`)
        .bind(removed ? 'removed' : 'approved', removed ? reason : null, t, id).run(); return;
    case 'review':
      await env.DB.prepare(`UPDATE reviews SET review_status = ?, review_reason = ? WHERE id = ?`).bind(removed ? 'removed' : 'approved', removed ? reason : null, id).run();
      if (removed) await purgeReviewMedia(env, id);
      return;
    case 'message':
      await env.DB.prepare(`UPDATE messages SET deleted_at = ? WHERE id = ?`).bind(removed ? t : null, id).run(); return;
    case 'comment': {
      // FEATURE 134: a removed comment leaves the thread (or stays as "Comment deleted" while it has replies). Removal is final.
      if (!removed) fail(422, 'not_restorable');
      const row = await env.DB.prepare(`SELECT id, media_id, parent_id, replies_count, status FROM media_comments WHERE id = ?`).bind(id)
        .first<{ id: string; media_id: string; parent_id: string | null; replies_count: number; status: string }>();
      if (row && row.status === 'visible') await deleteComment(env, row, 'removed');
      return;
    }
    case 'user':
      if (removed) await env.DB.prepare(`UPDATE profiles SET status = 'hidden', admin_hidden_at = ?, updated_at = ? WHERE id = ? AND status = 'active'`).bind(t, t, id).run();
      else await env.DB.prepare(`UPDATE profiles SET status = 'active', admin_hidden_at = NULL, updated_at = ? WHERE id = ? AND admin_hidden_at IS NOT NULL`).bind(t, id).run();
      return;
    default:
      fail(422, 'not_removable');
  }
}

/** An account sanction. Irreversible effects (a ban) only ever follow a moderator's decision, never an automatic one. */
async function sanction(c: Context<AppEnv>, userId: string, kind: Sanction, reason: string | null, days: number | undefined,
                        notifyProfileId: string | null) {
  const db = c.env.DB;
  const t = now();
  const u = await db.prepare(`SELECT id, email, status FROM users WHERE id = ?`).bind(userId).first<{ id: string; email: string; status: string }>();
  if (!u) fail(404, 'user_not_found');
  switch (kind) {
    case 'warn':
      await db.prepare(`UPDATE users SET warnings_count = warnings_count + 1, updated_at = ? WHERE id = ?`).bind(t, userId).run();
      // An account notice: on every profile of the account, stored once.
      await notifyAccount(c.env, userId, 'moderation_warning', { reason }, { dedupKey: `warn:${userId}:${t}` });
      return;
    case 'restrict':
      await db.prepare(`UPDATE users SET restricted_until = ?, restriction_reason = ?, updated_at = ? WHERE id = ?`)
        .bind(t + Math.min(Math.max(days ?? 7, 1), 365) * 86_400_000, reason, t, userId).run();
      await notifyAccount(c.env, userId, 'moderation_restriction', { reason, days: days ?? 7 }, { dedupKey: `restrict:${userId}:${t}` });
      return;
    case 'unrestrict':
      await db.prepare(`UPDATE users SET restricted_until = NULL, restriction_reason = NULL, updated_at = ? WHERE id = ?`).bind(t, userId).run();
      return;
    case 'suspend':
      if (u!.status === 'deleted') fail(409, 'invalid_transition');
      await db.batch([
        db.prepare(`UPDATE users SET status = 'suspended', blocked_reason = ?, blocked_at = ?, updated_at = ? WHERE id = ?`).bind(reason, t, t, userId),
        db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId),
        db.prepare(`DELETE FROM device_tokens WHERE user_id = ?`).bind(userId),
      ]);
      return;
    case 'unsuspend':
      await liftBlock(c.env, userId, u!.email);
      return;
    case 'ban':
      await db.batch([
        db.prepare(`UPDATE users SET status = 'suspended', blocked_reason = ?, blocked_at = ?, banned_at = ?, updated_at = ? WHERE id = ?`)
          .bind(reason, t, t, t, userId),
        db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId),
        db.prepare(`DELETE FROM device_tokens WHERE user_id = ?`).bind(userId),
        db.prepare(`UPDATE profiles SET status = 'hidden', admin_hidden_at = ?, updated_at = ? WHERE owner_user_id = ? AND status = 'active'`).bind(t, t, userId),
        db.prepare(`INSERT OR REPLACE INTO banned_identities (email_hash, reason, created_at) VALUES (?, ?, ?)`).bind(await emailHash(u!.email), reason, t),
      ]);
      return;
  }
}

async function recordAction(c: Context<AppEnv>, entry: { reportId?: string | null; targetType: string; targetId: string; targetUserId?: string | null;
  action: string; reason?: string | null; detail?: Record<string, unknown> }) {
  const a = current(c);
  await c.env.DB.prepare(`INSERT INTO moderation_actions (id, report_id, target_type, target_id, target_user_id, action, reason, detail,
      admin_id, admin_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(newId('mda'), entry.reportId ?? null, entry.targetType, entry.targetId, entry.targetUserId ?? null, entry.action,
          entry.reason ?? null, entry.detail ? JSON.stringify(entry.detail) : null, a.id, a.email, now()).run();
  await audit(c, `moderation.${entry.action}`, entry.targetType, entry.targetId, entry.reason ?? null,
              { reportId: entry.reportId ?? null, ...(entry.detail ?? {}) });
}

const ReportAction = z.object({
  action: z.enum(['review', 'dismiss', 'resolve', 'remove_content', 'restore_content', 'warn', 'restrict', 'unrestrict', 'suspend', 'unsuspend', 'ban']),
  reason: z.string().trim().max(500).optional(),
  days: z.number().int().min(1).max(365).optional(),
  /** The admin panel's confirmation dialog for dangerous actions. */
  confirm: z.boolean().optional(),
});
const DANGEROUS = new Set(['remove_content', 'suspend', 'ban', 'restrict']);

// POST /v1/admin/reports/:id/action
admin.post('/reports/:id/action', async (c) => {
  const id = c.req.param('id');
  const body = ReportAction.parse(await c.req.json());
  const r = await c.env.DB.prepare(`SELECT * FROM reports WHERE id = ?`).bind(id).first<Record<string, any>>();
  if (!r) fail(404, 'report_not_found');
  if (DANGEROUS.has(body.action) && body.confirm !== true) fail(422, 'confirmation_required');
  if (DANGEROUS.has(body.action) || body.action === 'warn') {
    if (!body.reason || body.reason.length < 3) fail(422, 'reason_required');
  }
  const t = now();
  let status: string = r!.status;
  switch (body.action) {
    case 'review': status = 'under_review'; break;
    case 'dismiss': status = 'dismissed'; break;
    case 'resolve': status = 'resolved'; break;
    case 'remove_content': await setContentRemoved(c.env, r!.target_type, r!.target_id, true, body.reason ?? null); status = 'resolved'; break;
    case 'restore_content': await setContentRemoved(c.env, r!.target_type, r!.target_id, false, null); break;
    default: {
      if (!r!.target_user_id) fail(422, 'no_target_account');
      await sanction(c, r!.target_user_id, body.action as Sanction, body.reason ?? null, body.days, r!.target_profile_id);
      if (!['unrestrict', 'unsuspend'].includes(body.action)) status = 'resolved';
    }
  }
  await c.env.DB.prepare(`UPDATE reports SET status = ?, resolution = CASE WHEN ? IN ('resolved', 'dismissed') THEN ? ELSE resolution END,
      handled_by = ?, handled_at = ?, updated_at = ? WHERE id = ?`)
    .bind(status, status, body.action, current(c).email, t, t, id).run();
  // Other open reports about the same item are closed with it (their reporters' identities are never shown to anyone).
  if (['remove_content', 'dismiss', 'resolve'].includes(body.action) || DANGEROUS.has(body.action)) {
    await c.env.DB.prepare(`UPDATE reports SET status = ?, resolution = ?, handled_by = ?, handled_at = ?, updated_at = ?
        WHERE target_type = ? AND target_id = ? AND status IN ('pending', 'under_review') AND id <> ?`)
      .bind(status === 'dismissed' ? 'dismissed' : 'resolved', `${body.action} (with ${id})`, current(c).email, t, t, r!.target_type, r!.target_id, id).run();
  }
  await recordAction(c, { reportId: id, targetType: r!.target_type, targetId: r!.target_id, targetUserId: r!.target_user_id,
                          action: body.action, reason: body.reason ?? null, detail: body.days ? { days: body.days } : undefined });
  // Each reporter whose report this closed hears that it was reviewed — never the outcome's details or who else reported.
  if (status === 'resolved' || status === 'dismissed') {
    const closed = await c.env.DB.prepare(`SELECT id, reporter_profile_id FROM reports WHERE handled_at = ? AND target_type = ? AND target_id = ?
        AND reporter_profile_id IS NOT NULL AND status IN ('resolved', 'dismissed')`).bind(t, r!.target_type, r!.target_id)
      .all<{ id: string; reporter_profile_id: string }>();
    for (const report of closed.results) {
      await notify(c.env, report.reporter_profile_id, 'report_reviewed', null, {}, { dedupKey: `report_reviewed:${report.id}` });
    }
  }
  return c.json({ status });
});

// POST /v1/admin/users/:id/sanction — the same sanctions from a user's page (no report).
// POST /admin/users/:id/job-posts {action: 'add' | 'remove' | 'reset', amount?, reason?} — FEATURE 130: more job-post
// slots for a business account (on top of its plan), fewer, or the used ones back (only later publications count).
admin.post('/users/:id/job-posts', async (c) => {
  const id = c.req.param('id');
  const body = z.object({ action: z.enum(['add', 'remove', 'reset']), amount: z.number().int().min(1).max(100).optional(),
                          reason: z.string().trim().max(300).optional() }).parse(await c.req.json());
  const user = await c.env.DB.prepare(`SELECT id, job_posts_bonus FROM users WHERE id = ?`).bind(id)
    .first<{ id: string; job_posts_bonus: number }>();
  if (!user) fail(404, 'user_not_found');
  const hasBusiness = await c.env.DB.prepare(`SELECT 1 AS ok FROM profiles WHERE owner_user_id = ? AND type = 'business' AND status <> 'deleted'`)
    .bind(id).first();
  if (!hasBusiness) fail(422, 'no_business_profile');
  const amount = body.amount ?? 1;
  if (body.action === 'reset') {
    await c.env.DB.prepare(`UPDATE users SET job_posts_reset_at = ? WHERE id = ?`).bind(now(), id).run();
  } else {
    const bonus = Math.max(0, (user!.job_posts_bonus ?? 0) + (body.action === 'add' ? amount : -amount));
    await c.env.DB.prepare(`UPDATE users SET job_posts_bonus = ? WHERE id = ?`).bind(bonus, id).run();
  }
  const action = body.action === 'reset' ? 'job_posts.reset' : body.action === 'add' ? 'job_posts.add_slots' : 'job_posts.remove_slots';
  await log(c.env, { admin: current(c), action, entityType: 'user', entityId: id, reason: body.reason ?? null,
                     detail: body.action === 'reset' ? undefined : { amount } });
  return c.json({ status: 'done' });
});

admin.post('/users/:id/sanction', async (c) => {
  const id = c.req.param('id');
  const body = ReportAction.parse(await c.req.json());
  if (!['warn', 'restrict', 'unrestrict', 'suspend', 'unsuspend', 'ban'].includes(body.action)) fail(422, 'invalid_action');
  if (DANGEROUS.has(body.action) && body.confirm !== true) fail(422, 'confirmation_required');
  if ((DANGEROUS.has(body.action) || body.action === 'warn') && (!body.reason || body.reason.length < 3)) fail(422, 'reason_required');
  const profile = await c.env.DB.prepare(`SELECT id FROM profiles WHERE owner_user_id = ? AND status <> 'deleted' ORDER BY created_at LIMIT 1`)
    .bind(id).first<{ id: string }>();
  await sanction(c, id, body.action as Sanction, body.reason ?? null, body.days, profile?.id ?? null);
  await recordAction(c, { targetType: 'user', targetId: id, targetUserId: id, action: body.action, reason: body.reason ?? null,
                          detail: body.days ? { days: body.days } : undefined });
  return c.json({ status: 'done' });
});

// ─── content review (new public media, flagged posts and reviews) ───

admin.get('/content-review', async (c) => {
  const { limit, offset, page: pageNo } = page(c, 24);
  const kind = c.req.query('type') ?? 'media';
  const status = c.req.query('status') ?? 'pending';
  if (!['pending', 'flagged', 'approved', 'rejected', 'removed'].includes(status)) fail(400, 'invalid_status');
  if (kind === 'posts') {
    const [total, rows] = await Promise.all([
      c.env.DB.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE review_status = ? AND status <> 'draft'`).bind(status).first<{ n: number }>(),
      c.env.DB.prepare(`SELECT * FROM jobs WHERE review_status = ? AND status <> 'draft' ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
        .bind(status, limit, offset).all<Record<string, any>>(),
    ]);
    const items = await jobsJSON(c.env, rows.results, null);
    return c.json({ total: total?.n ?? 0, page: pageNo, limit, items: items.map((j, i) => ({ ...j, reviewReason: rows.results[i].review_reason,
      autoFlags: rows.results[i].auto_flags ? JSON.parse(rows.results[i].auto_flags) : null })) });
  }
  if (kind === 'reviews') {
    const [total, rows] = await Promise.all([
      c.env.DB.prepare(`SELECT COUNT(*) AS n FROM reviews WHERE review_status = ?`).bind(status).first<{ n: number }>(),
      c.env.DB.prepare(`SELECT * FROM reviews WHERE review_status = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(status, limit, offset).all<Record<string, any>>(),
    ]);
    const cards = await reportCards(c.env, rows.results.map((r) => ({ reporter_profile_id: r.author_profile_id, target_profile_id: r.recipient_profile_id })));
    return c.json({ total: total?.n ?? 0, page: pageNo, limit, items: rows.results.map((r) => ({ id: r.id, comment: r.comment, createdAt: r.created_at,
      reviewReason: r.review_reason, author: cards.get(r.author_profile_id) ?? null, recipient: cards.get(r.recipient_profile_id) ?? null })) });
  }
  const mediaKind = c.req.query('kind');
  const where = [`m.status = 'ready'`, `m.review_status = ?`, `m.purpose NOT IN ('chat', 'application', 'poster')`];
  const params: unknown[] = [status];
  if (mediaKind === 'photo' || mediaKind === 'video') { where.push(`m.kind = ?`); params.push(mediaKind); }
  const base = `FROM media m WHERE ${where.join(' AND ')}`;
  const [total, rows] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS n ${base}`).bind(...params).first<{ n: number }>(),
    c.env.DB.prepare(`SELECT ${mediaColumns}, m.review_reason, m.auto_flags, m.bytes ${base} ORDER BY m.created_at ${status === 'pending' || status === 'flagged' ? 'ASC' : 'DESC'}
        LIMIT ? OFFSET ?`).bind(...params, limit, offset).all<MediaRow & Record<string, any>>(),
  ]);
  const owners = await reportCards(c.env, rows.results.map((m) => ({ reporter_profile_id: m.owner_profile_id })));
  const items = await Promise.all(rows.results.map(async (m) => {
    const json = mediaJSON(c.env, m);
    // Previews always through signed URLs (the files aren't public until approved).
    if (m.provider === 'r2') json.url = await signedMediaURL(c.env, m.id);
    if (m.poster_media_id) json.posterUrl = await signedMediaURL(c.env, m.poster_media_id);
    return { ...json, reviewReason: m.review_reason, autoFlags: m.auto_flags ? JSON.parse(m.auto_flags) : null, bytes: m.bytes,
             owner: owners.get(m.owner_profile_id) ?? null };
  }));
  return c.json({ total: total?.n ?? 0, page: pageNo, limit, items, videoFrames: Number(c.env.REVIEW_VIDEO_FRAMES ?? 6) });
});

// POST /v1/admin/content-review/:type/:id {decision: approve|reject, reason}
admin.post('/content-review/:type{media|posts|reviews}/:id', async (c) => {
  const type = c.req.param('type');
  const id = c.req.param('id');
  const body = z.object({ decision: z.enum(['approve', 'reject']), reason: z.string().trim().max(500).optional() }).parse(await c.req.json());
  if (body.decision === 'reject' && (!body.reason || body.reason.length < 3)) fail(422, 'reason_required');
  const value = body.decision === 'approve' ? 'approved' : 'rejected';
  const t = now();
  let ownerProfile: string | null = null;
  if (type === 'media') {
    const m = await c.env.DB.prepare(`SELECT owner_profile_id, poster_media_id FROM media WHERE id = ?`).bind(id).first<{ owner_profile_id: string; poster_media_id: string | null }>();
    if (!m) fail(404, 'media_not_found');
    ownerProfile = m!.owner_profile_id;
    await c.env.DB.prepare(`UPDATE media SET review_status = ?, review_reason = ?, reviewed_at = ? WHERE id IN (?, ?)`)
      .bind(value, body.reason ?? null, t, id, m!.poster_media_id ?? id).run();
  } else if (type === 'posts') {
    const j = await c.env.DB.prepare(`SELECT owner_profile_id FROM jobs WHERE id = ?`).bind(id).first<{ owner_profile_id: string }>();
    if (!j) fail(404, 'job_not_found');
    ownerProfile = j!.owner_profile_id;
    await c.env.DB.prepare(`UPDATE jobs SET review_status = ?, review_reason = ?, updated_at = ? WHERE id = ?`).bind(value, body.reason ?? null, t, id).run();
  } else {
    const r = await c.env.DB.prepare(`SELECT author_profile_id, recipient_profile_id FROM reviews WHERE id = ?`).bind(id).first<{ author_profile_id: string; recipient_profile_id: string }>();
    if (!r) fail(404, 'review_not_found');
    ownerProfile = r!.author_profile_id;
    await c.env.DB.prepare(`UPDATE reviews SET review_status = ?, review_reason = ? WHERE id = ?`).bind(value, body.reason ?? null, id).run();
    if (value === 'approved') {
      await notify(c.env, r!.recipient_profile_id, 'new_review', r!.author_profile_id, { reviewId: id },
                   { dedupKey: `new_review:${id}`, targetType: 'review', targetId: id });
    }
  }
  // The owner learns the outcome in the app (Notifications) — with the reason when it was rejected: a job's business
  // ("Your job has been removed"), a review's author ("Your review could not be published"), a photo's / video's profile.
  // FIX 171: a photo / video that passed moderation isn't announced ("Your media was approved" is noise); a job or a
  // review still is, and every rejection is.
  if (ownerProfile && !(value === 'approved' && type !== 'posts' && type !== 'reviews')) {
    const notice = value === 'approved' ? 'content_approved' : type === 'posts' ? 'job_removed' : type === 'reviews' ? 'review_rejected' : 'content_removed';
    await notify(c.env, ownerProfile, notice, null, { targetType: type, targetId: id, reason: body.reason ?? null },
                 { dedupKey: `${notice}:${type}:${id}:${t}`, targetType: type === 'posts' ? 'job' : type === 'reviews' ? 'review' : 'media',
                   targetId: id });
  }
  const owner = ownerProfile ? await c.env.DB.prepare(`SELECT owner_user_id FROM profiles WHERE id = ?`).bind(ownerProfile).first<{ owner_user_id: string }>() : null;
  await recordAction(c, { targetType: type === 'posts' ? 'post' : type === 'reviews' ? 'review' : 'media', targetId: id,
                          targetUserId: owner?.owner_user_id ?? null, action: body.decision, reason: body.reason ?? null });
  return c.json({ reviewStatus: value });
});

// ─── feedback (kept apart from reports) ───

admin.get('/feedback', async (c) => {
  const { limit, offset, page: pageNo } = page(c, 25);
  const where: string[] = ['1 = 1'];
  const params: unknown[] = [];
  const category = c.req.query('category');
  if (category && ['suggestion', 'bug', 'general', 'other'].includes(category)) { where.push(`f.category = ?`); params.push(category); }
  const status = c.req.query('status');
  if (status && ['open', 'in_progress', 'resolved'].includes(status)) { where.push(`f.status = ?`); params.push(status); }
  const text = q(c);
  if (text) { where.push(`(f.id = ? OR lower(f.message) LIKE ? ESCAPE '\\' OR f.user_id = ?)`); params.push(text, like(text), text); }
  const base = `FROM feedback f LEFT JOIN users u ON u.id = f.user_id WHERE ${where.join(' AND ')}`;
  const [total, rows, open] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS n ${base}`).bind(...params).first<{ n: number }>(),
    c.env.DB.prepare(`SELECT f.*, u.email ${base} ORDER BY f.created_at DESC LIMIT ? OFFSET ?`).bind(...params, limit, offset).all<Record<string, any>>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM feedback WHERE status = 'open'`).first<{ n: number }>(),
  ]);
  return c.json({ total: total?.n ?? 0, open: open?.n ?? 0, page: pageNo, limit, items: rows.results.map(feedbackJSON) });
});

function feedbackJSON(f: Record<string, any>) {
  return { id: f.id, userId: f.user_id, email: f.email ?? null, profileId: f.profile_id, category: f.category, message: f.message,
           hasAttachment: Boolean(f.attachment_key), attachmentMime: f.attachment_mime, appVersion: f.app_version, osVersion: f.os_version,
           platform: f.platform, status: f.status, adminNote: f.admin_note, createdAt: f.created_at, updatedAt: f.updated_at, resolvedAt: f.resolved_at };
}

admin.get('/feedback/:id', async (c) => {
  const f = await c.env.DB.prepare(`SELECT f.*, u.email FROM feedback f LEFT JOIN users u ON u.id = f.user_id WHERE f.id = ?`)
    .bind(c.req.param('id')).first<Record<string, any>>();
  if (!f) fail(404, 'feedback_not_found');
  return c.json(feedbackJSON(f!));
});

// The screenshot (fetched by the admin panel with its bearer token, never a public URL).
admin.get('/feedback/:id/attachment', async (c) => {
  const f = await c.env.DB.prepare(`SELECT attachment_key, attachment_mime FROM feedback WHERE id = ?`).bind(c.req.param('id'))
    .first<{ attachment_key: string | null; attachment_mime: string | null }>();
  if (!f?.attachment_key || !c.env.MEDIA) fail(404, 'attachment_not_found');
  const object = await c.env.MEDIA!.get(f!.attachment_key!);
  if (!object) fail(404, 'attachment_not_found');
  return new Response(object!.body, { headers: { 'Content-Type': f!.attachment_mime ?? 'application/octet-stream', 'Cache-Control': 'private, no-store',
                                                  'X-Content-Type-Options': 'nosniff' } });
});

admin.patch('/feedback/:id', async (c) => {
  const id = c.req.param('id');
  const body = z.object({ status: z.enum(['open', 'in_progress', 'resolved']).optional(), adminNote: z.string().max(2000).optional() })
    .parse(await c.req.json());
  const t = now();
  const res = await c.env.DB.prepare(`UPDATE feedback SET status = COALESCE(?, status), admin_note = COALESCE(?, admin_note), updated_at = ?,
      resolved_at = CASE WHEN ? = 'resolved' THEN ? WHEN ? IS NOT NULL THEN NULL ELSE resolved_at END WHERE id = ?`)
    .bind(body.status ?? null, body.adminNote ?? null, t, body.status ?? '', t, body.status ?? null, id).run();
  if (!res.meta.changes) fail(404, 'feedback_not_found');
  await audit(c, 'feedback.update', 'feedback', id, null, { status: body.status ?? null, note: body.adminNote !== undefined });
  const f = await c.env.DB.prepare(`SELECT f.*, u.email FROM feedback f LEFT JOIN users u ON u.id = f.user_id WHERE f.id = ?`).bind(id).first<Record<string, any>>();
  return c.json(feedbackJSON(f!));
});

// Navigation badges (polled by the admin panel).
admin.get('/counts', async (c) => {
  const s = await c.env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM reports WHERE status IN ('pending', 'under_review')) AS reports,
      (SELECT COUNT(*) FROM reports WHERE status IN ('pending', 'under_review') AND priority = 'urgent') AS urgent,
      (SELECT COUNT(*) FROM media WHERE status = 'ready' AND review_status IN ('pending', 'flagged') AND purpose NOT IN ('chat', 'application', 'poster'))
        + (SELECT COUNT(*) FROM jobs WHERE review_status = 'flagged' AND status <> 'removed') + (SELECT COUNT(*) FROM reviews WHERE review_status = 'flagged') AS review,
      (SELECT COUNT(*) FROM reports WHERE status IN ('pending', 'under_review') AND target_type = 'review') AS review_reports,
      (SELECT COUNT(*) FROM feedback WHERE status = 'open') AS feedback`).first<Record<string, number>>();
  return c.json({ reports: s!.reports, urgent: s!.urgent, contentReview: s!.review, reviewReports: s!.review_reports, feedback: s!.feedback });
});

export default admin;
