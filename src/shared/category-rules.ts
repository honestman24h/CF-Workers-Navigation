import { COMMON_SLUG, UNCATEGORIZED_SLUG } from './api/types';

/** 分类的持久化深度；根分类为第一层。 */
export const MAX_CATEGORY_DEPTH = 2;
export const CATEGORY_DEPTH_MESSAGE = `分类最多支持 ${MAX_CATEGORY_DEPTH} 层，含子分类的分类只能放在顶层`;
/** 与迁移触发器中的固定错误标记保持一致。 */
export const CATEGORY_DEPTH_CONSTRAINT = 'category_depth_limit';

/** 判断 slug 是否为系统保留标识（未分类 / 常用），禁止作为用户分类 slug 使用。 */
export function isReservedCategorySlug(slug: string): boolean {
  return slug === UNCATEGORIZED_SLUG || slug === COMMON_SLUG;
}
