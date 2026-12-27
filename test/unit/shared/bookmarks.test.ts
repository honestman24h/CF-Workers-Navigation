import type { Bookmark } from '@shared/api/types';

import { describe, expect, it } from 'vitest';

import {
  createBookmarkSearchIndex,
  domainOf,
  filterIndexedBookmarks,
  filterSnapshotBookmarks,
  listPinnedBookmarks,
} from '@shared/bookmarks';
import { normalizeUrl } from '@shared/url';

function makeBookmark(
  overrides: Partial<Bookmark> & Pick<Bookmark, 'id' | 'title' | 'url'>,
): Bookmark {
  return {
    visibility: 'public',
    effectiveVisibility: 'public',
    description: null,
    iconUrl: null,
    sortOrder: 0,
    pinned: false,
    pinnedOrder: null,
    categoryId: null,
    categorySlug: null,
    categoryName: null,
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
    ...overrides,
  };
}

describe('domainOf', () => {
  it('extracts hostname without leading www and falls back on invalid urls', () => {
    expect(domainOf('https://www.github.com/openai')).toBe('github.com');
    expect(domainOf('https://docs.cloudflare.com/workers')).toBe('docs.cloudflare.com');
    expect(domainOf('not-a-url')).toBe('not-a-url');
  });
});

describe('filterSnapshotBookmarks', () => {
  const sample: Bookmark[] = [
    makeBookmark({
      id: 1,
      categoryId: 10,
      title: 'Cloudflare Workers',
      description: 'Serverless edge runtime',
      url: 'https://workers.cloudflare.com',
    }),
    makeBookmark({
      id: 2,
      categoryId: 10,
      title: 'Edge Docs',
      description: 'Cloudflare developer guide',
      url: 'https://developers.example.com/workers',
    }),
    makeBookmark({
      id: 3,
      categoryId: 20,
      title: 'MDN Web Docs',
      description: 'Web standards reference',
      url: 'https://developer.mozilla.org',
    }),
    makeBookmark({
      id: 4,
      categoryId: null,
      title: 'Inbox Note',
      description: 'Uncategorized quick link',
      url: 'https://notes.example.com/cloudflare',
    }),
  ];

  it('filters by category set or uncategorized scope', () => {
    expect(
      filterSnapshotBookmarks(sample, { categoryIds: new Set([10]) }).map((b) => b.id),
    ).toEqual([1, 2]);
    expect(filterSnapshotBookmarks(sample, { uncategorized: true }).map((b) => b.id)).toEqual([4]);
  });

  it('matches multi-term queries across title, description and url and prioritizes title hits', () => {
    // 'cloudflare' hits title on #1, description on #2, url on #4 -> #1 comes first, preserving order between #2 and #4
    expect(filterSnapshotBookmarks(sample, { query: '  CLOUDFLARE  ' }).map((b) => b.id)).toEqual([
      1, 2, 4,
    ]);
    // AND semantics across fields
    expect(filterSnapshotBookmarks(sample, { query: 'cloudflare guide' }).map((b) => b.id)).toEqual(
      [2],
    );
    // Scoped search combines category and query
    expect(
      filterSnapshotBookmarks(sample, {
        query: 'cloudflare',
        categoryIds: new Set([10]),
      }).map((b) => b.id),
    ).toEqual([1, 2]);
    // Empty / whitespace query preserves original order
    expect(filterSnapshotBookmarks(sample, { query: '   ' }).map((b) => b.id)).toEqual([
      1, 2, 3, 4,
    ]);
    // Non-matching query returns empty array
    expect(filterSnapshotBookmarks(sample, { query: 'nonexistent-xyz' })).toEqual([]);
  });

  it('produces identical results via precomputed search index and caches domains & normalized URLs', () => {
    const index = createBookmarkSearchIndex(sample);
    expect(index.domainById.get(1)).toBe(domainOf(sample[0]!.url));
    expect(index.normalizedUrlById.get(2)).toBe(normalizeUrl(sample[1]!.url));

    const cases = [
      {},
      { categoryIds: new Set([10]) },
      { uncategorized: true },
      { query: '  CLOUDFLARE  ' },
      { query: 'cloudflare guide' },
      { query: 'cloudflare', categoryIds: new Set([10]) },
      { query: '   ' },
      { query: 'nonexistent-xyz' },
    ];
    for (const options of cases) {
      expect(filterIndexedBookmarks(index, options).map((b) => b.id)).toEqual(
        filterSnapshotBookmarks(sample, options).map((b) => b.id),
      );
    }
  });
});

describe('listPinnedBookmarks', () => {
  it('returns only pinned bookmarks sorted by pinnedOrder ASC then id ASC', () => {
    const items: Bookmark[] = [
      makeBookmark({
        id: 1,
        title: 'Not Pinned',
        url: 'https://a.example.com',
        pinned: false,
        pinnedOrder: null,
      }),
      makeBookmark({
        id: 5,
        title: 'Second',
        url: 'https://b.example.com',
        pinned: true,
        pinnedOrder: 2,
      }),
      makeBookmark({
        id: 3,
        title: 'Tie Late ID',
        url: 'https://c.example.com',
        pinned: true,
        pinnedOrder: 0,
      }),
      makeBookmark({
        id: 2,
        title: 'Tie Early ID',
        url: 'https://d.example.com',
        pinned: true,
        pinnedOrder: 0,
      }),
      makeBookmark({
        id: 4,
        title: 'Null Order Fallback',
        url: 'https://e.example.com',
        pinned: true,
        pinnedOrder: null,
      }),
    ];

    expect(listPinnedBookmarks(items).map((b) => b.id)).toEqual([2, 3, 5, 4]);
  });
});
