import type { CategoryNode } from '@/features/categories/tree';

import { COMMON_SLUG, UNCATEGORIZED_SLUG } from '@shared/api/types';
import { findDefaultRootCategory, resolveCategoryPath } from '@shared/navigation';

/** 当前范围使用稳定 DOM 标识。 */
export function categorySectionId(rootSlug?: string): string {
  if (!rootSlug || rootSlug === COMMON_SLUG) return 'section-common';
  return rootSlug === UNCATEGORIZED_SLUG ? 'section-uncategorized' : `section-category-${rootSlug}`;
}

/** 将嵌套分类树按先序拍平为共享落点解析器可消费的节点列表。 */
export function flattenCategoryTree(nodes: readonly CategoryNode[]): CategoryNode[] {
  const flat: CategoryNode[] = [];
  const walk = (items: readonly CategoryNode[]) => {
    for (const node of items) {
      flat.push(node);
      if (node.children.length) walk(node.children);
    }
  };
  walk(nodes);
  return flat;
}

/** 解析首页默认入口分类：返回首个可见一级分类。 */
export function findDefaultRoot(roots: CategoryNode[]): CategoryNode | undefined {
  return findDefaultRootCategory(roots);
}

/** 根到目标的路径，只使用当前身份可见的分类。 */
export function categoryPath(nodes: CategoryNode[], slug?: string): CategoryNode[] {
  return resolveCategoryPath(flattenCategoryTree(nodes), slug);
}
