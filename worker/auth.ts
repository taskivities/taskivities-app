// Sign-in and cookie sessions. People sign in only through the SleekSky platform (GET /auth/platform, at the end of this
// file; cf-controller docs/app-auth.md): the platform says who they are, and admit() lets in only emails that exist in
// `users` (added by an admin). The account's owners, and platform staff for support, come in as admins.
//
// Local development has /auth/dev-login (DEV_LOGIN=1, localhost only).
import { Hono, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { appName } from '../shared/types';
import { EMAIL_RE } from '../shared/rules';
import { loadSettings } from './settings';
import { controllerFetch, ensurePerson, onPlatform } from './platform';
import {
  type AppEnv, type Ctx, type Env, type UserRow, auditStmt, b64url, bumpDirectory, defaultTz, nowIso, randomToken, sha256, sha256hex, toViewer, validTz,
} from './lib';

const SESSION_COOKIE = 'tv_session';
const SESSION_DAYS = 30;
const isLocal = (c: Ctx) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(c.req.url).hostname);
const cookieBase = (c: Ctx) => ({ httpOnly: true, secure: !isLocal(c) || new URL(c.req.url).protocol === 'https:', sameSite: 'Lax' as const, path: '/' });
/** Where to go after sign-in: only same-site paths (e.g. back to /authorize for an MCP client). */
const safeNext = (next: string | undefined | null) => (next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/');
const NEXT_COOKIE = 'tv_next';

// ---------- The parts every provider's sign-in shares ----------
/**
 * Starts a sign-in with a provider: remembers a fresh state and PKCE verifier (and `mode`, if any) in `cookie` for
 * 10 minutes, and where to go afterwards. Returns the parameters to add to the provider's authorize URL.
 */
async function beginOAuth(c: Ctx, cookie: string, next: string, mode?: string) {
  const state = randomToken(16);
  const verifier = randomToken(32);
  setCookie(c, cookie, [state, verifier, mode].filter(Boolean).join('.'), { ...cookieBase(c), path: '/auth', maxAge: 600 });
  if (next !== '/') setCookie(c, NEXT_COOKIE, next, { ...cookieBase(c), path: '/auth', maxAge: 600 });
  else deleteCookie(c, NEXT_COOKIE, { path: '/auth' });
  return { state, code_challenge: b64url(await sha256(verifier)), code_challenge_method: 'S256' };
}

/** Reads back (and clears) what beginOAuth saved. `state` is empty when the cookie is gone (expired, or another browser). */
function endOAuth(c: Ctx, cookie: string) {
  const saved = getCookie(c, cookie);
  const next = safeNext(getCookie(c, NEXT_COOKIE));
  deleteCookie(c, cookie, { path: '/auth' });
  deleteCookie(c, NEXT_COOKIE, { path: '/auth' });
  const [state = '', verifier = '', mode = ''] = (saved ?? '').split('.');
  return { state, verifier, mode, next };
}

export const authRoutes = new Hono<AppEnv>();

/** How people sign in here, for "sign in with … using this address" (in the app and in invite emails). */
export const signInWith = (env: Env): string[] => (onPlatform(env) ? ['SleekSky'] : []);

/** What the sign-in page needs: whether platform sign-in is there, and the team's name and wordmark. */
authRoutes.get('/methods', async (c) => {
  const st = await loadSettings(c.env.DB);
  return c.json({ platform: onPlatform(c.env), name: appName(st), wordmark: st.customWordmark ? st.wordmarkVersion : null });
});

/** Local development only: sign in as any existing user without the platform. */
authRoutes.get('/dev-login', async (c) => {
  if (c.env.DEV_LOGIN !== '1' || !isLocal(c)) return c.notFound();
  const email = c.req.query('email');
  if (!email) return c.text('Add ?email=someone@example.com', 400);
  return signIn(c, email, '', null, safeNext(c.req.query('next')));
});

authRoutes.post('/logout', async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256hex(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.body(null, 204);
});

/** Signs the person in and goes on to `next`, or back to the sign-in page saying which address has no access. */
async function signIn(c: Ctx, rawEmail: string, name: string, picture: string | null, next = '/') {
  if (await admit(c, rawEmail, name, picture)) return c.redirect(next);
  // Shown on the sign-in page so people know which address was refused.
  setCookie(c, 'tv_denied', rawEmail.trim().toLowerCase(), { secure: cookieBase(c).secure, sameSite: 'Lax', path: '/', maxAge: 300 });
  return c.redirect('/login?error=no_access');
}

/** Lets in an address that has access: brings their name and picture up to date and starts a session. Null if it hasn't. */
async function admit(c: Ctx, rawEmail: string, name: string, picture: string | null): Promise<UserRow | null> {
  const db = c.env.DB;
  const email = rawEmail.trim().toLowerCase();
  const now = nowIso();
  const user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
  if (!user || user.status === 'disabled') return null;

  const changed = user.status !== 'active' || (name && name !== user.name) || (picture && picture !== user.avatar_url);
  const stmts = [
    db.prepare("UPDATE users SET status = 'active', name = COALESCE(NULLIF(?, ''), name), avatar_url = COALESCE(?, avatar_url), last_seen_at = ? WHERE id = ?")
      .bind(name, picture, now, user.id),
  ];
  if (changed) stmts.push(bumpDirectory(db));
  await createSession(c, user.id, stmts);
  return user;
}

async function createSession(c: Ctx, userId: string, extra: D1PreparedStatement[] = []) {
  const db = c.env.DB;
  const token = randomToken(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await db.batch([
    ...extra,
    db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256hex(token), userId, nowIso(), expires),
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(nowIso()),
  ]);
  setCookie(c, SESSION_COOKIE, token, { ...cookieBase(c), maxAge: SESSION_DAYS * 86400 });
}

/**
 * The signed-in user for this request's session cookie, or null. Sessions slide forward when they're half used up.
 * Clears a stale cookie.
 */
export async function currentUser(c: Ctx): Promise<UserRow | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const db = c.env.DB;
  const id = await sha256hex(token);
  const row = await db
    .prepare("SELECT s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND u.status = 'active'")
    .bind(id)
    .first<UserRow & { expires_at: string }>();
  if (!row || row.expires_at < nowIso()) {
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return null;
  }
  if (new Date(row.expires_at).getTime() - Date.now() < (SESSION_DAYS / 2) * 864e5) {
    const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
    await db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').bind(expires, id).run();
    setCookie(c, SESSION_COOKIE, token, { ...cookieBase(c), maxAge: SESSION_DAYS * 86400 });
  }
  return row;
}

/** Loads the signed-in viewer, or answers 401. */
export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const row = await currentUser(c);
  if (!row) return c.json({ error: 'Signed out' }, 401);
  // The app sends the browser's time zone on every request, so "today" follows people when they travel.
  const sent = validTz(c.req.header('x-tz'));
  // Saved for AI assistants (which don't send one) and the People & projects page. No directory bump: two open devices
  // in different zones would otherwise make everyone reload the team list on every poll.
  if (sent && sent !== row.time_zone) await c.env.DB.prepare('UPDATE users SET time_zone = ? WHERE id = ?').bind(sent, row.id).run();
  c.set('viewer', await toViewer(c.env, row, sent || validTz(row.time_zone) || defaultTz(c.env)));
  await next();
};

/** Writes must come from our own pages: same origin plus a custom header (which forces a CORS preflight). */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    const origin = c.req.header('origin');
    if (origin && new URL(origin).host !== new URL(c.req.url).host) return c.json({ error: 'Bad origin' }, 403);
    if (c.req.header('x-taskivities') !== '1') return c.json({ error: 'Missing header' }, 403);
  }
  await next();
};

// ---------- Sign-in through the SleekSky platform (worker/platform.ts, cf-controller docs/app-auth.md) ----------

const PLATFORM_COOKIE = 'tv_platform';
const platformCallback = (c: Ctx) => `${new URL(c.req.url).origin}/auth/platform/callback`;

/**
 * GET /auth/platform?next=/path: off to the console's /auth (the console's "Open" links here too, so account owners
 * already signed in there go straight through). It comes back to /auth/platform/callback with a one-time code.
 */
authRoutes.get('/platform', async (c) => {
  if (!onPlatform(c.env) || !c.env.CONSOLE_URL) return c.redirect('/login');
  const { state } = await beginOAuth(c, PLATFORM_COOKIE, safeNext(c.req.query('next')));
  const to = new URL('/auth', c.env.CONSOLE_URL);
  to.search = new URLSearchParams({ app: c.env.APP_ID!, redirect: platformCallback(c), state }).toString();
  return c.redirect(to.toString());
});

/**
 * The platform swaps the code for who signed in. Account owners are admins here (added if they're new); platform staff
 * come in as admins too, for support, and it's recorded in the audit log. Anyone else gets in only if they're already
 * a user here (not disabled); otherwise they're refused and the platform is told, so the app leaves their "Your apps".
 */
authRoutes.get('/platform/callback', async (c) => {
  if (!onPlatform(c.env)) return c.redirect('/login');
  const saved = endOAuth(c, PLATFORM_COOKIE);
  const { code, state } = c.req.query();
  if (!code || !saved.state) return c.redirect('/login?error=cancelled');
  if (saved.state !== state) return c.redirect('/login?error=expired');
  let who: { email?: unknown; name?: unknown; owner?: unknown; staff?: unknown };
  try {
    who = await controllerFetch(c.env, '/auth/token', { code, redirect: platformCallback(c) });
  } catch (e) {
    console.error(`Platform sign-in failed: ${(e as Error).message}`);
    return c.redirect('/login?error=platform');
  }
  const email = String(who.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return c.redirect('/login?error=platform');
  const name = String(who.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (who.owner || who.staff) {
    const user = await ensurePerson(c.env, email, name, true);
    if (!user) return c.redirect('/login?error=platform');
    const extra = who.staff && !who.owner ? [auditStmt(c.env.DB, user.id, 'platform_staff_signed_in', user.id, { email })] : [];
    await createSession(c, user.id, extra);
    return c.redirect(saved.next);
  }
  const existing = await c.env.DB.prepare('SELECT status FROM users WHERE email = ?').bind(email).first<{ status: string }>();
  if (existing && existing.status !== 'disabled') return signIn(c, email, name, null, saved.next);
  // The platform counted this as a sign-in; we refused it, so keep this app off their "Your apps".
  c.executionCtx.waitUntil(controllerFetch(c.env, '/api/app/signins/remove', { email }).catch((e) => console.error(`signins/remove failed: ${(e as Error).message}`)));
  setCookie(c, 'tv_denied', email, { secure: cookieBase(c).secure, sameSite: 'Lax', path: '/', maxAge: 300 });
  return c.redirect('/login?error=no_access');
});
