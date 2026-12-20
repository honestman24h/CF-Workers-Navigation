import type { Bookmark } from './api/types';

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

/**
 * 在整站快照书签集合上执行本地分类筛选与多词站内搜索。
 * 关键词按空白拆分并要求全部命中标题、简介或 URL（忽略大小写），标题命中项优先排列。
 */
export function filterSnapshotBookmarks(
  bookmarks: readonly Bookmark[],
  options: SnapshotBookmarkFilter = {},
): Bookmark[] {
  const { query, categoryIds, uncategorized } = options;
  const scoped = bookmarks.filter((item) => {
    if (uncategorized) return item.categoryId === null;
    if (categoryIds) return item.categoryId !== null && categoryIds.has(item.categoryId);
    return true;
  });

  const terms = (query ?? '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return scoped;

  const titleMatches: Bookmark[] = [];
  const otherMatches: Bookmark[] = [];
  for (const item of scoped) {
    const title = item.title.toLocaleLowerCase();
    const description = (item.description ?? '').toLocaleLowerCase();
    const url = item.url.toLocaleLowerCase();
    const haystack = `${title}\n${description}\n${url}`;
    if (!terms.every((term) => haystack.includes(term))) continue;
    if (terms.every((term) => title.includes(term))) {
      titleMatches.push(item);
    } else {
      otherMatches.push(item);
    }
  }
  return [...titleMatches, ...otherMatches];
}
