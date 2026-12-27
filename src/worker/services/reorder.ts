import type { SQL } from 'drizzle-orm';
import type { AnySQLiteColumn, AnySQLiteTable } from 'drizzle-orm/sqlite-core';

import type { Db } from '../types';

import { and, eq, inArray, sql } from 'drizzle-orm';

import { bookmarks } from '../schema';

// 每条 CASE WHEN 批量排序语句绑定 30 * 3 = 90 个参数（加单条件守卫最多 91，低于 D1 100 参数硬上限）。
const REORDER_CHUNK_SIZE = 30;

export type SortOrderUpdate = { id: number; sortOrder: number };
export type PinnedOrderUpdate = { id: number; pinnedOrder: number };

/** 按 30 行/块通过 CASE WHEN 原子写入 sort_order，并附加额外状态/归属 WHERE 守卫防止并发 TOCTOU。 */
export async function batchUpdateSortOrders(
  db: Db,
  table: AnySQLiteTable,
  idColumn: AnySQLiteColumn,
  updates: readonly SortOrderUpdate[],
  extraWhere?: SQL,
): Promise<void> {
  if (updates.length === 0) return;

  const statements = [];
  for (let start = 0; start < updates.length; start += REORDER_CHUNK_SIZE) {
    const chunk = updates.slice(start, start + REORDER_CHUNK_SIZE);
    const cases = chunk.map((item) => sql`WHEN ${item.id} THEN ${item.sortOrder}`);
    const chunkIds = chunk.map((item) => item.id);
    const whereClause = extraWhere
      ? and(inArray(idColumn, chunkIds), extraWhere)
      : inArray(idColumn, chunkIds);
    statements.push(
      db
        .update(table)
        .set({
          sortOrder: sql`CASE ${idColumn} ${sql.join(cases, sql` `)} END`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(whereClause),
    );
  }
  await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
}

/** 按 30 行/块通过 CASE WHEN 原子写入书签 pinned_order，并附带 pinned = 1 并发守卫。 */
export async function batchUpdatePinnedOrders(
  db: Db,
  updates: readonly PinnedOrderUpdate[],
): Promise<void> {
  if (updates.length === 0) return;

  const statements = [];
  for (let start = 0; start < updates.length; start += REORDER_CHUNK_SIZE) {
    const chunk = updates.slice(start, start + REORDER_CHUNK_SIZE);
    const cases = chunk.map((item) => sql`WHEN ${item.id} THEN ${item.pinnedOrder}`);
    const chunkIds = chunk.map((item) => item.id);
    statements.push(
      db
        .update(bookmarks)
        .set({
          pinnedOrder: sql`CASE ${bookmarks.id} ${sql.join(cases, sql` `)} END`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(and(inArray(bookmarks.id, chunkIds), eq(bookmarks.pinned, true))),
    );
  }
  await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
}
