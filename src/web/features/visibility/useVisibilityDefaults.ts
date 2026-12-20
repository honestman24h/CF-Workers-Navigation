import { atom, useAtomValue, useSetAtom } from 'jotai';
import { useCallback, useEffect } from 'react';

import { api } from '@/api/client';
import {
  setSnapshotVisibilityDefaultsAtom,
  snapshotVisibilityDefaultsAtom,
  type VisibilityDefaults,
} from '@/features/snapshot/store';

export type { VisibilityDefaults };

const visibilityDefaultsErrorAtom = atom<string | null>(null);
const visibilityDefaultsRequestAtom = atom<Promise<void> | null>(null);

export const setVisibilityDefaultsCacheAtom = setSnapshotVisibilityDefaultsAtom;

export const clearVisibilityDefaultsCacheAtom = atom(null, (_get, set) => {
  set(setSnapshotVisibilityDefaultsAtom, null);
  set(visibilityDefaultsErrorAtom, null);
  set(visibilityDefaultsRequestAtom, null);
});

const loadVisibilityDefaultsAtom = atom(null, (get, set) => {
  const pending = get(visibilityDefaultsRequestAtom);
  if (pending) return pending;
  set(visibilityDefaultsErrorAtom, null);
  const request = Promise.resolve()
    .then(() => api.getSettings())
    .then((settings) => {
      set(setSnapshotVisibilityDefaultsAtom, {
        defaultCategoryVisibility: settings.defaultCategoryVisibility,
        defaultBookmarkVisibility: settings.defaultBookmarkVisibility,
      });
      set(visibilityDefaultsErrorAtom, null);
    })
    .catch((caught: unknown) => {
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      set(
        visibilityDefaultsErrorAtom,
        caught instanceof Error ? caught.message : '默认权限加载失败',
      );
    })
    .finally(() => {
      set(visibilityDefaultsRequestAtom, null);
    });
  set(visibilityDefaultsRequestAtom, request);
  return request;
});

/** 读取新建分类/书签的默认访问权限：优先消费整站快照，未加载快照时按需直连服务端。 */
export function useVisibilityDefaults() {
  const data = useAtomValue(snapshotVisibilityDefaultsAtom);
  const error = useAtomValue(visibilityDefaultsErrorAtom);
  const request = useAtomValue(visibilityDefaultsRequestAtom);
  const load = useSetAtom(loadVisibilityDefaultsAtom);

  useEffect(() => {
    if (!data && !request && !error) {
      void load();
    }
  }, [data, request, error, load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  return {
    data,
    loading: request !== null,
    error,
    refresh,
  };
}
