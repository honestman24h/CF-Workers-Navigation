import type {
  Bookmark as BookmarkDto,
  FaviconPreview,
  MetadataPreview,
  Visibility,
} from '../../shared/api/types';
import type { IconProxySigner } from '../icon-proxy';
import type { FaviconOpts } from '../metadata/types';
import type { Db } from '../types';

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { attachBookmarkIconProxy } from '../icon-proxy';
import { faviconUrlFor, fetchBookmarkMetadata } from '../metadata';
import { bookmarks } from '../schema';
import { getBookmarkCreateSettings, getFaviconSettings } from '../settings';
import { normalizeUrl } from '../url';
import {
  joinedBookmarkEffectiveVisibility,
  joinedPublicBookmarkCondition,
  solidifyVisibility,
} from '../visibility';
import { assertCategoryExists, getCategoryEffectiveVisibility } from './categories';
import { ServiceError } from './errors';
import { batchUpdatePinnedOrders, batchUpdateSortOrders } from './reorder';

type BookmarkRow = {
  id: number;
  visibility: Visibility;
  effective_visibility: Visibility;
  title: string;
  url: string;
  description: string | null;
  icon_url: string | null;
  sort_order: number;
  pinned: number;
  pinned_order: number | null;
  category_id: number | null;
  category_name: string | null;
  category_slug: string | null;
  created_at: string;
  updated_at: string;
};

export type BookmarkWrite = {
  visibility?: Visibility;
  title: string;
  url: string;
  description?: string | null;
  iconUrl?: string | null;
  categoryId?: number | null;
  pinned?: boolean;
};

export { normalizeUrl };

function toDto(row: BookmarkRow): BookmarkDto {
  const pinned = Boolean(row.pinned);
  return {
    id: row.id,
    visibility: row.visibility,
    effectiveVisibility: row.effective_visibility,
    title: row.title,
    url: row.url,
    description: row.description,
    iconUrl: row.icon_url,
    sortOrder: row.sort_order,
    pinned,
    pinnedOrder: pinned ? row.pinned_order : null,
    categoryId: row.category_id,
    categorySlug: row.category_slug,
    categoryName: row.category_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const bookmarkColumns = sql`
  b.id,
  b.visibility,
  ${joinedBookmarkEffectiveVisibility({ bookmark: 'b', category: 'c', parent: 'cp' })} AS effective_visibility,
  b.title,
  b.url,
  b.description,
  b.icon_url,
  b.sort_order,
  b.pinned,
  b.pinned_order,
  b.category_id,
  c.name AS category_name,
  c.slug AS category_slug,
  b.created_at,
  b.updated_at
`;

const bookmarkJoins = sql`
  FROM bookmarks b
  LEFT JOIN categories c ON c.id = b.category_id
  LEFT JOIN categories cp ON cp.id = c.parent_id
`;

function resolveFaviconOpts(db: Db, preloaded?: FaviconOpts): Promise<FaviconOpts> {
  return preloaded ? Promise.resolve(preloaded) : getFaviconSettings(db);
}

/** 读取当前身份可见的全部书签（用于整站快照）。 */
export async function listAllBookmarks(db: Db, authed: boolean): Promise<BookmarkDto[]> {
  const publicCondition = joinedPublicBookmarkCondition({
    bookmark: 'b',
    category: 'c',
    parent: 'cp',
  });
  const rows = await db.all<BookmarkRow>(sql`
    SELECT ${bookmarkColumns}
    ${bookmarkJoins}
    ${authed ? sql`` : sql`WHERE ${publicCondition}`}
    ORDER BY b.category_id IS NULL ASC, b.category_id ASC, b.sort_order ASC, b.id ASC
  `);
  return rows.map(toDto);
}

async function getRawBookmark(db: Db, id: number): Promise<BookmarkDto> {
  const [row] = await db.all<BookmarkRow>(sql`
    SELECT ${bookmarkColumns}
    ${bookmarkJoins}
    WHERE b.id = ${id}
    LIMIT 1
  `);
  if (!row) throw new ServiceError(404, 'not_found', 'Bookmark not found');
  return toDto(row);
}

export async function getBookmark(
  db: Db,
  id: number,
  iconSigner: IconProxySigner,
  preloadedFaviconOpts?: FaviconOpts,
): Promise<BookmarkDto> {
  const [bookmark, faviconOpts] = await Promise.all([
    getRawBookmark(db, id),
    resolveFaviconOpts(db, preloadedFaviconOpts),
  ]);
  return attachBookmarkIconProxy(iconSigner, bookmark, faviconOpts);
}

export async function previewBookmarkMetadata(
  db: Db,
  url: string,
  iconSigner: IconProxySigner,
): Promise<MetadataPreview> {
  const faviconOpts = await getFaviconSettings(db);
  const result = await fetchBookmarkMetadata(url, faviconOpts);
  const iconProxyUrl = await iconSigner.sign({
    pageUrl: url,
    iconUrl: result.metadata.iconUrl,
    scope: 'private',
    faviconOpts,
  });
  return { ...result.metadata, iconProxyUrl };
}

export async function previewBookmarkFavicon(
  db: Db,
  url: string,
  iconSigner: IconProxySigner,
): Promise<FaviconPreview> {
  const faviconOpts = await getFaviconSettings(db);
  const iconUrl = faviconUrlFor(url, faviconOpts);
  const iconProxyUrl = await iconSigner.sign({
    pageUrl: url,
    iconUrl,
    scope: 'private',
    faviconOpts,
  });
  return {
    url,
    iconUrl,
    iconProxyUrl,
    source: iconUrl ? 'proxy' : 'none',
  };
}

async function assertNotDuplicate(
  db: Db,
  url: string,
  categoryId: number | null,
  excludeId?: number,
) {
  const normalized = normalizeUrl(url);
  const categoryScope =
    categoryId === null ? isNull(bookmarks.categoryId) : eq(bookmarks.categoryId, categoryId);
  const rows = await db
    .select({ id: bookmarks.id })
    .from(bookmarks)
    .where(and(eq(bookmarks.urlNormalized, normalized), categoryScope));
  if (rows.some((row) => row.id !== excludeId)) {
    throw new ServiceError(
      409,
      'conflict',
      categoryId === null ? '未分类中已存在相同网址' : '该分类下已存在相同网址',
    );
  }
}

async function nextBookmarkSortOrder(db: Db, categoryId: number | null): Promise<number> {
  const [orderRow] = await db.all<{ next_order: number }>(sql`
    SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order
    FROM bookmarks
    WHERE ${categoryId === null ? sql`category_id IS NULL` : sql`category_id = ${categoryId}`}
  `);
  return Number(orderRow?.next_order ?? 0);
}

async function nextBookmarkPinnedOrder(db: Db): Promise<number> {
  const [orderRow] = await db.all<{ next_order: number }>(sql`
    SELECT COALESCE(MAX(pinned_order), -1) + 1 AS next_order
    FROM bookmarks
    WHERE pinned = 1
  `);
  return Number(orderRow?.next_order ?? 0);
}

export async function createBookmark(
  db: Db,
  input: BookmarkWrite,
  iconSigner: IconProxySigner,
): Promise<BookmarkDto> {
  const categoryId = input.categoryId ?? null;
  const normalized = normalizeUrl(input.url);
  const pinned = input.pinned === true;
  const [, , sortOrder, pinnedOrder, createSettings] = await Promise.all([
    categoryId !== null ? assertCategoryExists(db, categoryId) : Promise.resolve(),
    assertNotDuplicate(db, input.url, categoryId),
    nextBookmarkSortOrder(db, categoryId),
    pinned ? nextBookmarkPinnedOrder(db) : Promise.resolve(null),
    getBookmarkCreateSettings(db),
  ]);
  const visibility = input.visibility ?? createSettings.defaultBookmarkVisibility;
  const iconUrl =
    input.iconUrl === undefined ? faviconUrlFor(input.url, createSettings) || null : input.iconUrl;
  const [bookmark] = await db
    .insert(bookmarks)
    .values({
      title: input.title,
      url: input.url,
      description: input.description,
      iconUrl,
      categoryId,
      sortOrder,
      pinned,
      pinnedOrder,
      visibility,
      urlNormalized: normalized,
    })
    .returning({ id: bookmarks.id });
  return getBookmark(db, bookmark.id, iconSigner, createSettings);
}

export async function updateBookmark(
  db: Db,
  id: number,
  input: Partial<BookmarkWrite>,
  iconSigner: IconProxySigner,
): Promise<BookmarkDto> {
  const [current] = await db.all<{
    id: number;
    url: string;
    category_id: number | null;
    visibility: Visibility;
    effective_visibility: Visibility;
    pinned: number;
    pinned_order: number | null;
  }>(sql`
    SELECT b.id, b.url, b.category_id, b.visibility, b.pinned, b.pinned_order,
      ${joinedBookmarkEffectiveVisibility({ bookmark: 'b', category: 'c', parent: 'cp' })} AS effective_visibility
    FROM bookmarks b
    LEFT JOIN categories c ON c.id = b.category_id
    LEFT JOIN categories cp ON cp.id = c.parent_id
    WHERE b.id = ${id}
    LIMIT 1
  `);
  if (!current) throw new ServiceError(404, 'not_found', 'Bookmark not found');

  const currentlyPinned = Boolean(current.pinned);
  const needsNewPinnedOrder =
    input.pinned === true && (!currentlyPinned || current.pinned_order === null);
  const targetCategoryId = input.categoryId !== undefined ? input.categoryId : current.category_id;
  const targetUrl = input.url ?? current.url;
  const categoryChanged = targetCategoryId !== current.category_id;
  const [targetCategoryVisibility, , nextSortOrder, nextPinnedOrder] = await Promise.all([
    categoryChanged && targetCategoryId !== null
      ? getCategoryEffectiveVisibility(db, targetCategoryId)
      : input.categoryId !== undefined && input.categoryId !== null
        ? assertCategoryExists(db, input.categoryId).then(() => 'public' as Visibility)
        : Promise.resolve<Visibility>('public'),
    input.url !== undefined || categoryChanged
      ? assertNotDuplicate(db, targetUrl, targetCategoryId, id)
      : Promise.resolve(),
    categoryChanged
      ? nextBookmarkSortOrder(db, targetCategoryId ?? null)
      : Promise.resolve(undefined),
    needsNewPinnedOrder ? nextBookmarkPinnedOrder(db) : Promise.resolve(undefined),
  ]);

  const nextVisibility =
    input.visibility !== undefined
      ? input.visibility
      : categoryChanged
        ? solidifyVisibility({
            currentVisibility: current.visibility,
            sourceEffectiveVisibility: current.effective_visibility,
            targetParentEffectiveVisibility: targetCategoryVisibility,
          })
        : undefined;

  const pinnedPatch =
    input.pinned === undefined
      ? {}
      : input.pinned
        ? needsNewPinnedOrder
          ? { pinned: true, pinnedOrder: nextPinnedOrder ?? 0 }
          : {}
        : { pinned: false, pinnedOrder: null };

  const [bookmark] = await db
    .update(bookmarks)
    .set({
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.url !== undefined
        ? { url: input.url, urlNormalized: normalizeUrl(input.url) }
        : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.iconUrl !== undefined ? { iconUrl: input.iconUrl } : {}),
      ...(nextVisibility !== undefined ? { visibility: nextVisibility } : {}),
      ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
      ...(nextSortOrder !== undefined ? { sortOrder: nextSortOrder } : {}),
      ...pinnedPatch,
      updatedAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(eq(bookmarks.id, id))
    .returning({ id: bookmarks.id });
  if (!bookmark) throw new ServiceError(404, 'not_found', 'Bookmark not found');
  return getBookmark(db, bookmark.id, iconSigner);
}

export async function deleteBookmark(db: Db, id: number): Promise<void> {
  const rows = await db
    .delete(bookmarks)
    .where(eq(bookmarks.id, id))
    .returning({ id: bookmarks.id });
  if (rows.length === 0) throw new ServiceError(404, 'not_found', 'Bookmark not found');
}

export async function reorderBookmarks(db: Db, ids: number[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) throw new ServiceError(400, 'validation_error', '至少需要一个书签');
  if (unique.length > 500) {
    throw new ServiceError(400, 'validation_error', '一次最多排序 500 个书签');
  }

  const rows: Array<{
    id: number;
    categoryId: number | null;
    sortOrder: number;
  }> = [];
  for (let index = 0; index < unique.length; index += 100) {
    rows.push(
      ...(await db
        .select({
          id: bookmarks.id,
          categoryId: bookmarks.categoryId,
          sortOrder: bookmarks.sortOrder,
        })
        .from(bookmarks)
        .where(inArray(bookmarks.id, unique.slice(index, index + 100)))),
    );
  }
  if (rows.length !== unique.length) {
    throw new ServiceError(404, 'not_found', '某些书签不存在');
  }
  const categoriesSet = new Set(rows.map((row) => row.categoryId ?? null));
  if (categoriesSet.size > 1) {
    throw new ServiceError(400, 'validation_error', '只能对同一分类内的书签排序');
  }

  const categoryId = rows[0].categoryId ?? null;
  const scopeGuard =
    categoryId === null ? isNull(bookmarks.categoryId) : eq(bookmarks.categoryId, categoryId);
  const existingSorted = [...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const slots = existingSorted.map((row) => row.sortOrder);
  const strictlyIncreasing = slots.every((value, index) => index === 0 || value > slots[index - 1]);

  const updates: Array<{ id: number; sortOrder: number }> = [];
  if (strictlyIncreasing) {
    const currentById = new Map(rows.map((row) => [row.id, row.sortOrder]));
    for (let index = 0; index < unique.length; index += 1) {
      const id = unique[index];
      const nextOrder = slots[index];
      if (currentById.get(id) !== nextOrder) {
        updates.push({ id, sortOrder: nextOrder });
      }
    }
  } else {
    const allInScope = await db
      .select({ id: bookmarks.id, sortOrder: bookmarks.sortOrder })
      .from(bookmarks)
      .where(scopeGuard)
      .orderBy(bookmarks.sortOrder, bookmarks.id);

    const targetSet = new Set(unique);
    const currentById = new Map(allInScope.map((row) => [row.id, row.sortOrder]));
    let cursor = 0;
    for (let index = 0; index < allInScope.length; index += 1) {
      const nextId = targetSet.has(allInScope[index].id) ? unique[cursor++] : allInScope[index].id;
      if (currentById.get(nextId) !== index) {
        updates.push({ id: nextId, sortOrder: index });
      }
    }
  }

  if (updates.length > 0) {
    await batchUpdateSortOrders(db, bookmarks, bookmarks.id, updates, scopeGuard);
  }
}

export async function reorderPinnedBookmarks(db: Db, ids: number[]): Promise<void> {
  if (ids.length === 0) throw new ServiceError(400, 'validation_error', '至少需要一个常用书签');
  if (ids.length > 500) {
    throw new ServiceError(400, 'validation_error', '一次最多排序 500 个常用书签');
  }
  const unique = [...new Set(ids)];
  if (unique.length !== ids.length) {
    throw new ServiceError(400, 'validation_error', '书签 ID 不能重复');
  }

  const rows: Array<{
    id: number;
    pinned: boolean;
    pinnedOrder: number | null;
  }> = [];
  for (let index = 0; index < unique.length; index += 90) {
    rows.push(
      ...(await db
        .select({
          id: bookmarks.id,
          pinned: bookmarks.pinned,
          pinnedOrder: bookmarks.pinnedOrder,
        })
        .from(bookmarks)
        .where(inArray(bookmarks.id, unique.slice(index, index + 90)))),
    );
  }
  if (rows.length !== unique.length) {
    throw new ServiceError(404, 'not_found', '某些书签不存在');
  }
  if (rows.some((row) => !row.pinned)) {
    throw new ServiceError(400, 'validation_error', '只能对已加入常用的书签排序');
  }

  const existingSorted = [...rows].sort((a, b) => {
    const orderA = a.pinnedOrder ?? Number.MAX_SAFE_INTEGER;
    const orderB = b.pinnedOrder ?? Number.MAX_SAFE_INTEGER;
    return orderA - orderB || a.id - b.id;
  });
  const slots = existingSorted.map((row) => row.pinnedOrder);
  const strictlyIncreasing = slots.every(
    (value, index): value is number =>
      value !== null && value >= 0 && (index === 0 || value > (slots[index - 1] ?? -1)),
  );

  const updates: Array<{ id: number; pinnedOrder: number }> = [];
  if (strictlyIncreasing) {
    const currentById = new Map(rows.map((row) => [row.id, row.pinnedOrder]));
    for (let index = 0; index < unique.length; index += 1) {
      const id = unique[index];
      const nextOrder = slots[index]!;
      if (currentById.get(id) !== nextOrder) {
        updates.push({ id, pinnedOrder: nextOrder });
      }
    }
  } else {
    const allPinned = await db
      .select({ id: bookmarks.id, pinnedOrder: bookmarks.pinnedOrder })
      .from(bookmarks)
      .where(eq(bookmarks.pinned, true))
      .orderBy(sql`${bookmarks.pinnedOrder} IS NULL ASC`, bookmarks.pinnedOrder, bookmarks.id);

    const targetSet = new Set(unique);
    const currentById = new Map(allPinned.map((row) => [row.id, row.pinnedOrder]));
    let cursor = 0;
    for (let index = 0; index < allPinned.length; index += 1) {
      const nextId = targetSet.has(allPinned[index].id) ? unique[cursor++] : allPinned[index].id;
      if (currentById.get(nextId) !== index) {
        updates.push({ id: nextId, pinnedOrder: index });
      }
    }
  }

  if (updates.length > 0) {
    await batchUpdatePinnedOrders(db, updates);
  }
}
