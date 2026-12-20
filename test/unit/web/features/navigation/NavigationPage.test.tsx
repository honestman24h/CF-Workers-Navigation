import type { Bookmark, Category, SnapshotPayload } from '@shared/api/types';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { Provider, createStore } from 'jotai';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { NavigationPage } from '@/features/navigation/NavigationPage';
import { parseNavigationSearch } from '@/features/navigation/search';

import { buttonWithText, click, fill, mount } from '../../render';

let mockAuthed = false;
vi.mock('@/features/auth/useAuthContext', () => ({
  useAuthContext: () => ({ authed: mockAuthed, login: vi.fn(), logout: vi.fn() }),
}));
vi.mock('@/components/ui/toast', () => ({ pushToast: vi.fn() }));
vi.mock('@/api/client', async () => {
  const { ApiError } = await import('@shared/api/client');
  return {
    api: {
      getSnapshot: vi.fn(),
      createBookmark: vi.fn(),
      updateBookmark: vi.fn(),
      deleteBookmark: vi.fn(),
      reorderBookmarks: vi.fn(),
    },
    ApiError,
  };
});

const categories: Category[] = [
  {
    id: 1,
    name: '常用',
    slug: 'common',
    parentId: null,
    icon: 'Star',
    sortOrder: 0,
    bookmarkCount: 1,
    visibility: 'public',
    effectiveVisibility: 'public',
  },
  {
    id: 2,
    name: '开发',
    slug: 'dev',
    parentId: null,
    icon: 'Code',
    sortOrder: 1,
    bookmarkCount: 0,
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
];

const bookmarks: Bookmark[] = [
  {
    id: 10,
    title: 'Cloudflare',
    url: 'https://www.cloudflare.com',
    description: 'Edge cloud platform',
    iconUrl: null,
    categoryId: 1,
    categorySlug: 'common',
    categoryName: '常用',
    visibility: 'public',
    effectiveVisibility: 'public',
    sortOrder: 0,
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
  },
  {
    id: 20,
    title: 'MDN Web Docs',
    url: 'https://developer.mozilla.org',
    description: 'HTML CSS JS reference',
    iconUrl: null,
    categoryId: 3,
    categorySlug: 'docs',
    categoryName: '文档',
    visibility: 'public',
    effectiveVisibility: 'public',
    sortOrder: 0,
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
  },
  {
    id: 30,
    title: 'Loose Note',
    url: 'https://notes.example.com/edge',
    description: 'Uncategorized link',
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
];

const sampleSnapshot: SnapshotPayload = {
  authed: false,
  persistent: false,
  settings: { backgroundImageUrl: '', backgroundImageEnabled: false },
  categories,
  bookmarks,
};

async function renderPage(initialEntry = '/') {
  const root = createRootRoute();
  const index = createRoute({
    getParentRoute: () => root,
    path: '/',
    validateSearch: parseNavigationSearch,
    component: NavigationPage,
  });
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  const app = await mount(
    <Provider store={createStore()}>
      <RouterProvider router={router} />
    </Provider>,
  );
  await act(async () => {
    await router.load();
  });
  return { ...app, router };
}

beforeEach(() => {
  mockAuthed = false;
  vi.clearAllMocks();
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.mocked(api.getSnapshot).mockResolvedValue(sampleSnapshot);
  vi.mocked(api.deleteBookmark).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('loads a single snapshot, switches two-level categories without extra requests, and omits legacy web/tag/command UI', async () => {
  const { container } = await renderPage('/');

  expect(api.getSnapshot).toHaveBeenCalledOnce();
  expect(container.textContent).toContain('Cloudflare');
  expect(container.querySelector('[aria-label="管理员登录"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="设置"]')).toBeNull();
  // Legacy UI elements removed
  expect(container.textContent).not.toContain('搜索引擎');
  expect(container.textContent).not.toContain('命令面板');
  expect(container.querySelector('[aria-label="打开命令面板"]')).toBeNull();

  // Switch to another root category and its child instantly with zero extra API calls
  await click(buttonWithText(container, '开发'));
  expect(container.textContent).toContain('文档');
  expect(container.textContent).toContain('MDN Web Docs');
  expect(api.getSnapshot).toHaveBeenCalledOnce();

  // Switch to uncategorized
  await click(buttonWithText(container, '未分类'));
  expect(container.textContent).toContain('Loose Note');
  expect(api.getSnapshot).toHaveBeenCalledOnce();
});

it('performs instant local search across title, description, and URL without extra network calls', async () => {
  const { container } = await renderPage('/');
  const input = container.querySelector<HTMLInputElement>('input[aria-label="搜索站内书签"]')!;

  // Match by title
  await fill(input, 'mdn');
  expect(container.textContent).toContain('MDN Web Docs');
  expect(container.textContent).not.toContain('Cloudflare');

  // Match by description
  await fill(input, 'reference');
  expect(container.textContent).toContain('MDN Web Docs');

  // Match by URL
  await fill(input, 'notes.example.com');
  expect(container.textContent).toContain('Loose Note');
  expect(container.textContent).not.toContain('MDN Web Docs');

  // Still only the single initial snapshot request
  expect(api.getSnapshot).toHaveBeenCalledOnce();
});

it('allows authenticated admin to hard-delete a bookmark from the home page after confirmation and shows a low-key settings entry', async () => {
  mockAuthed = true;
  vi.mocked(api.getSnapshot).mockResolvedValue({ ...sampleSnapshot, authed: true });
  const { container } = await renderPage('/');

  expect(container.querySelector('[aria-label="设置"]')).not.toBeNull();
  expect(container.querySelector('[aria-label="管理后台"]')).toBeNull();

  await click(container.querySelector<HTMLButtonElement>('[aria-label="更多操作：Cloudflare"]')!);
  const deleteItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === '删除书签',
  )!;
  expect(deleteItem).toBeDefined();
  await click(deleteItem);

  expect(document.body.textContent).toContain('删除后无法恢复');
  await click(buttonWithText(document.body, '确认删除'));
  expect(api.deleteBookmark).toHaveBeenCalledWith(10);
  expect(api.getSnapshot).toHaveBeenCalledTimes(2);
});
