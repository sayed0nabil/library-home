// POST /api/login   body: { "password": "..." }
import { json, handle, HttpError, methodNotAllowed, requireDb, assertSameOrigin, readJson } from '../_lib/util.js';
import {
  assertConfigured, passwordMatches, createSession, csrfFor, sessionCookie,
  clientIp, assertNotLockedOut, recordFailedLogin, clearFailedLogins,
} from '../_lib/auth.js';
import { maxUploadMb } from '../_lib/roadmaps.js';

export const onRequest = handle(async ({ request, env }) => {
  if (request.method !== 'POST') throw methodNotAllowed(['POST']);
  assertSameOrigin(request);
  requireDb(env);
  assertConfigured(env);

  const ip = clientIp(request);
  await assertNotLockedOut(env, ip);

  const body = await readJson(request, 2000);
  const password = body && typeof body.password === 'string' ? body.password : '';

  // The same generic answer is used for every kind of failure.
  if (!password || password.length > 200 || !(await passwordMatches(env, password))) {
    await recordFailedLogin(env, ip);
    throw new HttpError(401, 'كلمة المرور غير صحيحة');
  }

  await clearFailedLogins(env, ip);
  const { token, expiresAt } = await createSession(env);
  return json(
    { authenticated: true, csrfToken: await csrfFor(env, token), expiresAt, limits: { maxUploadMb: maxUploadMb(env) } },
    200,
    { 'Set-Cookie': sessionCookie(token) },
  );
});
