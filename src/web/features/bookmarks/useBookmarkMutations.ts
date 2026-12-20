import type { Bookmark, BookmarkInput, Visibility } from '@shared/api/types';

import { useEffect, useRef, useState } from 'react';

import { api } from '@/api/client';

export type BookmarkChange =
  | { kind: 'created' | 'updated'; bookmark: Bookmark }
  | { kind: 'deleted'; id: number };

type BookmarkMutationEffects = {
  onContentChange: (change: BookmarkChange) => void;
  onSuccess: (change: BookmarkChange) => void;
  onError: (message: string) => void;
};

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
      }
      effects.current.onSuccess(change);
      return change;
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
      effects.current.onError(error instanceof Error ? error.message : '删除失败，请重试');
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
      effects.current.onError(error instanceof Error ? error.message : '切换权限失败，请重试');
    }
  }

  return { save, remove, toggleVisibility, pendingIds };
}
