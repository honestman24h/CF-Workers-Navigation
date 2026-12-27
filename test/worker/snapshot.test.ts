import type { SnapshotPayload } from '../../src/shared/api/types';

import { exports } from 'cloudflare:workers';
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

describe('health, snapshot and removed legacy endpoints', () => {
  beforeEach(() => resetDatabase());

  it('returns ok with defensive headers on /health', async () => {
    const response = await exports.default.fetch('https://example.com/health');

    expect(response.status).toBe(200);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(await response.json()).toEqual({ ok: true });
  });

  it('keeps API responses uncacheable and protected from framing', async () => {
    const response = await apiFetch('/snapshot');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    expect(response.headers.get('X-Nav-Authenticated')).toBe('false');
  });

  it('isolates private categories and bookmarks from guests in GET /api/v1/snapshot while returning signed icon proxy URLs', async () => {
    const pubRoot = await createCategory({ name: 'Public Root', visibility: 'public' });
    const privRoot = await createCategory({ name: 'Private Root', visibility: 'private' });
    const privChild = await createCategory({
      name: 'Child Of Private',
      parentId: privRoot.id,
      visibility: 'public',
    });

    const pubBm = await createBookmark({
      title: 'Public Site',
      url: 'https://public.example.com',
      categoryId: pubRoot.id,
      visibility: 'public',
    });
    await createBookmark({
      title: 'Explicit Private',
      url: 'https://secret.example.com',
      categoryId: pubRoot.id,
      visibility: 'private',
    });
    await createBookmark({
      title: 'Inherited Private',
      url: 'https://inherited.example.com',
      categoryId: privChild.id,
      visibility: 'public',
    });
    const uncatPub = await createBookmark({
      title: 'Loose Public',
      url: 'https://loose.example.com',
      visibility: 'public',
    });

    const guest = await getSnapshot();
    expect(guest.authed).toBe(false);
    expect(guest.persistent).toBe(false);
    expect(guest.visibilityDefaults).toBeUndefined();
    expect(guest.settings).toEqual({
      siteTitle: '书签柜',
      siteSubtitle: '精选个人与公开分享网站导航',
      defaultPalette: 'indigo',
      customPaletteColor: '#0369a1',
      backgroundImageUrl: '',
      backgroundImageEnabled: false,
      bgBlur: 12,
      bgOverlayOpacity: 0.72,
      glassStrength: 'balanced',
      commonViewMode: 'comfortable',
      uncategorizedViewMode: 'comfortable',
    });
    expect(guest.settings).not.toHaveProperty('defaultCategoryVisibility');
    expect(guest.settings).not.toHaveProperty('faviconProxyEnabled');
    expect(guest.categories.map((c) => c.slug)).toEqual(['common', 'public-root']);
    expect(guest.categories.find((c) => c.id === pubRoot.id)?.bookmarkCount).toBe(1);
    expect(guest.bookmarks.map((b) => b.id).sort()).toEqual([pubBm.id, uncatPub.id].sort());
    expect(guest.bookmarks.every((b) => b.effectiveVisibility === 'public')).toBe(true);
    expect(guest.bookmarks.find((b) => b.id === pubBm.id)?.iconProxyUrl).toContain(
      '/api/v1/icons/proxy?',
    );

    const admin = await getSnapshot(adminHeaders);
    expect(admin.authed).toBe(true);
    expect(admin.visibilityDefaults).toEqual({
      defaultCategoryVisibility: 'public',
      defaultBookmarkVisibility: 'public',
    });
    expect(admin.categories).toHaveLength(4);
    expect(admin.bookmarks).toHaveLength(4);
    expect(admin.bookmarks.find((b) => b.title === 'Inherited Private')?.effectiveVisibility).toBe(
      'private',
    );
    expect(admin.bookmarks.find((b) => b.title === 'Inherited Private')?.iconProxyUrl).toContain(
      'scope=private',
    );
  });

  it('allows renaming the seeded 常用 category while keeping its systemKey anchor and preventing deletion or downgrade', async () => {
    const initial = await getSnapshot(adminHeaders);
    const common = initial.categories.find((c) => c.systemKey === 'common')!;
    expect(common).toBeDefined();

    const otherRoot = await createCategory({ name: 'Other Root', visibility: 'public' });
    const downgraded = await apiFetch(`/categories/${common.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ name: '日常', parentId: otherRoot.id }),
    });
    expect(downgraded.status).toBe(400);

    const renamed = await apiJson(`/categories/${common.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ name: '日常', visibility: 'private' }),
    });
    expect(renamed).toMatchObject({
      id: common.id,
      name: '日常',
      visibility: 'private',
      systemKey: 'common',
      parentId: null,
    });

    const deleted = await apiFetch(`/categories/${common.id}`, {
      method: 'DELETE',
      headers: adminHeaders,
    });
    expect(deleted.status).toBe(400);

    const after = await getSnapshot(adminHeaders);
    expect(after.categories.find((c) => c.id === common.id)).toMatchObject({
      name: '日常',
      systemKey: 'common',
    });
  });

  it('syncs updated site card and default appearance to guests via GET /api/v1/snapshot', async () => {
    await apiJson('/settings', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        siteTitle: '极简导航',
        siteSubtitle: '液态玻璃个人书签',
        defaultPalette: 'emerald',
        glassStrength: 'clear',
        bgBlur: 16,
        bgOverlayOpacity: 0.6,
        commonViewMode: 'compact',
        defaultCategoryVisibility: 'private',
      }),
    });

    const guest = await getSnapshot();
    expect(guest.settings).toEqual({
      siteTitle: '极简导航',
      siteSubtitle: '液态玻璃个人书签',
      defaultPalette: 'emerald',
      customPaletteColor: '#0369a1',
      backgroundImageUrl: '',
      backgroundImageEnabled: false,
      bgBlur: 16,
      bgOverlayOpacity: 0.6,
      glassStrength: 'clear',
      commonViewMode: 'compact',
      uncategorizedViewMode: 'comfortable',
    });
    expect(guest.visibilityDefaults).toBeUndefined();
  });

  it('derives guest-visible pinned bookmarks strictly from effective visibility without leaking private pinned items', async () => {
    const pubCat = await createCategory({ name: 'Public Cat', visibility: 'public' });
    const privCat = await createCategory({ name: 'Private Cat', visibility: 'private' });

    const pubPinned = await createBookmark({
      title: 'Public Pinned',
      url: 'https://pub-pinned.example.com',
      categoryId: pubCat.id,
      visibility: 'public',
      pinned: true,
    });
    const explicitPrivatePinned = await createBookmark({
      title: 'Explicit Private Pinned',
      url: 'https://priv-pinned.example.com',
      categoryId: pubCat.id,
      visibility: 'private',
      pinned: true,
    });
    const inheritedPrivatePinned = await createBookmark({
      title: 'Inherited Private Pinned',
      url: 'https://inherited-pinned.example.com',
      categoryId: privCat.id,
      visibility: 'public',
      pinned: true,
    });
    const unpinned = await createBookmark({
      title: 'Public Unpinned',
      url: 'https://unpinned.example.com',
      categoryId: pubCat.id,
      visibility: 'public',
    });

    const adminSnap = await getSnapshot(adminHeaders);
    const adminPinned = adminSnap.bookmarks
      .filter((b) => b.pinned)
      .sort((a, b) => (a.pinnedOrder ?? 0) - (b.pinnedOrder ?? 0));
    expect(adminPinned.map((b) => ({ id: b.id, pinnedOrder: b.pinnedOrder }))).toEqual([
      { id: pubPinned.id, pinnedOrder: 0 },
      { id: explicitPrivatePinned.id, pinnedOrder: 1 },
      { id: inheritedPrivatePinned.id, pinnedOrder: 2 },
    ]);
    expect(adminSnap.bookmarks.find((b) => b.id === unpinned.id)).toMatchObject({
      pinned: false,
      pinnedOrder: null,
    });

    const guestSnap = await getSnapshot();
    const guestPinned = guestSnap.bookmarks.filter((b) => b.pinned);
    expect(guestPinned.map((b) => b.id)).toEqual([pubPinned.id]);
    expect(guestPinned[0]).toMatchObject({
      pinned: true,
      pinnedOrder: 0,
      effectiveVisibility: 'public',
    });
    expect(guestSnap.bookmarks.some((b) => b.id === explicitPrivatePinned.id)).toBe(false);
    expect(guestSnap.bookmarks.some((b) => b.id === inheritedPrivatePinned.id)).toBe(false);
  });

  it('returns 404 for removed legacy endpoints', async () => {
    for (const [path, method] of [
      ['/bootstrap', 'GET'],
      ['/bookmarks', 'GET'],
      ['/bookmarks/search?q=test', 'GET'],
      ['/bookmarks/1', 'GET'],
      ['/bookmarks/1/copy', 'POST'],
      ['/bookmarks/1/archive', 'POST'],
      ['/bookmarks/1/restore', 'POST'],
      ['/bookmarks/1/permanent', 'DELETE'],
      ['/categories', 'GET'],
      ['/tags', 'GET'],
      ['/tags', 'POST'],
      ['/tags/1/merge', 'POST'],
      ['/admin/stats', 'GET'],
      ['/settings/public', 'GET'],
    ] as const) {
      const response = await apiFetch(path, { method, headers: adminHeaders });
      expect(response.status, `${method} ${path} should be 404`).toBe(404);
    }
  });

  it('returns persistent=true for trusted login and persistent=false for temporary login', async () => {
    const trustedLogin = await apiFetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.21' },
      body: JSON.stringify({ password: 'dev-password', persistent: true }),
    });
    expect(trustedLogin.status).toBe(200);
    const trustedCookie = trustedLogin.headers.get('Set-Cookie')!.split(';')[0];

    const trustedSnap = await apiJson<SnapshotPayload>('/snapshot', {
      headers: { Cookie: trustedCookie },
    });
    expect(trustedSnap.authed).toBe(true);
    expect(trustedSnap.persistent).toBe(true);

    const tempLogin = await apiFetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.22' },
      body: JSON.stringify({ password: 'dev-password', persistent: false }),
    });
    expect(tempLogin.status).toBe(200);
    const tempCookie = tempLogin.headers.get('Set-Cookie')!.split(';')[0];

    const tempSnap = await apiJson<SnapshotPayload>('/snapshot', {
      headers: { Cookie: tempCookie },
    });
    expect(tempSnap.authed).toBe(true);
    expect(tempSnap.persistent).toBe(false);

    const defaultLogin = await apiFetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.23' },
      body: JSON.stringify({ password: 'dev-password' }),
    });
    expect(defaultLogin.status).toBe(200);
    const defaultCookie = defaultLogin.headers.get('Set-Cookie')!.split(';')[0];

    const defaultSnap = await apiJson<SnapshotPayload>('/snapshot', {
      headers: { Cookie: defaultCookie },
    });
    expect(defaultSnap.authed).toBe(true);
    expect(defaultSnap.persistent).toBe(false);
  });
});
