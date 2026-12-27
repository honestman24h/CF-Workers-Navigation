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

  it('round-trips v2 JSON backup via default auto format including site settings and category sortOrder', async () => {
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
        ids: [
          design.id,
          work.id,
          (await getSnapshot(adminHeaders)).categories.find((c) => c.slug === 'common')!.id,
        ],
      }),
    });
    await createBookmark({
      title: 'Linear',
      url: 'https://linear.app',
      categoryId: tools.id,
      visibility: 'public',
    });
    await createBookmark({
      title: 'Loose',
      url: 'https://loose.example.com',
      visibility: 'private',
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
      bookmarksCreated: 2,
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
    });
    const rootSlugs = snap.categories
      .filter((c) => c.parentId === null)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((c) => c.slug);
    expect(rootSlugs).toEqual(['common', '设计', '工作']);
    expect(snap.categories.find((c) => c.slug === '工具')?.parentId).toBe(
      snap.categories.find((c) => c.slug === '工作')?.id,
    );
    expect(snap.bookmarks.find((b) => b.title === 'Linear')?.effectiveVisibility).toBe('private');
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
    expect(snap.categories).toHaveLength(1);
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
    expect(snap.categories).toHaveLength(1);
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

  it('round-trips cross-parent same-name subcategories, duplicate URLs in 常用, and maps common onto a renamed local 常用 category', async () => {
    const initial = await getSnapshot(adminHeaders);
    const common = initial.categories.find((c) => c.systemKey === 'common')!;
    expect(
      (
        await apiFetch(`/categories/${common.id}`, {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({ viewMode: 'compact' }),
        })
      ).status,
    ).toBe(200);
    const frontend = await createCategory({ name: '前端', visibility: 'public' });
    expect(
      (
        await apiFetch(`/categories/${frontend.id}`, {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({ viewMode: 'compact' }),
        })
      ).status,
    ).toBe(200);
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
    });
    await createBookmark({
      title: 'GitHub',
      url: 'https://github.com',
      categoryId: common.id,
      visibility: 'public',
    });
    await createBookmark({
      title: 'Docker',
      url: 'https://docker.com',
      categoryId: beTools.id,
      visibility: 'public',
    });

    const exportedJson = await (
      await apiFetch('/transfer/export?format=json', { headers: adminHeaders })
    ).text();
    const exportedHtml = await (
      await apiFetch('/transfer/export?format=html', { headers: adminHeaders })
    ).text();

    // Reset and rename local 常用 before importing JSON backup
    await resetDatabase();
    const freshCommon = (await getSnapshot(adminHeaders)).categories.find(
      (c) => c.systemKey === 'common',
    )!;
    expect(
      (
        await apiFetch(`/categories/${freshCommon.id}`, {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({ name: '我的常用' }),
        })
      ).status,
    ).toBe(200);

    const jsonImport = await apiFetch('/transfer/import?format=json', {
      method: 'POST',
      headers: adminHeaders,
      body: exportedJson,
    });
    expect(jsonImport.status).toBe(200);
    expect(await jsonImport.json<ImportSummary>()).toMatchObject({
      bookmarksCreated: 3,
      bookmarksSkipped: 0,
    });

    const afterJson = await getSnapshot(adminHeaders);
    // Common bookmarks landed in the renamed local 常用 without creating a duplicate common root
    const restoredCommon = afterJson.categories.find((c) => c.systemKey === 'common')!;
    expect(restoredCommon.name).toBe('我的常用');
    expect(restoredCommon.viewMode).toBe('compact');
    expect(afterJson.categories.find((c) => c.name === '前端')?.viewMode).toBe('compact');
    expect(afterJson.categories.find((c) => c.name === '后端')?.viewMode).toBe('comfortable');
    expect(afterJson.categories.filter((c) => c.name === '工具')).toHaveLength(2);
    expect(afterJson.bookmarks.filter((b) => b.url === 'https://github.com')).toHaveLength(2);
    expect(
      afterJson.bookmarks.some(
        (b) => b.categoryId === restoredCommon.id && b.url === 'https://github.com',
      ),
    ).toBe(true);

    // HTML roundtrip also preserves cross-parent same-name folders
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
    expect(afterHtml.bookmarks.filter((b) => b.url === 'https://github.com')).toHaveLength(2);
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

    // Re-importing the exact same HTML is idempotent (no duplicate categories or bookmarks)
    const htmlReimport = await apiFetch('/transfer/import?format=html', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'text/html' },
      body: exportedHtml,
    });
    expect(htmlReimport.status).toBe(200);
    expect(await htmlReimport.json<ImportSummary>()).toMatchObject({
      bookmarksCreated: 0,
      bookmarksSkipped: 3,
    });
  });

  it('imports >15 categories and >15 bookmarks in one request without exceeding D1 bound parameter limits', async () => {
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
    }));

    const res = await apiFetch('/transfer/import?format=json', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ version: 2, categories, bookmarks }),
    });
    expect(res.status).toBe(200);
    expect(await res.json<ImportSummary>()).toMatchObject({
      bookmarksCreated: 25,
      bookmarksSkipped: 0,
    });

    const snap = await getSnapshot(adminHeaders);
    // 1 seeded 常用 + 20 roots + 20 children
    expect(snap.categories).toHaveLength(41);
    expect(snap.bookmarks).toHaveLength(25);
  });
});
