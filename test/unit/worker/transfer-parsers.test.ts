import { describe, expect, it } from 'vitest';

import { detectTransferFormat } from '../../../src/worker/transfer/detect';
import { parseHtml } from '../../../src/worker/transfer/html';
import { parseJson } from '../../../src/worker/transfer/json';

describe('transfer parsers', () => {
  it('detects JSON and Netscape HTML automatically', () => {
    expect(detectTransferFormat('a.json', '{"version":2,"bookmarks":[]}').format).toBe('json');
    expect(
      detectTransferFormat(
        'a.html',
        '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF="https://a.com">A</A></DL>',
      ).format,
    ).toBe('html');
  });

  it('parses v2 JSON cleanly, maps legacy systemKey=common and omits deprecated tag/archive/trash/isPinned fields', () => {
    const parsed = parseJson(
      JSON.stringify({
        version: 2,
        settings: {
          siteTitle: '静默玻璃屋',
          siteSubtitle: '个人与公开分享',
          defaultPalette: 'emerald',
          customPaletteColor: '#047857',
          backgroundImageUrl: 'https://cdn.example.com/bg.jpg',
          backgroundImageEnabled: true,
          bgBlur: 18,
          bgOverlayOpacity: 0.65,
          glassStrength: 'frosted',
          commonViewMode: 'compact',
          uncategorizedViewMode: 'comfortable',
          defaultCategoryVisibility: 'public',
          defaultBookmarkVisibility: 'private',
          faviconProxyEnabled: false,
          faviconProxyUrl: 'https://legacy.example.com/{domain}',
        },
        categories: [
          { name: 'Dev', slug: 'dev', visibility: 'public', sortOrder: 3, systemKey: 'common' },
        ],
        bookmarks: [
          {
            title: 'Docs',
            url: 'https://docs.example.com',
            categorySlug: 'dev',
            visibility: 'private',
            tags: ['ignored'],
            isPinned: true,
          },
        ],
      }),
    );

    expect(parsed.version).toBe(2);
    expect(parsed.settings).toEqual({
      siteTitle: '静默玻璃屋',
      siteSubtitle: '个人与公开分享',
      defaultPalette: 'emerald',
      customPaletteColor: '#047857',
      backgroundImageUrl: 'https://cdn.example.com/bg.jpg',
      backgroundImageEnabled: true,
      bgBlur: 18,
      bgOverlayOpacity: 0.65,
      glassStrength: 'frosted',
      commonViewMode: 'compact',
      uncategorizedViewMode: 'comfortable',
      defaultCategoryVisibility: 'public',
      defaultBookmarkVisibility: 'private',
      faviconProxyEnabled: false,
    });
    expect(parsed.categories?.[0]).toEqual({
      name: 'Dev',
      slug: 'dev',
      visibility: 'public',
      icon: null,
      parentSlug: null,
      sortOrder: 3,
      legacyCommon: true,
    });
    expect('systemKey' in (parsed.categories?.[0] ?? {})).toBe(false);
    expect(parsed.bookmarks[0]).toEqual({
      title: 'Docs',
      url: 'https://docs.example.com',
      visibility: 'private',
      description: undefined,
      iconUrl: null,
      categorySlug: 'dev',
      addedAt: null,
    });
  });

  it('parses v3 JSON with commonViewMode and bookmark pinned/pinnedOrder while rejecting invalid pinned fields and unsupported versions', () => {
    const parsed = parseJson(
      JSON.stringify({
        version: 3,
        settings: {
          commonViewMode: 'compact',
          uncategorizedViewMode: 'comfortable',
        },
        categories: [
          { name: 'Dev', slug: 'dev', visibility: 'public', sortOrder: 0, systemKey: 'common' },
        ],
        bookmarks: [
          {
            title: 'Pinned One',
            url: 'https://pinned.example.com',
            categorySlug: 'dev',
            visibility: 'public',
            pinned: true,
            pinnedOrder: 2,
          },
          {
            title: 'Unpinned Explicit',
            url: 'https://unpinned.example.com',
            categorySlug: null,
            visibility: 'private',
            pinned: false,
            pinnedOrder: null,
          },
        ],
      }),
    );

    expect(parsed.version).toBe(3);
    expect(parsed.settings).toEqual({
      commonViewMode: 'compact',
      uncategorizedViewMode: 'comfortable',
    });
    expect(parsed.categories?.[0]).toEqual({
      name: 'Dev',
      slug: 'dev',
      visibility: 'public',
      icon: null,
      parentSlug: null,
      sortOrder: 0,
    });
    expect(parsed.bookmarks[0]).toMatchObject({
      title: 'Pinned One',
      pinned: true,
      pinnedOrder: 2,
    });
    expect(parsed.bookmarks[1]).toMatchObject({
      title: 'Unpinned Explicit',
      pinned: false,
      pinnedOrder: null,
    });

    for (const badVersion of [0, 4, '3', null]) {
      expect(() => parseJson(JSON.stringify({ version: badVersion, bookmarks: [] }))).toThrow(
        /不支持的 JSON 备份版本/,
      );
    }
    for (const badPinned of ['true', 1, null]) {
      expect(() =>
        parseJson(
          JSON.stringify({
            version: 3,
            bookmarks: [{ url: 'https://a.example.com', pinned: badPinned }],
          }),
        ),
      ).toThrow(/置顶/);
    }
    for (const badOrder of [-1, 1.5, '0', true]) {
      expect(() =>
        parseJson(
          JSON.stringify({
            version: 3,
            bookmarks: [{ url: 'https://a.example.com', pinned: true, pinnedOrder: badOrder }],
          }),
        ),
      ).toThrow(/排序序号/);
    }
  });

  it('rejects non-object or invalid settings in JSON backups', () => {
    for (const badSettings of [
      null,
      [],
      'invalid',
      { siteTitle: '   ' },
      { defaultPalette: 'neon' },
      { backgroundImageUrl: 'javascript:alert(1)' },
      { bgBlur: 999 },
      { commonViewMode: 'grid' },
    ]) {
      expect(() =>
        parseJson(JSON.stringify({ version: 2, settings: badSettings, bookmarks: [] })),
      ).toThrow(/设置/);
    }
  });

  it('parses Netscape HTML hierarchy, descriptions, and treats a folder named 常用 as a normal root category', () => {
    const parsed = parseHtml(`<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>常用</H3>
  <DL><p>
    <DT><A HREF="https://daily.example.com">Daily</A>
  </DL><p>
  <DT><H3>Reading</H3>
  <DL><p>
    <DT><A HREF="https://example.com" ADD_DATE="1700000000">Example</A>
    <DD>Great site
  </DL><p>
</DL><p>`);

    expect(parsed.categories).toEqual([
      { name: '常用', slug: '常用', parentSlug: null },
      { name: 'Reading', slug: 'reading', parentSlug: null },
    ]);
    expect(parsed.bookmarks).toHaveLength(2);
    expect(parsed.bookmarks[0]).toMatchObject({
      title: 'Daily',
      url: 'https://daily.example.com',
      categorySlug: '常用',
    });
    expect(parsed.bookmarks[1]).toMatchObject({
      title: 'Example',
      url: 'https://example.com',
      description: 'Great site',
      categorySlug: 'reading',
    });
  });

  it('rejects malformed JSON, legacy nested category trees and invalid visibility', () => {
    expect(() => parseJson('{broken')).toThrow(/JSON 格式有误/);
    expect(() =>
      parseJson(JSON.stringify({ categories: [{ name: 'Old', children: [] }], bookmarks: [] })),
    ).toThrow(/旧分类格式已不再支持/);
    expect(() =>
      parseJson(
        JSON.stringify({
          version: 2,
          bookmarks: [{ url: 'https://a.example.com', visibility: 'secret' }],
        }),
      ),
    ).toThrow(/public 或 private/);
  });
});
