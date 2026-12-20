import type { Settings } from '../../src/shared/api/types';

import { beforeEach, describe, expect, it } from 'vitest';

import { adminHeaders, apiFetch, apiJson, resetDatabase } from './_helpers';

describe('settings api', () => {
  beforeEach(() => resetDatabase());

  it('returns default settings', async () => {
    const json = await apiJson<Settings>('/settings', { headers: adminHeaders });

    expect(json).toMatchObject({
      defaultCategoryVisibility: 'public',
      defaultBookmarkVisibility: 'public',
      faviconProxyEnabled: true,
      backgroundImageUrl: '',
      backgroundImageEnabled: false,
    });
    expect(json.faviconProxyUrl).toContain('{domain}');
  });

  it('updates and persists favicon proxy settings across requests', async () => {
    const updated = await apiJson<Settings>('/settings', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        faviconProxyUrl: 'https://icons.duckduckgo.com/ip3/{domain}.ico',
        faviconProxyEnabled: false,
      }),
    });

    expect(updated.faviconProxyUrl).toBe('https://icons.duckduckgo.com/ip3/{domain}.ico');
    expect(updated.faviconProxyEnabled).toBe(false);

    const persisted = await apiJson<Settings>('/settings', { headers: adminHeaders });
    expect(persisted.faviconProxyUrl).toBe('https://icons.duckduckgo.com/ip3/{domain}.ico');
    expect(persisted.faviconProxyEnabled).toBe(false);
  });

  it('persists and clears background image settings', async () => {
    await apiJson<Settings>('/settings', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        backgroundImageUrl: 'https://example.com/wallpaper.jpg',
        backgroundImageEnabled: true,
      }),
    });

    const persisted = await apiJson<Settings>('/settings', { headers: adminHeaders });
    expect(persisted.backgroundImageUrl).toBe('https://example.com/wallpaper.jpg');
    expect(persisted.backgroundImageEnabled).toBe(true);

    await apiJson<Settings>('/settings', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ backgroundImageUrl: '', backgroundImageEnabled: false }),
    });

    const cleared = await apiJson<Settings>('/settings', { headers: adminHeaders });
    expect(cleared.backgroundImageUrl).toBe('');
    expect(cleared.backgroundImageEnabled).toBe(false);
  });

  it('rejects invalid background image url, unsafe favicon url, and empty updates', async () => {
    expect(
      (
        await apiFetch('/settings', {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({ backgroundImageUrl: 'not-a-url' }),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await apiFetch('/settings', {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({ backgroundImageUrl: 'ftp://example.com/wallpaper.jpg' }),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await apiFetch('/settings', {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({ faviconProxyUrl: 'https://example.com/favicon.ico' }),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await apiFetch('/settings', {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({ faviconProxyUrl: 'javascript:alert({domain})' }),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await apiFetch('/settings', {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(400);
  });

  it('uses the configured tool for standalone favicon requests', async () => {
    await apiJson<Settings>('/settings', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        faviconProxyUrl: 'https://icons.duckduckgo.com/ip3/{domain}.ico',
        faviconProxyEnabled: true,
      }),
    });

    const preview = await apiJson(
      '/bookmarks/favicon?url=https%3A%2F%2Fdevelopers.cloudflare.com%2Fworkers',
      { headers: adminHeaders },
    );

    expect(preview).toEqual({
      url: 'https://developers.cloudflare.com/workers',
      iconUrl: 'https://icons.duckduckgo.com/ip3/developers.cloudflare.com.ico',
      iconProxyUrl: expect.stringMatching(
        /^\/api\/v1\/icons\/proxy\?scope=private&d=developers\.cloudflare\.com&pv=[0-9a-f]{8}&sig=/,
      ),
      source: 'proxy',
    });
  });
});
