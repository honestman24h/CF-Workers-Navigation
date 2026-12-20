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
});
