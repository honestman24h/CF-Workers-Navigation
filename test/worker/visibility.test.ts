import type { TransferData } from '../../src/worker/transfer/types';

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

const write = (path: string, body: unknown, method = 'POST') =>
  apiFetch(path, { method, headers: adminHeaders, body: JSON.stringify(body) });

async function bookmark(name: string, extra: Partial<Parameters<typeof createBookmark>[0]> = {}) {
  return createBookmark({
    title: `Matrix ${name}`,
    url: `https://${name}.example.com`,
    ...extra,
  });
}

describe('mixed visibility & auth matrix', () => {
  beforeEach(() => resetDatabase());

  it('filters snapshot categories, counts and bookmarks for guests', async () => {
    const open = await createCategory({ name: 'Open', visibility: 'public' });
    const hidden = await createCategory({ name: 'Hidden', visibility: 'private' });
    const child = await createCategory({
      name: 'Child',
      parentId: hidden.id,
      visibility: 'public',
    });
    const visible = await bookmark('visible', { categoryId: open.id });
    const loose = await bookmark('loose');
    await bookmark('own-private', { categoryId: open.id, visibility: 'private' });
    await bookmark('inherited', { categoryId: child.id, visibility: 'public' });

    const guest = await getSnapshot();
    expect(guest.categories.map((c) => c.slug)).toEqual(['common', 'open']);
    expect(guest.categories.find((c) => c.id === open.id)?.bookmarkCount).toBe(1);
    expect(guest.bookmarks.map((b) => b.id).sort()).toEqual([visible.id, loose.id].sort());

    const admin = await getSnapshot(adminHeaders);
    expect(admin.categories).toHaveLength(4);
    expect(admin.bookmarks).toHaveLength(4);
  });

  it('keeps management endpoints authenticated while allowing public snapshot read', async () => {
    for (const path of [
      '/settings',
      '/transfer/export?format=json',
      '/transfer/export/prepare?format=json',
      '/bookmarks/metadata?url=https://example.com',
      '/bookmarks/favicon?url=https://example.com',
      '/auth/me',
    ]) {
      expect((await apiFetch(path)).status).toBe(401);
    }
    for (const [path, method] of [
      ['/bookmarks', 'POST'],
      ['/bookmarks/reorder', 'POST'],
      ['/bookmarks/1', 'PUT'],
      ['/bookmarks/1', 'DELETE'],
      ['/categories', 'POST'],
      ['/categories/1', 'PUT'],
      ['/categories/1', 'DELETE'],
      ['/categories/reorder', 'POST'],
      ['/settings', 'PUT'],
      ['/transfer/import?format=json', 'POST'],
    ]) {
      expect((await apiFetch(path, { method })).status).toBe(401);
    }
  });

  it('honors creation defaults and retains explicit privacy through unrelated updates', async () => {
    const old = await bookmark('old');
    expect(old.visibility).toBe('public');
    await write(
      '/settings',
      { defaultCategoryVisibility: 'private', defaultBookmarkVisibility: 'private' },
      'PUT',
    );
    expect((await createCategory({ name: 'Default' })).visibility).toBe('private');
    const created = await bookmark('default');
    expect(created.visibility).toBe('private');
    expect((await bookmark('override', { visibility: 'public' })).visibility).toBe('public');
    const updated = await write(`/bookmarks/${created.id}`, { title: 'Renamed' }, 'PUT');
    expect(await updated.json()).toMatchObject({ visibility: 'private' });
  });

  it('hides descendants immediately when toggling a public parent private, and keeps explicit private descendants hidden when reopening', async () => {
    const parent = await createCategory({ name: 'ToggleParent', visibility: 'public' });
    const pubChild = await createCategory({
      name: 'PubChild',
      parentId: parent.id,
      visibility: 'public',
    });
    const privChild = await createCategory({
      name: 'PrivChild',
      parentId: parent.id,
      visibility: 'private',
    });
    const pubBm = await bookmark('pub-under-toggle', {
      categoryId: pubChild.id,
      visibility: 'public',
    });
    const privBm = await bookmark('priv-under-toggle', {
      categoryId: pubChild.id,
      visibility: 'private',
    });
    const underPrivChild = await bookmark('under-priv-child', {
      categoryId: privChild.id,
      visibility: 'public',
    });

    // Public parent -> initially visible to guest
    const guestBefore = await getSnapshot();
    expect(guestBefore.categories.some((c) => c.id === pubChild.id)).toBe(true);
    expect(guestBefore.bookmarks.some((b) => b.id === pubBm.id)).toBe(true);
    expect(guestBefore.categories.some((c) => c.id === privChild.id)).toBe(false);
    expect(guestBefore.bookmarks.some((b) => b.id === privBm.id)).toBe(false);
    expect(guestBefore.bookmarks.some((b) => b.id === underPrivChild.id)).toBe(false);

    // Flip parent to private -> everything beneath hides immediately
    const hiddenRes = await write(`/categories/${parent.id}`, { visibility: 'private' }, 'PUT');
    expect(hiddenRes.status).toBe(200);
    const guestHidden = await getSnapshot();
    expect(guestHidden.categories.some((c) => c.id === parent.id)).toBe(false);
    expect(guestHidden.categories.some((c) => c.id === pubChild.id)).toBe(false);
    expect(guestHidden.bookmarks.some((b) => b.id === pubBm.id)).toBe(false);

    // Flip parent back to public -> explicit private child/bookmarks stay private
    const reopenedRes = await write(`/categories/${parent.id}`, { visibility: 'public' }, 'PUT');
    expect(reopenedRes.status).toBe(200);
    const guestReopened = await getSnapshot();
    expect(guestReopened.categories.some((c) => c.id === parent.id)).toBe(true);
    expect(guestReopened.categories.some((c) => c.id === pubChild.id)).toBe(true);
    expect(guestReopened.bookmarks.some((b) => b.id === pubBm.id)).toBe(true);
    expect(guestReopened.categories.some((c) => c.id === privChild.id)).toBe(false);
    expect(guestReopened.bookmarks.some((b) => b.id === privBm.id)).toBe(false);
    expect(guestReopened.bookmarks.some((b) => b.id === underPrivChild.id)).toBe(false);
  });

  it('solidifies inherited privacy when moving a child category or bookmark out of a private parent', async () => {
    const hidden = await createCategory({ name: 'Private', visibility: 'private' });
    const open = await createCategory({ name: 'Open', visibility: 'public' });
    const child = await createCategory({
      name: 'Child',
      parentId: hidden.id,
      visibility: 'public',
    });
    const bmInHidden = await bookmark('in-hidden', { categoryId: hidden.id, visibility: 'public' });
    const bmInChild = await bookmark('in-child', { categoryId: child.id, visibility: 'public' });

    // Moving child category to top-level solidifies its privacy to prevent accidental exposure
    const movedChild = await apiJson(`/categories/${child.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ parentId: null }),
    });
    expect(movedChild).toMatchObject({ visibility: 'private', effectiveVisibility: 'private' });

    // Moving bookmark out of private category to public category solidifies its privacy
    const movedBm = await apiJson(`/bookmarks/${bmInHidden.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ categoryId: open.id }),
    });
    expect(movedBm).toMatchObject({ visibility: 'private', effectiveVisibility: 'private' });

    const guest = await getSnapshot();
    expect(guest.categories.some((c) => c.id === child.id)).toBe(false);
    expect(guest.bookmarks.some((b) => b.id === bmInHidden.id)).toBe(false);
    expect(guest.bookmarks.some((b) => b.id === bmInChild.id)).toBe(false);
  });

  it('blocks deleting a non-empty private parent category until its children and bookmarks are moved out with solidified privacy', async () => {
    const hidden = await createCategory({ name: 'Private', visibility: 'private' });
    const child = await createCategory({
      name: 'Child',
      parentId: hidden.id,
      visibility: 'public',
    });
    const direct = await bookmark('direct', { categoryId: hidden.id, visibility: 'public' });
    const nested = await bookmark('nested', { categoryId: child.id, visibility: 'public' });

    // Non-empty private parent cannot be deleted directly
    expect(
      (await apiFetch(`/categories/${hidden.id}`, { method: 'DELETE', headers: adminHeaders }))
        .status,
    ).toBe(409);

    // Moving child and direct bookmark out solidifies their privacy before deletion
    expect(
      (
        await apiFetch(`/categories/${child.id}`, {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({ parentId: null }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await apiFetch(`/bookmarks/${direct.id}`, {
          method: 'PUT',
          headers: adminHeaders,
          body: JSON.stringify({ categoryId: null }),
        })
      ).status,
    ).toBe(200);

    // Now empty, hidden can be deleted cleanly
    expect(
      (await apiFetch(`/categories/${hidden.id}`, { method: 'DELETE', headers: adminHeaders }))
        .status,
    ).toBe(204);

    const guest = await getSnapshot();
    expect(guest.bookmarks.some((b) => b.id === direct.id)).toBe(false);
    expect(guest.bookmarks.some((b) => b.id === nested.id)).toBe(false);
    expect(guest.categories.some((c) => c.id === child.id)).toBe(false);

    const admin = await getSnapshot(adminHeaders);
    expect(admin.bookmarks.find((b) => b.id === direct.id)).toMatchObject({
      categoryId: null,
      visibility: 'private',
    });
    expect(admin.categories.find((c) => c.id === child.id)).toMatchObject({
      parentId: null,
      visibility: 'private',
    });
  });

  it('exports and restores v2 explicit permissions and keeps legacy/HTML imports private', async () => {
    const hidden = await createCategory({ name: 'Secret', visibility: 'private' });
    await bookmark('private-child', { categoryId: hidden.id });
    await bookmark('public');
    const exported = await apiJson<TransferData>('/transfer/export?format=json', {
      headers: adminHeaders,
    });
    expect(exported.version).toBe(2);
    expect(exported.categories?.find((item) => item.slug === 'secret')?.visibility).toBe('private');
    expect(
      exported.bookmarks.find((item) => item.title === 'Matrix private-child')?.visibility,
    ).toBe('public');

    await resetDatabase();
    expect((await write('/transfer/import?format=json', exported)).status).toBe(200);
    expect((await getSnapshot()).bookmarks.map((item) => item.title)).toEqual(['Matrix public']);

    const legacy = {
      version: 1,
      bookmarks: [{ title: 'Legacy', url: 'https://legacy.example.com', categorySlug: 'legacy' }],
      categories: [{ name: 'Legacy', slug: 'legacy' }],
    };
    expect((await write('/transfer/import?format=json', legacy)).status).toBe(200);
    expect(
      (await getSnapshot(adminHeaders)).bookmarks.find((b) => b.title === 'Legacy')?.visibility,
    ).toBe('private');
    expect((await getSnapshot()).bookmarks).toHaveLength(1);

    const htmlImported = await apiFetch('/transfer/import?format=html', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'text/html' },
      body: `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
<DT><H3>Imported</H3>
<DL><p>
<DT><A HREF="https://html-vis.example.com">HTML</A>
</DL><p>
</DL><p>`,
    });
    expect(htmlImported.status).toBe(200);
    expect((await getSnapshot()).bookmarks).toHaveLength(1);
    expect(
      (await getSnapshot(adminHeaders)).bookmarks.find((b) => b.title === 'HTML')?.visibility,
    ).toBe('private');
  });
});
