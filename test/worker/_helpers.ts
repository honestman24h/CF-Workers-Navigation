import type { Bookmark, Category, SnapshotPayload } from '../../src/shared/api/types';

import { env, exports } from 'cloudflare:workers';
import { expect } from 'vitest';

export const API = 'https://example.com/api/v1';

export const adminHeaders = {
  Authorization: 'Bearer dev-password',
  'Content-Type': 'application/json',
};

export const authOnlyHeaders = {
  Authorization: 'Bearer dev-password',
};

export async function resetDatabase(db: D1Database = env.DB) {
  await db.batch([
    db.prepare('DELETE FROM auth_sessions'),
    db.prepare('DELETE FROM bookmarks'),
    db.prepare('DELETE FROM settings'),
    db.prepare('DELETE FROM categories'),
    db.prepare(
      `INSERT INTO categories (name, slug, icon, parent_id, sort_order, visibility)
       VALUES ('常用', 'common', 'Star', NULL, 0, 'public')`,
    ),
  ]);
}

export function apiFetch(path: string, init?: RequestInit) {
  const url = path.startsWith('http://') || path.startsWith('https://') ? path : `${API}${path}`;
  return exports.default.fetch(url, init);
}

export async function apiJson<T>(
  path: string,
  init?: RequestInit,
  expectedStatus = 200,
): Promise<T> {
  const res = await apiFetch(path, init);
  if (res.status !== expectedStatus) {
    const body = await res.text();
    expect(res.status, `Unexpected status for ${path}: ${body}`).toBe(expectedStatus);
  }
  return res.json<T>();
}

export async function getSnapshot(headers?: HeadersInit): Promise<SnapshotPayload> {
  return apiJson<SnapshotPayload>('/snapshot', { headers });
}

export async function createCategory(
  input: {
    name: string;
    icon?: string | null;
    parentId?: number | null;
    visibility?: 'public' | 'private';
  },
  headers: HeadersInit = adminHeaders,
) {
  return apiJson<Category>(
    '/categories',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    },
    201,
  );
}

export async function createBookmark(
  input: {
    title: string;
    url: string;
    description?: string | null;
    iconUrl?: string | null;
    categoryId?: number | null;
    visibility?: 'public' | 'private';
  },
  headers: HeadersInit = adminHeaders,
) {
  return apiJson<Bookmark>(
    '/bookmarks',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    },
    201,
  );
}
