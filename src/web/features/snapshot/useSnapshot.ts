import type { Bookmark, Category, PublicSettings, SnapshotPayload } from '@shared/api/types';

import { useAtomValue, useSetAtom } from 'jotai';
import { useCallback, useEffect, useRef } from 'react';

import {
  abortSnapshotAtom,
  applySnapshotBookmarksOrderAtom,
  applySnapshotCategoriesOrderAtom,
  loadSnapshotAtom,
  snapshotDataAtom,
  snapshotErrorAtom,
  snapshotLoadingAtom,
  snapshotOfflineAtom,
  snapshotRefreshingAtom,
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
  applyCategoriesOrder: (parentId: number | null, orderedIds: number[]) => void;
};

/**
 * 整站快照 Network-First Hook：
 * - 挂载、窗口聚焦、页面恢复可见、网络重连及调用 `refresh()` 时均直连服务端拉取最新快照；
 * - 断网时自动回退本地 IndexedDB 并返回 `offline: true` 供 UI 展示轻提示。
 */
export function useSnapshot(options: UseSnapshotOptions = {}): SnapshotState {
  const { authed = false, allowPrivateFallback = false, onUnauthorized } = options;
  const data = useAtomValue(snapshotDataAtom);
  const loading = useAtomValue(snapshotLoadingAtom);
  const refreshing = useAtomValue(snapshotRefreshingAtom);
  const offline = useAtomValue(snapshotOfflineAtom);
  const error = useAtomValue(snapshotErrorAtom);
  const loadSnapshot = useSetAtom(loadSnapshotAtom);
  const abortSnapshot = useSetAtom(abortSnapshotAtom);
  const applyOrder = useSetAtom(applySnapshotBookmarksOrderAtom);
  const applyCategoryOrder = useSetAtom(applySnapshotCategoriesOrderAtom);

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
  }, [loadSnapshot, abortSnapshot]);

  const refresh = useCallback(() => {
    void loadSnapshot({
      force: true,
      authed: authedRef.current,
      allowPrivateFallback: allowPrivateFallbackRef.current,
      onUnauthorized: () => onUnauthorizedRef.current?.(),
    });
  }, [loadSnapshot]);

  const applyBookmarksOrder = useCallback(
    (categoryId: number | null, orderedIds: number[]) => {
      applyOrder({ categoryId, orderedIds });
    },
    [applyOrder],
  );

  const applyCategoriesOrder = useCallback(
    (parentId: number | null, orderedIds: number[]) => {
      applyCategoryOrder({ parentId, orderedIds });
    },
    [applyCategoryOrder],
  );

  return {
    data,
    categories: data?.categories ?? [],
    bookmarks: data?.bookmarks ?? [],
    settings: data?.settings ?? null,
    loading,
    refreshing,
    offline,
    error,
    refresh,
    applyBookmarksOrder,
    applyCategoriesOrder,
  };
}
