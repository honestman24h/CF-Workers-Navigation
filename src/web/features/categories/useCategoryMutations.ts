import type { Category, Visibility } from '@shared/api/types';

import type { CategoryFormPayload } from './CategoryFormDialog';

import { useCallback, useEffect, useRef, useState } from 'react';

import { api, ApiError } from '@/api/client';

type CategoryMutationEffects = {
  onRefresh: () => void;
  onSuccess?: (message: string) => void;
  onError?: (message: string) => void;
  onUnauthorized?: () => void;
};

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/** 首页原地分类管理变更 Hook：创建、编辑、权限切换、硬删除与原子排序。 */
export function useCategoryMutations(effects: CategoryMutationEffects) {
  const effectsRef = useRef(effects);
  const aliveRef = useRef(true);
  const pendingRef = useRef(new Set<string>());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    effectsRef.current = effects;
  }, [effects]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const syncBusy = () => {
    if (aliveRef.current) setBusy(pendingRef.current.size > 0);
  };

  const run = useCallback(
    async <T>(key: string, action: () => Promise<T>, successMessage: string): Promise<T> => {
      if (pendingRef.current.has(key)) {
        throw new Error('操作正在处理中，请稍候');
      }
      pendingRef.current.add(key);
      syncBusy();
      try {
        const result = await action();
        effectsRef.current.onRefresh();
        if (aliveRef.current) effectsRef.current.onSuccess?.(successMessage);
        return result;
      } catch (caught) {
        if (isUnauthorized(caught)) {
          effectsRef.current.onUnauthorized?.();
        }
        throw caught;
      } finally {
        pendingRef.current.delete(key);
        syncBusy();
      }
    },
    [],
  );

  const save = useCallback(
    async (payload: CategoryFormPayload, id?: number): Promise<Category> => {
      if (id === undefined) {
        return run('create', () => api.createCategory(payload), '分类已创建');
      }
      return run(`edit:${id}`, () => api.updateCategory(id, payload), '分类已更新');
    },
    [run],
  );

  const toggleVisibility = useCallback(
    async (category: Category): Promise<void> => {
      const next: Visibility = category.visibility === 'private' ? 'public' : 'private';
      try {
        await run(
          `vis:${category.id}`,
          () => api.updateCategory(category.id, { visibility: next }),
          next === 'private' ? '已设为私有分类' : '已设为公开分类',
        );
      } catch (caught) {
        if (!isUnauthorized(caught) && aliveRef.current) {
          effectsRef.current.onError?.(caught instanceof Error ? caught.message : '切换权限失败');
        }
      }
    },
    [run],
  );

  const remove = useCallback(
    async (category: Category): Promise<boolean> => {
      try {
        await run(`del:${category.id}`, () => api.deleteCategory(category.id), '分类已删除');
        return true;
      } catch (caught) {
        if (!isUnauthorized(caught) && aliveRef.current) {
          effectsRef.current.onError?.(caught instanceof Error ? caught.message : '删除分类失败');
        }
        return false;
      }
    },
    [run],
  );

  const reorder = useCallback(
    async (
      orderedIds: number[],
      rollbackIds: number[],
      applyOptimistic: (ids: number[]) => void,
    ): Promise<boolean> => {
      if (pendingRef.current.has('reorder')) return false;
      pendingRef.current.add('reorder');
      syncBusy();
      applyOptimistic(orderedIds);
      try {
        await api.reorderCategories(orderedIds);
        effectsRef.current.onRefresh();
        if (aliveRef.current) effectsRef.current.onSuccess?.('分类排序已保存');
        return true;
      } catch (caught) {
        if (isUnauthorized(caught)) {
          effectsRef.current.onUnauthorized?.();
          return false;
        }
        applyOptimistic(rollbackIds);
        if (aliveRef.current) {
          effectsRef.current.onError?.(caught instanceof Error ? caught.message : '分类排序失败');
        }
        return false;
      } finally {
        pendingRef.current.delete('reorder');
        syncBusy();
      }
    },
    [],
  );

  return { busy, save, toggleVisibility, remove, reorder };
}
