import type { Bookmark, Category, SnapshotPayload } from '../../src/shared/api/types';

import { env, exports } from 'cloudflare:workers';
import { expect } from 'vitest';

export const API = 'https://example.com/api/v1';

export const adminHeaders: Record<string, string> = {
  Origin: 'https://example.com',
  'Content-Type': 'application/json',
};

export const authOnlyHeaders: Record<string, string> = {
  Origin: 'https://example.com',
};

let loginIpCounter = 0;

function nextLoginIp(): string {
  loginIpCounter += 1;
  const hi = Math.floor(loginIpCounter / 250) % 250;
  const lo = (loginIpCounter % 250) + 1;
  return `198.51.${hi}.${lo}`;
}

export async function loginAdminCookie(options?: {
  persistent?: boolean;
  userAgent?: string;
  ip?: string;
}): Promise<string> {
  const res = await apiFetch('/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://example.com',
      'CF-Connecting-IP': options?.ip ?? nextLoginIp(),
      ...(options?.userAgent ? { 'User-Agent': options.userAgent } : {}),
    },
    body: JSON.stringify({
      password: 'dev-password',
      persistent: options?.persistent ?? true,
    }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('Set-Cookie');
  expect(setCookie).toBeTruthy();
  return setCookie!.split(';')[0];
}

export async function resetDatabase(options: { authenticate?: boolean; db?: D1Database } = {}) {
  const db = options.db ?? env.DB;
  await db.batch([
    db.prepare('DELETE FROM api_tokens'),
    db.prepare('DELETE FROM auth_sessions'),
    db.prepare('DELETE FROM bookmarks'),
    db.prepare('DELETE FROM settings'),
    db.prepare('UPDATE categories SET system_key = NULL'),
    db.prepare('DELETE FROM categories'),
    db.prepare(
      `INSERT INTO categories (name, slug, name_key, icon, view_mode, parent_id, sort_order, visibility, system_key)
       VALUES ('常用', 'common', '常用', 'star', 'comfortable', NULL, 0, 'public', 'common')`,
    ),
  ]);
  if (options.authenticate === false) {
    delete adminHeaders.Cookie;
    delete authOnlyHeaders.Cookie;
  } else {
    const cookie = await loginAdminCookie({ persistent: true, userAgent: 'WorkerTest/1.0' });
    adminHeaders.Cookie = cookie;
    authOnlyHeaders.Cookie = cookie;
  }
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
    pinned?: boolean;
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
