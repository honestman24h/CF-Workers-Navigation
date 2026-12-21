import type { Bookmark, BookmarkInput, Visibility } from '@shared/api/types';

import { useEffect, useRef, useState } from 'react';

import { api, ApiError } from '@/api/client';

export type BookmarkChange =
  | { kind: 'created' | 'updated'; bookmark: Bookmark }
  | { kind: 'deleted'; id: number }
  | { kind: 'addedToCommon'; bookmark: Bookmark; alreadyExisted?: boolean }
  | { kind: 'removedFromCommon'; id: number };

type BookmarkMutationEffects = {
  onContentChange: (change: BookmarkChange) => void;
  onSuccess: (change: BookmarkChange) => void;
  onError: (message: string) => void;
  onUnauthorized?: () => void;
};

function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError';
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/** 前后台共用书签写入与硬删除 Hook，提交成功后统一通知刷新整站快照。 */
export function useBookmarkMutations(options: BookmarkMutationEffects) {
  const effects = useRef(options);
  const mounted = useRef(true);
  const pending = useRef(new Set<number | 'new'>());
  const [pendingIds, setPendingIds] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    effects.current = options;
  }, [options]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function publishPending() {
    if (mounted.current) {
      setPendingIds(
        new Set([...pending.current].filter((id): id is number => typeof id === 'number')),
      );
    }
  }

  function handleMutationError(error: unknown, fallbackMessage: string) {
    if (isAbortError(error)) return;
    if (isUnauthorized(error)) {
      effects.current.onUnauthorized?.();
      return;
    }
    if (mounted.current) {
      effects.current.onError(error instanceof Error ? error.message : fallbackMessage);
    }
  }

  async function commit<T extends BookmarkChange>(
    id: number | undefined,
    write: () => Promise<T>,
  ): Promise<T> {
    const key = id ?? 'new';
    if (pending.current.has(key)) throw new Error('该书签正在处理中，请稍后重试');
    pending.current.add(key);
    publishPending();
    try {
      const change = await write();
      if (mounted.current) {
        effects.current.onContentChange(change);
        effects.current.onSuccess(change);
      }
      return change;
    } catch (error) {
      if (isUnauthorized(error)) {
        effects.current.onUnauthorized?.();
      }
      throw error;
    } finally {
      pending.current.delete(key);
      publishPending();
    }
  }

  async function save(input: BookmarkInput, id?: number): Promise<Bookmark> {
    const kind = id === undefined ? 'created' : 'updated';
    const change = await commit(id, async () => ({
      kind,
      bookmark:
        id === undefined ? await api.createBookmark(input) : await api.updateBookmark(id, input),
    }));
    return change.bookmark;
  }

  async function remove(id: number): Promise<void> {
    try {
      await commit(id, async () => {
        await api.deleteBookmark(id);
        return { kind: 'deleted', id } as const;
      });
    } catch (error) {
      handleMutationError(error, '删除失败，请重试');
    }
  }

  async function toggleVisibility(bookmark: Bookmark): Promise<void> {
    const next: Visibility = bookmark.visibility === 'private' ? 'public' : 'private';
    try {
      await commit(bookmark.id, async () => ({
        kind: 'updated',
        bookmark: await api.updateBookmark(bookmark.id, { visibility: next }),
      }));
    } catch (error) {
      handleMutationError(error, '切换权限失败，请重试');
    }
  }

  /** 将书签按当前有效可见性复制一份独立副本到「常用」直属分类。 */
  async function addToCommon(bookmark: Bookmark, commonCategoryId: number): Promise<void> {
    try {
      await commit(bookmark.id, async () => {
        try {
          const created = await api.createBookmark({
            title: bookmark.title,
            url: bookmark.url,
            description: bookmark.description,
            iconUrl: bookmark.iconUrl,
            categoryId: commonCategoryId,
            visibility: bookmark.effectiveVisibility,
          });
          return { kind: 'addedToCommon', bookmark: created } as const;
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            return { kind: 'addedToCommon', bookmark, alreadyExisted: true } as const;
          }
          throw error;
        }
      });
    } catch (error) {
      handleMutationError(error, '添加到常用失败，请重试');
    }
  }

  /** 直接移除「常用」中的对应副本，不影响原分类书签。 */
  async function removeFromCommon(
    sourceBookmarkId: number,
    commonBookmarkId: number,
  ): Promise<void> {
    try {
      await commit(sourceBookmarkId, async () => {
        try {
          await api.deleteBookmark(commonBookmarkId);
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 404)) throw error;
        }
        return { kind: 'removedFromCommon', id: commonBookmarkId } as const;
      });
    } catch (error) {
      handleMutationError(error, '移出常用失败，请重试');
    }
  }

  return { save, remove, toggleVisibility, addToCommon, removeFromCommon, pendingIds };
}
