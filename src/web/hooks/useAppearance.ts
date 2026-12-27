import type { PublicSettings } from '@shared/api/types';

import {
  DEFAULT_PUBLIC_SETTINGS,
  applyAppearanceToDocument,
  deriveCustomPaletteTokens,
  resolveTheme,
  type ResolvedTheme,
} from '@shared';
import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';

import {
  readSiteAppearanceCache,
  setLocalDensity,
  setLocalSidebarOpen,
  setLocalTheme,
  useLocalPreferences,
} from '@/features/settings/store';
import { useSnapshotSettings } from '@/features/snapshot/store';

const SYSTEM_THEME_QUERY = '(prefers-color-scheme: dark)';

function readSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light';
  return window.matchMedia(SYSTEM_THEME_QUERY).matches ? 'dark' : 'light';
}

/** 校验并转义自定义背景图片 URL，防止非 HTTP(S) 协议或引号/括号破坏 CSS 变量。 */
function safeCssBackgroundUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const escaped = parsed.href.replace(/["\\\r\n\f]/g, (ch) => encodeURIComponent(ch));
    return `url("${escaped}")`;
  } catch {
    return null;
  }
}

let systemTheme: ResolvedTheme = readSystemTheme();
let systemMediaBound = false;
let systemMediaQuery: MediaQueryList | null = null;
const systemListeners = new Set<() => void>();

function handleSystemThemeChange() {
  const next = readSystemTheme();
  if (next === systemTheme) return;
  systemTheme = next;
  for (const listener of systemListeners) listener();
}

function subscribeSystemTheme(listener: () => void): () => void {
  if (
    !systemMediaBound &&
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
  ) {
    systemMediaQuery = window.matchMedia(SYSTEM_THEME_QUERY);
    systemTheme = systemMediaQuery.matches ? 'dark' : 'light';
    systemMediaQuery.addEventListener('change', handleSystemThemeChange);
    systemMediaBound = true;
  }
  systemListeners.add(listener);
  return () => {
    systemListeners.delete(listener);
    if (systemListeners.size === 0 && systemMediaBound && systemMediaQuery) {
      systemMediaQuery.removeEventListener('change', handleSystemThemeChange);
      systemMediaQuery = null;
      systemMediaBound = false;
    }
  };
}

let sitePreview: PublicSettings | null = null;
const previewListeners = new Set<() => void>();

function subscribeSitePreview(listener: () => void): () => void {
  previewListeners.add(listener);
  return () => {
    previewListeners.delete(listener);
  };
}

/** 仅用于设置页「站点个性化与液态玻璃」实时所见即所得预览，不写入任何持久化存储。 */
export function setSiteAppearancePreview(preview: PublicSettings | null) {
  sitePreview = preview;
  for (const listener of previewListeners) listener();
}

/** 测试隔离用：重置实时预览与系统主题监听。 */
export function resetSiteAppearancePreview() {
  sitePreview = null;
  previewListeners.clear();
  if (systemMediaBound && systemMediaQuery) {
    systemMediaQuery.removeEventListener('change', handleSystemThemeChange);
    systemMediaQuery = null;
    systemMediaBound = false;
  }
  systemListeners.clear();
  systemTheme = readSystemTheme();
}

/** 当前生效的站点公开设置（优先级：设置页实时预览 > 快照/服务端权威值 > 首屏只读缓存）。 */
export function useEffectiveSiteAppearance(): PublicSettings {
  const preview = useSyncExternalStore(
    subscribeSitePreview,
    () => sitePreview,
    () => null,
  );
  const snapshotSettings = useSnapshotSettings();
  if (preview) return preview;
  if (snapshotSettings) return snapshotSettings;
  const cached = readSiteAppearanceCache();
  return {
    ...DEFAULT_PUBLIC_SETTINGS,
    defaultPalette: cached.defaultPalette,
    customPaletteColor: cached.customPaletteColor,
    bgBlur: cached.bgBlur,
    bgOverlayOpacity: cached.bgOverlayOpacity,
    glassStrength: cached.glassStrength,
  };
}

/** 根布局唯一 DOM 同步适配器：收敛系统主题、根元素配色/液态玻璃/壁纸变量与图标同步。 */
export function useAppearanceDomSync({ showWallpaper = true }: { showWallpaper?: boolean } = {}) {
  const localPrefs = useLocalPreferences();
  const sysTheme = useSyncExternalStore(
    subscribeSystemTheme,
    () => systemTheme,
    () => 'light',
  );
  const site = useEffectiveSiteAppearance();
  const resolvedTheme = resolveTheme(localPrefs.theme, sysTheme === 'dark');

  useLayoutEffect(() => {
    applyAppearanceToDocument(
      {
        root: document.documentElement,
        colorSchemeMeta: document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]'),
        favicon: document.querySelector<HTMLLinkElement>('#site-favicon'),
      },
      {
        preference: localPrefs.theme,
        resolvedTheme,
        palette: site.defaultPalette,
        customTokens:
          site.defaultPalette === 'custom'
            ? deriveCustomPaletteTokens(site.customPaletteColor)
            : null,
        bgOverlayOpacity: site.bgOverlayOpacity,
        bgBlur: site.bgBlur,
        glassStrength: site.glassStrength,
      },
    );
  }, [
    localPrefs.theme,
    resolvedTheme,
    site.defaultPalette,
    site.customPaletteColor,
    site.bgOverlayOpacity,
    site.bgBlur,
    site.glassStrength,
  ]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const cssUrl =
      showWallpaper && site.backgroundImageEnabled
        ? safeCssBackgroundUrl(site.backgroundImageUrl)
        : null;
    if (cssUrl) {
      root.style.setProperty('--bg-image', cssUrl);
      root.classList.add('has-background');
    } else {
      root.style.removeProperty('--bg-image');
      root.classList.remove('has-background');
    }
    return () => {
      root.style.removeProperty('--bg-image');
      root.classList.remove('has-background');
    };
  }, [showWallpaper, site.backgroundImageEnabled, site.backgroundImageUrl]);

  useEffect(() => {
    // 确保持久订阅系统配色变更（即使在未消费 useTheme 的页面也生效）
    return () => undefined;
  }, []);
}

/** 根级 DOM 同步适配器的声明式包装组件，便于在根布局及集成测试中统一挂载。 */
export function AppearanceDomSync({ showWallpaper = true }: { showWallpaper?: boolean }) {
  useAppearanceDomSync({ showWallpaper });
  return null;
}

/** 本机主题模式订阅与即时写入（仅影响当前浏览器，不改变站点默认外观）。 */
export function useTheme() {
  const localPrefs = useLocalPreferences();
  const sysTheme = useSyncExternalStore(
    subscribeSystemTheme,
    () => systemTheme,
    () => 'light',
  );
  return {
    theme: localPrefs.theme,
    resolvedTheme: resolveTheme(localPrefs.theme, sysTheme === 'dark'),
    systemTheme: sysTheme,
    setTheme: setLocalTheme,
  };
}

/** 本机视图覆盖与侧栏展开偏好，收敛于单一 localStorage JSON 键（保留 density 字段名以兼容历史存储）。 */
export function useAppearance() {
  const localPrefs = useLocalPreferences();
  return {
    density: localPrefs.density,
    setDensity: setLocalDensity,
    sidebarOpen: localPrefs.sidebarOpen,
    setSidebarOpen: setLocalSidebarOpen,
  };
}
