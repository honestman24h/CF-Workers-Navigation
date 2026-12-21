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

// D1 limits bound parameters per statement. Each bookmark insert binds 9 values,
// so 10 rows stay safely below 100 (10 * 9 = 90). Category inserts bind 8 values -> 12 rows = 96.
const INSERT_CHUNK_SIZE = 10;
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

async function readImportMatches(
  db: Db,
  data: TransferData,
): Promise<ExistingImportBookmarkMatch[]> {
  const urls = new Set(data.bookmarks.map((bookmark) => normalizeUrl(bookmark.url)));
  if (!urls.size) return [];
  const projection = sql`SELECT b.id, b.category_id AS categoryId, b.url_normalized AS urlNormalized, b.url,
    b.visibility FROM bookmarks b`;
  const matches: ExistingImportBookmarkMatch[] = [];
  for (const batch of chunks([...urls], MATCH_CHUNK_SIZE)) {
    matches.push(
      ...(await db.all<ExistingImportBookmarkMatch>(
        sql`${projection} WHERE ${inArray(sql`b.url_normalized`, batch)}`,
      )),
    );
  }
  const legacy = await db.all<ExistingImportBookmarkMatch>(
    sql`${projection} WHERE b.url_normalized = ''`,
  );
  matches.push(...legacy.filter((row) => urls.has(normalizeUrl(row.url))));
  return matches;
}

async function readExistingCategories(db: Db): Promise<ExistingImportCategory[]> {
  return db
    .select({
      id: categories.id,
      slug: categories.slug,
      nameKey: categories.nameKey,
      systemKey: categories.systemKey,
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
  const [matchedBookmarks, existingCategories, bookmarkMaxOrders] = await Promise.all([
    readImportMatches(db, data),
    readExistingCategories(db),
    data.bookmarks.length > 0 ? readBookmarkMaxOrders(db) : Promise.resolve([]),
  ]);
  log?.count('matchedRecords', matchedBookmarks.length);

  const snapshot: ImportDbSnapshot = {
    categories: existingCategories,
    matchedBookmarks,
    bookmarkMaxOrders,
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

  if (plan.settingsUpdate) {
    log?.phase('settings');
    await updateSettings(db, plan.settingsUpdate);
  }

  log?.count('bookmarksSkipped', plan.summary.bookmarksSkipped);
  return plan.summary;
}
