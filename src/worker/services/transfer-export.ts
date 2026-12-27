import type { Settings, Visibility } from '../../shared/api/types';
import type { ViewDensity } from '../../shared/theme';
import type { TransferLog } from '../observability';
import type { ExportFormat, TransferBookmark, TransferCategory } from '../transfer/types';
import type { Db } from '../types';

import { sql } from 'drizzle-orm';

import { normalizeViewDensity } from '../../shared/theme';
import { getSettings } from '../settings';
import {
  HTML_EXPORT_HEADER,
  serializeHtmlBookmark,
  serializeHtmlFolderEnd,
  serializeHtmlFolderStart,
} from '../transfer/html';

const EXPORT_PAGE_SIZE = 300;

type ExportCategory = {
  id: number;
  parentId: number | null;
  name: string;
  slug: string;
  icon: string | null;
  viewMode: ViewDensity;
  visibility: Visibility;
  sortOrder: number;
};

type ExportBookmarkRow = {
  id: number;
  created_at: string;
  title: string;
  visibility: Visibility;
  url: string;
  description: string | null;
  icon_url: string | null;
  sort_order: number;
  pinned: number | boolean;
  pinned_order: number | null;
  category_id: number | null;
  category_slug: string | null;
};

function readExportCategories(db: Db): Promise<ExportCategory[]> {
  return db.all<ExportCategory>(sql`
    SELECT id, parent_id AS parentId, name, slug, icon, view_mode AS viewMode, visibility, sort_order AS sortOrder
    FROM categories
    ORDER BY sort_order, name COLLATE NOCASE, id
  `);
}

/** 启动前确认分类可读。 */
export async function prepareTransferExport(db: Db, log?: TransferLog): Promise<void> {
  log?.phase('categories');
  try {
    const categoriesList = await readExportCategories(db);
    log?.count('categoriesRead', categoriesList.length);
    log?.finish('success');
  } catch (error) {
    log?.finish('failed', error);
    throw error;
  }
}

function toTransferBookmark(row: ExportBookmarkRow): TransferBookmark {
  const isPinned = Boolean(row.pinned);
  const pinnedOrder =
    typeof row.pinned_order === 'number' &&
    Number.isInteger(row.pinned_order) &&
    row.pinned_order >= 0
      ? row.pinned_order
      : 0;
  return {
    title: row.title,
    visibility: row.visibility,
    url: row.url,
    description: row.description,
    iconUrl: row.icon_url,
    sortOrder: row.sort_order,
    categorySlug: row.category_slug,
    addedAt: row.created_at,
    ...(isPinned ? { pinned: true, pinnedOrder } : {}),
  };
}

/** 按主键递增游标有界分页读取，避免 N+1 查询。 */
async function readExportPage(
  db: Db,
  lastId = 0,
  log?: TransferLog,
): Promise<{
  rows: Array<{ id: number; categoryId: number | null; bookmark: TransferBookmark }>;
  nextLastId: number | null;
}> {
  const rows = await db.all<ExportBookmarkRow>(sql`
    SELECT b.id, b.created_at, b.title, b.visibility, b.url, b.description,
      b.icon_url, b.sort_order, b.pinned, b.pinned_order, b.category_id, c.slug AS category_slug
    FROM bookmarks b
    LEFT JOIN categories c ON c.id = b.category_id
    WHERE b.id > ${lastId}
    ORDER BY b.id ASC
    LIMIT ${EXPORT_PAGE_SIZE + 1}
  `);
  const hasMore = rows.length > EXPORT_PAGE_SIZE;
  const slice = hasMore ? rows.slice(0, EXPORT_PAGE_SIZE) : rows;
  log?.count('bookmarksRead', slice.length);
  const last = slice[slice.length - 1];
  return {
    rows: slice.map((row) => ({
      id: row.id,
      categoryId: row.category_id,
      bookmark: toTransferBookmark(row),
    })),
    nextLastId: hasMore && last ? last.id : null,
  };
}

function streamText(chunks: AsyncGenerator<string>, log?: TransferLog): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let cancelled = false;
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await chunks.next();
        if (cancelled) return;
        if (done) {
          log?.finish('success');
          controller.close();
        } else controller.enqueue(encoder.encode(value));
      } catch (error) {
        if (cancelled) return;
        log?.finish('failed', error);
        controller.error(error);
      }
    },
    async cancel() {
      cancelled = true;
      log?.finish('cancelled');
      await chunks.return('');
    },
  });
}

async function* jsonExport(
  db: Db,
  categoriesList: ExportCategory[],
  siteSettings: Settings,
  log?: TransferLog,
): AsyncGenerator<string> {
  const idToSlug = new Map(categoriesList.map((category) => [category.id, category.slug]));
  const exportedCategories: TransferCategory[] = categoriesList.map((category) => ({
    name: category.name,
    visibility: category.visibility,
    slug: category.slug,
    icon: category.icon,
    viewMode: normalizeViewDensity(category.viewMode),
    parentSlug: category.parentId !== null ? (idToSlug.get(category.parentId) ?? null) : null,
    sortOrder: category.sortOrder,
  }));
  yield `{"version":3,"exportedAt":${JSON.stringify(new Date().toISOString())},"settings":${JSON.stringify(siteSettings)},"categories":${JSON.stringify(exportedCategories)},"bookmarks":[`;
  let lastId: number | null = 0;
  let first = true;
  while (lastId !== null) {
    const page = await readExportPage(db, lastId, log);
    if (page.rows.length > 0) {
      yield `${first ? '' : ','}${page.rows.map((entry) => JSON.stringify(entry.bookmark)).join(',')}`;
      first = false;
    }
    lastId = page.nextLastId;
  }
  yield ']}\n';
}

async function* htmlExport(
  db: Db,
  categoriesList: ExportCategory[],
  log?: TransferLog,
): AsyncGenerator<string> {
  const byCategory = new Map<number | null, Array<{ id: number; bookmark: TransferBookmark }>>();
  let lastId: number | null = 0;
  while (lastId !== null) {
    const page = await readExportPage(db, lastId, log);
    for (const entry of page.rows) {
      const bucket = byCategory.get(entry.categoryId);
      if (bucket) bucket.push({ id: entry.id, bookmark: entry.bookmark });
      else byCategory.set(entry.categoryId, [{ id: entry.id, bookmark: entry.bookmark }]);
    }
    lastId = page.nextLastId;
  }

  const sortBucket = (items: Array<{ id: number; bookmark: TransferBookmark }>) =>
    items.sort((a, b) => (a.bookmark.sortOrder ?? 0) - (b.bookmark.sortOrder ?? 0) || a.id - b.id);

  type Node = { category: ExportCategory; children: Node[] };
  const nodes = new Map(
    categoriesList.map((category) => [category.id, { category, children: [] as Node[] }]),
  );
  const roots: Node[] = [];
  for (const category of categoriesList) {
    const node = nodes.get(category.id)!;
    const parent = category.parentId === null ? undefined : nodes.get(category.parentId);
    if (parent && parent !== node) parent.children.push(node);
    else roots.push(node);
  }

  function* folder(node: Node, indent: string): Generator<string> {
    yield `${serializeHtmlFolderStart(node.category.name, indent)}\n`;
    const items = byCategory.get(node.category.id);
    if (items && items.length > 0) {
      sortBucket(items);
      yield `${items.map((entry) => serializeHtmlBookmark(entry.bookmark, `${indent}    `)).join('\n')}\n`;
    }
    for (const child of node.children) yield* folder(child, `${indent}    `);
    yield `${serializeHtmlFolderEnd(indent)}\n`;
  }

  yield `${HTML_EXPORT_HEADER}\n`;
  for (const root of roots) yield* folder(root, '    ');

  const uncategorized = byCategory.get(null);
  if (uncategorized && uncategorized.length > 0) {
    sortBucket(uncategorized);
    yield `${serializeHtmlFolderStart('未分类', '    ')}\n`;
    yield `${uncategorized.map((entry) => serializeHtmlBookmark(entry.bookmark, '        ')).join('\n')}\n`;
    yield `${serializeHtmlFolderEnd('    ')}\n`;
  }
  yield '</DL><p>\n';
}

export async function exportTransferStream(
  db: Db,
  format: ExportFormat,
  log?: TransferLog,
): Promise<ReadableStream<Uint8Array>> {
  log?.format(format);
  log?.phase('categories');
  try {
    const categoriesList = await readExportCategories(db);
    log?.count('categoriesRead', categoriesList.length);
    const siteSettings = format === 'json' ? await getSettings(db) : null;
    log?.phase('stream');
    return streamText(
      format === 'json'
        ? jsonExport(db, categoriesList, siteSettings!, log)
        : htmlExport(db, categoriesList, log),
      log,
    );
  } catch (error) {
    log?.finish('failed', error);
    throw error;
  }
}
