import type {
  BookmarkBatchDeleteResponse,
  BookmarkBatchMoveResponse,
  BookmarkBatchRequest,
  BookmarkBatchResponse,
  Visibility,
} from '../../shared/api/types';
import type { Db } from '../types';

import { inArray, isNull, eq, sql } from 'drizzle-orm';

import { BOOKMARK_BATCH_MAX_IDS } from '../../shared/api/types';
import { bookmarks } from '../schema';
import { joinedBookmarkEffectiveVisibility, solidifyVisibility } from '../visibility';
import { getCategoryEffectiveVisibility } from './categories';
import { ServiceError } from './errors';

// 每条 DELETE / SELECT IN (...) 绑定最多 90 个参数，严格低于 D1 单语句 100 参数硬上限。
const ID_CHUNK_SIZE = 90;
// 每条批量移动 UPDATE 绑定 1 (categoryId) + 18 * 5 (2×visibility CASE + 2×sortOrder CASE + 1×IN) = 91 <= 100。
const MOVE_CHUNK_SIZE = 18;

type BatchMoveRow = {
  id: number;
  category_id: number | null;
  visibility: Visibility;
  effective_visibility: Visibility;
  url_normalized: string;
};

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
  const targetCategoryVisibility =
    targetCategoryId !== null
      ? await getCategoryEffectiveVisibility(db, targetCategoryId)
      : ('public' as Visibility);

  const targetScope =
    targetCategoryId === null
      ? isNull(bookmarks.categoryId)
      : eq(bookmarks.categoryId, targetCategoryId);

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

  if (planned.length > 0) {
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
          .where(inArray(bookmarks.id, chunkIds)),
      );
    }
    await db.batch(statements as [(typeof statements)[0], ...typeof statements]);
  }

  return {
    affected: planned.length,
    skippedConflicts,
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
    case 'delete':
      return (await batchDeleteBookmarks(db, uniqueIds)) as BookmarkBatchResponse<T>;
  }
}
