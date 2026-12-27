import type { Bookmark, Category, SnapshotPayload } from '@shared/api/types';

import { DEFAULT_PUBLIC_SETTINGS } from '@shared';
import { createMemoryHistory } from '@tanstack/react-router';
import { IDBFactory } from 'fake-indexeddb';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { invalidateApiRequests } from '@/api/client';
import App from '@/App';
import { snapshotOfflineStorage } from '@/features/snapshot/offlineStorage';
import {
  applySnapshotBookmarksOrder,
  applySnapshotCategoriesOrder,
  getSnapshotStoreState,
  loadSnapshot,
  resetSnapshot,
} from '@/features/snapshot/store';
import { router } from '@/router';

import { buttonWithText, cleanupAll, click, fill, mount } from '../../render';

const baseCategories: Category[] = [
  {
    id: 2,
    name: '开发',
    slug: 'dev',
    parentId: null,
    icon: 'Code',
    sortOrder: 0,
    bookmarkCount: 1,
    visibility: 'public',
    effectiveVisibility: 'public',
  },
  {
    id: 3,
    name: '文档',
    slug: 'docs',
    parentId: 2,
    icon: null,
    sortOrder: 0,
    bookmarkCount: 1,
    visibility: 'public',
    effectiveVisibility: 'public',
  },
  {
    id: 4,
    name: '私密',
    slug: 'secret',
    parentId: null,
    icon: 'Lock',
    sortOrder: 2,
    bookmarkCount: 1,
    visibility: 'private',
    effectiveVisibility: 'private',
  },
];

function makeBookmark(
  id: number,
  title: string,
  url: string,
  category: Category,
  visibility: 'public' | 'private' = 'public',
  pinned = false,
  pinnedOrder: number | null = null,
): Bookmark {
  return {
    id,
    title,
    url,
    description: `${title} 简介`,
    iconUrl: null,
    categoryId: category.id,
    categorySlug: category.slug,
    categoryName: category.name,
    visibility,
    effectiveVisibility: category.effectiveVisibility === 'private' ? 'private' : visibility,
    sortOrder: id,
    pinned,
    pinnedOrder,
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
  };
}

function createFakeServer() {
  const state = {
    online: true,
    sessionAuthed: false,
    sessionPersistent: false,
    sessionRevoked: false,
    bookmarks: [
      makeBookmark(
        10,
        'Cloudflare',
        'https://www.cloudflare.com',
        baseCategories[0],
        'public',
        true,
        0,
      ),
      makeBookmark(20, 'MDN Docs', 'https://developer.mozilla.org', baseCategories[1], 'public'),
      makeBookmark(30, '内部控制台', 'https://admin.internal', baseCategories[2], 'private'),
    ],
  };

  function jsonResponse(body: unknown, status = 200, authed = state.sessionAuthed) {
    return new Response(JSON.stringify(body), {
      status,
      headers: {
        'Content-Type': 'application/json',
        'X-Nav-Authenticated': authed ? 'true' : 'false',
      },
    });
  }

  function snapshotFor(authed: boolean): SnapshotPayload {
    const categories = authed
      ? baseCategories
      : baseCategories.filter((item) => item.effectiveVisibility === 'public');
    const bookmarks = authed
      ? state.bookmarks
      : state.bookmarks.filter((item) => item.effectiveVisibility === 'public');
    return {
      authed,
      persistent: authed ? state.sessionPersistent : false,
      settings: { ...DEFAULT_PUBLIC_SETTINGS },
      categories,
      bookmarks,
      ...(authed
        ? {
            visibilityDefaults: {
              defaultCategoryVisibility: 'public',
              defaultBookmarkVisibility: 'public',
            },
          }
        : {}),
    };
  }

  const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input), 'https://nav.example.com');
    const method = (init?.method ?? 'GET').toUpperCase();

    if (!state.online) {
      throw new TypeError('Failed to fetch');
    }

    if (url.pathname === '/api/v1/auth/login' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        password?: string;
        persistent?: boolean;
      };
      if (body.password !== 'secret') {
        return jsonResponse({ error: { code: 'unauthorized', message: '密码错误' } }, 401, false);
      }
      state.sessionAuthed = true;
      state.sessionPersistent = body.persistent === true;
      state.sessionRevoked = false;
      return jsonResponse({ ok: true }, 200, true);
    }

    if (url.pathname === '/api/v1/auth/logout' && method === 'POST') {
      state.sessionAuthed = false;
      state.sessionPersistent = false;
      return jsonResponse({ ok: true }, 200, false);
    }

    if (url.pathname === '/api/v1/auth/me' && method === 'GET') {
      if (state.sessionAuthed && !state.sessionRevoked) {
        return jsonResponse({ ok: true }, 200, true);
      }
      state.sessionAuthed = false;
      state.sessionPersistent = false;
      return jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401, false);
    }

    if (url.pathname === '/api/v1/snapshot' && method === 'GET') {
      const authed = state.sessionAuthed && !state.sessionRevoked;
      if (state.sessionRevoked) {
        state.sessionAuthed = false;
        state.sessionPersistent = false;
      }
      return jsonResponse(snapshotFor(authed), 200, authed);
    }

    const deleteMatch = url.pathname.match(/^\/api\/v1\/bookmarks\/(\d+)$/);
    if (deleteMatch && method === 'DELETE') {
      if (!state.sessionAuthed || state.sessionRevoked) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      const id = Number(deleteMatch[1]);
      state.bookmarks = state.bookmarks.filter((item) => item.id !== id);
      return new Response(null, {
        status: 204,
        headers: { 'X-Nav-Authenticated': 'true' },
      });
    }

    return jsonResponse({ error: { code: 'not_found', message: 'Not found' } }, 404);
  });

  return { state, fetchMock };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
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
  await flushMicrotasks();
  await act(async () => {
    await router.load();
  });
  await flushMicrotasks();
  return app;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(async () => {
  await cleanupAll();
  invalidateApiRequests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('有网时每次聚焦均直连拉取最新整站快照，无 60 秒内存陈旧缓存', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);

  const app = await mountApp('/');
  expect(app.container.textContent).toContain('Cloudflare');
  expect(app.container.textContent).not.toContain('离线模式');

  const initialCalls = fetchMock.mock.calls.filter(([url]) =>
    String(url).includes('/api/v1/snapshot'),
  ).length;

  state.bookmarks = [
    makeBookmark(
      10,
      'Cloudflare V2',
      'https://www.cloudflare.com',
      baseCategories[1],
      'public',
      true,
      0,
    ),
  ];

  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await flushMicrotasks();

  expect(app.container.textContent).toContain('Cloudflare V2');
  const afterCalls = fetchMock.mock.calls.filter(([url]) =>
    String(url).includes('/api/v1/snapshot'),
  ).length;
  expect(afterCalls).toBeGreaterThan(initialCalls);
});

it('访客断网重开后可浏览未访问分类、本地搜索并显示离线模式，恢复网络后刷新回最新数据', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);

  const first = await mountApp('/');
  expect(first.container.textContent).toContain('Cloudflare');
  expect(first.container.textContent).not.toContain('内部控制台');
  await first.cleanup();

  // 断网重开
  state.online = false;
  const offlineApp = await mountApp('/');
  expect(offlineApp.container.textContent).toContain('离线模式');
  expect(offlineApp.container.textContent).toContain('Cloudflare');
  expect(offlineApp.container.textContent).not.toContain('内部控制台');

  // 点击此前未打开的「开发」分类，浏览其子分类「文档」下书签
  await click(buttonWithText(offlineApp.container, '开发'));
  await flushMicrotasks();
  expect(offlineApp.container.textContent).toContain('MDN Docs');

  // 本地站内搜索全部已缓存公开书签
  const searchInput = offlineApp.container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await fill(searchInput, 'Cloudflare');
  expect(offlineApp.container.textContent).toContain('Cloudflare');
  expect(offlineApp.container.textContent).not.toContain('MDN Docs');

  // 恢复网络并触发 online 事件
  state.online = true;
  state.bookmarks = [
    ...state.bookmarks,
    makeBookmark(
      40,
      'Workers New',
      'https://workers.cloudflare.com',
      baseCategories[1],
      'public',
      true,
      1,
    ),
  ];
  await fill(searchInput, '');
  await act(async () => {
    window.dispatchEvent(new Event('online'));
  });
  await flushMicrotasks();

  expect(offlineApp.container.textContent).not.toContain('离线模式');
  await click(buttonWithText(offlineApp.container, '常用'));
  await flushMicrotasks();
  expect(offlineApp.container.textContent).toContain('Workers New');
});

it('管理员勾选「信任此设备」后落盘私有快照，断网重开可浏览和搜索私有书签', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);

  const onlineApp = await mountApp('/login');
  await fill(onlineApp.container.querySelector<HTMLInputElement>('#cabinet-password')!, 'secret');
  await click(onlineApp.container.querySelector<HTMLInputElement>('#cabinet-persistent')!);
  await click(buttonWithText(onlineApp.container, '登录'));
  await flushMicrotasks();

  // 在线可见私有分类
  expect(onlineApp.container.textContent).toContain('私密');
  await click(buttonWithText(onlineApp.container, '私密'));
  await flushMicrotasks();
  expect(onlineApp.container.textContent).toContain('内部控制台');
  await onlineApp.cleanup();

  // 断网重开
  state.online = false;
  const offlineApp = await mountApp('/');
  expect(offlineApp.container.textContent).toContain('离线模式');
  expect(offlineApp.container.textContent).toContain('私密');
  const searchInput = offlineApp.container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await fill(searchInput, '内部控制台');
  expect(offlineApp.container.textContent).toContain('内部控制台');
});

it('管理员未勾选「信任此设备」时绝不落盘任何私有数据', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);

  const onlineApp = await mountApp('/login');
  await fill(onlineApp.container.querySelector<HTMLInputElement>('#cabinet-password')!, 'secret');
  await click(buttonWithText(onlineApp.container, '登录'));
  await flushMicrotasks();

  // 在线可见私有分类，但 IndexedDB private 作用域必须为空
  expect(onlineApp.container.textContent).toContain('私密');
  expect(await snapshotOfflineStorage.read('private')).toBeNull();
  await onlineApp.cleanup();

  // 断网重开绝不可见私有内容
  state.online = false;
  const offlineApp = await mountApp('/');
  expect(offlineApp.container.textContent).not.toContain('私密');
  expect(offlineApp.container.textContent).not.toContain('内部控制台');
});

it('管理员主动退出登录立即清空私有 IndexedDB 快照', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);

  const app = await mountApp('/login');
  await fill(app.container.querySelector<HTMLInputElement>('#cabinet-password')!, 'secret');
  await click(app.container.querySelector<HTMLInputElement>('#cabinet-persistent')!);
  await click(buttonWithText(app.container, '登录'));
  await flushMicrotasks();
  expect(await snapshotOfflineStorage.read('private')).not.toBeNull();

  await click(app.container.querySelector<HTMLButtonElement>('button[aria-label="退出登录"]')!);
  await flushMicrotasks();

  expect(await snapshotOfflineStorage.read('private')).toBeNull();
  expect(app.container.textContent).not.toContain('私密');
  await app.cleanup();

  // 随后断网重开亦不得出现私有内容
  state.online = false;
  const offlineApp = await mountApp('/');
  expect(offlineApp.container.textContent).not.toContain('私密');
  expect(offlineApp.container.textContent).not.toContain('内部控制台');
});

it('会话在其他设备被远程撤销（401）后立即清空私有 IndexedDB 快照', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);

  const app = await mountApp('/login');
  await fill(app.container.querySelector<HTMLInputElement>('#cabinet-password')!, 'secret');
  await click(app.container.querySelector<HTMLInputElement>('#cabinet-persistent')!);
  await click(buttonWithText(app.container, '登录'));
  await flushMicrotasks();
  expect(await snapshotOfflineStorage.read('private')).not.toBeNull();

  // 模拟远程撤销
  state.sessionRevoked = true;
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await flushMicrotasks();

  expect(await snapshotOfflineStorage.read('private')).toBeNull();
  expect(app.container.textContent).not.toContain('私密');
});

it('管理员删除书签后立即同步最新快照并刷新本地离线缓存', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);

  const app = await mountApp('/login');
  await fill(app.container.querySelector<HTMLInputElement>('#cabinet-password')!, 'secret');
  await click(app.container.querySelector<HTMLInputElement>('#cabinet-persistent')!);
  await click(buttonWithText(app.container, '登录'));
  await flushMicrotasks();

  await click(buttonWithText(app.container, '私密'));
  await flushMicrotasks();
  expect(app.container.textContent).toContain('内部控制台');

  // 通过书签卡片菜单执行删除确认
  const menuBtn = app.container.querySelector<HTMLButtonElement>(
    'button[aria-label*="内部控制台"]',
  );
  if (menuBtn) {
    await click(menuBtn);
    await flushMicrotasks();
    const deleteItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('删除'),
    );
    expect(deleteItem).toBeTruthy();
    await act(async () => deleteItem!.click());
    await flushMicrotasks();
    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) =>
      el.textContent?.includes('确认删除'),
    );
    expect(confirmBtn).toBeTruthy();
    await act(async () => confirmBtn!.click());
    await flushMicrotasks();
  } else {
    throw new Error('未找到私有书签操作菜单按钮');
  }

  expect(app.container.textContent).not.toContain('内部控制台');
  const saved = await snapshotOfflineStorage.read('private');
  expect(saved?.payload.bookmarks.some((b) => b.title === '内部控制台')).toBe(false);
  await app.cleanup();

  // 断网重开确认已删除书签不再出现
  state.online = false;
  const offlineApp = await mountApp('/');
  const searchInput = offlineApp.container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await fill(searchInput, '内部控制台');
  expect(offlineApp.container.textContent).toContain('0 项');
  expect(offlineApp.container.textContent).toContain('没有找到匹配的书签');

  const clearBtn = offlineApp.container.querySelector<HTMLButtonElement>(
    'button[aria-label="清除搜索"]',
  )!;
  await click(clearBtn);
  await flushMicrotasks();
  await click(buttonWithText(offlineApp.container, '私密'));
  await flushMicrotasks();
  expect(offlineApp.container.textContent).not.toContain('内部控制台');
});

it('乐观更新书签与分类顺序时中止在途旧刷新请求，避免过期快照覆盖新顺序', async () => {
  const staleCategoryOrder: Category[] = [
    { ...baseCategories[0]!, id: 2, name: '开发', sortOrder: 0 },
    { ...baseCategories[2]!, id: 4, name: '私密', sortOrder: 1 },
  ];
  const staleBookmarkOrder: Bookmark[] = [
    {
      ...makeBookmark(10, 'First', 'https://first.example.com', staleCategoryOrder[0]!),
      sortOrder: 0,
    },
    {
      ...makeBookmark(11, 'Second', 'https://second.example.com', staleCategoryOrder[0]!),
      sortOrder: 1,
    },
  ];
  const makePayload = (): SnapshotPayload => ({
    authed: true,
    persistent: false,
    settings: { ...DEFAULT_PUBLIC_SETTINGS },
    categories: staleCategoryOrder.map((c) => ({ ...c })),
    bookmarks: staleBookmarkOrder.map((b) => ({ ...b })),
  });

  let pendingResolvers: Array<(response: Response) => void> = [];
  let callIndex = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>((_input, init) => {
      callIndex += 1;
      if (callIndex === 1) {
        return Promise.resolve(
          new Response(JSON.stringify(makePayload()), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'X-Nav-Authenticated': 'true' },
          }),
        );
      }
      return new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
        pendingResolvers.push(resolve);
      });
    }),
  );

  resetSnapshot();
  await loadSnapshot({ authed: true });

  // 触发一次在途慢刷新，期间执行乐观书签排序 -> 应中止慢刷新并保持新书签顺序
  const staleBookmarkRefresh = loadSnapshot({ force: true, authed: true });
  applySnapshotBookmarksOrder(2, [11, 10]);
  for (const resolve of pendingResolvers) {
    resolve(
      new Response(JSON.stringify(makePayload()), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Nav-Authenticated': 'true' },
      }),
    );
  }
  pendingResolvers = [];
  await staleBookmarkRefresh;
  expect(getSnapshotStoreState().data?.bookmarks.map((b) => b.id)).toEqual([11, 10]);

  // 再触发一次在途慢刷新，期间执行乐观分类排序 -> 应中止慢刷新并保持新分类顺序
  const staleCategoryRefresh = loadSnapshot({ force: true, authed: true });
  applySnapshotCategoriesOrder(null, [4, 2]);
  for (const resolve of pendingResolvers) {
    resolve(
      new Response(JSON.stringify(makePayload()), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'X-Nav-Authenticated': 'true' },
      }),
    );
  }
  await staleCategoryRefresh;
  expect(getSnapshotStoreState().data?.categories.map((c) => c.id)).toEqual([4, 2]);
  resetSnapshot();
});
