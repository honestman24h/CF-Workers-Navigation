import type { TransferData } from '../../src/worker/transfer/types';

import { beforeEach, describe, expect, it } from 'vitest';

import { adminHeaders, apiFetch, createBookmark, createCategory, resetDatabase } from './_helpers';

describe('transfer export api', () => {
  beforeEach(() => resetDatabase());

  it('exports v3 JSON with full 14 site settings, real categories without systemKey, and bookmark pinned/pinnedOrder', async () => {
    const customSettings = {
      siteTitle: '静默玻璃屋',
      siteSubtitle: '个人与公开分享导航',
      defaultPalette: 'emerald',
      customPaletteColor: '#047857',
      backgroundImageUrl: 'https://cdn.example.com/bg.jpg',
      backgroundImageEnabled: true,
      bgBlur: 20,
      bgOverlayOpacity: 0.6,
      glassStrength: 'frosted',
      commonViewMode: 'compact',
      uncategorizedViewMode: 'compact',
      defaultCategoryVisibility: 'public',
      defaultBookmarkVisibility: 'private',
      faviconProxyEnabled: false,
    };
    const settingsRes = await apiFetch('/settings', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify(customSettings),
    });
    expect(settingsRes.status).toBe(200);

    const parent = await createCategory({ name: '工作', visibility: 'private' });
    const child = await createCategory({ name: '工具', parentId: parent.id, visibility: 'public' });
    await createBookmark({
      title: 'Linear',
      url: 'https://linear.app',
      description: 'Issue tracker',
      categoryId: child.id,
      visibility: 'public',
      pinned: true,
    });
    await createBookmark({
      title: 'Loose',
      url: 'https://loose.example.com',
      visibility: 'private',
    });

    const prepare = await apiFetch('/transfer/export/prepare?format=json', {
      headers: adminHeaders,
    });
    expect(prepare.status).toBe(200);

    const res = await apiFetch('/transfer/export?format=json', { headers: adminHeaders });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(res.headers.get('Content-Security-Policy')).toBe('sandbox');
    expect(res.headers.get('Content-Disposition')).toMatch(
      /^attachment; filename="nav-export-\d{8}\.json"$/,
    );

    const payload = (await res.json()) as TransferData;
    expect(payload.version).toBe(3);
    expect(typeof payload.exportedAt).toBe('string');
    expect(payload.settings).toEqual(customSettings);
    expect(Object.keys(payload.settings ?? {})).toHaveLength(14);
    expect('faviconProxyUrl' in (payload.settings ?? {})).toBe(false);
    expect(payload.categories).toHaveLength(2);
    expect(payload.categories?.find((c) => c.slug === '工具')).toMatchObject({
      parentSlug: '工作',
      visibility: 'public',
      sortOrder: child.sortOrder,
    });
    expect(payload.categories?.find((c) => c.slug === '工作')).toMatchObject({
      parentSlug: null,
      visibility: 'private',
      sortOrder: parent.sortOrder,
    });
    expect(payload.categories?.some((c) => c.slug === 'common')).toBe(false);
    expect(payload.categories?.every((c) => !('systemKey' in c))).toBe(true);
    expect(payload.bookmarks).toHaveLength(2);
    const linear = payload.bookmarks.find((b) => b.title === 'Linear')!;
    const loose = payload.bookmarks.find((b) => b.title === 'Loose')!;
    expect(linear).toMatchObject({ pinned: true, pinnedOrder: 0 });
    expect('pinned' in loose).toBe(false);
    expect('pinnedOrder' in loose).toBe(false);
    for (const bm of payload.bookmarks) {
      expect('tags' in bm).toBe(false);
      expect('archivedAt' in bm).toBe(false);
      expect('deletedAt' in bm).toBe(false);
    }
  });

  it('exports Netscape HTML preserving real folder hierarchy and uncategorized without duplicating a 常用 folder for pinned bookmarks', async () => {
    const root = await createCategory({ name: 'Dev' });
    await createBookmark({
      title: 'MDN',
      url: 'https://developer.mozilla.org',
      description: 'Web docs',
      categoryId: root.id,
      pinned: true,
    });
    await createBookmark({ title: 'Loose', url: 'https://loose.example.com', pinned: true });

    const res = await apiFetch('/transfer/export?format=html', { headers: adminHeaders });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(res.headers.get('Content-Security-Policy')).toBe('sandbox');
    const html = await res.text();
    expect(html).toContain('<!DOCTYPE NETSCAPE-Bookmark-file-1>');
    expect(html).toContain('<DT><H3>Dev</H3>');
    expect(html).toContain('HREF="https://developer.mozilla.org"');
    expect(html).toContain('<DD>Web docs');
    expect(html).toContain('<DT><H3>未分类</H3>');
    expect(html).not.toContain('<DT><H3>常用</H3>');
    expect(html.match(/https:\/\/developer\.mozilla\.org/g)).toHaveLength(1);
    expect(html.match(/https:\/\/loose\.example\.com/g)).toHaveLength(1);
  });

  it('rejects auto format for export', async () => {
    expect((await apiFetch('/transfer/export?format=auto', { headers: adminHeaders })).status).toBe(
      400,
    );
    expect(
      (await apiFetch('/transfer/export/prepare?format=auto', { headers: adminHeaders })).status,
    ).toBe(400);
  });
});
