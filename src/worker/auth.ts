import type { Context } from 'hono';

import type {
  ApiToken,
  AuthSession,
  CreateApiTokenResponse,
  RotateApiTokenResponse,
} from '../shared/api/types';

import type { AppEnv } from './types';

import { and, desc, eq, gt, lt, ne } from 'drizzle-orm';
import { createMiddleware } from 'hono/factory';
import { sign, verify } from 'hono/jwt';

import { getDb } from './db';
import { jsonError } from './errors';
import { apiTokens, authSessions } from './schema';

export const HOST_SESSION_COOKIE = '__Host-nav_session';
export const LEGACY_SESSION_COOKIE = 'nav_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const TEMP_SESSION_TTL_SECONDS = 60 * 60 * 24;
const SESSION_TOUCH_INTERVAL_SECONDS = 5 * 60;
const API_TOKEN_PREFIX = 'hmn_';
const API_TOKEN_TOUCH_INTERVAL_SECONDS = 5 * 60;
const AUTH_LOCKOUT_TTL_SECONDS = 60;

export type SessionSecretSource = Pick<AppEnv['Bindings'], 'ADMIN_PASSWORD' | 'SESSION_SECRET'>;

export function getAdminPassword(
  env: Pick<AppEnv['Bindings'], 'ADMIN_PASSWORD'>,
): string | undefined {
  return typeof env.ADMIN_PASSWORD === 'string' && env.ADMIN_PASSWORD.length > 0
    ? env.ADMIN_PASSWORD
    : undefined;
}

export async function timingSafeEqual(left: string, right: string) {
  if (!left || !right) return false;
  const encoder = new TextEncoder();
  const [leftHash, rightHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(left)),
    crypto.subtle.digest('SHA-256', encoder.encode(right)),
  ]);
  const leftBytes = new Uint8Array(leftHash);
  const rightBytes = new Uint8Array(rightHash);
  let diff = 0;

  for (let index = 0; index < leftBytes.length; index += 1) {
    diff |= leftBytes[index] ^ rightBytes[index];
  }

  return diff === 0;
}

export function sessionSecret(env: SessionSecretSource): string | undefined {
  if (typeof env.SESSION_SECRET === 'string' && env.SESSION_SECRET.length > 0) {
    return env.SESSION_SECRET;
  }
  return getAdminPassword(env);
}

function cookieValue(header: string | undefined, name: string) {
  if (!header) {
    return undefined;
  }

  for (const part of header.split(';')) {
    const [rawName, ...rest] = part.trim().split('=');
    if (rawName === name) {
      return rest.join('=');
    }
  }

  return undefined;
}

function toBase64Url(bytes: ArrayBuffer | Uint8Array) {
  const buffer = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (const byte of buffer) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

async function getHmacKey(secret: string): Promise<CryptoKey> {
  let cached = hmacKeyCache.get(secret);
  if (!cached) {
    if (hmacKeyCache.size >= 8) hmacKeyCache.clear();
    cached = crypto.subtle
      .importKey(
        'raw',
        new TextEncoder().encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      )
      .catch((error) => {
        hmacKeyCache.delete(secret);
        throw error;
      });
    hmacKeyCache.set(secret, cached);
  }
  return cached;
}

async function hmacSign(secret: string, payload: string, byteLength?: number) {
  const key = await getHmacKey(secret);
  const raw = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  const slice = byteLength ? new Uint8Array(raw, 0, byteLength) : new Uint8Array(raw);
  return toBase64Url(slice);
}

/** 按用途域隔离的 HMAC-SHA256 签名，供图标代理等内部端点复用会话密钥缓存。 */
export async function hmacSignWithPurpose(
  env: SessionSecretSource,
  purpose: string,
  payload: string,
  byteLength?: number,
): Promise<string | null> {
  const secret = sessionSecret(env);
  if (!secret) return null;
  return hmacSign(`${purpose}:${secret}`, payload, byteLength);
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function scheduleBackground(c: Context<AppEnv>, task: Promise<unknown>) {
  const safeTask = task.catch(() => {});
  try {
    c.executionCtx.waitUntil(safeTask);
  } catch {
    await safeTask;
  }
}

export function formatSessionLocation(cf: unknown): string | null {
  if (!cf || typeof cf !== 'object') return null;
  const record = cf as Record<string, unknown>;
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const key of ['country', 'region', 'city'] as const) {
    const raw = record[key];
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const upper = trimmed.toUpperCase();
    if (key === 'country' && upper === 'XX') continue;
    const normalized = trimmed.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    parts.push(trimmed);
  }
  if (parts.length === 0) return null;
  return parts.join(' · ').slice(0, 256);
}

export async function createSession(
  env: AppEnv['Bindings'],
  options: { userAgent?: string; ip?: string; location?: string | null; persistent?: boolean },
) {
  const secret = sessionSecret(env);
  if (!secret) throw new Error('Missing session secret configuration');
  const now = Math.floor(Date.now() / 1000);
  const persistent = options.persistent === true;
  const expiresAt = now + (persistent ? SESSION_TTL_SECONDS : TEMP_SESSION_TTL_SECONDS);
  const id = crypto.randomUUID();
  const token = await sign({ sub: id, jti: id, exp: expiresAt, iat: now }, secret, 'HS256');
  const db = getDb(env);
  await db.batch([
    db.delete(authSessions).where(lt(authSessions.expiresAt, now)),
    db.insert(authSessions).values({
      id,
      tokenHash: await sha256Hex(token),
      userAgent: options.userAgent?.slice(0, 512) ?? null,
      ip: options.ip?.trim().slice(0, 128) || 'local',
      location: options.location?.trim().slice(0, 256) || null,
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      persistent,
    }),
  ]);
  return { token, id };
}

async function touchSessionLastSeen(env: AppEnv['Bindings'], id: string, now: number) {
  await getDb(env)
    .update(authSessions)
    .set({ lastSeenAt: now })
    .where(and(eq(authSessions.id, id), lt(authSessions.lastSeenAt, now)));
}

async function verifySessionToken(
  env: AppEnv['Bindings'],
  token: string,
): Promise<{ id: string; persistent: boolean; lastSeenAt: number } | null> {
  if (!getAdminPassword(env)) return null;
  const secret = sessionSecret(env);
  if (!secret) return null;
  let payload;
  try {
    payload = await verify(token, secret, 'HS256');
  } catch {
    return null;
  }
  const id = typeof payload.sub === 'string' ? payload.sub : '';
  const expiresAt = typeof payload.exp === 'number' ? payload.exp : 0;
  const now = Math.floor(Date.now() / 1000);
  if (!id || payload.jti !== id || expiresAt <= now) return null;
  const rows = await getDb(env)
    .select({
      id: authSessions.id,
      tokenHash: authSessions.tokenHash,
      lastSeenAt: authSessions.lastSeenAt,
      expiresAt: authSessions.expiresAt,
      persistent: authSessions.persistent,
    })
    .from(authSessions)
    .where(and(eq(authSessions.id, id), gt(authSessions.expiresAt, now)))
    .limit(1);
  const row = rows[0];
  if (!row || row.expiresAt !== expiresAt || row.tokenHash !== (await sha256Hex(token)))
    return null;
  return { id, persistent: row.persistent, lastSeenAt: row.lastSeenAt };
}

export function sessionCookie(token: string, secure: boolean, persistent = false) {
  const cookieName = secure ? HOST_SESSION_COOKIE : LEGACY_SESSION_COOKIE;
  const parts = [`${cookieName}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (persistent) {
    parts.push(`Max-Age=${SESSION_TTL_SECONDS}`);
  }
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export async function revokeSession(env: AppEnv['Bindings'], id: string | undefined) {
  if (!id) return;
  await getDb(env).delete(authSessions).where(eq(authSessions.id, id));
}

export async function revokeOtherSessions(env: AppEnv['Bindings'], currentId: string | undefined) {
  if (!currentId) return;
  await getDb(env).delete(authSessions).where(ne(authSessions.id, currentId));
}

export async function listSessions(
  env: AppEnv['Bindings'],
  currentId: string | undefined,
): Promise<AuthSession[]> {
  const now = Math.floor(Date.now() / 1000);
  const rows = await getDb(env)
    .select({
      id: authSessions.id,
      userAgent: authSessions.userAgent,
      ip: authSessions.ip,
      location: authSessions.location,
      createdAt: authSessions.createdAt,
      lastSeenAt: authSessions.lastSeenAt,
      expiresAt: authSessions.expiresAt,
      persistent: authSessions.persistent,
    })
    .from(authSessions)
    .where(gt(authSessions.expiresAt, now))
    .orderBy(desc(authSessions.lastSeenAt), desc(authSessions.createdAt));
  return rows.map((row) => ({
    ...row,
    userAgent: row.userAgent ?? '',
    ip: row.ip ?? 'local',
    location: row.location ?? '',
    current: row.id === currentId,
  }));
}

async function generateApiTokenSecret(): Promise<{
  token: string;
  tokenPrefix: string;
  tokenHash: string;
}> {
  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const token = `${API_TOKEN_PREFIX}${toBase64Url(randomBytes)}`;
  const tokenPrefix = `${token.slice(0, 12)}...`;
  const tokenHash = await sha256Hex(token);
  return { token, tokenPrefix, tokenHash };
}

export async function createApiToken(
  env: AppEnv['Bindings'],
  name: string,
): Promise<CreateApiTokenResponse> {
  const now = Math.floor(Date.now() / 1000);
  const id = crypto.randomUUID();
  const { token, tokenPrefix, tokenHash } = await generateApiTokenSecret();
  await getDb(env).insert(apiTokens).values({
    id,
    name,
    tokenPrefix,
    tokenHash,
    createdAt: now,
    lastUsedAt: 0,
  });
  return {
    token,
    item: {
      id,
      name,
      tokenPrefix,
      createdAt: now,
      lastUsedAt: 0,
    },
  };
}

const API_TOKEN_PUBLIC_COLUMNS = {
  id: apiTokens.id,
  name: apiTokens.name,
  tokenPrefix: apiTokens.tokenPrefix,
  createdAt: apiTokens.createdAt,
  lastUsedAt: apiTokens.lastUsedAt,
};

export async function renameApiToken(
  env: AppEnv['Bindings'],
  id: string,
  name: string,
): Promise<ApiToken | null> {
  const updated = await getDb(env)
    .update(apiTokens)
    .set({ name })
    .where(eq(apiTokens.id, id))
    .returning(API_TOKEN_PUBLIC_COLUMNS);
  return updated[0] ?? null;
}

export async function rotateApiToken(
  env: AppEnv['Bindings'],
  id: string,
): Promise<RotateApiTokenResponse | null> {
  const { token, tokenPrefix, tokenHash } = await generateApiTokenSecret();
  const updated = await getDb(env)
    .update(apiTokens)
    .set({
      tokenPrefix,
      tokenHash,
      lastUsedAt: 0,
    })
    .where(eq(apiTokens.id, id))
    .returning(API_TOKEN_PUBLIC_COLUMNS);
  const item = updated[0];
  if (!item) return null;
  return { token, item };
}

export async function listApiTokens(env: AppEnv['Bindings']): Promise<ApiToken[]> {
  return getDb(env)
    .select(API_TOKEN_PUBLIC_COLUMNS)
    .from(apiTokens)
    .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id));
}

export async function revokeApiToken(env: AppEnv['Bindings'], id: string): Promise<boolean> {
  const deleted = await getDb(env)
    .delete(apiTokens)
    .where(eq(apiTokens.id, id))
    .returning({ id: apiTokens.id });
  return deleted.length > 0;
}

async function touchApiTokenLastUsed(
  env: AppEnv['Bindings'],
  id: string,
  tokenHash: string,
  now: number,
) {
  await getDb(env)
    .update(apiTokens)
    .set({ lastUsedAt: now })
    .where(
      and(eq(apiTokens.id, id), eq(apiTokens.tokenHash, tokenHash), lt(apiTokens.lastUsedAt, now)),
    );
}

async function verifyApiToken(
  env: AppEnv['Bindings'],
  rawToken: string,
): Promise<{ id: string; tokenHash: string; lastUsedAt: number } | null> {
  if (!getAdminPassword(env)) return null;
  if (!rawToken.startsWith(API_TOKEN_PREFIX)) return null;
  const tokenHash = await sha256Hex(rawToken);
  const rows = await getDb(env)
    .select({
      id: apiTokens.id,
      lastUsedAt: apiTokens.lastUsedAt,
    })
    .from(apiTokens)
    .where(eq(apiTokens.tokenHash, tokenHash))
    .limit(1);
  const row = rows[0];
  return row ? { ...row, tokenHash } : null;
}

function parseBearerHeader(header: string | undefined): { isBearer: boolean; token: string } {
  if (!header) return { isBearer: false, token: '' };
  const trimmed = header.trim();
  const match = /^bearer(?:\s+(.*))?$/i.exec(trimmed);
  if (!match) return { isBearer: false, token: '' };
  return { isBearer: true, token: (match[1] ?? '').trim() };
}

export function clearSessionCookies(secure: boolean): string[] {
  const clear = (name: string, withSecure: boolean) => {
    const parts = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
    if (withSecure) parts.push('Secure');
    return parts.join('; ');
  };
  return secure
    ? [clear(HOST_SESSION_COOKIE, true), clear(LEGACY_SESSION_COOKIE, true)]
    : [clear(LEGACY_SESSION_COOKIE, false)];
}

export function isSecureRequest(url: string) {
  return new URL(url).protocol === 'https:';
}

function authClientKey(c: Context<AppEnv>): string {
  const host = new URL(c.req.url).hostname;
  const client = c.req.header('CF-Connecting-IP') ?? 'local';
  return `auth:${host}:${client}`;
}

function rateLimitResponse(c: Context<AppEnv>): Response {
  c.header('Retry-After', String(AUTH_LOCKOUT_TTL_SECONDS));
  return jsonError(c, 429, 'rate_limited', '尝试过于频繁，请一分钟后重试');
}

/** Login attempts share the same per-site, per-client rate limit budget. */
export async function limitAuthAttempts(c: Context<AppEnv>): Promise<Response | undefined> {
  const key = authClientKey(c);
  const { success } = await c.env.AUTH_RATE_LIMITER.limit({ key });
  if (!success) {
    return rateLimitResponse(c);
  }
}

export const authContext = createMiddleware<AppEnv>(async (c, next) => {
  c.set('authed', false);
  c.set('authMethod', 'none');
  c.set('hasBearerAuth', false);
  c.set('sessionPersistent', false);

  const bearer = parseBearerHeader(c.req.header('Authorization'));
  if (bearer.isBearer) {
    c.set('hasBearerAuth', true);
    if (bearer.token) {
      const apiToken = await verifyApiToken(c.env, bearer.token);
      if (apiToken) {
        c.set('authed', true);
        c.set('authMethod', 'token');
        const now = Math.floor(Date.now() / 1000);
        if (
          apiToken.lastUsedAt === 0 ||
          now - apiToken.lastUsedAt >= API_TOKEN_TOUCH_INTERVAL_SECONDS
        ) {
          await scheduleBackground(
            c,
            touchApiTokenLastUsed(c.env, apiToken.id, apiToken.tokenHash, now),
          );
        }
      }
    }
  } else {
    const cookieHeader = c.req.header('Cookie');
    const cookieToken =
      cookieValue(cookieHeader, HOST_SESSION_COOKIE) ??
      cookieValue(cookieHeader, LEGACY_SESSION_COOKIE);
    if (cookieToken) {
      const session = await verifySessionToken(c.env, cookieToken);
      if (session) {
        c.set('authed', true);
        c.set('authMethod', 'cookie');
        c.set('sessionId', session.id);
        c.set('sessionPersistent', session.persistent);
        const now = Math.floor(Date.now() / 1000);
        if (now - session.lastSeenAt >= SESSION_TOUCH_INTERVAL_SECONDS) {
          await scheduleBackground(c, touchSessionLastSeen(c.env, session.id, now));
        }
      }
    }
  }

  c.header('X-Nav-Authenticated', String(c.get('authed')));
  await next();
});

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.get('authed')) {
    return jsonError(c, 401, 'unauthorized', 'Authentication required');
  }

  await next();
});
