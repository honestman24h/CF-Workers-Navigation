import type { AuthContext } from '@/features/auth/context';
import type { Settings } from '@shared/api/types';

import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { createStore, Provider } from 'jotai';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { invalidateApiRequests } from '@/api/client';
import { SettingsTab } from '@/features/admin/SettingsTab';

import { buttonWithText, click, mount } from '../../render';

afterEach(() => {
  invalidateApiRequests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('通过设备接口展示浏览器、系统和到期时间，并可单独退出其他设备', async () => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const settings: Settings = {
    defaultCategoryVisibility: 'public',
    defaultBookmarkVisibility: 'public',
    faviconProxyUrl: 'https://icon.horse/icon/{domain}',
    faviconProxyEnabled: true,
    backgroundImageUrl: '',
    backgroundImageEnabled: false,
  };
  const createdAt = Math.floor(Date.now() / 1000);
  const expiresAt = createdAt + 7 * 86400;
  let sessions = [
    {
      id: 'windows-session',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/143.0',
      ip: '203.0.113.1',
      location: 'US · California · San Francisco',
      createdAt,
      lastSeenAt: createdAt,
      expiresAt,
      persistent: true,
      current: true,
    },
    {
      id: 'mac-session',
      userAgent: 'Mozilla/5.0 (Macintosh) Safari/605.1',
      ip: 'local',
      location: '',
      createdAt,
      lastSeenAt: createdAt,
      expiresAt,
      persistent: false,
      current: false,
    },
  ];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const path = new URL(String(input), 'https://nav.example.com').pathname;
    if (path === '/api/v1/settings') return Response.json(settings);
    if (path === '/api/v1/auth/sessions' && (init?.method ?? 'GET') === 'GET') {
      return Response.json(sessions);
    }
    if (path === '/api/v1/auth/sessions/mac-session' && init?.method === 'DELETE') {
      sessions = sessions.filter((session) => session.id !== 'mac-session');
      return new Response(null, { status: 204 });
    }
    if (path === '/api/v1/auth/sessions' && init?.method === 'DELETE') {
      sessions = sessions.filter((session) => session.current);
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request ${init?.method ?? 'GET'} ${path}`);
  });
  vi.stubGlobal('fetch', fetch);
  const root = createRootRouteWithContext<{ auth: AuthContext }>()({
    component: SettingsTab,
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ['/'] }),
    context: { auth: { authed: true, login: async () => {}, logout: async () => {} } },
  });
  const { container } = await mount(
    <Provider store={createStore()}>
      <RouterProvider router={router} />
    </Provider>,
  );
  await act(() => router.load());
  await click(buttonWithText(container, '访问与隐私'));

  expect(container.textContent).toContain('Chrome · Windows');
  expect(container.textContent).toContain('当前设备');
  expect(container.textContent).toContain('203.0.113.1');
  expect(container.textContent).toContain('US · California · San Francisco');
  expect(container.textContent).toContain('信任设备（7 天）');
  expect(container.textContent).toContain('Safari · macOS');
  expect(container.textContent).toContain('未知地区');
  expect(container.textContent).toContain('临时会话');
  expect(container.textContent).toContain(`登录于 ${new Date(createdAt * 1000).toLocaleString()}`);
  expect(container.textContent).toContain(
    `最近活跃 ${new Date(createdAt * 1000).toLocaleString()}`,
  );
  expect(container.textContent).toContain(`到期于 ${new Date(expiresAt * 1000).toLocaleString()}`);
  expect(container.textContent).not.toContain('30 秒');

  const kickButton = buttonWithText(container, '踢出设备');
  await click(kickButton);

  expect(fetch).toHaveBeenCalledWith(
    '/api/v1/auth/sessions/mac-session',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(container.textContent).not.toContain('Safari · macOS');
  expect(container.textContent).toContain('Chrome · Windows');
});
