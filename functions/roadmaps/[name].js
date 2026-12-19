// GET /roadmaps/<32 hex characters>.<jpg|png|webp>
// Public image address. The file is read from the R2 bucket (binding BOOK_COVERS), folder reading-roadmaps/.
// Only names created by this application are accepted, so nobody can ask for any other object in the bucket.
import { handle, HttpError, methodNotAllowed } from '../_lib/util.js';
import { FOLDER, isRoadmapName, contentTypeForName } from '../_lib/roadmaps.js';

export const onRequest = handle(async ({ request, env, params }) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') throw methodNotAllowed(['GET', 'HEAD']);
  const name = String(params.name || '');
  if (!isRoadmapName(name) || !env.BOOK_COVERS) throw new HttpError(404, 'الصورة غير موجودة');

  const object = await env.BOOK_COVERS.get(FOLDER + name);
  if (!object) throw new HttpError(404, 'الصورة غير موجودة');

  const headers = {
    'Content-Type': contentTypeForName(name), // decided by the file name we generated, not by stored metadata
    // The name is unique and never reused, so browsers may keep the image for a year.
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: object.httpEtag,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
  if (request.headers.get('If-None-Match') === object.httpEtag) return new Response(null, { status: 304, headers });
  headers['Content-Length'] = String(object.size);
  return new Response(request.method === 'HEAD' ? null : object.body, { headers });
});
