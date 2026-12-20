import type { PublicSettings, Settings, SnapshotPayload } from '@shared/api/types';

import { toPublicSettings } from '@shared';
import { atom } from 'jotai';

import { api, ApiError } from '@/api/client';

import { snapshotOfflineStorage } from './offlineStorage';

export type VisibilityDefaults = Pick<
  Settings,
  'defaultCategoryVisibility' | 'defaultBookmarkVisibility'
>;

export type LoadSnapshotOptions = {
  force?: boolean;
  authed?: boolean;
  allowPrivateFallback?: boolean;
  onUnauthorized?: () => void;
};

type InFlightSnapshot = {
  promise: Promise<void>;
  controller: AbortController;
};

export const snapshotDataAtom = atom<SnapshotPayload | null>(null);
const snapshotStandaloneSettingsAtom = atom<PublicSettings | null>(null);
export const snapshotStandaloneVisibilityAtom = atom<VisibilityDefaults | null>(null);
export const snapshotLoadingAtom = atom(false);
export const snapshotRefreshingAtom = atom(false);
export const snapshotOfflineAtom = atom(false);
export const snapshotErrorAtom = atom<string | null>(null);
const snapshotVersionAtom = atom(0);
const snapshotInFlightAtom = atom<InFlightSnapshot | null>(null);

/** 当前公开设置：优先取整站快照中的值，独立保存/设置页更新时回退到独立设置原子。 */
export const snapshotSettingsAtom = atom<PublicSettings | null>(
  (get) => get(snapshotDataAtom)?.settings ?? get(snapshotStandaloneSettingsAtom),
);

/** 当前默认权限：优先取整站快照中的值，弹窗独立挂载未经过快照时回退到独立原子。 */
export const snapshotVisibilityDefaultsAtom = atom<VisibilityDefaults | null>(
  (get) => get(snapshotDataAtom)?.visibilityDefaults ?? get(snapshotStandaloneVisibilityAtom),
);

function isNetworkFailure(caught: unknown): boolean {
  return caught instanceof TypeError || (caught instanceof ApiError && caught.status === 0);
}

/**
 * 单一 Network-First Snapshot 加载动作：
 * - 无内存 TTL、无会话单次锁：每次调用（除同帧去重在途请求外）必直连 `/api/v1/snapshot`；
 * - 网络成功时按信任门控刷新 IndexedDB（访客写 `public` 并清 `private`；信任管理员写 `private`；非信任管理员清 `private`）；
 * - 401 时立即清空私有快照并通知未授权回调；
 * - 网络异常时按作用域回退读取本地 IndexedDB 并置 `offline = true`。
 */
export const loadSnapshotAtom = atom(null, (get, set, options: LoadSnapshotOptions = {}) => {
  const existing = get(snapshotInFlightAtom);
  if (existing && !options.force) {
    return existing.promise;
  }
  if (existing) {
    existing.controller.abort();
  }

  const version = get(snapshotVersionAtom) + 1;
  set(snapshotVersionAtom, version);
  const controller = new AbortController();
  const hasData = get(snapshotDataAtom) !== null;
  if (hasData) set(snapshotRefreshingAtom, true);
  else set(snapshotLoadingAtom, true);
  set(snapshotErrorAtom, null);

  const isCurrent = () => !controller.signal.aborted && get(snapshotVersionAtom) === version;

  const promise = (async () => {
    try {
      const payload = await api.getSnapshot(controller.signal);
      if (!isCurrent()) return;
      if (!payload.authed) {
        await snapshotOfflineStorage.clearPrivate();
        await snapshotOfflineStorage.write('public', payload);
      } else if (payload.persistent) {
        await snapshotOfflineStorage.write('private', payload);
      } else {
        await snapshotOfflineStorage.clearPrivate();
      }
      if (!isCurrent()) return;
      set(snapshotDataAtom, payload);
      set(snapshotStandaloneSettingsAtom, toPublicSettings(payload.settings));
      set(
        snapshotStandaloneVisibilityAtom,
        payload.authed && payload.visibilityDefaults ? payload.visibilityDefaults : null,
      );
      set(snapshotOfflineAtom, false);
      set(snapshotErrorAtom, null);
    } catch (caught) {
      if (!isCurrent()) return;
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      if (caught instanceof ApiError && caught.status === 401) {
        await snapshotOfflineStorage.clearPrivate();
        if (!isCurrent()) return;
        options.onUnauthorized?.();
        return;
      }
      if (isNetworkFailure(caught)) {
        let fallback = null;
        if (options.authed) {
          fallback = await snapshotOfflineStorage.read('private');
        } else if (options.allowPrivateFallback) {
          fallback =
            (await snapshotOfflineStorage.read('private')) ??
            (await snapshotOfflineStorage.read('public'));
        } else {
          fallback = await snapshotOfflineStorage.read('public');
        }
        if (!isCurrent()) return;
        if (fallback) {
          set(snapshotDataAtom, fallback.payload);
          set(snapshotStandaloneSettingsAtom, toPublicSettings(fallback.payload.settings));
          set(
            snapshotStandaloneVisibilityAtom,
            fallback.payload.authed && fallback.payload.visibilityDefaults
              ? fallback.payload.visibilityDefaults
              : null,
          );
          set(snapshotOfflineAtom, true);
          set(snapshotErrorAtom, null);
          return;
        }
      }
      set(snapshotErrorAtom, caught instanceof Error ? caught.message : '加载数据失败');
    } finally {
      if (get(snapshotInFlightAtom)?.controller === controller) {
        set(snapshotInFlightAtom, null);
      }
      if (get(snapshotVersionAtom) === version) {
        set(snapshotLoadingAtom, false);
        set(snapshotRefreshingAtom, false);
      }
    }
  })();

  set(snapshotInFlightAtom, { promise, controller });
  return promise;
});

/** 仅中止当前在途快照请求（用于组件卸载时清理）。 */
export const abortSnapshotAtom = atom(null, (get, set) => {
  const existing = get(snapshotInFlightAtom);
  if (existing) {
    existing.controller.abort();
    set(snapshotInFlightAtom, null);
  }
  set(snapshotLoadingAtom, false);
  set(snapshotRefreshingAtom, false);
});

/** 身份切换时彻底重置内存快照与在途请求，防止旧身份数据闪现。 */
export const resetSnapshotAtom = atom(null, (get, set) => {
  const existing = get(snapshotInFlightAtom);
  if (existing) {
    existing.controller.abort();
    set(snapshotInFlightAtom, null);
  }
  set(snapshotVersionAtom, get(snapshotVersionAtom) + 1);
  set(snapshotDataAtom, null);
  set(snapshotStandaloneVisibilityAtom, null);
  set(snapshotOfflineAtom, false);
  set(snapshotErrorAtom, null);
  set(snapshotLoadingAtom, false);
  set(snapshotRefreshingAtom, false);
});

/** 写入服务端确认的公开设置，同步当前已挂载视图的壁纸与设置。 */
export const updateSnapshotSettingsAtom = atom(null, (get, set, settings: PublicSettings) => {
  const next = toPublicSettings(settings);
  set(snapshotStandaloneSettingsAtom, next);
  const current = get(snapshotDataAtom);
  if (current) {
    set(snapshotDataAtom, { ...current, settings: next });
  }
});

/** 写入服务端确认的默认权限。 */
export const setSnapshotVisibilityDefaultsAtom = atom(
  null,
  (_get, set, defaults: VisibilityDefaults | null) => {
    set(
      snapshotStandaloneVisibilityAtom,
      defaults
        ? {
            defaultCategoryVisibility: defaults.defaultCategoryVisibility,
            defaultBookmarkVisibility: defaults.defaultBookmarkVisibility,
          }
        : null,
    );
  },
);

/** 原地乐观更新整站快照内的书签顺序。 */
export const applySnapshotBookmarksOrderAtom = atom(
  null,
  (get, set, payload: { categoryId: number | null; orderedIds: number[] }) => {
    const current = get(snapshotDataAtom);
    if (!current) return;
    const orderRank = new Map(payload.orderedIds.map((id, index) => [id, index]));
    const nextBookmarks = current.bookmarks.map((item) => {
      if (item.categoryId !== payload.categoryId) return item;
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
    set(snapshotDataAtom, { ...current, bookmarks: nextBookmarks });
  },
);

/** 原地乐观更新整站快照内同层分类的顺序。 */
export const applySnapshotCategoriesOrderAtom = atom(
  null,
  (get, set, payload: { parentId: number | null; orderedIds: number[] }) => {
    const current = get(snapshotDataAtom);
    if (!current) return;
    const orderRank = new Map(payload.orderedIds.map((id, index) => [id, index]));
    const nextCategories = current.categories.map((item) => {
      if (item.parentId !== payload.parentId) return item;
      const rank = orderRank.get(item.id);
      return rank === undefined ? item : { ...item, sortOrder: rank };
    });
    nextCategories.sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.id - b.id;
    });
    set(snapshotDataAtom, { ...current, categories: nextCategories });
  },
);
