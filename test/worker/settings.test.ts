import type { Settings } from '../../src/shared/api/types';

import { beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { adminHeaders, apiFetch, apiJson, resetDatabase } from './_helpers';

describe('settings api', () => {
  beforeEach(() => resetDatabase());

  it('returns all 14 default settings without obsolete faviconProxyUrl', async () => {
    const json = await apiJson<Settings>('/settings', { headers: adminHeaders });

    expect(json).toEqual(DEFAULT_SETTINGS);
    expect(Object.keys(json)).toHaveLength(14);
    expect(json.commonViewMode).toBe('comfortable');
    expect(json).not.toHaveProperty('faviconProxyUrl');
  });

  it('updates and persists site card, appearance, glass strength and default policies', async () => {
    const updated = await apiJson<Settings>('/settings', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        siteTitle: '我的液态玻璃导航',
        siteSubtitle: '简洁、高速、私人与公开兼备',
        defaultPalette: 'custom',
        customPaletteColor: '#0284C7',
        backgroundImageUrl: 'https://example.com/wallpaper.jpg',
        backgroundImageEnabled: true,
        bgBlur: 20,
        bgOverlayOpacity: 0.62,
        glassStrength: 'frosted',
        commonViewMode: 'compact',
        uncategorizedViewMode: 'compact',
        defaultCategoryVisibility: 'private',
        defaultBookmarkVisibility: 'private',
        faviconProxyEnabled: false,
      }),
    });

    expect(updated).toEqual({
      siteTitle: '我的液态玻璃导航',
      siteSubtitle: '简洁、高速、私人与公开兼备',
      defaultPalette: 'custom',
      customPaletteColor: '#0284c7',
      backgroundImageUrl: 'https://example.com/wallpaper.jpg',
      backgroundImageEnabled: true,
      bgBlur: 20,
      bgOverlayOpacity: 0.62,
      glassStrength: 'frosted',
      commonViewMode: 'compact',
      uncategorizedViewMode: 'compact',
      defaultCategoryVisibility: 'private',
      defaultBookmarkVisibility: 'private',
      faviconProxyEnabled: false,
    });

    const persisted = await apiJson<Settings>('/settings', { headers: adminHeaders });
    expect(persisted).toEqual(updated);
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

  it('rejects invalid site card, appearance, policy fields and empty/obsolete-only updates', async () => {
    const badPayloads: unknown[] = [
      {},
      { faviconProxyUrl: 'https://icons.duckduckgo.com/ip3/{domain}.ico' },
      { siteTitle: '' },
      { siteTitle: '   ' },
      { siteTitle: 'a'.repeat(61) },
      { siteSubtitle: 'b'.repeat(141) },
      { defaultPalette: 'violet' },
      { customPaletteColor: 'not-a-hex' },
      { bgBlur: -1 },
      { bgBlur: 33 },
      { bgBlur: 12.5 },
      { bgOverlayOpacity: 0.1 },
      { bgOverlayOpacity: 0.99 },
      { glassStrength: 'opaque' },
      { commonViewMode: 'grid' },
      { uncategorizedViewMode: 'grid' },
      { backgroundImageUrl: 'not-a-url' },
      { backgroundImageUrl: 'ftp://example.com/wallpaper.jpg' },
    ];

    for (const payload of badPayloads) {
      const response = await apiFetch('/settings', {
        method: 'PUT',
        headers: adminHeaders,
        body: JSON.stringify(payload),
      });
      expect(response.status, `payload ${JSON.stringify(payload)} should be 400`).toBe(400);
    }
  });

  it('uses built-in favicon source for standalone favicon requests and honors faviconProxyEnabled', async () => {
    const preview = await apiJson(
      '/bookmarks/favicon?url=https%3A%2F%2Fdevelopers.cloudflare.com%2Fworkers',
      { headers: adminHeaders },
    );

    expect(preview).toEqual({
      url: 'https://developers.cloudflare.com/workers',
      iconUrl: 'https://www.google.com/s2/favicons?domain=developers.cloudflare.com&sz=64',
      iconProxyUrl: expect.stringMatching(
        /^\/api\/v1\/icons\/proxy\?scope=private&d=developers\.cloudflare\.com&pv=[0-9a-f]{8}&sig=/,
      ),
      source: 'proxy',
    });

    await apiJson<Settings>('/settings', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ faviconProxyEnabled: false }),
    });

    const disabled = await apiJson(
      '/bookmarks/favicon?url=https%3A%2F%2Fdevelopers.cloudflare.com%2Fworkers',
      { headers: adminHeaders },
    );
    expect(disabled).toEqual({
      url: 'https://developers.cloudflare.com/workers',
      iconUrl: '',
      iconProxyUrl: null,
      source: 'none',
    });
  });
});
