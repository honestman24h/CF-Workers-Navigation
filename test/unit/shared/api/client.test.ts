import { describe, expect, it, vi } from 'vitest';

import { createApiClient } from '@shared/api/client';

describe('nav shared api client', () => {
  it('logs in using password and explicit persistent flag', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const client = createApiClient({ baseUrl: 'https://nav.example.com', fetch });

    await client.login('password');
    await client.login('password', true);

    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://nav.example.com/api/v1/auth/login');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ password: 'password', persistent: false });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({
      password: 'password',
      persistent: true,
    });
  });

  it('always fetches fresh snapshots without any memory TTL cache', async () => {
    const first = {
      authed: false,
      persistent: false,
      settings: { backgroundImageUrl: '', backgroundImageEnabled: false },
      categories: [],
      bookmarks: [{ id: 1, title: 'V1' }],
    };
    const second = { ...first, bookmarks: [{ id: 1, title: 'V2' }] };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(first), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Nav-Authenticated': 'false' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(second), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Nav-Authenticated': 'false' },
        }),
      );
    const client = createApiClient({ baseUrl: 'https://nav.example.com', fetch });

    await expect(client.getSnapshot()).resolves.toEqual(first);
    await expect(client.getSnapshot()).resolves.toEqual(second);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('fetches the unified snapshot and forwards AbortSignal without Bearer Authorization headers', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          authed: false,
          persistent: false,
          settings: { backgroundImageUrl: '', backgroundImageEnabled: false },
          categories: [],
          bookmarks: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const client = createApiClient({
      baseUrl: 'https://nav.example.com/',
      fetch,
    });
    const controller = new AbortController();

    await client.getSnapshot(controller.signal);

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://nav.example.com/api/v1/snapshot');
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
    expect(init?.signal).toBe(controller.signal);
  });

  it('lists sessions with audit fields and supports single and bulk revocation', async () => {
    const sessions = [
      {
        id: 'sess-1',
        userAgent: 'Chrome/143',
        ip: '203.0.113.10',
        location: 'US · California · San Francisco',
        createdAt: 1760000000,
        lastSeenAt: 1760000300,
        expiresAt: 1760604800,
        persistent: true,
        current: true,
      },
    ];
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(sessions), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = createApiClient({ baseUrl: 'https://nav.example.com', fetch });

    await expect(client.getAuthSessions()).resolves.toEqual(sessions);
    await expect(client.revokeAuthSession('sess/2')).resolves.toBeNull();
    await expect(client.revokeOtherAuthSessions()).resolves.toBeNull();

    expect(fetch.mock.calls[0]?.[0]).toBe('https://nav.example.com/api/v1/auth/sessions');
    expect(fetch.mock.calls[1]?.[0]).toBe('https://nav.example.com/api/v1/auth/sessions/sess%2F2');
    expect(fetch.mock.calls[1]?.[1]?.method).toBe('DELETE');
    expect(fetch.mock.calls[2]?.[0]).toBe('https://nav.example.com/api/v1/auth/sessions');
    expect(fetch.mock.calls[2]?.[1]?.method).toBe('DELETE');
  });

  it('builds a standalone favicon request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          url: 'https://example.com/path',
          iconUrl: 'https://icons.example.com/example.com.ico',
          source: 'proxy',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const client = createApiClient({ baseUrl: 'https://nav.example.com', fetch });

    await client.getFavicon('https://example.com/path');

    expect(fetch.mock.calls[0]?.[0]).toBe(
      'https://nav.example.com/api/v1/bookmarks/favicon?url=https%3A%2F%2Fexample.com%2Fpath',
    );
  });

  it('builds a reorderBookmarks request', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const client = createApiClient({
      baseUrl: 'https://nav.example.com',
      fetch,
    });

    await client.reorderBookmarks([3, 1, 2]);

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://nav.example.com/api/v1/bookmarks/reorder');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ ids: [3, 1, 2] }));
  });

  it('normalizes error responses at the shared seam', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'forbidden', message: 'No access' } }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const client = createApiClient({ fetch });

    await expect(client.getSnapshot()).rejects.toMatchObject({
      status: 403,
      code: 'forbidden',
      message: 'No access',
    });
  });

  it('returns null on 204 empty responses', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const client = createApiClient({
      baseUrl: 'https://nav.example.com',
      fetch,
    });

    await expect(client.reorderBookmarks([1, 2])).resolves.toBeNull();
    const [, init] = fetch.mock.calls[0];
    const headers = new Headers(init?.headers);
    expect(headers.has('Authorization')).toBe(false);
    expect(headers.get('Content-Type')).toBe('application/json');
  });

  it('falls back to a generic ApiError message on non-JSON error pages', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response('<html><body>502 Bad Gateway</body></html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }),
    );
    const client = createApiClient({ fetch });

    await expect(client.getSnapshot()).rejects.toMatchObject({
      name: 'ApiError',
      status: 502,
      message: 'Request failed',
    });
  });
});
