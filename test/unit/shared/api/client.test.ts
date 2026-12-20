import { describe, expect, it, vi } from 'vitest';

import { createApiClient } from '@shared/api/client';

describe('nav shared api client', () => {
  it('logs in using only the password', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const client = createApiClient({ baseUrl: 'https://nav.example.com', fetch });

    await client.login('password');

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://nav.example.com/api/v1/auth/login');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ password: 'password' });
  });

  it('fetches the unified snapshot and forwards Authorization and AbortSignal', async () => {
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
      getToken: () => 'secret',
      fetch,
    });
    const controller = new AbortController();

    await client.getSnapshot(controller.signal);

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://nav.example.com/api/v1/snapshot');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer secret');
    expect(init?.signal).toBe(controller.signal);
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
      getToken: () => 'secret',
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

  it('returns null on 204 empty responses and omits Authorization when token is empty', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const client = createApiClient({
      baseUrl: 'https://nav.example.com',
      getToken: () => '',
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
