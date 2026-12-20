import type { PublicSettings } from '@shared/api/types';

import {
  DEFAULT_PUBLIC_SETTINGS,
  LOCAL_PREFS_STORAGE_KEY,
  SITE_APPEARANCE_CACHE_KEY,
  serializeLocalPreferences,
} from '@shared';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BrandIcon } from '@/features/layout/BrandIcon';
import { updateSnapshotSettings } from '@/features/snapshot/store';
import {
  AppearanceDomSync,
  setSiteAppearancePreview,
  useAppearance,
  useEffectiveSiteAppearance,
  useTheme,
} from '@/hooks/useAppearance';

import { mount } from '../../render';

let prefersDark = false;
const mediaListeners = new Set<() => void>();

function installMatchMedia() {
  const media = {
    get matches() {
      return prefersDark;
    },
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: (_: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => mediaListeners.delete(listener),
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  };
  window.matchMedia = vi.fn().mockImplementation((query: string) =>
    query.includes('prefers-color-scheme')
      ? media
      : {
          matches: false,
          media: query,
          onchange: null,
          addEventListener() {},
          removeEventListener() {},
          addListener() {},
          removeListener() {},
          dispatchEvent: () => false,
        },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  prefersDark = false;
  mediaListeners.clear();
  installMatchMedia();
  if (!document.querySelector('meta[name="color-scheme"]')) {
    const meta = document.createElement('meta');
    meta.name = 'color-scheme';
    meta.content = 'light dark';
    document.head.appendChild(meta);
  }
  if (!document.getElementById('site-favicon')) {
    const link = document.createElement('link');
    link.id = 'site-favicon';
    link.rel = 'icon';
    link.href = '/hm-light.svg?v=1';
    document.head.appendChild(link);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('单一存储边界、站点默认外观同步、实时预览与存储韧性', () => {
  it('首页、后台与登录页任意切换后，根布局同步适配器持续响应系统明暗变更', async () => {
    localStorage.setItem(
      LOCAL_PREFS_STORAGE_KEY,
      serializeLocalPreferences({ theme: 'system', density: 'comfortable', sidebarOpen: true }),
    );
    let switchPage!: (page: 'home' | 'admin' | 'login') => void;

    function ChildReader() {
      const { resolvedTheme } = useTheme();
      return <span>{resolvedTheme}</span>;
    }
    function AppShell() {
      const [page, setPage] = useState<'home' | 'admin' | 'login'>('home');
      switchPage = setPage;
      return (
        <>
          <AppearanceDomSync showWallpaper={page === 'home'} />
          {page === 'home' ? <ChildReader /> : null}
          {page === 'admin' ? <ChildReader /> : null}
          {page === 'login' ? <main>登录页</main> : null}
        </>
      );
    }

    await mount(<AppShell />);
    expect(document.documentElement.classList.contains('light')).toBe(true);

    await act(() => switchPage('admin'));
    await act(() => switchPage('login'));

    await act(() => {
      prefersDark = true;
      mediaListeners.forEach((listener) => listener());
    });
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.getElementById('site-favicon')?.getAttribute('href')).toBe('/hm-dark.svg?v=1');

    await act(() => {
      prefersDark = false;
      mediaListeners.forEach((listener) => listener());
    });
    expect(document.documentElement.classList.contains('light')).toBe(true);
  });

  it('本机偏好仅写入单一 JSON 键（theme/density/sidebarOpen），不混入站点外观字段', async () => {
    let setThemeFn!: ReturnType<typeof useTheme>['setTheme'];
    let setDensityFn!: ReturnType<typeof useAppearance>['setDensity'];
    let setSidebarFn!: ReturnType<typeof useAppearance>['setSidebarOpen'];

    function Probe() {
      const { setTheme } = useTheme();
      const { setDensity, setSidebarOpen } = useAppearance();
      setThemeFn = setTheme;
      setDensityFn = setDensity;
      setSidebarFn = setSidebarOpen;
      return <AppearanceDomSync showWallpaper={false} />;
    }

    await mount(<Probe />);
    await act(() => {
      setThemeFn('dark');
      setDensityFn('compact');
      setSidebarFn(false);
    });

    expect(localStorage.length).toBe(1);
    const raw = localStorage.getItem(LOCAL_PREFS_STORAGE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['density', 'sidebarOpen', 'theme']);
    expect(parsed).toEqual({
      theme: 'dark',
      density: 'compact',
      sidebarOpen: false,
    });
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('站点外观实时预览覆盖 DOM，清理预览后回滚到已提交快照且同步首屏只读缓存', async () => {
    updateSnapshotSettings({
      ...DEFAULT_PUBLIC_SETTINGS,
      defaultPalette: 'emerald',
      glassStrength: 'balanced',
      bgBlur: 12,
      bgOverlayOpacity: 0.72,
    });

    const cachedRaw = localStorage.getItem(SITE_APPEARANCE_CACHE_KEY);
    expect(cachedRaw).not.toBeNull();
    expect(JSON.parse(cachedRaw!)).toEqual({
      defaultPalette: 'emerald',
      customPaletteColor: '#0369a1',
      bgBlur: 12,
      bgOverlayOpacity: 0.72,
      glassStrength: 'balanced',
    });

    function Probe() {
      const site = useEffectiveSiteAppearance();
      return (
        <>
          <AppearanceDomSync showWallpaper={false} />
          <BrandIcon />
          <output>{`${site.defaultPalette}:${site.glassStrength}:${site.bgBlur}`}</output>
        </>
      );
    }

    const { container } = await mount(<Probe />);
    expect(document.documentElement.dataset.palette).toBe('emerald');
    expect(document.documentElement.dataset.glass).toBe('balanced');
    expect(container.querySelector('output')?.textContent).toBe('emerald:balanced:12');

    await act(() =>
      setSiteAppearancePreview({
        ...DEFAULT_PUBLIC_SETTINGS,
        defaultPalette: 'custom',
        customPaletteColor: '#7c3aed',
        glassStrength: 'clear',
        bgBlur: 24,
        bgOverlayOpacity: 0.55,
      }),
    );
    expect(document.documentElement.dataset.palette).toBe('custom');
    expect(document.documentElement.dataset.glass).toBe('clear');
    expect(document.documentElement.style.getPropertyValue('--bg-blur')).toBe('24px');
    expect(container.querySelector('output')?.textContent).toBe('custom:clear:24');
    // 预览不会提前污染首屏只读缓存
    expect(JSON.parse(localStorage.getItem(SITE_APPEARANCE_CACHE_KEY)!).defaultPalette).toBe(
      'emerald',
    );

    await act(() => setSiteAppearancePreview(null));
    expect(document.documentElement.dataset.palette).toBe('emerald');
    expect(document.documentElement.dataset.glass).toBe('balanced');
    expect(document.documentElement.style.getPropertyValue('--bg-blur')).toBe('12px');
  });

  it('根级壁纸同步仅在启用时应用、过滤非法 URL 并在离开时清理', async () => {
    const setPublic = (settings: PublicSettings) => updateSnapshotSettings(settings);
    setPublic({
      ...DEFAULT_PUBLIC_SETTINGS,
      backgroundImageUrl: 'https://cdn.example.com/bg.jpg',
      backgroundImageEnabled: true,
    });

    let toggleWallpaper!: (show: boolean) => void;
    function Host() {
      const [show, setShow] = useState(true);
      toggleWallpaper = setShow;
      return <AppearanceDomSync showWallpaper={show} />;
    }

    await mount(<Host />);
    expect(document.documentElement.classList.contains('has-background')).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--bg-image')).toBe(
      'url("https://cdn.example.com/bg.jpg")',
    );

    await act(() => toggleWallpaper(false));
    expect(document.documentElement.classList.contains('has-background')).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--bg-image')).toBe('');

    await act(() => {
      setPublic({
        ...DEFAULT_PUBLIC_SETTINGS,
        backgroundImageUrl: 'javascript:alert(1)',
        backgroundImageEnabled: true,
      });
      toggleWallpaper(true);
    });
    expect(document.documentElement.classList.contains('has-background')).toBe(false);
  });

  it('跨标签页 storage 事件同步单一本机偏好键（theme/density/sidebarOpen）', async () => {
    function Probe() {
      const { theme } = useTheme();
      const { density, sidebarOpen } = useAppearance();
      return (
        <>
          <AppearanceDomSync showWallpaper={false} />
          <output>{`${theme}:${density}:${sidebarOpen}`}</output>
        </>
      );
    }

    const { container } = await mount(<Probe />);
    expect(container.textContent).toBe('system:comfortable:true');

    const nextRaw = serializeLocalPreferences({
      theme: 'dark',
      density: 'compact',
      sidebarOpen: false,
    });
    await act(() => {
      localStorage.setItem(LOCAL_PREFS_STORAGE_KEY, nextRaw);
      window.dispatchEvent(
        new StorageEvent('storage', { key: LOCAL_PREFS_STORAGE_KEY, newValue: nextRaw }),
      );
    });
    expect(container.textContent).toBe('dark:compact:false');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('本地存储受限或写入失败时，本机偏好回退至会话内存且重新挂载保留', async () => {
    localStorage.setItem(
      LOCAL_PREFS_STORAGE_KEY,
      serializeLocalPreferences({ theme: 'light', density: 'comfortable', sidebarOpen: true }),
    );
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });

    let setThemeFn!: ReturnType<typeof useTheme>['setTheme'];
    let setSidebarOpenFn!: ReturnType<typeof useAppearance>['setSidebarOpen'];
    function Probe() {
      const { theme, setTheme } = useTheme();
      const { sidebarOpen, setSidebarOpen } = useAppearance();
      setThemeFn = setTheme;
      setSidebarOpenFn = setSidebarOpen;
      return (
        <>
          <AppearanceDomSync showWallpaper={false} />
          <output>{`${theme}:${sidebarOpen}`}</output>
        </>
      );
    }

    const first = await mount(<Probe />);
    await act(() => {
      setThemeFn('dark');
      setSidebarOpenFn(false);
    });
    expect(first.container.textContent).toBe('dark:false');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    await first.cleanup();

    // 重新挂载：保留内存偏好，不被旧 localStorage('light') 覆盖
    const second = await mount(<Probe />);
    expect(second.container.textContent).toBe('dark:false');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });
});
