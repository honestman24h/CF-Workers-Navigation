import type { Bookmark } from './api/types';

import { normalizeUrl } from './url';

/** 从 URL 提取域名（去除可选的 www. 前缀）。 */
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

export type SnapshotBookmarkFilter = {
  query?: string;
  categoryIds?: ReadonlySet<number>;
  uncategorized?: boolean;
};

export type BookmarkIndexEntry = {
  readonly bookmark: Bookmark;
  readonly domain: string;
  readonly normalizedUrl: string;
  readonly titleLower: string;
  readonly haystackLower: string;
};

export type BookmarkSearchIndex = {
  readonly entries: readonly BookmarkIndexEntry[];
  readonly byId: ReadonlyMap<number, BookmarkIndexEntry>;
  readonly domainById: ReadonlyMap<number, string>;
  readonly normalizedUrlById: ReadonlyMap<number, string>;
};

/**
 * 针对整站快照一次性预计算域名、归一化 URL 与小写检索串，
 * 避免每次键入搜索或重渲染卡片时重复解析 `new URL()` 与构造大小写字符串。
 */
export function createBookmarkSearchIndex(bookmarks: readonly Bookmark[]): BookmarkSearchIndex {
  const entries: BookmarkIndexEntry[] = [];
  const byId = new Map<number, BookmarkIndexEntry>();
  const domainById = new Map<number, string>();
  const normalizedUrlById = new Map<number, string>();

  for (let i = 0; i < bookmarks.length; i += 1) {
    const bookmark = bookmarks[i]!;
    const domain = domainOf(bookmark.url);
    const normalizedUrl = normalizeUrl(bookmark.url);
    const titleLower = bookmark.title.toLowerCase();
    const descriptionLower = bookmark.description ? bookmark.description.toLowerCase() : '';
    const urlLower = bookmark.url.toLowerCase();
    const entry: BookmarkIndexEntry = {
      bookmark,
      domain,
      normalizedUrl,
      titleLower,
      haystackLower: `${titleLower}\n${descriptionLower}\n${urlLower}`,
    };
    entries.push(entry);
    byId.set(bookmark.id, entry);
    domainById.set(bookmark.id, domain);
    normalizedUrlById.set(bookmark.id, normalizedUrl);
  }

  return { entries, byId, domainById, normalizedUrlById };
}

function parseSearchTerms(query: string | undefined): string[] {
  const trimmed = query?.trim();
  if (!trimmed) return [];
  return trimmed.toLowerCase().split(/\s+/);
}

/**
 * 在预计算索引上执行零 URL 解析、零临时字符串分配的本地分类筛选与多词站内搜索。
 * 关键词按空白拆分并要求全部命中标题、简介或 URL（忽略大小写），标题命中项优先排列。
 */
export function filterIndexedBookmarks(
  index: BookmarkSearchIndex,
  options: SnapshotBookmarkFilter = {},
): Bookmark[] {
  const { query, categoryIds, uncategorized } = options;
  const terms = parseSearchTerms(query);
  const entries = index.entries;

  if (terms.length === 0) {
    if (!uncategorized && !categoryIds) {
      return entries.map((entry) => entry.bookmark);
    }
    const result: Bookmark[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      const bookmark = entries[i]!.bookmark;
      if (uncategorized) {
        if (bookmark.categoryId !== null) continue;
      } else if (categoryIds) {
        if (bookmark.categoryId === null || !categoryIds.has(bookmark.categoryId)) continue;
      }
      result.push(bookmark);
    }
    return result;
  }

  const titleMatches: Bookmark[] = [];
  const otherMatches: Bookmark[] = [];
  const singleTerm = terms.length === 1 ? terms[0]! : null;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const { bookmark } = entry;
    if (uncategorized) {
      if (bookmark.categoryId !== null) continue;
    } else if (categoryIds) {
      if (bookmark.categoryId === null || !categoryIds.has(bookmark.categoryId)) continue;
    }

    if (singleTerm !== null) {
      if (!entry.haystackLower.includes(singleTerm)) continue;
      if (entry.titleLower.includes(singleTerm)) {
        titleMatches.push(bookmark);
      } else {
        otherMatches.push(bookmark);
      }
      continue;
    }

    let matchedAll = true;
    for (let t = 0; t < terms.length; t += 1) {
      if (!entry.haystackLower.includes(terms[t]!)) {
        matchedAll = false;
        break;
      }
    }
    if (!matchedAll) continue;

    let titleMatchedAll = true;
    for (let t = 0; t < terms.length; t += 1) {
      if (!entry.titleLower.includes(terms[t]!)) {
        titleMatchedAll = false;
        break;
      }
    }
    if (titleMatchedAll) {
      titleMatches.push(bookmark);
    } else {
      otherMatches.push(bookmark);
    }
  }

  return otherMatches.length === 0 ? titleMatches : [...titleMatches, ...otherMatches];
}

/**
 * 在整站快照书签集合上执行本地分类筛选与多词站内搜索。
 * 关键词按空白拆分并要求全部命中标题、简介或 URL（忽略大小写），标题命中项优先排列。
 */
export function filterSnapshotBookmarks(
  bookmarks: readonly Bookmark[],
  options: SnapshotBookmarkFilter = {},
): Bookmark[] {
  const { query, categoryIds, uncategorized } = options;
  const terms = parseSearchTerms(query);

  if (terms.length === 0) {
    if (!uncategorized && !categoryIds) return [...bookmarks];
    return bookmarks.filter((item) => {
      if (uncategorized) return item.categoryId === null;
      if (categoryIds) return item.categoryId !== null && categoryIds.has(item.categoryId);
      return true;
    });
  }

  const titleMatches: Bookmark[] = [];
  const otherMatches: Bookmark[] = [];
  for (let i = 0; i < bookmarks.length; i += 1) {
    const item = bookmarks[i]!;
    if (uncategorized) {
      if (item.categoryId !== null) continue;
    } else if (categoryIds) {
      if (item.categoryId === null || !categoryIds.has(item.categoryId)) continue;
    }
    const title = item.title.toLowerCase();
    const description = item.description ? item.description.toLowerCase() : '';
    const url = item.url.toLowerCase();
    const haystack = `${title}\n${description}\n${url}`;
    if (!terms.every((term) => haystack.includes(term))) continue;
    if (terms.every((term) => title.includes(term))) {
      titleMatches.push(item);
    } else {
      otherMatches.push(item);
    }
  }
  return otherMatches.length === 0 ? titleMatches : [...titleMatches, ...otherMatches];
}

/** 提取全部已置顶书签，按常用排序序号（pinnedOrder ASC, id ASC）稳定排序。 */
export function listPinnedBookmarks(bookmarks: readonly Bookmark[]): Bookmark[] {
  return bookmarks
    .filter((item) => item.pinned)
    .sort((a, b) => {
      const orderA = a.pinnedOrder ?? Number.MAX_SAFE_INTEGER;
      const orderB = b.pinnedOrder ?? Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) return orderA - orderB;
      return a.id - b.id;
    });
}
