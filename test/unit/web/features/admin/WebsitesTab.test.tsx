import type { Bookmark, Category, SnapshotPayload } from '@shared/api/types';

import { Provider, createStore } from 'jotai';
import { beforeEach, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { WebsitesTab } from '@/features/admin/WebsitesTab';

import { buttonWithText, click, fill, mount } from '../../render';

vi.mock('@/features/auth/useAuthContext', () => ({
  useAuthContext: () => ({ authed: true, logout: vi.fn() }),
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
    name: '开发',
    slug: 'dev',
    parentId: null,
    icon: null,
    sortOrder: 0,
    bookmarkCount: 2,
    visibility: 'public',
    effectiveVisibility: 'public',
  },
];

const bookmarks: Bookmark[] = [
  {
    id: 1,
    title: 'Cloudflare Docs',
    url: 'https://developers.cloudflare.com',
    description: 'Workers documentation',
    iconUrl: null,
    categoryId: 1,
    categorySlug: 'dev',
    categoryName: '开发',
    visibility: 'public',
    effectiveVisibility: 'public',
    sortOrder: 0,
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
  },
  {
    id: 2,
    title: 'MDN',
    url: 'https://developer.mozilla.org',
    description: 'Web standards',
    iconUrl: null,
    categoryId: null,
    categorySlug: null,
    categoryName: null,
    visibility: 'private',
    effectiveVisibility: 'private',
    sortOrder: 0,
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
  },
];

const snap: SnapshotPayload = {
  authed: true,
  persistent: true,
  settings: { backgroundImageUrl: '', backgroundImageEnabled: false },
  categories,
  bookmarks,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getSnapshot).mockResolvedValue(snap);
  vi.mocked(api.deleteBookmark).mockResolvedValue(undefined);
});

it('renders snapshot bookmarks without archive/trash/tag/pagination controls and filters locally', async () => {
  const { container } = await mount(
    <Provider store={createStore()}>
      <WebsitesTab />
    </Provider>,
  );

  expect(api.getSnapshot).toHaveBeenCalledOnce();
  expect(container.textContent).toContain('Cloudflare Docs');
  expect(container.textContent).toContain('MDN');
  expect(container.textContent).not.toContain('已归档');
  expect(container.textContent).not.toContain('回收站');

  const input = container.querySelector<HTMLInputElement>('input[aria-label="筛选书签"]')!;
  await fill(input, 'standards');
  expect(container.textContent).toContain('MDN');
  expect(container.textContent).not.toContain('Cloudflare Docs');
  // Local filter triggers zero extra API requests
  expect(api.getSnapshot).toHaveBeenCalledOnce();
});

it('hard-deletes a bookmark after confirmation and refreshes snapshot', async () => {
  const { container } = await mount(
    <Provider store={createStore()}>
      <WebsitesTab />
    </Provider>,
  );

  await click(container.querySelector<HTMLButtonElement>('[aria-label="删除 Cloudflare Docs"]')!);
  expect(document.body.textContent).toContain('删除后无法恢复');
  await click(buttonWithText(document.body, '确认删除'));
  expect(api.deleteBookmark).toHaveBeenCalledWith(1);
  expect(api.getSnapshot).toHaveBeenCalledTimes(2);
});
