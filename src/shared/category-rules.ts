/** 分类的持久化深度；根分类为第一层。 */
export const MAX_CATEGORY_DEPTH = 2;
export const CATEGORY_DEPTH_MESSAGE = `分类最多支持 ${MAX_CATEGORY_DEPTH} 层，含子分类的分类只能放在顶层`;
/** 与迁移触发器中的固定错误标记保持一致。 */
export const CATEGORY_DEPTH_CONSTRAINT = 'category_depth_limit';
export const SYSTEM_CATEGORY_DELETE_CONSTRAINT = 'system_category_delete_protected';
export const SYSTEM_CATEGORY_PARENT_CONSTRAINT = 'system_category_parent_protected';
export const COMMON_CATEGORY_NO_CHILDREN_CONSTRAINT = 'common_category_no_children';
export const COMMON_CATEGORY_DELETE_MESSAGE = '「常用」为系统保留分类，不支持删除';
export const COMMON_CATEGORY_PARENT_MESSAGE = '「常用」为系统保留的一级分类，不能移动到其他分类下';
export const COMMON_CATEGORY_NO_CHILDREN_MESSAGE = '「常用」分类不支持新建或移入子分类';
