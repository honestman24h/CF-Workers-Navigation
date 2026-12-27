import type { Bookmark } from '@shared/api/types';

import type { BookmarkSelectionControl } from './BookmarkSection';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { BOOKMARK_BATCH_MAX_IDS } from '@shared/api/types';

export type UseBookmarkSelectionOptions = {
  authed: boolean;
  viewScopeKey: string;
  searchQuery?: string;
  visibleBookmarks: readonly Bookmark[];
  onEnterSelectionMode?: () => void;
  onExitSelectionMode?: () => void;
  onOverLimit?: (selectedCount: number, maxLimit: number) => void;
};

/**
 * 书签多选状态机：
 * - 严格限定在当前页面作用域内，切换作用域自动退出并清空；
 * - 搜索词或可见集合变化时修剪已不可见的勾选并重置 Shift 连选锚点，防止幽灵复活；
 * - 支持 Shift 范围连选、全选/取消本组或本页、以及超过批量上限一次性提醒。
 */
export function useBookmarkSelection({
  authed,
  viewScopeKey,
  searchQuery,
  visibleBookmarks,
  onEnterSelectionMode,
  onExitSelectionMode,
  onOverLimit,
}: UseBookmarkSelectionOptions) {
  const [selectionMode, setSelectionMode] = useState(false);
  const [rawSelectedIds, setRawSelectedIds] = useState<ReadonlySet<number>>(() => new Set());
  const selectionAnchorRef = useRef<{ id: number | null; action: 'select' | 'deselect' }>({
    id: null,
    action: 'select',
  });
  const wasOverBatchLimitRef = useRef(false);
  const callbacksRef = useRef({ onEnterSelectionMode, onExitSelectionMode, onOverLimit });
  callbacksRef.current = { onEnterSelectionMode, onExitSelectionMode, onOverLimit };

  const visibleBookmarkIds = useMemo(
    () => visibleBookmarks.map((item) => item.id),
    [visibleBookmarks],
  );
  const visibleBookmarkIdSet = useMemo(() => new Set(visibleBookmarkIds), [visibleBookmarkIds]);

  const selectedIds = useMemo(() => {
    if (!selectionMode || rawSelectedIds.size === 0) return new Set<number>();
    const pruned = new Set<number>();
    for (const id of rawSelectedIds) {
      if (visibleBookmarkIdSet.has(id)) pruned.add(id);
    }
    return pruned;
  }, [selectionMode, rawSelectedIds, visibleBookmarkIdSet]);

  const selectedBookmarks = useMemo(() => {
    if (selectedIds.size === 0) return [];
    return visibleBookmarks.filter((item) => selectedIds.has(item.id));
  }, [visibleBookmarks, selectedIds]);

  // 切换一级分类/常用/未分类/进出搜索态时退出选择模式并清空全部选择态。
  useEffect(() => {
    setSelectionMode(false);
    setRawSelectedIds(new Set());
    selectionAnchorRef.current = { id: null, action: 'select' };
    callbacksRef.current.onExitSelectionMode?.();
  }, [viewScopeKey]);

  // 搜索词变化或当前可见书签集变化时，立即修剪离开可见集合的旧勾选并重置锚点，避免重新命中时幽灵复活。
  useEffect(() => {
    if (!selectionMode) return;
    setRawSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<number>();
      for (const id of prev) {
        if (visibleBookmarkIdSet.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    if (
      selectionAnchorRef.current.id !== null &&
      !visibleBookmarkIdSet.has(selectionAnchorRef.current.id)
    ) {
      selectionAnchorRef.current = { id: null, action: 'select' };
    }
  }, [selectionMode, visibleBookmarkIdSet]);

  // 站内搜索词变更时额外重置 Shift 连选锚点，避免跨搜索词误连选。
  useEffect(() => {
    selectionAnchorRef.current = { id: null, action: 'select' };
  }, [searchQuery]);

  const overBatchLimit = selectedIds.size > BOOKMARK_BATCH_MAX_IDS;
  useEffect(() => {
    if (overBatchLimit && !wasOverBatchLimitRef.current) {
      callbacksRef.current.onOverLimit?.(selectedIds.size, BOOKMARK_BATCH_MAX_IDS);
    }
    wasOverBatchLimitRef.current = overBatchLimit;
  }, [overBatchLimit, selectedIds.size]);

  const clearSelection = useCallback(() => {
    setRawSelectedIds(new Set());
    selectionAnchorRef.current = { id: null, action: 'select' };
  }, []);

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setRawSelectedIds(new Set());
    selectionAnchorRef.current = { id: null, action: 'select' };
    callbacksRef.current.onExitSelectionMode?.();
  }, []);

  const toggleSelectionMode = useCallback(() => {
    setSelectionMode((prev) => {
      if (prev) {
        setRawSelectedIds(new Set());
        selectionAnchorRef.current = { id: null, action: 'select' };
        callbacksRef.current.onExitSelectionMode?.();
        return false;
      }
      callbacksRef.current.onEnterSelectionMode?.();
      return true;
    });
  }, []);

  const toggleSelectItem = useCallback(
    (id: number, shiftKey: boolean) => {
      setRawSelectedIds((prev) => {
        const next = new Set<number>();
        for (const existing of prev) {
          if (visibleBookmarkIdSet.has(existing)) next.add(existing);
        }

        if (shiftKey && selectionAnchorRef.current.id !== null) {
          const anchorIdx = visibleBookmarkIds.indexOf(selectionAnchorRef.current.id);
          const targetIdx = visibleBookmarkIds.indexOf(id);
          if (anchorIdx !== -1 && targetIdx !== -1) {
            const start = Math.min(anchorIdx, targetIdx);
            const end = Math.max(anchorIdx, targetIdx);
            const rangeAction = selectionAnchorRef.current.action;
            for (let idx = start; idx <= end; idx += 1) {
              const rangeId = visibleBookmarkIds[idx]!;
              if (rangeAction === 'select') next.add(rangeId);
              else next.delete(rangeId);
            }
            selectionAnchorRef.current = { id, action: rangeAction };
            return next;
          }
        }

        if (next.has(id)) {
          next.delete(id);
          selectionAnchorRef.current = { id, action: 'deselect' };
        } else {
          next.add(id);
          selectionAnchorRef.current = { id, action: 'select' };
        }
        return next;
      });
    },
    [visibleBookmarkIds, visibleBookmarkIdSet],
  );

  const toggleSelectScope = useCallback(
    (ids: readonly number[]) => {
      if (ids.length === 0) return;
      setRawSelectedIds((prev) => {
        const next = new Set<number>();
        for (const existing of prev) {
          if (visibleBookmarkIdSet.has(existing)) next.add(existing);
        }
        const allSelected = ids.every((id) => next.has(id));
        if (allSelected) {
          for (const id of ids) next.delete(id);
        } else {
          for (const id of ids) next.add(id);
        }
        selectionAnchorRef.current = { id: null, action: 'select' };
        return next;
      });
    },
    [visibleBookmarkIdSet],
  );

  const selectionControl: BookmarkSelectionControl | undefined = useMemo(
    () =>
      authed
        ? {
            active: selectionMode,
            selectedIds,
            onToggleMode: toggleSelectionMode,
            onToggleItem: toggleSelectItem,
            onToggleScope: toggleSelectScope,
          }
        : undefined,
    [authed, selectionMode, selectedIds, toggleSelectionMode, toggleSelectItem, toggleSelectScope],
  );

  return {
    selectionMode,
    selectedIds,
    selectedBookmarks,
    overBatchLimit,
    selectionControl,
    clearSelection,
    exitSelectionMode,
    toggleSelectionMode,
  };
}
