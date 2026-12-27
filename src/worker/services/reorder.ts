import type { SQL } from 'drizzle-orm';
import type { AnySQLiteColumn, AnySQLiteTable } from 'drizzle-orm/sqlite-core';

import type { Db } from '../types';

import { and, eq, inArray, sql } from 'drizzle-orm';

import { bookmarks } from '../schema';

// 每条 CASE WHEN 批量排序语句绑定 30 * 3 = 90 个参数（加单条件守卫最多 91，低于 D1 100 参数硬上限）。
const REORDER_CHUNK_SIZE = 30;

export type SortOrderUpdate = { id: number; sortOrder: number };
export type PinnedOrderUpdate = { id: number; pinnedOrder: number };
export type ReorderRow = { id: number; order: number | null };
export type PlannedOrderUpdate = { id: number; order: number };

/**
 * 通用槽位计算与最小增量更新规划器：
 * - 若选中项当前序号严格递增（且满足非负要求），直接在其原有槽位内原地置换；
 * - 否则回退读取作用域全量记录，重排为连续 0..N-1 序号并仅返回发生变化的项。
 */
export async function planReorderUpdates(params: {
  orderedIds: readonly number[];
  selectedRows: readonly ReorderRow[];
  loadAllInScope: () => Promise<readonly ReorderRow[]>;
  requireNonNegative?: boolean;
}): Promise<PlannedOrderUpdate[]> {
  const { orderedIds, selectedRows, loadAllInScope, requireNonNegative = false } = params;
  const existingSorted = [...selectedRows].sort((a, b) => {
    const orderA = a.order ?? Number.MAX_SAFE_INTEGER;
    const orderB = b.order ?? Number.MAX_SAFE_INTEGER;
    return orderA - orderB || a.id - b.id;
  });
  const slots = existingSorted.map((row) => row.order);
  const strictlyIncreasing = slots.every(
    (value, index): value is number =>
      value !== null &&
      (!requireNonNegative || value >= 0) &&
      (index === 0 || value > (slots[index - 1] ?? Number.NEGATIVE_INFINITY)),
  );

  const updates: PlannedOrderUpdate[] = [];
  if (strictlyIncreasing) {
    const currentById = new Map(selectedRows.map((row) => [row.id, row.order]));
    for (let index = 0; index < orderedIds.length; index += 1) {
      const id = orderedIds[index]!;
      const nextOrder = slots[index]!;
      if (currentById.get(id) !== nextOrder) {
        updates.push({ id, order: nextOrder });
      }
    }
    return updates;
  }

  const allInScope = await loadAllInScope();
  const targetSet = new Set(orderedIds);
  const currentById = new Map(allInScope.map((row) => [row.id, row.order]));
  let cursor = 0;
  for (let index = 0; index < allInScope.length; index += 1) {
    const row = allInScope[index]!;
    const nextId = targetSet.has(row.id) ? orderedIds[cursor++]! : row.id;
    if (currentById.get(nextId) !== index) {
      updates.push({ id: nextId, order: index });
    }
  }
  return updates;
}

async function batchUpdateOrderColumn(
  db: Db,
  table: AnySQLiteTable,
  idColumn: AnySQLiteColumn,
  columnKey: 'sortOrder' | 'pinnedOrder',
  updates: readonly PlannedOrderUpdate[],
  extraWhere?: SQL,
): Promise<void> {
  if (updates.length === 0) return;

  const statements = [];
  for (let start = 0; start < updates.length; start += REORDER_CHUNK_SIZE) {
    const chunk = updates.slice(start, start + REORDER_CHUNK_SIZE);
    const cases = chunk.map((item) => sql`WHEN ${item.id} THEN ${item.order}`);
    const chunkIds = chunk.map((item) => item.id);
    const whereClause = extraWhere
      ? and(inArray(idColumn, chunkIds), extraWhere)
      : inArray(idColumn, chunkIds);
    statements.push(
      db
        .update(table)
        .set({
          [columnKey]: sql`CASE ${idColumn} ${sql.join(cases, sql` `)} END`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(whereClause),
    );
  }
  await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
}

/** 按 30 行/块通过 CASE WHEN 原子写入 sort_order，并附加额外状态/归属 WHERE 守卫防止并发 TOCTOU。 */
export async function batchUpdateSortOrders(
  db: Db,
  table: AnySQLiteTable,
  idColumn: AnySQLiteColumn,
  updates: readonly SortOrderUpdate[],
  extraWhere?: SQL,
): Promise<void> {
  await batchUpdateOrderColumn(
    db,
    table,
    idColumn,
    'sortOrder',
    updates.map((item) => ({ id: item.id, order: item.sortOrder })),
    extraWhere,
  );
}

/** 按 30 行/块通过 CASE WHEN 原子写入书签 pinned_order，并附带 pinned = 1 并发守卫。 */
export async function batchUpdatePinnedOrders(
  db: Db,
  updates: readonly PinnedOrderUpdate[],
): Promise<void> {
  await batchUpdateOrderColumn(
    db,
    bookmarks,
    bookmarks.id,
    'pinnedOrder',
    updates.map((item) => ({ id: item.id, order: item.pinnedOrder })),
    eq(bookmarks.pinned, true),
  );
}
