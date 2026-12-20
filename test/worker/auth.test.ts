import type { AppEnv } from '../../src/worker/types';

import { env as workerEnv, exports } from 'cloudflare:workers';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import app from '../../src/worker/app';
import { authContext, requireAuth } from '../../src/worker/auth';
import authRoutes from '../../src/worker/routes/auth';
import { apiFetch, resetDatabase } from './_helpers';

function createExecutionCtx() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      pending.push(promise);
    },
    passThroughOnException() {},
    props: {},
  } as unknown as ExecutionContext;
  return { ctx, pending };
}

function requestWithCf(url: string, init: RequestInit, cf?: Record<string, unknown>) {
  const req = new Request(url, init);
  if (!cf) return req;
  return new Proxy(req, {
    get(target, prop) {
      if (prop === 'cf') return cf;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const testEnv = {
  ADMIN_PASSWORD: 'dev-password',
  SESSION_SECRET: 'dev-session-secret',
  DB: undefined as unknown as D1Database,
  AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
  TEST_MIGRATIONS: [],
} satisfies AppEnv['Bindings'];

beforeEach(() => resetDatabase({ authenticate: false }));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('auth middleware', () => {
  it('rejects anonymous access', async () => {
    const app = new Hono<AppEnv>();
    app.use('*', authContext);
    app.get('/read', requireAuth, (c) => c.json({ ok: true }));

    const response = await app.request('/read', {}, testEnv);

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      error: { code: 'unauthorized' },
    });
  });

  it('rejects bare-password and JWT Authorization Bearer headers on protected endpoints and treats snapshot as guest', async () => {
    const login = await apiFetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.11' },
      body: JSON.stringify({ password: 'dev-password', persistent: true }),
    });
    expect(login.status).toBe(200);
    const cookieToken = login.headers.get('Set-Cookie')!.split(';')[0].split('=')[1];

    for (const authHeader of [
      'Bearer dev-password',
      'bearer dev-password',
      `Bearer ${cookieToken}`,
    ]) {
      const meRes = await apiFetch('/auth/me', { headers: { Authorization: authHeader } });
      expect(meRes.status).toBe(401);
      expect(await meRes.json()).toMatchObject({ error: { code: 'unauthorized' } });

      const settingsRes = await apiFetch('/settings', { headers: { Authorization: authHeader } });
      expect(settingsRes.status).toBe(401);

      const createRes = await apiFetch('/bookmarks', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
          Origin: 'https://example.com',
        },
        body: JSON.stringify({ title: 'Blocked', url: 'https://blocked.example.com' }),
      });
      expect(createRes.status).toBe(401);
    }

    const snapRes = await apiFetch('/snapshot', {
      headers: { Authorization: 'Bearer dev-password' },
    });
    expect(snapRes.status).toBe(200);
    expect(snapRes.headers.get('X-Nav-Authenticated')).toBe('false');
    expect(await snapRes.json()).toMatchObject({ authed: false, persistent: false });
  });

  it('never authenticates when ADMIN_PASSWORD is empty or missing', async () => {
    const validLogin = await apiFetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.12' },
      body: JSON.stringify({ password: 'dev-password' }),
    });
    const cookie = validLogin.headers.get('Set-Cookie')!.split(';')[0];

    const testApp = new Hono<AppEnv>();
    testApp.use('*', authContext);
    testApp.route('/auth', authRoutes);
    testApp.get('/protected', requireAuth, (c) => c.json({ ok: true }));

    const brokenEnv = {
      ...workerEnv,
      ADMIN_PASSWORD: '',
      SESSION_SECRET: '',
    } as AppEnv['Bindings'];

    const withCookie = await testApp.request(
      'https://example.com/protected',
      { headers: { Cookie: cookie } },
      brokenEnv,
    );
    expect(withCookie.status).toBe(401);

    const loginAttempt = await testApp.request(
      'https://example.com/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'anything' }),
      },
      brokenEnv,
    );
    expect(loginAttempt.status).toBe(500);
  });
});

describe('auth api', () => {
  it('issues a seven-day persistent cookie when persistent=true', async () => {
    const login = await apiFetch('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Test Browser',
        'CF-Connecting-IP': '192.0.2.1',
      },
      body: JSON.stringify({ password: 'dev-password', persistent: true }),
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get('Set-Cookie')!;
    const cookie = setCookie.split(';')[0];
    expect(cookie.split('=')[1].split('.')).toHaveLength(3);
    expect(setCookie).toContain('Max-Age=604800');
    const response = await apiFetch('/auth/sessions', { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const sessions =
      await response.json<Array<{ id: string; createdAt: number; expiresAt: number }>>();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      userAgent: 'Test Browser',
      current: true,
    });
    expect(sessions[0].expiresAt - sessions[0].createdAt).toBe(7 * 86400);
    expect(sessions[0]).not.toHaveProperty('tokenHash');
    const revoked = await apiFetch(`/auth/sessions/${sessions[0].id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(revoked.status).toBe(204);
    expect((await apiFetch('/auth/me', { headers: { Cookie: cookie } })).status).toBe(401);
  });

  it.each([undefined, false] as const)(
    'issues a session-only cookie without Max-Age (24h cap) when persistent=%s',
    async (persistent) => {
      const login = await apiFetch('/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Temp Browser',
          'CF-Connecting-IP': persistent === false ? '192.0.2.2' : '192.0.2.3',
        },
        body: JSON.stringify({ password: 'dev-password', persistent }),
      });
      expect(login.status).toBe(200);
      const setCookie = login.headers.get('Set-Cookie')!;
      expect(setCookie).not.toContain('Max-Age=');
      const cookie = setCookie.split(';')[0];
      const response = await apiFetch('/auth/sessions', { headers: { Cookie: cookie } });
      expect(response.status).toBe(200);
      const sessions =
        await response.json<Array<{ id: string; createdAt: number; expiresAt: number }>>();
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({
        userAgent: 'Temp Browser',
        current: true,
      });
      expect(sessions[0].expiresAt - sessions[0].createdAt).toBe(86400);
    },
  );

  it('lists separate logins, revokes one device and keeps the other session valid', async () => {
    const login = async (userAgent: string) => {
      const response = await apiFetch('/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': userAgent,
          'CF-Connecting-IP': userAgent === 'First' ? '192.0.2.101' : '192.0.2.102',
        },
        body: JSON.stringify({ password: 'dev-password' }),
      });
      expect(response.status).toBe(200);
      return response.headers.get('Set-Cookie')!.split(';')[0];
    };
    const first = await login('First');
    const second = await login('Second');
    const list = await apiFetch('/auth/sessions', { headers: { Cookie: second } });
    const sessions = await list.json<Array<{ id: string; userAgent: string; current: boolean }>>();
    expect(sessions).toHaveLength(2);
    expect(sessions.find((session) => session.userAgent === 'Second')?.current).toBe(true);
    const target = sessions.find((session) => session.userAgent === 'First')!;
    expect(
      (
        await apiFetch(`/auth/sessions/${target.id}`, {
          method: 'DELETE',
          headers: { Cookie: second },
        })
      ).status,
    ).toBe(204);
    expect((await apiFetch('/auth/me', { headers: { Cookie: first } })).status).toBe(401);
    expect((await apiFetch('/auth/me', { headers: { Cookie: second } })).status).toBe(200);
    const remaining = await apiFetch('/auth/sessions', { headers: { Cookie: second } });
    expect(await remaining.json()).toEqual([
      expect.objectContaining({ userAgent: 'Second', current: true }),
    ]);
    expect((await apiFetch('/auth/sessions')).status).toBe(401);
    const logout = await apiFetch('/auth/logout', { method: 'POST', headers: { Cookie: second } });
    expect(logout.status).toBe(200);
    expect((await apiFetch('/auth/me', { headers: { Cookie: second } })).status).toBe(401);
  });

  it('rejects altered JWTs', async () => {
    const login = await apiFetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.103' },
      body: JSON.stringify({ password: 'dev-password' }),
    });
    const cookie = login.headers.get('Set-Cookie')!.split(';')[0];
    const altered = cookie.slice(0, -6) + 'abcdef';
    expect((await apiFetch('/auth/me', { headers: { Cookie: altered } })).status).toBe(401);
  });

  it('returns a retryable 429 without setting a session when the login budget is exhausted', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const app = new Hono<AppEnv>();
    app.route('/auth', authRoutes);
    const response = await app.request(
      'https://example.com/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.10' },
        body: JSON.stringify({ password: 'dev-password' }),
      },
      { ...testEnv, AUTH_RATE_LIMITER: { limit } },
    );
    expect(response.status).toBe(429);
    expect(response.headers.get('Retry-After')).toBe('60');
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(await response.json()).toMatchObject({ error: { code: 'rate_limited' } });
    expect(limit).toHaveBeenCalledOnce();
    expect(limit).toHaveBeenCalledWith({ key: expect.stringContaining('192.0.2.10') });
  });

  it('rate limits login attempts per client IP without blocking unaffected IPs', async () => {
    const blockedIp = '192.0.2.50';
    const limit = vi.fn(async ({ key }: { key: string }) => ({
      success: !key.includes(blockedIp),
    }));
    const app = new Hono<AppEnv>();
    app.route('/auth', authRoutes);
    const bindings = { ...testEnv, AUTH_RATE_LIMITER: { limit } };

    const blocked = await app.request(
      'https://example.com/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': blockedIp },
        body: JSON.stringify({ password: 'dev-password' }),
      },
      bindings,
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('60');
    expect(blocked.headers.get('Set-Cookie')).toBeNull();

    const otherIp = await app.request(
      'https://example.com/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' },
        body: JSON.stringify({ password: 'dev-password' }),
      },
      { ...workerEnv, AUTH_RATE_LIMITER: { limit } },
    );
    expect(otherIp.status).toBe(200);
    expect(limit).toHaveBeenCalledTimes(2);
  });

  it('uses __Host-nav_session on HTTPS, clears cookies with Clear-Site-Data on logout, and blocks cross-site CSRF writes', async () => {
    const login = await apiFetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'dev-password' }),
    });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain('__Host-nav_session=');
    expect(setCookie).toContain('Secure');

    const cookiePair = setCookie.split(';')[0];
    const crossSite = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ title: 'CSRF', url: 'https://csrf.example.com' }),
    });
    expect(crossSite.status).toBe(403);

    const wrongOrigin = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'Content-Type': 'application/json',
        Origin: 'https://sub.example.com',
      },
      body: JSON.stringify({ title: 'CSRF', url: 'https://csrf.example.com' }),
    });
    expect(wrongOrigin.status).toBe(403);

    const wrongContentType = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Cookie: cookiePair,
        'Content-Type': 'text/plain',
      },
      body: JSON.stringify({ title: 'Plain', url: 'https://plain.example.com' }),
    });
    expect(wrongContentType.status).toBe(415);

    const logout = await apiFetch('/auth/logout', {
      method: 'POST',
      headers: { Cookie: cookiePair, 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(logout.status).toBe(200);
    expect(logout.headers.get('Clear-Site-Data')).toBe('"cookies"');
  });

  it('logs in with the password and exposes /me', async () => {
    const login = await apiFetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'dev-password' }),
    });

    expect(login.status).toBe(200);
    const cookie = login.headers.get('Set-Cookie');
    expect(cookie).toContain('nav_session=');
    expect(cookie).toContain('HttpOnly');

    const me = await apiFetch('/auth/me', {
      headers: { Cookie: cookie?.split(';')[0] ?? '' },
    });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ ok: true });
  });

  it('rejects wrong or oversized login passwords and includes X-Request-Id', async () => {
    const wrong = await apiFetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.110' },
      body: JSON.stringify({ password: 'nope' }),
    });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('X-Request-Id')).toBeTruthy();

    const oversized = await apiFetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.111' },
      body: JSON.stringify({ password: 'a'.repeat(300) }),
    });
    expect(oversized.status).toBe(400);
  });

  it('persists IP, Cloudflare geo location, UA and persistent flag, orders sessions by activity, and throttles lastSeenAt updates', async () => {
    const baseMs = 1_760_000_000_000;
    const baseSec = Math.floor(baseMs / 1000);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(baseMs);
    const { ctx, pending } = createExecutionCtx();

    const loginWith = async (opts: {
      ip?: string;
      userAgent: string;
      persistent?: boolean;
      cf?: Record<string, unknown>;
    }) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': opts.userAgent,
        Origin: 'https://example.com',
      };
      if (opts.ip) headers['CF-Connecting-IP'] = opts.ip;
      const res = await app.fetch(
        requestWithCf(
          'https://example.com/api/v1/auth/login',
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ password: 'dev-password', persistent: opts.persistent }),
          },
          opts.cf,
        ),
        workerEnv,
        ctx,
      );
      expect(res.status).toBe(200);
      return res.headers.get('Set-Cookie')!.split(';')[0];
    };

    const sfCookie = await loginWith({
      ip: '203.0.113.10',
      userAgent: 'Mac Chrome',
      persistent: true,
      cf: { country: 'US', region: 'California', city: 'San Francisco' },
    });

    clock.mockReturnValue(baseMs + 10_000);
    const jpCookie = await loginWith({
      ip: '203.0.113.20',
      userAgent: 'Tokyo Safari',
      persistent: false,
      cf: { country: 'JP', region: 'Tokyo', city: 'Tokyo' },
    });

    clock.mockReturnValue(baseMs + 20_000);
    const localCookie = await loginWith({
      userAgent: 'Local CLI',
      cf: { country: 'XX' },
    });

    const list1 = await app.fetch(
      new Request('https://example.com/api/v1/auth/sessions', { headers: { Cookie: sfCookie } }),
      workerEnv,
      ctx,
    );
    expect(list1.status).toBe(200);
    const sessions1 = await list1.json<
      Array<{
        id: string;
        userAgent: string;
        ip: string;
        location: string;
        createdAt: number;
        lastSeenAt: number;
        expiresAt: number;
        persistent: boolean;
        current: boolean;
      }>
    >();

    expect(sessions1.map((s) => s.userAgent)).toEqual(['Local CLI', 'Tokyo Safari', 'Mac Chrome']);
    expect(sessions1[0]).toMatchObject({
      ip: 'local',
      location: '',
      persistent: false,
      createdAt: baseSec + 20,
      lastSeenAt: baseSec + 20,
      current: false,
    });
    expect(sessions1[1]).toMatchObject({
      ip: '203.0.113.20',
      location: 'JP · Tokyo',
      persistent: false,
      createdAt: baseSec + 10,
      lastSeenAt: baseSec + 10,
      current: false,
    });
    expect(sessions1[2]).toMatchObject({
      ip: '203.0.113.10',
      location: 'US · California · San Francisco',
      persistent: true,
      createdAt: baseSec,
      lastSeenAt: baseSec,
      current: true,
    });
    expect(sessions1[2]).not.toHaveProperty('tokenHash');

    // +299s: within 5-minute throttle window, lastSeenAt must remain unchanged
    clock.mockReturnValue(baseMs + 299_000);
    expect(
      (
        await app.fetch(
          new Request('https://example.com/api/v1/auth/me', { headers: { Cookie: sfCookie } }),
          workerEnv,
          ctx,
        )
      ).status,
    ).toBe(200);
    await Promise.all(pending.splice(0));
    const after299 = await (
      await app.fetch(
        new Request('https://example.com/api/v1/auth/sessions', { headers: { Cookie: sfCookie } }),
        workerEnv,
        ctx,
      )
    ).json<typeof sessions1>();
    expect(after299.find((s) => s.userAgent === 'Mac Chrome')?.lastSeenAt).toBe(baseSec);

    // +300s: crosses 5-minute throttle window, lastSeenAt updated via waitUntil
    clock.mockReturnValue(baseMs + 300_000);
    expect(
      (
        await app.fetch(
          new Request('https://example.com/api/v1/auth/me', { headers: { Cookie: sfCookie } }),
          workerEnv,
          ctx,
        )
      ).status,
    ).toBe(200);
    await Promise.all(pending.splice(0));
    const after300 = await (
      await app.fetch(
        new Request('https://example.com/api/v1/auth/sessions', { headers: { Cookie: jpCookie } }),
        workerEnv,
        ctx,
      )
    ).json<typeof sessions1>();
    expect(after300[0]).toMatchObject({ userAgent: 'Mac Chrome', lastSeenAt: baseSec + 300 });

    // +360s (only 60s after last update): throttled again
    clock.mockReturnValue(baseMs + 360_000);
    expect(
      (
        await app.fetch(
          new Request('https://example.com/api/v1/auth/me', { headers: { Cookie: sfCookie } }),
          workerEnv,
          ctx,
        )
      ).status,
    ).toBe(200);
    await Promise.all(pending.splice(0));
    const after360 = await (
      await app.fetch(
        new Request('https://example.com/api/v1/auth/sessions', {
          headers: { Cookie: localCookie },
        }),
        workerEnv,
        ctx,
      )
    ).json<typeof sessions1>();
    expect(after360.find((s) => s.userAgent === 'Mac Chrome')?.lastSeenAt).toBe(baseSec + 300);
  });

  it('revokes sessions immediately in 0 seconds when deleted from D1 directly (cross-isolate simulation)', async () => {
    const login = await apiFetch('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Device A',
        'CF-Connecting-IP': '192.0.2.150',
      },
      body: JSON.stringify({ password: 'dev-password', persistent: true }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('Set-Cookie')!.split(';')[0];

    // Confirm session is active and would have been cached under the old 30s TTL
    expect((await apiFetch('/auth/me', { headers: { Cookie: cookie } })).status).toBe(200);
    const sessions = await (
      await apiFetch('/auth/sessions', { headers: { Cookie: cookie } })
    ).json<Array<{ id: string }>>();
    expect(sessions).toHaveLength(1);

    // Simulate another isolate deleting the session row directly in D1
    await workerEnv.DB.prepare('DELETE FROM auth_sessions WHERE id = ?').bind(sessions[0].id).run();

    // Must be rejected immediately (0s delay)
    expect((await apiFetch('/auth/me', { headers: { Cookie: cookie } })).status).toBe(401);
    const snap = await apiFetch('/snapshot', { headers: { Cookie: cookie } });
    expect(snap.status).toBe(200);
    expect(snap.headers.get('X-Nav-Authenticated')).toBe('false');
    expect(await snap.json()).toMatchObject({ authed: false, persistent: false });
  });

  it('revokes all other sessions atomically via DELETE /auth/sessions with CSRF protection and clears cookies on self-revoke', async () => {
    const loginDevice = async (userAgent: string, ip: string) => {
      const res = await apiFetch('/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': userAgent,
          'CF-Connecting-IP': ip,
        },
        body: JSON.stringify({ password: 'dev-password', persistent: true }),
      });
      expect(res.status).toBe(200);
      return res.headers.get('Set-Cookie')!.split(';')[0];
    };

    const devA = await loginDevice('Device A', '192.0.2.161');
    const devB = await loginDevice('Device B', '192.0.2.162');
    const devC = await loginDevice('Device C', '192.0.2.163');

    // Warm up all three sessions
    for (const cookie of [devA, devB, devC]) {
      expect((await apiFetch('/auth/me', { headers: { Cookie: cookie } })).status).toBe(200);
    }

    // Cross-origin CSRF attempt must be blocked without revoking any session
    const csrfOrigin = await apiFetch('/auth/sessions', {
      method: 'DELETE',
      headers: { Cookie: devC, Origin: 'https://evil.example.com' },
    });
    expect(csrfOrigin.status).toBe(403);
    const csrfSite = await apiFetch('/auth/sessions', {
      method: 'DELETE',
      headers: { Cookie: devC, 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(csrfSite.status).toBe(403);
    expect((await apiFetch('/auth/me', { headers: { Cookie: devA } })).status).toBe(200);

    // Same-origin bulk revoke removes A and B immediately, keeping C
    const bulk = await apiFetch('/auth/sessions', {
      method: 'DELETE',
      headers: { Cookie: devC, Origin: 'https://example.com' },
    });
    expect(bulk.status).toBe(204);
    expect((await apiFetch('/auth/me', { headers: { Cookie: devA } })).status).toBe(401);
    expect((await apiFetch('/auth/me', { headers: { Cookie: devB } })).status).toBe(401);
    expect((await apiFetch('/auth/me', { headers: { Cookie: devC } })).status).toBe(200);

    const remaining = await (
      await apiFetch('/auth/sessions', { headers: { Cookie: devC } })
    ).json<Array<{ id: string; userAgent: string; current: boolean }>>();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ userAgent: 'Device C', current: true });

    // Self-revoke clears cookies and emits Clear-Site-Data
    const selfRevoke = await apiFetch(`/auth/sessions/${remaining[0].id}`, {
      method: 'DELETE',
      headers: { Cookie: devC, Origin: 'https://example.com' },
    });
    expect(selfRevoke.status).toBe(204);
    expect(selfRevoke.headers.get('Clear-Site-Data')).toBe('"cookies"');
    expect(selfRevoke.headers.get('Set-Cookie')).toContain('Max-Age=0');
    expect((await apiFetch('/auth/me', { headers: { Cookie: devC } })).status).toBe(401);
  });

  it('does not expose the legacy unversioned api alias', async () => {
    const response = await exports.default.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'dev-password' }),
    });

    expect(response.status).toBe(404);
  });
});
