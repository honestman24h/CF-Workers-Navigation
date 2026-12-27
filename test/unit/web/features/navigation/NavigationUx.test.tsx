import type { SnapshotPayload } from '@shared/api/types';

import { DEFAULT_PUBLIC_SETTINGS } from '@shared';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { NavigationPage } from '@/features/navigation/NavigationPage';
import { parseNavigationSearch } from '@/features/navigation/search';

import { click, mount } from '../../render';

vi.mock('@/features/auth/useAuthContext', () => ({
  useAuthContext: () => ({ authed: false, login: vi.fn(), logout: vi.fn() }),
}));
vi.mock('@/components/ui/toast', () => ({ pushToast: vi.fn() }));
vi.mock('@/api/client', async () => {
  const { ApiError } = await import('@shared/api/client');
  return {
    api: { getSnapshot: vi.fn() },
    ApiError,
  };
});

const snap: SnapshotPayload = {
  authed: false,
  persistent: false,
  settings: { ...DEFAULT_PUBLIC_SETTINGS },
  categories: [
    {
      id: 1,
      name: '工具',
      slug: 'tools',
      parentId: null,
      icon: null,
      sortOrder: 0,
      bookmarkCount: 1,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
  ],
  bookmarks: [
    {
      id: 1,
      title: 'Example',
      url: 'https://example.com',
      description: 'Desc',
      iconUrl: null,
      categoryId: 1,
      categorySlug: 'tools',
      categoryName: '工具',
      visibility: 'public',
      effectiveVisibility: 'public',
      sortOrder: 0,
      pinned: true,
      pinnedOrder: 0,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.mocked(api.getSnapshot).mockResolvedValue(snap);
});

it('shows fallback notice when URL references an invisible or deleted category', async () => {
  const root = createRootRoute();
  const index = createRoute({
    getParentRoute: () => root,
    path: '/',
    validateSearch: parseNavigationSearch,
    component: NavigationPage,
  });
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: ['/?category=secret'] }),
  });

  const { container } = await mount(<RouterProvider router={router} />);
  await act(async () => {
    await router.load();
  });

  expect(container.textContent).toContain('分类不存在或无权访问');
  expect(container.textContent).toContain('Example');
});

it('supports switching between card and icon density views and retrying failed snapshots', async () => {
  vi.mocked(api.getSnapshot)
    .mockRejectedValueOnce(new Error('服务不可用'))
    .mockResolvedValueOnce(snap);

  const root = createRootRoute();
  const index = createRoute({
    getParentRoute: () => root,
    path: '/',
    validateSearch: parseNavigationSearch,
    component: NavigationPage,
  });
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });

  const { container } = await mount(<RouterProvider router={router} />);
  await act(async () => {
    await router.load();
  });

  expect(container.querySelector('[role="alert"]')?.textContent).toContain('服务不可用');
  await click(
    [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('重试加载'),
    )!,
  );
  expect(container.textContent).toContain('Example');

  const iconToggle = container.querySelector<HTMLButtonElement>('button[aria-label="图标视图"]')!;
  await click(iconToggle);
  expect(iconToggle.getAttribute('aria-pressed')).toBe('true');

  // 图标模式下悬停/聚焦书签时，提示框仅展示书签标题（title），不展示描述、域名或分类等冗余信息
  const bookmarkLink = container.querySelector<HTMLAnchorElement>('a[href="https://example.com"]')!;
  expect(bookmarkLink).not.toBeNull();
  expect(bookmarkLink.getAttribute('title')).toBeNull();
  await act(async () => {
    bookmarkLink.focus();
  });
  const tooltip = document.querySelector('[role="tooltip"]');
  expect(tooltip?.textContent).toBe('Example');
  expect(tooltip?.textContent).not.toContain('Desc');
  expect(tooltip?.textContent).not.toContain('example.com');
  expect(tooltip?.textContent).not.toContain('常用');
});
