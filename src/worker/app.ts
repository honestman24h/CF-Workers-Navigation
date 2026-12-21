import type { Context } from 'hono';

import type { AppEnv } from './types';

import { Hono } from 'hono';
import { ZodError } from 'zod';

import { API_V1_PREFIX } from '../shared/api/endpoints';
import {
  CATEGORY_DEPTH_CONSTRAINT,
  CATEGORY_DEPTH_MESSAGE,
  COMMON_CATEGORY_DELETE_MESSAGE,
  COMMON_CATEGORY_NO_CHILDREN_CONSTRAINT,
  COMMON_CATEGORY_NO_CHILDREN_MESSAGE,
  COMMON_CATEGORY_PARENT_MESSAGE,
  SYSTEM_CATEGORY_DELETE_CONSTRAINT,
  SYSTEM_CATEGORY_PARENT_CONSTRAINT,
} from '../shared/category-rules';
import { authContext, requireAuth } from './auth';
import { getDb } from './db';
import { jsonError, zodErrorMessage } from './errors';
import { createIconProxySigner } from './icon-proxy';
import { safeFailure } from './observability';
import authRoutes from './routes/auth';
import bookmarksRoutes from './routes/bookmarks';
import categoriesRoutes from './routes/categories';
import iconsRoutes from './routes/icons';
import settingsRoutes from './routes/settings';
import snapshotRoutes from './routes/snapshot';
import transferRoutes from './routes/transfer';

const app = new Hono<AppEnv>();

const api = new Hono<AppEnv>();
api.route('/auth', authRoutes);
api.route('/bookmarks', bookmarksRoutes);
api.route('/categories', categoriesRoutes);
api.route('/icons', iconsRoutes);
api.route('/settings', settingsRoutes);
api.route('/snapshot', snapshotRoutes);
api.route('/transfer', transferRoutes);

const EXTENSION_ALLOWED_ROUTES = new Map<string, string>([
  [`${API_V1_PREFIX}/auth/me`, 'GET'],
  [`${API_V1_PREFIX}/bookmarks`, 'POST'],
]);
const EXTENSION_CORS_ALLOW_METHODS = `${[...new Set(EXTENSION_ALLOWED_ROUTES.values()), 'OPTIONS'].join(', ')}`;
const EXTENSION_ORIGIN_PATTERN = /^(?:chrome|moz)-extension:\/\/[a-z0-9._-]+$/i;

function normalizePath(url: string): string {
  return new URL(url).pathname.replace(/\/$/, '');
}

function isExtensionOrigin(origin: string | undefined): origin is string {
  return Boolean(origin && EXTENSION_ORIGIN_PATTERN.test(origin));
}

function isExtensionRouteMethodAllowed(method: string, path: string): boolean {
  return EXTENSION_ALLOWED_ROUTES.get(path) === method;
}

function applyExtensionCorsHeaders(c: Context<AppEnv>): string | undefined {
  const path = normalizePath(c.req.url);
  if (!EXTENSION_ALLOWED_ROUTES.has(path)) return undefined;
  const origin = c.req.header('Origin')?.trim();
  c.header('Vary', 'Origin');
  if (!isExtensionOrigin(origin)) return undefined;
  c.header('Access-Control-Allow-Origin', origin);
  return origin;
}

function matchErrorChain(error: unknown, needle: string): boolean {
  let cause: unknown = error;
  const seen = new Set<unknown>();
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause);
    if (cause.message.includes(needle)) return true;
    cause = cause.cause;
  }
  return false;
}

app.use('*', async (c, next) => {
  const requestId = crypto.randomUUID();
  c.set('requestId', requestId);
  c.header('X-Request-Id', requestId);
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  await next();
});

app.use(`${API_V1_PREFIX}/*`, async (c, next) => {
  const extensionOrigin = applyExtensionCorsHeaders(c);
  if (extensionOrigin && c.req.method.toUpperCase() === 'OPTIONS') {
    c.header('Access-Control-Allow-Methods', EXTENSION_CORS_ALLOW_METHODS);
    c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    c.header('Access-Control-Max-Age', '86400');
    return c.body(null, 204);
  }
  await next();
});
app.use(`${API_V1_PREFIX}/*`, async (c, next) => {
  const path = normalizePath(c.req.url);
  if (!(c.req.method === 'GET' && path === `${API_V1_PREFIX}/icons/proxy`)) {
    c.header('Cache-Control', 'private, no-store');
  }
  await next();
});
app.use(`${API_V1_PREFIX}/*`, authContext);
app.use(`${API_V1_PREFIX}/*`, async (c, next) => {
  const method = c.req.method.toUpperCase();
  const isSafeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  if (!isSafeMethod) {
    c.header('Vary', 'Origin, Sec-Fetch-Site');
    const path = normalizePath(c.req.url);
    const origin = c.req.header('Origin')?.trim();
    const bypassCsrf =
      c.get('hasBearerAuth') &&
      isExtensionOrigin(origin) &&
      isExtensionRouteMethodAllowed(method, path);
    if (!bypassCsrf) {
      const secFetchSite = c.req.header('Sec-Fetch-Site')?.trim().toLowerCase();
      if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
        return jsonError(c, 403, 'forbidden', 'Cross-site request blocked');
      }
      if (origin && origin !== new URL(c.req.url).origin) {
        return jsonError(c, 403, 'forbidden', 'Cross-origin request blocked');
      }
    }
  }
  await next();
});
app.use(`${API_V1_PREFIX}/*`, async (c, next) => {
  c.set('db', getDb(c.env));
  c.set('iconSigner', createIconProxySigner(c.env));
  await next();
});
app.use(`${API_V1_PREFIX}/*`, async (c, next) => {
  const method = c.req.method.toUpperCase();
  const path = normalizePath(c.req.url);
  if (c.get('authMethod') === 'token') {
    if (!isExtensionRouteMethodAllowed(method, path)) {
      return jsonError(c, 403, 'forbidden', 'Extension token is not permitted for this endpoint');
    }
    await next();
    return;
  }
  const publicRead =
    method === 'GET' &&
    ['snapshot', 'icons/proxy'].some((route) => path === `${API_V1_PREFIX}/${route}`);
  if (publicRead) {
    await next();
    return;
  }
  if (path === `${API_V1_PREFIX}/auth/login` || path === `${API_V1_PREFIX}/auth/logout`) {
    if (c.get('hasBearerAuth')) {
      return jsonError(c, 401, 'unauthorized', 'Authentication required');
    }
    await next();
    return;
  }
  return requireAuth(c, next);
});

app.get('/health', (c) => c.json({ ok: true }));
app.route(API_V1_PREFIX, api);

app.notFound((c) => jsonError(c, 404, 'not_found', 'Not found'));

app.onError((error, c) => {
  applyExtensionCorsHeaders(c);

  if (error instanceof ZodError) {
    return jsonError(c, 400, 'validation_error', zodErrorMessage(error));
  }

  if (matchErrorChain(error, CATEGORY_DEPTH_CONSTRAINT)) {
    return jsonError(c, 400, 'validation_error', CATEGORY_DEPTH_MESSAGE);
  }

  if (matchErrorChain(error, SYSTEM_CATEGORY_DELETE_CONSTRAINT)) {
    return jsonError(c, 400, 'validation_error', COMMON_CATEGORY_DELETE_MESSAGE);
  }

  if (matchErrorChain(error, SYSTEM_CATEGORY_PARENT_CONSTRAINT)) {
    return jsonError(c, 400, 'validation_error', COMMON_CATEGORY_PARENT_MESSAGE);
  }

  if (matchErrorChain(error, COMMON_CATEGORY_NO_CHILDREN_CONSTRAINT)) {
    return jsonError(c, 400, 'validation_error', COMMON_CATEGORY_NO_CHILDREN_MESSAGE);
  }

  if (matchErrorChain(error, 'UNIQUE constraint failed')) {
    return jsonError(c, 409, 'conflict', 'Unique constraint failed');
  }

  if (matchErrorChain(error, 'FOREIGN KEY constraint failed')) {
    return jsonError(c, 409, 'conflict', 'Referenced resource no longer exists');
  }

  console.error({
    event: 'request-error',
    requestId: c.get('requestId'),
    failure: safeFailure(error),
  });
  return jsonError(c, 500, 'internal_error', 'Internal server error');
});

export default app;
