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

  it('defaults to the first visible root category without built-in locking', () => {
    expect(findDefaultRootCategory(rootsAndChildren)?.slug).toBe('tools');
    expect(resolveNavigationLanding(rootsAndChildren, {})).toMatchObject({
      kind: 'groups',
      searching: false,
      root: { slug: 'tools' },
      defaultRoot: { slug: 'tools' },
      invalidCategory: false,
      uncategorized: false,
      fallbackUncategorized: false,
    });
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
