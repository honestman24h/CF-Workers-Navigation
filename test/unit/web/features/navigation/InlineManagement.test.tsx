import type { Bookmark, Category, SnapshotPayload, Visibility } from '@shared/api/types';

import { DEFAULT_PUBLIC_SETTINGS } from '@shared';
import { createMemoryHistory } from '@tanstack/react-router';
import { IDBFactory } from 'fake-indexeddb';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { invalidateApiRequests } from '@/api/client';
import App from '@/App';
import { router } from '@/router';

import { buttonWithText, cleanupAll, click, fill, mount, resetAppRouter } from '../../render';

function jsonResponse(body: unknown, status = 200, authed = true) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Nav-Authenticated': String(authed),
    },
  });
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
  let nextCategoryId = 10;
  let nextBookmarkId = 100;
  const state = {
    authed: true,
    snapshotRequests: 0,
    settings: { ...DEFAULT_PUBLIC_SETTINGS },
    settingsPutHandler: null as null | ((body: Record<string, unknown>) => Promise<Response>),
    lastSettingsUpdateBody: null as Record<string, unknown> | null,
    lastBookmarkCreateBody: null as Record<string, unknown> | null,
    lastBookmarkUpdateBody: null as Record<string, unknown> | null,
    lastBookmarkUpdateId: null as number | null,
    lastDeletedBookmarkId: null as number | null,
    lastCategoryCreateBody: null as Record<string, unknown> | null,
    lastCategoryUpdateBody: null as Record<string, unknown> | null,
    lastBookmarksReorderIds: null as number[] | null,
    lastPinnedReorderIds: null as number[] | null,
    pinnedReorderHandler: null as null | ((ids: number[]) => Promise<Response>),
    lastCategoriesReorderIds: null as number[] | null,
    // 过渡期后端快照仍包含旧 systemKey='common' 分类，验证前端自动过滤避免重复入口
    categories: [
      {
        id: 1,
        name: '常用',
        slug: 'common',
        parentId: null,
        icon: 'star',
        viewMode: 'comfortable' as const,
        sortOrder: 0,
        systemKey: 'common' as const,
        bookmarkCount: 0,
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
      },
      {
        id: 2,
        name: '私密',
        slug: 'secret',
        parentId: null,
        icon: 'folder',
        viewMode: 'comfortable' as const,
        sortOrder: 1,
        bookmarkCount: 1,
        visibility: 'private' as Visibility,
        effectiveVisibility: 'private' as Visibility,
      },
      {
        id: 3,
        name: '工作',
        slug: 'work',
        parentId: null,
        icon: 'briefcase',
        viewMode: 'comfortable' as const,
        sortOrder: 2,
        bookmarkCount: 1,
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
      },
    ] as Category[],
    bookmarks: [
      {
        id: 10,
        title: 'Cloudflare',
        url: 'https://cloudflare.com',
        description: 'Edge cloud',
        iconUrl: null,
        categoryId: 3,
        categorySlug: 'work',
        categoryName: '工作',
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
        sortOrder: 0,
        pinned: true,
        pinnedOrder: 0,
        createdAt: '2026-01-01 00:00:00',
        updatedAt: '2026-01-01 00:00:00',
      },
      {
        id: 11,
        title: '内网面板',
        url: 'https://panel.internal',
        description: 'Private panel',
        iconUrl: null,
        categoryId: 2,
        categorySlug: 'secret',
        categoryName: '私密',
        visibility: 'public' as Visibility,
        effectiveVisibility: 'private' as Visibility,
        sortOrder: 0,
        pinned: false,
        pinnedOrder: null,
        createdAt: '2026-01-01 00:00:00',
        updatedAt: '2026-01-01 00:00:00',
      },
    ] as Bookmark[],
  };

  function nextPinnedOrder(): number {
    let max = -1;
    for (const bm of state.bookmarks) {
      if (bm.pinned && bm.pinnedOrder !== null && bm.pinnedOrder > max) {
        max = bm.pinnedOrder;
      }
    }
    return max + 1;
  }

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
    const parseBody = () => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

    if (url.pathname === '/api/v1/auth/me' && method === 'GET') {
      return state.authed
        ? jsonResponse({ ok: true }, 200, true)
        : jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401, false);
    }

    if (url.pathname === '/api/v1/snapshot' && method === 'GET') {
      state.snapshotRequests += 1;
      return jsonResponse(buildSnapshot(), 200, state.authed);
    }

    if (url.pathname === '/api/v1/bookmarks/metadata' && method === 'GET') {
      const targetUrl = url.searchParams.get('url') ?? '';
      return jsonResponse({
        url: targetUrl,
        title: '抓取标题',
        description: '抓取简介',
        iconUrl: 'https://example.com/auto.png',
        iconProxyUrl: null,
        keywords: [],
        language: 'zh',
        partial: true,
        metadata: {
          page_url: targetUrl,
          canonical_url: targetUrl,
          keywords: [],
          language: 'zh',
          open_graph: {},
        },
      });
    }

    if (url.pathname === '/api/v1/bookmarks' && method === 'POST') {
      const body = parseBody();
      state.lastBookmarkCreateBody = body;
      const pinned = body.pinned === true;
      const created: Bookmark = {
        id: nextBookmarkId++,
        title: String(body.title),
        url: String(body.url),
        description: (body.description as string | null | undefined) ?? null,
        iconUrl: (body.iconUrl as string | null | undefined) ?? null,
        categoryId: (body.categoryId as number | null | undefined) ?? null,
        categorySlug: null,
        categoryName: null,
        visibility: (body.visibility as Visibility | undefined) ?? 'public',
        effectiveVisibility: (body.visibility as Visibility | undefined) ?? 'public',
        sortOrder: state.bookmarks.length,
        pinned,
        pinnedOrder: pinned ? nextPinnedOrder() : null,
        createdAt: '2026-01-01 00:00:00',
        updatedAt: '2026-01-01 00:00:00',
      };
      state.bookmarks.push(created);
      return jsonResponse(created, 201);
    }

    const bmMatch = url.pathname.match(/^\/api\/v1\/bookmarks\/(\d+)$/);
    if (bmMatch && method === 'DELETE') {
      const id = Number(bmMatch[1]);
      state.lastDeletedBookmarkId = id;
      const exists = state.bookmarks.some((b) => b.id === id);
      if (!exists) return jsonResponse({ error: { code: 'not_found', message: '404' } }, 404);
      state.bookmarks = state.bookmarks.filter((b) => b.id !== id);
      return new Response(null, { status: 204, headers: { 'X-Nav-Authenticated': 'true' } });
    }
    if (bmMatch && method === 'PUT') {
      const id = Number(bmMatch[1]);
      const body = parseBody();
      state.lastBookmarkUpdateId = id;
      state.lastBookmarkUpdateBody = body;
      const target = state.bookmarks.find((b) => b.id === id);
      if (!target) return jsonResponse({ error: { code: 'not_found', message: '404' } }, 404);
      const cats = computeEffectiveCategories(state.categories);
      const oldCat =
        target.categoryId !== null ? cats.find((c) => c.id === target.categoryId) : undefined;
      const wasEffectivePrivate =
        target.visibility === 'private' || oldCat?.effectiveVisibility === 'private';
      if (body.title !== undefined) target.title = String(body.title);
      if (body.url !== undefined) target.url = String(body.url);
      if (body.description !== undefined) target.description = body.description as string | null;
      if (body.iconUrl !== undefined) target.iconUrl = body.iconUrl as string | null;
      if (body.categoryId !== undefined) {
        target.categoryId = body.categoryId as number | null;
        if (body.visibility === undefined && wasEffectivePrivate) {
          target.visibility = 'private';
        }
      }
      if (body.visibility !== undefined) {
        target.visibility = body.visibility as Visibility;
      }
      if (body.pinned !== undefined) {
        if (body.pinned === true) {
          if (!target.pinned || target.pinnedOrder === null) {
            target.pinnedOrder = nextPinnedOrder();
          }
          target.pinned = true;
        } else {
          target.pinned = false;
          target.pinnedOrder = null;
        }
      }
      return jsonResponse(target, 200);
    }

    if (url.pathname === '/api/v1/bookmarks/reorder' && method === 'POST') {
      const body = parseBody();
      const ids = (body.ids as number[]) ?? [];
      state.lastBookmarksReorderIds = ids;
      ids.forEach((id, idx) => {
        const bm = state.bookmarks.find((item) => item.id === id);
        if (bm) bm.sortOrder = idx;
      });
      return new Response(null, { status: 204, headers: { 'X-Nav-Authenticated': 'true' } });
    }

    if (url.pathname === '/api/v1/bookmarks/pinned/reorder' && method === 'POST') {
      const body = parseBody();
      const ids = (body.ids as number[]) ?? [];
      state.lastPinnedReorderIds = ids;
      if (state.pinnedReorderHandler) {
        return state.pinnedReorderHandler(ids);
      }
      for (const id of ids) {
        const bm = state.bookmarks.find((item) => item.id === id);
        if (!bm) {
          return jsonResponse({ error: { code: 'not_found', message: '某些书签不存在' } }, 404);
        }
        if (!bm.pinned) {
          return jsonResponse(
            { error: { code: 'validation_error', message: '只能对已加入常用的书签排序' } },
            400,
          );
        }
      }
      ids.forEach((id, idx) => {
        const bm = state.bookmarks.find((item) => item.id === id);
        if (bm) bm.pinnedOrder = idx;
      });
      return new Response(null, { status: 204, headers: { 'X-Nav-Authenticated': 'true' } });
    }

    if (url.pathname === '/api/v1/categories' && method === 'POST') {
      const body = parseBody();
      state.lastCategoryCreateBody = body;
      const name = String(body.name);
      const created: Category = {
        id: nextCategoryId++,
        name,
        slug: `cat-${nextCategoryId}`,
        parentId: (body.parentId as number | null | undefined) ?? null,
        icon: (body.icon as string | null | undefined) ?? 'folder',
        sortOrder: state.categories.filter(
          (c) => c.parentId === ((body.parentId as number | null) ?? null),
        ).length,
        bookmarkCount: 0,
        visibility: (body.visibility as Visibility | undefined) ?? 'public',
        effectiveVisibility: (body.visibility as Visibility | undefined) ?? 'public',
      };
      state.categories.push(created);
      return jsonResponse(created, 201);
    }

    const catMatch = url.pathname.match(/^\/api\/v1\/categories\/(\d+)$/);
    if (catMatch && method === 'PUT') {
      const id = Number(catMatch[1]);
      const body = parseBody();
      state.lastCategoryUpdateBody = body;
      const target = state.categories.find((c) => c.id === id);
      if (!target) return jsonResponse({ error: { code: 'not_found', message: '404' } }, 404);
      if (body.name !== undefined) target.name = String(body.name);
      if (body.icon !== undefined) target.icon = body.icon as string | null;
      if (body.viewMode !== undefined) target.viewMode = body.viewMode as 'comfortable' | 'compact';
      if (body.parentId !== undefined) target.parentId = body.parentId as number | null;
      if (body.visibility !== undefined) target.visibility = body.visibility as Visibility;
      return jsonResponse(target, 200);
    }

    if (url.pathname === '/api/v1/settings' && method === 'PUT') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'Unauthorized' } },
          401,
          false,
        );
      }
      const body = parseBody();
      state.lastSettingsUpdateBody = body;
      if (state.settingsPutHandler) {
        return state.settingsPutHandler(body);
      }
      if (body.commonViewMode !== undefined) {
        state.settings.commonViewMode = body.commonViewMode as 'comfortable' | 'compact';
      }
      if (body.uncategorizedViewMode !== undefined) {
        state.settings.uncategorizedViewMode = body.uncategorizedViewMode as
          | 'comfortable'
          | 'compact';
      }
      return jsonResponse(
        {
          ...state.settings,
          defaultCategoryVisibility: 'public',
          defaultBookmarkVisibility: 'public',
          faviconProxyEnabled: true,
        },
        200,
      );
    }

    if (catMatch && method === 'DELETE') {
      const id = Number(catMatch[1]);
      const target = state.categories.find((c) => c.id === id);
      if (!target) return jsonResponse({ error: { code: 'not_found', message: '404' } }, 404);
      if (target.systemKey === 'common') {
        return jsonResponse(
          { error: { code: 'validation_error', message: '「常用」为系统保留分类，不支持删除' } },
          400,
        );
      }
      const hasChildren = state.categories.some((c) => c.parentId === id);
      const hasBookmarks = state.bookmarks.some((b) => b.categoryId === id);
      if (hasChildren || hasBookmarks) {
        return jsonResponse(
          { error: { code: 'conflict', message: '请先移走或删除该分类下的内容后再删除分类' } },
          409,
        );
      }
      state.categories = state.categories.filter((c) => c.id !== id);
      return new Response(null, { status: 204, headers: { 'X-Nav-Authenticated': 'true' } });
    }

    if (url.pathname === '/api/v1/categories/reorder' && method === 'POST') {
      const body = parseBody();
      const ids = (body.ids as number[]) ?? [];
      state.lastCategoriesReorderIds = ids;
      ids.forEach((id, idx) => {
        const cat = state.categories.find((item) => item.id === id);
        if (cat) cat.sortOrder = idx;
      });
      return new Response(null, { status: 204, headers: { 'X-Nav-Authenticated': 'true' } });
    }

    return jsonResponse({ error: { code: 'not_found', message: 'Not found' } }, 404);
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

async function openMenuAndClick(
  container: HTMLElement,
  triggerSelector: string,
  matchItem: (el: HTMLElement) => boolean,
) {
  await waitFor(() => {
    const trigger = container.querySelector<HTMLButtonElement>(triggerSelector);
    return Boolean(trigger && !trigger.disabled);
  });
  await click(container.querySelector<HTMLButtonElement>(triggerSelector)!);
  let target: HTMLElement | undefined;
  await waitFor(() => {
    target = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(matchItem);
    return Boolean(target);
  });
  await click(target!);
}

async function mountHome(initialPath = '/', readyCheck?: (container: HTMLElement) => boolean) {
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
  const app = await mount(<App />);
  await waitFor(() =>
    readyCheck
      ? readyCheck(app.container)
      : (app.container.textContent?.includes('Cloudflare') ?? false) ||
        Boolean(app.container.querySelector('a[aria-label*="Cloudflare"]')),
  );
  await act(async () => {
    await router.load();
  });
  return app;
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(async () => {
  await resetAppRouter(router);
  await cleanupAll();
  invalidateApiRequests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('管理员可在常用视图原地添加书签（默认未分类并一步自动置顶、自动抓取降级、自定义图标、设私有）并一键切换公开/私有', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  // 默认落点在非空「常用」视图，点击「添加书签」默认归属未分类且提交自动置顶
  await click(buttonWithText(container, '添加书签'));
  await waitFor(() => Boolean(document.body.querySelector('#bookmark-url')));
  expect(document.body.querySelector('#bookmark-category')?.textContent).toContain('未分类');

  await fill(
    document.body.querySelector<HTMLInputElement>('#bookmark-url')!,
    'https://docs.example.com',
  );
  await click(buttonWithText(document.body, '自动填写'));
  await waitFor(() => document.body.textContent?.includes('部分信息未获取到，可手动补充') ?? false);
  expect(document.body.querySelector<HTMLInputElement>('#bookmark-title')!.value).toBe('抓取标题');
  expect(document.body.querySelector<HTMLTextAreaElement>('#bookmark-description')!.value).toBe(
    '抓取简介',
  );

  // Override icon URL & choose private visibility
  await click(buttonWithText(document.body, '自定义图标'));
  await fill(
    document.body.querySelector<HTMLInputElement>('#bookmark-icon')!,
    'https://cdn.example.com/custom.ico',
  );
  const privRadio = document.body.querySelector<HTMLInputElement>('input[id$="-private"]')!;
  await click(privRadio);

  const beforeAddReqs = state.snapshotRequests;
  await click(buttonWithText(document.body, '保存书签'));
  await waitFor(() => container.textContent?.includes('抓取标题') ?? false);
  expect(state.snapshotRequests).toBeGreaterThan(beforeAddReqs);
  expect(state.lastBookmarkCreateBody).toMatchObject({
    title: '抓取标题',
    url: 'https://docs.example.com',
    categoryId: null,
    visibility: 'private',
    pinned: true,
  });

  // Toggle visibility directly from bookmark card menu in common view
  await openMenuAndClick(
    container,
    '[aria-label="更多操作：Cloudflare"]',
    (el) => el.textContent?.trim() === '设为私有',
  );
  await waitFor(() => state.lastBookmarkUpdateBody?.visibility === 'private');
  expect(state.bookmarks.find((b) => b.id === 10)?.visibility).toBe('private');
});

it('管理员可在首页原地新建一级/二级分类、编辑重命名换图标、切换父分类权限并二次确认删除分类，且过滤旧系统常用分类', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  // 过渡期前端自动过滤旧 systemKey='common' 分类：侧栏仅有一个「常用」固定入口，不渲染分类操作菜单
  const sidebar = container.querySelector('#front-sidebar')!;
  const commonNavButtons = [...sidebar.querySelectorAll<HTMLButtonElement>('button')].filter(
    (btn) => btn.textContent?.trim() === '常用',
  );
  expect(commonNavButtons).toHaveLength(1);
  expect(sidebar.querySelector('[aria-label="分类操作：常用"]')).toBeNull();

  // Create top-level category & verify old system common category is not offered as parent option
  await click(container.querySelector<HTMLButtonElement>('[aria-label="新建一级分类"]')!);
  await waitFor(() => Boolean(document.body.querySelector('#category-name')));
  await click(document.body.querySelector<HTMLButtonElement>('#category-parent')!);
  await waitFor(() => Boolean(document.body.querySelector('[role="tree"]')));
  expect(document.body.querySelector('[role="tree"]')?.textContent).not.toContain('常用');
  // Close select popover by picking top-level option
  await click(
    [...document.body.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((el) =>
      el.textContent?.includes('一级分类'),
    )!,
  );
  await fill(document.body.querySelector<HTMLInputElement>('#category-name')!, '研发');
  await click(document.body.querySelector<HTMLButtonElement>('[aria-label="图标：code"]')!);
  await click(buttonWithText(document.body, '创建分类'));
  await waitFor(() => container.textContent?.includes('研发') ?? false);
  expect(state.lastCategoryCreateBody).toMatchObject({
    name: '研发',
    icon: 'code',
    parentId: null,
  });

  // Create child category under 研发
  await openMenuAndClick(
    container,
    '[aria-label="分类操作：研发"]',
    (el) => el.textContent?.includes('新建子分类') ?? false,
  );
  await waitFor(() => Boolean(document.body.querySelector('#category-name')));
  await fill(document.body.querySelector<HTMLInputElement>('#category-name')!, '前端');
  await click(buttonWithText(document.body, '创建分类'));
  await waitFor(() => container.textContent?.includes('前端') ?? false);
  const rootDev = state.categories.find((c) => c.name === '研发')!;
  expect(state.lastCategoryCreateBody).toMatchObject({ name: '前端', parentId: rootDev.id });

  // Rename & change icon
  await openMenuAndClick(
    container,
    '[aria-label="分类操作：研发"]',
    (el) => el.textContent?.includes('编辑分类') ?? false,
  );
  await waitFor(() => Boolean(document.body.querySelector('#category-name')));
  await fill(document.body.querySelector<HTMLInputElement>('#category-name')!, '工程');
  await click(document.body.querySelector<HTMLButtonElement>('[aria-label="图标：wrench"]')!);
  await click(buttonWithText(document.body, '保存修改'));
  await waitFor(() => container.textContent?.includes('工程') ?? false);
  expect(state.lastCategoryUpdateBody).toMatchObject({ name: '工程', icon: 'wrench' });

  // Toggle parent category to private
  await openMenuAndClick(
    container,
    '[aria-label="分类操作：工程"]',
    (el) => el.textContent?.trim() === '设为私有',
  );
  await waitFor(() => {
    const updated = state.categories.find((c) => c.id === rootDev.id)?.visibility === 'private';
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="分类操作：工程"]');
    return updated && Boolean(trigger && !trigger.disabled);
  });

  // Attempting to delete non-empty category (has child 前端) is blocked with clear notice
  await openMenuAndClick(
    container,
    '[aria-label="分类操作：工程"]',
    (el) => el.textContent?.trim() === '删除分类',
  );
  expect(document.body.textContent).toContain('无法删除分类「工程」');
  expect(document.body.textContent).toContain('1 个子分类');
  await click(buttonWithText(document.body, '知道了'));

  // Delete empty child 前端 first, then empty 工程 succeeds
  await openMenuAndClick(
    container,
    '[aria-label="分类操作：前端"]',
    (el) => el.textContent?.trim() === '删除分类',
  );
  await click(buttonWithText(document.body, '确认删除'));
  await waitFor(() => !state.categories.some((c) => c.name === '前端'));

  await openMenuAndClick(
    container,
    '[aria-label="分类操作：工程"]',
    (el) => el.textContent?.trim() === '删除分类',
  );
  expect(document.body.textContent).toContain('删除此空分类');
  await click(buttonWithText(document.body, '确认删除'));
  await waitFor(
    () =>
      !state.categories.some((c) => c.id === rootDev.id) &&
      !(container.textContent?.includes('工程') ?? true),
  );
});

it('常用视图防误删并展示可跳转分类路径与未分类徽章，非常用视图按实体精确星标且跨分类同网址互不联动、编辑删除实时同步且搜索不重复', async () => {
  const { state, fetchMock } = createFakeServer();
  state.categories.push(
    {
      id: 4,
      name: '前端',
      slug: 'frontend',
      parentId: null,
      icon: 'code',
      sortOrder: 3,
      bookmarkCount: 0,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
    {
      id: 5,
      name: '后端',
      slug: 'backend',
      parentId: null,
      icon: 'server',
      sortOrder: 4,
      bookmarkCount: 0,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
    {
      id: 6,
      name: '工具',
      slug: 'frontend-tools',
      parentId: 4,
      icon: 'wrench',
      sortOrder: 0,
      bookmarkCount: 1,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
    {
      id: 7,
      name: '工具',
      slug: 'backend-tools',
      parentId: 5,
      icon: 'wrench',
      sortOrder: 0,
      bookmarkCount: 1,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
  );
  state.bookmarks.push(
    {
      id: 30,
      title: 'Shared Tool FE',
      url: 'https://shared-tool.dev',
      description: 'Frontend tool entry',
      iconUrl: null,
      categoryId: 6,
      categorySlug: 'frontend-tools',
      categoryName: '工具',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 0,
      pinned: true,
      pinnedOrder: 1,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    },
    {
      id: 31,
      title: 'Shared Tool BE',
      url: 'https://shared-tool.dev',
      description: 'Backend tool entry',
      iconUrl: null,
      categoryId: 7,
      categorySlug: 'backend-tools',
      categoryName: '工具',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 0,
      pinned: false,
      pinnedOrder: null,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    },
    {
      id: 32,
      title: 'Loose Pinned',
      url: 'https://loose-pinned.example.com',
      description: 'Uncategorized pinned item',
      iconUrl: null,
      categoryId: null,
      categorySlug: null,
      categoryName: null,
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 0,
      pinned: true,
      pinnedOrder: 2,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    },
  );
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  // 1. 常用视图平铺展示（无「直属书签」），且仅保留「编辑书签」「移出常用」「设为私有」并隐藏「删除书签」
  expect(container.textContent).not.toContain('直属书签');
  await click(container.querySelector<HTMLButtonElement>('[aria-label="更多操作：Cloudflare"]')!);
  await waitFor(() => document.querySelectorAll('[role="menuitem"]').length > 0);
  const commonCardMenuTexts = [...document.querySelectorAll('[role="menuitem"]')].map((el) =>
    el.textContent?.trim(),
  );
  expect(commonCardMenuTexts).toEqual(['编辑书签', '移出常用', '设为私有']);
  // Close menu by pressing Escape
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  // 2. 常用卡片视图展示每条书签的真实分类路径徽章与「未分类」徽章，点击可直达对应区域
  const main = container.querySelector('main')!;
  expect(main.textContent).toContain('前端 / 工具');
  expect(main.textContent).toContain('未分类');

  // 点击未分类徽章跳转到未分类视图
  await click(buttonWithText(main, '未分类'));
  await waitFor(() => router.state.location.search.category === 'uncategorized');
  expect(main.querySelector('h2')?.textContent).toBe('未分类');

  // 返回常用，点击「前端 / 工具」徽章直达二级分类
  await click(buttonWithText(container.querySelector('#front-sidebar')!, '常用'));
  await waitFor(() => main.textContent?.includes('前端 / 工具') ?? false);
  await click(buttonWithText(main, '前端 / 工具'));
  await waitFor(() => router.state.location.search.category === 'frontend-tools');

  // 3. 实体级星标：前端 / 工具 中的 Shared Tool FE 已置顶亮星，后端 / 工具 中同网址的 Shared Tool BE 未置顶不亮星
  expect(
    container.querySelector('a[aria-label*="Shared Tool FE"][aria-label*="已加入常用"]'),
  ).not.toBeNull();

  await click(buttonWithText(container.querySelector('#front-sidebar')!, '后端'));
  await waitFor(() => container.textContent?.includes('Shared Tool BE') ?? false);
  expect(
    container.querySelector('a[aria-label*="Shared Tool BE"][aria-label*="已加入常用"]'),
  ).toBeNull();

  // 允许将同网址的另一条实体也加入常用（调用 PUT /bookmarks/31 { pinned: true }，绝不复制副本）
  const bookmarkCountBeforePin = state.bookmarks.length;
  await openMenuAndClick(
    container,
    '[aria-label="更多操作：Shared Tool BE"]',
    (el) => el.textContent?.trim() === '添加到常用',
  );
  await waitFor(() =>
    Boolean(container.querySelector('a[aria-label*="Shared Tool BE"][aria-label*="已加入常用"]')),
  );
  expect(state.lastBookmarkUpdateId).toBe(31);
  expect(state.lastBookmarkUpdateBody).toEqual({ pinned: true });
  expect(state.bookmarks).toHaveLength(bookmarkCountBeforePin);

  // 4. 在图标视图也支持实体级星标与免弹窗移出常用
  await click(container.querySelector<HTMLButtonElement>('[aria-label="图标视图"]')!);
  await waitFor(() =>
    Boolean(container.querySelector('a[aria-label*="Shared Tool BE"][aria-label*="已加入常用"]')),
  );
  const iconLink = container.querySelector<HTMLAnchorElement>('a[aria-label*="Shared Tool BE"]')!;
  await act(async () => {
    iconLink.focus();
  });
  await waitFor(() => Boolean(document.querySelector('[role="tooltip"]')));
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Shared Tool BE');
  await act(async () => {
    iconLink.blur();
  });

  // 5. 切回卡片视图并编辑原书签 Shared Tool BE，验证常用视图实时同步且搜索不重复出现副本
  await click(container.querySelector<HTMLButtonElement>('[aria-label="卡片视图"]')!);
  await openMenuAndClick(
    container,
    '[aria-label="更多操作：Shared Tool BE"]',
    (el) => el.textContent?.trim() === '编辑书签',
  );
  await waitFor(() => Boolean(document.body.querySelector('#bookmark-title')));
  await fill(
    document.body.querySelector<HTMLInputElement>('#bookmark-title')!,
    'Shared Tool BE V2',
  );
  await click(buttonWithText(document.body, '保存书签'));
  await waitFor(() => container.textContent?.includes('Shared Tool BE V2') ?? false);

  // 进入常用视图，两条同网址实体同时存在且编辑已实时同步
  await click(buttonWithText(container.querySelector('#front-sidebar')!, '常用'));
  await waitFor(() => main.textContent?.includes('Shared Tool BE V2') ?? false);
  expect(main.textContent).toContain('Shared Tool FE');
  expect(main.textContent).toContain('Shared Tool BE V2');

  // 站内搜索只出现 2 条真实实体（前端与后端各 1 条），绝不因加入常用而重复
  await fill(container.querySelector<HTMLInputElement>('input[type="search"]')!, 'shared-tool.dev');
  await waitFor(
    () =>
      (main.textContent?.includes('前端 / 工具') ?? false) &&
      (main.textContent?.includes('后端 / 工具') ?? false),
  );
  expect(main.querySelectorAll('a[href="https://shared-tool.dev"]')).toHaveLength(2);

  // 在搜索结果中删除原书签 Shared Tool BE V2，确认常用视图实时同步消失
  await openMenuAndClick(
    container,
    '[aria-label="更多操作：Shared Tool BE V2"]',
    (el) => el.textContent?.trim() === '删除书签',
  );
  await click(buttonWithText(document.body, '确认删除'));
  await waitFor(() => !state.bookmarks.some((b) => b.id === 31));
  await click(container.querySelector<HTMLButtonElement>('[aria-label="清除搜索"]')!);
  await waitFor(() => main.querySelector('h2')?.textContent === '常用');
  expect(main.textContent).not.toContain('Shared Tool BE V2');

  // 在常用视图中点击「移出常用」仅取消置顶引用，绝不删除原书签实体
  state.lastDeletedBookmarkId = null;
  await openMenuAndClick(
    container,
    '[aria-label="更多操作：Loose Pinned"]',
    (el) => el.textContent?.trim() === '移出常用',
  );
  await waitFor(() => !(main.textContent?.includes('Loose Pinned') ?? true));
  expect(state.lastBookmarkUpdateId).toBe(32);
  expect(state.lastBookmarkUpdateBody).toEqual({ pinned: false });
  expect(state.lastDeletedBookmarkId).toBeNull();
  expect(state.bookmarks.some((b) => b.id === 32 && !b.pinned)).toBe(true);
  await click(buttonWithText(container.querySelector('#front-sidebar')!, '未分类'));
  await waitFor(() => main.textContent?.includes('Loose Pinned') ?? false);
  await click(buttonWithText(container.querySelector('#front-sidebar')!, '常用'));
  await waitFor(() => main.querySelector('h2')?.textContent === '常用');

  // 在移动端抽屉中同样固定顶部展示「常用」入口且无旧重复项
  await click(container.querySelector<HTMLButtonElement>('[aria-label="打开分类导航"]')!);
  await waitFor(() => Boolean(document.body.querySelector('[aria-label="抽屉分类导航"]')));
  const drawerNav = document.body.querySelector('[aria-label="抽屉分类导航"]')!;
  const drawerCommonBtns = [...drawerNav.querySelectorAll<HTMLButtonElement>('button')].filter(
    (btn) => btn.textContent?.trim() === '常用',
  );
  expect(drawerCommonBtns).toHaveLength(1);
});

it('首页默认落点按「非空可见常用 → 首个可见一级分类 → 未分类」回退，管理员空常用仍见入口而访客无公开置顶隐藏入口并拦截 ?category=common', async () => {
  const { state, fetchMock } = createFakeServer();
  // 清空所有置顶状态，仅留未置顶书签
  state.bookmarks.forEach((b) => {
    b.pinned = false;
    b.pinnedOrder = null;
  });
  vi.stubGlobal('fetch', fetchMock);

  // 1. 管理员：常用为空时 `/` 落点首个一级分类（私密），但左侧顶部仍显示「常用」入口，点击可进空态常用页
  const adminApp = await mountHome('/', (c) => c.textContent?.includes('内网面板') ?? false);
  expect(adminApp.container.querySelector('main h2')?.textContent).toBe('私密');
  const adminSidebar = adminApp.container.querySelector<HTMLElement>('#front-sidebar')!;
  expect(buttonWithText(adminSidebar, '常用')).toBeDefined();

  await click(buttonWithText(adminSidebar, '常用'));
  await waitFor(() => router.state.location.search.category === 'common');
  expect(adminApp.container.querySelector('main h2')?.textContent).toBe('常用');
  expect(adminApp.container.querySelector('main')?.textContent).toContain('还没有常用书签');

  // 2. 访客：仅存在私有置顶书签（内网面板）时，访客快照不含任何公开置顶项 -> 隐藏「常用」入口、`/` 落点首个公开一级分类（工作）
  await resetAppRouter(router);
  await cleanupAll();
  invalidateApiRequests();
  state.authed = false;
  state.bookmarks.find((b) => b.id === 11)!.pinned = true;
  state.bookmarks.find((b) => b.id === 11)!.pinnedOrder = 0;

  const guestHiddenApp = await mountHome(
    '/?category=common',
    (c) => c.textContent?.includes('Cloudflare') ?? false,
  );
  const guestSidebar = guestHiddenApp.container.querySelector('#front-sidebar')!;
  const guestCommonBtns = [...guestSidebar.querySelectorAll<HTMLButtonElement>('button')].filter(
    (btn) => btn.textContent?.trim() === '常用',
  );
  expect(guestCommonBtns).toHaveLength(0);
  expect(guestHiddenApp.container.querySelector('main h2')?.textContent).toBe('工作');
  expect(guestHiddenApp.container.textContent).toContain('分类不存在或无权访问');
  expect(guestHiddenApp.container.textContent).not.toContain('内网面板');

  // 3. 访客：存在公开置顶书签时，`/` 自动落点「常用」且仅见公开置顶项（绝不泄露私有置顶项）
  await resetAppRouter(router);
  await cleanupAll();
  invalidateApiRequests();
  state.bookmarks.find((b) => b.id === 10)!.pinned = true;
  state.bookmarks.find((b) => b.id === 10)!.pinnedOrder = 1;

  const guestVisibleApp = await mountHome(
    '/',
    (c) => c.querySelector('main h2')?.textContent === '常用',
  );
  expect(guestVisibleApp.container.querySelector('main h2')?.textContent).toBe('常用');
  expect(guestVisibleApp.container.textContent).toContain('Cloudflare');
  expect(guestVisibleApp.container.textContent).not.toContain('内网面板');
});

it('管理员按常用、分类与未分类独立同步「卡片视图 / 图标视图」（含失败回滚与视图局部状态隔离），访客继承同步设置且本地切换不改库', async () => {
  const { state, fetchMock } = createFakeServer();
  state.bookmarks.push(
    {
      id: 20,
      title: '散落一',
      url: 'https://loose1.example.com',
      description: null,
      iconUrl: null,
      categoryId: null,
      categorySlug: null,
      categoryName: null,
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 0,
      pinned: false,
      pinnedOrder: null,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    },
    {
      id: 21,
      title: '散落二',
      url: 'https://loose2.example.com',
      description: null,
      iconUrl: null,
      categoryId: null,
      categorySlug: null,
      categoryName: null,
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 1,
      pinned: false,
      pinnedOrder: null,
      createdAt: '2026-01-02 00:00:00',
      updatedAt: '2026-01-02 00:00:00',
    },
  );
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  // 1. Switch 常用 to icon view -> persists to PUT /api/v1/settings { commonViewMode: 'compact' }
  await click(container.querySelector<HTMLButtonElement>('[aria-label="图标视图"]')!);
  await waitFor(() => state.lastSettingsUpdateBody?.commonViewMode === 'compact');
  expect(state.settings.commonViewMode).toBe('compact');
  expect(
    container
      .querySelector<HTMLButtonElement>('[aria-label="图标视图"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');

  // 图标模式下常用卡片菜单同样隐藏「删除书签」
  await click(container.querySelector<HTMLButtonElement>('[aria-label="更多操作：Cloudflare"]')!);
  await waitFor(() => document.querySelectorAll('[role="menuitem"]').length > 0);
  const commonIconMenuTexts = [...document.querySelectorAll('[role="menuitem"]')].map((el) =>
    el.textContent?.trim(),
  );
  expect(commonIconMenuTexts).toEqual(['编辑书签', '移出常用', '设为私有']);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  // 2. Simulate PUT failure when switching 常用 back to card view -> rolls back to compact
  const snapBeforeRollback = state.snapshotRequests;
  state.settingsPutHandler = async () =>
    jsonResponse({ error: { code: 'internal_error', message: '写入失败' } }, 500);
  await click(container.querySelector<HTMLButtonElement>('[aria-label="卡片视图"]')!);
  await waitFor(
    () =>
      state.snapshotRequests > snapBeforeRollback &&
      container
        .querySelector<HTMLButtonElement>('[aria-label="图标视图"]')
        ?.getAttribute('aria-pressed') === 'true',
  );
  state.settingsPutHandler = null;

  // 2b. Out-of-order protection: stale failed request 1 must NOT roll back newer succeeded request 2
  let finishStaleRequest!: (res: Response) => void;
  let putCount = 0;
  state.settingsPutHandler = (body) => {
    putCount += 1;
    if (putCount === 1) {
      return new Promise<Response>((resolve) => {
        finishStaleRequest = resolve;
      });
    }
    state.settings.commonViewMode = body.commonViewMode as 'comfortable' | 'compact';
    return Promise.resolve(
      jsonResponse(
        {
          ...state.settings,
          defaultCategoryVisibility: 'public',
          defaultBookmarkVisibility: 'public',
          faviconProxyEnabled: true,
        },
        200,
      ),
    );
  };
  await click(container.querySelector<HTMLButtonElement>('[aria-label="卡片视图"]')!);
  await waitFor(
    () =>
      putCount === 1 &&
      container
        .querySelector<HTMLButtonElement>('[aria-label="卡片视图"]')
        ?.getAttribute('aria-pressed') === 'true',
  );
  await click(container.querySelector<HTMLButtonElement>('[aria-label="图标视图"]')!);
  await waitFor(() => putCount === 2);
  await act(async () => {
    finishStaleRequest(
      jsonResponse({ error: { code: 'internal_error', message: '旧请求失败' } }, 500),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(
    container
      .querySelector<HTMLButtonElement>('[aria-label="图标视图"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');
  state.settingsPutHandler = null;

  // 3. Switch to 私密 (id=2) -> stays on its own comfortable view
  await click(buttonWithText(container.querySelector('#front-sidebar')!, '私密'));
  await waitFor(() => container.textContent?.includes('内网面板') ?? false);
  expect(
    container
      .querySelector<HTMLButtonElement>('[aria-label="卡片视图"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');

  // 4. Switch to 未分类, enable sortMode, then switch to 常用 and back -> transient sortMode is isolated
  await click(buttonWithText(container.querySelector('#front-sidebar')!, '未分类'));
  await waitFor(() => container.textContent?.includes('散落一') ?? false);
  await click(buttonWithText(container, '排序'));
  expect(buttonWithText(container, '完成排序')).toBeDefined();

  await click(buttonWithText(container.querySelector('#front-sidebar')!, '常用'));
  await waitFor(() => container.querySelector('main h2')?.textContent === '常用');
  expect(
    container
      .querySelector<HTMLButtonElement>('[aria-label="图标视图"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');

  await click(buttonWithText(container.querySelector('#front-sidebar')!, '未分类'));
  await waitFor(() => container.textContent?.includes('散落一') ?? false);
  expect(buttonWithText(container, '排序').getAttribute('aria-pressed')).toBe('false');

  // 5. Switch 未分类 to icon view -> persists via PUT /api/v1/settings { uncategorizedViewMode: 'compact' }
  await click(container.querySelector<HTMLButtonElement>('[aria-label="图标视图"]')!);
  await waitFor(() => state.lastSettingsUpdateBody?.uncategorizedViewMode === 'compact');
  expect(state.settings.uncategorizedViewMode).toBe('compact');

  // 6. Guest opens in a "new browser": sees synced compact view on 常用, local toggle does NOT call PUT
  await resetAppRouter(router);
  await cleanupAll();
  invalidateApiRequests();
  state.authed = false;
  state.lastSettingsUpdateBody = null;

  const guestApp = await mountHome();
  expect(
    guestApp.container
      .querySelector<HTMLButtonElement>('[aria-label="图标视图"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');
  await click(guestApp.container.querySelector<HTMLButtonElement>('[aria-label="卡片视图"]')!);
  expect(
    guestApp.container
      .querySelector<HTMLButtonElement>('[aria-label="卡片视图"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');
  expect(state.lastSettingsUpdateBody).toBeNull();
});

it('访客浏览公开书签时不显示「已加入常用」星标标识与操作菜单', async () => {
  const { state, fetchMock } = createFakeServer();
  state.authed = false;
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  await click(buttonWithText(container.querySelector('#front-sidebar')!, '工作'));
  await waitFor(() => container.textContent?.includes('Edge cloud') ?? false);
  expect(container.querySelector('a[aria-label*="已加入常用"]')).toBeNull();
  expect(container.querySelector('[aria-label="更多操作：Cloudflare"]')).toBeNull();
});

it('支持同分类与未分类内书签重排，以及同层一级/二级分类排序且固定顶部「常用」不参与一级分类排序', async () => {
  const { state, fetchMock } = createFakeServer();
  state.bookmarks.push(
    {
      id: 12,
      title: 'GitHub',
      url: 'https://github.com',
      description: 'Code host',
      iconUrl: null,
      categoryId: 3,
      categorySlug: 'work',
      categoryName: '工作',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 1,
      pinned: false,
      pinnedOrder: null,
      createdAt: '2026-01-02 00:00:00',
      updatedAt: '2026-01-02 00:00:00',
    },
    {
      id: 20,
      title: '散落一',
      url: 'https://loose1.example.com',
      description: null,
      iconUrl: null,
      categoryId: null,
      categorySlug: null,
      categoryName: null,
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 0,
      pinned: false,
      pinnedOrder: null,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    },
    {
      id: 21,
      title: '散落二',
      url: 'https://loose2.example.com',
      description: null,
      iconUrl: null,
      categoryId: null,
      categorySlug: null,
      categoryName: null,
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 1,
      pinned: false,
      pinnedOrder: null,
      createdAt: '2026-01-02 00:00:00',
      updatedAt: '2026-01-02 00:00:00',
    },
  );
  state.categories.push(
    {
      id: 4,
      name: '文档',
      slug: 'docs',
      parentId: 2,
      icon: 'book',
      sortOrder: 0,
      bookmarkCount: 0,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
    {
      id: 5,
      name: '博客',
      slug: 'blogs',
      parentId: 2,
      icon: 'globe',
      sortOrder: 1,
      bookmarkCount: 0,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
  );
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  // 1. Reorder bookmarks within ordinary category 工作 (id=3)
  await click(buttonWithText(container.querySelector('#front-sidebar')!, '工作'));
  await waitFor(() => container.textContent?.includes('GitHub') ?? false);
  const beforeBmReorder = state.snapshotRequests;
  await click(buttonWithText(container, '排序'));
  await click(container.querySelector<HTMLButtonElement>('[aria-label="后移：Cloudflare"]')!);
  await waitFor(() => state.lastBookmarksReorderIds?.join(',') === '12,10');
  await waitFor(() => state.snapshotRequests > beforeBmReorder);

  // 2. Reorder uncategorized bookmarks
  await click(buttonWithText(container.querySelector('#front-sidebar')!, '未分类'));
  await waitFor(() => container.textContent?.includes('散落一') ?? false);
  const beforeUncatReorder = state.snapshotRequests;
  await click(buttonWithText(container, '排序'));
  await click(container.querySelector<HTMLButtonElement>('[aria-label="后移：散落一"]')!);
  await waitFor(() => state.lastBookmarksReorderIds?.join(',') === '21,20');
  await waitFor(() => state.snapshotRequests > beforeUncatReorder);

  // 3. Reorder root categories and child categories: 常用 is pinned outside root sort list
  await click(container.querySelector<HTMLButtonElement>('[aria-label="排序分类"]')!);
  expect(container.querySelector('[aria-label="下移分类：常用"]')).toBeNull();
  expect(container.querySelector('[aria-label="上移分类：常用"]')).toBeNull();

  const beforeRootSort = state.snapshotRequests;
  await click(container.querySelector<HTMLButtonElement>('[aria-label="下移分类：私密"]')!);
  await waitFor(() => state.lastCategoriesReorderIds?.join(',') === '3,2');
  await waitFor(() => state.snapshotRequests > beforeRootSort);

  await waitFor(() => {
    const btn = container.querySelector<HTMLButtonElement>('[aria-label="下移分类：文档"]');
    return Boolean(btn && !btn.disabled);
  });
  const beforeChildSort = state.snapshotRequests;
  await click(container.querySelector<HTMLButtonElement>('[aria-label="下移分类：文档"]')!);
  await waitFor(() => state.lastCategoriesReorderIds?.join(',') === '5,4');
  await waitFor(() => state.snapshotRequests > beforeChildSort);
});

it('常用视图支持卡片与图标视图独立排序、键盘无障碍与焦点管理、三种预设、乐观更新失败回滚及切页重置', async () => {
  const { state, fetchMock } = createFakeServer();
  // 准备跨分类与未分类的 3 条已置顶书签（不同标题与创建时间），以及原分类中另一条书签以验证顺序独立性
  state.bookmarks = [
    {
      id: 10,
      title: 'Beta 工具',
      url: 'https://beta.example.com',
      description: 'Second alphabetically',
      iconUrl: null,
      categoryId: 3,
      categorySlug: 'work',
      categoryName: '工作',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 0,
      pinned: true,
      pinnedOrder: 0,
      createdAt: '2026-01-03 00:00:00',
      updatedAt: '2026-01-03 00:00:00',
    },
    {
      id: 11,
      title: '工作原始二号',
      url: 'https://work-two.example.com',
      description: 'Second in work category',
      iconUrl: null,
      categoryId: 3,
      categorySlug: 'work',
      categoryName: '工作',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 1,
      pinned: false,
      pinnedOrder: null,
      createdAt: '2026-01-04 00:00:00',
      updatedAt: '2026-01-04 00:00:00',
    },
    {
      id: 12,
      title: 'Gamma 文档',
      url: 'https://gamma.example.com',
      description: 'Third alphabetically',
      iconUrl: null,
      categoryId: 2,
      categorySlug: 'secret',
      categoryName: '私密',
      visibility: 'public',
      effectiveVisibility: 'private',
      sortOrder: 0,
      pinned: true,
      pinnedOrder: 1,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    },
    {
      id: 13,
      title: 'Alpha 面板',
      url: 'https://alpha.example.com',
      description: 'First alphabetically',
      iconUrl: null,
      categoryId: null,
      categorySlug: null,
      categoryName: null,
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 0,
      pinned: true,
      pinnedOrder: 2,
      createdAt: '2026-01-02 00:00:00',
      updatedAt: '2026-01-02 00:00:00',
    },
  ];
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome('/', (c) => c.textContent?.includes('Beta 工具') ?? false);
  const main = container.querySelector('main')!;

  const listTitles = () =>
    [...main.querySelectorAll<HTMLAnchorElement>('ol a[href^="https://"]')].map((a) =>
      a.getAttribute('href'),
    );

  // 初始顺序：[10 Beta, 12 Gamma, 13 Alpha]
  expect(listTitles()).toEqual([
    'https://beta.example.com',
    'https://gamma.example.com',
    'https://alpha.example.com',
  ]);

  // 1. 进入常用视图「排序」模式：提供拖拽手柄、前后移动按钮与三种一键预设
  const sortToggle = buttonWithText(main, '排序');
  expect(sortToggle.getAttribute('aria-pressed')).toBe('false');
  await click(sortToggle);
  expect(buttonWithText(main, '完成排序').getAttribute('aria-pressed')).toBe('true');
  expect(main.querySelector('[aria-label="调整顺序：Beta 工具"]')).not.toBeNull();
  expect(main.querySelector('[aria-label="更多操作：Beta 工具"]')).toBeNull();

  // 2. 点击「后移：Gamma 文档」移至末尾 -> 触发 POST /bookmarks/pinned/reorder、刷新快照，且边界禁用后焦点自动转至「前移：Gamma 文档」
  const beforeMoveSnap = state.snapshotRequests;
  await click(main.querySelector<HTMLButtonElement>('[aria-label="后移：Gamma 文档"]')!);
  await waitFor(
    () =>
      state.lastPinnedReorderIds?.join(',') === '10,13,12' &&
      state.snapshotRequests > beforeMoveSnap,
  );
  expect(listTitles()).toEqual([
    'https://beta.example.com',
    'https://alpha.example.com',
    'https://gamma.example.com',
  ]);
  expect(document.activeElement).toBe(
    main.querySelector<HTMLButtonElement>('[aria-label="前移：Gamma 文档"]'),
  );

  // 3. 键盘无障碍拖拽手柄：Space 抓取 -> ArrowLeft 预览 -> Escape 取消不发请求；再 Space -> ArrowLeft -> Space 放置提交并保留手柄焦点
  const alphaHandle = main.querySelector<HTMLButtonElement>('[aria-label="调整顺序：Alpha 面板"]')!;
  await act(async () => {
    alphaHandle.focus();
  });
  state.lastPinnedReorderIds = null;
  await act(async () => {
    alphaHandle.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  });
  expect(alphaHandle.getAttribute('aria-pressed')).toBe('true');
  await act(async () => {
    alphaHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  });
  expect(listTitles()).toEqual([
    'https://alpha.example.com',
    'https://beta.example.com',
    'https://gamma.example.com',
  ]);
  expect(state.lastPinnedReorderIds).toBeNull();
  await act(async () => {
    alphaHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(alphaHandle.getAttribute('aria-pressed')).toBe('false');
  expect(state.lastPinnedReorderIds).toBeNull();
  expect(listTitles()).toEqual([
    'https://beta.example.com',
    'https://alpha.example.com',
    'https://gamma.example.com',
  ]);

  const beforeDropSnap = state.snapshotRequests;
  await act(async () => {
    alphaHandle.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  });
  await act(async () => {
    alphaHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  });
  await act(async () => {
    alphaHandle.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  });
  await waitFor(
    () =>
      state.lastPinnedReorderIds?.join(',') === '13,10,12' &&
      state.snapshotRequests > beforeDropSnap,
  );
  expect(document.activeElement).toBe(
    main.querySelector<HTMLButtonElement>('[aria-label="调整顺序：Alpha 面板"]'),
  );

  // 4. 一键排序预设：三种预设分别产出互不相同的顺序，且焦点留在触发按钮上
  const ascBtn = buttonWithText(main, '按添加顺序');
  await act(async () => {
    ascBtn.focus();
  });
  await click(ascBtn);
  await waitFor(
    () =>
      state.lastPinnedReorderIds?.join(',') === '12,13,10' &&
      ascBtn.getAttribute('aria-disabled') !== 'true',
  );
  expect(listTitles()).toEqual([
    'https://gamma.example.com',
    'https://alpha.example.com',
    'https://beta.example.com',
  ]);
  expect(document.activeElement).toBe(ascBtn);

  const descBtn = buttonWithText(main, '按最新添加');
  await click(descBtn);
  await waitFor(
    () =>
      state.lastPinnedReorderIds?.join(',') === '10,13,12' &&
      descBtn.getAttribute('aria-disabled') !== 'true',
  );
  expect(listTitles()).toEqual([
    'https://beta.example.com',
    'https://alpha.example.com',
    'https://gamma.example.com',
  ]);

  const nameBtn = buttonWithText(main, '按名称');
  await click(nameBtn);
  await waitFor(
    () =>
      state.lastPinnedReorderIds?.join(',') === '13,10,12' &&
      nameBtn.getAttribute('aria-disabled') !== 'true',
  );
  expect(listTitles()).toEqual([
    'https://alpha.example.com',
    'https://beta.example.com',
    'https://gamma.example.com',
  ]);

  // 5. 图标视图下同样支持排序手柄、移动按钮与一键预设
  await click(container.querySelector<HTMLButtonElement>('[aria-label="图标视图"]')!);
  await waitFor(() => state.settings.commonViewMode === 'compact');
  expect(main.querySelector('[aria-label="调整顺序：Alpha 面板"]')).not.toBeNull();
  await waitFor(() => {
    const btn = main.querySelector<HTMLButtonElement>('[aria-label="后移：Alpha 面板"]');
    return Boolean(btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
  });
  await click(main.querySelector<HTMLButtonElement>('[aria-label="后移：Alpha 面板"]')!);
  await waitFor(() => {
    const btn = main.querySelector<HTMLButtonElement>('[aria-label="后移：Beta 工具"]');
    return (
      state.lastPinnedReorderIds?.join(',') === '10,13,12' &&
      Boolean(btn && btn.getAttribute('aria-disabled') !== 'true')
    );
  });
  expect(listTitles()).toEqual([
    'https://beta.example.com',
    'https://alpha.example.com',
    'https://gamma.example.com',
  ]);

  // 6. 乐观更新 + 失败回滚与错误提示
  let resolveFailedReorder!: (res: Response) => void;
  state.pinnedReorderHandler = () =>
    new Promise<Response>((resolve) => {
      resolveFailedReorder = resolve;
    });
  await click(main.querySelector<HTMLButtonElement>('[aria-label="后移：Beta 工具"]')!);
  // 乐观更新立即生效
  expect(listTitles()).toEqual([
    'https://alpha.example.com',
    'https://beta.example.com',
    'https://gamma.example.com',
  ]);
  // 服务端失败 -> 自动回滚至提交前顺序并弹出提示
  await act(async () => {
    resolveFailedReorder(
      jsonResponse({ error: { code: 'internal_error', message: '常用排序保存失败' } }, 500),
    );
  });
  await waitFor(
    () =>
      listTitles().join(',') ===
      'https://beta.example.com,https://alpha.example.com,https://gamma.example.com',
  );
  await waitFor(() => document.body.textContent?.includes('常用排序保存失败') ?? false);
  state.pinnedReorderHandler = null;

  // 7. 调整常用顺序绝不改动原分类内的 sortOrder；且切出常用再返回自动重置排序模式瞬态状态
  expect(state.bookmarks.find((b) => b.id === 10)?.sortOrder).toBe(0);
  expect(state.bookmarks.find((b) => b.id === 11)?.sortOrder).toBe(1);
  expect(state.bookmarks.find((b) => b.id === 13)?.sortOrder).toBe(0);

  await click(buttonWithText(container.querySelector('#front-sidebar')!, '工作'));
  await waitFor(() => main.textContent?.includes('工作原始二号') ?? false);
  expect(
    [...main.querySelectorAll<HTMLAnchorElement>('a[href^="https://"]')].map((a) =>
      a.getAttribute('href'),
    ),
  ).toEqual(['https://beta.example.com', 'https://work-two.example.com']);

  await click(buttonWithText(container.querySelector('#front-sidebar')!, '常用'));
  await waitFor(() => main.querySelector('h2')?.textContent === '常用');
  expect(buttonWithText(main, '排序').getAttribute('aria-pressed')).toBe('false');
});
