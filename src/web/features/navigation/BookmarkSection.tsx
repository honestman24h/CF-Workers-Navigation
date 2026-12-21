import type { ViewDensity } from '@shared';
import type { CSSProperties } from 'react';

import type { CategoryNode } from '@/features/categories/tree';
import type { Bookmark } from '@shared/api/types';

import type { CategoryManageActions } from './CategoryGroups';

import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Folder,
  GripVertical,
  Inbox,
  LockKeyhole,
  Plus,
  Star,
  X,
} from 'lucide-react';
import { useState } from 'react';

import { ImageWithFallback } from '@/components/ImageWithFallback';
import { TooltipHint, TooltipProvider } from '@/components/ui/tooltip';
import { useBookmarkReorder } from '@/features/bookmarks/useBookmarkReorder';
import { categoryIcon } from '@/features/categories/icons';
import { bookmarkIconSrc, firstGlyph } from '@/lib/iconCache';
import { useSortableList } from '@/lib/sortable';
import { cn } from '@/lib/utils';
import { domainOf } from '@shared/bookmarks';
import { normalizeUrl } from '@shared/url';

import { BookmarkCardMenu } from './BookmarkCardMenu';
import { categorySectionId } from './categoryBrowse';
import { CategoryCardMenu } from './CategoryCardMenu';
import { FrontButton } from './controls';

export type BookmarkActions = {
  authed: boolean;
  density?: ViewDensity;
  pendingIds: ReadonlySet<number>;
  commonCategoryId?: number | null;
  commonBookmarksByUrl?: ReadonlyMap<string, Bookmark>;
  categoryPathById?: ReadonlyMap<number, string>;
  onCreate?: (categoryId: number | null) => void;
  onPreloadEditor?: () => void;
  onEdit: (bookmark: Bookmark) => void;
  onToggleCommon?: (bookmark: Bookmark, existingCommon?: Bookmark) => void;
  onToggleVisibility?: (bookmark: Bookmark) => void;
  onDelete?: (bookmark: Bookmark) => void;
  onSelectCategory?: (slug: string) => void;
  onReorder?: (categoryId: number | null, orderedIds: number[]) => void;
  onReorderCommitted?: () => void;
  onNotice?: (message: string) => void;
  onUnauthorized?: () => void;
};

export function CategoryAddButton({
  label,
  onPreload,
  onClick,
}: {
  label: string;
  onPreload?: () => void;
  onClick: () => void;
}) {
  return (
    <FrontButton
      tone="subtle"
      aria-label={label}
      title={label}
      onPointerEnter={onPreload}
      onFocus={onPreload}
      onClick={onClick}
      className="min-h-8 gap-1 rounded-lg px-2.5 text-xs text-primary pointer-coarse:min-h-11"
    >
      <Plus aria-hidden="true" className="size-3.5" />
      <span>添加</span>
    </FrontButton>
  );
}

export function SortModeToggle({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  return (
    <FrontButton
      tone={active ? 'primary' : 'subtle'}
      aria-pressed={active}
      onClick={onToggle}
      className="min-h-8 gap-1.5 rounded-lg px-2.5 text-xs pointer-coarse:min-h-11"
    >
      <ArrowUpDown aria-hidden="true" className="size-3.5" />
      <span>{active ? '完成排序' : '排序'}</span>
    </FrontButton>
  );
}

export function FeedContent({
  items,
  scopeKey,
  categoryId = null,
  actions,
  highlighted = -1,
  showCategoryBadge = true,
  eagerIcons = true,
  reorderable = false,
  sortMode = false,
  emptyMessage = '这里还没有网站',
  emptyAction,
}: {
  items: Bookmark[];
  scopeKey: string;
  categoryId?: number | null;
  actions: BookmarkActions;
  highlighted?: number;
  showCategoryBadge?: boolean;
  eagerIcons?: boolean;
  reorderable?: boolean;
  sortMode?: boolean;
  emptyMessage?: string;
  emptyAction?: { label: string; onClick: () => void; onPreload?: () => void };
}) {
  const compact = actions.density === 'compact';
  const canReorder = Boolean(reorderable && actions.authed && items.length > 1);
  const sortingActive = Boolean(canReorder && sortMode);
  const iconOnly = compact && !sortingActive;
  const gridClass = iconOnly
    ? cn(
        'grid grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-2.5',
        actions.authed && 'pointer-coarse:grid-cols-[repeat(auto-fill,minmax(5rem,1fr))]',
      )
    : compact
      ? 'grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2.5 pointer-coarse:grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))]'
      : 'grid grid-cols-1 gap-3.5 @lg:grid-cols-2 @3xl:grid-cols-3 @6xl:grid-cols-4';

  const reorder = useBookmarkReorder({
    items,
    scopeKey,
    applyOrder: (orderedIds) => actions.onReorder?.(categoryId, orderedIds),
    onSuccess: () => {
      actions.onReorderCommitted?.();
      actions.onNotice?.('排序已保存');
    },
    onError: (message) => actions.onNotice?.(message),
    onUnauthorized: actions.onUnauthorized,
    fallbackErrorMessage: '排序保存失败',
  });

  const sortable = useSortableList({
    items,
    enabled: sortingActive && !reorder.saving,
    layout: 'grid',
    getLabel: (item) => item.title,
    onCommitOrder: (nextIds) => {
      void reorder.reorder(nextIds);
    },
  });

  function applyPreset(preset: 'name' | 'createdAsc' | 'createdDesc') {
    if (!sortingActive || reorder.saving) return;
    const sorted =
      preset === 'name'
        ? items.toSorted((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN') || a.id - b.id)
        : preset === 'createdAsc'
          ? items.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)
          : items.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
    const label =
      preset === 'name'
        ? '已按名称排序'
        : preset === 'createdAsc'
          ? '已按添加顺序排序'
          : '已按最新添加排序';
    sortable.animateReorder(
      sorted.map((item) => item.id),
      `${label}，共 ${sorted.length} 项`,
    );
  }

  const ListTag = canReorder ? 'ol' : 'ul';

  return (
    <div className="@container">
      {canReorder ? (
        <p role="status" className="sr-only">
          {sortable.announcement}
        </p>
      ) : null}
      {sortingActive ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-secondary/55 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-muted-foreground">一键排序：</span>
            <FrontButton
              tone="subtle"
              disabled={reorder.saving}
              onClick={() => applyPreset('name')}
              className="min-h-8 rounded-lg px-2.5 text-xs pointer-coarse:min-h-11"
            >
              按名称
            </FrontButton>
            <FrontButton
              tone="subtle"
              disabled={reorder.saving}
              onClick={() => applyPreset('createdAsc')}
              className="min-h-8 rounded-lg px-2.5 text-xs pointer-coarse:min-h-11"
            >
              按添加顺序
            </FrontButton>
            <FrontButton
              tone="subtle"
              disabled={reorder.saving}
              onClick={() => applyPreset('createdDesc')}
              className="min-h-8 rounded-lg px-2.5 text-xs pointer-coarse:min-h-11"
            >
              按最新添加
            </FrontButton>
          </div>
          <span className="text-muted-foreground">
            {reorder.saving ? '保存排序中…' : '拖拽手柄或按空格使用方向键排序'}
          </span>
        </div>
      ) : null}
      {items.length > 0 ? (
        <TooltipProvider delay={180} closeDelay={0}>
          <ListTag
            role={canReorder ? 'list' : undefined}
            ref={canReorder ? sortable.setListRef : undefined}
            onFocus={canReorder ? sortable.onListFocus : undefined}
            className={cn(gridClass, canReorder && 'bookmark-sort-list relative')}
          >
            {sortable.orderedItems.map((bookmark, index) => {
              const isPrivate = bookmark.effectiveVisibility === 'private';
              const privateLabel = bookmark.visibility === 'private' ? '私有' : '继承私有';
              const secondaryText = bookmark.description || domainOf(bookmark.url);
              const categoryBadgeLabel = showCategoryBadge
                ? ((bookmark.categoryId !== null
                    ? actions.categoryPathById?.get(bookmark.categoryId)
                    : undefined) ?? bookmark.categoryName)
                : bookmark.categoryName;
              const metaSummary =
                showCategoryBadge && categoryBadgeLabel ? [categoryBadgeLabel] : [];
              const hasMetaRow = isPrivate || Boolean(categoryBadgeLabel);
              const canToggleCommon = Boolean(
                actions.authed &&
                actions.commonCategoryId != null &&
                bookmark.categoryId !== actions.commonCategoryId &&
                actions.onToggleCommon,
              );
              const commonCopy = canToggleCommon
                ? actions.commonBookmarksByUrl?.get(normalizeUrl(bookmark.url))
                : undefined;
              const inCommon = Boolean(commonCopy);
              const statusLabels: string[] = [];
              if (inCommon) statusLabels.push('已加入常用');
              if (isPrivate) statusLabels.push(privateLabel);
              const linkAriaLabel =
                statusLabels.length > 0
                  ? `打开 ${bookmark.title}（${statusLabels.join('，')}）`
                  : `打开 ${bookmark.title}`;
              const itemProps = canReorder ? sortable.getItemProps(bookmark.id) : undefined;
              const handleProps = sortingActive
                ? sortable.getHandleProps(bookmark, index)
                : undefined;
              const isGrabbed = sortingActive && sortable.grabbedId === bookmark.id;

              return (
                <li
                  key={bookmark.id}
                  {...itemProps}
                  data-density={compact ? 'compact' : 'comfortable'}
                  style={{ '--sibling-index': Math.min(index + 1, 12) } as CSSProperties}
                  onPointerMove={(event) => {
                    if (event.pointerType !== 'mouse' || sortable.draggingId === bookmark.id)
                      return;
                    const rect = event.currentTarget.getBoundingClientRect();
                    event.currentTarget.style.setProperty(
                      '--pointer-x',
                      `${event.clientX - rect.left}px`,
                    );
                    event.currentTarget.style.setProperty(
                      '--pointer-y',
                      `${event.clientY - rect.top}px`,
                    );
                  }}
                  className={cn(
                    'bookmark-card card-stagger-enter group relative flex min-w-0 flex-col rounded-2xl border border-border/80 bg-background/58 shadow-2xs hover:border-primary/45 hover:bg-card hover:shadow-md dark:bg-secondary/42 dark:hover:bg-card',
                    canReorder && 'sortable-item',
                    iconOnly
                      ? 'aspect-square items-center justify-center'
                      : compact
                        ? 'justify-between gap-2 overflow-hidden p-2.5'
                        : 'justify-between gap-3 overflow-hidden p-4',
                    highlighted === index &&
                      'border-primary bg-accent ring-2 ring-primary/25 dark:bg-accent',
                  )}
                >
                  {iconOnly ? (
                    <>
                      <TooltipHint
                        enabled
                        describeTrigger
                        side="top"
                        sideOffset={8}
                        className="max-w-[min(16rem,calc(100vw-1.5rem))] flex-col items-start gap-0.5 rounded-xl px-3 py-2 text-left"
                        content={
                          <>
                            <span className="flex w-full min-w-0 items-center gap-1.5">
                              <span className="truncate text-xs leading-snug font-semibold">
                                {bookmark.title}
                              </span>
                              {inCommon ? (
                                <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-current/25 px-1 py-0.5 text-[10px] leading-none font-medium opacity-90">
                                  <Star aria-hidden="true" className="size-2.5 fill-current" />
                                  常用
                                </span>
                              ) : null}
                              {isPrivate ? (
                                <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-current/25 px-1 py-0.5 text-[10px] leading-none font-medium opacity-90">
                                  <LockKeyhole aria-hidden="true" className="size-2.5" />
                                  {privateLabel}
                                </span>
                              ) : null}
                            </span>
                            <span className="line-clamp-2 w-full text-[11px] leading-snug font-normal opacity-80">
                              {secondaryText}
                            </span>
                            {metaSummary.length > 0 ? (
                              <span className="mt-0.5 line-clamp-1 w-full text-[10px] leading-snug font-normal opacity-70">
                                {metaSummary.join(' · ')}
                              </span>
                            ) : null}
                          </>
                        }
                      >
                        <a
                          href={bookmark.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={linkAriaLabel}
                          className="flex size-full items-center justify-center rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        >
                          <span
                            aria-hidden="true"
                            className="bookmark-card-icon grid size-10 place-items-center"
                          >
                            <ImageWithFallback
                              src={bookmarkIconSrc(bookmark)}
                              loading={eagerIcons && index < 12 ? 'eager' : 'lazy'}
                              width={32}
                              height={32}
                              className="size-8 rounded-lg object-contain"
                              fallback={
                                <span className="text-lg font-semibold text-primary">
                                  {firstGlyph(bookmark.title)}
                                </span>
                              }
                            />
                          </span>
                        </a>
                      </TooltipHint>
                      {inCommon ? (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute bottom-1.5 left-1.5 grid size-4.5 place-items-center rounded-md border border-primary/25 bg-accent text-primary"
                        >
                          <Star className="size-2.5 fill-current" />
                        </span>
                      ) : null}
                      {isPrivate ? (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute right-1.5 bottom-1.5 grid size-4.5 place-items-center rounded-md border border-primary/25 bg-accent text-primary"
                        >
                          <LockKeyhole className="size-2.5" />
                        </span>
                      ) : null}
                      {actions.authed ? (
                        <BookmarkCardMenu
                          bookmark={bookmark}
                          disabled={actions.pendingIds.has(bookmark.id)}
                          variant="icon"
                          inCommon={inCommon}
                          onPreloadEditor={actions.onPreloadEditor}
                          onEdit={actions.onEdit}
                          onToggleCommon={
                            canToggleCommon
                              ? (target) => actions.onToggleCommon?.(target, commonCopy)
                              : undefined
                          }
                          onToggleVisibility={actions.onToggleVisibility}
                          onDelete={actions.onDelete}
                        />
                      ) : null}
                    </>
                  ) : compact ? (
                    <div className="relative min-w-0">
                      <a
                        href={bookmark.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={
                          isPrivate
                            ? `打开 ${bookmark.title}（${privateLabel}）`
                            : `打开 ${bookmark.title}`
                        }
                        className="flex flex-col items-center gap-1.5 rounded-xl px-1 py-0.5 text-center outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
                      >
                        <span
                          aria-hidden="true"
                          className="bookmark-card-icon grid size-9 shrink-0 place-items-center rounded-xl border border-border bg-secondary/80 group-hover:border-primary/25 dark:bg-background/60"
                        >
                          <ImageWithFallback
                            src={bookmarkIconSrc(bookmark)}
                            loading={eagerIcons && index < 12 ? 'eager' : 'lazy'}
                            width={24}
                            height={24}
                            className="size-6 rounded-md object-contain"
                            fallback={
                              <span className="text-sm font-semibold text-primary">
                                {firstGlyph(bookmark.title)}
                              </span>
                            }
                          />
                        </span>
                        <span
                          className="w-full truncate text-xs leading-4 font-medium text-foreground transition-colors group-hover:text-primary"
                          title={bookmark.title}
                        >
                          {bookmark.title}
                        </span>
                      </a>
                      {isPrivate ? (
                        <span
                          aria-hidden="true"
                          title={
                            bookmark.visibility === 'private'
                              ? '私有书签，仅管理员可见'
                              : '受上级私有分类限制，仅管理员可见'
                          }
                          className="pointer-events-none absolute top-0.5 right-0.5 grid size-4 place-items-center rounded-md border border-primary/25 bg-accent text-primary"
                        >
                          <LockKeyhole className="size-2.5" />
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    <>
                      <div className="flex min-w-0 items-start gap-1.5">
                        <a
                          href={bookmark.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={linkAriaLabel}
                          className="flex min-w-0 flex-1 items-start gap-3 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
                        >
                          <span className="bookmark-card-icon grid size-11 shrink-0 place-items-center rounded-xl border border-border bg-secondary/80 group-hover:border-primary/25 dark:bg-background/60">
                            <ImageWithFallback
                              src={bookmarkIconSrc(bookmark)}
                              loading={eagerIcons && index < 8 ? 'eager' : 'lazy'}
                              width={24}
                              height={24}
                              className="size-6 rounded-md object-contain"
                              fallback={
                                <span className="text-base font-semibold text-primary">
                                  {firstGlyph(bookmark.title)}
                                </span>
                              }
                            />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className="truncate text-[15px] leading-5 font-semibold text-foreground transition-colors group-hover:text-primary"
                                title={bookmark.title}
                              >
                                {bookmark.title}
                              </span>
                              {inCommon ? (
                                <span
                                  aria-hidden="true"
                                  title="已加入常用"
                                  className="inline-flex shrink-0 items-center text-primary"
                                >
                                  <Star className="size-3.5 fill-current" />
                                </span>
                              ) : null}
                            </span>
                            <span
                              className="mt-1 block truncate text-xs leading-4 text-muted-foreground"
                              title={bookmark.description ?? bookmark.url}
                            >
                              {secondaryText}
                            </span>
                          </span>
                        </a>
                        {actions.authed && !sortingActive ? (
                          <BookmarkCardMenu
                            bookmark={bookmark}
                            disabled={actions.pendingIds.has(bookmark.id)}
                            variant="card"
                            inCommon={inCommon}
                            onPreloadEditor={actions.onPreloadEditor}
                            onEdit={actions.onEdit}
                            onToggleCommon={
                              canToggleCommon
                                ? (target) => actions.onToggleCommon?.(target, commonCopy)
                                : undefined
                            }
                            onToggleVisibility={actions.onToggleVisibility}
                            onDelete={actions.onDelete}
                          />
                        ) : null}
                      </div>

                      {hasMetaRow ? (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {isPrivate ? (
                            <span
                              title={
                                bookmark.visibility === 'private'
                                  ? '私有书签，仅管理员可见'
                                  : '受上级私有分类限制，仅管理员可见'
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-accent px-1.5 py-0.5 text-[11px] font-medium text-primary"
                            >
                              <LockKeyhole aria-hidden="true" className="size-3 shrink-0" />
                              {privateLabel}
                            </span>
                          ) : null}
                          {categoryBadgeLabel ? (
                            showCategoryBadge &&
                            bookmark.categorySlug &&
                            actions.onSelectCategory ? (
                              <button
                                type="button"
                                onClick={() => actions.onSelectCategory?.(bookmark.categorySlug!)}
                                title={`查看分类：${categoryBadgeLabel}`}
                                className="inline-flex max-w-48 cursor-pointer items-center gap-1 rounded-md border border-border bg-secondary/80 px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/35 hover:text-foreground"
                              >
                                <Folder aria-hidden="true" className="size-3 shrink-0" />
                                <span className="truncate">{categoryBadgeLabel}</span>
                              </button>
                            ) : (
                              <span
                                title={categoryBadgeLabel}
                                className="inline-flex max-w-48 items-center gap-1 rounded-md bg-secondary/75 px-1.5 py-0.5 text-[11px] text-muted-foreground"
                              >
                                <Folder aria-hidden="true" className="size-3 shrink-0" />
                                <span className="truncate">{categoryBadgeLabel}</span>
                              </span>
                            )
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  )}

                  {sortingActive ? (
                    <div
                      className={cn(
                        'flex shrink-0 items-center gap-1 border-t border-border/70 pt-2',
                        compact ? 'justify-center' : 'justify-end',
                      )}
                    >
                      {handleProps ? (
                        <FrontButton
                          {...handleProps}
                          title="拖拽或按空格调整顺序"
                          className="drag-handle min-h-11 min-w-11 rounded-lg px-0 sm:hover-capable:min-h-8 sm:hover-capable:w-8 sm:hover-capable:min-w-8"
                        >
                          <GripVertical aria-hidden="true" className="size-3.5" />
                        </FrontButton>
                      ) : null}
                      <FrontButton
                        ref={sortable.registerMoveButton(bookmark.id, -1)}
                        className="min-h-11 min-w-11 rounded-lg px-0 sm:hover-capable:min-h-8 sm:hover-capable:w-8 sm:hover-capable:min-w-8"
                        aria-label={`前移：${bookmark.title}`}
                        title="前移一位"
                        disabled={index === 0 || reorder.saving}
                        onClick={() => sortable.moveBy(bookmark.id, -1)}
                      >
                        <ChevronLeft aria-hidden="true" className="size-3.5" />
                      </FrontButton>
                      <FrontButton
                        ref={sortable.registerMoveButton(bookmark.id, 1)}
                        className="min-h-11 min-w-11 rounded-lg px-0 sm:hover-capable:min-h-8 sm:hover-capable:w-8 sm:hover-capable:min-w-8"
                        aria-label={`后移：${bookmark.title}`}
                        title="后移一位"
                        disabled={index === sortable.orderedItems.length - 1 || reorder.saving}
                        onClick={() => sortable.moveBy(bookmark.id, 1)}
                      >
                        <ChevronRight aria-hidden="true" className="size-3.5" />
                      </FrontButton>
                    </div>
                  ) : null}
                  {sortingActive ? (
                    <p
                      aria-hidden="true"
                      className={cn(
                        'text-[11px] text-primary',
                        compact && 'text-center',
                        isGrabbed ? 'block font-medium' : 'hidden group-focus-within:block',
                      )}
                    >
                      {isGrabbed ? '方向键移动 · 空格放置 · Esc 取消' : '空格调整顺序'}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ListTag>
        </TooltipProvider>
      ) : (
        <div className="flex flex-wrap items-center gap-3 py-3">
          <p className="text-sm text-muted-foreground">{emptyMessage}</p>
          {emptyAction ? (
            <FrontButton
              tone="subtle"
              onPointerEnter={emptyAction.onPreload}
              onFocus={emptyAction.onPreload}
              onClick={emptyAction.onClick}
              className="min-h-9 gap-1.5 rounded-lg px-3 text-xs text-primary pointer-coarse:min-h-11"
            >
              <Plus aria-hidden="true" className="size-3.5" />
              <span>{emptyAction.label}</span>
            </FrontButton>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function BookmarkSection({
  root,
  selectedSlug,
  items,
  actions,
  categoryActions,
  searching = false,
  reorderable = false,
  highlighted,
  activeQuery,
  onRemoveQuery,
  onRemoveCategory,
  onClear,
}: {
  root?: CategoryNode;
  selectedSlug?: string;
  items: Bookmark[];
  actions: BookmarkActions;
  categoryActions?: CategoryManageActions;
  searching?: boolean;
  reorderable?: boolean;
  highlighted?: number;
  activeQuery?: string;
  onRemoveQuery?: () => void;
  onRemoveCategory?: () => void;
  onClear: () => void;
}) {
  const [sortMode, setSortMode] = useState(false);
  const canReorder = reorderable && actions.authed && items.length > 1;
  const title = searching
    ? '站内搜索结果'
    : (root?.name ?? (selectedSlug === 'uncategorized' ? '未分类' : '全部书签'));
  const Icon = root ? categoryIcon(root.icon) : Inbox;
  const hasCategoryFilter = Boolean(root || selectedSlug === 'uncategorized');
  const showActiveChips =
    searching && Boolean((hasCategoryFilter && onRemoveCategory) || (activeQuery && onRemoveQuery));

  return (
    <section
      id={categorySectionId(
        root?.slug ?? (selectedSlug === 'uncategorized' ? selectedSlug : undefined),
      )}
      aria-label={searching ? '站内搜索结果' : title}
      className="glass-panel rounded-3xl border p-4 sm:p-6"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Icon aria-hidden="true" className="size-5 shrink-0 text-primary" />
          <h2
            tabIndex={-1}
            className="min-w-0 text-lg font-semibold tracking-tight wrap-break-word sm:text-xl"
          >
            {title}
          </h2>
          {root?.effectiveVisibility === 'private' ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/25 bg-accent px-2 py-0.5 text-xs font-medium text-primary">
              <LockKeyhole aria-hidden="true" className="size-3" />
              私有
            </span>
          ) : null}
          <span className="shrink-0 rounded-md bg-secondary/80 px-2 py-0.5 text-xs text-muted-foreground tabular-nums">
            {items.length} 项
          </span>
        </div>
        <div className="flex items-center gap-2.5">
          {searching ? (
            <FrontButton tone="subtle" className="min-h-9 px-3 text-xs" onClick={onClear}>
              清除搜索
            </FrontButton>
          ) : null}
          {!searching &&
          actions.authed &&
          actions.onCreate &&
          (root || selectedSlug === 'uncategorized') ? (
            <CategoryAddButton
              label={root ? `添加书签到「${root.name}」` : '添加书签到未分类'}
              onPreload={actions.onPreloadEditor}
              onClick={() => actions.onCreate?.(root ? root.id : null)}
            />
          ) : null}
          {!searching && root && actions.authed && categoryActions ? (
            <CategoryCardMenu
              category={root}
              ariaLabel={`管理分类：${root.name}`}
              disabled={categoryActions.busy}
              onEdit={categoryActions.onEdit}
              onToggleVisibility={categoryActions.onToggleVisibility}
              onDelete={categoryActions.onDelete}
            />
          ) : null}
          {canReorder ? (
            <SortModeToggle active={sortMode} onToggle={() => setSortMode((prev) => !prev)} />
          ) : null}
        </div>
      </div>

      {showActiveChips ? (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {hasCategoryFilter && onRemoveCategory ? (
            <FrontButton
              tone="subtle"
              className="min-h-8 gap-1.5 rounded-lg px-2.5 text-xs"
              onClick={onRemoveCategory}
            >
              <span>分类：{root?.name ?? '未分类'}</span>
              <X aria-hidden="true" className="size-3" />
            </FrontButton>
          ) : null}
          {activeQuery && onRemoveQuery ? (
            <FrontButton
              tone="subtle"
              className="min-h-8 gap-1.5 rounded-lg px-2.5 text-xs"
              onClick={onRemoveQuery}
            >
              <span>关键词：{activeQuery}</span>
              <X aria-hidden="true" className="size-3" />
            </FrontButton>
          ) : null}
        </div>
      ) : null}

      <FeedContent
        items={items}
        scopeKey={
          searching
            ? `search:${activeQuery ?? ''}`
            : root
              ? `cat:${root.id}`
              : `cat:${selectedSlug ?? 'all'}`
        }
        categoryId={selectedSlug === 'uncategorized' ? null : (root?.id ?? null)}
        actions={actions}
        highlighted={highlighted}
        showCategoryBadge={searching || selectedSlug === 'uncategorized'}
        reorderable={reorderable}
        sortMode={sortMode && canReorder}
        emptyMessage={
          searching ? '没有找到匹配的书签' : root ? '这个分类还没有网站。' : '这里还没有网站'
        }
        emptyAction={
          !searching &&
          actions.authed &&
          actions.onCreate &&
          (root || selectedSlug === 'uncategorized')
            ? {
                label: root ? `添加到「${root.name}」` : '添加到未分类',
                onPreload: actions.onPreloadEditor,
                onClick: () => actions.onCreate?.(root ? root.id : null),
              }
            : undefined
        }
      />
    </section>
  );
}
