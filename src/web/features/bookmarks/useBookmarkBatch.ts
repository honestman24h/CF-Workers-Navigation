import type {
  BookmarkBatchDeleteResponse,
  BookmarkBatchMoveResponse,
  BookmarkBatchPinResponse,
  BookmarkBatchRequest,
  BookmarkBatchResponse,
  BookmarkBatchUnpinResponse,
  BookmarkBatchVisibilityResponse,
  Visibility,
} from '@shared/api/types';

import { useCallback, useEffect, useRef, useState } from 'react';

import { api, ApiError } from '@/api/client';
import { BOOKMARK_BATCH_MAX_IDS } from '@shared/api/types';

export type BookmarkBatchOptions = {
  onContentChange: () => void;
  onError: (message: string) => void;
  onUnauthorized?: () => void;
};

function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError';
}

function isUnauthorizedError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/**
 * 书签批量操作协调 Hook（零 UI 外观依赖）：
 * - 防重复提交（同步 Ref 锁 + busy 状态）；
 * - 统一处理 401 登出、AbortError 静默忽略与组件卸载保护；
 * - 成功后强制刷新整站快照并返回后端统计结果。
 */
export function useBookmarkBatch(options: BookmarkBatchOptions) {
  const [busy, setBusy] = useState(false);
  const optionsRef = useRef(options);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);

  useEffect(() => {
    optionsRef.current = options;
  }, [options]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const execute = useCallback(
    async <T extends BookmarkBatchRequest>(
      payload: T,
      fallbackError: string,
    ): Promise<BookmarkBatchResponse<T> | null> => {
      if (busyRef.current) return null;
      const uniqueIds = [...new Set(payload.ids)];
      if (uniqueIds.length === 0) return null;
      if (uniqueIds.length > BOOKMARK_BATCH_MAX_IDS) {
        if (mountedRef.current) {
          optionsRef.current.onError(
            `单次最多批量操作 ${BOOKMARK_BATCH_MAX_IDS} 项，请减少选择后重试`,
          );
        }
        return null;
      }

      busyRef.current = true;
      if (mountedRef.current) setBusy(true);
      try {
        const result = await api.batchBookmarks({ ...payload, ids: uniqueIds } as T);
        if (!mountedRef.current) return null;
        optionsRef.current.onContentChange();
        return result;
      } catch (error: unknown) {
        if (isAbortError(error)) return null;
        if (isUnauthorizedError(error)) {
          optionsRef.current.onUnauthorized?.();
          return null;
        }
        if (mountedRef.current) {
          optionsRef.current.onError(error instanceof Error ? error.message : fallbackError);
        }
        return null;
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
      }
    },
    [],
  );

  const move = useCallback(
    (ids: number[], categoryId: number | null): Promise<BookmarkBatchMoveResponse | null> =>
      execute({ action: 'move', ids, categoryId }, '批量移动失败，请重试'),
    [execute],
  );

  const setVisibility = useCallback(
    (ids: number[], visibility: Visibility): Promise<BookmarkBatchVisibilityResponse | null> =>
      execute({ action: 'visibility', ids, visibility }, '批量更新可见性失败，请重试'),
    [execute],
  );

  const pin = useCallback(
    (ids: number[]): Promise<BookmarkBatchPinResponse | null> =>
      execute({ action: 'pin', ids }, '批量加入常用失败，请重试'),
    [execute],
  );

  const unpin = useCallback(
    (ids: number[]): Promise<BookmarkBatchUnpinResponse | null> =>
      execute({ action: 'unpin', ids }, '批量移出常用失败，请重试'),
    [execute],
  );

  const remove = useCallback(
    (ids: number[]): Promise<BookmarkBatchDeleteResponse | null> =>
      execute({ action: 'delete', ids }, '批量删除失败，请重试'),
    [execute],
  );

  return { busy, move, setVisibility, pin, unpin, remove };
}
