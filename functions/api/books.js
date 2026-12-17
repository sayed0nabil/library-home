// GET  /api/books  -> public list of all books
// POST /api/books  -> add a book (administrator only)
//   body: { name, author, suggestionsCount, description, roadmapImage, notes, categoryIds: [...] }
import { json, handle, HttpError, methodNotAllowed, requireDb, assertSameOrigin, readJson, oneLine, multiLine, nextId, isConstraintError } from '../_lib/util.js';
import { requireAdmin } from '../_lib/auth.js';

const toBook = (r) => ({
  id: r.id,
  name: r.name,
  author: r.author,
  suggestionsCount: r.suggestions_count,
  description: r.description,
  roadmapImage: r.roadmap_image,
  notes: r.notes,
});

async function listBooks(env) {
  const db = requireDb(env);
  const { results } = await db
    .prepare('SELECT id, name, author, suggestions_count, description, roadmap_image, notes FROM books ORDER BY rowid')
    .all();
  return json({ books: results.map(toBook) });
}

// An image link must be https:// or a path on this same website (/images/a.png).
function validImageUrl(v) {
  if (v === '') return true;
  if (v.length > 2000 || /\s/.test(v)) return false;
  if (v.startsWith('/') && !v.startsWith('//')) return true;
  try {
    return new URL(v).protocol === 'https:';
  } catch (_) {
    return false;
  }
}

function validateBook(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'صيغة الطلب غير صحيحة');
  const f = {};
  const book = {
    name: oneLine(body.name),
    author: oneLine(body.author),
    description: multiLine(body.description),
    roadmapImage: typeof body.roadmapImage === 'string' ? body.roadmapImage.trim() : '',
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
  if (book.notes.length > 1000) f.notes = 'الملاحظة طويلة جدًا (الحد الأقصى 1000 حرف)';
  if (!validImageUrl(book.roadmapImage)) f.roadmapImage = 'رابط الصورة يجب أن يبدأ بـ https://';

  const ids = Array.isArray(body.categoryIds) ? [...new Set(body.categoryIds.filter((x) => typeof x === 'string' && x.length <= 100))] : [];
  if (ids.length === 0) f.categoryIds = 'اختر قسمًا واحدًا على الأقل';
  else if (ids.length > 20) f.categoryIds = 'الحد الأقصى 20 قسمًا';
  book.categoryIds = ids;

  if (Object.keys(f).length) throw new HttpError(422, 'تحقق من الحقول المحددة', { fields: f });
  return book;
}

async function createBook(request, env) {
  assertSameOrigin(request);
  const db = requireDb(env);
  await requireAdmin(request, env);
  const book = validateBook(await readJson(request, 60000));

  // Every chosen category must really exist.
  const marks = book.categoryIds.map(() => '?').join(',');
  const found = await db.prepare(`SELECT id FROM categories WHERE id IN (${marks})`).bind(...book.categoryIds).all();
  if (found.results.length !== book.categoryIds.length) {
    throw new HttpError(422, 'أحد الأقسام المختارة غير موجود', { fields: { categoryIds: 'أحد الأقسام المختارة غير موجود' } });
  }

  const duplicate = await db.prepare('SELECT id FROM books WHERE name = ? AND author = ?').bind(book.name, book.author).first();
  if (duplicate) {
    throw new HttpError(409, 'هذا الكتاب مسجّل مسبقًا بالاسم والمؤلف نفسيهما', { fields: { name: 'هذا الكتاب مسجّل مسبقًا بالاسم والمؤلف نفسيهما' } });
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const id = await nextId(db, 'books', 'book');
    // One atomic batch: either the book and ALL its category links are saved, or nothing is.
    const statements = [
      db
        .prepare('INSERT INTO books (id, name, author, suggestions_count, description, roadmap_image, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(id, book.name, book.author, book.suggestionsCount, book.description, book.roadmapImage, book.notes),
      ...book.categoryIds.map((cid) =>
        db
          .prepare('INSERT INTO book_categories (book_id, category_id, position) VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM book_categories WHERE category_id = ?))')
          .bind(id, cid, cid),
      ),
    ];
    try {
      await db.batch(statements);
      return json({ book: { id, name: book.name, author: book.author, suggestionsCount: book.suggestionsCount, description: book.description, roadmapImage: book.roadmapImage, notes: book.notes, categoryIds: book.categoryIds } }, 201);
    } catch (e) {
      if (!isConstraintError(e)) throw e;
      if (/books\.name|books\.author|ux_books_name_author/i.test(e.message)) {
        throw new HttpError(409, 'هذا الكتاب مسجّل مسبقًا بالاسم والمؤلف نفسيهما', { fields: { name: 'هذا الكتاب مسجّل مسبقًا بالاسم والمؤلف نفسيهما' } });
      }
      // otherwise the id was taken at the same moment: try the next one
    }
  }
  throw new HttpError(500, 'تعذّر حفظ الكتاب، حاول مرة أخرى');
}

export const onRequest = handle(async ({ request, env }) => {
  switch (request.method) {
    case 'GET':
    case 'HEAD':
      return listBooks(env);
    case 'POST':
      return createBook(request, env);
    default:
      throw methodNotAllowed(['GET', 'HEAD', 'POST']);
  }
});
