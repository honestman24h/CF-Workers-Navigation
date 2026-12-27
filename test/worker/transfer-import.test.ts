import type { ImportSummary, Settings } from '../../src/shared/api/types';

import { beforeEach, describe, expect, it } from 'vitest';

import {
  adminHeaders,
  apiFetch,
  createBookmark,
  createCategory,
  getSnapshot,
  resetDatabase,
} from './_helpers';

describe('transfer import api', () => {
  beforeEach(() => resetDatabase());

  it('round-trips v3 JSON backup via default auto format including 14 site settings, category sortOrder and bookmark pinned state', async () => {
    const customSettings: Settings = {
      siteTitle: '极简玻璃空间',
      siteSubtitle: '跨设备同步的导航站',
      defaultPalette: 'amber',
      customPaletteColor: '#b45309',
      backgroundImageUrl: 'https://cdn.example.com/wall.webp',
      backgroundImageEnabled: true,
      bgBlur: 16,
      bgOverlayOpacity: 0.55,
      glassStrength: 'clear',
      commonViewMode: 'compact',
      uncategorizedViewMode: 'compact',
      defaultCategoryVisibility: 'public',
      defaultBookmarkVisibility: 'private',
      faviconProxyEnabled: false,
    };
    expect(
      (
        await apiFetch('/settings', {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify(customSettings),
        })
      ).status,
    ).toBe(200);

    const work = await createCategory({ name: '工作', visibility: 'private' });
    const tools = await createCategory({
      name: '工具',
      parentId: work.id,
      visibility: 'public',
    });
    const design = await createCategory({ name: '设计', visibility: 'public' });
    await apiFetch('/categories/reorder', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        ids: [design.id, work.id],
      }),
    });
    await createBookmark({
      title: 'Linear',
      url: 'https://linear.app',
      categoryId: tools.id,
      visibility: 'public',
      pinned: true,
    });
    await createBookmark({
      title: 'Loose',
      url: 'https://loose.example.com',
      visibility: 'private',
      pinned: true,
    });
    await createBookmark({
      title: 'Figma',
      url: 'https://figma.com',
      categoryId: design.id,
      visibility: 'public',
    });

    const exportedRes = await apiFetch('/transfer/export?format=json', { headers: adminHeaders });
    expect(exportedRes.status).toBe(200);
    const exportedText = await exportedRes.text();

    await resetDatabase();

    const imported = await apiFetch('/transfer/import', {
      method: 'POST',
      headers: adminHeaders,
      body: exportedText,
    });
    expect(imported.status).toBe(200);
    expect(await imported.json<ImportSummary>()).toMatchObject({
      bookmarksCreated: 3,
      bookmarksSkipped: 0,
      settingsUpdated: true,
    });

    const restoredSettings = await apiFetch('/settings', { headers: adminHeaders });
    expect(restoredSettings.status).toBe(200);
    expect(await restoredSettings.json<Settings>()).toEqual(customSettings);

    const snap = await getSnapshot(adminHeaders);
    expect(snap.settings).toMatchObject({
      siteTitle: '极简玻璃空间',
      defaultPalette: 'amber',
      glassStrength: 'clear',
      commonViewMode: 'compact',
    });
    const rootSlugs = snap.categories
      .filter((c) => c.parentId === null)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((c) => c.slug);
    expect(rootSlugs).toEqual(['设计', '工作']);
    expect(snap.categories.find((c) => c.slug === '工具')?.parentId).toBe(
      snap.categories.find((c) => c.slug === '工作')?.id,
    );
    expect(snap.bookmarks.find((b) => b.title === 'Linear')).toMatchObject({
      effectiveVisibility: 'private',
      pinned: true,
      pinnedOrder: 0,
    });
    expect(snap.bookmarks.find((b) => b.title === 'Loose')).toMatchObject({
      categoryId: null,
      pinned: true,
      pinnedOrder: 1,
    });
    expect(snap.bookmarks.find((b) => b.title === 'Figma')).toMatchObject({
      pinned: false,
      pinnedOrder: null,
    });

    // strategy=update syncs explicit pinned=false while preserving pinned state when omitted
    const parsedExport = JSON.parse(exportedText) as {
      version: number;
      categories: unknown[];
      bookmarks: Array<Record<string, unknown>>;
    };
    const updateRes = await apiFetch('/transfer/import?format=json&strategy=update', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        version: 3,
        categories: parsedExport.categories,
        bookmarks: [
          // Unpin Linear explicitly
          {
            title: 'Linear Unpinned',
            url: 'https://linear.app',
            categorySlug: '工具',
            visibility: 'public',
            pinned: false,
          },
          // Omit pinned on Loose -> keeps pinned=true & pinnedOrder=1
          {
            title: 'Loose Kept Pinned',
            url: 'https://loose.example.com',
            categorySlug: null,
            visibility: 'private',
          },
        ],
      }),
    });
    expect(updateRes.status).toBe(200);
    const afterUpdate = await getSnapshot(adminHeaders);
    expect(afterUpdate.bookmarks.find((b) => b.title === 'Linear Unpinned')).toMatchObject({
      pinned: false,
      pinnedOrder: null,
    });
    expect(afterUpdate.bookmarks.find((b) => b.title === 'Loose Kept Pinned')).toMatchObject({
      pinned: true,
      pinnedOrder: 1,
    });
  });

  it('rejects invalid settings with 400 and zero writes to categories, bookmarks, or settings', async () => {
    const beforeSettings = await (
      await apiFetch('/settings', { headers: adminHeaders })
    ).json<Settings>();

    for (const badSettings of [
      { backgroundImageUrl: 'javascript:alert(1)' },
      { bgBlur: 999 },
      { defaultPalette: 'invalid' },
    ]) {
      const res = await apiFetch('/transfer/import', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          version: 2,
          settings: badSettings,
          categories: [{ name: 'ShouldNotExist', slug: 'should-not-exist', visibility: 'public' }],
          bookmarks: [{ title: 'Nope', url: 'https://nope.example.com' }],
        }),
      });
      expect(res.status).toBe(400);
      const errBody = await res.json<{ error: { code: string; message: string } }>();
      expect(errBody.error.code).toBe('validation_error');
      expect(errBody.error.message).toContain('站点设置');
    }

    const snap = await getSnapshot(adminHeaders);
    expect(snap.categories).toHaveLength(0);
    expect(snap.bookmarks).toHaveLength(0);
    const afterSettings = await (
      await apiFetch('/settings', { headers: adminHeaders })
    ).json<Settings>();
    expect(afterSettings).toEqual(beforeSettings);
  });

  it('imports v2 JSON, skips duplicates in same category and uncategorized, and supports update strategy', async () => {
    const payload = {
      version: 2,
      categories: [{ name: 'Dev', slug: 'dev', visibility: 'public', parentSlug: null }],
      bookmarks: [
        {
          title: 'Workers',
          url: 'https://workers.cloudflare.com/',
          categorySlug: 'dev',
          visibility: 'public',
        },
        {
          title: 'Workers Dup',
          url: 'https://WORKERS.CLOUDFLARE.COM',
          categorySlug: 'dev',
          visibility: 'public',
        },
        {
          title: 'Loose',
          url: 'https://loose.example.com/',
          categorySlug: null,
          visibility: 'private',
        },
        {
          title: 'Loose Dup',
          url: 'https://LOOSE.EXAMPLE.COM',
          categorySlug: null,
          visibility: 'private',
        },
      ],
    };

    const first = await apiFetch('/transfer/import?format=auto', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(200);
    expect(await first.json<ImportSummary>()).toMatchObject({
      bookmarksCreated: 2,
      bookmarksSkipped: 2,
      bookmarksUpdated: 0,
    });

    const updated = await apiFetch('/transfer/import?format=json&strategy=update', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        ...payload,
        bookmarks: [{ ...payload.bookmarks[0], title: 'CF Workers Updated' }],
      }),
    });
    expect(updated.status).toBe(200);
    expect(await updated.json<ImportSummary>()).toMatchObject({
      bookmarksCreated: 0,
      bookmarksUpdated: 1,
    });

    const snap = await getSnapshot(adminHeaders);
    expect(snap.bookmarks.find((b) => b.url.includes('workers.cloudflare.com'))?.title).toBe(
      'CF Workers Updated',
    );
  });

  it('rejects broken references and cycles with 400 and zero writes', async () => {
    const missingRef = await apiFetch('/transfer/import?format=json', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        version: 2,
        categories: [{ name: 'Orphan', slug: 'orphan', parentSlug: 'does-not-exist' }],
        bookmarks: [{ title: 'A', url: 'https://a.example.com', categorySlug: 'orphan' }],
      }),
    });
    expect(missingRef.status).toBe(400);

    const cycle = await apiFetch('/transfer/import?format=json', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        version: 2,
        categories: [
          { name: 'A', slug: 'a', parentSlug: 'b' },
          { name: 'B', slug: 'b', parentSlug: 'a' },
        ],
        bookmarks: [{ title: 'X', url: 'https://x.example.com' }],
      }),
    });
    expect(cycle.status).toBe(400);

    const snap = await getSnapshot(adminHeaders);
    expect(snap.bookmarks).toHaveLength(0);
    expect(snap.categories).toHaveLength(0);
  });

  it('flattens deep Netscape HTML folders to two levels and keeps imported records private', async () => {
    await createCategory({ name: 'Existing', visibility: 'public' });
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>L1</H3>
  <DL><p>
    <DT><H3>L2</H3>
    <DL><p>
      <DT><H3>L3</H3>
      <DL><p>
        <DT><A HREF="https://deep.example.com">Deep Link</A>
      </DL><p>
    </DL><p>
  </DL><p>
</DL><p>`;

    const res = await apiFetch('/transfer/import?format=auto', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'text/html' },
      body: html,
    });
    expect(res.status).toBe(200);
    expect(await res.json<ImportSummary>()).toMatchObject({
      categoriesFlattened: 1,
      bookmarksCreated: 1,
    });

    const admin = await getSnapshot(adminHeaders);
    const l1 = admin.categories.find((c) => c.slug === 'l1')!;
    const l3 = admin.categories.find((c) => c.slug === 'l3')!;
    expect(l3.parentId).toBe(l1.id);
    expect(admin.bookmarks.find((b) => b.title === 'Deep Link')?.visibility).toBe('private');
    expect((await getSnapshot()).bookmarks).toHaveLength(0);
  });

  it('losslessly migrates legacy v1 and v2 JSON backups with old common category into pinned references, solidifies privacy and backfills commonViewMode', async () => {
    // Pre-existing bookmark in DB to verify dedupe & pinning onto earliest existing entity
    const existingCat = await createCategory({ name: '研发', visibility: 'public' });
    const existingBm = await createBookmark({
      title: 'Existing Repo',
      url: 'https://existing-repo.example.com',
      categoryId: existingCat.id,
      visibility: 'public',
    });

    const legacyV2 = {
      version: 2,
      categories: [
        {
          name: '我的常用',
          slug: 'pinned-old',
          parentSlug: null,
          visibility: 'private',
          viewMode: 'compact',
          systemKey: 'common',
        },
        {
          name: '残留子分类',
          slug: 'legacy-sub',
          parentSlug: 'pinned-old',
          visibility: 'public',
        },
        { name: '前端', slug: 'frontend', parentSlug: null, visibility: 'public' },
      ],
      bookmarks: [
        {
          title: 'Only Common',
          url: 'https://only-common.example.com',
          categorySlug: 'pinned-old',
          visibility: 'public',
          sortOrder: 0,
        },
        {
          title: 'Existing Copy',
          url: 'https://existing-repo.example.com/',
          categorySlug: 'pinned-old',
          visibility: 'public',
          sortOrder: 1,
        },
        {
          title: 'GitHub Copy',
          url: 'https://github.com',
          categorySlug: 'pinned-old',
          visibility: 'public',
          sortOrder: 2,
        },
        {
          title: 'GitHub',
          url: 'https://github.com/',
          categorySlug: 'frontend',
          visibility: 'public',
        },
        {
          title: 'Sub Bookmark',
          url: 'https://sub.example.com',
          categorySlug: 'legacy-sub',
          visibility: 'public',
        },
      ],
    };

    const v2Res = await apiFetch('/transfer/import?format=json', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify(legacyV2),
    });
    expect(v2Res.status).toBe(200);
    expect(await v2Res.json<ImportSummary>()).toMatchObject({
      categoriesFlattened: 1,
      bookmarksCreated: 3,
      bookmarksUpdated: 1,
      bookmarksSkipped: 1,
      settingsUpdated: true,
    });

    const snap = await getSnapshot(adminHeaders);
    // Legacy common category is NOT created; promoted child is private root; commonViewMode backfilled
    expect(snap.categories.some((c) => c.slug === 'pinned-old' || c.slug === 'common')).toBe(false);
    expect(snap.categories.find((c) => c.name === '残留子分类')).toMatchObject({
      parentId: null,
      visibility: 'private',
    });
    expect(snap.settings.commonViewMode).toBe('compact');

    // Pinned order matches legacy common order: Only Common (0), Existing Repo (1), GitHub (2)
    const pinned = snap.bookmarks
      .filter((b) => b.pinned)
      .sort((a, b) => (a.pinnedOrder ?? 0) - (b.pinnedOrder ?? 0));
    expect(
      pinned.map((b) => ({
        title: b.title,
        categoryId: b.categoryId,
        visibility: b.visibility,
        pinnedOrder: b.pinnedOrder,
      })),
    ).toEqual([
      { title: 'Only Common', categoryId: null, visibility: 'private', pinnedOrder: 0 },
      { title: 'Existing Repo', categoryId: existingCat.id, visibility: 'public', pinnedOrder: 1 },
      {
        title: 'GitHub',
        categoryId: snap.categories.find((c) => c.slug === 'frontend')!.id,
        visibility: 'public',
        pinnedOrder: 2,
      },
    ]);
    expect(snap.bookmarks.find((b) => b.id === existingBm.id)?.pinned).toBe(true);
    expect(snap.bookmarks.filter((b) => b.url.startsWith('https://github.com'))).toHaveLength(1);
    expect(snap.bookmarks.find((b) => b.title === 'Sub Bookmark')?.effectiveVisibility).toBe(
      'private',
    );

    // Also test legacy v1 backup identified solely by top-level slug='common'
    await resetDatabase();
    const legacyV1 = {
      version: 1,
      categories: [
        {
          name: '常用',
          slug: 'common',
          parentSlug: null,
          visibility: 'public',
          viewMode: 'compact',
        },
      ],
      bookmarks: [
        {
          title: 'V1 Fav',
          url: 'https://v1-fav.example.com',
          categorySlug: 'common',
          visibility: 'public',
        },
      ],
    };
    const v1Res = await apiFetch('/transfer/import?format=json', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify(legacyV1),
    });
    expect(v1Res.status).toBe(200);
    const v1Snap = await getSnapshot(adminHeaders);
    expect(v1Snap.categories).toEqual([]);
    expect(v1Snap.settings.commonViewMode).toBe('compact');
    expect(v1Snap.bookmarks).toHaveLength(1);
    expect(v1Snap.bookmarks[0]).toMatchObject({
      title: 'V1 Fav',
      categoryId: null,
      visibility: 'public',
      pinned: true,
      pinnedOrder: 0,
    });
  });

  it('round-trips cross-parent same-name subcategories via HTML without duplicating pinned bookmarks and treats a browser folder named 常用 as a normal root category', async () => {
    const frontend = await createCategory({ name: '前端', visibility: 'public' });
    const backend = await createCategory({ name: '后端', visibility: 'public' });
    const feTools = await createCategory({
      name: '工具',
      parentId: frontend.id,
      visibility: 'public',
    });
    const beTools = await createCategory({
      name: '工具',
      parentId: backend.id,
      visibility: 'public',
    });

    await createBookmark({
      title: 'GitHub',
      url: 'https://github.com',
      categoryId: feTools.id,
      visibility: 'public',
      pinned: true,
    });
    await createBookmark({
      title: 'Docker',
      url: 'https://docker.com',
      categoryId: beTools.id,
      visibility: 'public',
    });

    const exportedHtml = await (
      await apiFetch('/transfer/export?format=html', { headers: adminHeaders })
    ).text();
    expect(exportedHtml).not.toContain('<DT><H3>常用</H3>');
    expect(exportedHtml.match(/https:\/\/github\.com/g)).toHaveLength(1);

    // HTML roundtrip preserves cross-parent same-name folders cleanly
    await resetDatabase();
    const htmlImport = await apiFetch('/transfer/import?format=html', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'text/html' },
      body: exportedHtml,
    });
    expect(htmlImport.status).toBe(200);
    const afterHtml = await getSnapshot(adminHeaders);
    const htmlFrontend = afterHtml.categories.find(
      (c) => c.name === '前端' && c.parentId === null,
    )!;
    const htmlBackend = afterHtml.categories.find((c) => c.name === '后端' && c.parentId === null)!;
    const htmlFeTools = afterHtml.categories.find(
      (c) => c.name === '工具' && c.parentId === htmlFrontend.id,
    )!;
    const htmlBeTools = afterHtml.categories.find(
      (c) => c.name === '工具' && c.parentId === htmlBackend.id,
    )!;
    expect(htmlFeTools).toBeDefined();
    expect(htmlBeTools).toBeDefined();
    expect(afterHtml.bookmarks.filter((b) => b.url === 'https://github.com')).toHaveLength(1);
    expect(
      afterHtml.bookmarks.some(
        (b) => b.categoryId === htmlFeTools.id && b.url === 'https://github.com',
      ),
    ).toBe(true);
    expect(
      afterHtml.bookmarks.some(
        (b) => b.categoryId === htmlBeTools.id && b.url === 'https://docker.com',
      ),
    ).toBe(true);

    // Re-importing the exact same HTML is idempotent
    const htmlReimport = await apiFetch('/transfer/import?format=html', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'text/html' },
      body: exportedHtml,
    });
    expect(htmlReimport.status).toBe(200);
    expect(await htmlReimport.json<ImportSummary>()).toMatchObject({
      bookmarksCreated: 0,
      bookmarksSkipped: 2,
    });

    // Importing a browser HTML file that happens to contain a folder named 「常用」 treats it as a regular root category
    await resetDatabase();
    const browserHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>常用</H3>
  <DL><p>
    <DT><A HREF="https://browser-fav.example.com">Browser Fav</A>
  </DL><p>
</DL><p>`;
    const browserImport = await apiFetch('/transfer/import?format=html', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'text/html' },
      body: browserHtml,
    });
    expect(browserImport.status).toBe(200);
    const browserSnap = await getSnapshot(adminHeaders);
    const normalCommon = browserSnap.categories.find((c) => c.name === '常用')!;
    expect(normalCommon).toMatchObject({ name: '常用', slug: '常用', parentId: null });
    expect(browserSnap.bookmarks[0]).toMatchObject({
      title: 'Browser Fav',
      categoryId: normalCommon.id,
      pinned: false,
      pinnedOrder: null,
    });
  });

  it('imports >15 categories and >15 bookmarks (including pinned fields) in one request without exceeding D1 bound parameter limits', async () => {
    const categories = [
      ...Array.from({ length: 20 }, (_, i) => ({
        name: `批量一级-${i + 1}`,
        slug: `bulk-root-${i + 1}`,
        parentSlug: null,
        visibility: 'public' as const,
        viewMode: i % 2 === 0 ? ('compact' as const) : ('comfortable' as const),
        sortOrder: i + 1,
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        name: `批量子级-${i + 1}`,
        slug: `bulk-child-${i + 1}`,
        parentSlug: `bulk-root-${(i % 20) + 1}`,
        visibility: 'public' as const,
        sortOrder: 0,
      })),
    ];
    const bookmarks = Array.from({ length: 25 }, (_, i) => ({
      title: `批量书签-${i + 1}`,
      url: `https://bulk-${i + 1}.example.com`,
      categorySlug: `bulk-child-${(i % 20) + 1}`,
      visibility: 'public' as const,
      ...(i < 12 ? { pinned: true, pinnedOrder: i } : {}),
    }));

    const res = await apiFetch('/transfer/import?format=json', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ version: 3, categories, bookmarks }),
    });
    expect(res.status).toBe(200);
    expect(await res.json<ImportSummary>()).toMatchObject({
      bookmarksCreated: 25,
      bookmarksSkipped: 0,
    });

    const snap = await getSnapshot(adminHeaders);
    // 20 roots + 20 children
    expect(snap.categories).toHaveLength(40);
    expect(snap.bookmarks).toHaveLength(25);
    expect(snap.bookmarks.filter((b) => b.pinned)).toHaveLength(12);
  });
});
