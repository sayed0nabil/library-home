// Shared helpers for every API endpoint.
// This file is NOT an endpoint (it exports no onRequest function), so Cloudflare ignores it as a route.

export class HttpError extends Error {
  constructor(status, message, extra = {}, headers = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
    this.headers = headers;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });
}

// Wraps an endpoint so that every error becomes a clean JSON answer (never a stack trace).
export function handle(fn) {
  return async (context) => {
    try {
      return await fn(context);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status, e.headers);
      console.error('API error:', e && e.message ? e.message : e);
      const msg = String((e && e.message) || '');
      if (/no such table/i.test(msg)) {
        return json({ error: 'جداول قاعدة البيانات غير موجودة بعد. شغّل ملف schema.sql ثم seed.sql من لوحة Cloudflare.' }, 500);
      }
      if (/roadmap_text/i.test(msg) && /no such column|no column named/i.test(msg)) {
        return json({ error: 'عمود خريطة القراءة النصية غير موجود بعد. شغّل ملف الترحيل 001-add-roadmap-text.sql من لوحة Cloudflare (D1 → Console) ثم أعد المحاولة.' }, 500);
      }
      return json({ error: 'حدث خطأ غير متوقع في الخادم' }, 500);
    }
  };
}

export function methodNotAllowed(allowed) {
  return new HttpError(405, 'الطريقة غير مسموحة', {}, { Allow: allowed.join(', ') });
}

export function requireDb(env) {
  if (!env || !env.DB) {
    throw new HttpError(500, 'قاعدة البيانات غير مربوطة بالمشروع. أضف D1 binding باسم DB في إعدادات Cloudflare Pages ثم أعد النشر.');
  }
  return env.DB;
}

// Rejects requests that come from another website (basic CSRF defence, on top of the CSRF token).
export function assertSameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) throw new HttpError(403, 'طلب غير مسموح به');
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'طلب غير مسموح به');
}

export async function readJson(request, maxBytes = 100000) {
  const type = (request.headers.get('Content-Type') || '').toLowerCase();
  if (!type.includes('application/json')) throw new HttpError(415, 'نوع المحتوى غير مدعوم');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'حجم الطلب كبير جدًا');
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new HttpError(400, 'صيغة الطلب غير صحيحة');
  }
}

// ---- input cleaning ----
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
export const oneLine = (v) => (typeof v === 'string' ? v.replace(CONTROL, '').replace(/\s+/g, ' ').trim() : '');
export const multiLine = (v) =>
  typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(/[ \t]+\n/g, '\n').trim() : '';

export function isConstraintError(e) {
  return /constraint|UNIQUE/i.test(String((e && e.message) || ''));
}

// Next readable id such as "book-149" / "category-36".
export async function nextId(db, table, prefix) {
  const row = await db
    .prepare(`SELECT COALESCE(MAX(CAST(SUBSTR(id, ?) AS INTEGER)), 0) AS n FROM ${table} WHERE id GLOB ?`)
    .bind(prefix.length + 2, prefix + '-[0-9]*')
    .first();
  return `${prefix}-${(row ? row.n : 0) + 1}`;
}
