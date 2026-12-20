import type { Settings, Visibility } from '../../shared/api/types';

import type { ImportStrategy, ImportSummary, TransferBookmark, TransferData } from './types';

import { UNCATEGORIZED_SLUG } from '../../shared/api/types';
import { MAX_CATEGORY_DEPTH } from '../../shared/category-rules';
import { ServiceError } from '../services/errors';
import { slugify } from '../slug';
import { normalizeUrl } from '../url';
import {
  computeBookmarkEffectiveVisibility,
  resolveCategoryEffectiveVisibilities,
  resolveCategoryHierarchy,
  solidifyOptionalVisibility,
  solidifyVisibility,
  type CategoryVisibilityNode,
} from '../visibility-rules';

export type ExistingImportCategory = {
  id: number;
  slug: string;
  parentId: number | null;
  visibility: Visibility;
  sortOrder: number;
};

export type ExistingImportBookmarkMatch = {
  id: number;
  categoryId: number | null;
  urlNormalized: string;
  url: string;
  visibility: Visibility;
  effectiveVisibility?: Visibility;
};

export type ImportCategoryMaxOrder = {
  categoryId: number | null;
  maxOrder: number | null;
};

export type ImportDbSnapshot = {
  categories: ReadonlyArray<ExistingImportCategory>;
  matchedBookmarks: ReadonlyArray<ExistingImportBookmarkMatch>;
  bookmarkMaxOrders: ReadonlyArray<ImportCategoryMaxOrder>;
};

export type CategoryRef = { kind: 'existing'; id: number } | { kind: 'new'; slug: string };

export type PlannedCategoryCreate = {
  name: string;
  slug: string;
  parentRef: CategoryRef | null;
  icon: string | null;
  sortOrder: number;
  visibility: Visibility;
};

export type PlannedBookmarkInsert = {
  title: string;
  url: string;
  urlNormalized: string;
  description: string | null;
  iconUrl: string | null;
  sortOrder: number;
  categoryRef: CategoryRef | null;
  visibility: Visibility;
  addedAt?: string;
};

export type PlannedBookmarkUpdate = {
  id: number;
  isHtmlImport: boolean;
  title: string;
  description?: string | null;
  iconUrl?: string | null;
  sortOrder?: number;
  categoryRef: CategoryRef | null;
  visibility?: Visibility;
};

export type TransferImportPlan = {
  categoryWaves: PlannedCategoryCreate[][];
  bookmarkInserts: PlannedBookmarkInsert[];
  bookmarkUpdates: PlannedBookmarkUpdate[];
  settingsUpdate: Partial<Settings> | null;
  summary: ImportSummary;
};

type NormalizedBackupCategory = {
  name: string;
  slug: string;
  icon: string | null;
  parentSlug: string | null;
  visibility: Visibility;
  sortOrder?: number;
};

function normalizeBackupCategories(data: TransferData): Map<string, NormalizedBackupCategory> {
  const bySlug = new Map<string, NormalizedBackupCategory>();
  for (const raw of data.categories ?? []) {
    const name = raw.name.trim();
    const rawSlug = raw.slug?.trim();
    const slug = (rawSlug ? slugify(rawSlug) : slugify(name)).slice(0, 64);
    if (!slug || slug === UNCATEGORIZED_SLUG || bySlug.has(slug)) continue;
    const rawParentSlug = raw.parentSlug?.trim();
    bySlug.set(slug, {
      name,
      slug,
      visibility: raw.visibility ?? 'private',
      icon: raw.icon ?? null,
      parentSlug: rawParentSlug ? slugify(rawParentSlug).slice(0, 64) || null : null,
      ...(raw.sortOrder !== undefined ? { sortOrder: raw.sortOrder } : {}),
    });
  }
  return bySlug;
}

function assertNoCycles(parentSlugs: Map<string, string | null>): void {
  const checked = new Set<string>();
  for (const slug of parentSlugs.keys()) {
    const seen = new Set<string>();
    let current: string | null = slug;
    while (current && parentSlugs.has(current) && !checked.has(current)) {
      if (seen.has(current)) {
        throw new ServiceError(400, 'validation_error', '分类层级不能形成循环');
      }
      seen.add(current);
      current = parentSlugs.get(current) ?? null;
    }
    for (const visited of seen) checked.add(visited);
  }
}

function categoryRefKey(ref: CategoryRef | null): string {
  if (ref === null) return 'null';
  return ref.kind === 'existing' ? `existing:${ref.id}` : `new:${ref.slug}`;
}

function liveKey(ref: CategoryRef | null, urlNormalized: string): string {
  return `${categoryRefKey(ref)}:${urlNormalized}`;
}

/**
 * 零数据库 I/O 的纯内存备份导入规划器：
 * 输入目标库最小快照、解析后的备份数据与冲突策略，
 * 输出确定性的分波分类新增、书签新增/更新批次与统计摘要。
 */
export function planTransferImport(
  snapshot: ImportDbSnapshot,
  data: TransferData,
  strategy: ImportStrategy,
): TransferImportPlan {
  const isHtmlImport = data.sourceFormat === 'html';
  const settingsUpdate =
    data.sourceFormat === 'json' && data.settings && Object.keys(data.settings).length > 0
      ? data.settings
      : null;
  const summary: ImportSummary = {
    categoriesFlattened: 0,
    bookmarksCreated: 0,
    bookmarksSkipped: 0,
    bookmarksUpdated: 0,
    settingsUpdated: settingsUpdate !== null,
    errors: [],
  };

  const existingCategoryEffectiveBefore = resolveCategoryEffectiveVisibilities(
    snapshot.categories.map((row) => ({
      key: row.id,
      parentKey: row.parentId,
      visibility: row.visibility,
    })),
  );
  const existingById = new Map<
    number,
    ExistingImportBookmarkMatch & { resolvedEffectiveVisibility: Visibility }
  >();
  const existingLive = new Map<string, number>();

  for (const row of snapshot.matchedBookmarks) {
    const resolvedEffectiveVisibility =
      row.effectiveVisibility ??
      computeBookmarkEffectiveVisibility(
        row.visibility,
        row.categoryId !== null ? existingCategoryEffectiveBefore.get(row.categoryId) : 'public',
      );
    existingById.set(row.id, { ...row, resolvedEffectiveVisibility });
    const normalized = row.urlNormalized || normalizeUrl(row.url);
    const ref: CategoryRef | null =
      row.categoryId !== null ? { kind: 'existing', id: row.categoryId } : null;
    existingLive.set(liveKey(ref, normalized), row.id);
  }

  // 1. 分类规划：引用校验、双树环检测、超两层拍平与权限固化
  const bySlug = normalizeBackupCategories(data);
  const existingSlugs = new Set(snapshot.categories.map((row) => row.slug));
  const idToSlug = new Map(snapshot.categories.map((row) => [row.id, row.slug]));
  const slugToRef = new Map<string, CategoryRef>();
  for (const row of snapshot.categories) {
    slugToRef.set(row.slug, { kind: 'existing', id: row.id });
  }

  const mergedParents = new Map<string, string | null>(
    snapshot.categories.map((row) => [
      row.slug,
      row.parentId === null ? null : (idToSlug.get(row.parentId) ?? null),
    ]),
  );
  for (const entry of bySlug.values()) {
    if (!existingSlugs.has(entry.slug)) {
      mergedParents.set(entry.slug, entry.parentSlug);
    }
  }

  if (data.version === 2) {
    for (const entry of bySlug.values()) {
      if (entry.parentSlug && !mergedParents.has(entry.parentSlug)) {
        throw new ServiceError(400, 'validation_error', '备份引用了不存在的父分类');
      }
    }
    for (const bookmark of data.bookmarks) {
      const normalizedBookmarkSlug = bookmark.categorySlug
        ? slugify(bookmark.categorySlug.trim()).slice(0, 64)
        : '';
      if (
        bookmark.categorySlug &&
        (!normalizedBookmarkSlug || !mergedParents.has(normalizedBookmarkSlug))
      ) {
        throw new ServiceError(400, 'validation_error', '备份引用了不存在的分类');
      }
    }
  }

  const backupParents = new Map<string, string | null>(
    [...bySlug.values()].map((entry) => [entry.slug, entry.parentSlug]),
  );
  assertNoCycles(backupParents);
  assertNoCycles(mergedParents);

  const backupEffectiveVisibility = resolveCategoryEffectiveVisibilities(
    [...bySlug.values()].map((entry) => ({
      key: entry.slug,
      parentKey: entry.parentSlug,
      visibility: entry.visibility,
    })),
  );

  const mergedOwnVisibility = new Map<string, Visibility>(
    snapshot.categories.map((row) => [row.slug, row.visibility]),
  );
  for (const entry of bySlug.values()) {
    if (!existingSlugs.has(entry.slug)) {
      mergedOwnVisibility.set(entry.slug, entry.visibility);
    }
  }

  const mergedHierarchy = resolveCategoryHierarchy(
    [...mergedParents.entries()].map(([slug, parentSlug]) => ({
      key: slug,
      parentKey: parentSlug,
      visibility: mergedOwnVisibility.get(slug) ?? 'public',
    })),
  );

  let categoriesFlattened = 0;
  const promoted = new Set<string>();
  const plannedCategoriesBySlug = new Map<string, NormalizedBackupCategory>();
  for (const rawEntry of bySlug.values()) {
    if (existingSlugs.has(rawEntry.slug)) continue;
    const entry: NormalizedBackupCategory = { ...rawEntry };
    const original = mergedHierarchy.get(entry.slug)!;
    const backupEff = backupEffectiveVisibility.get(entry.slug) ?? 'public';
    if (original.depth > MAX_CATEGORY_DEPTH) {
      const sourceEff: Visibility =
        original.effectiveVisibility === 'private' || backupEff === 'private'
          ? 'private'
          : 'public';
      const rootEff = mergedOwnVisibility.get(original.root) ?? 'public';
      entry.parentSlug = original.root;
      entry.visibility = solidifyVisibility({
        currentVisibility: entry.visibility,
        sourceEffectiveVisibility: sourceEff,
        targetParentEffectiveVisibility: rootEff,
      });
      promoted.add(entry.slug);
      categoriesFlattened += 1;
    } else {
      const parentEff = entry.parentSlug
        ? (mergedHierarchy.get(entry.parentSlug)?.effectiveVisibility ?? 'public')
        : 'public';
      entry.visibility = solidifyVisibility({
        currentVisibility: entry.visibility,
        sourceEffectiveVisibility: backupEff,
        targetParentEffectiveVisibility: parentEff,
      });
    }
    plannedCategoriesBySlug.set(entry.slug, entry);
    slugToRef.set(entry.slug, { kind: 'new', slug: entry.slug });
  }
  summary.categoriesFlattened = categoriesFlattened;

  const existingCategoryParents = new Set<string>();
  const nextOrderByParent = new Map<string, number>();
  for (const row of snapshot.categories) {
    const parentKey = categoryRefKey(
      row.parentId !== null ? { kind: 'existing', id: row.parentId } : null,
    );
    existingCategoryParents.add(parentKey);
    const current = nextOrderByParent.get(parentKey) ?? -1;
    if (row.sortOrder > current) nextOrderByParent.set(parentKey, row.sortOrder);
  }
  for (const [parentKey, maxOrder] of nextOrderByParent) {
    nextOrderByParent.set(parentKey, maxOrder + 1);
  }

  const allocateCategorySortOrder = (parentKey: string, explicit?: number): number => {
    const currentNext = nextOrderByParent.get(parentKey) ?? 0;
    if (!existingCategoryParents.has(parentKey) && explicit !== undefined) {
      nextOrderByParent.set(parentKey, Math.max(currentNext, explicit + 1));
      return explicit;
    }
    nextOrderByParent.set(parentKey, currentNext + 1);
    return currentNext;
  };

  const toCreate = [...plannedCategoriesBySlug.values()]
    .sort((a, b) => {
      const promotedDiff = Number(promoted.has(a.slug)) - Number(promoted.has(b.slug));
      if (promotedDiff !== 0) return promotedDiff;
      return (a.sortOrder ?? Number.POSITIVE_INFINITY) - (b.sortOrder ?? Number.POSITIVE_INFINITY);
    })
    .map((entry) => {
      const parentRef = entry.parentSlug ? (slugToRef.get(entry.parentSlug) ?? null) : null;
      return {
        entry,
        parentRef,
        sortOrder: allocateCategorySortOrder(categoryRefKey(parentRef), entry.sortOrder),
      };
    });

  const knownSlugs = new Set<string>(existingSlugs);
  const categoryWaves: PlannedCategoryCreate[][] = [];
  let remaining = toCreate;
  while (remaining.length > 0) {
    const ready: typeof remaining = [];
    const deferred: typeof remaining = [];
    for (const item of remaining) {
      const parentSlug = item.entry.parentSlug;
      const parentKnown = !parentSlug || knownSlugs.has(parentSlug) || !bySlug.has(parentSlug);
      if (parentKnown) ready.push(item);
      else deferred.push(item);
    }
    const waveItems = ready.length > 0 ? ready : deferred;
    categoryWaves.push(
      waveItems.map(({ entry, parentRef, sortOrder }) => ({
        name: entry.name,
        slug: entry.slug,
        parentRef,
        icon: entry.icon,
        sortOrder,
        visibility: entry.visibility,
      })),
    );
    for (const item of waveItems) knownSlugs.add(item.entry.slug);
    remaining = ready.length > 0 ? deferred : [];
  }

  const finalCategoryNodes: CategoryVisibilityNode<string>[] = [
    ...snapshot.categories.map((row) => ({
      key: categoryRefKey({ kind: 'existing', id: row.id }),
      parentKey:
        row.parentId !== null ? categoryRefKey({ kind: 'existing', id: row.parentId }) : null,
      visibility: row.visibility,
    })),
    ...[...plannedCategoriesBySlug.values()].map((entry) => {
      const parentRef = entry.parentSlug ? (slugToRef.get(entry.parentSlug) ?? null) : null;
      return {
        key: categoryRefKey({ kind: 'new', slug: entry.slug }),
        parentKey: parentRef !== null ? categoryRefKey(parentRef) : null,
        visibility: entry.visibility,
      };
    }),
  ];
  const finalCategoryEffectiveVisibility = resolveCategoryEffectiveVisibilities(finalCategoryNodes);

  // 2. 书签目标分类解析、权限固化与冲突裁决
  const resolveCategoryRef = (bookmark: TransferBookmark): CategoryRef | null => {
    const slug = bookmark.categorySlug ? slugify(bookmark.categorySlug).slice(0, 64) : '';
    return slug ? (slugToRef.get(slug) ?? null) : null;
  };

  const solidifyBackupBookmark = (
    bookmark: TransferBookmark,
    targetRef: CategoryRef | null,
  ): TransferBookmark => {
    const slug = bookmark.categorySlug ? slugify(bookmark.categorySlug).slice(0, 64) : '';
    const sourceBackupEff = slug ? (backupEffectiveVisibility.get(slug) ?? 'public') : 'public';
    const targetEff =
      targetRef !== null
        ? (finalCategoryEffectiveVisibility.get(categoryRefKey(targetRef)) ?? 'public')
        : 'public';
    const nextVisibility = solidifyOptionalVisibility({
      currentVisibility: bookmark.visibility,
      sourceEffectiveVisibility: sourceBackupEff,
      targetParentEffectiveVisibility: targetEff,
    });
    if (nextVisibility === bookmark.visibility) return bookmark;
    return { ...bookmark, visibility: nextVisibility };
  };

  const rawInserts: Array<{ bookmark: TransferBookmark; categoryRef: CategoryRef | null }> = [];
  const bookmarkUpdates: PlannedBookmarkUpdate[] = [];

  for (const original of data.bookmarks) {
    const targetRef = resolveCategoryRef(original);
    let bookmark = solidifyBackupBookmark(original, targetRef);
    const normalized = normalizeUrl(bookmark.url);
    const key = liveKey(targetRef, normalized);
    const id = existingLive.get(key);
    if (id === -1) {
      summary.bookmarksSkipped += 1;
      continue;
    }
    if (id !== undefined) {
      existingLive.set(key, -1);
      if (strategy === 'update') {
        if (bookmark.visibility === undefined) {
          const current = existingById.get(id)!;
          const targetEff =
            targetRef !== null
              ? (finalCategoryEffectiveVisibility.get(categoryRefKey(targetRef)) ?? 'public')
              : 'public';
          bookmark = {
            ...bookmark,
            visibility: solidifyVisibility({
              currentVisibility: current.visibility,
              sourceEffectiveVisibility: current.resolvedEffectiveVisibility,
              targetParentEffectiveVisibility: targetEff,
            }),
          };
        }
        bookmarkUpdates.push({
          id,
          isHtmlImport,
          title: bookmark.title,
          description: bookmark.description,
          iconUrl: bookmark.iconUrl,
          sortOrder: bookmark.sortOrder,
          categoryRef: targetRef,
          visibility: bookmark.visibility,
        });
        summary.bookmarksUpdated += 1;
      } else {
        summary.bookmarksSkipped += 1;
      }
      continue;
    }
    rawInserts.push({ bookmark, categoryRef: targetRef });
    existingLive.set(key, -1);
    summary.bookmarksCreated += 1;
  }

  // 3. 确定性排序序号分配
  const existingBookmarkCategories = new Set<string>();
  const nextOrderByCategory = new Map<string, number>();
  for (const row of snapshot.bookmarkMaxOrders) {
    const key = categoryRefKey(
      row.categoryId !== null ? { kind: 'existing', id: row.categoryId } : null,
    );
    existingBookmarkCategories.add(key);
    nextOrderByCategory.set(key, Number(row.maxOrder ?? -1) + 1);
  }

  const allocateSortOrder = (ref: CategoryRef | null, explicit?: number): number => {
    const key = categoryRefKey(ref);
    const currentNext = nextOrderByCategory.get(key) ?? 0;
    if (!existingBookmarkCategories.has(key) && explicit !== undefined) {
      nextOrderByCategory.set(key, Math.max(currentNext, explicit + 1));
      return explicit;
    }
    nextOrderByCategory.set(key, currentNext + 1);
    return currentNext;
  };

  const bookmarkInserts: PlannedBookmarkInsert[] = rawInserts.map(({ bookmark, categoryRef }) => ({
    title: bookmark.title,
    url: bookmark.url,
    urlNormalized: normalizeUrl(bookmark.url),
    description: bookmark.description ?? null,
    iconUrl: bookmark.iconUrl ?? null,
    sortOrder: allocateSortOrder(categoryRef, bookmark.sortOrder),
    categoryRef,
    visibility: bookmark.visibility ?? 'private',
    addedAt: bookmark.addedAt ?? undefined,
  }));

  return {
    categoryWaves,
    bookmarkInserts,
    bookmarkUpdates,
    settingsUpdate,
    summary,
  };
}
