import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, expect, it } from 'vitest';

import {
  adminHeaders,
  apiFetch,
  createBookmark,
  createCategory,
  getSnapshot,
  resetDatabase,
} from './_helpers';

beforeEach(() => resetDatabase());

afterEach(async () => {
  await env.DB.prepare('DROP TRIGGER IF EXISTS fail_write').run();
  await env.DB.prepare('DROP TRIGGER IF EXISTS unpin_concurrent_target').run();
});

it('rolls back category reorder atomically if a statement fails mid-batch', async () => {
  const first = await createCategory({ name: 'First', visibility: 'public' });
  const second = await createCategory({ name: 'Second', visibility: 'public' });
  const third = await createCategory({ name: 'Third', visibility: 'public' });
  const before = (await getSnapshot(adminHeaders)).categories
    .filter((c) => c.parentId === null)
    .map((c) => ({ id: c.id, sortOrder: c.sortOrder }));

  await env.DB.prepare(
    `CREATE TRIGGER fail_write BEFORE UPDATE OF sort_order ON categories
     WHEN NEW.id = ${second.id}
     BEGIN SELECT RAISE(ABORT, 'injected write failure'); END`,
  ).run();

  const failed = await apiFetch('/categories/reorder', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ ids: [second.id, first.id, third.id] }),
  });
  expect(failed.status).toBe(500);

  const after = (await getSnapshot(adminHeaders)).categories
    .filter((c) => c.parentId === null)
    .map((c) => ({ id: c.id, sortOrder: c.sortOrder }));
  expect(after).toEqual(before);
});

it('rolls back pinned bookmark reorder atomically across chunks if a later chunk fails mid-batch', async () => {
  const createdIds: number[] = [];
  for (let i = 1; i <= 35; i += 1) {
    const bm = await createBookmark({
      title: `Pinned ${i}`,
      url: `https://atomic-pinned-${i}.example.com`,
      pinned: true,
    });
    createdIds.push(bm.id);
  }
  const before = (await getSnapshot(adminHeaders)).bookmarks
    .filter((b) => b.pinned)
    .sort((a, b) => (a.pinnedOrder ?? 0) - (b.pinnedOrder ?? 0) || a.id - b.id)
    .map((b) => ({ id: b.id, pinnedOrder: b.pinnedOrder }));

  const reversed = [...createdIds].reverse();
  const secondChunkTargetId = reversed[32]!;

  await env.DB.prepare(
    `CREATE TRIGGER fail_write BEFORE UPDATE OF pinned_order ON bookmarks
     WHEN NEW.id = ${secondChunkTargetId}
     BEGIN SELECT RAISE(ABORT, 'injected pinned reorder failure'); END`,
  ).run();

  const failed = await apiFetch('/bookmarks/pinned/reorder', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ ids: reversed }),
  });
  expect(failed.status).toBe(500);

  const after = (await getSnapshot(adminHeaders)).bookmarks
    .filter((b) => b.pinned)
    .sort((a, b) => (a.pinnedOrder ?? 0) - (b.pinnedOrder ?? 0) || a.id - b.id)
    .map((b) => ({ id: b.id, pinnedOrder: b.pinnedOrder }));
  expect(after).toEqual(before);
});

it('skips updating pinned_order for a bookmark concurrently unpinned between validation and chunk write', async () => {
  const createdIds: number[] = [];
  for (let i = 1; i <= 35; i += 1) {
    const bm = await createBookmark({
      title: `Guard ${i}`,
      url: `https://guard-pinned-${i}.example.com`,
      pinned: true,
    });
    createdIds.push(bm.id);
  }
  const reversed = [...createdIds].reverse();
  const firstChunkTriggerId = reversed[0]!;
  const secondChunkUnpinnedId = reversed[32]!;

  // Simulate another writer unpinning an item in chunk 2 while chunk 1 is executing
  await env.DB.prepare(
    `CREATE TRIGGER unpin_concurrent_target AFTER UPDATE OF pinned_order ON bookmarks
     WHEN NEW.id = ${firstChunkTriggerId}
     BEGIN
       UPDATE bookmarks SET pinned = 0, pinned_order = NULL WHERE id = ${secondChunkUnpinnedId};
     END`,
  ).run();

  const res = await apiFetch('/bookmarks/pinned/reorder', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ ids: reversed }),
  });
  expect(res.status).toBe(204);

  const row = await env.DB.prepare('SELECT pinned, pinned_order FROM bookmarks WHERE id = ?')
    .bind(secondChunkUnpinnedId)
    .first<{ pinned: number; pinned_order: number | null }>();
  expect(row).toEqual({ pinned: 0, pinned_order: null });
});

it('rolls back batch bookmark move atomically across chunks if a later chunk fails mid-batch', async () => {
  const target = await createCategory({ name: 'Atomic Move Target', visibility: 'public' });
  const ids: number[] = [];
  for (let i = 1; i <= 25; i += 1) {
    const bm = await createBookmark({
      title: `Atomic Move ${i}`,
      url: `https://atomic-move-${i}.example.com`,
      categoryId: null,
    });
    ids.push(bm.id);
  }
  const secondChunkTargetId = ids[22]!;

  await env.DB.prepare(
    `CREATE TRIGGER fail_write BEFORE UPDATE OF category_id ON bookmarks
     WHEN NEW.id = ${secondChunkTargetId}
     BEGIN SELECT RAISE(ABORT, 'injected batch move failure'); END`,
  ).run();

  const failed = await apiFetch('/bookmarks/batch', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ action: 'move', categoryId: target.id, ids }),
  });
  expect(failed.status).toBe(500);

  const after = await getSnapshot(adminHeaders);
  expect(after.bookmarks.filter((b) => b.categoryId === target.id)).toHaveLength(0);
  expect(after.bookmarks.filter((b) => b.categoryId === null)).toHaveLength(25);
});

it('rolls back batch bookmark delete atomically across chunks if a later chunk fails mid-batch', async () => {
  const ids: number[] = [];
  for (let i = 1; i <= 100; i += 1) {
    const bm = await createBookmark({
      title: `Atomic Del ${i}`,
      url: `https://atomic-del-${i}.example.com`,
      categoryId: null,
    });
    ids.push(bm.id);
  }
  const secondChunkTargetId = ids[95]!;

  await env.DB.prepare(
    `CREATE TRIGGER fail_write BEFORE DELETE ON bookmarks
     WHEN OLD.id = ${secondChunkTargetId}
     BEGIN SELECT RAISE(ABORT, 'injected batch delete failure'); END`,
  ).run();

  const failed = await apiFetch('/bookmarks/batch', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ action: 'delete', ids }),
  });
  expect(failed.status).toBe(500);

  const after = (await getSnapshot(adminHeaders)).bookmarks;
  expect(after).toHaveLength(100);
});

it('rolls back batch bookmark visibility atomically across chunks if a later chunk fails mid-batch', async () => {
  const ids: number[] = [];
  for (let i = 1; i <= 100; i += 1) {
    const bm = await createBookmark({
      title: `Atomic Vis ${i}`,
      url: `https://atomic-vis-${i}.example.com`,
      visibility: 'private',
    });
    ids.push(bm.id);
  }
  const secondChunkTargetId = ids[95]!;

  await env.DB.prepare(
    `CREATE TRIGGER fail_write BEFORE UPDATE OF visibility ON bookmarks
     WHEN NEW.id = ${secondChunkTargetId}
     BEGIN SELECT RAISE(ABORT, 'injected batch visibility failure'); END`,
  ).run();

  const failed = await apiFetch('/bookmarks/batch', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ action: 'visibility', visibility: 'public', ids }),
  });
  expect(failed.status).toBe(500);

  const after = await getSnapshot(adminHeaders);
  expect(after.bookmarks.every((b) => b.visibility === 'private')).toBe(true);
});

it('rolls back batch bookmark pin and unpin atomically across chunks if a later chunk fails mid-batch', async () => {
  const ids: number[] = [];
  for (let i = 1; i <= 100; i += 1) {
    const bm = await createBookmark({
      title: `Atomic Pin ${i}`,
      url: `https://atomic-pin-${i}.example.com`,
      pinned: false,
    });
    ids.push(bm.id);
  }
  const secondPinChunkTargetId = ids[35]!;

  await env.DB.prepare(
    `CREATE TRIGGER fail_write BEFORE UPDATE OF pinned ON bookmarks
     WHEN NEW.id = ${secondPinChunkTargetId}
     BEGIN SELECT RAISE(ABORT, 'injected batch pin failure'); END`,
  ).run();

  const failedPin = await apiFetch('/bookmarks/batch', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ action: 'pin', ids }),
  });
  expect(failedPin.status).toBe(500);

  const afterFailedPin = await getSnapshot(adminHeaders);
  expect(afterFailedPin.bookmarks.every((b) => !b.pinned && b.pinnedOrder === null)).toBe(true);

  await env.DB.prepare('DROP TRIGGER IF EXISTS fail_write').run();
  const pinnedOk = await apiFetch('/bookmarks/batch', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ action: 'pin', ids }),
  });
  expect(pinnedOk.status).toBe(200);

  const secondUnpinChunkTargetId = ids[95]!;
  await env.DB.prepare(
    `CREATE TRIGGER fail_write BEFORE UPDATE OF pinned ON bookmarks
     WHEN NEW.id = ${secondUnpinChunkTargetId}
     BEGIN SELECT RAISE(ABORT, 'injected batch unpin failure'); END`,
  ).run();

  const failedUnpin = await apiFetch('/bookmarks/batch', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ action: 'unpin', ids }),
  });
  expect(failedUnpin.status).toBe(500);

  const afterFailedUnpin = await getSnapshot(adminHeaders);
  expect(afterFailedUnpin.bookmarks.every((b) => b.pinned && b.pinnedOrder !== null)).toBe(true);
});
