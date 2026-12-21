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

  it('creates, updates, reorders categories up to two levels and blocks deleting non-empty categories', async () => {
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

    // Reject duplicate sibling at root level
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

    // Reorder root categories and confirm persistence in snapshot
    const common = (await getSnapshot(adminHeaders)).categories.find(
      (c) => c.systemKey === 'common',
    )!;
    const reorder = await apiFetch('/categories/reorder', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ ids: [sibling.id, root.id, common.id] }),
    });
    expect(reorder.status).toBe(204);
    const rootOrder = (await getSnapshot(adminHeaders)).categories
      .filter((c) => c.parentId === null)
      .map((c) => c.id);
    expect(rootOrder).toEqual([sibling.id, root.id, common.id]);

    // Reorder second-level child categories under same parent and reject cross-parent reorder
    const childB = await createCategory({ name: '教程', parentId: root.id });
    const otherChild = await createCategory({ name: '杂项', parentId: sibling.id });
    const crossParent = await apiFetch('/categories/reorder', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ ids: [child.id, otherChild.id] }),
    });
    expect(crossParent.status).toBe(400);

    const reorderChildren = await apiFetch('/categories/reorder', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ ids: [childB.id, child.id] }),
    });
    expect(reorderChildren.status).toBe(204);
    const childOrder = (await getSnapshot(adminHeaders)).categories
      .filter((c) => c.parentId === root.id)
      .map((c) => c.id);
    expect(childOrder).toEqual([childB.id, child.id]);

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

    // Reject deleting category that still has bookmarks or child categories
    const bm = await createBookmark({
      title: 'Docs',
      url: 'https://docs.example.com',
      categoryId: root.id,
    });
    const blockedRoot = await apiFetch(`/categories/${root.id}`, {
      method: 'DELETE',
      headers: adminHeaders,
    });
    expect(blockedRoot.status).toBe(409);
    const blockedBody = await blockedRoot.json<{ error: { code: string; message: string } }>();
    expect(blockedBody.error.code).toBe('conflict');
    expect(blockedBody.error.message).toContain('2 个子分类');
    expect(blockedBody.error.message).toContain('1 个书签');

    // Empty child can be deleted; after emptying all children & bookmarks, root can be deleted
    expect(
      (await apiFetch(`/categories/${child.id}`, { method: 'DELETE', headers: adminHeaders }))
        .status,
    ).toBe(204);
    expect(
      (await apiFetch(`/categories/${childB.id}`, { method: 'DELETE', headers: adminHeaders }))
        .status,
    ).toBe(204);
    // Still blocked because of direct bookmark
    expect(
      (await apiFetch(`/categories/${root.id}`, { method: 'DELETE', headers: adminHeaders }))
        .status,
    ).toBe(409);

    expect(
      (await apiFetch(`/bookmarks/${bm.id}`, { method: 'DELETE', headers: adminHeaders })).status,
    ).toBe(204);
    expect(
      (await apiFetch(`/categories/${root.id}`, { method: 'DELETE', headers: adminHeaders }))
        .status,
    ).toBe(204);
    expect(
      (await getSnapshot(adminHeaders)).categories.find((c) => c.id === root.id),
    ).toBeUndefined();
  });

  it('allows same category name across different parents and between root and child while enforcing sibling uniqueness', async () => {
    const topTools = await createCategory({ name: '工具' });
    const frontend = await createCategory({ name: '前端' });
    const backend = await createCategory({ name: '后端' });

    const feTools = await createCategory({ name: '工具', parentId: frontend.id });
    const beTools = await createCategory({ name: '工具', parentId: backend.id });

    expect(feTools.name).toBe('工具');
    expect(beTools.name).toBe('工具');
    // Globally unique slugs for URL routing & backup references
    expect(new Set([topTools.slug, feTools.slug, beTools.slug]).size).toBe(3);

    // Duplicate under same parent is rejected (case-insensitive via slugify)
    const feToolsDup = await apiFetch('/categories', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: '工具', parentId: frontend.id }),
    });
    expect(feToolsDup.status).toBe(409);

    // Moving beTools under frontend collides with feTools
    const moveClash = await apiFetch(`/categories/${beTools.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ parentId: frontend.id }),
    });
    expect(moveClash.status).toBe(409);

    // Moving beTools to root collides with topTools
    const moveRootClash = await apiFetch(`/categories/${beTools.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ parentId: null }),
    });
    expect(moveRootClash.status).toBe(409);

    // Moving beTools under a parent without a '工具' child succeeds
    const design = await createCategory({ name: '设计' });
    const moved = await apiJson<Category>(`/categories/${beTools.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ parentId: design.id }),
    });
    expect(moved.parentId).toBe(design.id);
    expect(moved.name).toBe('工具');
  });

  it('protects the system 常用 category from deletion, downgrade and child categories while persisting per-category viewMode', async () => {
    const initial = await getSnapshot(adminHeaders);
    const common = initial.categories.find((c) => c.systemKey === 'common')!;
    expect(common).toMatchObject({
      name: '常用',
      systemKey: 'common',
      parentId: null,
      viewMode: 'comfortable',
    });

    const otherRoot = await createCategory({ name: '研发', visibility: 'public' });

    // Cannot delete 常用
    const del = await apiFetch(`/categories/${common.id}`, {
      method: 'DELETE',
      headers: adminHeaders,
    });
    expect(del.status).toBe(400);

    // Cannot move 常用 under another category
    const downgrade = await apiFetch(`/categories/${common.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ parentId: otherRoot.id }),
    });
    expect(downgrade.status).toBe(400);

    // Cannot create or move child categories under 常用
    const createUnderCommon = await apiFetch('/categories', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ name: 'AI 工具', parentId: common.id }),
    });
    expect(createUnderCommon.status).toBe(400);

    const moveUnderCommon = await apiFetch(`/categories/${otherRoot.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ parentId: common.id }),
    });
    expect(moveUnderCommon.status).toBe(400);

    // Can freely rename, change icon, toggle visibility and persist per-category viewMode
    const updated = await apiJson<Category>(`/categories/${common.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        name: '快捷常用',
        icon: 'sparkles',
        visibility: 'public',
        viewMode: 'compact',
      }),
    });
    expect(updated).toMatchObject({
      id: common.id,
      name: '快捷常用',
      icon: 'sparkles',
      visibility: 'public',
      viewMode: 'compact',
      systemKey: 'common',
      parentId: null,
    });

    // Synced viewMode is visible to both admin and guests independently per category
    const guestSnap = await getSnapshot();
    expect(guestSnap.categories.find((c) => c.id === common.id)?.viewMode).toBe('compact');
    expect(guestSnap.categories.find((c) => c.id === otherRoot.id)?.viewMode).toBe('comfortable');
  });
});
