// Admin authentication: server-side sessions stored in D1.
//  - ADMIN_PASSWORD  (secret)  the administrator password
//  - SESSION_SECRET  (secret)  random text used to sign/hash everything below
//
// The browser only ever holds a random session token in an HttpOnly cookie.
// D1 stores a keyed hash of that token, so a leaked database cannot be used to log in.
import { HttpError } from './util.js';

export const COOKIE_NAME = '__Host-library_session';
export const SESSION_SECONDS = 8 * 60 * 60; // a session lasts 8 hours
const MAX_FAILED_LOGINS = 5; // per IP address...
const FAIL_WINDOW_SECONDS = 15 * 60; // ...within 15 minutes

const enc = new TextEncoder();
const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const now = () => Math.floor(Date.now() / 1000);

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message))));
}

// Compares two strings in constant time (does not stop at the first difference).
export function safeEqual(a, b) {
  a = String(a);
  b = String(b);
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export function assertConfigured(env) {
  const pw = (env.ADMIN_PASSWORD || '').trim();
  const secret = env.SESSION_SECRET || '';
  if (!pw || secret.length < 16) {
    throw new HttpError(500, 'لم يتم إعداد ADMIN_PASSWORD و SESSION_SECRET في Cloudflare Pages (يجب ألا يقل SESSION_SECRET عن 16 حرفًا).');
  }
}

export async function passwordMatches(env, input) {
  // Both values are hashed first, so the comparison always has the same length and timing.
  const [a, b] = await Promise.all([
    hmacHex(env.SESSION_SECRET, 'pw:' + String(input).trim()),
    hmacHex(env.SESSION_SECRET, 'pw:' + env.ADMIN_PASSWORD.trim()),
  ]);
  return safeEqual(a, b);
}

// ---- cookies ----
function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
export const sessionCookie = (token) =>
  `${COOKIE_NAME}=${token}; Max-Age=${SESSION_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Strict`;
export const clearedCookie = () => `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`;

// ---- sessions ----
export async function createSession(env) {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await hmacHex(env.SESSION_SECRET, 'sess:' + token);
  const t = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM admin_sessions WHERE expires_at < ?').bind(t),
    env.DB.prepare('INSERT INTO admin_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)').bind(hash, t, t + SESSION_SECONDS),
  ]);
  return { token, expiresAt: t + SESSION_SECONDS };
}

// The CSRF token is derived from the session token, so nothing extra needs to be stored.
export const csrfFor = (env, token) => hmacHex(env.SESSION_SECRET, 'csrf:' + token);

// Returns { token, csrf, expiresAt } for a valid session, otherwise null.
// Visitors without a cookie never touch the database.
export async function getSession(request, env) {
  const token = readCookie(request, COOKIE_NAME);
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  if (!env.SESSION_SECRET || !env.DB) return null;
  const hash = await hmacHex(env.SESSION_SECRET, 'sess:' + token);
  const row = await env.DB.prepare('SELECT expires_at FROM admin_sessions WHERE token_hash = ? AND expires_at > ?').bind(hash, now()).first();
  if (!row) return null;
  return { token, hash, csrf: await csrfFor(env, token), expiresAt: row.expires_at };
}

export async function destroySession(env, session) {
  await env.DB.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').bind(session.hash).run();
}

// Use this at the top of every endpoint that changes data.
// It checks (1) a valid session cookie and (2) the CSRF token sent in the X-CSRF-Token header.
export async function requireAdmin(request, env) {
  const session = await getSession(request, env);
  if (!session) throw new HttpError(401, 'يجب تسجيل الدخول أولًا');
  if (!safeEqual(request.headers.get('X-CSRF-Token') || '', session.csrf)) {
    throw new HttpError(403, 'تعذّر التحقق من الطلب. أعد تحميل الصفحة وحاول مرة أخرى.');
  }
  return session;
}

// ---- brute-force protection ----
export const clientIp = (request) => request.headers.get('CF-Connecting-IP') || 'unknown';

export async function assertNotLockedOut(env, ip) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND attempted_at > ?').bind(ip, now() - FAIL_WINDOW_SECONDS).first();
  if (row && row.n >= MAX_FAILED_LOGINS) {
    throw new HttpError(429, 'محاولات كثيرة. انتظر بضع دقائق ثم حاول مرة أخرى.', {}, { 'Retry-After': String(FAIL_WINDOW_SECONDS) });
  }
}
export async function recordFailedLogin(env, ip) {
  const t = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_attempts WHERE attempted_at < ?').bind(t - 24 * 3600),
    env.DB.prepare('INSERT INTO login_attempts (ip, attempted_at) VALUES (?, ?)').bind(ip, t),
  ]);
}
export async function clearFailedLogins(env, ip) {
  await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
}
