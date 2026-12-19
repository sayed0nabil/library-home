// Shared book logic for POST /api/books and PUT /api/books/:id.
import { HttpError, readJson, oneLine, multiLine } from './util.js';
import { assertUploadSize } from './roadmaps.js';

export const toBook = (r) => ({
  id: r.id,
  name: r.name,
  author: r.author,
  suggestionsCount: r.suggestions_count,
  description: r.description,
  roadmapImage: r.roadmap_image,
  roadmapText: r.roadmap_text ?? '',
  notes: r.notes,
});

// A stored image link must be https:// or a path on this same website (/roadmaps/xxxx.png).
export function validImageUrl(v) {
  if (v === '') return true;
  if (v.length > 2000 || /\s/.test(v)) return false;
  if (v.startsWith('/') && !v.startsWith('//')) return true;
  try {
    return new URL(v).protocol === 'https:';
  } catch (_) {
    return false;
  }
}

// Reads the request as JSON (old way) or as multipart/form-data (new way, with an image file).
export async function readBookInput(request, env) {
  const type = (request.headers.get('Content-Type') || '').toLowerCase();
  if (type.includes('multipart/form-data')) {
    assertUploadSize(request, env);
    let form;
    try {
      form = await request.formData();
    } catch (_) {
      throw new HttpError(400, 'صيغة الطلب غير صحيحة');
    }
    const text = (k) => (typeof form.get(k) === 'string' ? form.get(k) : undefined);
    let categoryIds;
    if (text('categoryIds') !== undefined) {
      try {
        categoryIds = JSON.parse(text('categoryIds'));
      } catch (_) {
        categoryIds = [];
      }
    }
    const f = form.get('roadmapFile');
    // A browser sends an empty, unnamed part when no file was chosen: that means "no image".
    // A file that HAS a name but is empty is an error, handled later by readImage().
    const file = f && typeof f === 'object' && typeof f.arrayBuffer === 'function' && (f.size > 0 || f.name) ? f : null;
    return {
      fields: {
        name: text('name'), author: text('author'), suggestionsCount: text('suggestionsCount'),
        description: text('description'), roadmapText: text('roadmapText'), notes: text('notes'), roadmapImage: text('roadmapImage'), categoryIds,
      },
      file,
      removeRoadmap: text('removeRoadmap') === '1',
    };
  }
  const body = await readJson(request, 60000);
  return { fields: body, file: null, removeRoadmap: !!(body && body.removeRoadmap === true) };
}

// The roadmap text is kept exactly as typed (only line endings are unified and the outer blank space is trimmed).
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const exactText = (v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(CONTROL, '').trim() : '');
export const MAX_ROADMAP_TEXT = 20000;

// roadmapImage / roadmapText stay undefined when the client did not send them (so an edit keeps the current values).
export function validateBook(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'صيغة الطلب غير صحيحة');
  const f = {};
  const book = {
    name: oneLine(body.name),
    author: oneLine(body.author),
    description: multiLine(body.description),
    roadmapImage: typeof body.roadmapImage === 'string' ? body.roadmapImage.trim() : undefined,
    roadmapText: typeof body.roadmapText === 'string' ? exactText(body.roadmapText) : undefined,
    notes: oneLine(body.notes),
  };

  if (!book.name) f.name = 'اسم الكتاب مطلوب';
  else if (book.name.length > 200) f.name = 'اسم الكتاب طويل جدًا (الحد الأقصى 200 حرف)';

  if (!book.author) f.author = 'اسم المؤلف مطلوب';
  else if (book.author.length > 200) f.author = 'اسم المؤلف طويل جدًا (الحد الأقصى 200 حرف)';

  let count = body.suggestionsCount;
  if (count === undefined || count === null || count === '') count = 0;
  count = typeof count === 'string' && /^\d+$/.test(count.trim()) ? Number(count) : count;
  if (!Number.isInteger(count) || count < 0 || count > 100000) f.suggestionsCount = 'عدد الترشيحات يجب أن يكون رقمًا صحيحًا من 0 إلى 100000';
  book.suggestionsCount = count;

  if (book.description.length > 10000) f.description = 'النبذة طويلة جدًا (الحد الأقصى 10000 حرف)';
  if (book.roadmapText !== undefined && book.roadmapText.length > MAX_ROADMAP_TEXT) f.roadmapText = 'نص خريطة القراءة طويل جدًا (الحد الأقصى 20000 حرف)';
  if (book.notes.length > 1000) f.notes = 'الملاحظة طويلة جدًا (الحد الأقصى 1000 حرف)';
  if (book.roadmapImage !== undefined && !validImageUrl(book.roadmapImage)) f.roadmapImage = 'رابط الصورة يجب أن يبدأ بـ https://';

  const ids = Array.isArray(body.categoryIds) ? [...new Set(body.categoryIds.filter((x) => typeof x === 'string' && x.length <= 100))] : [];
  if (ids.length === 0) f.categoryIds = 'اختر قسمًا واحدًا على الأقل';
  else if (ids.length > 20) f.categoryIds = 'الحد الأقصى 20 قسمًا';
  book.categoryIds = ids;

  if (Object.keys(f).length) throw new HttpError(422, 'تحقق من الحقول المحددة', { fields: f });
  return book;
}

export async function assertCategoriesExist(db, ids) {
  const marks = ids.map(() => '?').join(',');
  const found = await db.prepare(`SELECT id FROM categories WHERE id IN (${marks})`).bind(...ids).all();
  if (found.results.length !== ids.length) {
    throw new HttpError(422, 'أحد الأقسام المختارة غير موجود', { fields: { categoryIds: 'أحد الأقسام المختارة غير موجود' } });
  }
}

export const duplicateError = () =>
  new HttpError(409, 'هذا الكتاب مسجّل مسبقًا بالاسم والمؤلف نفسيهما', { fields: { name: 'هذا الكتاب مسجّل مسبقًا بالاسم والمؤلف نفسيهما' } });
