import type { SnapshotPayload } from '@shared/api/types';

import { DEFAULT_PUBLIC_SETTINGS } from '@shared';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const baseSettings = { ...DEFAULT_PUBLIC_SETTINGS };

function makeSnapshot(overrides: Partial<SnapshotPayload> = {}): SnapshotPayload {
  return {
    authed: false,
    persistent: false,
    settings: baseSettings,
    categories: [],
    bookmarks: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('公开与受信任私有快照按作用域保存在 IndexedDB，模块重载后仍可读取', async () => {
  const pub = makeSnapshot({
    authed: false,
    persistent: false,
    bookmarks: [
      {
        id: 1,
        title: '公开站点',
        url: 'https://public.example.com',
        description: null,
        iconUrl: null,
        visibility: 'public',
        effectiveVisibility: 'public',
        sortOrder: 0,
        pinned: false,
        pinnedOrder: null,
        categoryId: null,
        categorySlug: null,
        categoryName: null,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ],
  });
  const priv = makeSnapshot({
    authed: true,
    persistent: true,
    bookmarks: [
      {
        id: 2,
        title: '私有站点',
        url: 'https://private.example.com',
        description: null,
        iconUrl: null,
        visibility: 'private',
        effectiveVisibility: 'private',
        sortOrder: 0,
        pinned: false,
        pinnedOrder: null,
        categoryId: null,
        categorySlug: null,
        categoryName: null,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ],
  });

  const first = await import('@/features/snapshot/offlineStorage');
  await first.snapshotOfflineStorage.write('public', pub);
  await first.snapshotOfflineStorage.write('private', priv);

  vi.resetModules();
  const second = await import('@/features/snapshot/offlineStorage');
  expect((await second.snapshotOfflineStorage.read('public'))?.payload).toEqual(pub);
  expect((await second.snapshotOfflineStorage.read('private'))?.payload).toEqual(priv);
});

it('纵深门控拒绝非信任会话或鉴权作用域错配的写入', async () => {
  const { snapshotOfflineStorage } = await import('@/features/snapshot/offlineStorage');

  // 非信任管理员（persistent=false）绝不落盘
  await snapshotOfflineStorage.write('private', makeSnapshot({ authed: true, persistent: false }));
  expect(await snapshotOfflineStorage.read('private')).toBeNull();

  // 访客快照绝不写入 private 作用域
  await snapshotOfflineStorage.write('private', makeSnapshot({ authed: false, persistent: false }));
  expect(await snapshotOfflineStorage.read('private')).toBeNull();

  // 已认证快照绝不写入 public 作用域
  await snapshotOfflineStorage.write('public', makeSnapshot({ authed: true, persistent: true }));
  expect(await snapshotOfflineStorage.read('public')).toBeNull();
});

it('七天后过期的快照会被删除并返回 null', async () => {
  const { snapshotOfflineStorage } = await import('@/features/snapshot/offlineStorage');
  const now = Date.now();
  await snapshotOfflineStorage.write('public', makeSnapshot());
  vi.spyOn(Date, 'now').mockReturnValue(now + 8 * 86400_000);
  expect(await snapshotOfflineStorage.read('public')).toBeNull();
});

it('clearPrivate 会阻止尚未完成的私有写入复活旧数据，同时保留公开快照', async () => {
  const { snapshotOfflineStorage } = await import('@/features/snapshot/offlineStorage');
  const pub = makeSnapshot({ authed: false, persistent: false });
  await snapshotOfflineStorage.write('public', pub);

  const pendingPrivate = snapshotOfflineStorage.write(
    'private',
    makeSnapshot({ authed: true, persistent: true }),
  );
  await snapshotOfflineStorage.clearPrivate();
  await pendingPrivate;

  expect(await snapshotOfflineStorage.read('private')).toBeNull();
  expect((await snapshotOfflineStorage.read('public'))?.payload).toEqual(pub);
});

it('切换全局 indexedDB 工厂时自动重新打开，避免跨测试污染', async () => {
  const { snapshotOfflineStorage } = await import('@/features/snapshot/offlineStorage');
  await snapshotOfflineStorage.write('public', makeSnapshot());
  expect(await snapshotOfflineStorage.read('public')).not.toBeNull();

  vi.stubGlobal('indexedDB', new IDBFactory());
  expect(await snapshotOfflineStorage.read('public')).toBeNull();
});

it('浏览器不提供 indexedDB 时静默降级', async () => {
  vi.stubGlobal('indexedDB', undefined);
  const { snapshotOfflineStorage } = await import('@/features/snapshot/offlineStorage');
  await expect(snapshotOfflineStorage.write('public', makeSnapshot())).resolves.toBeUndefined();
  await expect(snapshotOfflineStorage.read('public')).resolves.toBeNull();
  await expect(snapshotOfflineStorage.clearPrivate()).resolves.toBeUndefined();
  await expect(snapshotOfflineStorage.clearAll()).resolves.toBeUndefined();
});
