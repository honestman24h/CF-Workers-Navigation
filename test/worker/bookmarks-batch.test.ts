import type {
  BookmarkBatchDeleteResponse,
  BookmarkBatchMoveResponse,
  BookmarkBatchPinResponse,
  BookmarkBatchUnpinResponse,
  BookmarkBatchVisibilityResponse,
} from '../../src/shared/api/types';

import { beforeEach, describe, expect, it } from 'vitest';

import {
  adminHeaders,
  apiFetch,
  apiJson,
  authOnlyHeaders,
  createBookmark,
  createCategory,
  getSnapshot,
  resetDatabase,
} from './_helpers';

beforeEach(() => resetDatabase());

describe('POST /api/v1/bookmarks/batch auth, CSRF, and validation', () => {
  it('requires authentication and enforces same-origin CSRF', async () => {
    const unauth = await apiFetch('/bookmarks/batch', {
      method: 'POST',
      headers: { Origin: 'https://example.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete', ids: [1] }),
    });
    expect(unauth.status).toBe(401);

    const crossOrigin = await apiFetch('/bookmarks/batch', {
      method: 'POST',
      headers: {
        ...authOnlyHeaders,
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'delete', ids: [1] }),
    });
    expect(crossOrigin.status).toBe(403);
  });

  it('validates action and ids (1..500 positive integers)', async () => {
    const emptyRes = await apiFetch('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'delete', ids: [] }),
    });
    expect(emptyRes.status).toBe(400);

    const overLimitIds = Array.from({ length: 501 }, (_, idx) => idx + 1);
    const overLimitRes = await apiFetch('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'delete', ids: overLimitIds }),
    });
    expect(overLimitRes.status).toBe(400);

    const nonPositiveRes = await apiFetch('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'delete', ids: [0, -2] }),
    });
    expect(nonPositiveRes.status).toBe(400);

    const unknownActionRes = await apiFetch('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'archive', ids: [1] }),
    });
    expect(unknownActionRes.status).toBe(400);
  });
});

describe('POST /api/v1/bookmarks/batch delete action', () => {
  it('hard-deletes existing bookmarks, deduplicates ids, and silently skips missing ids', async () => {
    const bm1 = await createBookmark({ title: 'One', url: 'https://one.example.com' });
    const bm2 = await createBookmark({ title: 'Two', url: 'https://two.example.com' });
    const bm3 = await createBookmark({ title: 'Keep', url: 'https://keep.example.com' });

    const result = await apiJson<BookmarkBatchDeleteResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'delete',
        ids: [bm1.id, bm2.id, bm1.id, 999999],
      }),
    });

    expect(result).toEqual({ affected: 2, skippedMissing: 1 });

    const snapshot = await getSnapshot(adminHeaders);
    expect(snapshot.bookmarks.map((b) => b.id)).toEqual([bm3.id]);
  });

  it('chunks large batch deletes within D1 100 bind-parameter budget', async () => {
    const createdIds: number[] = [];
    for (let i = 1; i <= 115; i += 1) {
      const bm = await createBookmark({
        title: `Del ${i}`,
        url: `https://bulk-del-${i}.example.com`,
      });
      createdIds.push(bm.id);
    }

    const result = await apiJson<BookmarkBatchDeleteResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'delete',
        ids: [...createdIds, 888888, 888889],
      }),
    });

    expect(result).toEqual({ affected: 115, skippedMissing: 2 });
    const snapshot = await getSnapshot(adminHeaders);
    expect(snapshot.bookmarks).toHaveLength(0);
  });
});

describe('POST /api/v1/bookmarks/batch move action', () => {
  it('returns 404 when target category does not exist', async () => {
    const bm = await createBookmark({ title: 'A', url: 'https://a.example.com' });
    const res = await apiFetch('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'move', ids: [bm.id], categoryId: 99999 }),
    });
    expect(res.status).toBe(404);
  });

  it('moves bookmarks to target category/uncategorized with contiguous sortOrder, idempotent same-category skip, conflict skip, and missing skip', async () => {
    const catA = await createCategory({ name: 'Cat A', visibility: 'public' });
    const catB = await createCategory({ name: 'Cat B', visibility: 'public' });
    const target = await createCategory({ name: 'Target', visibility: 'public' });
    const targetChild = await createCategory({
      name: 'Target Child',
      parentId: target.id,
      visibility: 'public',
    });

    // Target already has 2 items (sortOrder 0 and 1)
    const existingTarget1 = await createBookmark({
      title: 'Existing 1',
      url: 'https://target-existing.example.com/',
      categoryId: targetChild.id,
    });
    const existingTarget2 = await createBookmark({
      title: 'Existing 2',
      url: 'https://target-stay.example.com',
      categoryId: targetChild.id,
    });

    // Sources in catA and catB
    const move1 = await createBookmark({
      title: 'Move 1',
      url: 'https://unique-one.example.com',
      categoryId: catA.id,
    });
    // Conflicts with existingTarget1 after URL normalization (case + trailing slash)
    const conflictTarget = await createBookmark({
      title: 'Conflict With Target',
      url: 'https://TARGET-EXISTING.EXAMPLE.COM',
      categoryId: catA.id,
    });
    // Intra-batch conflict: first (catA) wins, second (catB) is skipped
    const intraFirst = await createBookmark({
      title: 'Intra First',
      url: 'https://dup-in-batch.example.com/path',
      categoryId: catA.id,
    });
    const intraSecond = await createBookmark({
      title: 'Intra Second',
      url: 'https://DUP-IN-BATCH.example.com/path',
      categoryId: catB.id,
    });
    const moveFromUncategorized = await createBookmark({
      title: 'From Uncategorized',
      url: 'https://from-uncat.example.com',
      categoryId: null,
    });

    const result = await apiJson<BookmarkBatchMoveResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'move',
        categoryId: targetChild.id,
        ids: [
          existingTarget2.id, // already in targetChild -> idempotent skip
          move1.id, // moved -> sortOrder 2
          conflictTarget.id, // conflicts with existingTarget1 -> skippedConflicts
          intraFirst.id, // moved -> sortOrder 3
          intraSecond.id, // conflicts with intraFirst -> skippedConflicts
          moveFromUncategorized.id, // moved -> sortOrder 4
          move1.id, // duplicate id in payload -> deduplicated
          777777, // missing -> skippedMissing
        ],
      }),
    });

    expect(result).toEqual({
      affected: 3,
      skippedConflicts: 2,
      skippedMissing: 1,
    });

    const snapshot = await getSnapshot(adminHeaders);
    const byId = new Map(snapshot.bookmarks.map((b) => [b.id, b]));

    expect(byId.get(existingTarget1.id)?.sortOrder).toBe(0);
    expect(byId.get(existingTarget2.id)?.sortOrder).toBe(1);
    expect(byId.get(move1.id)?.categoryId).toBe(targetChild.id);
    expect(byId.get(move1.id)?.sortOrder).toBe(2);
    expect(byId.get(intraFirst.id)?.categoryId).toBe(targetChild.id);
    expect(byId.get(intraFirst.id)?.sortOrder).toBe(3);
    expect(byId.get(moveFromUncategorized.id)?.categoryId).toBe(targetChild.id);
    expect(byId.get(moveFromUncategorized.id)?.sortOrder).toBe(4);

    // Conflicted bookmarks remain untouched in their original categories
    expect(byId.get(conflictTarget.id)?.categoryId).toBe(catA.id);
    expect(byId.get(intraSecond.id)?.categoryId).toBe(catB.id);

    // Now move a bookmark to uncategorized (categoryId: null)
    const toUncat = await apiJson<BookmarkBatchMoveResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'move',
        categoryId: null,
        ids: [move1.id],
      }),
    });
    expect(toUncat).toEqual({ affected: 1, skippedConflicts: 0, skippedMissing: 0 });
    const afterUncat = await getSnapshot(adminHeaders);
    expect(afterUncat.bookmarks.find((b) => b.id === move1.id)?.categoryId).toBeNull();
  });

  it('applies privacy solidification based on full ancestor chain when moving out of private ancestry', async () => {
    const privateRoot = await createCategory({ name: 'Private Root', visibility: 'private' });
    const publicChildUnderPrivate = await createCategory({
      name: 'Child Under Private',
      parentId: privateRoot.id,
      visibility: 'public',
    });
    const anotherPrivateRoot = await createCategory({
      name: 'Another Private',
      visibility: 'private',
    });
    const publicRoot = await createCategory({ name: 'Public Root', visibility: 'public' });

    const inheritedInChild = await createBookmark({
      title: 'Inherited Private 1',
      url: 'https://secret-child-1.example.com',
      categoryId: publicChildUnderPrivate.id,
      visibility: 'public',
    });
    const inheritedToUncat = await createBookmark({
      title: 'Inherited Private 2',
      url: 'https://secret-child-2.example.com',
      categoryId: publicChildUnderPrivate.id,
      visibility: 'public',
    });
    const inheritedStayPrivateParent = await createBookmark({
      title: 'Inherited Stay Private Parent',
      url: 'https://secret-child-3.example.com',
      categoryId: publicChildUnderPrivate.id,
      visibility: 'public',
    });
    const publicItem = await createBookmark({
      title: 'Public Item',
      url: 'https://public-item.example.com',
      categoryId: null,
      visibility: 'public',
    });

    // Move inheritedInChild & publicItem to publicRoot
    const resPublic = await apiJson<BookmarkBatchMoveResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'move',
        categoryId: publicRoot.id,
        ids: [inheritedInChild.id, publicItem.id],
      }),
    });
    expect(resPublic).toEqual({ affected: 2, skippedConflicts: 0, skippedMissing: 0 });

    // Move inheritedToUncat to uncategorized (null) -> must also solidify to private
    const resUncat = await apiJson<BookmarkBatchMoveResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'move',
        categoryId: null,
        ids: [inheritedToUncat.id],
      }),
    });
    expect(resUncat).toEqual({ affected: 1, skippedConflicts: 0, skippedMissing: 0 });

    // Move inheritedStayPrivateParent to another private category -> explicit visibility remains 'public'
    const resPrivate = await apiJson<BookmarkBatchMoveResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'move',
        categoryId: anotherPrivateRoot.id,
        ids: [inheritedStayPrivateParent.id],
      }),
    });
    expect(resPrivate).toEqual({ affected: 1, skippedConflicts: 0, skippedMissing: 0 });

    const adminSnap = await getSnapshot(adminHeaders);
    const byId = new Map(adminSnap.bookmarks.map((b) => [b.id, b]));
    expect(byId.get(inheritedInChild.id)?.visibility).toBe('private');
    expect(byId.get(inheritedInChild.id)?.effectiveVisibility).toBe('private');
    expect(byId.get(inheritedToUncat.id)?.visibility).toBe('private');
    expect(byId.get(inheritedToUncat.id)?.effectiveVisibility).toBe('private');
    expect(byId.get(inheritedStayPrivateParent.id)?.visibility).toBe('public');
    expect(byId.get(inheritedStayPrivateParent.id)?.effectiveVisibility).toBe('private');
    expect(byId.get(publicItem.id)?.visibility).toBe('public');
    expect(byId.get(publicItem.id)?.effectiveVisibility).toBe('public');

    // Guest snapshot must ONLY see publicItem, zero leakage of solidified items
    const guestSnap = await getSnapshot();
    expect(guestSnap.bookmarks.map((b) => b.id)).toEqual([publicItem.id]);
  });

  it('chunks large batch moves within D1 100 bind-parameter budget', async () => {
    const target = await createCategory({ name: 'Bulk Target', visibility: 'public' });
    const ids: number[] = [];
    for (let i = 1; i <= 45; i += 1) {
      const bm = await createBookmark({
        title: `Bulk Move ${i}`,
        url: `https://bulk-move-${i}.example.com`,
        categoryId: null,
      });
      ids.push(bm.id);
    }

    const res = await apiJson<BookmarkBatchMoveResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'move', categoryId: target.id, ids }),
    });
    expect(res).toEqual({ affected: 45, skippedConflicts: 0, skippedMissing: 0 });

    const snapshot = await getSnapshot(adminHeaders);
    const moved = snapshot.bookmarks
      .filter((b) => b.categoryId === target.id)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    expect(moved.map((b) => b.id)).toEqual(ids);
    expect(moved.map((b) => b.sortOrder)).toEqual(Array.from({ length: 45 }, (_, i) => i));
  });
});

describe('POST /api/v1/bookmarks/batch visibility action', () => {
  it('validates visibility enum value', async () => {
    const bm = await createBookmark({ title: 'V', url: 'https://v.example.com' });
    const res = await apiFetch('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'visibility', ids: [bm.id], visibility: 'internal' }),
    });
    expect(res.status).toBe(400);
  });

  it('updates explicit visibility to public, counts inheritedPrivateCount across direct and ancestor private categories, deduplicates, and skips missing ids', async () => {
    const publicCat = await createCategory({ name: 'Public Cat', visibility: 'public' });
    const privateRoot = await createCategory({ name: 'Private Root', visibility: 'private' });
    const publicChildUnderPrivate = await createCategory({
      name: 'Child Under Private',
      parentId: privateRoot.id,
      visibility: 'public',
    });

    const bmPublicCat = await createBookmark({
      title: 'In Public Cat',
      url: 'https://vis-pub.example.com',
      categoryId: publicCat.id,
      visibility: 'private',
    });
    const bmUncat = await createBookmark({
      title: 'In Uncat',
      url: 'https://vis-uncat.example.com',
      categoryId: null,
      visibility: 'private',
    });
    const bmPrivateRoot = await createBookmark({
      title: 'In Private Root',
      url: 'https://vis-priv-root.example.com',
      categoryId: privateRoot.id,
      visibility: 'private',
    });
    const bmPrivateAncestor = await createBookmark({
      title: 'In Child Of Private',
      url: 'https://vis-priv-anc.example.com',
      categoryId: publicChildUnderPrivate.id,
      visibility: 'private',
    });

    const resPublic = await apiJson<BookmarkBatchVisibilityResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'visibility',
        visibility: 'public',
        ids: [
          bmPublicCat.id,
          bmUncat.id,
          bmPrivateRoot.id,
          bmPrivateAncestor.id,
          bmPublicCat.id,
          999999,
        ],
      }),
    });

    expect(resPublic).toEqual({
      affected: 4,
      inheritedPrivateCount: 2,
      skippedMissing: 1,
    });

    const adminSnap = await getSnapshot(adminHeaders);
    const byId = new Map(adminSnap.bookmarks.map((b) => [b.id, b]));
    expect(byId.get(bmPublicCat.id)?.visibility).toBe('public');
    expect(byId.get(bmPublicCat.id)?.effectiveVisibility).toBe('public');
    expect(byId.get(bmUncat.id)?.visibility).toBe('public');
    expect(byId.get(bmUncat.id)?.effectiveVisibility).toBe('public');
    expect(byId.get(bmPrivateRoot.id)?.visibility).toBe('public');
    expect(byId.get(bmPrivateRoot.id)?.effectiveVisibility).toBe('private');
    expect(byId.get(bmPrivateAncestor.id)?.visibility).toBe('public');
    expect(byId.get(bmPrivateAncestor.id)?.effectiveVisibility).toBe('private');

    // Guest snapshot sees only effectively public bookmarks
    const guestSnap = await getSnapshot();
    expect(guestSnap.bookmarks.map((b) => b.id).sort((a, b) => a - b)).toEqual(
      [bmPublicCat.id, bmUncat.id].sort((a, b) => a - b),
    );

    // Setting back to private reports inheritedPrivateCount = 0
    const resPrivate = await apiJson<BookmarkBatchVisibilityResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'visibility',
        visibility: 'private',
        ids: [bmPublicCat.id, bmPrivateRoot.id, 888888],
      }),
    });
    expect(resPrivate).toEqual({
      affected: 2,
      inheritedPrivateCount: 0,
      skippedMissing: 1,
    });

    const guestAfterPrivate = await getSnapshot();
    expect(guestAfterPrivate.bookmarks.map((b) => b.id)).toEqual([bmUncat.id]);
  });

  it('chunks large batch visibility updates within D1 100 bind-parameter budget', async () => {
    const ids: number[] = [];
    for (let i = 1; i <= 105; i += 1) {
      const bm = await createBookmark({
        title: `Bulk Vis ${i}`,
        url: `https://bulk-vis-${i}.example.com`,
        visibility: 'private',
      });
      ids.push(bm.id);
    }

    const res = await apiJson<BookmarkBatchVisibilityResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'visibility', visibility: 'public', ids: [...ids, 777777] }),
    });
    expect(res).toEqual({ affected: 105, inheritedPrivateCount: 0, skippedMissing: 1 });

    const guestSnap = await getSnapshot();
    expect(guestSnap.bookmarks).toHaveLength(105);
  });
});

describe('POST /api/v1/bookmarks/batch pin and unpin actions', () => {
  it('pins unpinned bookmarks in request order after MAX(pinned_order), skips already pinned and missing ids', async () => {
    const existingPin1 = await createBookmark({
      title: 'Existing Pin 1',
      url: 'https://pin-existing-1.example.com',
      pinned: true,
    });
    const existingPin2 = await createBookmark({
      title: 'Existing Pin 2',
      url: 'https://pin-existing-2.example.com',
      pinned: true,
    });
    const unpinnedA = await createBookmark({
      title: 'Unpinned A',
      url: 'https://pin-a.example.com',
    });
    const unpinnedB = await createBookmark({
      title: 'Unpinned B',
      url: 'https://pin-b.example.com',
    });
    const unpinnedC = await createBookmark({
      title: 'Unpinned C',
      url: 'https://pin-c.example.com',
    });

    // Request order intentionally C -> A -> B with already pinned & duplicates & missing
    const res = await apiJson<BookmarkBatchPinResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'pin',
        ids: [
          existingPin1.id,
          unpinnedC.id,
          unpinnedA.id,
          unpinnedC.id, // duplicate id
          unpinnedB.id,
          999999,
        ],
      }),
    });

    expect(res).toEqual({
      affected: 3,
      skippedAlreadyPinned: 1,
      skippedMissing: 1,
    });

    const snapshot = await getSnapshot(adminHeaders);
    const byId = new Map(snapshot.bookmarks.map((b) => [b.id, b]));
    expect(byId.get(existingPin1.id)?.pinned).toBe(true);
    expect(byId.get(existingPin1.id)?.pinnedOrder).toBe(0);
    expect(byId.get(existingPin2.id)?.pinned).toBe(true);
    expect(byId.get(existingPin2.id)?.pinnedOrder).toBe(1);
    expect(byId.get(unpinnedC.id)?.pinned).toBe(true);
    expect(byId.get(unpinnedC.id)?.pinnedOrder).toBe(2);
    expect(byId.get(unpinnedA.id)?.pinned).toBe(true);
    expect(byId.get(unpinnedA.id)?.pinnedOrder).toBe(3);
    expect(byId.get(unpinnedB.id)?.pinned).toBe(true);
    expect(byId.get(unpinnedB.id)?.pinnedOrder).toBe(4);
  });

  it('unpins pinned bookmarks, preserves originals, and skips not-pinned and missing ids', async () => {
    const pin1 = await createBookmark({
      title: 'Pin 1',
      url: 'https://unpin-1.example.com',
      pinned: true,
    });
    const pin2 = await createBookmark({
      title: 'Pin 2',
      url: 'https://unpin-2.example.com',
      pinned: true,
    });
    const keepPinned = await createBookmark({
      title: 'Keep Pinned',
      url: 'https://unpin-keep.example.com',
      pinned: true,
    });
    const notPinned = await createBookmark({
      title: 'Not Pinned',
      url: 'https://unpin-none.example.com',
    });

    const res = await apiJson<BookmarkBatchUnpinResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        action: 'unpin',
        ids: [pin1.id, notPinned.id, pin2.id, pin1.id, 888888],
      }),
    });

    expect(res).toEqual({
      affected: 2,
      skippedNotPinned: 1,
      skippedMissing: 1,
    });

    const snapshot = await getSnapshot(adminHeaders);
    const byId = new Map(snapshot.bookmarks.map((b) => [b.id, b]));
    expect(snapshot.bookmarks).toHaveLength(4); // originals intact
    expect(byId.get(pin1.id)?.pinned).toBe(false);
    expect(byId.get(pin1.id)?.pinnedOrder).toBeNull();
    expect(byId.get(pin2.id)?.pinned).toBe(false);
    expect(byId.get(pin2.id)?.pinnedOrder).toBeNull();
    expect(byId.get(keepPinned.id)?.pinned).toBe(true);
    expect(byId.get(keepPinned.id)?.pinnedOrder).toBe(2);
    expect(byId.get(notPinned.id)?.pinned).toBe(false);
    expect(byId.get(notPinned.id)?.pinnedOrder).toBeNull();
  });

  it('chunks large batch pin and unpin operations within D1 100 bind-parameter budget', async () => {
    const ids: number[] = [];
    for (let i = 1; i <= 105; i += 1) {
      const bm = await createBookmark({
        title: `Bulk Pin ${i}`,
        url: `https://bulk-pin-${i}.example.com`,
      });
      ids.push(bm.id);
    }

    const pinRes = await apiJson<BookmarkBatchPinResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'pin', ids }),
    });
    expect(pinRes).toEqual({ affected: 105, skippedAlreadyPinned: 0, skippedMissing: 0 });

    const afterPin = await getSnapshot(adminHeaders);
    const pinnedOrdered = afterPin.bookmarks
      .filter((b) => b.pinned)
      .sort((a, b) => (a.pinnedOrder ?? 0) - (b.pinnedOrder ?? 0));
    expect(pinnedOrdered.map((b) => b.id)).toEqual(ids);
    expect(pinnedOrdered.map((b) => b.pinnedOrder)).toEqual(
      Array.from({ length: 105 }, (_, i) => i),
    );

    const unpinRes = await apiJson<BookmarkBatchUnpinResponse>('/bookmarks/batch', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ action: 'unpin', ids }),
    });
    expect(unpinRes).toEqual({ affected: 105, skippedNotPinned: 0, skippedMissing: 0 });

    const afterUnpin = await getSnapshot(adminHeaders);
    expect(afterUnpin.bookmarks.every((b) => !b.pinned && b.pinnedOrder === null)).toBe(true);
  });
});
