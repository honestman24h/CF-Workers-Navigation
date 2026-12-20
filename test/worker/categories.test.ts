import type { Category } from '../../src/shared/api/types';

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

describe('categories api', () => {
  beforeEach(() => resetDatabase());

  it('creates, updates, reorders and deletes categories up to two levels', async () => {
    const root = await createCategory({ name: '开发', icon: 'Code' });
    const child = await createCategory({ name: '文档', parentId: root.id });
    const sibling = await createCategory({ name: '工具' });

    expect(child.parentId).toBe(root.id);

    // Reject 3rd level
    const third = await apiFetch('/categories', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: '深层', parentId: child.id }),
    });
    expect(third.status).toBe(400);

    // Reject reserved slug 'uncategorized'
    const reserved = await apiFetch('/categories', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: 'uncategorized' }),
    });
    expect(reserved.status).toBe(400);

    // Reject duplicate slug
    const dup = await apiFetch('/categories', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: '开发' }),
    });
    expect(dup.status).toBe(409);

    // Reject moving root with children under another root
    const deepMove = await apiFetch(`/categories/${root.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ parentId: sibling.id }),
    });
    expect(deepMove.status).toBe(400);

    // Reorder root categories
    const reorder = await apiFetch('/categories/reorder', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ ids: [sibling.id, root.id] }),
    });
    expect(reorder.status).toBe(204);

    // Rename
    const renamed = await apiJson<Category>(`/categories/${sibling.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ name: '效率工具' }),
    });
    expect(renamed.name).toBe('效率工具');

    // Cross-level reorder rejected
    const cross = await apiFetch('/categories/reorder', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ ids: [sibling.id, child.id] }),
    });
    expect(cross.status).toBe(400);

    // Deleting root promotes child and moves bookmarks to uncategorized
    const bm = await createBookmark({
      title: 'Docs',
      url: 'https://docs.example.com',
      categoryId: root.id,
    });
    const del = await apiFetch(`/categories/${root.id}`, {
      method: 'DELETE',
      headers: adminHeaders,
    });
    expect(del.status).toBe(204);

    const snap = await getSnapshot(adminHeaders);
    expect(snap.categories.find((c) => c.id === root.id)).toBeUndefined();
    expect(snap.categories.find((c) => c.id === child.id)?.parentId).toBeNull();
    expect(snap.bookmarks.find((b) => b.id === bm.id)?.categoryId).toBeNull();
  });

  it('allows deleting the seeded 常用 category freely', async () => {
    const initial = await getSnapshot(adminHeaders);
    const common = initial.categories.find((c) => c.slug === 'common')!;
    const res = await apiFetch(`/categories/${common.id}`, {
      method: 'DELETE',
      headers: adminHeaders,
    });
    expect(res.status).toBe(204);
    expect((await getSnapshot(adminHeaders)).categories).toEqual([]);
  });
});
