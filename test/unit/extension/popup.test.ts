import type { ExtensionConfig, ExtensionEnvironment } from '../../../src/extension/browser';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountPopup } from '../../../src/extension/popup';

const popupHtml = readFileSync(resolve(process.cwd(), 'src/extension/popup.html'), 'utf8');

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createFakeEnv(options?: {
  initialConfig?: ExtensionConfig | null;
  activeTab?: { title?: string; url?: string } | null;
  fetchHandler?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}) {
  let storedConfig: ExtensionConfig | null = options?.initialConfig ?? null;
  const fetchMock = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    if (options?.fetchHandler) {
      return options.fetchHandler(input, init);
    }
    return jsonResponse({ ok: true }, 200);
  });
  const closeWindow = vi.fn();

  const env: ExtensionEnvironment = {
    getActiveTab: vi.fn(async () => options?.activeTab ?? null),
    loadConfig: vi.fn(async () => storedConfig),
    saveConfig: vi.fn(async (config) => {
      storedConfig = config;
    }),
    clearConfig: vi.fn(async () => {
      storedConfig = null;
    }),
    fetch: fetchMock,
    closeWindow,
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
  };

  return {
    env,
    fetchMock,
    closeWindow,
    getStoredConfig: () => storedConfig,
  };
}

function renderPopupDocument() {
  const parser = new DOMParser();
  const parsed = parser.parseFromString(popupHtml, 'text/html');
  document.body.innerHTML = parsed.body.innerHTML;
}

async function flushMicrotasks() {
  for (let i = 0; i < 32; i += 1) {
    await Promise.resolve();
  }
}

function setInputValue(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function submitForm(form: HTMLFormElement) {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

describe('HonestMan Nav快速添加 Popup', () => {
  beforeEach(() => {
    renderPopupDocument();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('未配置时自动进入配置视图，校验连通性（credentials: omit + Bearer）通过后才落盘并支持清除配置', async () => {
    let shouldSucceed = false;
    const { env, fetchMock, getStoredConfig } = createFakeEnv({
      initialConfig: null,
      activeTab: { title: 'Example Page', url: 'https://example.org/docs' },
      fetchHandler: async () =>
        shouldSucceed
          ? jsonResponse({ ok: true }, 200)
          : jsonResponse({ error: { code: 'unauthorized', message: 'Invalid token' } }, 401),
    });

    await mountPopup(document, env);

    const configView = document.querySelector<HTMLElement>('[data-view="config"]')!;
    const addView = document.querySelector<HTMLElement>('[data-view="add"]')!;
    expect(configView.hidden).toBe(false);
    expect(addView.hidden).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    const siteInput = document.querySelector<HTMLInputElement>('#site-url')!;
    const tokenInput = document.querySelector<HTMLInputElement>('#api-token')!;
    const configForm = configView.querySelector<HTMLFormElement>('form')!;

    setInputValue(siteInput, 'https://nav.example.com/settings/');
    setInputValue(tokenInput, 'hmn_bad_token');
    submitForm(configForm);
    await flushMicrotasks();

    // 校验失败不落盘且保留输入
    expect(fetchMock).toHaveBeenCalledWith(
      'https://nav.example.com/api/v1/auth/me',
      expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
      }),
    );
    const firstHeaders = new Headers(fetchMock.mock.calls[0][1]?.headers);
    expect(firstHeaders.get('Authorization')).toBe('Bearer hmn_bad_token');
    expect(getStoredConfig()).toBeNull();
    expect(siteInput.value).toBe('https://nav.example.com/settings/');
    expect(tokenInput.value).toBe('hmn_bad_token');
    expect(configView.textContent).toContain('令牌无效');

    // 修正令牌后验证通过并持久化归一化后的站点地址
    shouldSucceed = true;
    setInputValue(tokenInput, 'hmn_valid_token');
    submitForm(configForm);
    await flushMicrotasks();

    expect(getStoredConfig()).toEqual({
      siteUrl: 'https://nav.example.com',
      token: 'hmn_valid_token',
    });
    expect(configView.hidden).toBe(true);
    expect(addView.hidden).toBe(false);
    expect(document.querySelector<HTMLInputElement>('#bookmark-title')!.value).toBe('Example Page');
    expect(document.querySelector<HTMLInputElement>('#bookmark-url')!.value).toBe(
      'https://example.org/docs',
    );

    // 通过右上角设置按钮返回配置视图并清除本机配置
    document.querySelector<HTMLButtonElement>('[data-action="toggle-config"]')!.click();
    expect(configView.hidden).toBe(false);
    document.querySelector<HTMLButtonElement>('[data-action="clear-config"]')!.click();
    await flushMicrotasks();
    expect(getStoredConfig()).toBeNull();
    expect(siteInput.value).toBe('');
    expect(tokenInput.value).toBe('');
  });

  it('普通 http(s) 页面零预请求打开并自动填充，提交至未分类后展示成功提示并在约 1.2 秒后自动关闭', async () => {
    vi.useFakeTimers();
    const { env, fetchMock, closeWindow } = createFakeEnv({
      initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
      activeTab: { title: 'Cloudflare Workers', url: 'https://workers.cloudflare.com/' },
      fetchHandler: async () =>
        jsonResponse(
          {
            id: 10,
            title: 'Cloudflare Workers - Docs',
            url: 'https://workers.cloudflare.com/',
            categoryId: null,
          },
          201,
        ),
    });

    await mountPopup(document, env);

    // 打开弹窗绝不发起预请求
    expect(fetchMock).not.toHaveBeenCalled();

    const titleInput = document.querySelector<HTMLInputElement>('#bookmark-title')!;
    const urlInput = document.querySelector<HTMLInputElement>('#bookmark-url')!;
    expect(titleInput.value).toBe('Cloudflare Workers');
    expect(urlInput.value).toBe('https://workers.cloudflare.com/');

    setInputValue(titleInput, 'Cloudflare Workers - Docs');
    submitForm(document.querySelector<HTMLFormElement>('[data-view="add"] form')!);
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [requestUrl, requestInit] = fetchMock.mock.calls[0];
    expect(requestUrl).toBe('https://nav.example.com/api/v1/bookmarks');
    expect(requestInit?.method).toBe('POST');
    expect(requestInit?.credentials).toBe('omit');
    expect(new Headers(requestInit?.headers).get('Authorization')).toBe('Bearer hmn_live_token');
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      title: 'Cloudflare Workers - Docs',
      url: 'https://workers.cloudflare.com/',
    });

    const successView = document.querySelector<HTMLElement>('[data-view="success"]')!;
    expect(successView.hidden).toBe(false);
    expect(successView.textContent).toContain('已添加到未分类 ✓');
    const siteLink = successView.querySelector<HTMLAnchorElement>('a')!;
    expect(siteLink.href).toBe('https://nav.example.com/');

    vi.advanceTimersByTime(1100);
    expect(closeWindow).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it('成功提示期间悬停或交互取消自动关闭，按 Esc 立即关闭弹窗', async () => {
    vi.useFakeTimers();
    const { env, closeWindow } = createFakeEnv({
      initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
      activeTab: { title: '', url: 'https://docs.example.com/guide' },
      fetchHandler: async () => jsonResponse({ id: 11 }, 201),
    });

    await mountPopup(document, env);

    // 网页标题为空时回退至主机名
    expect(document.querySelector<HTMLInputElement>('#bookmark-title')!.value).toBe(
      'docs.example.com',
    );

    submitForm(document.querySelector<HTMLFormElement>('[data-view="add"] form')!);
    await flushMicrotasks();

    // 悬停取消自动关闭
    document.body.dispatchEvent(new Event('pointerenter', { bubbles: true }));
    vi.advanceTimersByTime(3000);
    expect(closeWindow).not.toHaveBeenCalled();

    // Esc 立即关闭
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it('正确处理 409 重复提示、401 令牌失效引导重配与网络异常保留输入', async () => {
    let mode: '409' | '401' | 'network' = '409';
    const { env } = createFakeEnv({
      initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
      activeTab: { title: 'My Site', url: 'https://dup.example.com' },
      fetchHandler: async () => {
        if (mode === '409') {
          return jsonResponse(
            { error: { code: 'conflict', message: '未分类中已存在相同网址' } },
            409,
          );
        }
        if (mode === '401') {
          return jsonResponse(
            { error: { code: 'unauthorized', message: 'Authentication required' } },
            401,
          );
        }
        throw new TypeError('Failed to fetch');
      },
    });

    await mountPopup(document, env);
    const addForm = document.querySelector<HTMLFormElement>('[data-view="add"] form')!;
    const titleInput = document.querySelector<HTMLInputElement>('#bookmark-title')!;
    const urlInput = document.querySelector<HTMLInputElement>('#bookmark-url')!;

    // 409 重复
    submitForm(addForm);
    await flushMicrotasks();
    expect(document.body.textContent).toContain('未分类中已存在相同网址');
    expect(titleInput.value).toBe('My Site');
    expect(urlInput.value).toBe('https://dup.example.com');

    // 网络异常保留输入
    mode = 'network';
    submitForm(addForm);
    await flushMicrotasks();
    expect(document.body.textContent).toContain('网络异常');
    expect(titleInput.value).toBe('My Site');
    expect(urlInput.value).toBe('https://dup.example.com');

    // 401 令牌失效并提供直达配置视图按钮
    mode = '401';
    submitForm(addForm);
    await flushMicrotasks();
    expect(document.body.textContent).toContain('扩展令牌已失效');
    const reconfigBtn = document.querySelector<HTMLButtonElement>('[data-action="open-config"]')!;
    expect(reconfigBtn).not.toBeNull();
    expect(reconfigBtn.hidden).toBe(false);
    reconfigBtn.click();
    expect(document.querySelector<HTMLElement>('[data-view="config"]')!.hidden).toBe(false);
  });

  it('非 http(s) 页面留空并提示，允许用户手动粘贴合法 http(s) 网址后提交', async () => {
    const { env, fetchMock } = createFakeEnv({
      initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
      activeTab: { title: 'Settings', url: 'chrome://settings/extensions' },
      fetchHandler: async () => jsonResponse({ id: 22 }, 201),
    });

    await mountPopup(document, env);

    const titleInput = document.querySelector<HTMLInputElement>('#bookmark-title')!;
    const urlInput = document.querySelector<HTMLInputElement>('#bookmark-url')!;
    expect(titleInput.value).toBe('');
    expect(urlInput.value).toBe('');
    expect(document.body.textContent).toContain('无法自动读取当前页面');

    setInputValue(titleInput, '手动收藏');
    setInputValue(urlInput, 'https://manual.example.com/article');
    submitForm(document.querySelector<HTMLFormElement>('[data-view="add"] form')!);
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      title: '手动收藏',
      url: 'https://manual.example.com/article',
    });
    expect(document.querySelector<HTMLElement>('[data-view="success"]')!.hidden).toBe(false);
  });
});
