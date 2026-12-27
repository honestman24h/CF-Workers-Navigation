import type { Category } from '@shared/api/types';

import { describe, expect, it } from 'vitest';

import {
  findDefaultRootCategory,
  resolveCategoryPath,
  resolveNavigationLanding,
} from '@shared/navigation';

function category(id: number, slug: string, parentId: number | null = null): Category {
  return {
    id,
    slug,
    name: slug,
    parentId,
    visibility: 'public',
    effectiveVisibility: 'public',
    icon: null,
    sortOrder: id,
    bookmarkCount: 0,
  };
}

describe('navigation landing resolver', () => {
  const rootsAndChildren = [
    category(1, 'tools'),
    category(2, 'dev', 1),
    category(3, 'reading'),
    category(4, 'orphan-child', 999),
  ];

  it('defaults to the first visible root category when common is empty or hidden', () => {
    expect(findDefaultRootCategory(rootsAndChildren)?.slug).toBe('tools');
    expect(resolveNavigationLanding(rootsAndChildren, {})).toMatchObject({
      kind: 'groups',
      searching: false,
      root: { slug: 'tools' },
      defaultRoot: { slug: 'tools' },
      invalidCategory: false,
      common: false,
      uncategorized: false,
      fallbackUncategorized: false,
    });
    // Admin sees empty common entry in sidebar, but root `/` falls back to first root category
    expect(
      resolveNavigationLanding(rootsAndChildren, {
        commonVisible: true,
        hasPinnedBookmarks: false,
      }),
    ).toMatchObject({
      kind: 'groups',
      root: { slug: 'tools' },
      common: false,
      invalidCategory: false,
    });
  });

  it('lands on common at `/` when common is visible and non-empty, and supports explicit common route with guest privacy guard', () => {
    // Non-empty visible common wins at `/` (both admin & guest with public pinned items)
    expect(
      resolveNavigationLanding(rootsAndChildren, {
        commonVisible: true,
        hasPinnedBookmarks: true,
      }),
    ).toMatchObject({
      kind: 'common',
      common: true,
      uncategorized: false,
      fallbackUncategorized: false,
      invalidCategory: false,
      root: undefined,
      selected: undefined,
      defaultRoot: { slug: 'tools' },
    });

    // Non-empty visible common also wins over empty categories list
    expect(
      resolveNavigationLanding([], {
        commonVisible: true,
        hasPinnedBookmarks: true,
      }),
    ).toMatchObject({
      kind: 'common',
      common: true,
      uncategorized: false,
      fallbackUncategorized: false,
      invalidCategory: false,
    });

    // Admin can explicitly visit `?category=common` even when common is empty
    expect(
      resolveNavigationLanding(rootsAndChildren, {
        category: 'common',
        commonVisible: true,
        hasPinnedBookmarks: false,
      }),
    ).toMatchObject({
      kind: 'common',
      common: true,
      invalidCategory: false,
      uncategorized: false,
      root: undefined,
    });

    // Guest visiting `?category=common` when no public pinned bookmarks exist is treated as invalid and falls back
    expect(
      resolveNavigationLanding(rootsAndChildren, {
        category: 'common',
        commonVisible: false,
        hasPinnedBookmarks: false,
      }),
    ).toMatchObject({
      kind: 'groups',
      common: false,
      invalidCategory: true,
      root: { slug: 'tools' },
    });

    // Guest visiting `?category=common` with neither public pinned items nor categories falls back to uncategorized
    expect(
      resolveNavigationLanding([], {
        category: 'common',
        commonVisible: false,
        hasPinnedBookmarks: false,
      }),
    ).toMatchObject({
      kind: 'uncategorized',
      common: false,
      invalidCategory: true,
      uncategorized: true,
      fallbackUncategorized: true,
    });

    // Explicit valid category still resolves to groups even when common is non-empty
    expect(
      resolveNavigationLanding(rootsAndChildren, {
        category: 'reading',
        commonVisible: true,
        hasPinnedBookmarks: true,
      }),
    ).toMatchObject({
      kind: 'groups',
      common: false,
      invalidCategory: false,
      root: { slug: 'reading' },
      selected: { slug: 'reading' },
    });

    // Invalid category falls back to non-empty visible common before first root category
    expect(
      resolveNavigationLanding(rootsAndChildren, {
        category: 'nonexistent',
        commonVisible: true,
        hasPinnedBookmarks: true,
      }),
    ).toMatchObject({
      kind: 'common',
      common: true,
      invalidCategory: true,
      root: undefined,
    });

    // Reserved slug 'common' is never matched as an ordinary category path
    expect(resolveCategoryPath([category(9, 'common'), ...rootsAndChildren], 'common')).toEqual([]);
  });

  it('resolves child category path back to its root and rejects invisible parents', () => {
    expect(resolveCategoryPath(rootsAndChildren, 'dev').map((item) => item.slug)).toEqual([
      'tools',
      'dev',
    ]);
    expect(resolveCategoryPath(rootsAndChildren, 'orphan-child')).toEqual([]);
    expect(resolveNavigationLanding(rootsAndChildren, { category: 'orphan-child' })).toMatchObject({
      invalidCategory: true,
      root: { slug: 'tools' },
    });
  });

  it('handles uncategorized and empty-category fallback', () => {
    expect(resolveNavigationLanding(rootsAndChildren, { category: 'uncategorized' })).toMatchObject(
      {
        kind: 'uncategorized',
        uncategorized: true,
        fallbackUncategorized: false,
        invalidCategory: false,
      },
    );
    expect(resolveNavigationLanding([], {})).toMatchObject({
      kind: 'uncategorized',
      uncategorized: true,
      fallbackUncategorized: true,
    });
  });

  it('enters search mode whenever q is non-empty', () => {
    expect(resolveNavigationLanding(rootsAndChildren, { q: '  cloudflare  ' })).toMatchObject({
      kind: 'search',
      searching: true,
      query: 'cloudflare',
    });
    expect(
      resolveNavigationLanding(rootsAndChildren, { q: 'docs', category: 'dev' }),
    ).toMatchObject({
      kind: 'search',
      searching: true,
      root: { slug: 'tools' },
      selected: { slug: 'dev' },
    });
  });
});
