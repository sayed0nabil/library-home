// POST /api/logout  ->  deletes the session on the server and clears the cookie
import { json, handle, methodNotAllowed, requireDb, assertSameOrigin } from '../_lib/util.js';
import { getSession, destroySession, requireAdmin, clearedCookie } from '../_lib/auth.js';

export const onRequest = handle(async ({ request, env }) => {
  if (request.method !== 'POST') throw methodNotAllowed(['POST']);
  assertSameOrigin(request);
  requireDb(env);
  // With a valid session we also require the CSRF token; without one we simply clear the cookie.
  if (await getSession(request, env)) {
    const session = await requireAdmin(request, env);
    await destroySession(env, session);
  }
  return json({ authenticated: false }, 200, { 'Set-Cookie': clearedCookie() });
});
