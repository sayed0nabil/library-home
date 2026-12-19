// Roadmap images in Cloudflare R2.
//   - R2 binding name : BOOK_COVERS   (add it in Cloudflare Pages -> Settings -> Bindings)
//   - folder in bucket: reading-roadmaps/
//   - optional setting: MAX_UPLOAD_MB (default 5)
//   - optional setting: R2_PUBLIC_BASE_URL (only if you later connect a custom domain to the bucket)
// Nothing here is an endpoint; it is only imported by the API files.
import { HttpError } from './util.js';

export const FOLDER = 'reading-roadmaps/';
// Every file this application creates has exactly this name shape. Anything else is NOT ours and is never deleted.
const NAME_RE = /^[a-f0-9]{32}\.(jpg|png|webp)$/;
const ALLOWED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'];
const CONTENT_TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const DEFAULT_MAX_MB = 5;
const HARD_MAX_MB = 20; // safety ceiling, whatever MAX_UPLOAD_MB says

export const isRoadmapName = (name) => typeof name === 'string' && NAME_RE.test(name);
export const contentTypeForName = (name) => CONTENT_TYPE[name.split('.').pop()] || 'application/octet-stream';

export function maxUploadMb(env) {
  const n = Number(env && env.MAX_UPLOAD_MB);
  return Number.isFinite(n) && n > 0 ? Math.min(n, HARD_MAX_MB) : DEFAULT_MAX_MB;
}
export const maxUploadBytes = (env) => maxUploadMb(env) * 1024 * 1024;

const sizeMessage = (env) => `حجم الصورة يتجاوز الحد المسموح (${maxUploadMb(env).toLocaleString('ar-EG')} ميجابايت)`;
const fieldError = (status, message) => new HttpError(status, message, { fields: { roadmapImage: message } });

export function requireBucket(env) {
  if (!env || !env.BOOK_COVERS) {
    throw new HttpError(500, 'مساحة تخزين الصور (R2) غير مربوطة بالمشروع. أضف R2 binding باسم BOOK_COVERS في إعدادات Cloudflare Pages ثم أعد النشر.');
  }
  return env.BOOK_COVERS;
}

// Rejects a request whose declared size is far above the limit, before its body is read.
export function assertUploadSize(request, env) {
  const len = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(len) && len > maxUploadBytes(env) + 1024 * 1024) throw fieldError(413, sizeMessage(env));
}

// ---- reading and checking the uploaded file ----
const ascii = (u8, from, to) => String.fromCharCode(...u8.slice(from, to));
function sniffType(u8) {
  if (u8.length >= 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return 'jpg';
  if (u8.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => u8[i] === v)) return 'png';
  if (u8.length >= 12 && ascii(u8, 0, 4) === 'RIFF' && ascii(u8, 8, 12) === 'WEBP') return 'webp';
  return null;
}

// Validates size, file extension AND the real content (first bytes) - the browser-reported type is never trusted.
export async function readImage(env, file) {
  if (!file || typeof file.arrayBuffer !== 'function') throw fieldError(422, 'لم يتم اختيار صورة صالحة');
  if (file.size === 0) throw fieldError(422, 'الملف فارغ');
  if (file.size > maxUploadBytes(env)) throw fieldError(422, sizeMessage(env));
  const nameExt = String(file.name || '').split('.').pop().toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(nameExt)) throw fieldError(422, 'نوع الملف غير مدعوم. المسموح: JPG أو PNG أو WEBP');
  const buffer = await file.arrayBuffer();
  const ext = sniffType(new Uint8Array(buffer.slice(0, 12)));
  if (!ext) throw fieldError(422, 'محتوى الملف ليس صورة JPG أو PNG أو WEBP صالحة');
  return { buffer, ext, type: CONTENT_TYPE[ext] };
}

// ---- URLs <-> keys ----
function publicBase(env) {
  const b = String((env && env.R2_PUBLIC_BASE_URL) || '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(b) ? b : '';
}
// The address stored in D1. Same-site path by default; absolute URL if a custom domain is configured.
export function publicUrl(env, key) {
  const base = publicBase(env);
  return base ? `${base}/${key}` : `/roadmaps/${key.slice(FOLDER.length)}`;
}
// Returns the R2 key when (and only when) the URL points to one of OUR files. Otherwise null.
export function ownedKey(env, url) {
  if (typeof url !== 'string') return null;
  let name = null;
  if (url.startsWith('/roadmaps/')) name = url.slice('/roadmaps/'.length);
  else {
    const base = publicBase(env);
    if (base && url.startsWith(`${base}/${FOLDER}`)) name = url.slice(`${base}/${FOLDER}`.length);
  }
  return name !== null && NAME_RE.test(name) ? FOLDER + name : null;
}

// ---- writing / deleting ----
export async function putImage(env, image) {
  const bucket = requireBucket(env);
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const key = `${FOLDER}${id}.${image.ext}`; // unique name, extension comes from the real file content
  try {
    await bucket.put(key, image.buffer, {
      httpMetadata: { contentType: image.type, cacheControl: 'public, max-age=31536000, immutable' },
    });
  } catch (e) {
    console.error('R2 put failed:', e && e.message);
    throw new HttpError(502, 'تعذّر رفع الصورة إلى مساحة التخزين. حاول مرة أخرى.', { fields: { roadmapImage: 'تعذّر رفع الصورة. حاول مرة أخرى.' } });
  }
  return { key, url: publicUrl(env, key) };
}

// Removes an image we just uploaded because saving to the database failed. Never throws.
export async function discardUpload(env, uploaded) {
  if (!uploaded || !env.BOOK_COVERS || !uploaded.key.startsWith(FOLDER) || !NAME_RE.test(uploaded.key.slice(FOLDER.length))) return;
  try {
    await env.BOOK_COVERS.delete(uploaded.key);
  } catch (e) {
    console.error('Could not clean up unused upload', uploaded.key, e && e.message);
  }
}

// Deletes the OLD image of a book after the database was updated. Only our own files, and only if no other book uses it.
export async function deleteOwnedImage(env, db, url) {
  const key = ownedKey(env, url);
  if (!key) return { deleted: false, reason: 'external' };
  if (!env.BOOK_COVERS) return { deleted: false, reason: 'no-bucket' };
  const used = await db.prepare('SELECT COUNT(*) AS n FROM books WHERE roadmap_image = ?').bind(url).first();
  if (used && used.n > 0) return { deleted: false, reason: 'still-used' };
  try {
    await env.BOOK_COVERS.delete(key);
    return { deleted: true };
  } catch (e) {
    console.error('Could not delete old image', key, e && e.message);
    return { deleted: false, reason: 'delete-failed' };
  }
}
