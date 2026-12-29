import type { AppEnv } from '../types';

import { Hono } from 'hono';
import { z } from 'zod';

import {
  clearSessionCookies,
  createApiToken,
  createSession,
  formatSessionLocation,
  getAdminPassword,
  isSecureRequest,
  limitAuthAttempts,
  listApiTokens,
  listSessions,
  renameApiToken,
  revokeApiToken,
  revokeOtherSessions,
  revokeSession,
  rotateApiToken,
  sessionCookie,
  timingSafeEqual,
} from '../auth';
import { jsonError } from '../errors';
import { parseJson } from '../http';

const loginSchema = z.object({
  password: z.string().min(1).max(256),
  persistent: z.boolean().optional(),
});

const tokenNameSchema = z.object({
  name: z.string().trim().min(1, '令牌名称不能为空').max(60, '令牌名称最多 60 个字符'),
});

const authRoutes = new Hono<AppEnv>();

authRoutes.post('/login', async (c) => {
  const limited = await limitAuthAttempts(c);
  if (limited) return limited;
  const adminPassword = getAdminPassword(c.env);
  if (!adminPassword) {
    console.error({ event: 'auth-misconfigured', requestId: c.get('requestId') });
    return jsonError(c, 500, 'internal_error', 'Authentication is not configured');
  }
  const body = await parseJson(c);
  if (!body.ok) {
    return body.response;
  }

  const input = loginSchema.parse(body.body);
  if (!(await timingSafeEqual(input.password, adminPassword))) {
    return jsonError(c, 401, 'unauthorized', 'Invalid password');
  }

  const persistent = input.persistent === true;
  const session = await createSession(c.env, {
    userAgent: c.req.header('User-Agent'),
    ip: c.req.header('CF-Connecting-IP') ?? 'local',
    location: formatSessionLocation((c.req.raw as Request & { cf?: unknown }).cf),
    persistent,
  });
  c.header('Set-Cookie', sessionCookie(session.token, isSecureRequest(c.req.url), persistent));
  return c.json({ ok: true });
});

authRoutes.post('/logout', async (c) => {
  await revokeSession(c.env, c.get('sessionId'));
  for (const cookie of clearSessionCookies(isSecureRequest(c.req.url))) {
    c.header('Set-Cookie', cookie, { append: true });
  }
  c.header('Clear-Site-Data', '"cookies"');
  return c.json({ ok: true });
});

authRoutes.get('/me', (c) => c.json({ ok: true }));

authRoutes.get('/sessions', async (c) => c.json(await listSessions(c.env, c.get('sessionId'))));

authRoutes.delete('/sessions', async (c) => {
  await revokeOtherSessions(c.env, c.get('sessionId'));
  return c.body(null, 204);
});

authRoutes.delete('/sessions/:id', async (c) => {
  const id = c.req.param('id');
  await revokeSession(c.env, id);
  if (id === c.get('sessionId')) {
    for (const cookie of clearSessionCookies(isSecureRequest(c.req.url))) {
      c.header('Set-Cookie', cookie, { append: true });
    }
    c.header('Clear-Site-Data', '"cookies"');
  }
  return c.body(null, 204);
});

authRoutes.get('/tokens', async (c) => c.json(await listApiTokens(c.env)));

authRoutes.post('/tokens', async (c) => {
  const body = await parseJson(c);
  if (!body.ok) {
    return body.response;
  }
  const input = tokenNameSchema.parse(body.body);
  const created = await createApiToken(c.env, input.name);
  return c.json(created, 201);
});

authRoutes.put('/tokens/:id', async (c) => {
  const body = await parseJson(c);
  if (!body.ok) {
    return body.response;
  }
  const input = tokenNameSchema.parse(body.body);
  const updated = await renameApiToken(c.env, c.req.param('id'), input.name);
  if (!updated) {
    return jsonError(c, 404, 'not_found', 'Token not found');
  }
  return c.json(updated);
});

authRoutes.post('/tokens/:id/rotate', async (c) => {
  const rotated = await rotateApiToken(c.env, c.req.param('id'));
  if (!rotated) {
    return jsonError(c, 404, 'not_found', 'Token not found');
  }
  return c.json(rotated);
});

authRoutes.delete('/tokens/:id', async (c) => {
  const deleted = await revokeApiToken(c.env, c.req.param('id'));
  if (!deleted) {
    return jsonError(c, 404, 'not_found', 'Token not found');
  }
  return c.body(null, 204);
});

export default authRoutes;
