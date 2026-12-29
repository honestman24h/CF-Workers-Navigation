import type {
  ApiToken,
  Bookmark,
  CreateApiTokenResponse,
  RotateApiTokenResponse,
} from '../../src/shared/api/types';

import { env as workerEnv } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import app from '../../src/worker/app';
import { adminHeaders, apiFetch, apiJson, authOnlyHeaders, resetDatabase } from './_helpers';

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

beforeEach(() => resetDatabase());

afterEach(() => {
  vi.restoreAllMocks();
});

describe('extension api tokens management', () => {
  it('creates, lists, validates names, hides plaintext after creation, and revokes tokens with 0s effect', async () => {
    // Rejects blank or oversized token names
    for (const badName of ['', '   ', 'a'.repeat(61)]) {
      const badRes = await apiFetch('/auth/tokens', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ name: badName }),
      });
      expect(badRes.status).toBe(400);
    }

    // Creates named token with trimmed name and returns plaintext once
    const created = await apiJson<CreateApiTokenResponse>(
      '/auth/tokens',
      {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ name: '  家用 Firefox  ' }),
      },
      201,
    );
    expect(created.token).toMatch(/^hmn_[A-Za-z0-9_-]{32,}$/);
    expect(created.item).toMatchObject({
      name: '家用 Firefox',
      lastUsedAt: 0,
    });
    expect(created.item.id).toBeTruthy();
    expect(created.item.tokenPrefix).toContain('hmn_');
    expect(created.item.tokenPrefix.length).toBeLessThan(created.token.length);
    expect(created.item).not.toHaveProperty('tokenHash');

    // List returns metadata only without plaintext token or hash
    const list = await apiJson<ApiToken[]>('/auth/tokens', { headers: authOnlyHeaders });
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual(created.item);
    expect(list[0]).not.toHaveProperty('token');
    expect(list[0]).not.toHaveProperty('tokenHash');

    // Token works immediately on GET /auth/me
    const meOk = await apiFetch('/auth/me', {
      headers: { Authorization: `Bearer ${created.token}` },
    });
    expect(meOk.status).toBe(200);
    expect(await meOk.json()).toEqual({ ok: true });

    // Revoking non-existent token returns 404
    const missing = await apiFetch('/auth/tokens/does-not-exist', {
      method: 'DELETE',
      headers: authOnlyHeaders,
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: 'not_found' } });

    // Revoking existing token succeeds and takes effect in 0 seconds
    const revoked = await apiFetch(`/auth/tokens/${created.item.id}`, {
      method: 'DELETE',
      headers: authOnlyHeaders,
    });
    expect(revoked.status).toBe(204);

    const meAfterRevoke = await apiFetch('/auth/me', {
      headers: { Authorization: `Bearer ${created.token}` },
    });
    expect(meAfterRevoke.status).toBe(401);
    expect(meAfterRevoke.headers.get('Set-Cookie')).toBeNull();

    // Admin Cookie session remains unaffected
    expect((await apiFetch('/auth/me', { headers: authOnlyHeaders })).status).toBe(200);
    expect(await apiJson<ApiToken[]>('/auth/tokens', { headers: authOnlyHeaders })).toEqual([]);
  });

  it('requires Cookie session for token management and blocks unauthenticated callers', async () => {
    expect((await apiFetch('/auth/tokens')).status).toBe(401);
    expect(
      (
        await apiFetch('/auth/tokens', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
          body: JSON.stringify({ name: 'Anon' }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await apiFetch('/auth/tokens/any-id', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
          body: JSON.stringify({ name: 'Anon Rename' }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await apiFetch('/auth/tokens/any-id/rotate', {
          method: 'POST',
          headers: { Origin: 'https://example.com' },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await apiFetch('/auth/tokens/any-id', {
          method: 'DELETE',
          headers: { Origin: 'https://example.com' },
        })
      ).status,
    ).toBe(401);
  });

  it('renames tokens without invalidating secrets and rotates secrets in place with 0s old-secret revocation', async () => {
    const baseMs = Date.now() + 120_000;
    const baseSec = Math.floor(baseMs / 1000);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(baseMs);
    const { ctx, pending } = createExecutionCtx();

    const createdRes = await app.fetch(
      new Request('https://example.com/api/v1/auth/tokens', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ name: '家用 Firefox' }),
      }),
      workerEnv,
      ctx,
    );
    expect(createdRes.status).toBe(201);
    const created = await createdRes.json<CreateApiTokenResponse>();

    // Use token once so lastUsedAt becomes non-zero
    clock.mockReturnValue(baseMs + 30_000);
    const firstUse = await app.fetch(
      new Request('https://example.com/api/v1/auth/me', {
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      workerEnv,
      ctx,
    );
    expect(firstUse.status).toBe(200);
    await Promise.all(pending.splice(0));

    // Rejects invalid names and non-JSON content-type on rename
    for (const badName of ['', '   ', 'a'.repeat(61)]) {
      const badRes = await apiFetch(`/auth/tokens/${created.item.id}`, {
        method: 'PUT',
        headers: adminHeaders,
        body: JSON.stringify({ name: badName }),
      });
      expect(badRes.status).toBe(400);
    }
    const nonJsonRename = await apiFetch(`/auth/tokens/${created.item.id}`, {
      method: 'PUT',
      headers: authOnlyHeaders,
      body: 'name=foo',
    });
    expect(nonJsonRename.status).toBe(415);

    // Non-existent token returns 404 on rename and rotate
    const missingRename = await apiFetch('/auth/tokens/does-not-exist', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ name: '新名称' }),
    });
    expect(missingRename.status).toBe(404);
    expect(await missingRename.json()).toMatchObject({ error: { code: 'not_found' } });

    const missingRotate = await apiFetch('/auth/tokens/does-not-exist/rotate', {
      method: 'POST',
      headers: authOnlyHeaders,
    });
    expect(missingRotate.status).toBe(404);
    expect(await missingRotate.json()).toMatchObject({ error: { code: 'not_found' } });

    // Cross-origin CSRF blocked on rename and rotate
    const csrfRename = await apiFetch(`/auth/tokens/${created.item.id}`, {
      method: 'PUT',
      headers: {
        ...adminHeaders,
        Origin: 'https://evil.example.com',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ name: 'Evil' }),
    });
    expect(csrfRename.status).toBe(403);

    const csrfRotate = await apiFetch(`/auth/tokens/${created.item.id}/rotate`, {
      method: 'POST',
      headers: {
        ...authOnlyHeaders,
        Origin: 'https://evil.example.com',
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    expect(csrfRotate.status).toBe(403);

    // Rename trims whitespace, keeps secret/prefix/createdAt/lastUsedAt intact
    const renamed = await apiJson<ApiToken>(
      `/auth/tokens/${created.item.id}`,
      {
        method: 'PUT',
        headers: adminHeaders,
        body: JSON.stringify({ name: '  书房 Firefox  ' }),
      },
      200,
    );
    expect(renamed).toEqual({
      id: created.item.id,
      name: '书房 Firefox',
      tokenPrefix: created.item.tokenPrefix,
      createdAt: baseSec,
      lastUsedAt: baseSec + 30,
    });
    expect(renamed).not.toHaveProperty('token');
    expect(renamed).not.toHaveProperty('tokenHash');

    // Original secret still works after rename
    const meAfterRename = await apiFetch('/auth/me', {
      headers: { Authorization: `Bearer ${created.token}` },
    });
    expect(meAfterRename.status).toBe(200);

    // Rotate generates a fresh secret, preserves id/name/createdAt, and resets lastUsedAt to 0
    clock.mockReturnValue(baseMs + 45_000);
    const rotateRes = await app.fetch(
      new Request(`https://example.com/api/v1/auth/tokens/${created.item.id}/rotate`, {
        method: 'POST',
        headers: authOnlyHeaders,
      }),
      workerEnv,
      ctx,
    );
    expect(rotateRes.status).toBe(200);
    const rotated = await rotateRes.json<RotateApiTokenResponse>();
    expect(rotated.token).toMatch(/^hmn_[A-Za-z0-9_-]{32,}$/);
    expect(rotated.token).not.toBe(created.token);
    expect(rotated.item).toEqual({
      id: created.item.id,
      name: '书房 Firefox',
      tokenPrefix: `${rotated.token.slice(0, 12)}...`,
      createdAt: baseSec,
      lastUsedAt: 0,
    });
    expect(rotated.item).not.toHaveProperty('tokenHash');

    // List exposes updated metadata only without plaintext or hash
    const listAfterRotate = await apiJson<ApiToken[]>('/auth/tokens', { headers: authOnlyHeaders });
    expect(listAfterRotate).toEqual([rotated.item]);
    expect(listAfterRotate[0]).not.toHaveProperty('token');
    expect(listAfterRotate[0]).not.toHaveProperty('tokenHash');

    // Old secret fails in 0 seconds without clearing admin Cookie
    const oldSecretRes = await apiFetch('/auth/me', {
      headers: { Authorization: `Bearer ${created.token}` },
    });
    expect(oldSecretRes.status).toBe(401);
    expect(oldSecretRes.headers.get('Set-Cookie')).toBeNull();
    expect((await apiFetch('/auth/me', { headers: authOnlyHeaders })).status).toBe(200);

    // New secret works immediately and records lastUsedAt on first use (no 5m throttle carry-over)
    clock.mockReturnValue(baseMs + 50_000);
    const newSecretUse = await app.fetch(
      new Request('https://example.com/api/v1/auth/me', {
        headers: { Authorization: `Bearer ${rotated.token}` },
      }),
      workerEnv,
      ctx,
    );
    expect(newSecretUse.status).toBe(200);
    await Promise.all(pending.splice(0));

    const listAfterNewUse = await apiJson<ApiToken[]>('/auth/tokens', { headers: authOnlyHeaders });
    expect(listAfterNewUse[0].lastUsedAt).toBe(baseSec + 50);

    // New secret can create bookmarks normally
    const createdBm = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Origin: 'moz-extension://12345678-1234-4123-8123-123456789abc',
        'Sec-Fetch-Site': 'cross-site',
        Authorization: `Bearer ${rotated.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Rotated Add', url: 'https://rotated.example.com/' }),
    });
    expect(createdBm.status).toBe(201);
  });

  it('never falls back to Cookie when Authorization Bearer is present and throttles lastUsedAt by 5 minutes', async () => {
    const baseMs = Date.now() + 60_000;
    const baseSec = Math.floor(baseMs / 1000);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(baseMs);
    const { ctx, pending } = createExecutionCtx();

    const createdRes = await app.fetch(
      new Request('https://example.com/api/v1/auth/tokens', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ name: 'Work Chrome' }),
      }),
      workerEnv,
      ctx,
    );
    expect(createdRes.status).toBe(201);
    const created = await createdRes.json<CreateApiTokenResponse>();
    expect(created.item.createdAt).toBe(baseSec);
    expect(created.item.lastUsedAt).toBe(0);

    // Invalid Bearer accompanied by a valid Cookie MUST NOT fall back to Cookie and MUST NOT clear Cookie
    const noFallback = await app.fetch(
      new Request('https://example.com/api/v1/auth/me', {
        headers: {
          Cookie: authOnlyHeaders.Cookie,
          Authorization: 'Bearer hmn_invalid_token_value',
        },
      }),
      workerEnv,
      ctx,
    );
    expect(noFallback.status).toBe(401);
    expect(noFallback.headers.get('Set-Cookie')).toBeNull();

    // First use updates lastUsedAt from 0 -> baseSec + 10
    clock.mockReturnValue(baseMs + 10_000);
    const use1 = await app.fetch(
      new Request('https://example.com/api/v1/auth/me', {
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      workerEnv,
      ctx,
    );
    expect(use1.status).toBe(200);
    await Promise.all(pending.splice(0));

    const list1 = await (
      await app.fetch(
        new Request('https://example.com/api/v1/auth/tokens', { headers: authOnlyHeaders }),
        workerEnv,
        ctx,
      )
    ).json<ApiToken[]>();
    expect(list1[0].lastUsedAt).toBe(baseSec + 10);

    // +299s later: throttled, remains baseSec + 10
    clock.mockReturnValue(baseMs + 309_000);
    expect(
      (
        await app.fetch(
          new Request('https://example.com/api/v1/auth/me', {
            headers: { Authorization: `Bearer ${created.token}` },
          }),
          workerEnv,
          ctx,
        )
      ).status,
    ).toBe(200);
    await Promise.all(pending.splice(0));
    const list2 = await (
      await app.fetch(
        new Request('https://example.com/api/v1/auth/tokens', { headers: authOnlyHeaders }),
        workerEnv,
        ctx,
      )
    ).json<ApiToken[]>();
    expect(list2[0].lastUsedAt).toBe(baseSec + 10);

    // +300s later: crosses 5-minute window, updates to baseSec + 310
    clock.mockReturnValue(baseMs + 310_000);
    expect(
      (
        await app.fetch(
          new Request('https://example.com/api/v1/auth/me', {
            headers: { Authorization: `Bearer ${created.token}` },
          }),
          workerEnv,
          ctx,
        )
      ).status,
    ).toBe(200);
    await Promise.all(pending.splice(0));
    const list3 = await (
      await app.fetch(
        new Request('https://example.com/api/v1/auth/tokens', { headers: authOnlyHeaders }),
        workerEnv,
        ctx,
      )
    ).json<ApiToken[]>();
    expect(list3[0].lastUsedAt).toBe(baseSec + 310);

    // Direct D1 deletion revokes token immediately (0s cross-isolate check)
    await workerEnv.DB.prepare('DELETE FROM api_tokens WHERE id = ?').bind(created.item.id).run();
    const afterDirectDelete = await app.fetch(
      new Request('https://example.com/api/v1/auth/me', {
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      workerEnv,
      ctx,
    );
    expect(afterDirectDelete.status).toBe(401);
  });
});

describe('extension token minimal scope, CORS, CSRF and bookmark creation', () => {
  async function issueToken(name = 'Test Browser') {
    const created = await apiJson<CreateApiTokenResponse>(
      '/auth/tokens',
      {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ name }),
      },
      201,
    );
    return created.token;
  }

  it('restricts extension tokens strictly to GET /auth/me and POST /bookmarks and returns 403 elsewhere without Cookie fallback', async () => {
    const token = await issueToken();
    const bm = await apiJson<Bookmark>(
      '/bookmarks',
      {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ title: 'Seed', url: 'https://seed.example.com' }),
      },
      201,
    );

    const tokenWithCookie = {
      Authorization: `Bearer ${token}`,
      Cookie: authOnlyHeaders.Cookie,
      Origin: 'https://example.com',
      'Content-Type': 'application/json',
    };

    const forbiddenRequests: Array<[string, RequestInit]> = [
      ['/auth/tokens', { method: 'GET', headers: tokenWithCookie }],
      [
        '/auth/tokens',
        { method: 'POST', headers: tokenWithCookie, body: JSON.stringify({ name: 'Escalated' }) },
      ],
      [
        '/auth/tokens/any-id',
        { method: 'PUT', headers: tokenWithCookie, body: JSON.stringify({ name: 'Renamed' }) },
      ],
      ['/auth/tokens/any-id/rotate', { method: 'POST', headers: tokenWithCookie }],
      ['/auth/tokens/any-id', { method: 'DELETE', headers: tokenWithCookie }],
      ['/auth/sessions', { method: 'GET', headers: tokenWithCookie }],
      ['/auth/sessions', { method: 'DELETE', headers: tokenWithCookie }],
      ['/settings', { method: 'GET', headers: tokenWithCookie }],
      [
        '/settings',
        { method: 'PUT', headers: tokenWithCookie, body: JSON.stringify({ siteTitle: 'Hacked' }) },
      ],
      ['/snapshot', { method: 'GET', headers: tokenWithCookie }],
      [
        '/categories',
        { method: 'POST', headers: tokenWithCookie, body: JSON.stringify({ name: 'Cat' }) },
      ],
      [
        `/bookmarks/${bm.id}`,
        { method: 'PUT', headers: tokenWithCookie, body: JSON.stringify({ title: 'Edited' }) },
      ],
      [`/bookmarks/${bm.id}`, { method: 'DELETE', headers: tokenWithCookie }],
      [
        '/bookmarks/reorder',
        { method: 'POST', headers: tokenWithCookie, body: JSON.stringify({ ids: [bm.id] }) },
      ],
      [
        '/bookmarks/pinned/reorder',
        { method: 'POST', headers: tokenWithCookie, body: JSON.stringify({ ids: [bm.id] }) },
      ],
      [
        '/bookmarks/batch',
        {
          method: 'POST',
          headers: tokenWithCookie,
          body: JSON.stringify({ action: 'delete', ids: [bm.id] }),
        },
      ],
      [
        '/bookmarks/batch',
        {
          method: 'POST',
          headers: tokenWithCookie,
          body: JSON.stringify({ action: 'visibility', ids: [bm.id], visibility: 'public' }),
        },
      ],
      [
        '/bookmarks/batch',
        {
          method: 'POST',
          headers: tokenWithCookie,
          body: JSON.stringify({ action: 'pin', ids: [bm.id] }),
        },
      ],
      [
        '/bookmarks/batch',
        {
          method: 'POST',
          headers: tokenWithCookie,
          body: JSON.stringify({ action: 'unpin', ids: [bm.id] }),
        },
      ],
      ['/bookmarks/metadata?url=https://example.com', { method: 'GET', headers: tokenWithCookie }],
      ['/bookmarks/favicon?url=https://example.com', { method: 'GET', headers: tokenWithCookie }],
      ['/transfer/export', { method: 'GET', headers: tokenWithCookie }],
    ];

    for (const [path, init] of forbiddenRequests) {
      const res = await apiFetch(path, init);
      expect(res.status, `Expected 403 for ${init.method} ${path}`).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: 'forbidden' } });
    }
  });

  it('enables credential-less CORS only for chrome-extension:// and moz-extension:// origins on /auth/me and /bookmarks', async () => {
    const token = await issueToken();
    const chromeOrigin = 'chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef';
    const firefoxOrigin = 'moz-extension://12345678-1234-4123-8123-123456789abc';

    for (const origin of [chromeOrigin, firefoxOrigin]) {
      for (const path of ['/auth/me', '/bookmarks']) {
        const preflight = await apiFetch(path, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': path === '/auth/me' ? 'GET' : 'POST',
            'Access-Control-Request-Headers': 'Authorization, Content-Type',
          },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(origin);
        expect(preflight.headers.get('Access-Control-Allow-Credentials')).toBeNull();
        expect(preflight.headers.get('Access-Control-Allow-Methods')).toContain('POST');
        expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
        expect(preflight.headers.get('Access-Control-Max-Age')).toBe('86400');
        expect(preflight.headers.get('Vary')).toContain('Origin');
      }
    }

    // Extension GET /auth/me receives CORS header on both 200 and 401
    const meOk = await apiFetch('/auth/me', {
      headers: { Origin: chromeOrigin, Authorization: `Bearer ${token}` },
    });
    expect(meOk.status).toBe(200);
    expect(meOk.headers.get('Access-Control-Allow-Origin')).toBe(chromeOrigin);
    expect(meOk.headers.get('Access-Control-Allow-Credentials')).toBeNull();

    const meBad = await apiFetch('/auth/me', {
      headers: { Origin: firefoxOrigin, Authorization: 'Bearer hmn_wrong' },
    });
    expect(meBad.status).toBe(401);
    expect(meBad.headers.get('Access-Control-Allow-Origin')).toBe(firefoxOrigin);
    expect(meBad.headers.get('Access-Control-Allow-Credentials')).toBeNull();

    // Extension POST /bookmarks returns CORS header on 400 validation error and 401 revoked token
    const badBody = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Origin: chromeOrigin,
        'Sec-Fetch-Site': 'cross-site',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: '', url: 'not-a-url' }),
    });
    expect(badBody.status).toBe(400);
    expect(badBody.headers.get('Access-Control-Allow-Origin')).toBe(chromeOrigin);

    const revokedPost = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Origin: firefoxOrigin,
        'Sec-Fetch-Site': 'cross-site',
        Authorization: 'Bearer hmn_revoked_token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Site', url: 'https://revoked.example.com' }),
    });
    expect(revokedPost.status).toBe(401);
    expect(revokedPost.headers.get('Access-Control-Allow-Origin')).toBe(firefoxOrigin);

    // Non-extension origins receive NO CORS headers and remain blocked by CSRF on writes
    const evilOrigin = 'https://evil.example.com';
    const evilPreflight = await apiFetch('/bookmarks', {
      method: 'OPTIONS',
      headers: { Origin: evilOrigin, 'Access-Control-Request-Method': 'POST' },
    });
    expect(evilPreflight.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const evilWriteWithToken = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Origin: evilOrigin,
        'Sec-Fetch-Site': 'cross-site',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Evil', url: 'https://evil.example.com' }),
    });
    expect(evilWriteWithToken.status).toBe(403);
    expect(evilWriteWithToken.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // Extension origin WITHOUT Bearer (even with valid Cookie!) is blocked by CSRF with 403
    const extCookieCsrf = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Origin: chromeOrigin,
        'Sec-Fetch-Site': 'cross-site',
        Cookie: authOnlyHeaders.Cookie,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'CookieCSRF', url: 'https://cookie-csrf.example.com' }),
    });
    expect(extCookieCsrf.status).toBe(403);
    expect(extCookieCsrf.headers.get('Access-Control-Allow-Origin')).toBe(chromeOrigin);

    // Non-extension routes like /settings never emit CORS headers even for extension origins
    const settingsPreflight = await apiFetch('/settings', {
      method: 'OPTIONS',
      headers: { Origin: chromeOrigin, 'Access-Control-Request-Method': 'GET' },
    });
    expect(settingsPreflight.headers.get('Access-Control-Allow-Origin')).toBeNull();

    // Forged Bearer from an extension origin MUST NOT bypass CSRF on /auth/login or /auth/logout
    const forgedLoginCsrf = await apiFetch('/auth/login', {
      method: 'POST',
      headers: {
        Origin: chromeOrigin,
        'Sec-Fetch-Site': 'cross-site',
        Authorization: 'Bearer hmn_forged',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ password: 'dev-password' }),
    });
    expect(forgedLoginCsrf.status).toBe(403);

    const forgedLogoutCsrf = await apiFetch('/auth/logout', {
      method: 'POST',
      headers: {
        Origin: chromeOrigin,
        'Sec-Fetch-Site': 'cross-site',
        Cookie: authOnlyHeaders.Cookie,
        Authorization: 'Bearer hmn_forged',
      },
    });
    expect(forgedLogoutCsrf.status).toBe(403);
    expect(forgedLogoutCsrf.headers.get('Set-Cookie')).toBeNull();
    expect(forgedLogoutCsrf.headers.get('Clear-Site-Data')).toBeNull();

    // Even same-origin, invalid Bearer on /auth/logout returns 401 and does NOT clear or revoke Cookie
    const sameOriginBadBearerLogout = await apiFetch('/auth/logout', {
      method: 'POST',
      headers: {
        Origin: 'https://example.com',
        Cookie: authOnlyHeaders.Cookie,
        Authorization: 'Bearer hmn_forged',
      },
    });
    expect(sameOriginBadBearerLogout.status).toBe(401);
    expect(sameOriginBadBearerLogout.headers.get('Set-Cookie')).toBeNull();
    expect(sameOriginBadBearerLogout.headers.get('Clear-Site-Data')).toBeNull();
    expect((await apiFetch('/auth/me', { headers: authOnlyHeaders })).status).toBe(200);
  });

  it('adds uncategorized bookmark with site default visibility and icon via extension token and returns 409 on duplicate', async () => {
    const token = await issueToken('Firefox Daily');
    const origin = 'moz-extension://12345678-1234-4123-8123-123456789abc';

    // Set default bookmark visibility to public
    await apiJson(
      '/settings',
      {
        method: 'PUT',
        headers: adminHeaders,
        body: JSON.stringify({ defaultBookmarkVisibility: 'public' }),
      },
      200,
    );

    const createdRes = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Origin: origin,
        'Sec-Fetch-Site': 'cross-site',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Cloudflare Docs',
        url: 'https://developers.cloudflare.com/',
      }),
    });
    expect(createdRes.status).toBe(201);
    expect(createdRes.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(createdRes.headers.get('Access-Control-Allow-Credentials')).toBeNull();

    const created = await createdRes.json<Bookmark>();
    expect(created).toMatchObject({
      title: 'Cloudflare Docs',
      url: 'https://developers.cloudflare.com/',
      categoryId: null,
      visibility: 'public',
      effectiveVisibility: 'public',
      pinned: false,
      pinnedOrder: null,
    });
    expect(created.iconProxyUrl).toBeTruthy();

    // Duplicate normalized URL in uncategorized returns 409 with CORS header
    const dupRes = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Origin: origin,
        'Sec-Fetch-Site': 'cross-site',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Cloudflare Docs Again',
        url: 'https://developers.cloudflare.com/#section',
      }),
    });
    expect(dupRes.status).toBe(409);
    expect(dupRes.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(await dupRes.json()).toMatchObject({ error: { code: 'conflict' } });
  });

  it('allows extension tokens to explicitly override visibility to private or public', async () => {
    const token = await issueToken('Chrome Work');
    const origin = 'chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef';

    // Site default is public, explicit private overrides it
    await apiJson(
      '/settings',
      {
        method: 'PUT',
        headers: adminHeaders,
        body: JSON.stringify({ defaultBookmarkVisibility: 'public' }),
      },
      200,
    );

    const privateRes = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Origin: origin,
        'Sec-Fetch-Site': 'cross-site',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Internal Admin',
        url: 'https://internal.example.com/',
        visibility: 'private',
      }),
    });
    expect(privateRes.status).toBe(201);
    expect(privateRes.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(await privateRes.json<Bookmark>()).toMatchObject({
      title: 'Internal Admin',
      categoryId: null,
      visibility: 'private',
      effectiveVisibility: 'private',
    });

    // Site default is private, explicit public overrides it
    await apiJson(
      '/settings',
      {
        method: 'PUT',
        headers: adminHeaders,
        body: JSON.stringify({ defaultBookmarkVisibility: 'private' }),
      },
      200,
    );

    const publicRes = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: {
        Origin: origin,
        'Sec-Fetch-Site': 'cross-site',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Public Guide',
        url: 'https://guide.example.com/',
        visibility: 'public',
      }),
    });
    expect(publicRes.status).toBe(201);
    expect(publicRes.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(await publicRes.json<Bookmark>()).toMatchObject({
      title: 'Public Guide',
      categoryId: null,
      visibility: 'public',
      effectiveVisibility: 'public',
    });
  });
});
