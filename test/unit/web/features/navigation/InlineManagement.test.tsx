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
    lastSettingsUpdateBody: null as Record<string, unknown> | null,
    lastBookmarkCreateBody: null as Record<string, unknown> | null,
    lastBookmarkUpdateBody: null as Record<string, unknown> | null,
    lastDeletedBookmarkId: null as number | null,
    lastCategoryCreateBody: null as Record<string, unknown> | null,
    lastCategoryUpdateBody: null as Record<string, unknown> | null,
    lastBookmarksReorderIds: null as number[] | null,
    lastCategoriesReorderIds: null as number[] | null,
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
        bookmarkCount: 1,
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
    ] as Category[],
    bookmarks: [
      {
        id: 10,
        title: 'Cloudflare',
        url: 'https://cloudflare.com',
        description: 'Edge cloud',
        iconUrl: null,
        categoryId: 1,
        categorySlug: 'common',
        categoryName: '常用',
        visibility: 'public' as Visibility,
        effectiveVisibility: 'public' as Visibility,
        sortOrder: 0,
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
        createdAt: '2026-01-01 00:00:00',
        updatedAt: '2026-01-01 00:00:00',
      },
    ] as Bookmark[],
  };

  function buildSnapshot(): SnapshotPayload {
    const cats = computeEffectiveCategories(state.categories);
    const catById = new Map(cats.map((c) => [c.id, c]));
    const bms = [...state.bookmarks]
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
    const counts = new Map<number, number>();
    for (const bm of bms) {
      if (bm.categoryId !== null) counts.set(bm.categoryId, (counts.get(bm.categoryId) ?? 0) + 1);
    }
    return {
      authed: state.authed,
      persistent: true,
      settings: { ...state.settings },
      categories: cats.map((c) => ({ ...c, bookmarkCount: counts.get(c.id) ?? 0 })),
      bookmarks: bms,
      visibilityDefaults: {
        defaultCategoryVisibility: 'public',
        defaultBookmarkVisibility: 'public',
      },
    };
  }

  const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input), 'https://nav.example.com');
    const method = (init?.method ?? 'GET').toUpperCase();
    const parseBody = () => JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

    if (url.pathname === '/api/v1/auth/me' && method === 'GET') {
      return jsonResponse({ ok: true }, 200, state.authed);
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

async function mountHome() {
  router.update({
    context: {
      auth: {
        authed: false,
        offline: false,
        login: async () => {},
        logout: async () => {},
      },
    },
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const app = await mount(<App />);
  await waitFor(
    () =>
      (app.container.textContent?.includes('Cloudflare') ?? false) ||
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

it('管理员可在首页原地添加书签（自动抓取降级、自定义图标、选分类、设私有）并一键切换公开/私有', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  await click(buttonWithText(container, '添加书签'));
  await waitFor(() => Boolean(document.body.querySelector('#bookmark-url')));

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

  // Toggle visibility directly from bookmark card menu
  await openMenuAndClick(
    container,
    '[aria-label="更多操作：Cloudflare"]',
    (el) => el.textContent?.trim() === '设为私有',
  );
  await waitFor(() => state.lastBookmarkUpdateBody?.visibility === 'private');
  expect(state.bookmarks.find((b) => b.id === 10)?.visibility).toBe('private');
});

it('管理员可在首页原地新建一级/二级分类、编辑重命名换图标、切换父分类权限并二次确认删除分类', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  // Create top-level category
  await click(container.querySelector<HTMLButtonElement>('[aria-label="新建一级分类"]')!);
  await waitFor(() => Boolean(document.body.querySelector('#category-name')));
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

it('支持通过卡片菜单将非常用书签一键添加到常用与免弹窗移出常用，并保护系统常用分类且在搜索结果区分跨目录同名分类', async () => {
  const { state, fetchMock } = createFakeServer();
  state.categories.push(
    {
      id: 3,
      name: '前端',
      slug: 'frontend',
      parentId: null,
      icon: 'code',
      sortOrder: 2,
      bookmarkCount: 0,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
    {
      id: 4,
      name: '后端',
      slug: 'backend',
      parentId: null,
      icon: 'server',
      sortOrder: 3,
      bookmarkCount: 0,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
    {
      id: 5,
      name: '工具',
      slug: 'frontend-tools',
      parentId: 3,
      icon: 'wrench',
      sortOrder: 0,
      bookmarkCount: 1,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
    {
      id: 6,
      name: '工具',
      slug: 'backend-tools',
      parentId: 4,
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
      title: 'Vite',
      url: 'https://vite.dev',
      description: 'Frontend build tool',
      iconUrl: null,
      categoryId: 5,
      categorySlug: 'frontend-tools',
      categoryName: '工具',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 0,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    },
    {
      id: 31,
      title: 'Docker',
      url: 'https://docker.com',
      description: 'Container tool platform',
      iconUrl: null,
      categoryId: 6,
      categorySlug: 'backend-tools',
      categoryName: '工具',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 0,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    },
  );
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  // 1. Inside 常用, bookmark card menu does not show 添加到常用 / 移出常用
  await click(container.querySelector<HTMLButtonElement>('[aria-label="更多操作：Cloudflare"]')!);
  await waitFor(() => document.querySelectorAll('[role="menuitem"]').length > 0);
  const commonBookmarkMenuTexts = [...document.querySelectorAll('[role="menuitem"]')].map((el) =>
    el.textContent?.trim(),
  );
  expect(commonBookmarkMenuTexts).not.toContain('添加到常用');
  expect(commonBookmarkMenuTexts).not.toContain('移出常用');

  // 2. 常用 renders flat like 未分类 (no 直属书签 heading), hides 新建子分类 and 删除分类, and locks parent selector
  expect(container.textContent).not.toContain('直属书签');
  await click(container.querySelector<HTMLButtonElement>('[aria-label="分类操作：常用"]')!);
  await waitFor(() =>
    [...document.querySelectorAll('[role="menuitem"]')].some((el) =>
      el.textContent?.includes('编辑分类'),
    ),
  );
  const commonCatMenuTexts = [...document.querySelectorAll('[role="menuitem"]')].map((el) =>
    el.textContent?.trim(),
  );
  expect(commonCatMenuTexts).not.toContain('新建子分类');
  expect(commonCatMenuTexts).not.toContain('删除分类');
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('编辑分类'),
    )!,
  );
  await waitFor(() => Boolean(document.body.querySelector('#category-parent')));
  expect(document.body.querySelector<HTMLButtonElement>('#category-parent')!.disabled).toBe(true);
  await click(buttonWithText(document.body, '取消'));

  // 3. Switch to 私密 category and add 内网面板 (effectiveVisibility=private) to 常用
  await click(buttonWithText(container, '私密'));
  await waitFor(() => container.textContent?.includes('内网面板') ?? false);
  expect(container.querySelector('a[aria-label*="已加入常用"]')).toBeNull();

  await openMenuAndClick(
    container,
    '[aria-label="更多操作：内网面板"]',
    (el) => el.textContent?.trim() === '添加到常用',
  );
  await waitFor(() => Boolean(container.querySelector('a[aria-label*="已加入常用"]')));
  expect(state.lastBookmarkCreateBody).toMatchObject({
    title: '内网面板',
    url: 'https://panel.internal',
    categoryId: 1,
    visibility: 'private',
  });
  const createdCommonCopy = state.bookmarks.find(
    (b) => b.categoryId === 1 && b.url === 'https://panel.internal',
  )!;
  expect(createdCommonCopy).toBeDefined();

  // 4. Icon view (compact density) also exposes 已加入常用 and supports 移出常用 without confirm dialog
  await click(container.querySelector<HTMLButtonElement>('[aria-label="图标视图"]')!);
  await waitFor(() => Boolean(container.querySelector('a[aria-label*="已加入常用"]')));

  const iconLink = container.querySelector<HTMLAnchorElement>('a[aria-label*="内网面板"]')!;
  await act(async () => {
    iconLink.focus();
  });
  await waitFor(() => Boolean(document.querySelector('[role="tooltip"]')));
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('内网面板');
  await act(async () => {
    iconLink.blur();
  });

  await openMenuAndClick(
    container,
    '[aria-label="更多操作：内网面板"]',
    (el) => el.textContent?.trim() === '移出常用',
  );
  await waitFor(() => state.lastDeletedBookmarkId === createdCommonCopy.id);
  await waitFor(() => !container.querySelector('a[aria-label*="已加入常用"]'));
  expect(state.bookmarks.some((b) => b.id === 11)).toBe(true);

  // Switch back to card view and confirm both cross-parent same-name categories appear distinctly in search
  await click(container.querySelector<HTMLButtonElement>('[aria-label="卡片视图"]')!);
  await fill(container.querySelector<HTMLInputElement>('input[type="search"]')!, 'tool');
  await waitFor(
    () =>
      (container.textContent?.includes('前端 / 工具') ?? false) &&
      (container.textContent?.includes('后端 / 工具') ?? false),
  );
  expect(container.textContent).toContain('前端 / 工具');
  expect(container.textContent).toContain('后端 / 工具');
});

it('管理员按分类与未分类独立记忆并同步「卡片 / 图标」视图模式，访客继承已同步视图且本地临时切换不改库', async () => {
  const { state, fetchMock } = createFakeServer();
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  // Switch 常用 (id=1) to icon view -> persists to PUT /api/v1/categories/1
  await click(container.querySelector<HTMLButtonElement>('[aria-label="图标视图"]')!);
  await waitFor(() => state.lastCategoryUpdateBody?.viewMode === 'compact');
  expect(state.categories.find((c) => c.id === 1)?.viewMode).toBe('compact');
  expect(
    container
      .querySelector<HTMLButtonElement>('[aria-label="图标视图"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');

  // Switch to 私密 (id=2) -> stays on its own comfortable view
  await click(buttonWithText(container, '私密'));
  await waitFor(() => container.textContent?.includes('内网面板') ?? false);
  expect(
    container
      .querySelector<HTMLButtonElement>('[aria-label="卡片视图"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');

  // Switch back to 常用 -> remembers compact icon view (icon-only mode renders link aria-label without visible title text)
  await click(buttonWithText(container, '常用'));
  await waitFor(() => Boolean(container.querySelector('a[aria-label*="Cloudflare"]')));
  expect(
    container
      .querySelector<HTMLButtonElement>('[aria-label="图标视图"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');

  // Switch to 未分类 and toggle to icon view -> persists via PUT /api/v1/settings
  await click(buttonWithText(container, '未分类'));
  await waitFor(
    () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="卡片视图"]')
        ?.getAttribute('aria-pressed') === 'true',
  );
  await click(container.querySelector<HTMLButtonElement>('[aria-label="图标视图"]')!);
  await waitFor(() => state.lastSettingsUpdateBody?.uncategorizedViewMode === 'compact');
  expect(state.settings.uncategorizedViewMode).toBe('compact');

  // Guest opens in a "new browser": sees synced compact view on 常用, local toggle does NOT call PUT
  await resetAppRouter(router);
  await cleanupAll();
  invalidateApiRequests();
  state.authed = false;
  state.lastCategoryUpdateBody = null;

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
  expect(state.lastCategoryUpdateBody).toBeNull();
});

it('访客浏览公开书签时不显示「已加入常用」星标标识与操作菜单', async () => {
  const { state, fetchMock } = createFakeServer();
  state.authed = false;
  state.categories.push({
    id: 3,
    name: '研发',
    slug: 'dev',
    parentId: null,
    icon: 'code',
    sortOrder: 1,
    bookmarkCount: 1,
    visibility: 'public',
    effectiveVisibility: 'public',
  });
  state.bookmarks.push({
    id: 40,
    title: 'Cloudflare',
    url: 'https://cloudflare.com',
    description: 'Duplicate in dev',
    iconUrl: null,
    categoryId: 3,
    categorySlug: 'dev',
    categoryName: '研发',
    visibility: 'public',
    effectiveVisibility: 'public',
    sortOrder: 0,
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
  });
  vi.stubGlobal('fetch', fetchMock);
  const { container } = await mountHome();

  await click(buttonWithText(container, '研发'));
  await waitFor(() => container.textContent?.includes('Duplicate in dev') ?? false);
  expect(container.querySelector('a[aria-label*="已加入常用"]')).toBeNull();
  expect(container.querySelector('[aria-label="更多操作：Cloudflare"]')).toBeNull();
});

it('支持同分类与未分类内书签重排，以及同层一级/二级分类键盘与按钮排序，并在提交后立即刷新整站快照', async () => {
  const { state, fetchMock } = createFakeServer();
  // Seed extra bookmarks in 常用 (id=1) and uncategorized (null), plus two child categories under 私密 (id=2)
  state.bookmarks.push(
    {
      id: 12,
      title: 'GitHub',
      url: 'https://github.com',
      description: 'Code host',
      iconUrl: null,
      categoryId: 1,
      categorySlug: 'common',
      categoryName: '常用',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 1,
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
      createdAt: '2026-01-02 00:00:00',
      updatedAt: '2026-01-02 00:00:00',
    },
  );
  state.categories.push(
    {
      id: 3,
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
      id: 4,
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

  // 1. Reorder bookmarks within 常用 and confirm immediate snapshot refresh
  const beforeBmReorder = state.snapshotRequests;
  await click(buttonWithText(container, '排序'));
  await click(container.querySelector<HTMLButtonElement>('[aria-label="后移：Cloudflare"]')!);
  await waitFor(() => state.lastBookmarksReorderIds?.join(',') === '12,10');
  await waitFor(() => state.snapshotRequests > beforeBmReorder);

  // 2. Reorder uncategorized bookmarks
  await click(buttonWithText(container, '未分类'));
  await waitFor(() => container.textContent?.includes('散落一') ?? false);
  const beforeUncatReorder = state.snapshotRequests;
  await click(buttonWithText(container, '排序'));
  await click(container.querySelector<HTMLButtonElement>('[aria-label="后移：散落一"]')!);
  await waitFor(() => state.lastBookmarksReorderIds?.join(',') === '21,20');
  await waitFor(() => state.snapshotRequests > beforeUncatReorder);

  // 3. Reorder root categories and child categories via sidebar sort mode
  await click(container.querySelector<HTMLButtonElement>('[aria-label="排序分类"]')!);
  const beforeRootSort = state.snapshotRequests;
  await click(container.querySelector<HTMLButtonElement>('[aria-label="下移分类：常用"]')!);
  await waitFor(() => state.lastCategoriesReorderIds?.join(',') === '2,1');
  await waitFor(() => state.snapshotRequests > beforeRootSort);

  await waitFor(() => {
    const btn = container.querySelector<HTMLButtonElement>('[aria-label="下移分类：文档"]');
    return Boolean(btn && !btn.disabled);
  });
  const beforeChildSort = state.snapshotRequests;
  await click(container.querySelector<HTMLButtonElement>('[aria-label="下移分类：文档"]')!);
  await waitFor(() => state.lastCategoriesReorderIds?.join(',') === '4,3');
  await waitFor(() => state.snapshotRequests > beforeChildSort);
});
