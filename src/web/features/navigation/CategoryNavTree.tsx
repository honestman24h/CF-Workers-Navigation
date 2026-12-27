import type { CategoryNode } from '@/features/categories/tree';

import type { CategoryManageActions } from './CategoryGroups';

import {
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FolderPlus,
  GripVertical,
  Inbox,
  LockKeyhole,
  Star,
} from 'lucide-react';
import { memo, useEffect, useState } from 'react';

import { TooltipHint } from '@/components/ui/tooltip';
import { categoryIcon } from '@/features/categories/icons';
import { useSortableList } from '@/lib/sortable';
import { cn } from '@/lib/utils';
import { COMMON_SLUG, UNCATEGORIZED_SLUG } from '@shared/api/types';

import { CategoryCardMenu } from './CategoryCardMenu';
import { FrontButton } from './controls';

export type CommonNavState = {
  visible: boolean;
  count: number;
  active: boolean;
};

const DEFAULT_COMMON_NAV: CommonNavState = {
  visible: false,
  count: 0,
  active: false,
};

/**
 * 桌面侧栏（支持展开态两级树与折叠态紧凑图标栏）与移动端左侧抽屉共用的分类导航。
 * 计数使用真实 DOM 节点紧邻按钮呈现（非 CSS content 伪元素，符合 WCAG F87），
 * 同时保持按钮自身文本稳定为分类名称，点击整行热区无死角。
 */
export const CategoryNavTree = memo(function CategoryNavTree({
  roots,
  totals,
  commonNav = DEFAULT_COMMON_NAV,
  uncategorizedActive = false,
  activeRoot,
  defaultLandingSlug,
  selectedCategory,
  onSelectCategory,
  collapsed = false,
  label = '分类导航',
  authed = false,
  categoryActions,
}: {
  roots: CategoryNode[];
  totals: Map<number, number>;
  commonNav?: CommonNavState;
  uncategorizedActive?: boolean;
  activeRoot?: string;
  defaultLandingSlug?: string;
  selectedCategory?: string;
  onSelectCategory: (slug?: string) => void;
  collapsed?: boolean;
  label?: string;
  authed?: boolean;
  categoryActions?: CategoryManageActions;
}) {
  const { visible: showCommon, count: commonCount, active: commonActive } = commonNav;
  const activeRootNode = roots.find((item) => item.slug === activeRoot);
  const [sortMode, setSortMode] = useState(false);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<number>>(() =>
    activeRootNode && activeRootNode.children.length > 0 ? new Set([activeRootNode.id]) : new Set(),
  );
  const canSortAny =
    Boolean(authed && categoryActions?.onReorder) &&
    (roots.length > 1 || roots.some((root) => root.children.length > 1));
  const sortingActive = Boolean(sortMode && canSortAny);
  const rootSortingEnabled = sortingActive && roots.length > 1 && !categoryActions?.busy;

  const rootSortable = useSortableList({
    items: roots,
    enabled: rootSortingEnabled,
    layout: 'vertical',
    getLabel: (item) => item.name,
    onCommitOrder: (nextIds) => {
      categoryActions?.onReorder?.(
        null,
        nextIds,
        roots.map((item) => item.id),
      );
    },
  });

  function toggleSortMode() {
    setSortMode((prev) => {
      const next = !prev;
      if (next) {
        setExpandedIds((curr) => {
          const updated = new Set(curr);
          for (const root of roots) {
            if (root.children.length > 1) updated.add(root.id);
          }
          return updated;
        });
      }
      return next;
    });
  }

  // 切换到带子分类的一级或二级时，自动展开对应父级，便于定位。
  useEffect(() => {
    if (!activeRootNode || activeRootNode.children.length === 0) return;
    setExpandedIds((prev) => {
      if (prev.has(activeRootNode.id)) return prev;
      const next = new Set(prev);
      next.add(activeRootNode.id);
      return next;
    });
  }, [activeRootNode]);

  function selectCommon() {
    onSelectCategory(defaultLandingSlug === COMMON_SLUG ? undefined : COMMON_SLUG);
  }

  function selectRoot(slug: string) {
    onSelectCategory(slug === defaultLandingSlug ? undefined : slug);
  }

  function toggleRoot(id: number) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  if (collapsed) {
    return (
      <nav
        aria-label={label}
        data-collapsed="true"
        className="scrollbar-rail flex flex-1 scroll-edge-fade flex-col items-center gap-1.5 overflow-x-hidden overflow-y-auto overscroll-contain py-1"
      >
        {showCommon ? (
          <TooltipHint
            content={
              <span className="flex items-center gap-1.5">
                <span>常用</span>
                {commonCount > 0 ? (
                  <span className="tabular-nums opacity-75">{commonCount}</span>
                ) : null}
              </span>
            }
          >
            <FrontButton
              aria-label="常用"
              aria-current={commonActive ? 'location' : undefined}
              onClick={selectCommon}
              className={cn(
                'relative size-11 rounded-xl p-0',
                commonActive
                  ? 'bg-accent font-semibold text-primary hover:bg-accent'
                  : 'text-muted-foreground hover:bg-secondary/80 hover:text-foreground',
              )}
            >
              <Star aria-hidden="true" className="size-4 shrink-0" />
            </FrontButton>
          </TooltipHint>
        ) : null}

        {roots.map((root) => {
          const Icon = categoryIcon(root.icon);
          const isActive = activeRoot === root.slug;
          const count = totals.get(root.id) ?? root.bookmarkCount ?? 0;
          const isPrivate = root.effectiveVisibility === 'private';
          const tooltipContent = (
            <span className="flex items-center gap-1.5">
              <span>{root.name}</span>
              {isPrivate ? <LockKeyhole aria-hidden="true" className="size-3 opacity-80" /> : null}
              {count > 0 ? <span className="tabular-nums opacity-75">{count}</span> : null}
            </span>
          );

          return (
            <TooltipHint key={root.id} content={tooltipContent}>
              <FrontButton
                aria-label={isPrivate ? `${root.name}（私有分类）` : root.name}
                aria-current={isActive ? 'location' : undefined}
                onClick={() => selectRoot(root.slug)}
                className={cn(
                  'relative size-11 rounded-xl p-0',
                  isActive
                    ? 'bg-accent font-semibold text-primary hover:bg-accent'
                    : 'text-muted-foreground hover:bg-secondary/80 hover:text-foreground',
                )}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                {isPrivate ? (
                  <LockKeyhole
                    aria-hidden="true"
                    className="absolute right-1.5 bottom-1.5 size-2.5 text-primary"
                  />
                ) : null}
              </FrontButton>
            </TooltipHint>
          );
        })}

        <TooltipHint content="未分类">
          <FrontButton
            aria-label="未分类"
            aria-current={
              uncategorizedActive || selectedCategory === UNCATEGORIZED_SLUG
                ? 'location'
                : undefined
            }
            onClick={() => onSelectCategory(UNCATEGORIZED_SLUG)}
            className={cn(
              'size-11 rounded-xl p-0',
              uncategorizedActive || selectedCategory === UNCATEGORIZED_SLUG
                ? 'bg-accent font-semibold text-primary hover:bg-accent'
                : 'text-muted-foreground hover:bg-secondary/80 hover:text-foreground',
            )}
          >
            <Inbox aria-hidden="true" className="size-4 shrink-0" />
          </FrontButton>
        </TooltipHint>

        {authed && categoryActions ? (
          <TooltipHint content="新建一级分类">
            <FrontButton
              aria-label="新建一级分类"
              disabled={categoryActions.busy}
              onClick={() => categoryActions.onCreate(null)}
              className="mt-1 size-11 rounded-xl p-0 text-primary hover:bg-accent"
            >
              <FolderPlus aria-hidden="true" className="size-4 shrink-0" />
            </FrontButton>
          </TooltipHint>
        ) : null}
      </nav>
    );
  }

  return (
    <nav
      aria-label={label}
      className="scrollbar-safe flex-1 scroll-edge-fade overflow-y-auto overscroll-contain"
    >
      <div className="mb-2 flex items-center justify-between gap-1 px-2.5">
        <span className="text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">
          分类工作台
        </span>
        {authed && categoryActions ? (
          <div className="flex items-center gap-0.5">
            {canSortAny ? (
              <FrontButton
                tone={sortingActive ? 'primary' : 'quiet'}
                aria-label={sortingActive ? '完成分类排序' : '排序分类'}
                aria-pressed={sortingActive}
                title={sortingActive ? '完成分类排序' : '排序分类'}
                disabled={categoryActions.busy}
                onClick={toggleSortMode}
                className="size-7 min-h-7 min-w-7 rounded-lg p-0 pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9"
              >
                <ArrowUpDown aria-hidden="true" className="size-3.5" />
              </FrontButton>
            ) : null}
            <FrontButton
              tone="quiet"
              aria-label="新建一级分类"
              title="新建一级分类"
              disabled={categoryActions.busy}
              onClick={() => categoryActions.onCreate(null)}
              className="size-7 min-h-7 min-w-7 rounded-lg p-0 text-primary hover:bg-accent pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9"
            >
              <FolderPlus aria-hidden="true" className="size-3.5" />
            </FrontButton>
          </div>
        ) : null}
      </div>
      {canSortAny ? (
        <p role="status" className="sr-only">
          {rootSortable.announcement}
        </p>
      ) : null}
      {sortingActive ? (
        <p className="mb-2 rounded-lg bg-secondary/70 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          拖拽手柄或用上下按钮调整同层顺序，完成后点击排序按钮退出。
        </p>
      ) : null}
      {showCommon ? (
        <div className="relative mb-1 flex min-w-0 items-center">
          <FrontButton
            aria-current={commonActive ? 'location' : undefined}
            onClick={selectCommon}
            className={cn(
              'min-h-10 w-full justify-start gap-2.5 px-3 text-sm whitespace-nowrap',
              commonCount > 0 && 'pr-9',
              commonActive
                ? 'bg-accent font-semibold text-primary hover:bg-accent'
                : 'text-muted-foreground hover:bg-secondary/80 hover:text-foreground',
            )}
          >
            <Star aria-hidden="true" className="size-4 shrink-0" />
            <span className="truncate">常用</span>
          </FrontButton>
          {commonCount > 0 ? (
            <span
              aria-label={`${commonCount} 项`}
              className={cn(
                'pointer-events-none absolute right-2.5 rounded-md px-1 py-0.5 text-[0.6875rem] font-normal tabular-nums',
                commonActive ? 'text-primary/80' : 'text-muted-foreground',
              )}
            >
              {commonCount}
            </span>
          ) : null}
        </div>
      ) : null}
      <div
        ref={rootSortingEnabled ? rootSortable.setListRef : undefined}
        onFocus={rootSortingEnabled ? rootSortable.onListFocus : undefined}
        className="relative flex flex-col gap-1"
      >
        {(rootSortingEnabled ? rootSortable.orderedItems : roots).map((root, rootIndex) => {
          const Icon = categoryIcon(root.icon);
          const isActive = activeRoot === root.slug;
          const count = totals.get(root.id) ?? root.bookmarkCount ?? 0;
          const hasChildren = root.children.length > 0;
          const isExpanded = hasChildren && expandedIds.has(root.id);
          const isPrivate = root.effectiveVisibility === 'private';
          const rootItemProps = rootSortingEnabled ? rootSortable.getItemProps(root.id) : undefined;
          const rootHandleProps = rootSortingEnabled
            ? rootSortable.getHandleProps(root, rootIndex)
            : undefined;

          return (
            <div
              key={root.id}
              {...rootItemProps}
              className={cn('flex flex-col gap-0.5', rootSortingEnabled && 'sortable-item')}
            >
              <div className="group/cat flex min-w-0 items-center gap-0.5">
                {rootHandleProps ? (
                  <FrontButton
                    {...rootHandleProps}
                    aria-label={`拖拽排序分类：${root.name}`}
                    title="拖拽或按空格使用方向键排序"
                    className="drag-handle size-6 min-h-6 min-w-6 shrink-0 rounded-md p-0 text-muted-foreground"
                  >
                    <GripVertical aria-hidden="true" className="size-3.5" />
                  </FrontButton>
                ) : hasChildren ? (
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-label={`${isExpanded ? '收起' : '展开'} ${root.name}`}
                    onClick={() => toggleRoot(root.id)}
                    className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/45"
                  >
                    <ChevronRight
                      aria-hidden="true"
                      className={cn(
                        'size-3.5 transition-transform duration-150',
                        isExpanded && 'rotate-90',
                      )}
                    />
                  </button>
                ) : (
                  <span aria-hidden="true" className="w-2 shrink-0" />
                )}
                <div className="relative flex min-w-0 flex-1 items-center">
                  <FrontButton
                    aria-current={isActive ? 'location' : undefined}
                    onClick={() => selectRoot(root.slug)}
                    className={cn(
                      'min-h-10 min-w-0 flex-1 justify-start gap-2.5 px-2.5 text-sm whitespace-nowrap',
                      !sortingActive && count > 0 && 'pr-9',
                      isActive
                        ? 'bg-accent font-semibold text-primary hover:bg-accent'
                        : 'text-muted-foreground hover:bg-secondary/80 hover:text-foreground',
                    )}
                  >
                    <Icon aria-hidden="true" className="size-4 shrink-0" />
                    <span className="truncate">{root.name}</span>
                    {isPrivate ? (
                      <LockKeyhole aria-label="私有分类" className="size-3.5 shrink-0 opacity-75" />
                    ) : null}
                  </FrontButton>
                  {!sortingActive && count > 0 ? (
                    <span
                      aria-label={`${count} 项`}
                      className={cn(
                        'pointer-events-none absolute right-2.5 rounded-md px-1 py-0.5 text-[0.6875rem] font-normal tabular-nums',
                        isActive ? 'text-primary/80' : 'text-muted-foreground',
                      )}
                    >
                      {count}
                    </span>
                  ) : null}
                </div>
                {rootSortingEnabled ? (
                  <div className="flex shrink-0 items-center">
                    <FrontButton
                      ref={rootSortable.registerMoveButton(root.id, -1)}
                      tone="quiet"
                      aria-label={`上移分类：${root.name}`}
                      title="上移"
                      disabled={rootIndex === 0 || categoryActions?.busy}
                      onClick={() => rootSortable.moveBy(root.id, -1)}
                      className="size-6 min-h-6 min-w-6 rounded-md p-0"
                    >
                      <ChevronUp aria-hidden="true" className="size-3.5" />
                    </FrontButton>
                    <FrontButton
                      ref={rootSortable.registerMoveButton(root.id, 1)}
                      tone="quiet"
                      aria-label={`下移分类：${root.name}`}
                      title="下移"
                      disabled={
                        rootIndex === rootSortable.orderedItems.length - 1 || categoryActions?.busy
                      }
                      onClick={() => rootSortable.moveBy(root.id, 1)}
                      className="size-6 min-h-6 min-w-6 rounded-md p-0"
                    >
                      <ChevronDown aria-hidden="true" className="size-3.5" />
                    </FrontButton>
                  </div>
                ) : authed && categoryActions ? (
                  <CategoryCardMenu
                    category={root}
                    ariaLabel={`分类操作：${root.name}`}
                    disabled={categoryActions.busy}
                    onCreateChild={(parentId) => {
                      setExpandedIds((prev) => {
                        if (prev.has(parentId)) return prev;
                        const next = new Set(prev);
                        next.add(parentId);
                        return next;
                      });
                      categoryActions.onCreate(parentId);
                    }}
                    onEdit={categoryActions.onEdit}
                    onToggleVisibility={categoryActions.onToggleVisibility}
                    onDelete={categoryActions.onDelete}
                  />
                ) : null}
              </div>

              {isExpanded ? (
                <ChildCategoryList
                  parent={root}
                  selectedCategory={selectedCategory}
                  onSelectCategory={onSelectCategory}
                  authed={authed}
                  sortingActive={sortingActive}
                  categoryActions={categoryActions}
                />
              ) : null}
            </div>
          );
        })}

        <FrontButton
          onClick={() => onSelectCategory(UNCATEGORIZED_SLUG)}
          aria-current={
            uncategorizedActive || selectedCategory === UNCATEGORIZED_SLUG ? 'location' : undefined
          }
          className={cn(
            'min-h-10 w-full justify-start gap-2.5 px-3 text-sm whitespace-nowrap',
            uncategorizedActive || selectedCategory === UNCATEGORIZED_SLUG
              ? 'bg-accent font-semibold text-primary hover:bg-accent'
              : 'text-muted-foreground hover:bg-secondary/80 hover:text-foreground',
          )}
        >
          <Inbox aria-hidden="true" className="size-4 shrink-0" />
          未分类
        </FrontButton>
      </div>
    </nav>
  );
});

function ChildCategoryList({
  parent,
  selectedCategory,
  onSelectCategory,
  authed,
  sortingActive,
  categoryActions,
}: {
  parent: CategoryNode;
  selectedCategory?: string;
  onSelectCategory: (slug?: string) => void;
  authed: boolean;
  sortingActive: boolean;
  categoryActions?: CategoryManageActions;
}) {
  const enabled =
    sortingActive &&
    Boolean(authed && categoryActions?.onReorder) &&
    parent.children.length > 1 &&
    !categoryActions?.busy;

  const sortable = useSortableList({
    items: parent.children,
    enabled,
    layout: 'vertical',
    getLabel: (item) => item.name,
    onCommitOrder: (nextIds) => {
      categoryActions?.onReorder?.(
        parent.id,
        nextIds,
        parent.children.map((item) => item.id),
      );
    },
  });

  const children = enabled ? sortable.orderedItems : parent.children;

  return (
    <div
      ref={enabled ? sortable.setListRef : undefined}
      onFocus={enabled ? sortable.onListFocus : undefined}
      className="tree-branch-enter relative ml-5 flex flex-col gap-0.5 border-l border-border pl-2.5"
    >
      {enabled ? (
        <p role="status" className="sr-only">
          {sortable.announcement}
        </p>
      ) : null}
      {children.map((child, childIndex) => {
        const childActive = selectedCategory === child.slug;
        const childCount = child.bookmarkCount ?? 0;
        const childPrivate = child.effectiveVisibility === 'private';
        const itemProps = enabled ? sortable.getItemProps(child.id) : undefined;
        const handleProps = enabled ? sortable.getHandleProps(child, childIndex) : undefined;

        return (
          <div
            key={child.id}
            {...itemProps}
            className={cn(
              'group/cat flex min-w-0 items-center gap-0.5',
              enabled && 'sortable-item',
            )}
          >
            {handleProps ? (
              <FrontButton
                {...handleProps}
                aria-label={`拖拽排序分类：${child.name}`}
                title="拖拽或按空格使用方向键排序"
                className="drag-handle size-6 min-h-6 min-w-6 shrink-0 rounded-md p-0 text-muted-foreground"
              >
                <GripVertical aria-hidden="true" className="size-3" />
              </FrontButton>
            ) : null}
            <div className="relative flex min-w-0 flex-1 items-center">
              <FrontButton
                aria-current={childActive ? 'location' : undefined}
                onClick={() => onSelectCategory(child.slug)}
                className={cn(
                  'min-h-9 w-full justify-start gap-2 rounded-lg px-2.5 text-xs whitespace-nowrap',
                  !sortingActive && childCount > 0 && 'pr-8',
                  childActive
                    ? 'bg-accent font-semibold text-primary hover:bg-accent'
                    : 'text-muted-foreground hover:bg-secondary/80 hover:text-foreground',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-1.5 shrink-0 rounded-full',
                    childActive ? 'bg-primary' : 'bg-border-strong',
                  )}
                />
                <span className="truncate">{child.name}</span>
                {childPrivate ? (
                  <LockKeyhole aria-label="私有分类" className="size-3 shrink-0 opacity-75" />
                ) : null}
              </FrontButton>
              {!sortingActive && childCount > 0 ? (
                <span
                  aria-label={`${childCount} 项`}
                  className={cn(
                    'pointer-events-none absolute right-2.5 text-[0.6875rem] font-normal tabular-nums',
                    childActive ? 'text-primary/80' : 'text-muted-foreground',
                  )}
                >
                  {childCount}
                </span>
              ) : null}
            </div>
            {enabled ? (
              <div className="flex shrink-0 items-center">
                <FrontButton
                  ref={sortable.registerMoveButton(child.id, -1)}
                  tone="quiet"
                  aria-label={`上移分类：${child.name}`}
                  title="上移"
                  disabled={childIndex === 0 || categoryActions?.busy}
                  onClick={() => sortable.moveBy(child.id, -1)}
                  className="size-6 min-h-6 min-w-6 rounded-md p-0"
                >
                  <ChevronUp aria-hidden="true" className="size-3" />
                </FrontButton>
                <FrontButton
                  ref={sortable.registerMoveButton(child.id, 1)}
                  tone="quiet"
                  aria-label={`下移分类：${child.name}`}
                  title="下移"
                  disabled={childIndex === children.length - 1 || categoryActions?.busy}
                  onClick={() => sortable.moveBy(child.id, 1)}
                  className="size-6 min-h-6 min-w-6 rounded-md p-0"
                >
                  <ChevronDown aria-hidden="true" className="size-3" />
                </FrontButton>
              </div>
            ) : authed && categoryActions ? (
              <CategoryCardMenu
                category={child}
                ariaLabel={`分类操作：${child.name}`}
                disabled={categoryActions.busy}
                onEdit={categoryActions.onEdit}
                onToggleVisibility={categoryActions.onToggleVisibility}
                onDelete={categoryActions.onDelete}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
