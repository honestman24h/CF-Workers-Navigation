import type { CSSProperties } from 'react';

import type { CategoryNode } from '@/features/categories/tree';
import type { Bookmark, Category } from '@shared/api/types';

import type { BookmarkActions, BookmarkSelectionControl } from './BookmarkSection';

import { LockKeyhole } from 'lucide-react';
import { memo, useMemo, useState } from 'react';

import { categoryIcon } from '@/features/categories/icons';

import {
  CategoryAddButton,
  FeedContent,
  SelectAllToggle,
  SelectModeToggle,
  SortModeToggle,
} from './BookmarkSection';
import { categorySectionId } from './categoryBrowse';
import { CategoryCardMenu } from './CategoryCardMenu';

export type CategoryManageActions = {
  busy: boolean;
  onCreate: (parentId: number | null) => void;
  onEdit: (category: Category) => void;
  onToggleVisibility: (category: Category) => void;
  onDelete: (category: Category) => void;
  onReorder?: (parentId: number | null, orderedIds: number[], rollbackIds: number[]) => void;
};

/** 展示当前一级分类及全部二级子分类，直接从整站快照内存数组分组渲染。 */
export const CategoryGroups = memo(function CategoryGroups({
  root,
  bookmarks,
  selectedSlug,
  actions,
  categoryActions,
  openSortScopes,
  onToggleSortScope,
  selection,
}: {
  root: CategoryNode;
  bookmarks: Bookmark[];
  selectedSlug?: string;
  actions: BookmarkActions;
  categoryActions?: CategoryManageActions;
  openSortScopes?: ReadonlySet<string>;
  onToggleSortScope?: (scopeKey: string) => void;
  selection?: BookmarkSelectionControl;
}) {
  const Icon = categoryIcon(root.icon);
  const byCategoryId = useMemo(() => {
    const map = new Map<number, Bookmark[]>();
    for (const item of bookmarks) {
      if (item.categoryId === null) continue;
      const bucket = map.get(item.categoryId);
      if (bucket) bucket.push(item);
      else map.set(item.categoryId, [item]);
    }
    return map;
  }, [bookmarks]);

  const orderedCategories = useMemo(() => [root, ...root.children], [root]);
  const pageBookmarkIds = useMemo(
    () =>
      orderedCategories.flatMap((category) =>
        (byCategoryId.get(category.id) ?? []).map((item) => item.id),
      ),
    [orderedCategories, byCategoryId],
  );
  const selectionActive = Boolean(actions.authed && selection?.active);
  const allPageSelected =
    selectionActive &&
    pageBookmarkIds.length > 0 &&
    pageBookmarkIds.every((id) => selection?.selectedIds.has(id) ?? false);

  return (
    <section
      id={categorySectionId(root.slug)}
      aria-label={root.name}
      className="glass-panel rounded-3xl border p-4 sm:p-6"
    >
      <div className="mb-5 flex min-w-0 flex-wrap items-center justify-between gap-2.5 sm:mb-6">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <Icon aria-hidden="true" className="size-5 shrink-0 text-primary" />
          <h2 className="min-w-0 text-lg font-semibold tracking-tight wrap-break-word sm:text-xl">
            {root.name}
          </h2>
          {root.effectiveVisibility === 'private' ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/25 bg-accent px-2 py-0.5 text-xs font-medium text-primary">
              <LockKeyhole aria-hidden="true" className="size-3" />
              私有
            </span>
          ) : null}
        </div>
        {actions.authed ? (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {selectionActive && pageBookmarkIds.length > 0 ? (
              <SelectAllToggle
                label={allPageSelected ? '取消全选' : '全选本页'}
                onToggle={() => selection?.onToggleScope(pageBookmarkIds)}
              />
            ) : null}
            {selection && (pageBookmarkIds.length > 0 || selection.active) ? (
              <SelectModeToggle active={selection.active} onToggle={selection.onToggleMode} />
            ) : null}
            {actions.onCreate ? (
              <CategoryAddButton
                label={`添加书签到「${root.name}」`}
                onPreload={actions.onPreloadEditor}
                onClick={() => actions.onCreate?.(root.id)}
              />
            ) : null}
            {categoryActions ? (
              <CategoryCardMenu
                category={root}
                ariaLabel={`管理分类：${root.name}`}
                disabled={categoryActions.busy}
                onCreateChild={(parentId) => categoryActions.onCreate(parentId)}
                onEdit={categoryActions.onEdit}
                onToggleVisibility={categoryActions.onToggleVisibility}
                onDelete={categoryActions.onDelete}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="space-y-7 sm:space-y-8">
        {orderedCategories.map((category, index) => (
          <CategoryGroup
            key={category.id}
            category={category}
            items={byCategoryId.get(category.id) ?? []}
            direct={category.id === root.id}
            eagerIcons={index === 0}
            deferred={index >= 2}
            hideEmpty={category.id === root.id && root.children.length > 0}
            selected={selectedSlug === category.slug && category.id !== root.id}
            actions={actions}
            categoryActions={categoryActions}
            sortActive={openSortScopes?.has(`cat:${category.id}`)}
            onToggleSort={
              onToggleSortScope ? () => onToggleSortScope(`cat:${category.id}`) : undefined
            }
            selection={selection}
          />
        ))}
      </div>
    </section>
  );
});

const CategoryGroup = memo(function CategoryGroup({
  category,
  items,
  direct,
  eagerIcons,
  deferred,
  hideEmpty,
  selected,
  actions,
  categoryActions,
  sortActive,
  onToggleSort,
  selection,
}: {
  category: CategoryNode;
  items: Bookmark[];
  direct: boolean;
  eagerIcons: boolean;
  deferred: boolean;
  hideEmpty: boolean;
  selected: boolean;
  actions: BookmarkActions;
  categoryActions?: CategoryManageActions;
  sortActive?: boolean;
  onToggleSort?: () => void;
  selection?: BookmarkSelectionControl;
}) {
  const [localSortMode, setLocalSortMode] = useState(false);
  const sortMode = sortActive !== undefined ? sortActive : localSortMode;
  const toggleSort = onToggleSort ?? (() => setLocalSortMode((prev) => !prev));
  const title = direct ? '直属书签' : category.name;
  const canReorder = actions.authed && items.length > 1;
  const groupIds = useMemo(() => items.map((item) => item.id), [items]);
  const selectionActive = Boolean(actions.authed && selection?.active);
  const allGroupSelected =
    selectionActive &&
    groupIds.length > 0 &&
    groupIds.every((id) => selection?.selectedIds.has(id) ?? false);
  if (hideEmpty && items.length === 0) return null;

  const intrinsicHeightRem =
    actions.density === 'compact'
      ? Math.min(80, Math.max(8, 3.5 + Math.ceil(Math.max(items.length, 1) / 8) * 5))
      : Math.min(120, Math.max(10, 3.5 + Math.ceil(Math.max(items.length, 1) / 3) * 7.5));

  return (
    <section
      id={direct ? `${categorySectionId(category.slug)}-direct` : categorySectionId(category.slug)}
      aria-label={title}
      aria-current={selected ? 'location' : undefined}
      style={
        deferred
          ? ({ '--group-intrinsic-height': `${intrinsicHeightRem}rem` } as CSSProperties)
          : undefined
      }
      className={deferred ? 'deferred-group scroll-mt-20' : 'scroll-mt-20'}
    >
      <div className="mb-3 flex min-w-0 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="min-w-0 text-sm font-semibold wrap-break-word text-foreground sm:text-base">
            {title}
          </h3>
          {!direct && category.effectiveVisibility === 'private' ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/25 bg-accent px-1.5 py-0.5 text-[11px] font-medium text-primary">
              <LockKeyhole aria-hidden="true" className="size-3" />
              私有
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {selectionActive && groupIds.length > 0 ? (
            <SelectAllToggle
              label={allGroupSelected ? '取消本组' : '全选本组'}
              ariaLabel={allGroupSelected ? `取消本组：${title}` : `全选本组：${title}`}
              onToggle={() => selection?.onToggleScope(groupIds)}
            />
          ) : null}
          {!direct && actions.authed && actions.onCreate ? (
            <CategoryAddButton
              label={`添加书签到「${category.name}」`}
              onPreload={actions.onPreloadEditor}
              onClick={() => actions.onCreate?.(category.id)}
            />
          ) : null}
          {!direct && actions.authed && categoryActions ? (
            <CategoryCardMenu
              category={category}
              ariaLabel={`管理分类：${category.name}`}
              disabled={categoryActions.busy}
              onEdit={categoryActions.onEdit}
              onToggleVisibility={categoryActions.onToggleVisibility}
              onDelete={categoryActions.onDelete}
            />
          ) : null}
          {canReorder ? <SortModeToggle active={sortMode} onToggle={toggleSort} /> : null}
          <span className="shrink-0 rounded-md bg-secondary/80 px-2 py-0.5 text-xs text-muted-foreground tabular-nums">
            {items.length} 项
          </span>
        </div>
      </div>
      <FeedContent
        items={items}
        scopeKey={`cat:${category.id}`}
        categoryId={category.id}
        actions={actions}
        showCategoryBadge={false}
        eagerIcons={eagerIcons}
        reorderable
        sortMode={sortMode && canReorder && !selectionActive}
        selection={selection}
        emptyMessage="这个分类还没有网站。"
        emptyAction={
          actions.authed && actions.onCreate
            ? {
                label: `添加到「${category.name}」`,
                onPreload: actions.onPreloadEditor,
                onClick: () => actions.onCreate?.(category.id),
              }
            : undefined
        }
      />
    </section>
  );
});
