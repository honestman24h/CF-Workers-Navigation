import type { SnapshotPayload } from '@shared/api/types';

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { Provider, createStore } from 'jotai';
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { NavigationPage } from '@/features/navigation/NavigationPage';
import { parseNavigationSearch } from '@/features/navigation/search';

import { buttonWithText, click, mount } from '../../render';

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
  settings: { backgroundImageUrl: '', backgroundImageEnabled: false },
  categories: [
    {
      id: 1,
      name: '常用',
      slug: 'common',
      parentId: null,
      icon: null,
      sortOrder: 0,
      bookmarkCount: 0,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
    {
      id: 2,
      name: '阅读',
      slug: 'reading',
      parentId: null,
      icon: null,
      sortOrder: 1,
      bookmarkCount: 0,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
  ],
  bookmarks: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.mocked(api.getSnapshot).mockResolvedValue(snap);
});

it('restores selected category across browser back and forward navigation', async () => {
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

  const { container } = await mount(
    <Provider store={createStore()}>
      <RouterProvider router={router} />
    </Provider>,
  );
  await act(async () => {
    await router.load();
  });

  await click(buttonWithText(container, '阅读'));
  expect(router.state.location.search).toEqual({ category: 'reading' });

  await act(async () => {
    router.history.back();
    await router.load();
  });
  expect(router.state.location.search).toEqual({});

  await act(async () => {
    router.history.forward();
    await router.load();
  });
  expect(router.state.location.search).toEqual({ category: 'reading' });
});
