import type { PublicSettings, Settings, SnapshotPayload } from '@shared/api/types';
import type { ViewDensity } from '@shared/theme';

import { toPublicSettings } from '@shared';
import { useSyncExternalStore } from 'react';

import { api, ApiError } from '@/api/client';
import { writeSiteAppearanceCache } from '@/features/settings/store';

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

export type SnapshotStoreState = {
  data: SnapshotPayload | null;
  standaloneSettings: PublicSettings | null;
  standaloneVisibility: VisibilityDefaults | null;
  loading: boolean;
  refreshing: boolean;
  offline: boolean;
  error: string | null;
};

type Listener = () => void;

const INITIAL_STATE: SnapshotStoreState = {
  data: null,
  standaloneSettings: null,
  standaloneVisibility: null,
  loading: false,
  refreshing: false,
  offline: false,
  error: null,
};

let state: SnapshotStoreState = INITIAL_STATE;
let version = 0;
let inFlight: InFlightSnapshot | null = null;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener();
}

function setState(patch: Partial<SnapshotStoreState>) {
  state = { ...state, ...patch };
  emit();
}

export function subscribeSnapshot(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSnapshotStoreState(): SnapshotStoreState {
  return state;
}

export function getEffectiveSnapshotSettings(): PublicSettings | null {
  return state.data?.settings ?? state.standaloneSettings;
}

export function getEffectiveVisibilityDefaults(): VisibilityDefaults | null {
  return state.data?.visibilityDefaults ?? state.standaloneVisibility;
}

export function useSnapshotStoreState(): SnapshotStoreState {
  return useSyncExternalStore(subscribeSnapshot, getSnapshotStoreState, () => INITIAL_STATE);
}

export function useSnapshotSettings(): PublicSettings | null {
  return useSyncExternalStore(subscribeSnapshot, getEffectiveSnapshotSettings, () => null);
}

export function useSnapshotVisibilityDefaults(): VisibilityDefaults | null {
  return useSyncExternalStore(subscribeSnapshot, getEffectiveVisibilityDefaults, () => null);
}

function isNetworkFailure(caught: unknown): boolean {
  return caught instanceof TypeError || (caught instanceof ApiError && caught.status === 0);
}

/**
 * 单一 Network-First Snapshot 加载动作：
 * - 无内存 TTL、无会话单次锁：每次调用（除同帧去重在途请求外）必直连 `/api/v1/snapshot`；
 * - 网络成功时按信任门控刷新 IndexedDB 与首屏站点外观只读缓存；
 * - 401 时立即清空私有快照并通知未授权回调；
 * - 网络异常时按作用域回退读取本地 IndexedDB 并置 `offline = true`。
 */
export function loadSnapshot(options: LoadSnapshotOptions = {}): Promise<void> {
  if (inFlight && !options.force) {
    return inFlight.promise;
  }
  if (inFlight) {
    inFlight.controller.abort();
  }

  const currentVersion = version + 1;
  version = currentVersion;
  const controller = new AbortController();
  const hasData = state.data !== null;
  setState({
    loading: !hasData,
    refreshing: hasData,
    error: null,
  });

  const isCurrent = () => !controller.signal.aborted && version === currentVersion;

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
      const publicSettings = toPublicSettings(payload.settings);
      writeSiteAppearanceCache(publicSettings);
      setState({
        data: payload,
        standaloneSettings: publicSettings,
        standaloneVisibility:
          payload.authed && payload.visibilityDefaults ? payload.visibilityDefaults : null,
        offline: false,
        error: null,
      });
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
          const publicSettings = toPublicSettings(fallback.payload.settings);
          writeSiteAppearanceCache(publicSettings);
          setState({
            data: fallback.payload,
            standaloneSettings: publicSettings,
            standaloneVisibility:
              fallback.payload.authed && fallback.payload.visibilityDefaults
                ? fallback.payload.visibilityDefaults
                : null,
            offline: true,
            error: null,
          });
          return;
        }
      }
      setState({
        error: caught instanceof Error ? caught.message : '加载数据失败',
      });
    } finally {
      if (inFlight?.controller === controller) {
        inFlight = null;
      }
      if (version === currentVersion) {
        setState({ loading: false, refreshing: false });
      }
    }
  })();

  inFlight = { promise, controller };
  return promise;
}

/** 仅中止当前在途快照请求（用于组件卸载时清理）。 */
export function abortSnapshot() {
  if (inFlight) {
    inFlight.controller.abort();
    inFlight = null;
  }
  setState({ loading: false, refreshing: false });
}

/** 身份切换时彻底重置内存快照与在途请求，防止旧身份数据闪现。 */
export function resetSnapshot() {
  if (inFlight) {
    inFlight.controller.abort();
    inFlight = null;
  }
  version += 1;
  state = INITIAL_STATE;
  emit();
}

/** 写入服务端确认的公开设置，同步当前已挂载视图的壁纸、站点名片与首屏只读缓存。 */
export function updateSnapshotSettings(settings: PublicSettings) {
  const next = toPublicSettings(settings);
  writeSiteAppearanceCache(next);
  setState({
    standaloneSettings: next,
    ...(state.data ? { data: { ...state.data, settings: next } } : {}),
  });
}

/** 写入服务端确认的默认权限。 */
export function setSnapshotVisibilityDefaults(defaults: VisibilityDefaults | null) {
  const next = defaults
    ? {
        defaultCategoryVisibility: defaults.defaultCategoryVisibility,
        defaultBookmarkVisibility: defaults.defaultBookmarkVisibility,
      }
    : null;
  setState({
    standaloneVisibility: next,
    ...(state.data && state.data.authed
      ? { data: { ...state.data, visibilityDefaults: next ?? undefined } }
      : {}),
  });
}

/** 原地乐观更新整站快照内的书签顺序。 */
export function applySnapshotBookmarksOrder(categoryId: number | null, orderedIds: number[]) {
  const current = state.data;
  if (!current) return;
  cancelStaleRefresh();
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
  setState({ refreshing: false, data: { ...current, bookmarks: nextBookmarks } });
}

/** 原地乐观更新整站快照内「常用」置顶书签顺序（绝不改动原分类内的 sortOrder）。 */
export function applySnapshotPinnedBookmarksOrder(orderedIds: number[]) {
  const current = state.data;
  if (!current) return;
  cancelStaleRefresh();
  const orderRank = new Map(orderedIds.map((id, index) => [id, index]));
  const nextBookmarks = current.bookmarks.map((item) => {
    if (!item.pinned) return item;
    const rank = orderRank.get(item.id);
    return rank === undefined ? item : { ...item, pinnedOrder: rank };
  });
  setState({ refreshing: false, data: { ...current, bookmarks: nextBookmarks } });
}

/** 原地乐观更新整站快照内同层分类的顺序。 */
export function applySnapshotCategoriesOrder(parentId: number | null, orderedIds: number[]) {
  const current = state.data;
  if (!current) return;
  cancelStaleRefresh();
  const orderRank = new Map(orderedIds.map((id, index) => [id, index]));
  const nextCategories = current.categories.map((item) => {
    if (item.parentId !== parentId) return item;
    const rank = orderRank.get(item.id);
    return rank === undefined ? item : { ...item, sortOrder: rank };
  });
  nextCategories.sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.id - b.id;
  });
  setState({ refreshing: false, data: { ...current, categories: nextCategories } });
}

function cancelStaleRefresh() {
  if (inFlight) {
    inFlight.controller.abort();
    inFlight = null;
    version += 1;
  }
}

/** 原地乐观更新整站快照内单个分类的视图模式（卡片视图 / 图标视图）。 */
export function applySnapshotCategoryViewMode(categoryId: number, viewMode: ViewDensity) {
  const current = state.data;
  if (!current) return;
  cancelStaleRefresh();
  const nextCategories = current.categories.map((item) =>
    item.id === categoryId ? { ...item, viewMode } : item,
  );
  setState({ refreshing: false, data: { ...current, categories: nextCategories } });
}

/** 原地乐观更新整站快照内「常用」的视图模式（卡片视图 / 图标视图）。 */
export function applySnapshotCommonViewMode(viewMode: ViewDensity) {
  const current = state.data;
  if (!current) return;
  cancelStaleRefresh();
  const nextSettings: PublicSettings = { ...current.settings, commonViewMode: viewMode };
  setState({
    refreshing: false,
    standaloneSettings: nextSettings,
    data: { ...current, settings: nextSettings },
  });
}

/** 原地乐观更新整站快照内「未分类」的视图模式（卡片视图 / 图标视图）。 */
export function applySnapshotUncategorizedViewMode(viewMode: ViewDensity) {
  const current = state.data;
  if (!current) return;
  cancelStaleRefresh();
  const nextSettings: PublicSettings = { ...current.settings, uncategorizedViewMode: viewMode };
  setState({
    refreshing: false,
    standaloneSettings: nextSettings,
    data: { ...current, settings: nextSettings },
  });
}
