import type {
  Category as CategoryDto,
  CategoryInput,
  CategorySystemKey,
  Visibility,
} from '../../shared/api/types';
import type { ViewDensity } from '../../shared/theme';
import type { Db } from '../types';

import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

import { COMMON_SYSTEM_KEY, UNCATEGORIZED_SLUG } from '../../shared/api/types';
import {
  CATEGORY_DEPTH_MESSAGE,
  COMMON_CATEGORY_DELETE_MESSAGE,
  COMMON_CATEGORY_NO_CHILDREN_MESSAGE,
  COMMON_CATEGORY_PARENT_MESSAGE,
} from '../../shared/category-rules';
import { normalizeViewDensity } from '../../shared/theme';
import { categories } from '../schema';
import { getDefaultVisibility } from '../settings';
import { sliceCodePoints, slugify } from '../slug';
import {
  joinedCategoryEffectiveVisibility,
  joinedPublicBookmarkCondition,
  joinedPublicCategoryCondition,
  solidifyVisibility,
} from '../visibility';
import { ServiceError } from './errors';
import { batchUpdateSortOrders } from './reorder';

const MAX_SLUG_LENGTH = 64;

type CategoryRow = {
  id: number;
  visibility: Visibility;
  effective_visibility: Visibility;
  parent_id: number | null;
  name: string;
  slug: string;
  icon: string | null;
  view_mode: ViewDensity;
  sort_order: number;
  system_key: CategorySystemKey | null;
  bookmark_count: number;
};

function toDto(row: CategoryRow): CategoryDto {
  return {
    id: row.id,
    visibility: row.visibility,
    effectiveVisibility: row.effective_visibility,
    parentId: row.parent_id,
    name: row.name,
    slug: row.slug,
    icon: row.icon,
    viewMode: normalizeViewDensity(row.view_mode),
    sortOrder: row.sort_order,
    systemKey: row.system_key ?? null,
    bookmarkCount: Number(row.bookmark_count),
  };
}

export type CategoryWrite = {
  visibility?: Visibility;
  name?: string;
  parentId?: number | null;
  icon?: string | null;
  viewMode?: ViewDensity;
};

function assertReservedSlug(slug: string): void {
  if (slug === UNCATEGORIZED_SLUG) {
    throw new ServiceError(400, 'validation_error', '该名称已被保留，无法使用');
  }
}

function normalizeName(
  input: string | undefined,
  label: string,
): { name: string; nameKey: string } {
  if (input === undefined) throw new ServiceError(400, 'validation_error', `${label}不能为空`);
  const name = input.trim();
  if (!name) throw new ServiceError(400, 'validation_error', `${label}不能为空`);
  const nameKey = sliceCodePoints(slugify(name), MAX_SLUG_LENGTH);
  if (!nameKey) throw new ServiceError(400, 'validation_error', `${label}需包含字母、数字或中文`);
  assertReservedSlug(nameKey);
  return { name, nameKey };
}

export function categorySelect(authed = true) {
  const publicCountCondition = joinedPublicBookmarkCondition({
    bookmark: 'b',
    category: 'c',
    parent: 'cp',
  });
  return sql`
    SELECT c.id, c.visibility,
      ${joinedCategoryEffectiveVisibility({ category: 'c', parent: 'cp' })} AS effective_visibility,
      c.parent_id, c.name, c.slug, c.icon, c.view_mode, c.sort_order, c.system_key,
      COUNT(CASE WHEN b.id IS NOT NULL ${authed ? sql`` : sql`AND ${publicCountCondition}`} THEN 1 END) AS bookmark_count
    FROM categories c
    LEFT JOIN categories cp ON cp.id = c.parent_id
    LEFT JOIN bookmarks b ON b.category_id = c.id
  `;
}

async function getCategoryDto(db: Db, id: number): Promise<CategoryDto> {
  const [row] = await db.all<CategoryRow>(sql`
    ${categorySelect()}
    WHERE c.id = ${id}
    GROUP BY c.id
  `);
  if (!row) throw new ServiceError(404, 'not_found', '分类不存在');
  return toDto(row);
}

export async function listCategories(db: Db, authed: boolean): Promise<CategoryDto[]> {
  const publicCategoryCondition = joinedPublicCategoryCondition({ category: 'c', parent: 'cp' });
  const rows = await db.all<CategoryRow>(sql`
    ${categorySelect(authed)}
    ${authed ? sql`` : sql`WHERE ${publicCategoryCondition}`}
    GROUP BY c.id
    ORDER BY c.sort_order, c.name COLLATE NOCASE, c.id
  `);
  return rows.map(toDto);
}

export async function assertCategoryExists(db: Db, id: number): Promise<void> {
  const [row] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.id, id));
  if (!row) throw new ServiceError(404, 'not_found', '分类不存在');
}

export async function getCategoryEffectiveVisibility(db: Db, id: number): Promise<Visibility> {
  const [row] = await db.all<{ effective_visibility: Visibility }>(sql`
    SELECT ${joinedCategoryEffectiveVisibility({ category: 'c', parent: 'cp' })} AS effective_visibility
    FROM categories c
    LEFT JOIN categories cp ON cp.id = c.parent_id
    WHERE c.id = ${id}
    LIMIT 1
  `);
  if (!row) throw new ServiceError(404, 'not_found', '分类不存在');
  return row.effective_visibility;
}

async function assertRootParent(db: Db, parentId: number, movingId?: number): Promise<void> {
  const [parent] = await db
    .select({ parentId: categories.parentId, systemKey: categories.systemKey })
    .from(categories)
    .where(eq(categories.id, parentId));
  if (!parent) throw new ServiceError(404, 'not_found', '分类不存在');
  if (parent.systemKey === COMMON_SYSTEM_KEY) {
    throw new ServiceError(400, 'validation_error', COMMON_CATEGORY_NO_CHILDREN_MESSAGE);
  }
  if (movingId !== undefined && parent.parentId === movingId) {
    throw new ServiceError(400, 'validation_error', '不能移动到自己的子分类内部');
  }
  if (parent.parentId !== null) {
    if (movingId !== undefined && (await isSelfOrAncestor(db, movingId, parent.parentId))) {
      throw new ServiceError(400, 'validation_error', '不能移动到自己的子分类内部');
    }
    throw new ServiceError(400, 'validation_error', CATEGORY_DEPTH_MESSAGE);
  }
  if (movingId !== undefined) {
    const children = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.parentId, movingId))
      .limit(1);
    if (children.length) {
      throw new ServiceError(400, 'validation_error', CATEGORY_DEPTH_MESSAGE);
    }
  }
}

function matchConstraintError(error: unknown, needle: string): boolean {
  let cause: unknown = error;
  const seen = new Set<unknown>();
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause);
    if (cause.message.includes(needle)) return true;
    cause = cause.cause;
  }
  return false;
}

function siblingConflictError(parentId: number | null): ServiceError {
  return new ServiceError(
    409,
    'conflict',
    parentId === null ? '已存在同名一级分类' : '该父分类下已存在同名子分类',
  );
}

function isSlugUniqueError(error: unknown): boolean {
  return (
    matchConstraintError(error, 'categories.slug') ||
    matchConstraintError(error, 'categories_slug_idx')
  );
}

function isNameKeyUniqueError(error: unknown): boolean {
  return (
    matchConstraintError(error, 'categories.name_key') ||
    matchConstraintError(error, 'categories_root_name_key_idx') ||
    matchConstraintError(error, 'categories_child_name_key_idx')
  );
}

async function assertSiblingNameAvailable(
  db: Db,
  parentId: number | null,
  nameKey: string,
  excludeId?: number,
): Promise<void> {
  const parentCondition =
    parentId === null ? isNull(categories.parentId) : eq(categories.parentId, parentId);
  const conditions = [eq(categories.nameKey, nameKey), parentCondition];
  if (excludeId !== undefined) conditions.push(ne(categories.id, excludeId));

  const [duplicate] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(...conditions))
    .limit(1);
  if (duplicate) {
    throw siblingConflictError(parentId);
  }
}

/** 分配全局唯一 slug：无冲突时保持简洁基础 slug；跨目录同名时优先使用父级前缀，再追加递增序号。 */
async function allocateUniqueSlug(
  db: Db,
  baseSlug: string,
  parentId: number | null,
  excludeId?: number,
): Promise<string> {
  let parentSlug: string | null = null;
  if (parentId !== null) {
    const [parent] = await db
      .select({ slug: categories.slug })
      .from(categories)
      .where(eq(categories.id, parentId))
      .limit(1);
    parentSlug = parent?.slug ?? null;
  }

  const rows = await db.select({ id: categories.id, slug: categories.slug }).from(categories);
  const used = new Set<string>();
  for (const row of rows) {
    if (excludeId === undefined || row.id !== excludeId) used.add(row.slug);
  }

  const candidate = sliceCodePoints(baseSlug, MAX_SLUG_LENGTH);
  if (candidate && candidate !== UNCATEGORIZED_SLUG && !used.has(candidate)) {
    return candidate;
  }

  const prefixed = parentSlug
    ? sliceCodePoints(`${parentSlug}-${candidate}`, MAX_SLUG_LENGTH)
    : candidate;
  if (prefixed && prefixed !== UNCATEGORIZED_SLUG && !used.has(prefixed)) {
    return prefixed;
  }

  const stem = prefixed || candidate || 'category';
  for (let suffix = 2; ; suffix += 1) {
    const ending = `-${suffix}`;
    const next = `${sliceCodePoints(stem, MAX_SLUG_LENGTH - ending.length)}${ending}`;
    if (next !== UNCATEGORIZED_SLUG && !used.has(next)) {
      return next;
    }
  }
}

async function nextCategorySortOrder(db: Db, parentId: number | null): Promise<number> {
  const [orderRow] = await db.all<{ next_order: number }>(sql`
    SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order
    FROM categories
    WHERE ${parentId === null ? sql`parent_id IS NULL` : sql`parent_id = ${parentId}`}
  `);
  return Number(orderRow?.next_order ?? 0);
}

export async function createCategory(db: Db, input: CategoryInput): Promise<CategoryDto> {
  const { name, nameKey } = normalizeName(input.name, '分类名称');
  if (input.parentId !== undefined && input.parentId !== null) {
    await assertRootParent(db, input.parentId);
  }
  const parentId = input.parentId ?? null;

  await assertSiblingNameAvailable(db, parentId, nameKey);
  const [sortOrder, defaultVisibility] = await Promise.all([
    nextCategorySortOrder(db, parentId),
    input.visibility === undefined
      ? getDefaultVisibility(db, 'default_category_visibility')
      : Promise.resolve(input.visibility),
  ]);

  const maxSlugRetries = 3;
  for (let attempt = 0; attempt < maxSlugRetries; attempt += 1) {
    const slug = await allocateUniqueSlug(db, nameKey, parentId);
    try {
      const [created] = await db
        .insert(categories)
        .values({
          name,
          slug,
          nameKey,
          parentId,
          icon: input.icon ?? null,
          viewMode: input.viewMode ?? 'comfortable',
          sortOrder,
          visibility: input.visibility ?? defaultVisibility,
        })
        .returning({ id: categories.id });
      return getCategoryDto(db, created.id);
    } catch (error) {
      if (isNameKeyUniqueError(error)) throw siblingConflictError(parentId);
      if (isSlugUniqueError(error) && attempt + 1 < maxSlugRetries) continue;
      throw error;
    }
  }
  throw new ServiceError(409, 'conflict', '分类标识分配冲突，请重试');
}

/** 从 startId 沿 parentId 上溯，判断 nodeId 是否在祖先链上（含自身），用于循环检测。 */
async function isSelfOrAncestor(db: Db, nodeId: number, startId: number): Promise<boolean> {
  let current: number | null = startId;
  const seen = new Set<number>();
  while (current !== null && !seen.has(current)) {
    if (current === nodeId) return true;
    seen.add(current);
    const [row] = await db
      .select({ parentId: categories.parentId })
      .from(categories)
      .where(eq(categories.id, current));
    current = row?.parentId ?? null;
  }
  return false;
}

export async function updateCategory(
  db: Db,
  id: number,
  input: CategoryWrite,
): Promise<CategoryDto> {
  const [current] = await db.all<{
    id: number;
    slug: string;
    name_key: string;
    system_key: CategorySystemKey | null;
    parent_id: number | null;
    visibility: Visibility;
    effective_visibility: Visibility;
  }>(sql`
    SELECT c.id, c.slug, c.name_key, c.system_key, c.parent_id, c.visibility,
      ${joinedCategoryEffectiveVisibility({ category: 'c', parent: 'cp' })} AS effective_visibility
    FROM categories c
    LEFT JOIN categories cp ON cp.id = c.parent_id
    WHERE c.id = ${id}
    LIMIT 1
  `);
  if (!current) throw new ServiceError(404, 'not_found', '分类不存在');

  const updates: Partial<typeof categories.$inferInsert> = {};
  const targetParent = input.parentId !== undefined ? input.parentId : current.parent_id;

  if (input.parentId !== undefined) {
    if (current.system_key === COMMON_SYSTEM_KEY && targetParent !== null) {
      throw new ServiceError(400, 'validation_error', COMMON_CATEGORY_PARENT_MESSAGE);
    }
    if (targetParent !== null) {
      if (targetParent === id) {
        throw new ServiceError(400, 'validation_error', '不能移动到自身内部');
      }
      await assertRootParent(db, targetParent, id);
    }
    updates.parentId = targetParent;
    if (targetParent !== current.parent_id) {
      updates.sortOrder = await nextCategorySortOrder(db, targetParent);
      if (input.visibility === undefined) {
        const targetParentVisibility: Visibility =
          targetParent === null ? 'public' : await getCategoryEffectiveVisibility(db, targetParent);
        updates.visibility = solidifyVisibility({
          currentVisibility: current.visibility,
          sourceEffectiveVisibility: current.effective_visibility,
          targetParentEffectiveVisibility: targetParentVisibility,
        });
      }
    }
  }

  const normalizedName =
    input.name !== undefined ? normalizeName(input.name, '分类名称') : undefined;
  const targetNameKey = normalizedName ? normalizedName.nameKey : current.name_key;

  if (normalizedName || targetParent !== current.parent_id) {
    await assertSiblingNameAvailable(db, targetParent, targetNameKey, id);
  }

  const needsSlugAllocation = Boolean(
    normalizedName && normalizedName.nameKey !== current.name_key,
  );
  if (normalizedName) {
    updates.name = normalizedName.name;
    updates.nameKey = normalizedName.nameKey;
  }

  if (input.visibility !== undefined) updates.visibility = input.visibility;
  if (input.icon !== undefined) updates.icon = input.icon;
  if (input.viewMode !== undefined) updates.viewMode = input.viewMode;

  if (Object.keys(updates).length > 0) {
    const maxSlugRetries = needsSlugAllocation ? 3 : 1;
    for (let attempt = 0; attempt < maxSlugRetries; attempt += 1) {
      if (needsSlugAllocation && normalizedName) {
        updates.slug = await allocateUniqueSlug(db, normalizedName.nameKey, targetParent, id);
      }
      try {
        await db
          .update(categories)
          .set({ ...updates, updatedAt: sql`CURRENT_TIMESTAMP` })
          .where(eq(categories.id, id));
        return getCategoryDto(db, id);
      } catch (error) {
        if (isNameKeyUniqueError(error)) throw siblingConflictError(targetParent);
        if (needsSlugAllocation && isSlugUniqueError(error) && attempt + 1 < maxSlugRetries) {
          continue;
        }
        throw error;
      }
    }
    throw new ServiceError(409, 'conflict', '分类标识分配冲突，请重试');
  }

  return getCategoryDto(db, id);
}

function buildNonEmptyCategoryDeleteMessage(childCount: number, bookmarkCount: number): string {
  const parts: string[] = [];
  if (childCount > 0) parts.push(`${childCount} 个子分类`);
  if (bookmarkCount > 0) parts.push(`${bookmarkCount} 个书签`);
  if (parts.length === 0) return '分类内容发生并发变更，请刷新后重试';
  return `该分类下还有 ${parts.join('和')}，请先移走或删除后再删除分类`;
}

async function readCategoryChildAndBookmarkCounts(
  db: Db,
  id: number,
): Promise<{ childCount: number; bookmarkCount: number }> {
  const [[childRow], [bookmarkRow]] = await Promise.all([
    db.all<{ count: number }>(
      sql`SELECT COUNT(*) AS count FROM categories WHERE parent_id = ${id}`,
    ),
    db.all<{ count: number }>(
      sql`SELECT COUNT(*) AS count FROM bookmarks WHERE category_id = ${id}`,
    ),
  ]);
  return {
    childCount: Number(childRow?.count ?? 0),
    bookmarkCount: Number(bookmarkRow?.count ?? 0),
  };
}

export async function deleteCategory(db: Db, id: number): Promise<void> {
  const [current] = await db
    .select({ id: categories.id, systemKey: categories.systemKey })
    .from(categories)
    .where(eq(categories.id, id));
  if (!current) throw new ServiceError(404, 'not_found', '分类不存在');
  if (current.systemKey === COMMON_SYSTEM_KEY) {
    throw new ServiceError(400, 'validation_error', COMMON_CATEGORY_DELETE_MESSAGE);
  }

  const { childCount, bookmarkCount } = await readCategoryChildAndBookmarkCounts(db, id);
  if (childCount > 0 || bookmarkCount > 0) {
    throw new ServiceError(
      409,
      'conflict',
      buildNonEmptyCategoryDeleteMessage(childCount, bookmarkCount),
    );
  }

  // 条件删除：即使存在并发写入，也不会删除系统保留分类或刚写入内容的分类。
  const deleted = await db
    .delete(categories)
    .where(
      and(
        eq(categories.id, id),
        isNull(categories.systemKey),
        sql`NOT EXISTS (SELECT 1 FROM categories c WHERE c.parent_id = ${categories.id})`,
        sql`NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.category_id = ${categories.id})`,
      ),
    )
    .returning({ id: categories.id });

  if (deleted.length === 0) {
    const [latest] = await db
      .select({ id: categories.id, systemKey: categories.systemKey })
      .from(categories)
      .where(eq(categories.id, id));
    if (!latest) throw new ServiceError(404, 'not_found', '分类不存在');
    if (latest.systemKey === COMMON_SYSTEM_KEY) {
      throw new ServiceError(400, 'validation_error', COMMON_CATEGORY_DELETE_MESSAGE);
    }
    const latestCounts = await readCategoryChildAndBookmarkCounts(db, id);
    throw new ServiceError(
      409,
      'conflict',
      buildNonEmptyCategoryDeleteMessage(latestCounts.childCount, latestCounts.bookmarkCount),
    );
  }
}

export async function reorderCategories(db: Db, ids: number[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) throw new ServiceError(400, 'validation_error', '至少需要一个分类');
  if (unique.length > 500) {
    throw new ServiceError(400, 'validation_error', '一次最多排序 500 个分类');
  }

  const rows: Array<{ id: number; parentId: number | null }> = [];
  for (let index = 0; index < unique.length; index += 100) {
    rows.push(
      ...(await db
        .select({ id: categories.id, parentId: categories.parentId })
        .from(categories)
        .where(inArray(categories.id, unique.slice(index, index + 100)))),
    );
  }
  if (rows.length !== unique.length) {
    throw new ServiceError(404, 'not_found', '某些分类不存在');
  }
  const parents = new Set(rows.map((row) => row.parentId ?? null));
  if (parents.size > 1) throw new ServiceError(400, 'validation_error', '只能对同一层级分类排序');

  const parentId = rows[0].parentId ?? null;
  const parentGuard =
    parentId === null ? isNull(categories.parentId) : eq(categories.parentId, parentId);
  await batchUpdateSortOrders(
    db,
    categories,
    categories.id,
    unique.map((id, index) => ({ id, sortOrder: index })),
    parentGuard,
  );
}
