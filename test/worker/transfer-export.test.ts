import type { TransferData } from '../../src/worker/transfer/types';

import { beforeEach, describe, expect, it } from 'vitest';

import { adminHeaders, apiFetch, createBookmark, createCategory, resetDatabase } from './_helpers';

describe('transfer export api', () => {
  beforeEach(() => resetDatabase());

  it('exports v2 JSON without legacy tags/archive/trash/systemKey fields', async () => {
    const parent = await createCategory({ name: '工作', visibility: 'private' });
    const child = await createCategory({ name: '工具', parentId: parent.id, visibility: 'public' });
    await createBookmark({
      title: 'Linear',
      url: 'https://linear.app',
      description: 'Issue tracker',
      categoryId: child.id,
      visibility: 'public',
    });
    await createBookmark({
      title: 'Loose',
      url: 'https://loose.example.com',
      visibility: 'private',
    });

    const prepare = await apiFetch('/transfer/export/prepare?format=json', {
      headers: adminHeaders,
    });
    expect(prepare.status).toBe(200);

    const res = await apiFetch('/transfer/export?format=json', { headers: adminHeaders });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toBe('sandbox');
    expect(res.headers.get('Content-Disposition')).toContain('attachment; filename="nav-export-');

    const payload = (await res.json()) as TransferData;
    expect(payload.version).toBe(2);
    expect(payload.categories?.find((c) => c.slug === '工具')?.parentSlug).toBe('工作');
    expect(payload.categories?.every((c) => !('systemKey' in c))).toBe(true);
    expect(payload.bookmarks).toHaveLength(2);
    for (const bm of payload.bookmarks) {
      expect('tags' in bm).toBe(false);
      expect('archivedAt' in bm).toBe(false);
      expect('deletedAt' in bm).toBe(false);
    }
  });

  it('exports Netscape HTML preserving folder hierarchy and order', async () => {
    const root = await createCategory({ name: 'Dev' });
    await createBookmark({
      title: 'MDN',
      url: 'https://developer.mozilla.org',
      description: 'Web docs',
      categoryId: root.id,
    });
    await createBookmark({ title: 'Loose', url: 'https://loose.example.com' });

    const res = await apiFetch('/transfer/export?format=html', { headers: adminHeaders });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(res.headers.get('Content-Security-Policy')).toBe('sandbox');
    const html = await res.text();
    expect(html).toContain('<!DOCTYPE NETSCAPE-Bookmark-file-1>');
    expect(html).toContain('<DT><H3>Dev</H3>');
    expect(html).toContain('HREF="https://developer.mozilla.org"');
    expect(html).toContain('<DD>Web docs');
    expect(html).toContain('<DT><H3>未分类</H3>');
  });

  it('rejects auto format for export', async () => {
    expect((await apiFetch('/transfer/export?format=auto', { headers: adminHeaders })).status).toBe(
      400,
    );
    expect(
      (await apiFetch('/transfer/export/prepare?format=auto', { headers: adminHeaders })).status,
    ).toBe(400);
  });
});
