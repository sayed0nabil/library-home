// GET  /api/books  -> public list of all books
// POST /api/books  -> add a book (administrator only)
//   JSON body (old way) : { name, author, suggestionsCount, description, roadmapImage, notes, categoryIds: [...] }
//   multipart/form-data : the same fields + an image file in "roadmapFile"  (the admin panel uses this)
import { json, handle, HttpError, methodNotAllowed, requireDb, assertSameOrigin, nextId, isConstraintError } from '../_lib/util.js';
import { requireAdmin } from '../_lib/auth.js';
import { readImage, putImage, discardUpload } from '../_lib/roadmaps.js';
import { toBook, readBookInput, validateBook, assertCategoriesExist, duplicateError } from '../_lib/books.js';

async function listBooks(env) {
  const db = requireDb(env);
  const { results } = await db
    .prepare('SELECT id, name, author, suggestions_count, description, roadmap_image, notes FROM books ORDER BY rowid')
    .all();
  return json({ books: results.map(toBook) });
}

async function createBook(request, env) {
  assertSameOrigin(request);
  const db = requireDb(env);
  await requireAdmin(request, env); // nothing below runs for anyone who is not the logged-in administrator

  const input = await readBookInput(request, env);
  const image = input.file ? await readImage(env, input.file) : null; // size / type / real content
  const book = validateBook(input.fields);
  await assertCategoriesExist(db, book.categoryIds);

  const duplicate = await db.prepare('SELECT id FROM books WHERE name = ? AND author = ?').bind(book.name, book.author).first();
  if (duplicate) throw duplicateError();

  // Everything has been checked. Only now is the image written to R2.
  let uploaded = null;
  if (image) uploaded = await putImage(env, image);
  const roadmapImage = uploaded ? uploaded.url : book.roadmapImage || '';

  let saved = false;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const id = await nextId(db, 'books', 'book');
      // One atomic batch: either the book and ALL its category links are saved, or nothing is.
      const statements = [
        db
          .prepare('INSERT INTO books (id, name, author, suggestions_count, description, roadmap_image, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(id, book.name, book.author, book.suggestionsCount, book.description, roadmapImage, book.notes),
        ...book.categoryIds.map((cid) =>
          db
            .prepare('INSERT INTO book_categories (book_id, category_id, position) VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM book_categories WHERE category_id = ?))')
            .bind(id, cid, cid),
        ),
      ];
      try {
        await db.batch(statements);
        saved = true;
        return json({ book: { id, name: book.name, author: book.author, suggestionsCount: book.suggestionsCount, description: book.description, roadmapImage, notes: book.notes, categoryIds: book.categoryIds } }, 201);
      } catch (e) {
        if (!isConstraintError(e)) throw e;
        if (/books\.name|books\.author|ux_books_name_author/i.test(e.message)) throw duplicateError();
        // otherwise the id was taken at the same moment: try the next one
      }
    }
    throw new HttpError(500, 'تعذّر حفظ الكتاب، حاول مرة أخرى');
  } finally {
    // The book was NOT saved: do not leave an unused image behind in R2.
    if (!saved) await discardUpload(env, uploaded);
  }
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
