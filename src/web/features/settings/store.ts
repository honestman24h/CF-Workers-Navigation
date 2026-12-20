import type { PublicSettings } from '@shared/api/types';

import {
  DEFAULT_LOCAL_PREFERENCES,
  DEFAULT_SITE_APPEARANCE_CACHE,
  LOCAL_PREFS_STORAGE_KEY,
  SITE_APPEARANCE_CACHE_KEY,
  parseLocalPreferences,
  parseSiteAppearanceCache,
  serializeLocalPreferences,
  serializeSiteAppearanceCache,
  type LocalPreferences,
  type SiteAppearanceCache,
  type Theme,
  type ViewDensity,
} from '@shared';
import { useSyncExternalStore } from 'react';

type Listener = () => void;

const listeners = new Set<Listener>();
let memoryPrefs: LocalPreferences = { ...DEFAULT_LOCAL_PREFERENCES };
let lastRaw: string | null | undefined;
let persistenceFailed = false;
let storageListenerBound = false;

function emit() {
  for (const listener of listeners) listener();
}

function handleStorageEvent(event: StorageEvent) {
  if (event.key !== null && event.key !== LOCAL_PREFS_STORAGE_KEY) return;
  try {
    const nextRaw =
      event.key === null ? window.localStorage.getItem(LOCAL_PREFS_STORAGE_KEY) : event.newValue;
    if (nextRaw === lastRaw) return;
    lastRaw = nextRaw;
    memoryPrefs = parseLocalPreferences(nextRaw);
    persistenceFailed = false;
    emit();
  } catch {
    /* ignore storage errors */
  }
}

function bindStorageListener() {
  if (
    storageListenerBound ||
    typeof window === 'undefined' ||
    typeof window.addEventListener !== 'function'
  ) {
    return;
  }
  window.addEventListener('storage', handleStorageEvent);
  storageListenerBound = true;
}

function unbindStorageListener() {
  if (
    !storageListenerBound ||
    typeof window === 'undefined' ||
    typeof window.removeEventListener !== 'function'
  ) {
    return;
  }
  window.removeEventListener('storage', handleStorageEvent);
  storageListenerBound = false;
}

export function getLocalPreferences(): LocalPreferences {
  if (persistenceFailed || typeof window === 'undefined') return memoryPrefs;
  try {
    const raw = window.localStorage.getItem(LOCAL_PREFS_STORAGE_KEY);
    if (raw !== lastRaw) {
      lastRaw = raw;
      memoryPrefs = parseLocalPreferences(raw);
    }
  } catch {
    persistenceFailed = true;
  }
  return memoryPrefs;
}

function updateLocalPreferences(patch: Partial<LocalPreferences>) {
  const current = getLocalPreferences();
  const next: LocalPreferences = {
    theme: patch.theme ?? current.theme,
    density: patch.density ?? current.density,
    sidebarOpen: patch.sidebarOpen ?? current.sidebarOpen,
  };
  if (
    next.theme === current.theme &&
    next.density === current.density &&
    next.sidebarOpen === current.sidebarOpen
  ) {
    return;
  }
  memoryPrefs = next;
  const serialized = serializeLocalPreferences(next);
  try {
    window.localStorage.setItem(LOCAL_PREFS_STORAGE_KEY, serialized);
    lastRaw = serialized;
    persistenceFailed = false;
  } catch {
    persistenceFailed = true;
  }
  emit();
}

export function subscribeLocalPreferences(listener: Listener): () => void {
  bindStorageListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) unbindStorageListener();
  };
}

export function setLocalTheme(theme: Theme) {
  updateLocalPreferences({ theme });
}

export function setLocalDensity(density: ViewDensity) {
  updateLocalPreferences({ density });
}

export function setLocalSidebarOpen(next: boolean | ((prev: boolean) => boolean)) {
  const current = getLocalPreferences().sidebarOpen;
  const value = typeof next === 'function' ? next(current) : next;
  updateLocalPreferences({ sidebarOpen: value });
}

export function useLocalPreferences(): LocalPreferences {
  return useSyncExternalStore(
    subscribeLocalPreferences,
    getLocalPreferences,
    () => DEFAULT_LOCAL_PREFERENCES,
  );
}

/** 读取服务端公开外观的首屏只读水合缓存。 */
export function readSiteAppearanceCache(): SiteAppearanceCache {
  if (typeof window === 'undefined') return { ...DEFAULT_SITE_APPEARANCE_CACHE };
  try {
    return parseSiteAppearanceCache(window.localStorage.getItem(SITE_APPEARANCE_CACHE_KEY));
  } catch {
    return { ...DEFAULT_SITE_APPEARANCE_CACHE };
  }
}

/** 仅在收到服务端权威公开设置时更新首屏只读水合缓存。 */
export function writeSiteAppearanceCache(settings: PublicSettings) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SITE_APPEARANCE_CACHE_KEY,
      serializeSiteAppearanceCache({
        defaultPalette: settings.defaultPalette,
        customPaletteColor: settings.customPaletteColor,
        bgBlur: settings.bgBlur,
        bgOverlayOpacity: settings.bgOverlayOpacity,
        glassStrength: settings.glassStrength,
      }),
    );
  } catch {
    /* ignore storage failures */
  }
}

/** 测试隔离用：重置本机偏好内存状态与 storage 监听器。 */
export function resetLocalPrefsStore() {
  memoryPrefs = { ...DEFAULT_LOCAL_PREFERENCES };
  lastRaw = undefined;
  persistenceFailed = false;
  listeners.clear();
  unbindStorageListener();
}
