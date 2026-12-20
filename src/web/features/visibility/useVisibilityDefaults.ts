import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { api } from '@/api/client';
import {
  setSnapshotVisibilityDefaults,
  useSnapshotVisibilityDefaults,
  type VisibilityDefaults,
} from '@/features/snapshot/store';

export type { VisibilityDefaults };

type MetaState = {
  error: string | null;
  loading: boolean;
};

const INITIAL_META: MetaState = { error: null, loading: false };
let meta: MetaState = INITIAL_META;
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function setMeta(next: MetaState) {
  meta = next;
  emit();
}

function subscribeMeta(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const setVisibilityDefaultsCache = setSnapshotVisibilityDefaults;

export function clearVisibilityDefaultsCache() {
  setSnapshotVisibilityDefaults(null);
  pending = null;
  setMeta(INITIAL_META);
}

function loadVisibilityDefaults(): Promise<void> {
  if (pending) return pending;
  setMeta({ error: null, loading: true });
  const request = Promise.resolve()
    .then(() => api.getSettings())
    .then((settings) => {
      setSnapshotVisibilityDefaults({
        defaultCategoryVisibility: settings.defaultCategoryVisibility,
        defaultBookmarkVisibility: settings.defaultBookmarkVisibility,
      });
      setMeta({ error: null, loading: false });
    })
    .catch((caught: unknown) => {
      if (caught instanceof DOMException && caught.name === 'AbortError') {
        setMeta({ error: null, loading: false });
        return;
      }
      setMeta({
        error: caught instanceof Error ? caught.message : '默认权限加载失败',
        loading: false,
      });
    })
    .finally(() => {
      pending = null;
    });
  pending = request;
  return request;
}

/** 读取新建分类/书签的默认访问权限：优先消费整站快照，未加载快照时按需直连服务端。 */
export function useVisibilityDefaults() {
  const data = useSnapshotVisibilityDefaults();
  const state = useSyncExternalStore(
    subscribeMeta,
    () => meta,
    () => INITIAL_META,
  );

  useEffect(() => {
    if (!data && !pending && !state.error) {
      void loadVisibilityDefaults();
    }
  }, [data, state.error]);

  const refresh = useCallback(() => {
    void loadVisibilityDefaults();
  }, []);

  return {
    data,
    loading: state.loading,
    error: state.error,
    refresh,
  };
}
