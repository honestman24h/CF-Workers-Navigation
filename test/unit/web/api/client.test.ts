import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, api, invalidateApiRequests } from '@/api/client';
import { snapshotOfflineStorage } from '@/features/snapshot/offlineStorage';

class FakeXHR {
  static instances: FakeXHR[] = [];
  method = '';
  url = '';
  withCredentials = false;
  headers: Record<string, string> = {};
  responseHeaders: Record<string, string> = {};
  status = 200;
  responseText = '';
  body: string | null = null;
  upload: {
    onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void;
  } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  ontimeout?: () => void;

  constructor() {
    FakeXHR.instances.push(this);
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }

  getResponseHeader(name: string) {
    return this.responseHeaders[name] ?? null;
  }

  send(body: string) {
    this.body = body;
  }

  abort() {
    this.onabort?.();
  }
}

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
});

afterEach(() => {
  FakeXHR.instances = [];
  invalidateApiRequests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Web API 客户端边界契约', () => {
  it('默认附带 credentials: include 与 cache: no-store，并在非认证接口收到 X-Nav-Authenticated: false 时清空私有快照并派发会话失效事件', async () => {
    await snapshotOfflineStorage.write('private', {
      authed: true,
      persistent: true,
      settings: { backgroundImageUrl: '', backgroundImageEnabled: false },
      categories: [],
      bookmarks: [],
    });
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input);
      return new Response(
        JSON.stringify({
          authed: false,
          persistent: false,
          settings: { backgroundImageUrl: '', backgroundImageEnabled: false },
          categories: [],
          bookmarks: [],
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-Nav-Authenticated': url.includes('/auth/') ? 'false' : 'false',
          },
        },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const expired = vi.fn();
    window.addEventListener('nav-session-expired', expired);
    try {
      await api.getSnapshot();
      expect(fetchMock.mock.calls[0]?.[1]?.credentials).toBe('include');
      expect(fetchMock.mock.calls[0]?.[1]?.cache).toBe('no-store');
      expect(expired).toHaveBeenCalledTimes(1);
      await expect(snapshotOfflineStorage.read('private')).resolves.toBeNull();

      await api.me();
      expect(expired).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('nav-session-expired', expired);
    }
  });

  it('非登录请求收到 401 时立即清空 IndexedDB 私有快照', async () => {
    await snapshotOfflineStorage.write('private', {
      authed: true,
      persistent: true,
      settings: { backgroundImageUrl: '', backgroundImageEnabled: false },
      categories: [],
      bookmarks: [],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>(
        async () =>
          new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Expired' } }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );

    await expect(api.getSettings()).rejects.toMatchObject({ status: 401 });
    await expect(snapshotOfflineStorage.read('private')).resolves.toBeNull();
  });

  it('invalidateApiRequests 会同时中止在途 fetch 与 XHR 导入请求', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof globalThis.fetch>((_input, init) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        });
      }),
    );
    vi.stubGlobal('XMLHttpRequest', FakeXHR);

    const fetchPending = api.getSnapshot();
    const { promise: importPending } = api.importDataAuto('[]');
    const fetchRejection = expect(fetchPending).rejects.toMatchObject({ name: 'AbortError' });
    const importRejection = expect(importPending).rejects.toMatchObject({ name: 'AbortError' });

    invalidateApiRequests();

    expect(capturedSignal?.aborted).toBe(true);
    await fetchRejection;
    await importRejection;
  });

  it('importDataAuto 支持进度回调、正常 JSON 解析、异常格式与错误/超时/取消语义', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXHR);

    // 1. 进度 + 正常返回
    const onProgress = vi.fn();
    const ok = api.importDataAuto('{"bookmarks":[]}', 'update', onProgress);
    const okXhr = FakeXHR.instances.at(-1)!;
    expect(okXhr.withCredentials).toBe(true);
    expect(okXhr.url).toContain('format=auto');
    expect(okXhr.url).toContain('strategy=update');
    okXhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
    expect(onProgress).toHaveBeenCalledWith(50, 100);
    okXhr.status = 200;
    okXhr.responseHeaders['Content-Type'] = 'application/json';
    okXhr.responseText = JSON.stringify({
      created: 2,
      updated: 0,
      skipped: 0,
      categoriesFlattened: 0,
      errors: [],
    });
    okXhr.onload?.();
    await expect(ok.promise).resolves.toMatchObject({ created: 2 });

    // 2. 2xx 非 JSON 响应 -> ApiError
    const badJson = api.importDataAuto('[]');
    const badJsonXhr = FakeXHR.instances.at(-1)!;
    badJsonXhr.status = 200;
    badJsonXhr.responseHeaders['Content-Type'] = 'text/html';
    badJsonXhr.responseText = '<html>oops</html>';
    badJsonXhr.onload?.();
    await expect(badJson.promise).rejects.toBeInstanceOf(ApiError);

    // 3. 4xx 结构化错误 -> ApiError(status, message, code)
    const err413 = api.importDataAuto('[]');
    const errXhr = FakeXHR.instances.at(-1)!;
    errXhr.status = 413;
    errXhr.responseHeaders['Content-Type'] = 'application/json';
    errXhr.responseText = JSON.stringify({ error: { code: 'too_large', message: '文件过大' } });
    errXhr.onload?.();
    await expect(err413.promise).rejects.toMatchObject({
      status: 413,
      code: 'too_large',
      message: '文件过大',
    });

    // 4. 网络错误、超时与主动取消
    const net = api.importDataAuto('[]');
    FakeXHR.instances.at(-1)!.onerror?.();
    await expect(net.promise).rejects.toMatchObject({ status: 0 });

    const timeout = api.importDataAuto('[]');
    FakeXHR.instances.at(-1)!.ontimeout?.();
    await expect(timeout.promise).rejects.toMatchObject({ status: 0 });

    const cancelled = api.importDataAuto('[]');
    const cancelAssert = expect(cancelled.promise).rejects.toMatchObject({ name: 'AbortError' });
    cancelled.abort();
    await cancelAssert;
  });
});
