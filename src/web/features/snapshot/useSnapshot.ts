import type { Bookmark, Category, PublicSettings, SnapshotPayload } from '@shared/api/types';

import { useSetAtom } from 'jotai';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api, ApiError } from '@/api/client';
import { updateSettingsCacheAtom } from '@/features/settings/store';
import { setVisibilityDefaultsCacheAtom } from '@/features/visibility/useVisibilityDefaults';

export type SnapshotState = {
  data: SnapshotPayload | null;
  categories: Category[];
  bookmarks: Bookmark[];
  settings: PublicSettings | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  refresh: () => void;
  applyBookmarksOrder: (categoryId: number | null, orderedIds: number[]) => void;
};

/**
 * 整站快照读取 Hook：一次请求加载当前身份可见的完整分类、书签与公开设置，
 * 同步更新设置与默认权限缓存，并支持原地乐观排序。
 */
export function useSnapshot(onUnauthorized?: () => void): SnapshotState {
  const [data, setData] = useState<SnapshotPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const hasLoadedRef = useRef(false);
  const onUnauthorizedRef = useRef(onUnauthorized);
  const updateSettingsCache = useSetAtom(updateSettingsCacheAtom);
  const setVisibilityDefaultsCache = useSetAtom(setVisibilityDefaultsCacheAtom);

  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    const controller = new AbortController();
    if (hasLoadedRef.current) setRefreshing(true);
    else setLoading(true);
    setError(null);

    api
      .getSnapshot(controller.signal)
      .then((payload) => {
        if (controller.signal.aborted) return;
        hasLoadedRef.current = true;
        setData(payload);
        updateSettingsCache(payload.settings);
        if (payload.authed && payload.visibilityDefaults) {
          setVisibilityDefaultsCache(payload.visibilityDefaults);
        }
      })
      .catch((caught: unknown) => {
        if (controller.signal.aborted) return;
        if (caught instanceof DOMException && caught.name === 'AbortError') return;
        if (caught instanceof ApiError && caught.status === 401) {
          onUnauthorizedRef.current?.();
          return;
        }
        setError(caught instanceof Error ? caught.message : '加载数据失败');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      });

    return () => controller.abort();
  }, [tick, updateSettingsCache, setVisibilityDefaultsCache]);

  const refresh = useCallback(() => {
    setTick((value) => value + 1);
  }, []);

  const applyBookmarksOrder = useCallback((categoryId: number | null, orderedIds: number[]) => {
    setData((current) => {
      if (!current) return current;
      const orderRank = new Map(orderedIds.map((id, index) => [id, index]));
      const nextBookmarks = current.bookmarks.map((item) => {
        if (item.categoryId !== categoryId) return item;
        const rank = orderRank.get(item.id);
        return rank === undefined ? item : { ...item, sortOrder: rank };
      });
      nextBookmarks.sort((a, b) => {
        const aNull = a.categoryId === null ? 1 : 0;
        const bNull = b.categoryId === null ? 1 : 0;
        if (aNull !== bNull) return aNull - bNull;
        if (a.categoryId !== b.categoryId) return (a.categoryId ?? 0) - (b.categoryId ?? 0);
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return a.id - b.id;
      });
      return { ...current, bookmarks: nextBookmarks };
    });
  }, []);

  return {
    data,
    categories: data?.categories ?? [],
    bookmarks: data?.bookmarks ?? [],
    settings: data?.settings ?? null,
    loading,
    refreshing,
    error,
    refresh,
    applyBookmarksOrder,
  };
}
