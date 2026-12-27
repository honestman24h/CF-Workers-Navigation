import type {
  Bookmark,
  BookmarkBatchRequest,
  Category,
  SnapshotPayload,
  Visibility,
} from '@shared/api/types';

import { DEFAULT_PUBLIC_SETTINGS } from '@shared';
import { createMemoryHistory } from '@tanstack/react-router';
import { IDBFactory } from 'fake-indexeddb';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { invalidateApiRequests } from '@/api/client';
import App from '@/App';
import { router } from '@/router';

import {
  buttonWithText,
  cleanupAll,
  click,
  fill,
  mount,
  pressKey,
  resetAppRouter,
} from '../../render';

function jsonResponse(body: unknown, status = 200, authed = true) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Nav-Authenticated': String(authed),
    },
  });
}

function normalizeTestUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

function computeEffectiveCategories(categories: Category[]): Category[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  return [...categories]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
    .map((c) => {
      const parent = c.parentId !== null ? byId.get(c.parentId) : undefined;
      const effectiveVisibility: Visibility =
        c.visibility === 'private' || parent?.visibility === 'private' ? 'private' : 'public';
      return { ...c, effectiveVisibility };
    });
}

function createFakeServer() {
  const state = {
    authed: true,
    snapshotRequests: 0,
    batchRequests: [] as BookmarkBatchRequest[],
    batchHandler: null as null | ((payload: BookmarkBatchRequest) => Promise<Response>),
    settings: { ...DEFAULT_PUBLIC_SETTINGS },
    categories: [
      {
        id: 1,
        name: '开发',
        slug: 'dev',
        parentId: null,
        icon: 'code',
        viewMode: 'comfortable' as const,
        sortOrder: 0,
        bookmarkCount: 0,
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
      },
      {
        id: 2,
        name: '前端',
        slug: 'frontend',
        parentId: 1,
        icon: 'layers',
        viewMode: 'comfortable' as const,
        sortOrder: 0,
        bookmarkCount: 0,
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
      },
      {
        id: 3,
        name: '空子分类',
        slug: 'empty-child',
        parentId: 1,
        icon: 'folder',
        viewMode: 'comfortable' as const,
        sortOrder: 1,
        bookmarkCount: 0,
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
      },
      {
        id: 4,
        name: '设计',
        slug: 'design',
        parentId: null,
        icon: 'palette',
        viewMode: 'comfortable' as const,
        sortOrder: 1,
        bookmarkCount: 0,
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
      },
    ] as Category[],
    bookmarks: [
      {
        id: 101,
        title: 'GitHub',
        url: 'https://github.com',
        description: 'Code hosting',
        iconUrl: null,
        categoryId: 1,
        categorySlug: 'dev',
        categoryName: '开发',
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
        sortOrder: 0,
        pinned: true,
        pinnedOrder: 0,
        createdAt: '2026-01-01 00:00:00',
        updatedAt: '2026-01-01 00:00:00',
      },
      {
        id: 102,
        title: 'Cloudflare',
        url: 'https://cloudflare.com',
        description: 'Edge cloud',
        iconUrl: null,
        categoryId: 1,
        categorySlug: 'dev',
        categoryName: '开发',
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
        sortOrder: 1,
        pinned: true,
        pinnedOrder: 1,
        createdAt: '2026-01-02 00:00:00',
        updatedAt: '2026-01-02 00:00:00',
      },
      {
        id: 103,
        title: 'React Docs',
        url: 'https://react.dev',
        description: 'UI library',
        iconUrl: null,
        categoryId: 2,
        categorySlug: 'frontend',
        categoryName: '前端',
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
        sortOrder: 0,
        pinned: false,
        pinnedOrder: null,
        createdAt: '2026-01-03 00:00:00',
        updatedAt: '2026-01-03 00:00:00',
      },
      {
        id: 104,
        title: 'Vite Guide',
        url: 'https://vite.dev',
        description: 'Build tool',
        iconUrl: null,
        categoryId: 2,
        categorySlug: 'frontend',
        categoryName: '前端',
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
        sortOrder: 1,
        pinned: false,
        pinnedOrder: null,
        createdAt: '2026-01-04 00:00:00',
        updatedAt: '2026-01-04 00:00:00',
      },
      {
        id: 105,
        title: 'Figma',
        url: 'https://figma.com',
        description: 'Design tool',
        iconUrl: null,
        categoryId: 4,
        categorySlug: 'design',
        categoryName: '设计',
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
        sortOrder: 0,
        pinned: false,
        pinnedOrder: null,
        createdAt: '2026-01-05 00:00:00',
        updatedAt: '2026-01-05 00:00:00',
      },
      {
        id: 106,
        title: '未分类甲',
        url: 'https://uncat-a.example.com',
        description: 'Inbox A',
        iconUrl: null,
        categoryId: null,
        categorySlug: null,
        categoryName: null,
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
        sortOrder: 0,
        pinned: false,
        pinnedOrder: null,
        createdAt: '2026-01-06 00:00:00',
        updatedAt: '2026-01-06 00:00:00',
      },
      {
        id: 107,
        title: '未分类乙',
        url: 'https://uncat-b.example.com',
        description: 'Inbox B',
        iconUrl: null,
        categoryId: null,
        categorySlug: null,
        categoryName: null,
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
        sortOrder: 1,
        pinned: false,
        pinnedOrder: null,
        createdAt: '2026-01-07 00:00:00',
        updatedAt: '2026-01-07 00:00:00',
      },
    ] as Bookmark[],
  };

  function buildSnapshot(): SnapshotPayload {
    const allCats = computeEffectiveCategories(state.categories);
    const catById = new Map(allCats.map((c) => [c.id, c]));
    const allBms = [...state.bookmarks]
      .sort((a, b) => {
        const aNull = a.categoryId === null ? 1 : 0;
        const bNull = b.categoryId === null ? 1 : 0;
        if (aNull !== bNull) return aNull - bNull;
        if (a.categoryId !== b.categoryId) return (a.categoryId ?? 0) - (b.categoryId ?? 0);
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return a.id - b.id;
      })
      .map((b) => {
        const cat = b.categoryId !== null ? catById.get(b.categoryId) : undefined;
        const effectiveVisibility: Visibility =
          b.visibility === 'private' || cat?.effectiveVisibility === 'private'
            ? 'private'
            : 'public';
        return {
          ...b,
          categorySlug: cat?.slug ?? null,
          categoryName: cat?.name ?? null,
          effectiveVisibility,
        };
      });
    const visibleCats = state.authed
      ? allCats
      : allCats.filter((c) => c.effectiveVisibility === 'public');
    const visibleBms = state.authed
      ? allBms
      : allBms.filter((b) => b.effectiveVisibility === 'public');
    const counts = new Map<number, number>();
    for (const bm of visibleBms) {
      if (bm.categoryId !== null) counts.set(bm.categoryId, (counts.get(bm.categoryId) ?? 0) + 1);
    }
    return {
      authed: state.authed,
      persistent: state.authed,
      settings: { ...state.settings },
      categories: visibleCats.map((c) => ({ ...c, bookmarkCount: counts.get(c.id) ?? 0 })),
      bookmarks: visibleBms,
      ...(state.authed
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

    if (url.pathname === '/api/v1/auth/me' && method === 'GET') {
      return state.authed
        ? jsonResponse({ ok: true }, 200, true)
        : jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401, false);
    }

    if (url.pathname === '/api/v1/auth/logout' && method === 'POST') {
      state.authed = false;
      return new Response(null, { status: 204, headers: { 'X-Nav-Authenticated': 'false' } });
    }

    if (url.pathname === '/api/v1/snapshot' && method === 'GET') {
      state.snapshotRequests += 1;
      return jsonResponse(buildSnapshot(), 200, state.authed);
    }

    if (url.pathname === '/api/v1/settings' && method === 'PUT') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      state.settings = { ...state.settings, ...body } as typeof state.settings;
      return jsonResponse(state.settings);
    }

    const catMatch = url.pathname.match(/^\/api\/v1\/categories\/(\d+)$/);
    if (catMatch && method === 'PUT') {
      const id = Number(catMatch[1]);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const target = state.categories.find((c) => c.id === id);
      if (!target)
        return jsonResponse({ error: { code: 'not_found', message: '分类不存在' } }, 404);
      Object.assign(target, body);
      return jsonResponse(target);
    }

    if (url.pathname === '/api/v1/bookmarks/batch' && method === 'POST') {
      const payload = JSON.parse(String(init?.body ?? '{}')) as BookmarkBatchRequest;
      state.batchRequests.push(payload);
      if (state.batchHandler) {
        return state.batchHandler(payload);
      }
      const uniqueIds = [...new Set(payload.ids)];
      if (payload.action === 'delete') {
        const before = state.bookmarks.length;
        const idSet = new Set(uniqueIds);
        state.bookmarks = state.bookmarks.filter((b) => !idSet.has(b.id));
        const affected = before - state.bookmarks.length;
        return jsonResponse({ affected, skippedMissing: uniqueIds.length - affected });
      }
      if (payload.action === 'visibility') {
        const cats = computeEffectiveCategories(state.categories);
        const catById = new Map(cats.map((c) => [c.id, c]));
        const bmById = new Map(state.bookmarks.map((b) => [b.id, b]));
        let affected = 0;
        let inheritedPrivateCount = 0;
        let skippedMissing = 0;
        for (const id of uniqueIds) {
          const bm = bmById.get(id);
          if (!bm) {
            skippedMissing += 1;
            continue;
          }
          bm.visibility = payload.visibility;
          affected += 1;
          const cat = bm.categoryId !== null ? catById.get(bm.categoryId) : undefined;
          if (payload.visibility === 'public' && cat?.effectiveVisibility === 'private') {
            inheritedPrivateCount += 1;
          }
        }
        return jsonResponse({ affected, inheritedPrivateCount, skippedMissing });
      }
      if (payload.action === 'pin') {
        const bmById = new Map(state.bookmarks.map((b) => [b.id, b]));
        let nextPinnedOrder =
          Math.max(-1, ...state.bookmarks.filter((b) => b.pinned).map((b) => b.pinnedOrder ?? -1)) +
          1;
        let affected = 0;
        let skippedAlreadyPinned = 0;
        let skippedMissing = 0;
        for (const id of uniqueIds) {
          const bm = bmById.get(id);
          if (!bm) {
            skippedMissing += 1;
            continue;
          }
          if (bm.pinned) {
            skippedAlreadyPinned += 1;
            continue;
          }
          bm.pinned = true;
          bm.pinnedOrder = nextPinnedOrder++;
          affected += 1;
        }
        return jsonResponse({ affected, skippedAlreadyPinned, skippedMissing });
      }
      if (payload.action === 'unpin') {
        const bmById = new Map(state.bookmarks.map((b) => [b.id, b]));
        let affected = 0;
        let skippedNotPinned = 0;
        let skippedMissing = 0;
        for (const id of uniqueIds) {
          const bm = bmById.get(id);
          if (!bm) {
            skippedMissing += 1;
            continue;
          }
          if (!bm.pinned) {
            skippedNotPinned += 1;
            continue;
          }
          bm.pinned = false;
          bm.pinnedOrder = null;
          affected += 1;
        }
        return jsonResponse({ affected, skippedNotPinned, skippedMissing });
      }
      if (payload.action === 'move') {
        const cats = computeEffectiveCategories(state.categories);
        const targetCat =
          payload.categoryId !== null ? cats.find((c) => c.id === payload.categoryId) : undefined;
        if (payload.categoryId !== null && !targetCat) {
          return jsonResponse({ error: { code: 'not_found', message: '分类不存在' } }, 404);
        }
        const targetVisibility: Visibility = targetCat?.effectiveVisibility ?? 'public';
        const occupied = new Set(
          state.bookmarks
            .filter((b) => b.categoryId === payload.categoryId)
            .map((b) => normalizeTestUrl(b.url)),
        );
        let nextSortOrder =
          Math.max(
            -1,
            ...state.bookmarks
              .filter((b) => b.categoryId === payload.categoryId)
              .map((b) => b.sortOrder),
          ) + 1;
        let affected = 0;
        let skippedConflicts = 0;
        let skippedMissing = 0;
        const bmById = new Map(state.bookmarks.map((b) => [b.id, b]));
        for (const id of uniqueIds) {
          const bm = bmById.get(id);
          if (!bm) {
            skippedMissing += 1;
            continue;
          }
          if (bm.categoryId === payload.categoryId) continue;
          const norm = normalizeTestUrl(bm.url);
          if (occupied.has(norm)) {
            skippedConflicts += 1;
            continue;
          }
          occupied.add(norm);
          const sourceCat =
            bm.categoryId !== null ? cats.find((c) => c.id === bm.categoryId) : undefined;
          const sourceEffective: Visibility =
            bm.visibility === 'private' || sourceCat?.effectiveVisibility === 'private'
              ? 'private'
              : 'public';
          if (sourceEffective === 'private' && targetVisibility === 'public') {
            bm.visibility = 'private';
          }
          bm.categoryId = payload.categoryId;
          bm.sortOrder = nextSortOrder++;
          affected += 1;
        }
        return jsonResponse({ affected, skippedConflicts, skippedMissing });
      }
    }

    throw new Error(`Unexpected request: ${method} ${url.pathname}${url.search}`);
  });

  return { state, fetchMock };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2500) {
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

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function shiftClick(element: HTMLElement) {
  await act(() => {
    element.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }),
    );
  });
}

async function mountNavApp(
  server: ReturnType<typeof createFakeServer>,
  initialPath = '/',
  readyCheck?: (container: HTMLElement) => boolean,
) {
  vi.stubGlobal('fetch', server.fetchMock);
  router.update({
    context: {
      auth: {
        authed: false,
        offline: false,
        login: async () => {},
        logout: async () => {},
      },
    },
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
  const mounted = await mount(<App />);
  await waitFor(() =>
    readyCheck
      ? readyCheck(mounted.container)
      : Boolean(mounted.container.querySelector('main a[target="_blank"][href]')),
  );
  await act(async () => {
    await router.load();
  });
  return mounted;
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(async () => {
  if (document.body.querySelector('#front-main')) {
    await resetAppRouter(router);
  }
  await cleanupAll();
  invalidateApiRequests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('exposes explicit 选择 toggle on all 4 views for admin and hides it for guest', async () => {
  const server = createFakeServer();
  const { container, cleanup } = await mountNavApp(server, '/');
  const main = container.querySelector('main')!;
  const sidebar = container.querySelector<HTMLElement>('#front-sidebar')!;

  // 1. 常用 view (default landing because pinned bookmarks exist)
  expect(buttonWithText(main, '选择').getAttribute('aria-pressed')).toBe('false');

  // 2. 一级分类页
  await click(buttonWithText(sidebar, '开发'));
  await flush();
  expect(buttonWithText(main, '选择').getAttribute('aria-pressed')).toBe('false');

  // 3. 未分类
  await click(buttonWithText(sidebar, '未分类'));
  await flush();
  expect(buttonWithText(main, '选择').getAttribute('aria-pressed')).toBe('false');

  // 4. 站内搜索结果
  const searchInput = container.querySelector<HTMLInputElement>('input[name="q"]')!;
  await fill(searchInput, 'GitHub');
  await flush();
  expect(buttonWithText(main, '选择').getAttribute('aria-pressed')).toBe('false');

  await cleanup();

  // Guest does not see 选择 toggle
  const guestServer = createFakeServer();
  guestServer.state.authed = false;
  const guestMount = await mountNavApp(guestServer, '/');
  const guestButtons = [...guestMount.container.querySelectorAll('button')].map((b) =>
    b.textContent?.trim(),
  );
  expect(guestButtons).not.toContain('选择');
});

it('enforces strict mutual exclusion between 选择 mode and 排序 mode, and isolates state on view switch', async () => {
  const server = createFakeServer();
  const { container } = await mountNavApp(server, '/?category=dev');
  const main = container.querySelector('main')!;
  const sidebar = container.querySelector<HTMLElement>('#front-sidebar')!;

  // Enter sort mode on direct group
  const sortButtons = [...main.querySelectorAll<HTMLButtonElement>('button')].filter(
    (b) => b.textContent?.trim() === '排序',
  );
  await click(sortButtons[0]!);
  expect(buttonWithText(main, '完成排序').getAttribute('aria-pressed')).toBe('true');

  // Enter selection mode -> automatically exits sort mode
  await click(buttonWithText(main, '选择'));
  expect(buttonWithText(main, '完成选择').getAttribute('aria-pressed')).toBe('true');
  expect(
    [...main.querySelectorAll('button')].some((b) => b.textContent?.trim() === '完成排序'),
  ).toBe(false);

  // Select a card
  const githubBtn = main.querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!;
  await click(githubBtn);
  expect(githubBtn.getAttribute('aria-pressed')).toBe('true');

  // Enter sort mode while in selection mode -> automatically exits selection mode & clears selection
  const sortAgain = [...main.querySelectorAll<HTMLButtonElement>('button')].filter(
    (b) => b.textContent?.trim() === '排序',
  )[0]!;
  await click(sortAgain);
  expect(buttonWithText(main, '完成排序').getAttribute('aria-pressed')).toBe('true');
  expect(buttonWithText(main, '选择').getAttribute('aria-pressed')).toBe('false');

  // Re-enter selection mode, select item, switch left-sidebar root category -> clears selection and exits
  await click(buttonWithText(main, '选择'));
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!);
  expect(
    main
      .querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!
      .getAttribute('aria-pressed'),
  ).toBe('true');

  await click(buttonWithText(sidebar, '设计'));
  await flush();
  expect(buttonWithText(main, '选择').getAttribute('aria-pressed')).toBe('false');
  expect(document.querySelector('[role="toolbar"][aria-label="书签批量操作"]')).toBeNull();
});

it('toggles selection in both card and icon views without external links or card menus, supports Shift range and Esc exit', async () => {
  const server = createFakeServer();
  const { container } = await mountNavApp(server, '/?category=dev');
  const main = container.querySelector('main')!;

  await click(buttonWithText(main, '选择'));

  // No external bookmark links and no single-card action menus in selection mode
  expect(main.querySelectorAll('a[target="_blank"][href]').length).toBe(0);
  expect(main.querySelectorAll('button[aria-label^="更多操作"]').length).toBe(0);

  // Shift range selection across GitHub (index 0) -> Vite Guide (index 3)
  const cardButtons = [...main.querySelectorAll<HTMLButtonElement>('button[aria-label^="选择 "]')];
  expect(cardButtons.length).toBe(4);
  await click(cardButtons[0]!);
  expect(cardButtons[0]!.getAttribute('aria-pressed')).toBe('true');

  await shiftClick(cardButtons[3]!);
  for (const btn of cardButtons) {
    expect(btn.getAttribute('aria-pressed')).toBe('true');
  }

  // Switch to icon view while staying in selection mode -> cards still selectable without links/menus
  await click(main.querySelector<HTMLButtonElement>('button[aria-label="图标视图"]')!);
  await flush();
  expect(main.querySelectorAll('a[target="_blank"][href]').length).toBe(0);
  expect(main.querySelectorAll('button[aria-label^="更多操作"]').length).toBe(0);
  const iconButtons = [...main.querySelectorAll<HTMLButtonElement>('button[aria-label^="选择 "]')];
  expect(iconButtons.length).toBe(4);
  expect(iconButtons[0]!.getAttribute('aria-pressed')).toBe('true');
  await click(iconButtons[0]!);
  expect(iconButtons[0]!.getAttribute('aria-pressed')).toBe('false');

  // Press Esc with no dialog open -> exits selection mode and clears selection
  await pressKey(window, 'Escape');
  expect(buttonWithText(main, '选择').getAttribute('aria-pressed')).toBe('false');
  expect(main.querySelectorAll('a[target="_blank"][href]').length).toBe(4);
});

it('supports page-level and non-empty group-level select-all in root category view and page-level in flat views', async () => {
  const server = createFakeServer();
  const { container } = await mountNavApp(server, '/?category=dev');
  const main = container.querySelector('main')!;
  const sidebar = container.querySelector<HTMLElement>('#front-sidebar')!;

  await click(buttonWithText(main, '选择'));

  // Empty child category ('空子分类') should NOT render 全选本组
  const groupSelectButtons = [...main.querySelectorAll<HTMLButtonElement>('button')].filter(
    (b) => b.textContent?.trim() === '全选本组',
  );
  expect(groupSelectButtons.map((b) => b.getAttribute('aria-label'))).toEqual([
    '全选本组：直属书签',
    '全选本组：前端',
  ]);

  // Select only 前端 group (2 items)
  await click(main.querySelector<HTMLButtonElement>('button[aria-label="全选本组：前端"]')!);
  expect(
    main.querySelector<HTMLButtonElement>('button[aria-label="取消本组：前端"]'),
  ).not.toBeNull();
  expect(
    main
      .querySelector<HTMLButtonElement>('button[aria-label*="React Docs"]')!
      .getAttribute('aria-pressed'),
  ).toBe('true');
  expect(
    main
      .querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!
      .getAttribute('aria-pressed'),
  ).toBe('false');

  // Select all page (4 items) -> toggles to 取消全选
  await click(buttonWithText(main, '全选本页'));
  expect(buttonWithText(main, '取消全选')).toBeDefined();
  expect(
    [...main.querySelectorAll<HTMLButtonElement>('button[aria-label^="选择 "]')].every(
      (b) => b.getAttribute('aria-pressed') === 'true',
    ),
  ).toBe(true);

  // Deselect all page
  await click(buttonWithText(main, '取消全选'));
  expect(
    [...main.querySelectorAll<HTMLButtonElement>('button[aria-label^="选择 "]')].every(
      (b) => b.getAttribute('aria-pressed') === 'false',
    ),
  ).toBe(true);

  // Flat view (未分类) has 全选本页 / 取消全选
  await click(buttonWithText(sidebar, '未分类'));
  await flush();
  await click(buttonWithText(main, '选择'));
  await click(buttonWithText(main, '全选本页'));
  expect(buttonWithText(main, '取消全选')).toBeDefined();
  expect(
    [...main.querySelectorAll<HTMLButtonElement>('button[aria-label^="选择 "]')].every(
      (b) => b.getAttribute('aria-pressed') === 'true',
    ),
  ).toBe(true);
});

it('warns and disables batch submission when more than 500 bookmarks are selected', async () => {
  const server = createFakeServer();
  server.state.categories = [];
  server.state.bookmarks = Array.from({ length: 505 }, (_, i) => ({
    id: 1000 + i,
    title: `Bulk ${i + 1}`,
    url: `https://bulk-${i + 1}.example.com`,
    description: null,
    iconUrl: null,
    categoryId: null,
    categorySlug: null,
    categoryName: null,
    visibility: 'public' as Visibility,
    effectiveVisibility: 'public' as Visibility,
    sortOrder: i,
    pinned: false,
    pinnedOrder: null,
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
  }));

  const { container } = await mountNavApp(server, '/?category=uncategorized');
  const main = container.querySelector('main')!;

  await click(buttonWithText(main, '选择'));
  await click(buttonWithText(main, '全选本页'));

  const toolbar = document.querySelector<HTMLElement>(
    '[role="toolbar"][aria-label="书签批量操作"]',
  );
  expect(toolbar).not.toBeNull();
  expect(toolbar!.textContent).toContain('505');
  expect(toolbar!.textContent).toContain('500');

  const moveBtn = buttonWithText(toolbar!, '移动分类');
  const publicBtn = buttonWithText(toolbar!, '设为公开');
  const privateBtn = buttonWithText(toolbar!, '设为私有');
  const pinBtn = buttonWithText(toolbar!, '加入常用');
  const unpinBtn = buttonWithText(toolbar!, '移出常用');
  const deleteBtn = buttonWithText(toolbar!, '删除');
  for (const btn of [moveBtn, publicBtn, privateBtn, pinBtn, unpinBtn, deleteBtn]) {
    expect(btn.disabled || btn.getAttribute('aria-disabled') === 'true').toBe(true);
  }
  expect(server.state.batchRequests).toHaveLength(0);
});

it('completes batch move flow with CategoryTreeSelect (including 未分类), conflict summary toast, and snapshot refresh', async () => {
  const server = createFakeServer();
  // Seed a duplicate URL in target category 设计 (id: 4) to trigger conflict skip
  server.state.bookmarks.push({
    id: 199,
    title: 'Existing GitHub In Design',
    url: 'https://github.com/',
    description: null,
    iconUrl: null,
    categoryId: 4,
    categorySlug: 'design',
    categoryName: '设计',
    visibility: 'public',
    effectiveVisibility: 'public',
    sortOrder: 1,
    pinned: false,
    pinnedOrder: null,
    createdAt: '2026-01-08 00:00:00',
    updatedAt: '2026-01-08 00:00:00',
  });

  const { container } = await mountNavApp(server, '/?category=dev');
  const main = container.querySelector('main')!;

  await click(buttonWithText(main, '选择'));
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!);
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="Cloudflare"]')!);

  const toolbar = document.querySelector<HTMLElement>(
    '[role="toolbar"][aria-label="书签批量操作"]',
  )!;
  expect(toolbar.textContent).toContain('已选 2 项');

  // Open Move dialog
  await click(buttonWithText(toolbar, '移动分类'));
  await waitFor(() => Boolean(document.querySelector('[role="dialog"]')));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.textContent).toContain('移动书签到分类');

  // Esc while dialog is open should NOT clear selection mode
  await pressKey(window, 'Escape');
  await flush();

  // Open CategoryTreeSelect inside dialog and pick 设计
  const trigger = dialog.querySelector<HTMLButtonElement>('#batch-move-category')!;
  expect(trigger.textContent).toContain('未分类');
  await click(trigger);
  await waitFor(() => Boolean(document.querySelector('[role="tree"]')));

  const treeItems = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  expect(treeItems.some((item) => item.textContent?.includes('未分类'))).toBe(true);
  const designItem = treeItems.find((item) => item.textContent?.includes('设计'))!;
  await click(designItem);
  await flush();

  const beforeRefresh = server.state.snapshotRequests;
  await click(buttonWithText(dialog, '确认移动'));
  await waitFor(() => server.state.snapshotRequests > beforeRefresh);
  await flush();

  expect(server.state.batchRequests).toEqual([{ action: 'move', ids: [101, 102], categoryId: 4 }]);
  // Toast summarizes moved (1) and skipped conflicts (1)
  expect(document.body.textContent).toContain('已移动 1 条书签');
  expect(document.body.textContent).toContain('跳过 1 条重复网址');
  // Floating bar closed after selection cleared
  expect(document.querySelector('[role="toolbar"][aria-label="书签批量操作"]')).toBeNull();
  // Cloudflare moved out of dev, GitHub stayed because of conflict
  expect(main.textContent).toContain('GitHub');
  expect(main.textContent).not.toContain('Cloudflare');
});

it('hides 删除 in 常用 view, supports batch hard delete with confirmation in non-common views, and clears via 取消选择', async () => {
  const server = createFakeServer();
  const { container } = await mountNavApp(server, '/');
  const main = container.querySelector('main')!;
  const sidebar = container.querySelector<HTMLElement>('#front-sidebar')!;

  // In 常用 view: select item -> floating bar shows 移动分类 & 取消选择, HIDES 删除
  await click(buttonWithText(main, '选择'));
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!);
  const commonBar = document.querySelector<HTMLElement>(
    '[role="toolbar"][aria-label="书签批量操作"]',
  )!;
  expect(buttonWithText(commonBar, '移动分类')).toBeDefined();
  expect(buttonWithText(commonBar, '取消选择')).toBeDefined();
  expect(
    [...commonBar.querySelectorAll('button')].some((b) => b.textContent?.trim() === '删除'),
  ).toBe(false);

  // Clicking 取消选择 clears selection and hides floating bar
  await click(buttonWithText(commonBar, '取消选择'));
  expect(document.querySelector('[role="toolbar"][aria-label="书签批量操作"]')).toBeNull();

  // Switch to 未分类: select both items -> 删除 opens confirm dialog -> confirm deletes
  await click(buttonWithText(sidebar, '未分类'));
  await flush();
  await click(buttonWithText(main, '选择'));
  await click(buttonWithText(main, '全选本页'));

  const uncatBar = document.querySelector<HTMLElement>(
    '[role="toolbar"][aria-label="书签批量操作"]',
  )!;
  await click(buttonWithText(uncatBar, '删除'));
  await waitFor(() => Boolean(document.querySelector('[role="alertdialog"]')));
  const alertDialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
  expect(alertDialog.textContent).toContain('2');

  const beforeRefresh = server.state.snapshotRequests;
  await click(buttonWithText(alertDialog, '确认删除'));
  await waitFor(() => server.state.snapshotRequests > beforeRefresh);
  await flush();

  expect(server.state.batchRequests).toEqual([{ action: 'delete', ids: [106, 107] }]);
  expect(document.body.textContent).toContain('已删除 2 条书签');
  expect(main.querySelectorAll('button[aria-label^="选择 "]').length).toBe(0);
  expect(document.querySelector('[role="toolbar"][aria-label="书签批量操作"]')).toBeNull();
});

it('prevents duplicate submission while in flight and handles unmount mid-request safely', async () => {
  const server = createFakeServer();
  let resolveBatch!: (res: Response) => void;
  server.state.batchHandler = () =>
    new Promise<Response>((resolve) => {
      resolveBatch = resolve;
    });

  const mounted = await mountNavApp(server, '/?category=uncategorized');
  const main = mounted.container.querySelector('main')!;
  await click(buttonWithText(main, '选择'));
  await click(buttonWithText(main, '全选本页'));
  const bar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="书签批量操作"]')!;
  await click(buttonWithText(bar, '删除'));
  await waitFor(() => Boolean(document.querySelector('[role="alertdialog"]')));
  const confirmBtn = buttonWithText(document.querySelector('[role="alertdialog"]')!, '确认删除');
  await click(confirmBtn);
  // Click again while busy -> ignored, only 1 request issued
  await click(confirmBtn);
  expect(server.state.batchRequests).toHaveLength(1);
  expect(confirmBtn.disabled).toBe(true);

  const snapshotsBeforeUnmount = server.state.snapshotRequests;
  // Unmount mid-flight, then resolve -> must not throw, refresh snapshot, or emit toast
  await mounted.cleanup();
  await act(async () => {
    resolveBatch(jsonResponse({ affected: 2, skippedMissing: 0 }));
    await Promise.resolve();
  });
  expect(server.state.snapshotRequests).toBe(snapshotsBeforeUnmount);
  expect(document.body.textContent).not.toContain('已删除 2 条书签');
});

it('silently ignores AbortError during batch operation without showing an error toast', async () => {
  const server = createFakeServer();
  server.state.batchHandler = () => Promise.reject(new DOMException('Aborted', 'AbortError'));
  const { container } = await mountNavApp(server, '/?category=uncategorized');
  const main = container.querySelector('main')!;
  await click(buttonWithText(main, '选择'));
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="未分类甲"]')!);
  const bar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="书签批量操作"]')!;
  await click(buttonWithText(bar, '删除'));
  await waitFor(() => Boolean(document.querySelector('[role="alertdialog"]')));
  await click(buttonWithText(document.querySelector('[role="alertdialog"]')!, '确认删除'));
  await flush();
  expect(document.body.textContent).not.toContain('批量删除失败');
  expect(document.body.textContent).not.toContain('Aborted');
});

it('triggers unauthorized logout when batch request returns 401', async () => {
  const server = createFakeServer();
  server.state.batchHandler = () =>
    Promise.resolve(
      new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'unauthorized' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  const { container } = await mountNavApp(server, '/?category=uncategorized');
  const main = container.querySelector('main')!;
  await click(buttonWithText(main, '选择'));
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="未分类甲"]')!);
  const bar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="书签批量操作"]')!;
  await click(buttonWithText(bar, '删除'));
  await waitFor(() => Boolean(document.querySelector('[role="alertdialog"]')));
  await click(buttonWithText(document.querySelector('[role="alertdialog"]')!, '确认删除'));
  await waitFor(() => server.state.authed === false);
  await flush();
  expect(server.state.authed).toBe(false);
  expect(container.querySelector('button[aria-label="管理员登录"]')).not.toBeNull();
  expect(document.querySelector('[role="toolbar"][aria-label="书签批量操作"]')).toBeNull();
});

it('supports batch visibility public/private and reports inheritedPrivateCount when setting public under private category', async () => {
  const server = createFakeServer();
  // Make child category 前端 (id: 2) private and its bookmarks + GitHub private
  server.state.categories.find((c) => c.id === 2)!.visibility = 'private';
  server.state.bookmarks.find((b) => b.id === 101)!.visibility = 'private';
  server.state.bookmarks.find((b) => b.id === 103)!.visibility = 'private';

  const { container } = await mountNavApp(server, '/?category=dev');
  const main = container.querySelector('main')!;

  await click(buttonWithText(main, '选择'));
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!);
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="React Docs"]')!);

  const toolbar = document.querySelector<HTMLElement>(
    '[role="toolbar"][aria-label="书签批量操作"]',
  )!;
  const beforePublicRefresh = server.state.snapshotRequests;
  await click(buttonWithText(toolbar, '设为公开'));
  await waitFor(() => server.state.snapshotRequests > beforePublicRefresh);
  await flush();

  expect(server.state.batchRequests).toEqual([
    { action: 'visibility', ids: [101, 103], visibility: 'public' },
  ]);
  expect(document.body.textContent).toContain('已将 2 条书签设为公开');
  expect(document.body.textContent).toContain('1 条');
  expect(document.body.textContent).toContain('私有');
  expect(document.querySelector('[role="toolbar"][aria-label="书签批量操作"]')).toBeNull();

  // Batch set private
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!);
  const toolbar2 = document.querySelector<HTMLElement>(
    '[role="toolbar"][aria-label="书签批量操作"]',
  )!;
  const beforePrivateRefresh = server.state.snapshotRequests;
  await click(buttonWithText(toolbar2, '设为私有'));
  await waitFor(() => server.state.snapshotRequests > beforePrivateRefresh);
  await flush();

  expect(server.state.batchRequests[1]).toEqual({
    action: 'visibility',
    ids: [101],
    visibility: 'private',
  });
  expect(document.body.textContent).toContain('已将 1 条书签设为私有');
});

it('shows distinct 加入常用 and 移出常用 buttons in non-common view with state-aware disabling and mixed idempotent feedback', async () => {
  const server = createFakeServer();
  const { container } = await mountNavApp(server, '/?category=dev');
  const main = container.querySelector('main')!;

  await click(buttonWithText(main, '选择'));

  // Select only pinned GitHub -> 加入常用 disabled, 移出常用 enabled
  const githubBtn = main.querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!;
  const reactBtn = main.querySelector<HTMLButtonElement>('button[aria-label*="React Docs"]')!;
  const viteBtn = main.querySelector<HTMLButtonElement>('button[aria-label*="Vite Guide"]')!;

  await click(githubBtn);
  let toolbar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="书签批量操作"]')!;
  expect(buttonWithText(toolbar, '加入常用').disabled).toBe(true);
  expect(buttonWithText(toolbar, '移出常用').disabled).toBe(false);

  // Switch to only unpinned React Docs -> 加入常用 enabled, 移出常用 disabled
  await click(githubBtn);
  await click(reactBtn);
  toolbar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="书签批量操作"]')!;
  expect(buttonWithText(toolbar, '加入常用').disabled).toBe(false);
  expect(buttonWithText(toolbar, '移出常用').disabled).toBe(true);

  // Add pinned GitHub for mixed selection -> both enabled
  await click(githubBtn);
  expect(buttonWithText(toolbar, '加入常用').disabled).toBe(false);
  expect(buttonWithText(toolbar, '移出常用').disabled).toBe(false);

  // Batch pin mixed selection [101 (pinned), 103 (unpinned)]
  const beforePinRefresh = server.state.snapshotRequests;
  await click(buttonWithText(toolbar, '加入常用'));
  await waitFor(() => server.state.snapshotRequests > beforePinRefresh);
  await flush();

  expect(server.state.batchRequests[0]).toEqual({ action: 'pin', ids: [101, 103] });
  expect(document.body.textContent).toContain('已将 1 条书签加入常用');
  expect(document.body.textContent).toContain('跳过 1 条已在常用中');

  // Batch unpin mixed selection [101 (pinned), 104 (unpinned)]
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!);
  await click(viteBtn);
  toolbar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="书签批量操作"]')!;
  const beforeUnpinRefresh = server.state.snapshotRequests;
  await click(buttonWithText(toolbar, '移出常用'));
  await waitFor(() => server.state.snapshotRequests > beforeUnpinRefresh);
  await flush();

  expect(server.state.batchRequests[1]).toEqual({ action: 'unpin', ids: [101, 104] });
  expect(document.body.textContent).toContain('已将 1 条书签移出常用');
  expect(document.body.textContent).toContain('跳过 1 条未在常用中');
  // Original GitHub bookmark still exists in 开发 view
  expect(main.textContent).toContain('GitHub');
});

it('shows only 移出常用 (no 加入常用 and no 删除) in 常用 view and unpins without deleting original bookmark', async () => {
  const server = createFakeServer();
  const { container } = await mountNavApp(server, '/');
  const main = container.querySelector('main')!;
  const sidebar = container.querySelector<HTMLElement>('#front-sidebar')!;

  await click(buttonWithText(main, '选择'));
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!);

  const toolbar = document.querySelector<HTMLElement>(
    '[role="toolbar"][aria-label="书签批量操作"]',
  )!;
  const labels = [...toolbar.querySelectorAll('button')].map((b) => b.textContent?.trim());
  expect(labels).toContain('移出常用');
  expect(labels).toContain('移动分类');
  expect(labels).toContain('设为公开');
  expect(labels).toContain('设为私有');
  expect(labels).not.toContain('加入常用');
  expect(labels).not.toContain('删除');

  const beforeRefresh = server.state.snapshotRequests;
  await click(buttonWithText(toolbar, '移出常用'));
  await waitFor(() => server.state.snapshotRequests > beforeRefresh);
  await flush();

  expect(server.state.batchRequests).toEqual([{ action: 'unpin', ids: [101] }]);
  expect(document.body.textContent).toContain('已将 1 条书签移出常用');
  expect(main.textContent).not.toContain('GitHub');
  expect(main.textContent).toContain('Cloudflare');

  // Switch to 开发 category to verify original GitHub bookmark was NOT deleted
  await click(buttonWithText(sidebar, '开发'));
  await flush();
  expect(main.textContent).toContain('GitHub');
});

it('prunes stale selection when search query changes so hidden items never ghost-revive', async () => {
  const server = createFakeServer();
  server.state.bookmarks.push(
    {
      id: 201,
      title: 'Alpha Docs',
      url: 'https://alpha.example.com',
      description: 'Alpha item',
      iconUrl: null,
      categoryId: 1,
      categorySlug: 'dev',
      categoryName: '开发',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 2,
      pinned: false,
      pinnedOrder: null,
      createdAt: '2026-01-08 00:00:00',
      updatedAt: '2026-01-08 00:00:00',
    },
    {
      id: 202,
      title: 'Beta Guide',
      url: 'https://beta.example.com',
      description: 'Beta item',
      iconUrl: null,
      categoryId: 1,
      categorySlug: 'dev',
      categoryName: '开发',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 3,
      pinned: false,
      pinnedOrder: null,
      createdAt: '2026-01-09 00:00:00',
      updatedAt: '2026-01-09 00:00:00',
    },
  );

  const { container } = await mountNavApp(server, '/');
  const main = container.querySelector('main')!;
  const searchInput = container.querySelector<HTMLInputElement>('input[name="q"]')!;

  // 1. Search "Alpha", enter selection mode and select Alpha Docs
  await fill(searchInput, 'Alpha');
  await flush();
  await click(buttonWithText(main, '选择'));
  const alphaBtn = main.querySelector<HTMLButtonElement>('button[aria-label*="Alpha Docs"]')!;
  await click(alphaBtn);
  expect(alphaBtn.getAttribute('aria-pressed')).toBe('true');

  // 2. Change query to "Beta" (Alpha Docs becomes hidden)
  await fill(searchInput, 'Beta');
  await flush();
  expect(main.querySelector('button[aria-label*="Alpha Docs"]')).toBeNull();
  expect(document.querySelector('[role="toolbar"][aria-label="书签批量操作"]')).toBeNull();

  // 3. Change query to "a" (matches both Alpha Docs and Beta Guide) -> Alpha Docs must NOT revive
  await fill(searchInput, 'a');
  await flush();
  const alphaAgain = main.querySelector<HTMLButtonElement>('button[aria-label*="Alpha Docs"]')!;
  expect(alphaAgain.getAttribute('aria-pressed')).toBe('false');
  expect(document.querySelector('[role="toolbar"][aria-label="书签批量操作"]')).toBeNull();
});

it('renders valid phrasing markup inside selection buttons, folds visible category badge into aria-label, and avoids title on pointer-events-none compact private badges', async () => {
  const server = createFakeServer();
  server.state.bookmarks.find((b) => b.id === 101)!.visibility = 'private';
  server.state.bookmarks.find((b) => b.id === 103)!.pinned = true;
  server.state.bookmarks.find((b) => b.id === 103)!.pinnedOrder = 2;

  const { container } = await mountNavApp(server, '/');
  const main = container.querySelector('main')!;

  // In 常用 view (card view), enter selection mode
  await click(buttonWithText(main, '选择'));
  const reactSelectBtn = main.querySelector<HTMLButtonElement>('button[aria-label*="React Docs"]')!;
  // Valid HTML button content model: no block-level <div> descendants inside <button>
  expect(reactSelectBtn.querySelector('div')).toBeNull();
  // Visible category badge ("开发 / 前端") must be included in button's accessible name
  expect(reactSelectBtn.getAttribute('aria-label')).toContain('开发 / 前端');
  // No redundant title attributes on inner nodes masked by button aria-label
  expect(reactSelectBtn.querySelectorAll('[title]').length).toBe(0);

  // Exit selection mode, switch to icon view and enter sort mode -> compact branch renders private badge without title
  await click(buttonWithText(main, '完成选择'));
  await click(main.querySelector<HTMLButtonElement>('button[aria-label="图标视图"]')!);
  await flush();
  await click(buttonWithText(main, '排序'));
  const hiddenBadgesWithTitle = main.querySelectorAll('[aria-hidden="true"][title]');
  expect(hiddenBadgesWithTitle.length).toBe(0);
});

it('resets disappeared target category on 404 refresh and closes move dialog via live gating when selected bookmarks disappear on 409 refresh', async () => {
  const server = createFakeServer();
  const { container } = await mountNavApp(server, '/?category=dev');
  const main = container.querySelector('main')!;

  await click(buttonWithText(main, '选择'));
  await click(main.querySelector<HTMLButtonElement>('button[aria-label*="GitHub"]')!);

  const toolbar = document.querySelector<HTMLElement>(
    '[role="toolbar"][aria-label="书签批量操作"]',
  )!;
  await click(buttonWithText(toolbar, '移动分类'));
  await waitFor(() => Boolean(document.querySelector('[role="dialog"]')));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;

  // Select target category 设计 (id: 4)
  const trigger = dialog.querySelector<HTMLButtonElement>('#batch-move-category')!;
  await click(trigger);
  await waitFor(() => Boolean(document.querySelector('[role="tree"]')));
  const designItem = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) =>
    item.textContent?.includes('设计'),
  )!;
  await click(designItem);
  await flush();
  expect(trigger.textContent).toContain('设计');

  // Simulate another device deleting 设计 (id: 4) before submit -> server returns 404
  server.state.categories = server.state.categories.filter((c) => c.id !== 4);
  const before404Refresh = server.state.snapshotRequests;
  await click(buttonWithText(dialog, '确认移动'));
  await waitFor(() => server.state.snapshotRequests > before404Refresh);
  await flush();

  const findMoveDialog = () =>
    [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((el) =>
      el.textContent?.includes('移动书签到分类'),
    );

  // Dialog remains open because GitHub is still selected, and targetCategoryId auto-resets to 未分类
  expect(findMoveDialog()).toBeDefined();
  expect(document.querySelector<HTMLButtonElement>('#batch-move-category')?.textContent).toContain(
    '未分类',
  );

  // Next, simulate 409 conflict where selected bookmark was concurrently deleted on server -> snapshot refresh empties selectedIds -> dialog auto-closes
  server.state.batchHandler = async () => {
    server.state.bookmarks = server.state.bookmarks.filter((b) => b.id !== 101);
    return jsonResponse(
      { error: { code: 'conflict', message: '目标分类中存在并发新增的重复网址，请刷新后重试' } },
      409,
    );
  };
  const before409Refresh = server.state.snapshotRequests;
  await click(buttonWithText(findMoveDialog()!, '确认移动'));
  await waitFor(() => server.state.snapshotRequests > before409Refresh);
  await flush();

  expect(findMoveDialog()).toBeUndefined();
});
