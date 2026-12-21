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

  it('parses v2 JSON cleanly and omits deprecated tag/archive/trash/isPinned fields', () => {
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
      systemKey: 'common',
    });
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

  it('rejects non-object or invalid settings in JSON backups', () => {
    for (const badSettings of [
      null,
      [],
      'invalid',
      { siteTitle: '   ' },
      { defaultPalette: 'neon' },
      { backgroundImageUrl: 'javascript:alert(1)' },
      { bgBlur: 999 },
    ]) {
      expect(() =>
        parseJson(JSON.stringify({ version: 2, settings: badSettings, bookmarks: [] })),
      ).toThrow(/设置/);
    }
  });

  it('parses Netscape HTML hierarchy and descriptions', () => {
    const parsed = parseHtml(`<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>Reading</H3>
  <DL><p>
    <DT><A HREF="https://example.com" ADD_DATE="1700000000">Example</A>
    <DD>Great site
  </DL><p>
</DL><p>`);

    expect(parsed.categories).toEqual([{ name: 'Reading', slug: 'reading', parentSlug: null }]);
    expect(parsed.bookmarks).toHaveLength(1);
    expect(parsed.bookmarks[0]).toMatchObject({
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
