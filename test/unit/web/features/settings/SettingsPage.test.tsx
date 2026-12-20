import type { AuthSession, Settings, SnapshotPayload } from '@shared/api/types';

import {
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_SETTINGS,
  LOCAL_PREFS_STORAGE_KEY,
  SITE_APPEARANCE_CACHE_KEY,
  toPublicSettings,
} from '@shared';
import { createMemoryHistory } from '@tanstack/react-router';
import { IDBFactory } from 'fake-indexeddb';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { invalidateApiRequests } from '@/api/client';
import App from '@/App';
import { snapshotOfflineStorage } from '@/features/snapshot/offlineStorage';
import { router } from '@/router';

import { buttonWithText, cleanupAll, click, fill, mount } from '../../render';

const baseTime = 1_760_000_000;

function makeSessions(): AuthSession[] {
  return [
    {
      id: 'sess-current',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/143.0',
      ip: '203.0.113.10',
      location: 'US · California · San Francisco',
      createdAt: baseTime,
      lastSeenAt: baseTime + 600,
      expiresAt: baseTime + 7 * 86400,
      persistent: true,
      current: true,
    },
    {
      id: 'sess-iphone',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0) Safari/605.1',
      ip: '198.51.100.42',
      location: 'JP · Tokyo',
      createdAt: baseTime - 3600,
      lastSeenAt: baseTime - 1200,
      expiresAt: baseTime + 86400 - 3600,
      persistent: false,
      current: false,
    },
    {
      id: 'sess-local',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0',
      ip: 'local',
      location: '',
      createdAt: baseTime - 7200,
      lastSeenAt: baseTime - 7200,
      expiresAt: baseTime + 7 * 86400 - 7200,
      persistent: true,
      current: false,
    },
  ];
}

function jsonResponse(body: unknown, status = 200, authed = true) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Nav-Authenticated': String(authed),
    },
  });
}

function makeSnapshot(authed: boolean, settings = DEFAULT_PUBLIC_SETTINGS): SnapshotPayload {
  return {
    authed,
    persistent: authed,
    settings,
    categories: [
      {
        id: 1,
        name: '常用',
        slug: 'common',
        parentId: null,
        icon: 'Star',
        sortOrder: 0,
        bookmarkCount: 0,
        visibility: 'public',
        effectiveVisibility: 'public',
      },
    ],
    bookmarks: [],
  };
}

function createFakeServer(initialAuthed: boolean) {
  const state = {
    authed: initialAuthed,
    sessions: makeSessions(),
    settings: { ...DEFAULT_SETTINGS } as Settings,
    lastSettingsPut: null as Partial<Settings> | null,
  };

  const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input), 'https://nav.example.com');
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url.pathname === '/api/v1/auth/me' && method === 'GET') {
      return state.authed
        ? jsonResponse({ ok: true }, 200, true)
        : jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401, false);
    }

    if (url.pathname === '/api/v1/auth/logout' && method === 'POST') {
      state.authed = false;
      return jsonResponse({ ok: true }, 200, false);
    }

    if (url.pathname === '/api/v1/snapshot' && method === 'GET') {
      return jsonResponse(
        makeSnapshot(state.authed, toPublicSettings(state.settings)),
        200,
        state.authed,
      );
    }

    if (url.pathname === '/api/v1/settings' && method === 'GET') {
      return state.authed
        ? jsonResponse(state.settings, 200, true)
        : jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401, false);
    }

    if (url.pathname === '/api/v1/settings' && method === 'PUT') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      const patch = JSON.parse(String(init?.body ?? '{}')) as Partial<Settings>;
      state.lastSettingsPut = patch;
      state.settings = { ...state.settings, ...patch };
      return jsonResponse(state.settings, 200, true);
    }

    if (url.pathname === '/api/v1/auth/sessions' && method === 'GET') {
      return state.authed
        ? jsonResponse(state.sessions, 200, true)
        : jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401, false);
    }

    if (url.pathname === '/api/v1/auth/sessions' && method === 'DELETE') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      state.sessions = state.sessions.filter((session) => session.current);
      return new Response(null, { status: 204, headers: { 'X-Nav-Authenticated': 'true' } });
    }

    const match = url.pathname.match(/^\/api\/v1\/auth\/sessions\/([^/]+)$/);
    if (match && method === 'DELETE') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      const id = decodeURIComponent(match[1]);
      const target = state.sessions.find((session) => session.id === id);
      state.sessions = state.sessions.filter((session) => session.id !== id);
      if (target?.current) state.authed = false;
      return new Response(null, {
        status: 204,
        headers: { 'X-Nav-Authenticated': String(state.authed) },
      });
    }

    return jsonResponse({ error: { code: 'not_found', message: 'Not found' } }, 404, state.authed);
  });

  return { state, fetchMock };
}

async function flushAsync() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function mountApp(path = '/') {
  router.update({
    context: {
      auth: {
        authed: false,
        offline: false,
        login: async () => {},
        logout: async () => {},
      },
    },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const app = await mount(<App />);
  await flushAsync();
  await act(async () => {
    await router.load();
  });
  await flushAsync();
  return app;
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(async () => {
  await cleanupAll();
  invalidateApiRequests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('游客访问 /settings 会被重定向到登录页并保留回跳地址，首页展示管理员登录入口', async () => {
  const { fetchMock } = createFakeServer(false);
  vi.stubGlobal('fetch', fetchMock);

  await mountApp('/settings');
  expect(router.state.location.pathname).toBe('/login');
  expect(router.state.location.search.redirect).toBe('/settings');

  await cleanupAll();
  const home = await mountApp('/');
  expect(home.container.querySelector('[aria-label="管理员登录"]')).not.toBeNull();
  expect(home.container.querySelector('[aria-label="设置"]')).toBeNull();
});

it('管理员从首页进入 /settings，查看设备 IP/地区/活跃时间/信任标记，并可单台踢出与一键撤销所有其他设备', async () => {
  const { fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);

  const { container } = await mountApp('/');
  const settingsBtn = container.querySelector<HTMLButtonElement>('[aria-label="设置"]')!;
  expect(settingsBtn).not.toBeNull();
  await click(settingsBtn);
  await waitFor(() => container.textContent?.includes('Chrome · macOS') ?? false);

  expect(router.state.location.pathname).toBe('/settings');
  expect(document.title).toBe('设置 · 书签柜');
  expect(container.textContent).toContain('登录设备与安全');
  expect(container.textContent).not.toContain('30 秒');

  expect(container.textContent).toContain('Chrome · macOS');
  expect(container.textContent).toContain('当前设备');
  expect(container.textContent).toContain('203.0.113.10');
  expect(container.textContent).toContain('US · California · San Francisco');
  expect(container.textContent).toContain('信任设备（7 天）');

  expect(container.textContent).toContain('Safari · iOS');
  expect(container.textContent).toContain('198.51.100.42');
  expect(container.textContent).toContain('JP · Tokyo');
  expect(container.textContent).toContain('临时会话');

  expect(container.textContent).toContain('Firefox · Linux');
  expect(container.textContent).toContain('local');
  expect(container.textContent).toContain('未知地区');
  expect(container.textContent).toContain(
    `最近活跃 ${new Date((baseTime + 600) * 1000).toLocaleString()}`,
  );

  const kickButtons = [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
    (btn) => btn.textContent?.trim() === '踢出设备',
  );
  expect(kickButtons).toHaveLength(2);
  await click(kickButtons[0]);
  await flushAsync();
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/v1/auth/sessions/sess-iphone',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(container.textContent).not.toContain('Safari · iOS');
  expect(container.textContent).toContain('Firefox · Linux');

  await click(buttonWithText(container, '撤销所有其他设备'));
  expect(document.body.textContent).toContain('确认撤销');
  await click(buttonWithText(document.body, '确认撤销'));
  await flushAsync();

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/v1/auth/sessions',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(container.textContent).not.toContain('Firefox · Linux');
  expect(container.textContent).toContain('Chrome · macOS');
  expect(buttonWithText(container, '撤销所有其他设备').disabled).toBe(true);
});

it('/settings 展示「站点个性化与液态玻璃」与「默认权限与图标」且移除旧图标模板配置，支持实时预览、撤销与保存到 D1', async () => {
  const { state, fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);

  const { container } = await mountApp('/settings');
  await waitFor(() => Boolean(container.querySelector('#site-title')));

  expect(container.textContent).toContain('站点个性化与液态玻璃');
  expect(container.textContent).toContain('默认权限与图标');
  expect(container.textContent).not.toContain('图标网址模板');
  expect(container.querySelector('#favicon-url')).toBeNull();

  // 修改站点名片、默认主题色、液态玻璃通透度与壁纸模糊度
  await fill(container.querySelector<HTMLInputElement>('#site-title')!, '极简玻璃空间');
  await fill(container.querySelector<HTMLInputElement>('#site-subtitle')!, '我的私人与公开导航');
  const emeraldRadio = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (el) => el.textContent?.trim() === '翡翠森语',
  )!;
  await click(emeraldRadio);
  const frostedRadio = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) =>
    el.textContent?.includes('磨砂'),
  )!;
  await click(frostedRadio);
  await fill(container.querySelector<HTMLInputElement>('#site-bg-blur')!, '22');

  // 实时预览立即生效，且不写入 nav-local-prefs
  expect(document.documentElement.dataset.palette).toBe('emerald');
  expect(document.documentElement.dataset.glass).toBe('frosted');
  expect(document.documentElement.style.getPropertyValue('--bg-blur')).toBe('22px');
  expect(container.textContent).toContain('极简玻璃空间');
  expect(localStorage.getItem(LOCAL_PREFS_STORAGE_KEY)).toBeNull();

  // 撤销修改立即回滚预览
  await click(buttonWithText(container, '撤销修改'));
  expect(document.documentElement.dataset.palette).toBe('indigo');
  expect(document.documentElement.dataset.glass).toBe('balanced');
  expect(document.documentElement.style.getPropertyValue('--bg-blur')).toBe('12px');
  expect(container.querySelector<HTMLInputElement>('#site-title')!.value).toBe('书签柜');

  // 重新修改并保存
  await fill(container.querySelector<HTMLInputElement>('#site-title')!, '极简玻璃空间');
  await fill(container.querySelector<HTMLInputElement>('#site-subtitle')!, '我的私人与公开导航');
  await click(emeraldRadio);
  await click(frostedRadio);
  await fill(container.querySelector<HTMLInputElement>('#site-bg-blur')!, '22');
  await click(buttonWithText(container, '保存设置'));
  await flushAsync();

  expect(state.lastSettingsPut).toMatchObject({
    siteTitle: '极简玻璃空间',
    siteSubtitle: '我的私人与公开导航',
    defaultPalette: 'emerald',
    glassStrength: 'frosted',
    bgBlur: 22,
  });
  expect(JSON.parse(localStorage.getItem(SITE_APPEARANCE_CACHE_KEY)!)).toMatchObject({
    defaultPalette: 'emerald',
    glassStrength: 'frosted',
    bgBlur: 22,
  });
  expect(localStorage.getItem(LOCAL_PREFS_STORAGE_KEY)).toBeNull();
  expect(container.textContent).toContain('所有修改已保存');
});

it('退出当前设备会撤销会话、跳回首页并立即清空私有 IndexedDB 快照', async () => {
  const { fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);
  await snapshotOfflineStorage.write('private', makeSnapshot(true));
  expect(await snapshotOfflineStorage.read('private')).not.toBeNull();

  const { container } = await mountApp('/settings');
  expect(container.textContent).toContain('Chrome · macOS');

  await click(buttonWithText(container, '退出当前设备'));
  await flushAsync();

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/v1/auth/sessions/sess-current',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(router.state.location.pathname).toBe('/');
  expect(await snapshotOfflineStorage.read('private')).toBeNull();
});
