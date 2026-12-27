import type { Category } from './api/types';

import { COMMON_SLUG, UNCATEGORIZED_SLUG } from './api/types';

export type LandingCategoryLike = Pick<Category, 'id' | 'parentId' | 'slug'>;

export type NavigationLandingOptions = {
  category?: string;
  q?: string;
  /** 当前身份是否允许访问「常用」系统视图（管理员始终可见；访客仅在存在公开置顶书签时可见）。 */
  commonVisible?: boolean;
  /** 当前身份在「常用」视图中是否存在至少一条可见置顶书签。 */
  hasPinnedBookmarks?: boolean;
};

export type NavigationLanding<T extends LandingCategoryLike = Category> = {
  searching: boolean;
  query?: string;
  /** 默认一级分类（首个可见一级分类，无内置锁定）。 */
  defaultRoot?: T;
  /** 请求的分类 slug 对应的根到目标路径（仅包含可见分类与可见祖先）。 */
  path: T[];
  /** 请求了未知、无权或父级不可见的分类（不包含未分类与当前身份可见的常用）。 */
  invalidCategory: boolean;
  /** 当前落点所属的一级分类（浏览模式下含回退；常用、未分类或全站搜索下为 undefined）。 */
  root?: T;
  /** 浏览模式下显式命中的一级或二级分类。 */
  selected?: T;
  /** 非搜索模式下是否落点至常用视图（含显式访问 common 或默认落点至非空常用）。 */
  common: boolean;
  /** 非搜索模式下是否落点至未分类（含显式访问未分类或无可见分类降级）。 */
  uncategorized: boolean;
  /** 是否因当前身份无非空常用且无可见一级分类而降级至未分类。 */
  fallbackUncategorized: boolean;
  kind: 'search' | 'common' | 'uncategorized' | 'groups';
};

function normalizeText(value?: string): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** 解析默认一级分类：返回首个可见一级分类。 */
export function findDefaultRootCategory<T extends LandingCategoryLike>(
  categories: readonly T[],
): T | undefined {
  return categories.find((item) => item.parentId === null);
}

/**
 * 解析目标分类在当前可见分类集合中的完整根到目标路径。
 * 若分类不存在、或二级分类的父级对当前身份不可见（或存在循环），返回空数组。
 */
export function resolveCategoryPath<T extends LandingCategoryLike>(
  categories: readonly T[],
  requestedSlug?: string,
): T[] {
  const slug = normalizeText(requestedSlug);
  if (!slug || slug === UNCATEGORIZED_SLUG || slug === COMMON_SLUG) return [];

  const matched = categories.find((item) => item.slug === slug);
  if (!matched) return [];

  const byId = new Map<number, T>();
  for (const item of categories) byId.set(item.id, item);

  const path: T[] = [];
  const visited = new Set<number>();
  let current: T | undefined = matched;

  while (current) {
    if (visited.has(current.id)) return [];
    visited.add(current.id);
    path.unshift(current);
    if (current.parentId === null) {
      return path;
    }
    current = byId.get(current.parentId);
  }

  return [];
}

/**
 * 纯确定性首屏与分类落点解析器：
 * 统一搜索判定、常用系统视图优先回退（非空且可见的常用 → 首个可见一级分类 → 未分类）、
 * 二级分类父级溯源与未知/无权分类回退语义。
 */
export function resolveNavigationLanding<T extends LandingCategoryLike>(
  categories: readonly T[],
  options: NavigationLandingOptions,
): NavigationLanding<T> {
  const query = normalizeText(options.q);
  const requestedCategory = normalizeText(options.category);
  const searching = Boolean(query);
  const hasPinnedBookmarks = Boolean(options.hasPinnedBookmarks);
  const commonVisible = options.commonVisible ?? hasPinnedBookmarks;
  const canDefaultToCommon = commonVisible && hasPinnedBookmarks;

  const defaultRoot = findDefaultRootCategory(categories);
  const isRequestedCommon = requestedCategory === COMMON_SLUG;
  const isValidCommonRequest = isRequestedCommon && commonVisible;
  const isRequestedUncategorized = requestedCategory === UNCATEGORIZED_SLUG;
  const path = resolveCategoryPath(categories, requestedCategory);
  const invalidCategory = Boolean(
    requestedCategory && !isRequestedUncategorized && !isValidCommonRequest && path.length === 0,
  );

  if (searching) {
    return {
      searching: true,
      query,
      defaultRoot,
      path,
      invalidCategory,
      root: path[0],
      selected: path[path.length - 1],
      common: false,
      uncategorized: false,
      fallbackUncategorized: false,
      kind: 'search',
    };
  }

  if (isValidCommonRequest) {
    return {
      searching: false,
      query,
      defaultRoot,
      path: [],
      invalidCategory: false,
      root: undefined,
      selected: undefined,
      common: true,
      uncategorized: false,
      fallbackUncategorized: false,
      kind: 'common',
    };
  }

  if (isRequestedUncategorized) {
    return {
      searching: false,
      query,
      defaultRoot,
      path: [],
      invalidCategory: false,
      root: undefined,
      selected: undefined,
      common: false,
      uncategorized: true,
      fallbackUncategorized: false,
      kind: 'uncategorized',
    };
  }

  if (path.length > 0) {
    return {
      searching: false,
      query,
      defaultRoot,
      path,
      invalidCategory: false,
      root: path[0],
      selected: path[path.length - 1],
      common: false,
      uncategorized: false,
      fallbackUncategorized: false,
      kind: 'groups',
    };
  }

  if (canDefaultToCommon) {
    return {
      searching: false,
      query,
      defaultRoot,
      path: [],
      invalidCategory,
      root: undefined,
      selected: undefined,
      common: true,
      uncategorized: false,
      fallbackUncategorized: false,
      kind: 'common',
    };
  }

  if (!defaultRoot) {
    return {
      searching: false,
      query,
      defaultRoot,
      path: [],
      invalidCategory,
      root: undefined,
      selected: undefined,
      common: false,
      uncategorized: true,
      fallbackUncategorized: true,
      kind: 'uncategorized',
    };
  }

  return {
    searching: false,
    query,
    defaultRoot,
    path: [],
    invalidCategory,
    root: defaultRoot,
    selected: undefined,
    common: false,
    uncategorized: false,
    fallbackUncategorized: false,
    kind: 'groups',
  };
}
