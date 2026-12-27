import type {
  BookmarkBatchDeleteResponse,
  BookmarkBatchMoveResponse,
  BookmarkBatchPinResponse,
  BookmarkBatchRequest,
  BookmarkBatchResponse,
  BookmarkBatchUnpinResponse,
  BookmarkBatchVisibilityResponse,
  Visibility,
} from '../../shared/api/types';
import type { Db } from '../types';

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { BOOKMARK_BATCH_MAX_IDS } from '../../shared/api/types';
import { bookmarks } from '../schema';
import {
  joinedBookmarkEffectiveVisibility,
  joinedCategoryEffectiveVisibility,
  solidifyVisibility,
} from '../visibility';
import { getCategoryEffectiveVisibility } from './categories';
import { ServiceError } from './errors';

// 每条 DELETE / SELECT / 简单 UPDATE IN (...) 绑定最多 90 个 ID 参数，严格低于 D1 单语句 100 参数硬上限。
const ID_CHUNK_SIZE = 90;
// 每条批量移动 UPDATE 绑定 1 (categoryId) + 18 * 5 (2×visibility CASE + 2×sortOrder CASE + 1×IN) = 91 <= 100。
const MOVE_CHUNK_SIZE = 18;
// 每条批量置顶 UPDATE 绑定 1 (pinned=true) + 30 * 3 (CASE WHEN + IN) + 1 (pinned=false 守卫) = 92 <= 100。
const PIN_CHUNK_SIZE = 30;

type BatchMoveRow = {
  id: number;
  category_id: number | null;
  visibility: Visibility;
  effective_visibility: Visibility;
  url_normalized: string;
};

function matchErrorChain(error: unknown, needle: string): boolean {
  let cause: unknown = error;
  const seen = new Set<unknown>();
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause);
    if (cause.message.includes(needle)) return true;
    cause = cause.cause;
  }
  return false;
}

function normalizeBatchIds(ids: readonly number[]): number[] {
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    throw new ServiceError(400, 'validation_error', '至少需要选择一个书签');
  }
  if (unique.length > BOOKMARK_BATCH_MAX_IDS) {
    throw new ServiceError(
      400,
      'validation_error',
      `一次最多批量操作 ${BOOKMARK_BATCH_MAX_IDS} 个书签`,
    );
  }
  return unique;
}

async function loadBookmarksForMove(
  db: Db,
  uniqueIds: readonly number[],
): Promise<Map<number, BatchMoveRow>> {
  const byId = new Map<number, BatchMoveRow>();
  for (let start = 0; start < uniqueIds.length; start += ID_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(start, start + ID_CHUNK_SIZE);
    const idParams = sql.join(
      chunk.map((id) => sql`${id}`),
      sql`, `,
    );
    const rows = await db.all<BatchMoveRow>(sql`
      SELECT
        b.id,
        b.category_id,
        b.visibility,
        b.url_normalized,
        ${joinedBookmarkEffectiveVisibility({ bookmark: 'b', category: 'c', parent: 'cp' })} AS effective_visibility
      FROM bookmarks b
      LEFT JOIN categories c ON c.id = b.category_id
      LEFT JOIN categories cp ON cp.id = c.parent_id
      WHERE b.id IN (${idParams})
    `);
    for (const row of rows) {
      byId.set(row.id, row);
    }
  }
  return byId;
}

async function batchMoveBookmarks(
  db: Db,
  uniqueIds: readonly number[],
  targetCategoryId: number | null,
): Promise<BookmarkBatchMoveResponse> {
  const targetScope =
    targetCategoryId === null
      ? isNull(bookmarks.categoryId)
      : eq(bookmarks.categoryId, targetCategoryId);

  const maxAttempts = 2;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const targetCategoryVisibility =
      targetCategoryId !== null
        ? await getCategoryEffectiveVisibility(db, targetCategoryId)
        : ('public' as Visibility);

    const [rowsById, existingTargetUrls, orderRows] = await Promise.all([
      loadBookmarksForMove(db, uniqueIds),
      db.select({ urlNormalized: bookmarks.urlNormalized }).from(bookmarks).where(targetScope),
      db.all<{ next_order: number }>(sql`
        SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order
        FROM bookmarks
        WHERE ${targetCategoryId === null ? sql`category_id IS NULL` : sql`category_id = ${targetCategoryId}`}
      `),
    ]);

    const occupiedUrls = new Set(existingTargetUrls.map((row) => row.urlNormalized));
    let nextSortOrder = Number(orderRows[0]?.next_order ?? 0);
    let skippedMissing = 0;
    let skippedConflicts = 0;
    const planned: Array<{ id: number; visibility: Visibility; sortOrder: number }> = [];

    for (const id of uniqueIds) {
      const row = rowsById.get(id);
      if (!row) {
        skippedMissing += 1;
        continue;
      }
      if (row.category_id === targetCategoryId) {
        continue;
      }
      if (occupiedUrls.has(row.url_normalized)) {
        skippedConflicts += 1;
        continue;
      }
      occupiedUrls.add(row.url_normalized);
      const nextVisibility = solidifyVisibility({
        currentVisibility: row.visibility,
        sourceEffectiveVisibility: row.effective_visibility,
        targetParentEffectiveVisibility: targetCategoryVisibility,
      });
      planned.push({
        id: row.id,
        visibility: nextVisibility,
        sortOrder: nextSortOrder,
      });
      nextSortOrder += 1;
    }

    if (planned.length === 0) {
      return {
        affected: 0,
        skippedConflicts,
        skippedMissing,
      };
    }

    const statements = [];
    for (let start = 0; start < planned.length; start += MOVE_CHUNK_SIZE) {
      const chunk = planned.slice(start, start + MOVE_CHUNK_SIZE);
      const visibilityCases = chunk.map((item) => sql`WHEN ${item.id} THEN ${item.visibility}`);
      const sortOrderCases = chunk.map((item) => sql`WHEN ${item.id} THEN ${item.sortOrder}`);
      const chunkIds = chunk.map((item) => item.id);
      statements.push(
        db
          .update(bookmarks)
          .set({
            categoryId: targetCategoryId,
            visibility: sql`CASE ${bookmarks.id} ${sql.join(visibilityCases, sql` `)} END`,
            sortOrder: sql`CASE ${bookmarks.id} ${sql.join(sortOrderCases, sql` `)} END`,
            updatedAt: sql`CURRENT_TIMESTAMP`,
          })
          .where(inArray(bookmarks.id, chunkIds))
          .returning({ id: bookmarks.id }),
      );
    }

    try {
      const results = await db.batch(statements as [(typeof statements)[0], ...typeof statements]);
      const affected = results.reduce((sum, rows) => sum + rows.length, 0);
      return {
        affected,
        skippedConflicts,
        skippedMissing: skippedMissing + (planned.length - affected),
      };
    } catch (error) {
      if (matchErrorChain(error, 'UNIQUE constraint failed')) {
        if (attempt + 1 < maxAttempts) continue;
        throw new ServiceError(409, 'conflict', '目标分类中存在并发新增的重复网址，请刷新后重试');
      }
      if (targetCategoryId !== null && matchErrorChain(error, 'FOREIGN KEY constraint failed')) {
        throw new ServiceError(404, 'not_found', '分类不存在');
      }
      throw error;
    }
  }

  throw new ServiceError(409, 'conflict', '目标分类中存在并发新增的重复网址，请刷新后重试');
}

type BatchVisibilityRow = {
  id: number;
  category_effective_visibility: Visibility;
};

async function loadBookmarksForVisibility(
  db: Db,
  uniqueIds: readonly number[],
): Promise<Map<number, BatchVisibilityRow>> {
  const byId = new Map<number, BatchVisibilityRow>();
  for (let start = 0; start < uniqueIds.length; start += ID_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(start, start + ID_CHUNK_SIZE);
    const idParams = sql.join(
      chunk.map((id) => sql`${id}`),
      sql`, `,
    );
    const rows = await db.all<BatchVisibilityRow>(sql`
      SELECT
        b.id,
        CASE
          WHEN b.category_id IS NULL THEN 'public'
          ELSE ${joinedCategoryEffectiveVisibility({ category: 'c', parent: 'cp' })}
        END AS category_effective_visibility
      FROM bookmarks b
      LEFT JOIN categories c ON c.id = b.category_id
      LEFT JOIN categories cp ON cp.id = c.parent_id
      WHERE b.id IN (${idParams})
    `);
    for (const row of rows) {
      byId.set(row.id, row);
    }
  }
  return byId;
}

async function batchVisibilityBookmarks(
  db: Db,
  uniqueIds: readonly number[],
  visibility: Visibility,
): Promise<BookmarkBatchVisibilityResponse> {
  const rowsById = await loadBookmarksForVisibility(db, uniqueIds);
  const matchedIds = uniqueIds.filter((id) => rowsById.has(id));
  if (matchedIds.length === 0) {
    return {
      affected: 0,
      inheritedPrivateCount: 0,
      skippedMissing: uniqueIds.length,
    };
  }

  const statements = [];
  for (let start = 0; start < matchedIds.length; start += ID_CHUNK_SIZE) {
    const chunk = matchedIds.slice(start, start + ID_CHUNK_SIZE);
    statements.push(
      db
        .update(bookmarks)
        .set({
          visibility,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(inArray(bookmarks.id, chunk))
        .returning({ id: bookmarks.id }),
    );
  }
  const results = await db.batch(statements as [(typeof statements)[0], ...typeof statements]);
  const updatedIds = results.flatMap((rows) => rows.map((row) => row.id));
  const inheritedPrivateCount =
    visibility === 'public'
      ? updatedIds.filter((id) => rowsById.get(id)?.category_effective_visibility === 'private')
          .length
      : 0;

  return {
    affected: updatedIds.length,
    inheritedPrivateCount,
    skippedMissing: uniqueIds.length - updatedIds.length,
  };
}

async function loadBookmarksPinState(
  db: Db,
  uniqueIds: readonly number[],
): Promise<Map<number, boolean>> {
  const byId = new Map<number, boolean>();
  for (let start = 0; start < uniqueIds.length; start += ID_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(start, start + ID_CHUNK_SIZE);
    const rows = await db
      .select({ id: bookmarks.id, pinned: bookmarks.pinned })
      .from(bookmarks)
      .where(inArray(bookmarks.id, chunk));
    for (const row of rows) {
      byId.set(row.id, row.pinned);
    }
  }
  return byId;
}

async function batchPinBookmarks(
  db: Db,
  uniqueIds: readonly number[],
): Promise<BookmarkBatchPinResponse> {
  const [pinStateById, orderRows] = await Promise.all([
    loadBookmarksPinState(db, uniqueIds),
    db.all<{ next_order: number }>(sql`
      SELECT COALESCE(MAX(pinned_order), -1) + 1 AS next_order
      FROM bookmarks
      WHERE pinned = 1
    `),
  ]);

  let nextPinnedOrder = Number(orderRows[0]?.next_order ?? 0);
  let skippedMissing = 0;
  let skippedAlreadyPinned = 0;
  const planned: Array<{ id: number; pinnedOrder: number }> = [];

  for (const id of uniqueIds) {
    const pinned = pinStateById.get(id);
    if (pinned === undefined) {
      skippedMissing += 1;
      continue;
    }
    if (pinned) {
      skippedAlreadyPinned += 1;
      continue;
    }
    planned.push({ id, pinnedOrder: nextPinnedOrder });
    nextPinnedOrder += 1;
  }

  let affected = 0;
  if (planned.length > 0) {
    const statements = [];
    for (let start = 0; start < planned.length; start += PIN_CHUNK_SIZE) {
      const chunk = planned.slice(start, start + PIN_CHUNK_SIZE);
      const cases = chunk.map((item) => sql`WHEN ${item.id} THEN ${item.pinnedOrder}`);
      const chunkIds = chunk.map((item) => item.id);
      statements.push(
        db
          .update(bookmarks)
          .set({
            pinned: true,
            pinnedOrder: sql`CASE ${bookmarks.id} ${sql.join(cases, sql` `)} END`,
            updatedAt: sql`CURRENT_TIMESTAMP`,
          })
          .where(and(inArray(bookmarks.id, chunkIds), eq(bookmarks.pinned, false)))
          .returning({ id: bookmarks.id }),
      );
    }
    const results = await db.batch(statements as [(typeof statements)[0], ...typeof statements]);
    const updatedIds = new Set(results.flatMap((rows) => rows.map((row) => row.id)));
    affected = updatedIds.size;

    const missedIds = planned.filter((item) => !updatedIds.has(item.id)).map((item) => item.id);
    if (missedIds.length > 0) {
      const latestStates = await loadBookmarksPinState(db, missedIds);
      for (const id of missedIds) {
        if (latestStates.get(id) === true) skippedAlreadyPinned += 1;
        else skippedMissing += 1;
      }
    }
  }

  return {
    affected,
    skippedAlreadyPinned,
    skippedMissing,
  };
}

async function batchUnpinBookmarks(
  db: Db,
  uniqueIds: readonly number[],
): Promise<BookmarkBatchUnpinResponse> {
  const pinStateById = await loadBookmarksPinState(db, uniqueIds);
  let skippedMissing = 0;
  let skippedNotPinned = 0;
  const toUnpin: number[] = [];

  for (const id of uniqueIds) {
    const pinned = pinStateById.get(id);
    if (pinned === undefined) {
      skippedMissing += 1;
      continue;
    }
    if (!pinned) {
      skippedNotPinned += 1;
      continue;
    }
    toUnpin.push(id);
  }

  let affected = 0;
  if (toUnpin.length > 0) {
    const statements = [];
    for (let start = 0; start < toUnpin.length; start += ID_CHUNK_SIZE) {
      const chunk = toUnpin.slice(start, start + ID_CHUNK_SIZE);
      statements.push(
        db
          .update(bookmarks)
          .set({
            pinned: false,
            pinnedOrder: null,
            updatedAt: sql`CURRENT_TIMESTAMP`,
          })
          .where(and(inArray(bookmarks.id, chunk), eq(bookmarks.pinned, true)))
          .returning({ id: bookmarks.id }),
      );
    }
    const results = await db.batch(statements as [(typeof statements)[0], ...typeof statements]);
    const updatedIds = new Set(results.flatMap((rows) => rows.map((row) => row.id)));
    affected = updatedIds.size;

    const missedIds = toUnpin.filter((id) => !updatedIds.has(id));
    if (missedIds.length > 0) {
      const latestStates = await loadBookmarksPinState(db, missedIds);
      for (const id of missedIds) {
        if (latestStates.get(id) === false) skippedNotPinned += 1;
        else skippedMissing += 1;
      }
    }
  }

  return {
    affected,
    skippedNotPinned,
    skippedMissing,
  };
}

async function batchDeleteBookmarks(
  db: Db,
  uniqueIds: readonly number[],
): Promise<BookmarkBatchDeleteResponse> {
  const statements = [];
  for (let start = 0; start < uniqueIds.length; start += ID_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(start, start + ID_CHUNK_SIZE);
    statements.push(
      db.delete(bookmarks).where(inArray(bookmarks.id, chunk)).returning({ id: bookmarks.id }),
    );
  }
  const results = await db.batch(statements as [(typeof statements)[0], ...typeof statements]);
  const affected = results.reduce((sum, rows) => sum + rows.length, 0);
  return {
    affected,
    skippedMissing: uniqueIds.length - affected,
  };
}

export async function batchBookmarks<T extends BookmarkBatchRequest>(
  db: Db,
  request: T,
): Promise<BookmarkBatchResponse<T>> {
  const uniqueIds = normalizeBatchIds(request.ids);
  switch (request.action) {
    case 'move':
      return (await batchMoveBookmarks(
        db,
        uniqueIds,
        request.categoryId,
      )) as BookmarkBatchResponse<T>;
    case 'visibility':
      return (await batchVisibilityBookmarks(
        db,
        uniqueIds,
        request.visibility,
      )) as BookmarkBatchResponse<T>;
    case 'pin':
      return (await batchPinBookmarks(db, uniqueIds)) as BookmarkBatchResponse<T>;
    case 'unpin':
      return (await batchUnpinBookmarks(db, uniqueIds)) as BookmarkBatchResponse<T>;
    case 'delete':
      return (await batchDeleteBookmarks(db, uniqueIds)) as BookmarkBatchResponse<T>;
  }
}
