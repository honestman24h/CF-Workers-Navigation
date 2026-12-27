import { describe, expect, it } from 'vitest';

import { planTransferImport, type ImportDbSnapshot } from '../../../src/worker/transfer/plan';

function emptySnapshot(overrides: Partial<ImportDbSnapshot> = {}): ImportDbSnapshot {
  return {
    categories: [],
    matchedBookmarks: [],
    bookmarkMaxOrders: [],
    ...overrides,
  };
}

describe('planTransferImport', () => {
  it('flattens deep categories to 2 levels and solidifies inherited privacy', () => {
    const plan = planTransferImport(
      emptySnapshot(),
      {
        version: 2,
        exportedAt: '2026-01-01T00:00:00Z',
        categories: [
          { name: 'Root', slug: 'root', parentSlug: null, visibility: 'public' },
          { name: 'PrivateMid', slug: 'mid', parentSlug: 'root', visibility: 'private' },
          { name: 'Leaf', slug: 'leaf', parentSlug: 'mid', visibility: 'public' },
        ],
        bookmarks: [
          {
            title: 'Inherited',
            url: 'https://leaf.example.com',
            categorySlug: 'leaf',
            visibility: 'public',
          },
        ],
      },
      'skip',
    );

    expect(plan.summary.categoriesFlattened).toBe(1);
    const leaf = plan.categoryWaves.flat().find((c) => c.slug === 'leaf');
    expect(leaf).toMatchObject({ parentRef: { kind: 'new', slug: 'root' }, visibility: 'private' });
    expect(plan.bookmarkInserts[0]).toMatchObject({
      categoryRef: { kind: 'new', slug: 'leaf' },
      visibility: 'public',
    });
  });

  it('rejects missing references and cycles in v2 backups', () => {
    expect(() =>
      planTransferImport(
        emptySnapshot(),
        {
          version: 2,
          exportedAt: '2026-01-01T00:00:00Z',
          categories: [{ name: 'Bad', slug: 'bad', parentSlug: 'missing' }],
          bookmarks: [],
        },
        'skip',
      ),
    ).toThrow('备份引用了不存在的父分类');

    expect(() =>
      planTransferImport(
        emptySnapshot(),
        {
          version: 2,
          exportedAt: '2026-01-01T00:00:00Z',
          categories: [
            { name: 'A', slug: 'a', parentSlug: 'b' },
            { name: 'B', slug: 'b', parentSlug: 'a' },
          ],
          bookmarks: [],
        },
        'skip',
      ),
    ).toThrow('分类层级不能形成循环');
  });

  it('skips duplicates on skip strategy and updates on update strategy while preserving privacy', () => {
    const snapshot = emptySnapshot({
      categories: [{ id: 1, slug: 'dev', parentId: null, visibility: 'public', sortOrder: 0 }],
      matchedBookmarks: [
        {
          id: 10,
          categoryId: 1,
          url: 'https://dev.example.com',
          urlNormalized: 'https://dev.example.com/',
          visibility: 'private',
        },
      ],
      bookmarkMaxOrders: [{ categoryId: 1, maxOrder: 0 }],
    });

    const data = {
      version: 1 as const,
      sourceFormat: 'html' as const,
      exportedAt: '2026-01-01T00:00:00Z',
      bookmarks: [
        { title: 'Updated Title', url: 'https://dev.example.com/', categorySlug: 'dev' },
        { title: 'New', url: 'https://new.example.com', categorySlug: 'dev' },
      ],
    };

    const skipPlan = planTransferImport(snapshot, data, 'skip');
    expect(skipPlan.summary).toMatchObject({
      bookmarksCreated: 1,
      bookmarksSkipped: 1,
      bookmarksUpdated: 0,
    });

    const updatePlan = planTransferImport(snapshot, data, 'update');
    expect(updatePlan.summary).toMatchObject({
      bookmarksCreated: 1,
      bookmarksSkipped: 0,
      bookmarksUpdated: 1,
    });
    expect(updatePlan.bookmarkUpdates[0]).toMatchObject({
      id: 10,
      title: 'Updated Title',
      visibility: 'private',
      isHtmlImport: true,
    });
  });

  it('plans settingsUpdate only for JSON backups with settings and preserves category sortOrder per parent group', () => {
    const jsonPlan = planTransferImport(
      emptySnapshot(),
      {
        version: 2,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        settings: { siteTitle: '恢复的玻璃屋', glassStrength: 'clear' },
        categories: [
          { name: 'B', slug: 'b', parentSlug: null, visibility: 'public', sortOrder: 2 },
          { name: 'A', slug: 'a', parentSlug: null, visibility: 'public', sortOrder: 1 },
          { name: 'ChildB', slug: 'child-b', parentSlug: 'a', visibility: 'public', sortOrder: 5 },
          { name: 'ChildA', slug: 'child-a', parentSlug: 'a', visibility: 'public', sortOrder: 2 },
        ],
        bookmarks: [],
      },
      'skip',
    );

    expect(jsonPlan.settingsUpdate).toEqual({
      siteTitle: '恢复的玻璃屋',
      glassStrength: 'clear',
    });
    expect(jsonPlan.summary.settingsUpdated).toBe(true);

    const created = jsonPlan.categoryWaves.flat();
    expect(created.find((c) => c.slug === 'a')?.sortOrder).toBe(1);
    expect(created.find((c) => c.slug === 'b')?.sortOrder).toBe(2);
    expect(created.find((c) => c.slug === 'child-a')?.sortOrder).toBe(2);
    expect(created.find((c) => c.slug === 'child-b')?.sortOrder).toBe(5);
    const rootSlugs = created.filter((c) => c.parentRef === null).map((c) => c.slug);
    expect(rootSlugs).toEqual(['a', 'b']);

    const htmlPlan = planTransferImport(
      emptySnapshot(),
      {
        version: 1,
        sourceFormat: 'html',
        exportedAt: '2026-01-01T00:00:00Z',
        settings: { siteTitle: '不应应用' },
        bookmarks: [],
      },
      'skip',
    );
    expect(htmlPlan.settingsUpdate).toBeNull();
    expect(htmlPlan.summary.settingsUpdated).toBe(false);

    const noSettingsPlan = planTransferImport(
      emptySnapshot({
        categories: [
          { id: 1, slug: 'existing', parentId: null, visibility: 'public', sortOrder: 4 },
        ],
      }),
      {
        version: 2,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        categories: [
          { name: 'NewOne', slug: 'new-one', parentSlug: null, visibility: 'public', sortOrder: 1 },
        ],
        bookmarks: [],
      },
      'skip',
    );
    expect(noSettingsPlan.settingsUpdate).toBeNull();
    expect(noSettingsPlan.summary.settingsUpdated).toBe(false);
    expect(noSettingsPlan.categoryWaves.flat()[0]?.sortOrder).toBe(5);
  });

  it('converts legacy v2 system common category into pinned references, deduplicates against existing/new bookmarks, solidifies common-only privacy and backfills commonViewMode', () => {
    const snapshot = emptySnapshot({
      categories: [
        {
          id: 2,
          slug: 'frontend',
          nameKey: 'frontend',
          parentId: null,
          visibility: 'public',
          sortOrder: 0,
        },
        {
          id: 3,
          slug: 'tools',
          nameKey: 'tools',
          parentId: 2,
          visibility: 'public',
          sortOrder: 0,
        },
      ],
      matchedBookmarks: [
        {
          id: 10,
          categoryId: 3,
          url: 'https://existing.example.com',
          urlNormalized: 'https://existing.example.com/',
          visibility: 'public',
          pinned: false,
          pinnedOrder: null,
        },
        {
          id: 20,
          categoryId: 2,
          url: 'https://existing.example.com/',
          urlNormalized: 'https://existing.example.com/',
          visibility: 'public',
          pinned: false,
          pinnedOrder: null,
        },
      ],
      bookmarkMaxOrders: [{ categoryId: null, maxOrder: 4 }],
    });

    const plan = planTransferImport(
      snapshot,
      {
        version: 2,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        categories: [
          {
            name: '快捷入口',
            slug: 'pinned-old',
            parentSlug: null,
            visibility: 'private',
            viewMode: 'compact',
            legacyCommon: true,
          },
          { name: 'Backend', slug: 'backend', parentSlug: null, visibility: 'public' },
          { name: 'Tools', slug: 'tools', parentSlug: 'backend', visibility: 'public' },
        ],
        bookmarks: [
          // Legacy common bookmarks with explicit sortOrder
          {
            title: 'Only In Common Public',
            url: 'https://only-common.example.com',
            categorySlug: 'pinned-old',
            visibility: 'public',
            sortOrder: 0,
          },
          {
            title: 'Existing Dup Copy',
            url: 'https://existing.example.com',
            categorySlug: 'pinned-old',
            visibility: 'public',
            sortOrder: 1,
          },
          {
            title: 'BE Tool Copy',
            url: 'https://be-tool.example.com',
            categorySlug: 'pinned-old',
            visibility: 'public',
            sortOrder: 2,
          },
          // Regular bookmark in backup
          {
            title: 'BE Tool',
            url: 'https://be-tool.example.com/',
            categorySlug: 'tools',
            visibility: 'public',
          },
        ],
      },
      'skip',
    );

    const created = plan.categoryWaves.flat();
    // Must NOT create the legacy common category; must create 'Backend' and 'Backend/Tools'
    expect(created.map((c) => c.name)).toEqual(['Backend', 'Tools']);
    const beTools = created.find((c) => c.name === 'Tools')!;
    expect(beTools.parentRef).toEqual({ kind: 'new', slug: 'backend' });
    expect(beTools.slug).not.toBe('tools');
    expect(beTools.nameKey).toBe('tools');

    // Backfilled commonViewMode into settingsUpdate when settings did not declare it
    expect(plan.settingsUpdate).toEqual({ commonViewMode: 'compact' });
    expect(plan.summary.settingsUpdated).toBe(true);

    // 1. Common-only item moved to uncategorized with solidified privacy and non-colliding sortOrder (max=4 -> 5)
    expect(plan.bookmarkInserts.find((b) => b.title === 'Only In Common Public')).toMatchObject({
      categoryRef: null,
      visibility: 'private',
      sortOrder: 5,
      pinned: true,
      pinnedOrder: 0,
    });

    // 2. Existing URL matched earliest existing bookmark (id=10, not id=20)
    expect(plan.bookmarkPinUpdates).toEqual([{ id: 10, pinned: true, pinnedOrder: 1 }]);

    // 3. New regular bookmark matched and pinned in place with order 2 (no duplicate created in uncategorized)
    expect(plan.bookmarkInserts.find((b) => b.title === 'BE Tool')).toMatchObject({
      categoryRef: { kind: 'new', slug: beTools.slug },
      pinned: true,
      pinnedOrder: 2,
    });
    expect(plan.bookmarkInserts).toHaveLength(2);
  });

  it('solidifies bookmark privacy when a deep category under a DB-only private parent flattens into an existing public sibling', () => {
    const snapshot = emptySnapshot({
      categories: [
        {
          id: 1,
          slug: 'root',
          nameKey: 'root',
          parentId: null,
          visibility: 'public',
          sortOrder: 0,
        },
        {
          id: 2,
          slug: 'mid',
          nameKey: 'mid',
          parentId: 1,
          visibility: 'private',
          sortOrder: 0,
        },
        {
          id: 3,
          slug: 'leaf',
          nameKey: 'leaf',
          parentId: 1,
          visibility: 'public',
          sortOrder: 1,
        },
      ],
    });

    const plan = planTransferImport(
      snapshot,
      {
        version: 2,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        categories: [
          {
            name: 'Leaf',
            slug: 'leaf-deep',
            parentSlug: 'mid',
            visibility: 'public',
          },
        ],
        bookmarks: [
          {
            title: 'Secret Under Mid',
            url: 'https://secret-mid.example.com',
            categorySlug: 'leaf-deep',
            visibility: 'public',
          },
        ],
      },
      'skip',
    );

    expect(plan.summary.categoriesFlattened).toBe(1);
    expect(plan.bookmarkInserts[0]).toMatchObject({
      categoryRef: { kind: 'existing', id: 3 },
      visibility: 'private',
    });
  });

  it('emits v1 dangling-parent roots and their nested children in separate creation waves', () => {
    const plan = planTransferImport(
      emptySnapshot(),
      {
        version: 1,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        categories: [
          { name: 'Child', slug: 'child', parentSlug: 'orphan-root', visibility: 'public' },
          { name: 'OrphanRoot', slug: 'orphan-root', parentSlug: 'missing', visibility: 'public' },
        ],
        bookmarks: [],
      },
      'skip',
    );

    expect(plan.categoryWaves).toHaveLength(2);
    expect(plan.categoryWaves[0].map((c) => c.slug)).toEqual(['orphan-root']);
    expect(plan.categoryWaves[0][0].parentRef).toBeNull();
    expect(plan.categoryWaves[1].map((c) => c.slug)).toEqual(['child']);
    expect(plan.categoryWaves[1][0].parentRef).toEqual({ kind: 'new', slug: 'orphan-root' });
  });

  it('promotes legacy backup children under top-level slug=common to root with solidified privacy and backfills commonViewMode without overriding explicit settings', () => {
    const plan = planTransferImport(
      emptySnapshot(),
      {
        version: 1,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        categories: [
          {
            name: '常用',
            slug: 'common',
            parentSlug: null,
            visibility: 'private',
            viewMode: 'compact',
          },
          {
            name: 'AI',
            slug: 'ai',
            parentSlug: 'common',
            visibility: 'public',
            viewMode: 'compact',
          },
        ],
        bookmarks: [],
      },
      'skip',
    );

    expect(plan.settingsUpdate).toEqual({ commonViewMode: 'compact' });
    expect(plan.summary.categoriesFlattened).toBe(1);
    expect(plan.categoryWaves.flat().map((c) => c.slug)).toEqual(['ai']);
    expect(plan.categoryWaves.flat()[0]).toMatchObject({
      parentRef: null,
      visibility: 'private',
      viewMode: 'compact',
    });

    // Explicit settings.commonViewMode is NOT overwritten by legacy common category's viewMode
    const explicitSettingsPlan = planTransferImport(
      emptySnapshot(),
      {
        version: 2,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        settings: { commonViewMode: 'comfortable' },
        categories: [
          {
            name: '常用',
            slug: 'common',
            parentSlug: null,
            visibility: 'public',
            viewMode: 'compact',
            legacyCommon: true,
          },
        ],
        bookmarks: [],
      },
      'skip',
    );
    expect(explicitSettingsPlan.settingsUpdate).toEqual({ commonViewMode: 'comfortable' });
  });

  it('solidifies bookmark privacy and preserves existing root viewMode when a legacy child under private common merges into an existing public root', () => {
    const snapshot = emptySnapshot({
      categories: [
        {
          id: 2,
          slug: 'ai',
          nameKey: 'ai',
          parentId: null,
          visibility: 'public',
          sortOrder: 0,
        },
      ],
    });

    const plan = planTransferImport(
      snapshot,
      {
        version: 2,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        categories: [
          {
            name: '常用',
            slug: 'common',
            parentSlug: null,
            visibility: 'private',
            legacyCommon: true,
          },
          {
            name: 'AI',
            slug: 'common-ai',
            parentSlug: 'common',
            visibility: 'public',
            viewMode: 'comfortable',
          },
        ],
        bookmarks: [
          {
            title: 'Private AI Tool',
            url: 'https://private-ai.example.com',
            categorySlug: 'common-ai',
            visibility: 'public',
          },
        ],
      },
      'skip',
    );

    expect(plan.categoryViewModeUpdates).toEqual([]);
    expect(plan.bookmarkInserts[0]).toMatchObject({
      categoryRef: { kind: 'existing', id: 2 },
      visibility: 'private',
    });
  });

  it('restores v3 pinned state and pinnedOrder on create and update, and appends after existing maxPinnedOrder', () => {
    // 1. Empty DB v3 restore keeps explicit pinnedOrder
    const freshPlan = planTransferImport(
      emptySnapshot(),
      {
        version: 3,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        settings: { commonViewMode: 'compact' },
        categories: [{ name: 'Dev', slug: 'dev', parentSlug: null, visibility: 'public' }],
        bookmarks: [
          {
            title: 'Second Pinned',
            url: 'https://second.example.com',
            categorySlug: 'dev',
            visibility: 'public',
            pinned: true,
            pinnedOrder: 2,
          },
          {
            title: 'First Pinned',
            url: 'https://first.example.com',
            categorySlug: null,
            visibility: 'public',
            pinned: true,
            pinnedOrder: 0,
          },
          {
            title: 'Normal',
            url: 'https://normal.example.com',
            categorySlug: 'dev',
            visibility: 'public',
          },
        ],
      },
      'skip',
    );

    expect(freshPlan.settingsUpdate).toEqual({ commonViewMode: 'compact' });
    expect(freshPlan.bookmarkInserts.find((b) => b.title === 'First Pinned')).toMatchObject({
      pinned: true,
      pinnedOrder: 0,
    });
    expect(freshPlan.bookmarkInserts.find((b) => b.title === 'Second Pinned')).toMatchObject({
      pinned: true,
      pinnedOrder: 2,
    });
    expect(freshPlan.bookmarkInserts.find((b) => b.title === 'Normal')).toMatchObject({
      pinned: false,
      pinnedOrder: null,
    });

    // 2. Non-empty DB with maxPinnedOrder=5 appends new pinned items preserving relative order, and update strategy syncs explicit pinned while keeping omitted pinned unchanged
    const existingPlan = planTransferImport(
      emptySnapshot({
        categories: [
          {
            id: 1,
            slug: 'dev',
            nameKey: 'dev',
            parentId: null,
            visibility: 'public',
            sortOrder: 0,
          },
        ],
        matchedBookmarks: [
          {
            id: 100,
            categoryId: 1,
            url: 'https://keep.example.com',
            urlNormalized: 'https://keep.example.com/',
            visibility: 'public',
            pinned: true,
            pinnedOrder: 1,
          },
          {
            id: 101,
            categoryId: 1,
            url: 'https://unpin.example.com',
            urlNormalized: 'https://unpin.example.com/',
            visibility: 'public',
            pinned: true,
            pinnedOrder: 5,
          },
        ],
        maxPinnedOrder: 5,
      }),
      {
        version: 3,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        categories: [{ name: 'Dev', slug: 'dev', parentSlug: null, visibility: 'public' }],
        bookmarks: [
          {
            title: 'Keep Pinned Omitted',
            url: 'https://keep.example.com',
            categorySlug: 'dev',
            visibility: 'public',
          },
          {
            title: 'Explicitly Unpinned',
            url: 'https://unpin.example.com',
            categorySlug: 'dev',
            visibility: 'public',
            pinned: false,
          },
          {
            title: 'New Pinned B',
            url: 'https://new-b.example.com',
            categorySlug: 'dev',
            visibility: 'public',
            pinned: true,
            pinnedOrder: 10,
          },
          {
            title: 'New Pinned A',
            url: 'https://new-a.example.com',
            categorySlug: 'dev',
            visibility: 'public',
            pinned: true,
            pinnedOrder: 3,
          },
        ],
      },
      'update',
    );

    const keepUpdate = existingPlan.bookmarkUpdates.find((u) => u.id === 100)!;
    expect(keepUpdate.pinned).toBeUndefined();
    expect(keepUpdate.pinnedOrder).toBeUndefined();

    const unpinUpdate = existingPlan.bookmarkUpdates.find((u) => u.id === 101)!;
    expect(unpinUpdate.pinned).toBe(false);
    expect(unpinUpdate.pinnedOrder).toBeNull();

    expect(existingPlan.bookmarkInserts.find((b) => b.title === 'New Pinned A')).toMatchObject({
      pinned: true,
      pinnedOrder: 6,
    });
    expect(existingPlan.bookmarkInserts.find((b) => b.title === 'New Pinned B')).toMatchObject({
      pinned: true,
      pinnedOrder: 7,
    });
  });

  it('treats HTML folder named 常用 as a regular root category and never allocates reserved slug common', () => {
    const plan = planTransferImport(
      emptySnapshot(),
      {
        version: 1,
        sourceFormat: 'html',
        exportedAt: '2026-01-01T00:00:00Z',
        categories: [
          { name: '常用', slug: '常用', parentSlug: null },
          { name: 'common', slug: 'common', parentSlug: null },
        ],
        bookmarks: [
          { title: 'Daily', url: 'https://daily.example.com', categorySlug: '常用' },
          { title: 'CommonFolder', url: 'https://cf.example.com', categorySlug: 'common' },
        ],
      },
      'skip',
    );

    const created = plan.categoryWaves.flat();
    expect(created).toHaveLength(2);
    expect(created.find((c) => c.name === '常用')).toMatchObject({
      slug: '常用',
      parentRef: null,
    });
    const commonFolder = created.find((c) => c.name === 'common')!;
    expect(commonFolder.slug).not.toBe('common');
    expect(plan.bookmarkInserts).toHaveLength(2);
    expect(plan.bookmarkInserts.every((b) => b.pinned === false && b.pinnedOrder === null)).toBe(
      true,
    );
    expect(plan.bookmarkInserts.find((b) => b.title === 'Daily')?.categoryRef).toEqual({
      kind: 'new',
      slug: '常用',
    });
  });

  it('does not double-count categoriesFlattened for 3+ level descendants under legacy common category', () => {
    const plan = planTransferImport(
      emptySnapshot(),
      {
        version: 2,
        sourceFormat: 'json',
        exportedAt: '2026-01-01T00:00:00Z',
        categories: [
          {
            name: '常用',
            slug: 'common',
            parentSlug: null,
            visibility: 'private',
            legacyCommon: true,
          },
          { name: 'Mid', slug: 'mid', parentSlug: 'common', visibility: 'public' },
          { name: 'Leaf', slug: 'leaf', parentSlug: 'mid', visibility: 'public' },
        ],
        bookmarks: [],
      },
      'skip',
    );

    expect(plan.summary.categoriesFlattened).toBe(2);
    const created = plan.categoryWaves.flat();
    expect(created.map((c) => c.slug).sort()).toEqual(['leaf', 'mid']);
    for (const item of created) {
      expect(item.parentRef).toBeNull();
      expect(item.visibility).toBe('private');
    }
  });
});
