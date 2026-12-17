// GET  /api/categories  -> public list, each category with the ids of its books
// POST /api/categories  -> add a category (administrator only)   body: { "name": "..." }
import { json, handle, HttpError, methodNotAllowed, requireDb, assertSameOrigin, readJson, oneLine, nextId, isConstraintError } from '../_lib/util.js';
import { requireAdmin } from '../_lib/auth.js';

function parseNotes(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v.map(String) : [];
  } catch (_) {
    return [];
  }
}

async function listCategories(env) {
  const db = requireDb(env);
  const [cats, links] = await db.batch([
    db.prepare('SELECT id, name, notes FROM categories ORDER BY sort_order, rowid'),
    db.prepare('SELECT category_id, book_id, suggestions_count, notes, description FROM book_categories ORDER BY category_id, position'),
  ]);
  const byCategory = new Map();
  for (const l of links.results) {
    if (!byCategory.has(l.category_id)) byCategory.set(l.category_id, []);
    byCategory.get(l.category_id).push(l);
  }
  const categories = cats.results.map((c) => {
    const rows = byCategory.get(c.id) || [];
    const out = { id: c.id, name: c.name, notes: parseNotes(c.notes), bookIds: rows.map((r) => r.book_id) };
    // Values that apply to this category only (for example a different note for the same book).
    const overrides = {};
    for (const r of rows) {
      const o = {};
      if (r.suggestions_count !== null) o.suggestionsCount = r.suggestions_count;
      if (r.notes !== null) o.notes = r.notes;
      if (r.description !== null) o.description = r.description;
      if (Object.keys(o).length) overrides[r.book_id] = o;
    }
    if (Object.keys(overrides).length) out.bookOverrides = overrides;
    return out;
  });
  return json({ categories });
}

async function createCategory(request, env) {
  assertSameOrigin(request);
  const db = requireDb(env);
  await requireAdmin(request, env);
  const body = await readJson(request, 5000);

  const name = oneLine(body && body.name);
  if (!name) throw new HttpError(422, 'اسم القسم مطلوب', { fields: { name: 'اسم القسم مطلوب' } });
  if (name.length > 100) throw new HttpError(422, 'اسم القسم طويل جدًا', { fields: { name: 'الحد الأقصى 100 حرف' } });

  const existing = await db.prepare('SELECT id FROM categories WHERE name = ?').bind(name).first();
  if (existing) throw new HttpError(409, 'يوجد قسم بهذا الاسم مسبقًا', { fields: { name: 'يوجد قسم بهذا الاسم مسبقًا' } });

  for (let attempt = 0; attempt < 3; attempt++) {
    const id = await nextId(db, 'categories', 'category');
    try {
      await db
        .prepare("INSERT INTO categories (id, name, notes, sort_order) VALUES (?, ?, '[]', (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories))")
        .bind(id, name)
        .run();
      return json({ category: { id, name, notes: [], bookIds: [] } }, 201);
    } catch (e) {
      if (!isConstraintError(e)) throw e;
      if (/categories\.name/i.test(e.message)) throw new HttpError(409, 'يوجد قسم بهذا الاسم مسبقًا', { fields: { name: 'يوجد قسم بهذا الاسم مسبقًا' } });
      // otherwise the id was taken at the same moment: try the next one
    }
  }
  throw new HttpError(500, 'تعذّر إنشاء القسم، حاول مرة أخرى');
}

export const onRequest = handle(async ({ request, env }) => {
  switch (request.method) {
    case 'GET':
    case 'HEAD':
      return listCategories(env);
    case 'POST':
      return createCategory(request, env);
    default:
      throw methodNotAllowed(['GET', 'HEAD', 'POST']);
  }
});
