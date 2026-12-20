import type { Category } from './api/types';

import { UNCATEGORIZED_SLUG } from './api/types';

export type LandingCategoryLike = Pick<Category, 'id' | 'parentId' | 'slug'>;

export type NavigationLandingOptions = {
  category?: string;
  q?: string;
};

export type NavigationLanding<T extends LandingCategoryLike = Category> = {
  searching: boolean;
  query?: string;
  /** 默认一级分类（首个可见一级分类，无内置锁定）。 */
  defaultRoot?: T;
  /** 请求的分类 slug 对应的根到目标路径（仅包含可见分类与可见祖先）。 */
  path: T[];
  /** 请求了未知、无权或父级不可见的分类（不包含未分类）。 */
  invalidCategory: boolean;
  /** 当前落点所属的一级分类（浏览模式下含回退；未分类或全站搜索下为 undefined）。 */
  root?: T;
  /** 浏览模式下显式命中的一级或二级分类。 */
  selected?: T;
  /** 非搜索模式下是否落点至未分类（含显式访问未分类或无可见分类降级）。 */
  uncategorized: boolean;
  /** 是否因当前身份无可见一级分类而降级至未分类。 */
  fallbackUncategorized: boolean;
  kind: 'search' | 'uncategorized' | 'groups';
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
  if (!slug || slug === UNCATEGORIZED_SLUG) return [];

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
 * 统一搜索判定、首个一级分类回退、二级分类父级溯源、未知/无权分类回退与无可见分类降级未分类语义。
 */
export function resolveNavigationLanding<T extends LandingCategoryLike>(
  categories: readonly T[],
  options: NavigationLandingOptions,
): NavigationLanding<T> {
  const query = normalizeText(options.q);
  const requestedCategory = normalizeText(options.category);
  const searching = Boolean(query);

  const defaultRoot = findDefaultRootCategory(categories);
  const isRequestedUncategorized = requestedCategory === UNCATEGORIZED_SLUG;
  const path = resolveCategoryPath(categories, requestedCategory);
  const invalidCategory = Boolean(
    requestedCategory && !isRequestedUncategorized && path.length === 0,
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
      uncategorized: false,
      fallbackUncategorized: false,
      kind: 'search',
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
      uncategorized: true,
      fallbackUncategorized: false,
      kind: 'uncategorized',
    };
  }

  const root = path[0] ?? defaultRoot;
  const selected = path.length > 0 ? path[path.length - 1] : undefined;

  if (!root) {
    return {
      searching: false,
      query,
      defaultRoot,
      path: [],
      invalidCategory,
      root: undefined,
      selected: undefined,
      uncategorized: true,
      fallbackUncategorized: true,
      kind: 'uncategorized',
    };
  }

  return {
    searching: false,
    query,
    defaultRoot,
    path,
    invalidCategory,
    root,
    selected,
    uncategorized: false,
    fallbackUncategorized: false,
    kind: 'groups',
  };
}
