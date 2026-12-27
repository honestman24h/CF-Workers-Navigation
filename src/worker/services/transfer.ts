import type { TransferLog } from '../observability';
import type {
  CategoryRef,
  ExistingImportBookmarkMatch,
  ExistingImportCategory,
  ImportCategoryMaxOrder,
  ImportDbSnapshot,
} from '../transfer/plan';
import type { ImportStrategy, ImportSummary, TransferData } from '../transfer/types';
import type { Db } from '../types';

import { eq, inArray, sql } from 'drizzle-orm';

import { bookmarks, categories } from '../schema';
import { updateSettings } from '../settings';
import { planTransferImport } from '../transfer/plan';
import { normalizeUrl } from '../url';

// D1 limits bound parameters per statement to 100.
// Each bookmark insert binds 11 values (including pinned & pinned_order), so 8 rows = 88 <= 100.
// Category inserts bind 8 values -> 12 rows = 96 <= 100.
const INSERT_CHUNK_SIZE = 8;
const CATEGORY_INSERT_CHUNK_SIZE = 12;
const UPDATE_CHUNK_SIZE = 25;
const MATCH_CHUNK_SIZE = 90;

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

type RawImportMatchRow = Omit<ExistingImportBookmarkMatch, 'pinned'> & {
  pinned: number | boolean;
};

function toImportMatch(row: RawImportMatchRow): ExistingImportBookmarkMatch {
  return {
    id: row.id,
    categoryId: row.categoryId,
    urlNormalized: row.urlNormalized,
    url: row.url,
    visibility: row.visibility,
    pinned: Boolean(row.pinned),
    pinnedOrder: row.pinnedOrder ?? null,
  };
}

async function readImportMatches(
  db: Db,
  data: TransferData,
): Promise<ExistingImportBookmarkMatch[]> {
  const urls = new Set(data.bookmarks.map((bookmark) => normalizeUrl(bookmark.url)));
  if (!urls.size) return [];
  const projection = sql`SELECT b.id, b.category_id AS categoryId, b.url_normalized AS urlNormalized, b.url,
    b.visibility, b.pinned, b.pinned_order AS pinnedOrder FROM bookmarks b`;
  const matches: ExistingImportBookmarkMatch[] = [];
  for (const batch of chunks([...urls], MATCH_CHUNK_SIZE)) {
    const rows = await db.all<RawImportMatchRow>(
      sql`${projection} WHERE ${inArray(sql`b.url_normalized`, batch)} ORDER BY b.id ASC`,
    );
    matches.push(...rows.map(toImportMatch));
  }
  const legacy = await db.all<RawImportMatchRow>(
    sql`${projection} WHERE b.url_normalized = '' ORDER BY b.id ASC`,
  );
  matches.push(...legacy.filter((row) => urls.has(normalizeUrl(row.url))).map(toImportMatch));
  return matches;
}

async function readExistingCategories(db: Db): Promise<ExistingImportCategory[]> {
  return db
    .select({
      id: categories.id,
      slug: categories.slug,
      nameKey: categories.nameKey,
      parentId: categories.parentId,
      visibility: categories.visibility,
      sortOrder: categories.sortOrder,
    })
    .from(categories);
}

async function readBookmarkMaxOrders(db: Db): Promise<ImportCategoryMaxOrder[]> {
  return db.all<ImportCategoryMaxOrder>(sql`
    SELECT category_id AS categoryId, MAX(sort_order) AS maxOrder
    FROM bookmarks
    GROUP BY category_id
  `);
}

async function readMaxPinnedOrder(db: Db): Promise<number | null> {
  const [row] = await db.all<{ maxPinnedOrder: number | null }>(sql`
    SELECT MAX(pinned_order) AS maxPinnedOrder
    FROM bookmarks
    WHERE pinned = 1
  `);
  return row?.maxPinnedOrder !== null && row?.maxPinnedOrder !== undefined
    ? Number(row.maxPinnedOrder)
    : null;
}

function resolveCategoryRefId(
  ref: CategoryRef | null,
  createdSlugToId: Map<string, number>,
): number | null {
  if (ref === null) return null;
  if (ref.kind === 'existing') return ref.id;
  return createdSlugToId.get(ref.slug) ?? null;
}

export async function importTransferData(
  db: Db,
  data: TransferData,
  strategy: ImportStrategy,
  log?: TransferLog,
): Promise<ImportSummary> {
  log?.phase('match');
  const [matchedBookmarks, existingCategories, bookmarkMaxOrders, maxPinnedOrder] =
    await Promise.all([
      readImportMatches(db, data),
      readExistingCategories(db),
      data.bookmarks.length > 0 ? readBookmarkMaxOrders(db) : Promise.resolve([]),
      data.bookmarks.length > 0 ? readMaxPinnedOrder(db) : Promise.resolve(null),
    ]);
  log?.count('matchedRecords', matchedBookmarks.length);

  const snapshot: ImportDbSnapshot = {
    categories: existingCategories,
    matchedBookmarks,
    bookmarkMaxOrders,
    maxPinnedOrder,
  };

  log?.phase('categories');
  const plan = planTransferImport(snapshot, data, strategy);

  const createdSlugToId = new Map<string, number>();
  for (const wave of plan.categoryWaves) {
    for (const batch of chunks(wave, CATEGORY_INSERT_CHUNK_SIZE)) {
      const created = await db
        .insert(categories)
        .values(
          batch.map((entry) => ({
            name: entry.name,
            slug: entry.slug,
            nameKey: entry.nameKey,
            parentId: resolveCategoryRefId(entry.parentRef, createdSlugToId),
            icon: entry.icon,
            viewMode: entry.viewMode,
            sortOrder: entry.sortOrder,
            visibility: entry.visibility,
          })),
        )
        .returning({ id: categories.id, slug: categories.slug });
      for (const row of created) createdSlugToId.set(row.slug, row.id);
      log?.count('categoriesCreated', created.length);
    }
  }

  for (const chunk of chunks(plan.categoryViewModeUpdates, UPDATE_CHUNK_SIZE)) {
    const statements = chunk.map((item) =>
      db
        .update(categories)
        .set({ viewMode: item.viewMode, updatedAt: sql`CURRENT_TIMESTAMP` })
        .where(eq(categories.id, item.id)),
    );
    await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
  }

  for (const chunk of chunks(plan.bookmarkInserts, INSERT_CHUNK_SIZE)) {
    log?.phase('insert-bookmarks');
    const created = await db
      .insert(bookmarks)
      .values(
        chunk.map((item) => ({
          title: item.title,
          url: item.url,
          description: item.description,
          iconUrl: item.iconUrl,
          sortOrder: item.sortOrder,
          categoryId: resolveCategoryRefId(item.categoryRef, createdSlugToId),
          visibility: item.visibility,
          createdAt: item.addedAt,
          urlNormalized: item.urlNormalized,
          pinned: item.pinned,
          pinnedOrder: item.pinnedOrder,
        })),
      )
      .returning({ id: bookmarks.id })
      .catch((error) => {
        log?.failure(error);
        throw error;
      });
    log?.count('bookmarksCreated', created.length);
  }

  for (const chunk of chunks(plan.bookmarkUpdates, UPDATE_CHUNK_SIZE)) {
    log?.phase('update-bookmarks');
    const statements = chunk.map((item) => {
      const categoryId = resolveCategoryRefId(item.categoryRef, createdSlugToId);
      return db
        .update(bookmarks)
        .set(
          item.isHtmlImport
            ? {
                title: item.title,
                ...(item.description !== undefined && item.description !== null
                  ? { description: item.description }
                  : {}),
                ...(item.iconUrl ? { iconUrl: item.iconUrl } : {}),
                categoryId,
                ...(item.visibility !== undefined ? { visibility: item.visibility } : {}),
                updatedAt: sql`CURRENT_TIMESTAMP`,
              }
            : {
                title: item.title,
                description: item.description ?? null,
                iconUrl: item.iconUrl ?? null,
                ...(item.sortOrder !== undefined ? { sortOrder: item.sortOrder } : {}),
                categoryId,
                ...(item.visibility !== undefined ? { visibility: item.visibility } : {}),
                ...(item.pinned !== undefined
                  ? { pinned: item.pinned, pinnedOrder: item.pinnedOrder ?? null }
                  : {}),
                updatedAt: sql`CURRENT_TIMESTAMP`,
              },
        )
        .where(eq(bookmarks.id, item.id));
    });
    await db
      .batch(statements as [(typeof statements)[number], ...typeof statements])
      .catch((error) => {
        log?.failure(error);
        throw error;
      });
    log?.count('bookmarksUpdated', chunk.length);
  }

  for (const chunk of chunks(plan.bookmarkPinUpdates, UPDATE_CHUNK_SIZE)) {
    log?.phase('update-bookmarks');
    const statements = chunk.map((item) =>
      db
        .update(bookmarks)
        .set({
          pinned: true,
          pinnedOrder: item.pinnedOrder,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(eq(bookmarks.id, item.id)),
    );
    await db
      .batch(statements as [(typeof statements)[number], ...typeof statements])
      .catch((error) => {
        log?.failure(error);
        throw error;
      });
    log?.count('bookmarksUpdated', chunk.length);
  }

  if (plan.settingsUpdate) {
    log?.phase('settings');
    await updateSettings(db, plan.settingsUpdate);
  }

  log?.count('bookmarksSkipped', plan.summary.bookmarksSkipped);
  return plan.summary;
}
