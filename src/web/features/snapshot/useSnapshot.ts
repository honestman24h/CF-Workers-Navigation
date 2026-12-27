import type { Bookmark, Category, PublicSettings, SnapshotPayload } from '@shared/api/types';
import type { ViewDensity } from '@shared/theme';

import { useCallback, useEffect, useRef } from 'react';

import {
  abortSnapshot,
  applySnapshotBookmarksOrder,
  applySnapshotCategoriesOrder,
  applySnapshotCategoryViewMode,
  applySnapshotCommonViewMode,
  applySnapshotPinnedBookmarksOrder,
  applySnapshotUncategorizedViewMode,
  loadSnapshot,
  useSnapshotStoreState,
} from './store';

export type UseSnapshotOptions = {
  authed?: boolean;
  allowPrivateFallback?: boolean;
  onUnauthorized?: () => void;
};

export type SnapshotState = {
  data: SnapshotPayload | null;
  categories: Category[];
  bookmarks: Bookmark[];
  settings: PublicSettings | null;
  loading: boolean;
  refreshing: boolean;
  offline: boolean;
  error: string | null;
  refresh: () => void;
  applyBookmarksOrder: (categoryId: number | null, orderedIds: number[]) => void;
  applyPinnedBookmarksOrder: (orderedIds: number[]) => void;
  applyCategoriesOrder: (parentId: number | null, orderedIds: number[]) => void;
  applyCategoryViewMode: (categoryId: number, viewMode: ViewDensity) => void;
  applyCommonViewMode: (viewMode: ViewDensity) => void;
  applyUncategorizedViewMode: (viewMode: ViewDensity) => void;
};

/**
 * 整站快照 Network-First Hook：
 * - 挂载、窗口聚焦、页面恢复可见、网络重连及调用 `refresh()` 时均直连服务端拉取最新快照；
 * - 断网时自动回退本地 IndexedDB 并返回 `offline: true` 供 UI 展示轻提示。
 */
export function useSnapshot(options: UseSnapshotOptions = {}): SnapshotState {
  const { authed = false, allowPrivateFallback = false, onUnauthorized } = options;
  const store = useSnapshotStoreState();

  const onUnauthorizedRef = useRef(onUnauthorized);
  const authedRef = useRef(authed);
  const allowPrivateFallbackRef = useRef(allowPrivateFallback);

  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    authedRef.current = authed;
    allowPrivateFallbackRef.current = allowPrivateFallback;
  }, [authed, allowPrivateFallback]);

  useEffect(() => {
    const request = (force: boolean) => {
      void loadSnapshot({
        force,
        authed: authedRef.current,
        allowPrivateFallback: allowPrivateFallbackRef.current,
        onUnauthorized: () => onUnauthorizedRef.current?.(),
      });
    };

    request(true);

    const onFocus = () => request(false);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') request(false);
    };
    const onOnline = () => request(true);

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      abortSnapshot();
    };
  }, []);

  const refresh = useCallback(() => {
    void loadSnapshot({
      force: true,
      authed: authedRef.current,
      allowPrivateFallback: allowPrivateFallbackRef.current,
      onUnauthorized: () => onUnauthorizedRef.current?.(),
    });
  }, []);

  const applyBookmarksOrder = useCallback((categoryId: number | null, orderedIds: number[]) => {
    applySnapshotBookmarksOrder(categoryId, orderedIds);
  }, []);

  const applyPinnedBookmarksOrder = useCallback((orderedIds: number[]) => {
    applySnapshotPinnedBookmarksOrder(orderedIds);
  }, []);

  const applyCategoriesOrder = useCallback((parentId: number | null, orderedIds: number[]) => {
    applySnapshotCategoriesOrder(parentId, orderedIds);
  }, []);

  const applyCategoryViewMode = useCallback((categoryId: number, viewMode: ViewDensity) => {
    applySnapshotCategoryViewMode(categoryId, viewMode);
  }, []);

  const applyCommonViewMode = useCallback((viewMode: ViewDensity) => {
    applySnapshotCommonViewMode(viewMode);
  }, []);

  const applyUncategorizedViewMode = useCallback((viewMode: ViewDensity) => {
    applySnapshotUncategorizedViewMode(viewMode);
  }, []);

  return {
    data: store.data,
    categories: store.data?.categories ?? [],
    bookmarks: store.data?.bookmarks ?? [],
    settings: store.data?.settings ?? null,
    loading: store.loading,
    refreshing: store.refreshing,
    offline: store.offline,
    error: store.error,
    refresh,
    applyBookmarksOrder,
    applyPinnedBookmarksOrder,
    applyCategoriesOrder,
    applyCategoryViewMode,
    applyCommonViewMode,
    applyUncategorizedViewMode,
  };
}
