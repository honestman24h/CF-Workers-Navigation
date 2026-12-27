import type { Bookmark } from '../../src/shared/api/types';

import { beforeEach, describe, expect, it } from 'vitest';

import {
  adminHeaders,
  apiFetch,
  apiJson,
  createBookmark,
  createCategory,
  getSnapshot,
  resetDatabase,
} from './_helpers';

describe('bookmarks CRUD, dedupe and reorder', () => {
  beforeEach(() => resetDatabase());

  it('creates, updates, and hard-deletes bookmarks cleanly', async () => {
    const category = await createCategory({ name: 'Dev' });
    const created = await createBookmark({
      title: 'Cloudflare',
      url: 'https://cloudflare.com',
      description: 'Edge platform',
      categoryId: category.id,
      visibility: 'public',
    });
    expect(created).toMatchObject({
      title: 'Cloudflare',
      categoryId: category.id,
      categorySlug: 'dev',
      visibility: 'public',
      effectiveVisibility: 'public',
    });

    const updated = await apiJson<Bookmark>(`/bookmarks/${created.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ title: 'CF Workers', description: null }),
    });
    expect(updated).toMatchObject({
      id: created.id,
      title: 'CF Workers',
      description: null,
    });

    const deleted = await apiFetch(`/bookmarks/${created.id}`, {
      method: 'DELETE',
      headers: adminHeaders,
    });
    expect(deleted.status).toBe(204);

    // Hard deleted: cannot be deleted again and immediately absent from snapshot
    const deletedAgain = await apiFetch(`/bookmarks/${created.id}`, {
      method: 'DELETE',
      headers: adminHeaders,
    });
    expect(deletedAgain.status).toBe(404);
    expect((await getSnapshot(adminHeaders)).bookmarks).toEqual([]);
  });

  it('enforces normalized URL uniqueness within the same category and uncategorized, while allowing duplicates across categories', async () => {
    const catA = await createCategory({ name: 'A' });
    const catB = await createCategory({ name: 'B' });

    await createBookmark({
      title: 'First',
      url: 'https://example.com/path/',
      categoryId: catA.id,
    });
    const dupSameCat = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        title: 'Dup',
        url: 'https://EXAMPLE.COM/path',
        categoryId: catA.id,
      }),
    });
    expect(dupSameCat.status).toBe(409);

    // Allowed in another category
    const otherCat = await createBookmark({
      title: 'In B',
      url: 'https://example.com/path',
      categoryId: catB.id,
    });
    expect(otherCat.categoryId).toBe(catB.id);

    // Allowed once in uncategorized, second collides
    await createBookmark({ title: 'Loose 1', url: 'https://example.com/path' });
    const dupLoose = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ title: 'Loose 2', url: 'https://example.com/path/' }),
    });
    expect(dupLoose.status).toBe(409);
  });

  it('rejects invalid URLs, missing categories and empty updates', async () => {
    expect(
      (
        await apiFetch('/bookmarks', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ title: 'Bad', url: 'javascript:alert(1)' }),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await apiFetch('/bookmarks', {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ title: 'NoCat', url: 'https://ok.example.com', categoryId: 9999 }),
        })
      ).status,
    ).toBe(404);

    const created = await createBookmark({ title: 'OK', url: 'https://ok.example.com' });
    expect(
      (
        await apiFetch(`/bookmarks/${created.id}`, {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(400);
  });

  it('reorders bookmarks atomically within a single category and rejects cross-category reorder', async () => {
    const catA = await createCategory({ name: 'Group A' });
    const catB = await createCategory({ name: 'Group B' });
    const b1 = await createBookmark({
      title: 'One',
      url: 'https://1.example.com',
      categoryId: catA.id,
    });
    const b2 = await createBookmark({
      title: 'Two',
      url: 'https://2.example.com',
      categoryId: catA.id,
    });
    const b3 = await createBookmark({
      title: 'Three',
      url: 'https://3.example.com',
      categoryId: catA.id,
    });
    const other = await createBookmark({
      title: 'Other',
      url: 'https://4.example.com',
      categoryId: catB.id,
    });

    const cross = await apiFetch('/bookmarks/reorder', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ ids: [b1.id, other.id] }),
    });
    expect(cross.status).toBe(400);

    const ok = await apiFetch('/bookmarks/reorder', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ ids: [b3.id, b1.id, b2.id] }),
    });
    expect(ok.status).toBe(204);

    const snap = await getSnapshot(adminHeaders);
    const inGroupA = snap.bookmarks.filter((b) => b.categoryId === catA.id).map((b) => b.id);
    expect(inGroupA).toEqual([b3.id, b1.id, b2.id]);

    // Reorder uncategorized bookmarks and reject mixing uncategorized with categorized
    const u1 = await createBookmark({ title: 'Loose 1', url: 'https://u1.example.com' });
    const u2 = await createBookmark({ title: 'Loose 2', url: 'https://u2.example.com' });
    const u3 = await createBookmark({ title: 'Loose 3', url: 'https://u3.example.com' });

    const mixReorder = await apiFetch('/bookmarks/reorder', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ ids: [u1.id, b1.id] }),
    });
    expect(mixReorder.status).toBe(400);

    const uncatReorder = await apiFetch('/bookmarks/reorder', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ ids: [u3.id, u1.id, u2.id] }),
    });
    expect(uncatReorder.status).toBe(204);

    const afterUncat = (await getSnapshot(adminHeaders)).bookmarks
      .filter((b) => b.categoryId === null)
      .map((b) => b.id);
    expect(afterUncat).toEqual([u3.id, u1.id, u2.id]);
  });

  it('supports adding an independent copy into 常用 with solidified visibility and removing only the copy', async () => {
    const initial = await getSnapshot(adminHeaders);
    const common = initial.categories.find((c) => c.systemKey === 'common')!;
    const privateCat = await createCategory({ name: '内部系统', visibility: 'private' });

    const original = await createBookmark({
      title: '内网面板',
      url: 'https://internal-panel.example.com',
      description: '仅管理员可见',
      categoryId: privateCat.id,
      visibility: 'public',
    });
    expect(original.effectiveVisibility).toBe('private');

    // Add to 常用 using original.effectiveVisibility so private content never leaks
    const copy = await createBookmark({
      title: original.title,
      url: original.url,
      description: original.description,
      iconUrl: original.iconUrl,
      categoryId: common.id,
      visibility: original.effectiveVisibility,
    });
    expect(copy.categoryId).toBe(common.id);
    expect(copy.visibility).toBe('private');
    expect(copy.effectiveVisibility).toBe('private');

    // Guest cannot see either copy
    expect((await getSnapshot()).bookmarks).toEqual([]);

    // Adding the same URL again into 常用 is rejected with 409
    const duplicateInCommon = await apiFetch('/bookmarks', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        title: original.title,
        url: 'https://INTERNAL-PANEL.example.com/',
        categoryId: common.id,
        visibility: 'private',
      }),
    });
    expect(duplicateInCommon.status).toBe(409);

    // Removing the copy in 常用 leaves the original bookmark untouched
    expect(
      (await apiFetch(`/bookmarks/${copy.id}`, { method: 'DELETE', headers: adminHeaders })).status,
    ).toBe(204);
    const after = await getSnapshot(adminHeaders);
    expect(after.bookmarks.map((b) => b.id)).toEqual([original.id]);
  });

  it('supports entity-level pinned creation, toggle, stable pinnedOrder on edits, and independent pinning for duplicate URLs across categories', async () => {
    const catA = await createCategory({ name: 'Frontend', visibility: 'public' });
    const catB = await createCategory({ name: 'Backend', visibility: 'public' });

    // 1. Default creation is unpinned
    const bmA = await createBookmark({
      title: 'Docs in A',
      url: 'https://shared.example.com',
      categoryId: catA.id,
      visibility: 'public',
    });
    expect(bmA).toMatchObject({ pinned: false, pinnedOrder: null });

    // 2. Creating with pinned=true appends to pinned tail starting at 0
    const bmPinned0 = await createBookmark({
      title: 'Loose Pinned',
      url: 'https://first-pinned.example.com',
      visibility: 'public',
      pinned: true,
    });
    expect(bmPinned0).toMatchObject({ categoryId: null, pinned: true, pinnedOrder: 0 });

    const bmPinned1 = await createBookmark({
      title: 'Docs in B',
      url: 'https://shared.example.com',
      categoryId: catB.id,
      visibility: 'public',
      pinned: true,
    });
    expect(bmPinned1).toMatchObject({ categoryId: catB.id, pinned: true, pinnedOrder: 1 });

    // Same normalized URL in catA remains unpinned (entity-level, no URL cross-coupling)
    const snapBeforePinA = await getSnapshot(adminHeaders);
    expect(snapBeforePinA.bookmarks.find((b) => b.id === bmA.id)).toMatchObject({
      pinned: false,
      pinnedOrder: null,
    });

    // 3. Updating unpinned bmA to pinned=true appends to tail (order 2), allowing both same-URL entities to be pinned
    const pinnedA = await apiJson<Bookmark>(`/bookmarks/${bmA.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ pinned: true }),
    });
    expect(pinnedA).toMatchObject({ id: bmA.id, pinned: true, pinnedOrder: 2 });

    // 4. Editing a pinned bookmark or re-sending pinned=true preserves its existing pinnedOrder
    const editedPinned1 = await apiJson<Bookmark>(`/bookmarks/${bmPinned1.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ title: 'Docs in B Updated', pinned: true }),
    });
    expect(editedPinned1).toMatchObject({
      id: bmPinned1.id,
      title: 'Docs in B Updated',
      pinned: true,
      pinnedOrder: 1,
    });

    const editedTitleOnly = await apiJson<Bookmark>(`/bookmarks/${bmPinned0.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ title: 'Loose Pinned V2' }),
    });
    expect(editedTitleOnly).toMatchObject({
      id: bmPinned0.id,
      title: 'Loose Pinned V2',
      pinned: true,
      pinnedOrder: 0,
    });

    // 5. Unpinning clears pinnedOrder to null without affecting other same-URL entity
    const unpinnedB = await apiJson<Bookmark>(`/bookmarks/${bmPinned1.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ pinned: false }),
    });
    expect(unpinnedB).toMatchObject({ id: bmPinned1.id, pinned: false, pinnedOrder: null });

    const snapAfterUnpin = await getSnapshot(adminHeaders);
    expect(snapAfterUnpin.bookmarks.find((b) => b.id === bmA.id)).toMatchObject({
      pinned: true,
      pinnedOrder: 2,
    });

    // 6. Re-pinning appends after current max pinnedOrder (2 -> 3)
    const repinnedB = await apiJson<Bookmark>(`/bookmarks/${bmPinned1.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ pinned: true }),
    });
    expect(repinnedB).toMatchObject({ id: bmPinned1.id, pinned: true, pinnedOrder: 3 });

    // 7. Deleting a pinned bookmark removes it from snapshot pinned collection immediately
    expect(
      (await apiFetch(`/bookmarks/${bmA.id}`, { method: 'DELETE', headers: adminHeaders })).status,
    ).toBe(204);
    const snapAfterDelete = await getSnapshot(adminHeaders);
    expect(snapAfterDelete.bookmarks.filter((b) => b.pinned).map((b) => b.id)).toEqual([
      bmPinned1.id,
      bmPinned0.id,
    ]);
  });
});
