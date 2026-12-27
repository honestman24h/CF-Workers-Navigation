import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { adminHeaders, apiFetch, createCategory, getSnapshot, resetDatabase } from './_helpers';

beforeEach(() => resetDatabase());

afterEach(async () => {
  await env.DB.prepare('DROP TRIGGER IF EXISTS fail_write').run();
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
