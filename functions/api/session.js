// GET /api/session  ->  { authenticated: false }  or  { authenticated: true, csrfToken, expiresAt }
import { json, handle, methodNotAllowed } from '../_lib/util.js';
import { getSession } from '../_lib/auth.js';
import { maxUploadMb } from '../_lib/roadmaps.js';

export const onRequest = handle(async ({ request, env }) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') throw methodNotAllowed(['GET', 'HEAD']);
  const session = await getSession(request, env);
  if (!session) return json({ authenticated: false });
  return json({ authenticated: true, csrfToken: session.csrf, expiresAt: session.expiresAt, limits: { maxUploadMb: maxUploadMb(env) } });
});
