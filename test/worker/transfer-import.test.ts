import type { ImportSummary } from '../../src/shared/api/types';

import { beforeEach, describe, expect, it } from 'vitest';

import { adminHeaders, apiFetch, createCategory, getSnapshot, resetDatabase } from './_helpers';

describe('transfer import api', () => {
  beforeEach(() => resetDatabase());

  it('imports v2 JSON, skips duplicates in same category, and supports update strategy', async () => {
    const payload = {
      version: 2,
      categories: [{ name: 'Dev', slug: 'dev', visibility: 'public', parentSlug: null }],
      bookmarks: [
        {
          title: 'Workers',
          url: 'https://workers.cloudflare.com/',
          categorySlug: 'dev',
          visibility: 'public',
        },
        {
          title: 'Workers Dup',
          url: 'https://WORKERS.CLOUDFLARE.COM',
          categorySlug: 'dev',
          visibility: 'public',
        },
      ],
    };

    const first = await apiFetch('/transfer/import?format=auto', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(200);
    expect(await first.json<ImportSummary>()).toMatchObject({
      bookmarksCreated: 1,
      bookmarksSkipped: 1,
      bookmarksUpdated: 0,
    });

    const updated = await apiFetch('/transfer/import?format=json&strategy=update', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        ...payload,
        bookmarks: [{ ...payload.bookmarks[0], title: 'CF Workers Updated' }],
      }),
    });
    expect(updated.status).toBe(200);
    expect(await updated.json<ImportSummary>()).toMatchObject({
      bookmarksCreated: 0,
      bookmarksUpdated: 1,
    });

    const snap = await getSnapshot(adminHeaders);
    expect(snap.bookmarks.find((b) => b.url.includes('workers.cloudflare.com'))?.title).toBe(
      'CF Workers Updated',
    );
  });

  it('rejects broken references and cycles with 400 and zero writes', async () => {
    const missingRef = await apiFetch('/transfer/import?format=json', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        version: 2,
        categories: [{ name: 'Orphan', slug: 'orphan', parentSlug: 'does-not-exist' }],
        bookmarks: [{ title: 'A', url: 'https://a.example.com', categorySlug: 'orphan' }],
      }),
    });
    expect(missingRef.status).toBe(400);

    const cycle = await apiFetch('/transfer/import?format=json', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        version: 2,
        categories: [
          { name: 'A', slug: 'a', parentSlug: 'b' },
          { name: 'B', slug: 'b', parentSlug: 'a' },
        ],
        bookmarks: [{ title: 'X', url: 'https://x.example.com' }],
      }),
    });
    expect(cycle.status).toBe(400);

    const snap = await getSnapshot(adminHeaders);
    expect(snap.bookmarks).toHaveLength(0);
    expect(snap.categories).toHaveLength(1);
  });

  it('flattens deep Netscape HTML folders to two levels and keeps imported records private', async () => {
    await createCategory({ name: 'Existing', visibility: 'public' });
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>L1</H3>
  <DL><p>
    <DT><H3>L2</H3>
    <DL><p>
      <DT><H3>L3</H3>
      <DL><p>
        <DT><A HREF="https://deep.example.com">Deep Link</A>
      </DL><p>
    </DL><p>
  </DL><p>
</DL><p>`;

    const res = await apiFetch('/transfer/import?format=auto', {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'text/html' },
      body: html,
    });
    expect(res.status).toBe(200);
    expect(await res.json<ImportSummary>()).toMatchObject({
      categoriesFlattened: 1,
      bookmarksCreated: 1,
    });

    const admin = await getSnapshot(adminHeaders);
    const l1 = admin.categories.find((c) => c.slug === 'l1')!;
    const l3 = admin.categories.find((c) => c.slug === 'l3')!;
    expect(l3.parentId).toBe(l1.id);
    expect(admin.bookmarks.find((b) => b.title === 'Deep Link')?.visibility).toBe('private');
    expect((await getSnapshot()).bookmarks).toHaveLength(0);
  });
});
