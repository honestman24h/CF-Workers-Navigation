import type {
  ApiToken,
  AuthSession,
  CreateApiTokenResponse,
  ImportSummary,
  RotateApiTokenResponse,
  Settings,
  SnapshotPayload,
} from '@shared/api/types';

import {
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_SETTINGS,
  LOCAL_PREFS_STORAGE_KEY,
  SITE_APPEARANCE_CACHE_KEY,
  parseExtensionConnectionBundle,
  toPublicSettings,
} from '@shared';
import { createMemoryHistory } from '@tanstack/react-router';
import { IDBFactory } from 'fake-indexeddb';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { invalidateApiRequests } from '@/api/client';
import App from '@/App';
import { snapshotOfflineStorage } from '@/features/snapshot/offlineStorage';
import { router } from '@/router';

import { buttonWithText, cleanupAll, click, fill, mount, pressKey } from '../../render';

const baseTime = 1_760_000_000;

function makeSessions(): AuthSession[] {
  return [
    {
      id: 'sess-current',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/143.0',
      ip: '203.0.113.10',
      location: 'US · California · San Francisco',
      createdAt: baseTime,
      lastSeenAt: baseTime + 600,
      expiresAt: baseTime + 7 * 86400,
      persistent: true,
      current: true,
    },
    {
      id: 'sess-iphone',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0) Safari/605.1',
      ip: '198.51.100.42',
      location: 'JP · Tokyo',
      createdAt: baseTime - 3600,
      lastSeenAt: baseTime - 1200,
      expiresAt: baseTime + 86400 - 3600,
      persistent: false,
      current: false,
    },
    {
      id: 'sess-local',
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0',
      ip: 'local',
      location: '',
      createdAt: baseTime - 7200,
      lastSeenAt: baseTime - 7200,
      expiresAt: baseTime + 7 * 86400 - 7200,
      persistent: true,
      current: false,
    },
  ];
}

function jsonResponse(body: unknown, status = 200, authed = true) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'X-Nav-Authenticated': String(authed),
    },
  });
}

function makeSnapshot(authed: boolean, settings = DEFAULT_PUBLIC_SETTINGS): SnapshotPayload {
  return {
    authed,
    persistent: authed,
    settings,
    categories: [
      {
        id: 1,
        name: '常用',
        slug: 'common',
        parentId: null,
        icon: 'Star',
        sortOrder: 0,
        bookmarkCount: 0,
        visibility: 'public',
        effectiveVisibility: 'public',
      },
    ],
    bookmarks: [],
  };
}

function createFakeServer(initialAuthed: boolean) {
  const state = {
    authed: initialAuthed,
    sessions: makeSessions(),
    tokens: [
      {
        id: 'tok-existing',
        name: '家用 Firefox',
        tokenPrefix: 'hmn_12345678...',
        createdAt: baseTime - 1800,
        lastUsedAt: baseTime + 300,
      },
    ] as ApiToken[],
    nextTokenSeq: 1,
    tokenCreateHandler: null as null | ((name: string) => Response | Promise<Response>),
    tokenRenameHandler: null as null | ((id: string, name: string) => Response | Promise<Response>),
    tokenRotateHandler: null as null | ((id: string) => Response | Promise<Response>),
    settings: { ...DEFAULT_SETTINGS } as Settings,
    categories: [
      {
        id: 1,
        name: '常用',
        slug: 'common',
        parentId: null,
        icon: 'Star',
        sortOrder: 0,
        bookmarkCount: 0,
        visibility: 'public' as const,
        effectiveVisibility: 'public' as const,
      },
    ],
    bookmarks: [] as SnapshotPayload['bookmarks'],
    lastSettingsPut: null as Partial<Settings> | null,
    snapshotFetches: 0,
    settingsFetches: 0,
    exportPrepares: [] as string[],
    logoutErrorOnce: false,
    importHandler: null as null | ((body: string, url: URL) => Response | Promise<Response>),
  };

  function validateTokenName(raw: string | undefined): string | null {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) return '令牌名称不能为空';
    if (trimmed.length > 60) return '令牌名称最多 60 个字符';
    return null;
  }

  const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input), 'https://nav.example.com');
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url.pathname === '/api/v1/auth/me' && method === 'GET') {
      return state.authed
        ? jsonResponse({ ok: true }, 200, true)
        : jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401, false);
    }

    if (url.pathname === '/api/v1/auth/logout' && method === 'POST') {
      if (state.logoutErrorOnce) {
        state.logoutErrorOnce = false;
        return jsonResponse(
          { error: { code: 'internal_error', message: 'logout failed' } },
          500,
          state.authed,
        );
      }
      state.authed = false;
      return jsonResponse({ ok: true }, 200, false);
    }

    if (url.pathname === '/api/v1/snapshot' && method === 'GET') {
      state.snapshotFetches += 1;
      return jsonResponse(
        {
          ...makeSnapshot(state.authed, toPublicSettings(state.settings)),
          categories: state.categories,
          bookmarks: state.bookmarks,
        },
        200,
        state.authed,
      );
    }

    if (url.pathname === '/api/v1/settings' && method === 'GET') {
      state.settingsFetches += 1;
      return state.authed
        ? jsonResponse(state.settings, 200, true)
        : jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401, false);
    }

    if (url.pathname === '/api/v1/settings' && method === 'PUT') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      const patch = JSON.parse(String(init?.body ?? '{}')) as Partial<Settings>;
      state.lastSettingsPut = patch;
      state.settings = { ...state.settings, ...patch };
      return jsonResponse(state.settings, 200, true);
    }

    if (url.pathname === '/api/v1/transfer/export/prepare' && method === 'GET') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      state.exportPrepares.push(url.searchParams.get('format') ?? '');
      return jsonResponse({ ready: true }, 200, true);
    }

    if (url.pathname === '/api/v1/transfer/import' && method === 'POST') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      const rawBody = String(init?.body ?? '');
      if (state.importHandler) {
        return state.importHandler(rawBody, url);
      }
      const summary: ImportSummary = {
        categoriesFlattened: 0,
        bookmarksCreated: 1,
        bookmarksSkipped: 0,
        bookmarksUpdated: 0,
        settingsUpdated: false,
        errors: [],
      };
      return jsonResponse(summary, 200, true);
    }

    if (url.pathname === '/api/v1/auth/sessions' && method === 'GET') {
      return state.authed
        ? jsonResponse(state.sessions, 200, true)
        : jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401, false);
    }

    if (url.pathname === '/api/v1/auth/sessions' && method === 'DELETE') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      state.sessions = state.sessions.filter((session) => session.current);
      return new Response(null, { status: 204, headers: { 'X-Nav-Authenticated': 'true' } });
    }

    const match = url.pathname.match(/^\/api\/v1\/auth\/sessions\/([^/]+)$/);
    if (match && method === 'DELETE') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      const id = decodeURIComponent(match[1]);
      const target = state.sessions.find((session) => session.id === id);
      state.sessions = state.sessions.filter((session) => session.id !== id);
      if (target?.current) state.authed = false;
      return new Response(null, {
        status: 204,
        headers: { 'X-Nav-Authenticated': String(state.authed) },
      });
    }

    if (url.pathname === '/api/v1/auth/tokens' && method === 'GET') {
      return state.authed
        ? jsonResponse(state.tokens, 200, true)
        : jsonResponse({ error: { code: 'unauthorized', message: 'unauthorized' } }, 401, false);
    }

    if (url.pathname === '/api/v1/auth/tokens' && method === 'POST') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { name?: string };
      const trimmed = (body.name ?? '').trim();
      if (state.tokenCreateHandler) {
        return state.tokenCreateHandler(trimmed);
      }
      const nameError = validateTokenName(body.name);
      if (nameError) {
        return jsonResponse({ error: { code: 'validation_error', message: nameError } }, 400, true);
      }
      const seq = state.nextTokenSeq++;
      const token = `hmn_secret_token_value_${seq}_abcdef1234567890`;
      const item: ApiToken = {
        id: `tok-new-${seq}`,
        name: trimmed,
        tokenPrefix: `${token.slice(0, 12)}...`,
        createdAt: baseTime + 1200 + seq,
        lastUsedAt: 0,
      };
      state.tokens = [item, ...state.tokens];
      return jsonResponse({ token, item } satisfies CreateApiTokenResponse, 201, true);
    }

    const tokenRotateMatch = url.pathname.match(/^\/api\/v1\/auth\/tokens\/([^/]+)\/rotate$/);
    if (tokenRotateMatch && method === 'POST') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      const id = decodeURIComponent(tokenRotateMatch[1]);
      if (state.tokenRotateHandler) {
        return state.tokenRotateHandler(id);
      }
      const existing = state.tokens.find((item) => item.id === id);
      if (!existing) {
        return jsonResponse(
          { error: { code: 'not_found', message: 'Token not found' } },
          404,
          true,
        );
      }
      const seq = state.nextTokenSeq++;
      const token = `hmn_rotated_token_value_${seq}_zyxwvu9876543210`;
      const updated: ApiToken = {
        ...existing,
        tokenPrefix: `${token.slice(0, 12)}...`,
        lastUsedAt: 0,
      };
      state.tokens = state.tokens.map((item) => (item.id === id ? updated : item));
      return jsonResponse({ token, item: updated } satisfies RotateApiTokenResponse, 200, true);
    }

    const tokenMatch = url.pathname.match(/^\/api\/v1\/auth\/tokens\/([^/]+)$/);
    if (tokenMatch && method === 'PUT') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      const id = decodeURIComponent(tokenMatch[1]);
      const body = JSON.parse(String(init?.body ?? '{}')) as { name?: string };
      const trimmed = (body.name ?? '').trim();
      if (state.tokenRenameHandler) {
        return state.tokenRenameHandler(id, trimmed);
      }
      const nameError = validateTokenName(body.name);
      if (nameError) {
        return jsonResponse({ error: { code: 'validation_error', message: nameError } }, 400, true);
      }
      const existing = state.tokens.find((item) => item.id === id);
      if (!existing) {
        return jsonResponse(
          { error: { code: 'not_found', message: 'Token not found' } },
          404,
          true,
        );
      }
      const updated: ApiToken = { ...existing, name: trimmed };
      state.tokens = state.tokens.map((item) => (item.id === id ? updated : item));
      return jsonResponse(updated, 200, true);
    }

    if (tokenMatch && method === 'DELETE') {
      if (!state.authed) {
        return jsonResponse(
          { error: { code: 'unauthorized', message: 'unauthorized' } },
          401,
          false,
        );
      }
      const id = decodeURIComponent(tokenMatch[1]);
      const exists = state.tokens.some((item) => item.id === id);
      if (!exists) {
        return jsonResponse(
          { error: { code: 'not_found', message: 'Token not found' } },
          404,
          true,
        );
      }
      state.tokens = state.tokens.filter((item) => item.id !== id);
      return new Response(null, { status: 204, headers: { 'X-Nav-Authenticated': 'true' } });
    }

    return jsonResponse({ error: { code: 'not_found', message: 'Not found' } }, 404, state.authed);
  });

  return { state, fetchMock };
}

type BoundaryXhrControls = {
  instances: BoundaryXhr[];
};

class BoundaryXhr {
  static handler: ((xhr: BoundaryXhr, body: string) => void) | null = null;
  static instances: BoundaryXhr[] = [];

  method = '';
  url = '';
  withCredentials = false;
  headers: Record<string, string> = {};
  status = 0;
  responseText = '';
  responseHeaders = new Headers();
  aborted = false;
  upload: {
    onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void;
  } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  ontimeout?: () => void;

  constructor() {
    BoundaryXhr.instances.push(this);
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }

  getResponseHeader(name: string) {
    return this.responseHeaders.get(name);
  }

  send(body: string) {
    BoundaryXhr.handler?.(this, body);
  }

  abort() {
    if (this.aborted) return;
    this.aborted = true;
    this.onabort?.();
  }
}

function installBoundaryXhr(
  fetchMock: typeof globalThis.fetch,
  options?: { manual?: boolean },
): BoundaryXhrControls {
  BoundaryXhr.instances = [];
  BoundaryXhr.handler = (xhr, body) => {
    if (options?.manual) return;
    void (async () => {
      xhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
      const response = await fetchMock(xhr.url, {
        method: xhr.method,
        headers: xhr.headers,
        body,
      });
      if (xhr.aborted) return;
      xhr.status = response.status;
      xhr.responseHeaders = response.headers;
      xhr.responseText = await response.text();
      xhr.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
      xhr.onload?.();
    })();
  };
  vi.stubGlobal('XMLHttpRequest', BoundaryXhr);
  return { instances: BoundaryXhr.instances };
}

function createMockFile(name: string, content: string, type = 'application/json'): File {
  const file = new File([content], name, { type });
  Object.defineProperty(file, 'text', { value: () => Promise.resolve(content) });
  return file;
}

async function selectFile(container: HTMLElement, file: File) {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  await act(async () => {
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function dropFile(container: HTMLElement, file: File) {
  const dropZone = container.querySelector<HTMLElement>('[data-slot="empty"]')!;
  await act(async () => {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: { files: [file] },
    });
    dropZone.dispatchEvent(event);
  });
}

async function flushAsync() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function mountApp(path = '/') {
  router.update({
    context: {
      auth: {
        authed: false,
        offline: false,
        login: async () => {},
        logout: async () => {},
      },
    },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const app = await mount(<App />);
  await flushAsync();
  await act(async () => {
    await router.load();
  });
  await flushAsync();
  return app;
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  if (!document.querySelector('meta[name="color-scheme"]')) {
    const meta = document.createElement('meta');
    meta.name = 'color-scheme';
    meta.content = 'light dark';
    document.head.appendChild(meta);
  }
});

afterEach(async () => {
  await flushAsync();
  BoundaryXhr.handler = null;
  BoundaryXhr.instances = [];
  await cleanupAll();
  invalidateApiRequests();
  await flushAsync();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('游客访问 /settings 会被重定向到登录页并保留回跳地址，首页展示管理员登录入口', async () => {
  const { fetchMock } = createFakeServer(false);
  vi.stubGlobal('fetch', fetchMock);

  await mountApp('/settings');
  expect(router.state.location.pathname).toBe('/login');
  expect(router.state.location.search.redirect).toBe('/settings');

  await cleanupAll();
  const home = await mountApp('/');
  expect(home.container.querySelector('[aria-label="管理员登录"]')).not.toBeNull();
  expect(home.container.querySelector('[aria-label="设置"]')).toBeNull();
});

it('管理员从首页进入 /settings，查看设备 IP/地区/活跃时间/信任标记，并可单台踢出与一键撤销所有其他设备', async () => {
  const { fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);

  const { container } = await mountApp('/');
  const settingsBtn = container.querySelector<HTMLButtonElement>('[aria-label="设置"]')!;
  expect(settingsBtn).not.toBeNull();
  await click(settingsBtn);
  await waitFor(() => container.textContent?.includes('Chrome · macOS') ?? false);

  expect(router.state.location.pathname).toBe('/settings');
  expect(document.title).toBe('设置 · 书签柜');
  expect(container.textContent).toContain('登录设备与安全');
  expect(container.textContent).not.toContain('30 秒');

  expect(container.textContent).toContain('Chrome · macOS');
  expect(container.textContent).toContain('当前设备');
  expect(container.textContent).toContain('203.0.113.10');
  expect(container.textContent).toContain('US · California · San Francisco');
  expect(container.textContent).toContain('信任设备（7 天）');

  expect(container.textContent).toContain('Safari · iOS');
  expect(container.textContent).toContain('198.51.100.42');
  expect(container.textContent).toContain('JP · Tokyo');
  expect(container.textContent).toContain('临时会话');

  expect(container.textContent).toContain('Firefox · Linux');
  expect(container.textContent).toContain('local');
  expect(container.textContent).toContain('未知地区');
  expect(container.textContent).toContain(
    `最近活跃 ${new Date((baseTime + 600) * 1000).toLocaleString()}`,
  );

  const kickButtons = [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
    (btn) => btn.textContent?.trim() === '踢出设备',
  );
  expect(kickButtons).toHaveLength(2);
  await click(kickButtons[0]);
  await flushAsync();
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/v1/auth/sessions/sess-iphone',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(container.textContent).not.toContain('Safari · iOS');
  expect(container.textContent).toContain('Firefox · Linux');

  await click(buttonWithText(container, '撤销所有其他设备'));
  expect(document.body.textContent).toContain('确认撤销');
  await click(buttonWithText(document.body, '确认撤销'));
  await flushAsync();

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/v1/auth/sessions',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(container.textContent).not.toContain('Firefox · Linux');
  expect(container.textContent).toContain('Chrome · macOS');
  expect(buttonWithText(container, '撤销所有其他设备').disabled).toBe(true);
});

it('/settings 展示「站点个性化与液态玻璃」与「默认权限与图标」且移除旧图标模板配置，支持实时预览、撤销与保存到 D1', async () => {
  const { state, fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);

  const { container } = await mountApp('/settings');
  await waitFor(() => Boolean(container.querySelector('#site-title')));

  expect(container.textContent).toContain('站点个性化与液态玻璃');
  expect(container.textContent).toContain('默认权限与图标');
  expect(container.textContent).not.toContain('图标网址模板');
  expect(container.querySelector('#favicon-url')).toBeNull();

  // 修改站点名片、默认主题色、液态玻璃通透度与壁纸模糊度
  await fill(container.querySelector<HTMLInputElement>('#site-title')!, '极简玻璃空间');
  await fill(container.querySelector<HTMLInputElement>('#site-subtitle')!, '我的私人与公开导航');
  const emeraldRadio = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (el) => el.textContent?.trim() === '翡翠森语',
  )!;
  await click(emeraldRadio);
  const frostedRadio = [...container.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) =>
    el.textContent?.includes('磨砂'),
  )!;
  await click(frostedRadio);
  await fill(container.querySelector<HTMLInputElement>('#site-bg-blur')!, '22');

  // 实时预览立即生效，且不写入 nav-local-prefs
  expect(document.documentElement.dataset.palette).toBe('emerald');
  expect(document.documentElement.dataset.glass).toBe('frosted');
  expect(document.documentElement.style.getPropertyValue('--bg-blur')).toBe('22px');
  expect(container.textContent).toContain('极简玻璃空间');
  expect(localStorage.getItem(LOCAL_PREFS_STORAGE_KEY)).toBeNull();

  // 撤销修改立即回滚预览
  await click(buttonWithText(container, '撤销修改'));
  expect(document.documentElement.dataset.palette).toBe('indigo');
  expect(document.documentElement.dataset.glass).toBe('balanced');
  expect(document.documentElement.style.getPropertyValue('--bg-blur')).toBe('12px');
  expect(container.querySelector<HTMLInputElement>('#site-title')!.value).toBe('书签柜');

  // 重新修改并保存
  await fill(container.querySelector<HTMLInputElement>('#site-title')!, '极简玻璃空间');
  await fill(container.querySelector<HTMLInputElement>('#site-subtitle')!, '我的私人与公开导航');
  await click(emeraldRadio);
  await click(frostedRadio);
  await fill(container.querySelector<HTMLInputElement>('#site-bg-blur')!, '22');
  await click(buttonWithText(container, '保存设置'));
  await flushAsync();

  expect(state.lastSettingsPut).toMatchObject({
    siteTitle: '极简玻璃空间',
    siteSubtitle: '我的私人与公开导航',
    defaultPalette: 'emerald',
    glassStrength: 'frosted',
    bgBlur: 22,
  });
  expect(JSON.parse(localStorage.getItem(SITE_APPEARANCE_CACHE_KEY)!)).toMatchObject({
    defaultPalette: 'emerald',
    glassStrength: 'frosted',
    bgBlur: 22,
  });
  expect(localStorage.getItem(LOCAL_PREFS_STORAGE_KEY)).toBeNull();
  expect(container.textContent).toContain('所有修改已保存');
});

it('退出当前设备会撤销会话、跳回首页并立即清空私有 IndexedDB 快照', async () => {
  const { fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);
  await snapshotOfflineStorage.write('private', makeSnapshot(true));
  expect(await snapshotOfflineStorage.read('private')).not.toBeNull();

  const { container } = await mountApp('/settings');
  expect(container.textContent).toContain('Chrome · macOS');

  await click(buttonWithText(container, '退出当前设备'));
  await flushAsync();

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/v1/auth/sessions/sess-current',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(router.state.location.pathname).toBe('/');
  expect(await snapshotOfflineStorage.read('private')).toBeNull();
});

it('/settings 整合「备份与迁移」并移除 /admin/data 链接，支持一键导出 JSON/HTML 并立即刷新整站快照', async () => {
  const { state, fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);
  const clickedHrefs: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clickedHrefs.push(this.getAttribute('href') ?? '');
  });

  const { container } = await mountApp('/settings');
  await waitFor(() => Boolean(container.querySelector('#site-title')));

  expect(container.textContent).toContain('备份与迁移');
  expect(container.querySelector('a[href="/admin/data"]')).toBeNull();

  const jsonBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
    btn.textContent?.includes('导出 JSON 完整备份'),
  )!;
  const beforeJson = state.snapshotFetches;
  await click(jsonBtn);
  await flushAsync();
  expect(state.exportPrepares).toContain('json');
  expect(clickedHrefs).toContain('/api/v1/transfer/export?format=json');
  expect(state.snapshotFetches).toBeGreaterThan(beforeJson);

  const htmlBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
    btn.textContent?.includes('导出 Netscape HTML 书签'),
  )!;
  const beforeHtml = state.snapshotFetches;
  await click(htmlBtn);
  await flushAsync();
  expect(state.exportPrepares).toContain('html');
  expect(clickedHrefs).toContain('/api/v1/transfer/export?format=html');
  expect(state.snapshotFetches).toBeGreaterThan(beforeHtml);
});

it('拖入 JSON 文件一键导入后立即刷新快照与站点设置，返回首页无需手动刷新即可看到新书签', async () => {
  const { state, fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);
  installBoundaryXhr(fetchMock);
  state.importHandler = () => {
    state.settings = { ...state.settings, siteTitle: '已导入玻璃屋' };
    state.bookmarks = [
      {
        id: 99,
        title: 'Imported Bookmark',
        url: 'https://imported.example.com',
        description: null,
        iconUrl: null,
        sortOrder: 0,
        pinned: true,
        pinnedOrder: 0,
        categoryId: null,
        categorySlug: null,
        categoryName: null,
        visibility: 'public',
        effectiveVisibility: 'public',
        createdAt: '2026-12-20',
        updatedAt: '2026-12-20',
      },
    ];
    return jsonResponse(
      {
        categoriesFlattened: 2,
        bookmarksCreated: 1,
        bookmarksSkipped: 1,
        bookmarksUpdated: 0,
        settingsUpdated: true,
        errors: [],
      } satisfies ImportSummary,
      200,
      true,
    );
  };

  const { container } = await mountApp('/settings');
  await waitFor(() => Boolean(container.querySelector('#site-title')));
  const snapBefore = state.snapshotFetches;
  const settingsBefore = state.settingsFetches;

  await dropFile(container, createMockFile('backup.json', '{"version":2,"bookmarks":[]}'));
  await click(buttonWithText(container, '开始导入'));
  await waitFor(
    () =>
      (container.textContent?.includes('已同步站点设置') ?? false) &&
      state.snapshotFetches > snapBefore &&
      state.settingsFetches > settingsBefore,
  );

  expect(container.textContent).toContain('已将 2 个深层分类提升到二级');
  expect(container.textContent).toContain('新建 1 个书签，跳过 1 个重复，更新 0 个书签');
  await waitFor(
    () => container.querySelector<HTMLInputElement>('#site-title')?.value === '已导入玻璃屋',
  );

  await click(container.querySelector<HTMLAnchorElement>('a[href="/"]')!);
  await waitFor(() => container.textContent?.includes('Imported Bookmark') ?? false);
  expect(container.textContent).toContain('已导入玻璃屋');
});

it('导入失败展示校验/超限错误并支持 401 自动登出，上传与处理中可取消且卸载中止读取', async () => {
  const { state, fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);
  installBoundaryXhr(fetchMock);

  state.importHandler = () =>
    jsonResponse({ error: { code: 'validation_error', message: '站点设置字段有误' } }, 400, true);

  const { container } = await mountApp('/settings');
  await waitFor(() => Boolean(container.querySelector('#site-title')));

  await selectFile(container, createMockFile('bad.json', '{}'));
  await click(buttonWithText(container, '开始导入'));
  await waitFor(() => container.textContent?.includes('站点设置字段有误') ?? false);

  state.importHandler = () =>
    jsonResponse({ error: { code: 'too_large', message: '超过上限' } }, 413, true);
  await selectFile(container, createMockFile('large.json', '{}'));
  await click(buttonWithText(container, '开始导入'));
  await waitFor(() => container.textContent?.includes('文件过大（超过 10MB）') ?? false);

  // 手动控制 XHR 测试取消上传与停止等待
  installBoundaryXhr(fetchMock, { manual: true });
  await selectFile(container, createMockFile('slow.html', '<DL></DL>', 'text/html'));
  await click(buttonWithText(container, '开始导入'));
  const uploadingXhr = BoundaryXhr.instances.at(-1)!;
  await act(async () => {
    uploadingXhr.upload.onprogress?.({ lengthComputable: true, loaded: 20, total: 100 });
  });
  expect(buttonWithText(container, '取消上传')).not.toBeNull();
  await click(buttonWithText(container, '取消上传'));
  expect(uploadingXhr.aborted).toBe(true);
  expect(container.textContent).toContain('已取消上传');

  await click(buttonWithText(container, '开始导入'));
  const processingXhr = BoundaryXhr.instances.at(-1)!;
  await act(async () => {
    processingXhr.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
  });
  await click(buttonWithText(container, '停止等待'));
  expect(processingXhr.aborted).toBe(true);
  expect(container.textContent).toContain('导入可能仍在继续');

  // 401 自动登出
  installBoundaryXhr(fetchMock);
  state.importHandler = () => {
    state.authed = false;
    return jsonResponse({ error: { code: 'unauthorized', message: 'expired' } }, 401, false);
  };
  await selectFile(container, createMockFile('auth.json', '{}'));
  await click(buttonWithText(container, '开始导入'));
  await waitFor(() => router.state.location.pathname === '/' && !state.authed);
  await flushAsync();
});

it('读取导入文件期间离开设置页不会继续发起导入请求', async () => {
  const { fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);
  installBoundaryXhr(fetchMock);

  const app = await mountApp('/settings');
  await waitFor(() => Boolean(app.container.querySelector('#site-title')));

  let finishRead!: (value: string) => void;
  const pendingFile = new File(['{}'], 'pending.json', { type: 'application/json' });
  Object.defineProperty(pendingFile, 'text', {
    value: () =>
      new Promise<string>((resolve) => {
        finishRead = resolve;
      }),
  });
  await selectFile(app.container, pendingFile);
  await click(buttonWithText(app.container, '开始导入'));
  await app.cleanup();
  await act(async () => finishRead('{}'));
  expect(BoundaryXhr.instances).toHaveLength(0);
});

it('设置页顶栏支持本机主题切换（同步 color-scheme meta）及退出失败后重试', async () => {
  const { state, fetchMock } = createFakeServer(true);
  state.logoutErrorOnce = true;
  vi.stubGlobal('fetch', fetchMock);

  const { container } = await mountApp('/settings');
  await waitFor(() => Boolean(container.querySelector('#site-title')));

  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')!;
  const appearanceBtn = container.querySelector<HTMLButtonElement>(
    'button[aria-label="外观与主题设置"]',
  )!;
  await click(appearanceBtn);
  const darkRadio = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (item) => item.textContent?.trim() === '暗色',
  )!;
  await click(darkRadio);
  expect(document.documentElement.classList.contains('dark')).toBe(true);
  expect(meta.content).toBe('dark');

  await click(appearanceBtn);
  await pressKey(document.activeElement!, 'Escape');
  expect(appearanceBtn.getAttribute('aria-expanded')).toBe('false');

  await click(buttonWithText(container, '退出登录'));
  await waitFor(() => document.body.textContent?.includes('退出登录失败，请重试') ?? false);
  expect(router.state.location.pathname).toBe('/settings');

  await click(buttonWithText(container, '退出登录'));
  await waitFor(() => router.state.location.pathname === '/');
});

it('支持在「登录设备与安全」内创建命名扩展令牌、一次性展示明文并一键复制、查看列表及 0 秒撤销', async () => {
  const { fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });

  const { container } = await mountApp('/settings');
  await waitFor(() => container.textContent?.includes('家用 Firefox') ?? false);

  expect(container.textContent).toContain('扩展令牌');
  expect(container.textContent).toContain('家用 Firefox');
  expect(container.textContent).toContain('hmn_12345678...');

  const nameInput = container.querySelector<HTMLInputElement>('#api-token-name')!;
  expect(nameInput).not.toBeNull();
  await fill(nameInput, '公司 Chrome');
  await click(buttonWithText(container, '创建令牌'));
  await waitFor(
    () => container.textContent?.includes('hmn_secret_token_value_1_abcdef1234567890') ?? false,
  );

  expect(container.textContent).toContain('仅展示一次');
  expect(container.textContent).toContain('公司 Chrome');
  expect(container.textContent).toContain('尚未使用');
  expect(nameInput.value).toBe('');

  await click(buttonWithText(container, '复制扩展配置'));
  await flushAsync();
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(parseExtensionConnectionBundle(String(writeText.mock.calls[0]?.[0] ?? ''))).toEqual({
    siteUrl: window.location.origin,
    token: 'hmn_secret_token_value_1_abcdef1234567890',
  });
  expect(container.textContent).toContain('已复制配置');

  await click(buttonWithText(container, '复制令牌'));
  await flushAsync();
  expect(writeText).toHaveBeenLastCalledWith('hmn_secret_token_value_1_abcdef1234567890');
  expect(container.textContent).toContain('已复制令牌');

  await click(buttonWithText(container, '我已保存'));
  expect(container.textContent).not.toContain('hmn_secret_token_value_1_abcdef1234567890');

  // 撤销既有令牌（家用 Firefox）
  const revokeButtons = [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
    (btn) => btn.textContent?.trim() === '撤销令牌',
  );
  expect(revokeButtons).toHaveLength(2);
  await click(revokeButtons[1]);
  await waitFor(() => !(container.textContent?.includes('家用 Firefox') ?? true));

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/v1/auth/tokens/tok-existing',
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(container.textContent).toContain('公司 Chrome');
});

it('扩展令牌创建遇 401 触发未授权登出，且卸载后静默忽略挂起响应', async () => {
  const { state, fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);

  let resolvePending!: (response: Response) => void;
  state.tokenCreateHandler = () =>
    new Promise<Response>((resolve) => {
      resolvePending = resolve;
    });

  const app = await mountApp('/settings');
  await waitFor(() => Boolean(app.container.querySelector('#api-token-name')));

  await fill(app.container.querySelector<HTMLInputElement>('#api-token-name')!, '临时测试');
  await click(buttonWithText(app.container, '创建令牌'));
  await app.cleanup();
  await act(async () => {
    resolvePending(
      jsonResponse(
        {
          token: 'hmn_after_unmount',
          item: {
            id: 'tok-unmount',
            name: '临时测试',
            tokenPrefix: 'hmn_after_un...',
            createdAt: baseTime,
            lastUsedAt: 0,
          },
        },
        201,
        true,
      ),
    );
  });

  // 重新挂载并验证 401 触发自动登出
  state.tokenCreateHandler = () => {
    state.authed = false;
    return jsonResponse({ error: { code: 'unauthorized', message: 'expired' } }, 401, false);
  };
  const app2 = await mountApp('/settings');
  await waitFor(() => Boolean(app2.container.querySelector('#api-token-name')));
  await fill(app2.container.querySelector<HTMLInputElement>('#api-token-name')!, '失效会话');
  await click(buttonWithText(app2.container, '创建令牌'));
  await waitFor(() => router.state.location.pathname === '/' && !state.authed);
});

it('支持原地重命名扩展令牌（含 Esc 取消与未改动短路）并通过二次确认原地重置密钥后复制新配置', async () => {
  const { fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });

  const { container } = await mountApp('/settings');
  await waitFor(() => container.textContent?.includes('家用 Firefox') ?? false);

  // 点击重命名后自动聚焦输入框，按 Escape 退出编辑并恢复焦点，且不发起请求
  const renameBtn = container.querySelector<HTMLButtonElement>(
    'button[aria-label="重命名「家用 Firefox」"]',
  )!;
  expect(renameBtn).not.toBeNull();
  await click(renameBtn);
  const renameInput = container.querySelector<HTMLInputElement>('input[name="renameTokenName"]')!;
  expect(renameInput).not.toBeNull();
  expect(renameInput.value).toBe('家用 Firefox');
  expect(document.activeElement).toBe(renameInput);

  await pressKey(renameInput, 'Escape');
  expect(container.querySelector('input[name="renameTokenName"]')).toBeNull();
  expect(
    fetchMock.mock.calls.some(
      ([url, init]) =>
        String(url) === '/api/v1/auth/tokens/tok-existing' &&
        (init?.method ?? 'GET').toUpperCase() === 'PUT',
    ),
  ).toBe(false);
  expect(document.activeElement).toBe(
    container.querySelector<HTMLButtonElement>('button[aria-label="重命名「家用 Firefox」"]'),
  );

  // 未修改名称直接保存不会发起请求
  await click(
    container.querySelector<HTMLButtonElement>('button[aria-label="重命名「家用 Firefox」"]')!,
  );
  await click(buttonWithText(container, '保存'));
  expect(container.querySelector('input[name="renameTokenName"]')).toBeNull();
  expect(
    fetchMock.mock.calls.some(
      ([url, init]) =>
        String(url) === '/api/v1/auth/tokens/tok-existing' &&
        (init?.method ?? 'GET').toUpperCase() === 'PUT',
    ),
  ).toBe(false);

  // 修改名称并保存：更新名称且保留原脱敏前缀与活跃时间
  await click(
    container.querySelector<HTMLButtonElement>('button[aria-label="重命名「家用 Firefox」"]')!,
  );
  await fill(
    container.querySelector<HTMLInputElement>('input[name="renameTokenName"]')!,
    '客厅 Mac Firefox',
  );
  await click(buttonWithText(container, '保存'));
  await waitFor(() => container.textContent?.includes('客厅 Mac Firefox') ?? false);

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/v1/auth/tokens/tok-existing',
    expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ name: '客厅 Mac Firefox' }),
    }),
  );
  expect(container.textContent).toContain('hmn_12345678...');
  expect(container.textContent).toContain(
    `最近活跃 ${new Date((baseTime + 300) * 1000).toLocaleString()}`,
  );

  // 点击重置密钥弹出二次确认，取消时不发起请求
  await click(
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="重置密钥「客厅 Mac Firefox」"]',
    )!,
  );
  expect(document.body.textContent).toContain('重置「客厅 Mac Firefox」的密钥？');
  expect(document.body.textContent).toContain('0 秒立即失效');
  await click(buttonWithText(document.body, '取消'));
  await flushAsync();
  expect(
    fetchMock.mock.calls.some(([url]) => String(url) === '/api/v1/auth/tokens/tok-existing/rotate'),
  ).toBe(false);

  // 确认重置密钥：原地更新前缀与活跃状态，并展示一次性新密钥横幅供复制配置
  await click(
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="重置密钥「客厅 Mac Firefox」"]',
    )!,
  );
  await click(buttonWithText(document.body, '确认重置'));
  await waitFor(
    () => container.textContent?.includes('hmn_rotated_token_value_1_zyxwvu9876543210') ?? false,
  );

  expect(fetchMock).toHaveBeenCalledWith(
    '/api/v1/auth/tokens/tok-existing/rotate',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(container.textContent).toContain('已重置令牌「客厅 Mac Firefox」的密钥 — 明文仅展示一次');
  expect(container.textContent).toContain('hmn_rotated_...');
  expect(container.textContent).toContain('尚未使用');
  expect(container.textContent).not.toContain('hmn_12345678...');

  await click(buttonWithText(container, '复制扩展配置'));
  await flushAsync();
  expect(parseExtensionConnectionBundle(String(writeText.mock.calls[0]?.[0] ?? ''))).toEqual({
    siteUrl: window.location.origin,
    token: 'hmn_rotated_token_value_1_zyxwvu9876543210',
  });
  expect(container.textContent).toContain('已复制配置');

  // 横幅打开期间重命名同一令牌，横幅标题同步更新
  await click(
    container.querySelector<HTMLButtonElement>('button[aria-label="重命名「客厅 Mac Firefox」"]')!,
  );
  await fill(
    container.querySelector<HTMLInputElement>('input[name="renameTokenName"]')!,
    '书房 Mac Firefox',
  );
  await click(buttonWithText(container, '保存'));
  await waitFor(
    () =>
      container.textContent?.includes('已重置令牌「书房 Mac Firefox」的密钥 — 明文仅展示一次') ??
      false,
  );
});

it('扩展令牌重命名与重置密钥遇 404 自动刷新列表，遇 401 触发未授权登出且卸载后静默忽略挂起响应', async () => {
  const { state, fetchMock } = createFakeServer(true);
  vi.stubGlobal('fetch', fetchMock);

  // 404 场景：令牌已在其他设备被撤销时，保留明确错误提示并自动刷新移除过期条目
  state.tokenRotateHandler = () => {
    state.tokens = [];
    return jsonResponse({ error: { code: 'not_found', message: 'Token not found' } }, 404, true);
  };
  const app1 = await mountApp('/settings');
  await waitFor(() => app1.container.textContent?.includes('家用 Firefox') ?? false);
  await click(
    app1.container.querySelector<HTMLButtonElement>(
      'button[aria-label="重置密钥「家用 Firefox」"]',
    )!,
  );
  await click(buttonWithText(document.body, '确认重置'));
  await waitFor(() => !(app1.container.textContent?.includes('家用 Firefox') ?? true));
  expect(app1.container.textContent).toContain('该扩展令牌已不存在，已刷新列表');
  expect(app1.container.textContent).toContain('还没有扩展令牌');
  await app1.cleanup();

  // 手动刷新列表时，一次性明文横幅自动对账：同前缀改名同步标题，前缀变更（异端重置）立即失效移除
  state.tokenRotateHandler = null;
  state.tokens = [
    {
      id: 'tok-existing',
      name: '家用 Firefox',
      tokenPrefix: 'hmn_12345678...',
      createdAt: baseTime - 1800,
      lastUsedAt: 0,
    },
  ];
  const appSync = await mountApp('/settings');
  await waitFor(() => appSync.container.textContent?.includes('家用 Firefox') ?? false);
  await click(
    appSync.container.querySelector<HTMLButtonElement>(
      'button[aria-label="重置密钥「家用 Firefox」"]',
    )!,
  );
  await click(buttonWithText(document.body, '确认重置'));
  await waitFor(
    () =>
      appSync.container.textContent?.includes('hmn_rotated_token_value_1_zyxwvu9876543210') ??
      false,
  );

  // 异端重命名后点击刷新列表：横幅同步为新名称且保留当前明文
  state.tokens = [{ ...state.tokens[0], name: '异端改名 Firefox' }];
  await click(buttonWithText(appSync.container, '刷新列表'));
  await waitFor(
    () =>
      appSync.container.textContent?.includes(
        '已重置令牌「异端改名 Firefox」的密钥 — 明文仅展示一次',
      ) ?? false,
  );
  expect(appSync.container.textContent).toContain('hmn_rotated_token_value_1_zyxwvu9876543210');

  // 异端再次重置（tokenPrefix 变更）后点击刷新列表：横幅中已失效的旧明文立即移除
  state.tokens = [{ ...state.tokens[0], tokenPrefix: 'hmn_remote99...' }];
  await click(buttonWithText(appSync.container, '刷新列表'));
  await waitFor(
    () =>
      !(
        appSync.container.textContent?.includes('hmn_rotated_token_value_1_zyxwvu9876543210') ??
        true
      ),
  );
  expect(appSync.container.textContent).toContain('hmn_remote99...');
  await appSync.cleanup();

  // 卸载期间挂起的重命名响应被静默忽略
  state.tokens = [
    {
      id: 'tok-existing',
      name: '家用 Firefox',
      tokenPrefix: 'hmn_12345678...',
      createdAt: baseTime - 1800,
      lastUsedAt: 0,
    },
  ];
  let resolvePendingRename!: (response: Response) => void;
  state.tokenRenameHandler = () =>
    new Promise<Response>((resolve) => {
      resolvePendingRename = resolve;
    });
  const app2 = await mountApp('/settings');
  await waitFor(() => app2.container.textContent?.includes('家用 Firefox') ?? false);
  await click(
    app2.container.querySelector<HTMLButtonElement>('button[aria-label="重命名「家用 Firefox」"]')!,
  );
  await fill(
    app2.container.querySelector<HTMLInputElement>('input[name="renameTokenName"]')!,
    '新名字',
  );
  await click(buttonWithText(app2.container, '保存'));
  await app2.cleanup();
  await act(async () => {
    resolvePendingRename(
      jsonResponse(
        {
          id: 'tok-existing',
          name: '新名字',
          tokenPrefix: 'hmn_12345678...',
          createdAt: baseTime - 1800,
          lastUsedAt: 0,
        },
        200,
        true,
      ),
    );
  });

  // 401 场景：重置密钥遇 401 触发未授权登出
  state.tokenRenameHandler = null;
  state.tokenRotateHandler = () => {
    state.authed = false;
    return jsonResponse({ error: { code: 'unauthorized', message: 'expired' } }, 401, false);
  };
  const app3 = await mountApp('/settings');
  await waitFor(() => app3.container.textContent?.includes('家用 Firefox') ?? false);
  await click(
    app3.container.querySelector<HTMLButtonElement>(
      'button[aria-label="重置密钥「家用 Firefox」"]',
    )!,
  );
  await click(buttonWithText(document.body, '确认重置'));
  await waitFor(() => router.state.location.pathname === '/' && !state.authed);
});
