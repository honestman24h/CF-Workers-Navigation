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
});

it('rolls back child promotion and bookmark migration atomically if deleting a category fails mid-batch', async () => {
  const parent = await createCategory({ name: 'Private Parent', visibility: 'private' });
  const child = await createCategory({ name: 'Child', parentId: parent.id, visibility: 'public' });
  const bm = await createBookmark({
    title: 'Inside',
    url: 'https://inside-atomic.example.com',
    categoryId: parent.id,
    visibility: 'public',
  });
  await createBookmark({
    title: 'Loose Dup',
    url: 'https://dup-atomic.example.com',
    categoryId: null,
  });
  await createBookmark({
    title: 'Cat Dup',
    url: 'https://dup-atomic.example.com',
    categoryId: parent.id,
  });

  await env.DB.prepare(
    `CREATE TRIGGER fail_write BEFORE DELETE ON categories
     BEGIN SELECT RAISE(ABORT, 'injected write failure'); END`,
  ).run();

  const failed = await apiFetch(`/categories/${parent.id}`, {
    method: 'DELETE',
    headers: adminHeaders,
  });
  expect(failed.status).toBe(500);

  const after = await getSnapshot(adminHeaders);
  expect(after.categories.find((c) => c.id === parent.id)).toBeDefined();
  expect(after.categories.find((c) => c.id === child.id)).toMatchObject({
    parentId: parent.id,
    visibility: 'public',
  });
  expect(after.bookmarks.find((b) => b.id === bm.id)).toMatchObject({
    categoryId: parent.id,
    visibility: 'public',
  });
  expect(after.bookmarks.filter((b) => b.url === 'https://dup-atomic.example.com')).toHaveLength(2);
});
