import type { Settings, Visibility } from '../../shared/api/types';
import type { ViewDensity } from '../../shared/theme';

import type { ImportStrategy, ImportSummary, TransferBookmark, TransferData } from './types';

import { COMMON_SLUG, UNCATEGORIZED_SLUG } from '../../shared/api/types';
import { MAX_CATEGORY_DEPTH } from '../../shared/category-rules';
import { DEFAULT_VIEW_DENSITY, isViewDensity } from '../../shared/theme';
import { ServiceError } from '../services/errors';
import { sliceCodePoints, slugify } from '../slug';
import { normalizeUrl } from '../url';
import {
  computeBookmarkEffectiveVisibility,
  resolveCategoryEffectiveVisibilities,
  resolveCategoryHierarchy,
  solidifyOptionalVisibility,
  solidifyVisibility,
  type CategoryVisibilityNode,
} from '../visibility-rules';

const MAX_SLUG_LENGTH = 64;

function isReservedSlug(slug: string): boolean {
  return slug === UNCATEGORIZED_SLUG || slug === COMMON_SLUG;
}

export type ExistingImportCategory = {
  id: number;
  slug: string;
  nameKey?: string;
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
  pinned?: boolean;
  pinnedOrder?: number | null;
};

export type ImportCategoryMaxOrder = {
  categoryId: number | null;
  maxOrder: number | null;
};

export type ImportDbSnapshot = {
  categories: ReadonlyArray<ExistingImportCategory>;
  matchedBookmarks: ReadonlyArray<ExistingImportBookmarkMatch>;
  bookmarkMaxOrders: ReadonlyArray<ImportCategoryMaxOrder>;
  maxPinnedOrder?: number | null;
};

export type CategoryRef = { kind: 'existing'; id: number } | { kind: 'new'; slug: string };

export type PlannedCategoryCreate = {
  name: string;
  slug: string;
  nameKey: string;
  parentRef: CategoryRef | null;
  icon: string | null;
  viewMode: ViewDensity;
  sortOrder: number;
  visibility: Visibility;
};

export type PlannedCategoryViewModeUpdate = {
  id: number;
  viewMode: ViewDensity;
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
  pinned: boolean;
  pinnedOrder: number | null;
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
  pinned?: boolean;
  pinnedOrder?: number | null;
};

export type PlannedBookmarkPinUpdate = {
  id: number;
  pinned: true;
  pinnedOrder: number;
};

export type TransferImportPlan = {
  categoryWaves: PlannedCategoryCreate[][];
  categoryViewModeUpdates: PlannedCategoryViewModeUpdate[];
  bookmarkInserts: PlannedBookmarkInsert[];
  bookmarkUpdates: PlannedBookmarkUpdate[];
  bookmarkPinUpdates: PlannedBookmarkPinUpdate[];
  settingsUpdate: Partial<Settings> | null;
  summary: ImportSummary;
};

type NormalizedBackupCategory = {
  name: string;
  slug: string;
  nameKey: string;
  icon: string | null;
  viewMode?: ViewDensity;
  parentSlug: string | null;
  visibility: Visibility;
  sortOrder?: number;
  legacyCommon?: boolean;
};

function normalizeBackupCategories(data: TransferData): Map<string, NormalizedBackupCategory> {
  const bySlug = new Map<string, NormalizedBackupCategory>();
  for (const raw of data.categories ?? []) {
    const name = raw.name.trim();
    const rawSlug = raw.slug?.trim();
    const nameKey = sliceCodePoints(slugify(name), MAX_SLUG_LENGTH);
    const slug = sliceCodePoints(rawSlug ? slugify(rawSlug) : nameKey, MAX_SLUG_LENGTH);
    const resolvedNameKey = nameKey || slug;
    if (
      !slug ||
      !resolvedNameKey ||
      slug === UNCATEGORIZED_SLUG ||
      resolvedNameKey === UNCATEGORIZED_SLUG ||
      bySlug.has(slug)
    ) {
      continue;
    }
    const rawParentSlug = raw.parentSlug?.trim();
    bySlug.set(slug, {
      name,
      slug,
      nameKey: resolvedNameKey,
      visibility: raw.visibility ?? 'private',
      icon: raw.icon ?? null,
      ...(isViewDensity(raw.viewMode) ? { viewMode: raw.viewMode } : {}),
      parentSlug: rawParentSlug
        ? sliceCodePoints(slugify(rawParentSlug), MAX_SLUG_LENGTH) || null
        : null,
      ...(raw.sortOrder !== undefined ? { sortOrder: raw.sortOrder } : {}),
      ...(raw.legacyCommon ? { legacyCommon: true } : {}),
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

function siblingKey(parentRef: CategoryRef | null, nameKey: string): string {
  return `${categoryRefKey(parentRef)}:${nameKey}`;
}

function liveKey(ref: CategoryRef | null, urlNormalized: string): string {
  return `${categoryRefKey(ref)}:${urlNormalized}`;
}

function allocatePlannedSlug(
  preferredSlug: string,
  nameKey: string,
  parentSlug: string | null,
  usedSlugs: Set<string>,
): string {
  const candidate = sliceCodePoints(preferredSlug, MAX_SLUG_LENGTH);
  if (candidate && !isReservedSlug(candidate) && !usedSlugs.has(candidate)) {
    usedSlugs.add(candidate);
    return candidate;
  }
  const prefixed = parentSlug
    ? sliceCodePoints(`${parentSlug}-${nameKey}`, MAX_SLUG_LENGTH)
    : sliceCodePoints(nameKey, MAX_SLUG_LENGTH);
  if (prefixed && !isReservedSlug(prefixed) && !usedSlugs.has(prefixed)) {
    usedSlugs.add(prefixed);
    return prefixed;
  }
  const stem = prefixed || candidate || 'category';
  for (let suffix = 2; ; suffix += 1) {
    const ending = `-${suffix}`;
    const next = `${sliceCodePoints(stem, MAX_SLUG_LENGTH - ending.length)}${ending}`;
    if (!isReservedSlug(next) && !usedSlugs.has(next)) {
      usedSlugs.add(next);
      return next;
    }
  }
}

/**
 * 零数据库 I/O 的纯内存备份导入规划器：
 * 输入目标库最小快照、解析后的备份数据与冲突策略，
 * 输出确定性的分波分类新增、书签新增/更新/置顶批次与统计摘要。
 */
export function planTransferImport(
  snapshot: ImportDbSnapshot,
  data: TransferData,
  strategy: ImportStrategy,
): TransferImportPlan {
  const isHtmlImport = data.sourceFormat === 'html';
  const isLegacyJsonBackup = !isHtmlImport && data.version < 3;
  let settingsUpdate: Partial<Settings> | null =
    data.sourceFormat === 'json' && data.settings && Object.keys(data.settings).length > 0
      ? { ...data.settings }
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
  const existingEarliestIdByUrl = new Map<string, number>();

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
    const earliest = existingEarliestIdByUrl.get(normalized);
    if (earliest === undefined || row.id < earliest) {
      existingEarliestIdByUrl.set(normalized, row.id);
    }
  }

  // 1. 分类规划：引用校验、双树环检测、超两层拍平、旧 v1/v2 系统「常用」转换与同父级名称复用
  const bySlug = normalizeBackupCategories(data);
  const existingSlugs = new Set(snapshot.categories.map((row) => row.slug));
  const existingBySlug = new Map(snapshot.categories.map((row) => [row.slug, row]));
  const idToSlug = new Map(snapshot.categories.map((row) => [row.id, row.slug]));

  // 仅旧版 JSON v1 / v2 识别旧系统「常用分类」（显式 systemKey='common' 或顶层 slug='common'）
  let legacyCommonEntry: NormalizedBackupCategory | null = null;
  if (isLegacyJsonBackup) {
    const explicitCommon = [...bySlug.values()].find(
      (entry) => entry.legacyCommon && entry.parentSlug === null,
    );
    const legacySlugCommon = !explicitCommon
      ? [...bySlug.values()].find(
          (entry) => entry.parentSlug === null && entry.slug === COMMON_SLUG,
        )
      : undefined;
    legacyCommonEntry = explicitCommon ?? legacySlugCommon ?? null;
  }
  const legacyCommonSlug = legacyCommonEntry?.slug ?? null;

  // 若旧常用分类携带 viewMode 且备份设置未显式指定 commonViewMode，则回填至站点设置
  if (legacyCommonEntry?.viewMode && settingsUpdate?.commonViewMode === undefined) {
    settingsUpdate = { ...settingsUpdate, commonViewMode: legacyCommonEntry.viewMode };
    summary.settingsUpdated = true;
  }

  // 构建合并父级图用于引用校验、环检测与深度判定（优先使用备份树内父级，备份外回退已有库）
  const backupParents = new Map<string, string | null>(
    [...bySlug.values()].map((entry) => [entry.slug, entry.parentSlug]),
  );
  const mergedParents = new Map<string, string | null>(
    snapshot.categories.map((row) => [
      row.slug,
      row.parentId === null ? null : (idToSlug.get(row.parentId) ?? null),
    ]),
  );
  for (const entry of bySlug.values()) {
    if (!mergedParents.has(entry.slug)) {
      mergedParents.set(entry.slug, entry.parentSlug);
    }
  }

  if (data.version >= 2) {
    for (const entry of bySlug.values()) {
      if (
        entry.parentSlug &&
        !bySlug.has(entry.parentSlug) &&
        !existingSlugs.has(entry.parentSlug)
      ) {
        throw new ServiceError(400, 'validation_error', '备份引用了不存在的父分类');
      }
    }
    for (const bookmark of data.bookmarks) {
      const normalizedBookmarkSlug = bookmark.categorySlug
        ? slugify(bookmark.categorySlug.trim()).slice(0, MAX_SLUG_LENGTH)
        : '';
      if (
        bookmark.categorySlug &&
        (!normalizedBookmarkSlug ||
          (!bySlug.has(normalizedBookmarkSlug) && !existingSlugs.has(normalizedBookmarkSlug)))
      ) {
        throw new ServiceError(400, 'validation_error', '备份引用了不存在的分类');
      }
    }
  }

  assertNoCycles(backupParents);
  assertNoCycles(mergedParents);

  const backupEffectiveVisibility = resolveCategoryEffectiveVisibilities(
    [...bySlug.values()].map((entry) => ({
      key: entry.slug,
      parentKey: entry.parentSlug,
      visibility: entry.visibility,
    })),
  );

  // 为备份内每个条目构建用于深度计算的节点图（若父级仅存在于 DB，引入该 DB 祖先链）
  const depthNodesMap = new Map<string, CategoryVisibilityNode<string>>();
  for (const row of snapshot.categories) {
    depthNodesMap.set(`existing:${row.slug}`, {
      key: `existing:${row.slug}`,
      parentKey:
        row.parentId !== null && idToSlug.has(row.parentId)
          ? `existing:${idToSlug.get(row.parentId)!}`
          : null,
      visibility: row.visibility,
    });
  }
  for (const entry of bySlug.values()) {
    const parentKey = entry.parentSlug
      ? bySlug.has(entry.parentSlug)
        ? `backup:${entry.parentSlug}`
        : existingBySlug.has(entry.parentSlug)
          ? `existing:${entry.parentSlug}`
          : null
      : null;
    depthNodesMap.set(`backup:${entry.slug}`, {
      key: `backup:${entry.slug}`,
      parentKey,
      visibility: entry.visibility,
    });
  }
  const backupDepthHierarchy = resolveCategoryHierarchy([...depthNodesMap.values()]);

  // 拍平备份中超过两层的分类
  let categoriesFlattened = 0;
  const promoted = new Set<string>();
  const flattenedBackupEntries = new Map<string, NormalizedBackupCategory>();
  for (const rawEntry of bySlug.values()) {
    const entry: NormalizedBackupCategory = { ...rawEntry };
    const hierarchy = backupDepthHierarchy.get(`backup:${entry.slug}`);
    const backupEff = backupEffectiveVisibility.get(entry.slug) ?? 'public';
    if (hierarchy && hierarchy.depth > MAX_CATEGORY_DEPTH) {
      const rootNodeKey = hierarchy.root;
      const rootSlug = rootNodeKey.startsWith('backup:')
        ? rootNodeKey.slice('backup:'.length)
        : rootNodeKey.slice('existing:'.length);
      const sourceEff: Visibility =
        hierarchy.effectiveVisibility === 'private' || backupEff === 'private'
          ? 'private'
          : 'public';
      const rootVisibility = depthNodesMap.get(rootNodeKey)?.visibility ?? 'public';
      entry.parentSlug = rootSlug;
      entry.visibility = solidifyVisibility({
        currentVisibility: entry.visibility,
        sourceEffectiveVisibility: sourceEff,
        targetParentEffectiveVisibility: rootVisibility,
      });
      promoted.add(entry.slug);
      categoriesFlattened += 1;
    }
    flattenedBackupEntries.set(entry.slug, entry);
  }
  summary.categoriesFlattened = categoriesFlattened;

  // 初始化已有分类查找表：支持按 (parentRef, nameKey) 复用与按已占 slug 去重
  const usedSlugs = new Set<string>(snapshot.categories.map((row) => row.slug));
  const refToSlug = new Map<string, string>();
  const refToEffectiveVisibility = new Map<string, Visibility>();
  const existingBySiblingKey = new Map<string, ExistingImportCategory>();
  const slugToRef = new Map<string, CategoryRef>();

  for (const row of snapshot.categories) {
    const ref: CategoryRef = { kind: 'existing', id: row.id };
    const refKey = categoryRefKey(ref);
    const parentRef: CategoryRef | null =
      row.parentId !== null ? { kind: 'existing', id: row.parentId } : null;
    const rowNameKey = row.nameKey || row.slug;
    refToSlug.set(refKey, row.slug);
    refToEffectiveVisibility.set(
      refKey,
      existingCategoryEffectiveBefore.get(row.id) ?? row.visibility,
    );
    existingBySiblingKey.set(siblingKey(parentRef, rowNameKey), row);
    slugToRef.set(row.slug, ref);
  }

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

  // 按波次（父先子后，且同层保持 sortOrder 与非提升项优先）解析每个备份分类的目标 Ref
  const orderedEntries = [...flattenedBackupEntries.values()].sort((a, b) => {
    const promotedDiff = Number(promoted.has(a.slug)) - Number(promoted.has(b.slug));
    if (promotedDiff !== 0) return promotedDiff;
    return (a.sortOrder ?? Number.POSITIVE_INFINITY) - (b.sortOrder ?? Number.POSITIVE_INFINITY);
  });

  const plannedBySiblingKey = new Map<string, PlannedCategoryCreate>();
  const categoryWaves: PlannedCategoryCreate[][] = [];
  const categoryViewModeUpdates: PlannedCategoryViewModeUpdate[] = [];
  const promotedPrivateBackupSlugs = new Set<string>();
  const resolvedBackupSlugs = new Set<string>();

  // 旧系统「常用分类」不再创建，但标记为已解析，使其下残留子分类进入首波次拍平提升
  if (legacyCommonSlug !== null) {
    resolvedBackupSlugs.add(legacyCommonSlug);
  }

  let remaining = orderedEntries.filter((entry) => !resolvedBackupSlugs.has(entry.slug));
  while (remaining.length > 0) {
    const ready: NormalizedBackupCategory[] = [];
    const deferred: NormalizedBackupCategory[] = [];
    for (const entry of remaining) {
      const parentSlug = entry.parentSlug;
      const parentReady =
        !parentSlug ||
        resolvedBackupSlugs.has(parentSlug) ||
        (!flattenedBackupEntries.has(parentSlug) && existingBySlug.has(parentSlug));
      if (parentReady) ready.push(entry);
      else deferred.push(entry);
    }

    let waveEntries: NormalizedBackupCategory[];
    let nextRemaining: NormalizedBackupCategory[];
    if (ready.length > 0) {
      waveEntries = ready;
      nextRemaining = deferred;
    } else {
      // v1 备份可能含悬空 parentSlug 及其多层后代：仅将悬空根节点放入本波次并按根处理，后代留待下一波次，避免与新建父级同波次写入。
      const remainingSlugs = new Set(remaining.map((entry) => entry.slug));
      const orphanRoots = remaining.filter(
        (entry) => !entry.parentSlug || !remainingSlugs.has(entry.parentSlug),
      );
      if (orphanRoots.length > 0) {
        const orphanSet = new Set(orphanRoots.map((entry) => entry.slug));
        waveEntries = orphanRoots.map((entry) => ({ ...entry, parentSlug: null }));
        nextRemaining = remaining.filter((entry) => !orphanSet.has(entry.slug));
      } else {
        waveEntries = remaining.map((entry) => ({ ...entry, parentSlug: null }));
        nextRemaining = [];
      }
    }

    const waveCreates: PlannedCategoryCreate[] = [];

    for (const entry of waveEntries) {
      let parentRef = entry.parentSlug ? (slugToRef.get(entry.parentSlug) ?? null) : null;
      let promotedOutOfCommon = false;
      if (legacyCommonEntry && entry.parentSlug === legacyCommonSlug) {
        // 旧版备份中挂载在旧系统「常用分类」下的残留子分类拍平提升为一级分类并固化权限
        parentRef = null;
        promotedOutOfCommon = true;
        summary.categoriesFlattened += 1;
        if (legacyCommonEntry.visibility === 'private') {
          promotedPrivateBackupSlugs.add(entry.slug);
        }
      }
      const sibKey = siblingKey(parentRef, entry.nameKey);
      const existingMatch = existingBySiblingKey.get(sibKey);
      if (existingMatch) {
        slugToRef.set(entry.slug, { kind: 'existing', id: existingMatch.id });
        if (!promotedOutOfCommon && entry.viewMode && existingMatch.parentId === null) {
          categoryViewModeUpdates.push({ id: existingMatch.id, viewMode: entry.viewMode });
        }
        resolvedBackupSlugs.add(entry.slug);
        continue;
      }
      const plannedMatch = plannedBySiblingKey.get(sibKey);
      if (plannedMatch) {
        slugToRef.set(entry.slug, { kind: 'new', slug: plannedMatch.slug });
        resolvedBackupSlugs.add(entry.slug);
        continue;
      }

      const parentRefKey = categoryRefKey(parentRef);
      const parentEff: Visibility =
        parentRef !== null ? (refToEffectiveVisibility.get(parentRefKey) ?? 'public') : 'public';
      const sourceEff: Visibility =
        promotedPrivateBackupSlugs.has(entry.slug) ||
        backupDepthHierarchy.get(`backup:${entry.slug}`)?.effectiveVisibility === 'private' ||
        backupEffectiveVisibility.get(entry.slug) === 'private'
          ? 'private'
          : 'public';
      const solidifiedVisibility = solidifyVisibility({
        currentVisibility: entry.visibility,
        sourceEffectiveVisibility: sourceEff,
        targetParentEffectiveVisibility: parentEff,
      });
      const parentActualSlug = parentRef !== null ? (refToSlug.get(parentRefKey) ?? null) : null;
      const actualSlug = allocatePlannedSlug(
        entry.slug,
        entry.nameKey,
        parentActualSlug,
        usedSlugs,
      );
      const sortOrder = allocateCategorySortOrder(parentRefKey, entry.sortOrder);

      const planned: PlannedCategoryCreate = {
        name: entry.name,
        slug: actualSlug,
        nameKey: entry.nameKey,
        parentRef,
        icon: entry.icon,
        viewMode: entry.viewMode ?? DEFAULT_VIEW_DENSITY,
        sortOrder,
        visibility: solidifiedVisibility,
      };
      const newRef: CategoryRef = { kind: 'new', slug: actualSlug };
      const newRefKey = categoryRefKey(newRef);

      waveCreates.push(planned);
      plannedBySiblingKey.set(sibKey, planned);
      slugToRef.set(entry.slug, newRef);
      refToSlug.set(newRefKey, actualSlug);
      refToEffectiveVisibility.set(
        newRefKey,
        parentEff === 'private' || solidifiedVisibility === 'private' ? 'private' : 'public',
      );
      resolvedBackupSlugs.add(entry.slug);
    }

    if (waveCreates.length > 0) categoryWaves.push(waveCreates);
    remaining = nextRemaining;
  }

  // 2. 书签目标分类解析、权限固化与冲突裁决（分离普通书签与旧版 v1/v2 常用书签）
  const normalizeBookmarkCategorySlug = (bookmark: TransferBookmark): string =>
    bookmark.categorySlug ? sliceCodePoints(slugify(bookmark.categorySlug), MAX_SLUG_LENGTH) : '';

  const resolveCategoryRef = (bookmark: TransferBookmark): CategoryRef | null => {
    const slug = normalizeBookmarkCategorySlug(bookmark);
    return slug ? (slugToRef.get(slug) ?? null) : null;
  };

  const solidifyBackupBookmark = (
    bookmark: TransferBookmark,
    targetRef: CategoryRef | null,
  ): TransferBookmark => {
    const slug = normalizeBookmarkCategorySlug(bookmark);
    const sourceBackupEff: Visibility = slug
      ? promotedPrivateBackupSlugs.has(slug) ||
        backupDepthHierarchy.get(`backup:${slug}`)?.effectiveVisibility === 'private' ||
        backupEffectiveVisibility.get(slug) === 'private'
        ? 'private'
        : 'public'
      : 'public';
    const targetEff =
      targetRef !== null
        ? (refToEffectiveVisibility.get(categoryRefKey(targetRef)) ?? 'public')
        : 'public';
    const nextVisibility = solidifyOptionalVisibility({
      currentVisibility: bookmark.visibility,
      sourceEffectiveVisibility: sourceBackupEff,
      targetParentEffectiveVisibility: targetEff,
    });
    if (nextVisibility === bookmark.visibility) return bookmark;
    return { ...bookmark, visibility: nextVisibility };
  };

  const normalBookmarks: TransferBookmark[] = [];
  const legacyCommonBookmarks: Array<{ bookmark: TransferBookmark; index: number }> = [];
  for (let index = 0; index < data.bookmarks.length; index += 1) {
    const item = data.bookmarks[index];
    if (legacyCommonSlug !== null && normalizeBookmarkCategorySlug(item) === legacyCommonSlug) {
      legacyCommonBookmarks.push({ bookmark: item, index });
    } else {
      normalBookmarks.push(item);
    }
  }

  type RawInsertEntry = {
    bookmark: TransferBookmark;
    urlNormalized: string;
    categoryRef: CategoryRef | null;
    pinned: boolean;
    pinnedOrder: number | null;
    explicitPinnedOrder?: number;
  };

  const rawInserts: RawInsertEntry[] = [];
  const bookmarkUpdates: PlannedBookmarkUpdate[] = [];
  const bookmarkUpdateById = new Map<number, PlannedBookmarkUpdate>();
  const firstInsertByUrl = new Map<string, RawInsertEntry>();

  const hasExistingPinned =
    snapshot.maxPinnedOrder !== undefined && snapshot.maxPinnedOrder !== null;
  let nextPinnedOrder = hasExistingPinned ? Number(snapshot.maxPinnedOrder) + 1 : 0;

  for (const original of normalBookmarks) {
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
        const current = existingById.get(id)!;
        if (bookmark.visibility === undefined) {
          const targetEff =
            targetRef !== null
              ? (refToEffectiveVisibility.get(categoryRefKey(targetRef)) ?? 'public')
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

        let updatePinned: boolean | undefined;
        let updatePinnedOrder: number | null | undefined;
        if (!isHtmlImport && bookmark.pinned !== undefined) {
          updatePinned = bookmark.pinned;
          if (bookmark.pinned) {
            if (typeof bookmark.pinnedOrder === 'number') {
              updatePinnedOrder = bookmark.pinnedOrder;
              nextPinnedOrder = Math.max(nextPinnedOrder, bookmark.pinnedOrder + 1);
            } else if (current.pinned && typeof current.pinnedOrder === 'number') {
              updatePinnedOrder = current.pinnedOrder;
            } else {
              updatePinnedOrder = nextPinnedOrder;
              nextPinnedOrder += 1;
            }
          } else {
            updatePinnedOrder = null;
          }
        }

        const plannedUpdate: PlannedBookmarkUpdate = {
          id,
          isHtmlImport,
          title: bookmark.title,
          description: bookmark.description,
          iconUrl: bookmark.iconUrl,
          sortOrder: bookmark.sortOrder,
          categoryRef: targetRef,
          visibility: bookmark.visibility,
          ...(updatePinned !== undefined ? { pinned: updatePinned } : {}),
          ...(updatePinnedOrder !== undefined ? { pinnedOrder: updatePinnedOrder } : {}),
        };
        bookmarkUpdates.push(plannedUpdate);
        bookmarkUpdateById.set(id, plannedUpdate);
        summary.bookmarksUpdated += 1;
      } else {
        summary.bookmarksSkipped += 1;
      }
      continue;
    }

    const isPinned = !isHtmlImport && bookmark.pinned === true;
    const entry: RawInsertEntry = {
      bookmark,
      urlNormalized: normalized,
      categoryRef: targetRef,
      pinned: isPinned,
      pinnedOrder: null,
      explicitPinnedOrder:
        isPinned && typeof bookmark.pinnedOrder === 'number' ? bookmark.pinnedOrder : undefined,
    };
    rawInserts.push(entry);
    if (!firstInsertByUrl.has(normalized)) {
      firstInsertByUrl.set(normalized, entry);
    }
    existingLive.set(key, -1);
    summary.bookmarksCreated += 1;
  }

  // 为 v3（或显式置顶）的新建普通书签按 (explicitPinnedOrder, index) 分配 pinnedOrder
  const pinnedNormalInserts = rawInserts
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => entry.pinned)
    .sort(
      (a, b) =>
        (a.entry.explicitPinnedOrder ?? Number.POSITIVE_INFINITY) -
          (b.entry.explicitPinnedOrder ?? Number.POSITIVE_INFINITY) || a.index - b.index,
    );
  for (const { entry } of pinnedNormalInserts) {
    if (!hasExistingPinned && entry.explicitPinnedOrder !== undefined) {
      entry.pinnedOrder = entry.explicitPinnedOrder;
      nextPinnedOrder = Math.max(nextPinnedOrder, entry.explicitPinnedOrder + 1);
    } else {
      entry.pinnedOrder = nextPinnedOrder;
      nextPinnedOrder += 1;
    }
  }

  // 2b. 转换旧版 v1 / v2 系统「常用分类」下的书签：无损去重关联或私有固化迁入未分类并置顶
  const bookmarkPinUpdates: PlannedBookmarkPinUpdate[] = [];
  const pinnedExistingIds = new Set<number>();

  if (legacyCommonEntry && legacyCommonBookmarks.length > 0) {
    legacyCommonBookmarks.sort(
      (a, b) =>
        (a.bookmark.sortOrder ?? Number.POSITIVE_INFINITY) -
          (b.bookmark.sortOrder ?? Number.POSITIVE_INFINITY) || a.index - b.index,
    );

    const legacyCommonVisibility = legacyCommonEntry.visibility;
    for (const { bookmark: legacyItem } of legacyCommonBookmarks) {
      const normalized = normalizeUrl(legacyItem.url);
      const existingId = existingEarliestIdByUrl.get(normalized);
      if (existingId !== undefined) {
        const existingRow = existingById.get(existingId)!;
        const plannedUpdate = bookmarkUpdateById.get(existingId);
        if (plannedUpdate) {
          if (plannedUpdate.pinned !== true) {
            plannedUpdate.pinned = true;
            plannedUpdate.pinnedOrder =
              existingRow.pinned && typeof existingRow.pinnedOrder === 'number'
                ? existingRow.pinnedOrder
                : nextPinnedOrder++;
          }
          summary.bookmarksSkipped += 1;
        } else if (!existingRow.pinned && !pinnedExistingIds.has(existingId)) {
          bookmarkPinUpdates.push({
            id: existingId,
            pinned: true,
            pinnedOrder: nextPinnedOrder++,
          });
          pinnedExistingIds.add(existingId);
          summary.bookmarksUpdated += 1;
        } else {
          summary.bookmarksSkipped += 1;
        }
        continue;
      }

      const matchedInsert = firstInsertByUrl.get(normalized);
      if (matchedInsert) {
        if (!matchedInsert.pinned) {
          matchedInsert.pinned = true;
          matchedInsert.pinnedOrder = nextPinnedOrder++;
        }
        summary.bookmarksSkipped += 1;
        continue;
      }

      // 仅存在于旧常用分类：按私有固化规则落入未分类并置顶
      const uncatKey = liveKey(null, normalized);
      if (existingLive.get(uncatKey) !== undefined) {
        summary.bookmarksSkipped += 1;
        continue;
      }
      const solidifiedVisibility = solidifyVisibility({
        currentVisibility: legacyItem.visibility ?? 'private',
        sourceEffectiveVisibility:
          legacyItem.visibility === 'private' || legacyCommonVisibility === 'private'
            ? 'private'
            : 'public',
        targetParentEffectiveVisibility: 'public',
      });
      const migratedEntry: RawInsertEntry = {
        bookmark: {
          ...legacyItem,
          visibility: solidifiedVisibility,
          categorySlug: null,
          // 迁入未分类时丢弃旧常用 sortOrder，交由未分类顺序分配器避免冲突
          sortOrder: undefined,
        },
        urlNormalized: normalized,
        categoryRef: null,
        pinned: true,
        pinnedOrder: nextPinnedOrder++,
      };
      rawInserts.push(migratedEntry);
      firstInsertByUrl.set(normalized, migratedEntry);
      existingLive.set(uncatKey, -1);
      summary.bookmarksCreated += 1;
    }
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

  const bookmarkInserts: PlannedBookmarkInsert[] = rawInserts.map(
    ({ bookmark, urlNormalized, categoryRef, pinned, pinnedOrder }) => ({
      title: bookmark.title,
      url: bookmark.url,
      urlNormalized,
      description: bookmark.description ?? null,
      iconUrl: bookmark.iconUrl ?? null,
      sortOrder: allocateSortOrder(categoryRef, bookmark.sortOrder),
      categoryRef,
      visibility: bookmark.visibility ?? 'private',
      addedAt: bookmark.addedAt ?? undefined,
      pinned,
      pinnedOrder,
    }),
  );

  return {
    categoryWaves,
    categoryViewModeUpdates,
    bookmarkInserts,
    bookmarkUpdates,
    bookmarkPinUpdates,
    settingsUpdate,
    summary,
  };
}
