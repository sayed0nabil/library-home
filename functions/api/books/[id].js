// PUT /api/books/:id  -> edit a book (administrator only), including replacing / removing its roadmap image
//   Same body formats as POST /api/books. Extra fields:
//     roadmapFile    = new image (replaces the current one)
//     removeRoadmap  = "1" (multipart) or true (JSON) -> removes the current image
//     (neither)      = the current roadmap image is kept as it is
import { json, handle, HttpError, methodNotAllowed, requireDb, assertSameOrigin, isConstraintError } from '../../_lib/util.js';
import { requireAdmin } from '../../_lib/auth.js';
import { readImage, putImage, discardUpload, deleteOwnedImage } from '../../_lib/roadmaps.js';
import { readBookInput, validateBook, assertCategoriesExist, duplicateError } from '../../_lib/books.js';

async function updateBook(request, env, id) {
  assertSameOrigin(request);
  const db = requireDb(env);
  await requireAdmin(request, env);
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new HttpError(404, 'الكتاب غير موجود');

  const current = await db.prepare('SELECT id, roadmap_image, roadmap_text FROM books WHERE id = ?').bind(id).first();
  if (!current) throw new HttpError(404, 'الكتاب غير موجود');

  const input = await readBookInput(request, env);
  const image = input.file ? await readImage(env, input.file) : null;
  const book = validateBook(input.fields);
  await assertCategoriesExist(db, book.categoryIds);

  const duplicate = await db.prepare('SELECT id FROM books WHERE name = ? AND author = ? AND id <> ?').bind(book.name, book.author, id).first();
  if (duplicate) throw duplicateError();

  // The new image is written to R2 only after every check passed.
  let uploaded = null;
  if (image) uploaded = await putImage(env, image);
  const roadmapText = book.roadmapText === undefined ? current.roadmap_text : book.roadmapText; // not sent = keep, '' = clear
  let roadmapImage = current.roadmap_image; // default: keep the current image
  if (uploaded) roadmapImage = uploaded.url;
  else if (input.removeRoadmap) roadmapImage = '';
  else if (book.roadmapImage !== undefined) roadmapImage = book.roadmapImage;

  let saved = false;
  try {
    const keep = book.categoryIds;
    const marks = keep.map(() => '?').join(',');
    // One atomic batch: the book fields and its category links change together, or not at all.
    await db.batch([
      db
        .prepare('UPDATE books SET name = ?, author = ?, suggestions_count = ?, description = ?, roadmap_image = ?, roadmap_text = ?, notes = ? WHERE id = ?')
        .bind(book.name, book.author, book.suggestionsCount, book.description, roadmapImage, roadmapText, book.notes, id),
      db.prepare(`DELETE FROM book_categories WHERE book_id = ? AND category_id NOT IN (${marks})`).bind(id, ...keep),
      ...keep.map((cid) =>
        db
          .prepare('INSERT OR IGNORE INTO book_categories (book_id, category_id, position) VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM book_categories WHERE category_id = ?))')
          .bind(id, cid, cid),
      ),
    ]);
    saved = true;
  } catch (e) {
    if (isConstraintError(e) && /books\.name|books\.author|ux_books_name_author/i.test(e.message)) throw duplicateError();
    throw e;
  } finally {
    // The book was NOT changed: remove the image that was just uploaded. The old image stays untouched.
    if (!saved) await discardUpload(env, uploaded);
  }

  // The database now points to the new image, so the old one can be removed (only if it is ours and unused).
  const warnings = [];
  if (current.roadmap_image && current.roadmap_image !== roadmapImage) {
    const result = await deleteOwnedImage(env, db, current.roadmap_image);
    if (result.reason === 'delete-failed') warnings.push('تم حفظ الكتاب، لكن تعذّر حذف الصورة القديمة من التخزين.');
  }
  const row = await db.prepare('SELECT id, name, author, suggestions_count, description, roadmap_image, roadmap_text, notes FROM books WHERE id = ?').bind(id).first();
  return json({
    book: { id: row.id, name: row.name, author: row.author, suggestionsCount: row.suggestions_count, description: row.description, roadmapImage: row.roadmap_image, roadmapText: row.roadmap_text, notes: row.notes, categoryIds: book.categoryIds },
    warnings,
  });
}
export const onRequest = handle(async ({ request, env, params }) => {
  if (request.method === 'PUT') return updateBook(request, env, String(params.id));
  throw methodNotAllowed(['PUT']);
});
