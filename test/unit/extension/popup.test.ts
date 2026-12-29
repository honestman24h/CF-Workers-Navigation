import type { Bookmark } from '@shared/api/types';

import type {
  ActiveTabInfo,
  ExtensionConfig,
  ExtensionConfigDraft,
  ExtensionEnvironment,
} from '../../../src/extension/browser';

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatExtensionConnectionBundle } from '@shared/extension-config';

import { CONFIG_DRAFT_TTL_MS, createBrowserEnvironment } from '../../../src/extension/browser';
import { mountPopup } from '../../../src/extension/popup';

const popupHtml = readFileSync(resolve(process.cwd(), 'src/extension/popup.html'), 'utf8');

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeBookmark(overrides: Partial<Bookmark> = {}): Bookmark {
  return {
    id: 10,
    visibility: 'private',
    effectiveVisibility: 'private',
    title: 'Example',
    url: 'https://example.com/',
    description: null,
    iconUrl: null,
    iconProxyUrl: '/api/v1/icons/proxy?url=https%3A%2F%2Fexample.com%2F',
    sortOrder: 0,
    pinned: false,
    pinnedOrder: null,
    categoryId: null,
    categorySlug: null,
    categoryName: null,
    createdAt: '2026-12-21 00:00:00',
    updatedAt: '2026-12-21 00:00:00',
    ...overrides,
  };
}

function createFakeEnv(options?: {
  initialConfig?: ExtensionConfig | null;
  initialDraft?: ExtensionConfigDraft | null;
  activeTab?: ActiveTabInfo | null;
  fetchHandler?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}) {
  let storedConfig: ExtensionConfig | null = options?.initialConfig ?? null;
  let storedDraft: ExtensionConfigDraft | null = options?.initialDraft ?? null;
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
    loadConfigDraft: vi.fn(async () => storedDraft),
    saveConfigDraft: vi.fn(async (draft) => {
      storedDraft = draft;
    }),
    clearConfigDraft: vi.fn(async () => {
      storedDraft = null;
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
    getStoredDraft: () => storedDraft,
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

function isVisible(element: HTMLElement | null): boolean {
  if (!element) return false;
  let current: HTMLElement | null = element;
  while (current) {
    if (current.hidden) return false;
    current = current.parentElement;
  }
  return true;
}

function getFieldByLabel<T extends HTMLInputElement | HTMLTextAreaElement = HTMLInputElement>(
  labelText: string,
): T {
  const label = [...document.querySelectorAll<HTMLLabelElement>('label')].find(
    (el) => el.textContent?.trim() === labelText,
  );
  if (!label?.htmlFor) throw new Error(`Missing label: ${labelText}`);
  return document.getElementById(label.htmlFor) as T;
}

function getRadioByLabel(labelText: string): HTMLInputElement {
  const input = getFieldByLabel<HTMLInputElement>(labelText);
  if (input.type !== 'radio') throw new Error(`Label "${labelText}" does not point to a radio`);
  return input;
}

function getIconPreviewImage(): HTMLImageElement {
  const iconInput = getFieldByLabel('图标地址（可选）');
  const img = iconInput.parentElement?.querySelector<HTMLImageElement>('img');
  if (!img) throw new Error('Missing icon preview image');
  return img;
}

function getButton(name: string): HTMLButtonElement {
  const match = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (btn) => btn.getAttribute('aria-label')?.trim() === name || btn.textContent?.trim() === name,
  );
  if (!match) throw new Error(`Missing button: ${name}`);
  return match;
}

function setFieldValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function pasteIntoField(input: HTMLInputElement, text: string): boolean {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: {
      getData: (type: string) => (type === 'text' || type === 'text/plain' ? text : ''),
    },
  });
  return input.dispatchEvent(event);
}

function submitForm(form: HTMLFormElement) {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

/** 模拟浏览器 scripting.executeScript 对函数源码的序列化独立执行，验证零外部闭包依赖。 */
function runSerializedInjection(func: () => unknown): unknown {
  return (new Function(`return (${func.toString()})();`) as () => unknown)();
}

describe('HonestMan Nav快速添加 Popup', () => {
  beforeEach(() => {
    renderPopupDocument();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).browser;
    delete (globalThis as Record<string, unknown>).chrome;
    document.body.innerHTML = '';
  });

  it('未配置时自动进入配置视图，校验连通性（含拒绝非 JSON 200 HTML 与 credentials: omit + Bearer）通过后才落盘并支持清除配置', async () => {
    let mode: '401' | 'html200' | 'ok' = '401';
    const { env, fetchMock, getStoredConfig } = createFakeEnv({
      initialConfig: null,
      activeTab: { title: 'Example Page', url: 'https://example.org/docs' },
      fetchHandler: async () => {
        if (mode === '401') {
          return jsonResponse(
            { error: { code: 'unauthorized', message: 'Authentication required' } },
            401,
          );
        }
        if (mode === 'html200') {
          return new Response('<!doctype html><html><body>Not Nav</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        return jsonResponse({ ok: true }, 200);
      },
    });

    await mountPopup(document, env);

    const siteInput = getFieldByLabel('导航站地址');
    const tokenInput = getFieldByLabel('扩展令牌');
    const titleInput = getFieldByLabel('标题');
    const urlInput = getFieldByLabel('网址');
    expect(isVisible(siteInput)).toBe(true);
    expect(isVisible(titleInput)).toBe(false);
    expect(document.activeElement).toBe(siteInput);
    expect(fetchMock).not.toHaveBeenCalled();

    setFieldValue(siteInput, 'https://nav.example.com/settings/');
    setFieldValue(tokenInput, 'hmn_bad_token');
    submitForm(siteInput.form!);
    await flushMicrotasks();

    // 401 校验失败不落盘且保留输入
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
    expect(document.body.textContent).toContain('令牌无效');

    // 目标站返回 200 HTML（如误填其他 SPA）也不得静默保存
    mode = 'html200';
    submitForm(siteInput.form!);
    await flushMicrotasks();
    expect(getStoredConfig()).toBeNull();
    expect(document.body.textContent).toContain('不是有效的导航站 API');

    // 修正后校验通过并持久化归一化后的站点地址
    mode = 'ok';
    setFieldValue(tokenInput, 'hmn_valid_token');
    submitForm(siteInput.form!);
    await flushMicrotasks();

    expect(getStoredConfig()).toEqual({
      siteUrl: 'https://nav.example.com',
      token: 'hmn_valid_token',
    });
    expect(isVisible(siteInput)).toBe(false);
    expect(isVisible(titleInput)).toBe(true);
    expect(titleInput.value).toBe('Example Page');
    expect(urlInput.value).toBe('https://example.org/docs');
    expect(document.activeElement).toBe(titleInput);

    // 通过右上角设置按钮返回配置视图并清除本机配置
    getButton('扩展设置').click();
    expect(isVisible(siteInput)).toBe(true);
    getButton('清除配置').click();
    await flushMicrotasks();
    expect(getStoredConfig()).toBeNull();
    expect(siteInput.value).toBe('');
    expect(tokenInput.value).toBe('');
  });

  it('普通 http(s) 页面零预请求打开并自动回填标题、网址、描述与图标，提交至未分类后展示成功提示并在约 1.2 秒后自动关闭', async () => {
    vi.useFakeTimers();
    const { env, fetchMock, closeWindow } = createFakeEnv({
      initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
      activeTab: {
        title: 'Cloudflare Workers',
        url: 'https://workers.cloudflare.com/',
        description: 'Build serverless applications on Cloudflare global network.',
        iconUrl: 'https://workers.cloudflare.com/favicon.svg',
      },
      fetchHandler: async () =>
        jsonResponse(
          makeBookmark({
            title: 'Cloudflare Workers - Docs',
            url: 'https://workers.cloudflare.com/',
            description: 'Build serverless applications on Cloudflare global network.',
            iconUrl: 'https://workers.cloudflare.com/favicon.svg',
          }),
          201,
        ),
    });

    await mountPopup(document, env);

    // 打开弹窗绝不发起预请求且自动聚焦标题输入框支持回车提交
    expect(fetchMock).not.toHaveBeenCalled();
    const titleInput = getFieldByLabel('标题');
    const urlInput = getFieldByLabel('网址');
    const descriptionInput = getFieldByLabel<HTMLTextAreaElement>('描述（可选）');
    const iconInput = getFieldByLabel('图标地址（可选）');
    const iconPreviewImg = getIconPreviewImage();

    expect(getRadioByLabel('站点默认').checked).toBe(true);
    expect(getRadioByLabel('公开').checked).toBe(false);
    expect(getRadioByLabel('私有').checked).toBe(false);
    expect(titleInput.value).toBe('Cloudflare Workers');
    expect(urlInput.value).toBe('https://workers.cloudflare.com/');
    expect(descriptionInput.value).toBe(
      'Build serverless applications on Cloudflare global network.',
    );
    expect(iconInput.value).toBe('https://workers.cloudflare.com/favicon.svg');
    expect(iconPreviewImg.getAttribute('src')).toBe('https://workers.cloudflare.com/favicon.svg');
    expect(iconPreviewImg.getAttribute('referrerpolicy')).toBe('no-referrer');
    // 图片尚未加载完成前保持隐藏，触发 load 后显示
    expect(iconPreviewImg.hidden).toBe(true);
    iconPreviewImg.dispatchEvent(new Event('load'));
    expect(iconPreviewImg.hidden).toBe(false);
    expect(document.activeElement).toBe(titleInput);

    setFieldValue(titleInput, 'Cloudflare Workers - Docs');
    submitForm(titleInput.form!);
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
      description: 'Build serverless applications on Cloudflare global network.',
      iconUrl: 'https://workers.cloudflare.com/favicon.svg',
    });

    const siteLink = [...document.querySelectorAll<HTMLAnchorElement>('a')].find(
      (link) => link.textContent?.trim() === '打开导航站',
    )!;
    expect(isVisible(siteLink)).toBe(true);
    expect(document.body.textContent).toContain('已添加到未分类 · 私有 ✓');
    expect(siteLink.href).toBe('https://nav.example.com/');

    vi.advanceTimersByTime(1100);
    expect(closeWindow).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it('校验超长标题与非法图标地址、防止失败图标被空格输入复显，并允许留空描述与图标沿用默认策略', async () => {
    const longTabTitle = 'A'.repeat(230);
    const { env, fetchMock } = createFakeEnv({
      initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
      activeTab: {
        title: longTabTitle,
        url: 'https://example.com/',
        description: 'Initial desc',
        iconUrl: 'https://example.com/broken.png',
      },
      fetchHandler: async () => jsonResponse(makeBookmark(), 201),
    });

    await mountPopup(document, env);

    const titleInput = getFieldByLabel('标题');
    const descriptionInput = getFieldByLabel<HTMLTextAreaElement>('描述（可选）');
    const iconInput = getFieldByLabel('图标地址（可选）');
    const iconPreviewImg = getIconPreviewImage();

    // 自动回填的超长标题被安全截断至 <= 200 字符
    expect(titleInput.value.length).toBeLessThanOrEqual(200);

    // 图标加载失败后隐藏，首尾再输入空白触发 input 时绝不复显破损图
    iconPreviewImg.dispatchEvent(new Event('error'));
    expect(iconPreviewImg.hidden).toBe(true);
    setFieldValue(iconInput, '  https://example.com/broken.png  ');
    expect(iconPreviewImg.hidden).toBe(true);

    // 手动输入超过 200 字符标题时前端校验拦截
    setFieldValue(titleInput, 'B'.repeat(201));
    submitForm(titleInput.form!);
    await flushMicrotasks();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('标题长度不能超过 200 字符');

    // 输入非 http(s) 图标地址时隐藏预览并拦截提交
    setFieldValue(titleInput, 'Example');
    setFieldValue(iconInput, 'javascript:alert(1)');
    expect(iconPreviewImg.hidden).toBe(true);
    expect(iconPreviewImg.getAttribute('src')).toBeNull();
    submitForm(iconInput.form!);
    await flushMicrotasks();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('合法的 http(s) 图标地址');

    // 清空描述与图标后提交，载荷省略这两个字段以沿用后端默认策略
    setFieldValue(descriptionInput, '   ');
    setFieldValue(iconInput, '');
    submitForm(iconInput.form!);
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      title: 'Example',
      url: 'https://example.com/',
    });
  });

  it('成功提示期间移动光标或交互取消自动关闭，按 Esc 立即关闭弹窗', async () => {
    vi.useFakeTimers();
    const { env, closeWindow } = createFakeEnv({
      initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
      activeTab: { title: '', url: 'https://docs.example.com/guide' },
      fetchHandler: async () =>
        jsonResponse(
          makeBookmark({
            id: 11,
            title: 'docs.example.com',
            url: 'https://docs.example.com/guide',
          }),
          201,
        ),
    });

    await mountPopup(document, env);

    const titleInput = getFieldByLabel('标题');
    // 网页标题为空时回退至主机名
    expect(titleInput.value).toBe('docs.example.com');

    submitForm(titleInput.form!);
    await flushMicrotasks();

    // 即使鼠标点击提交时指针已在弹窗内，移动指针即可取消自动关闭
    document.body.dispatchEvent(new Event('pointermove', { bubbles: true }));
    vi.advanceTimersByTime(3000);
    expect(closeWindow).not.toHaveBeenCalled();

    // Esc 立即关闭
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(closeWindow).toHaveBeenCalledTimes(1);
  });

  it('正确处理 409 重复提示、401 令牌失效引导重配、网络异常与请求超时保留输入', async () => {
    vi.useFakeTimers();
    let mode: '409' | '401' | 'network' | 'timeout' = '409';
    const { env } = createFakeEnv({
      initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
      activeTab: { title: 'My Site', url: 'https://dup.example.com' },
      fetchHandler: async (_input, init) => {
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
        if (mode === 'timeout') {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted', 'AbortError'));
            });
          });
        }
        throw new TypeError('Failed to fetch');
      },
    });

    await mountPopup(document, env);
    const titleInput = getFieldByLabel('标题');
    const urlInput = getFieldByLabel('网址');
    const addForm = titleInput.form!;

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

    // 请求超时后自动中止并保留输入
    mode = 'timeout';
    submitForm(addForm);
    vi.advanceTimersByTime(10_100);
    await flushMicrotasks();
    expect(document.body.textContent).toContain('超时');
    expect(getButton('添加到未分类').disabled).toBe(false);
    expect(titleInput.value).toBe('My Site');
    expect(urlInput.value).toBe('https://dup.example.com');

    // 401 令牌失效并提供直达配置视图按钮
    mode = '401';
    submitForm(addForm);
    await flushMicrotasks();
    expect(document.body.textContent).toContain('扩展令牌已失效');
    const reconfigBtn = getButton('前往重新配置');
    expect(isVisible(reconfigBtn)).toBe(true);
    reconfigBtn.click();
    expect(isVisible(getFieldByLabel('导航站地址'))).toBe(true);
  });

  it('非 http(s) 页面留空并聚焦网址输入框，允许用户手动粘贴合法 http(s) 网址后提交', async () => {
    const { env, fetchMock } = createFakeEnv({
      initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
      activeTab: { title: 'Settings', url: 'chrome://settings/extensions' },
      fetchHandler: async () =>
        jsonResponse(
          makeBookmark({
            id: 22,
            title: '手动收藏',
            url: 'https://manual.example.com/article',
          }),
          201,
        ),
    });

    await mountPopup(document, env);

    const titleInput = getFieldByLabel('标题');
    const urlInput = getFieldByLabel('网址');
    expect(titleInput.value).toBe('');
    expect(urlInput.value).toBe('');
    expect(document.activeElement).toBe(urlInput);
    expect(document.body.textContent).toContain('无法自动读取当前页面');

    setFieldValue(titleInput, '手动收藏');
    setFieldValue(urlInput, 'https://manual.example.com/article');
    submitForm(titleInput.form!);
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      title: '手动收藏',
      url: 'https://manual.example.com/article',
    });
    const siteLink = [...document.querySelectorAll<HTMLAnchorElement>('a')].find(
      (link) => link.textContent?.trim() === '打开导航站',
    )!;
    expect(isVisible(siteLink)).toBe(true);
  });

  it('浏览器适配层通过公共接缝兼容 Firefox Promise-only 与 Chromium 回调式 API，并端到端序列化提取 DOM 元数据与超时降级', async () => {
    vi.useFakeTimers();

    // 在当前测试文档 <head> 构造真实网页元信息，由边界桩序列化执行传入的 injection.func
    const base = document.createElement('base');
    base.href = 'https://docs.example.com/guide/start.html';

    const ogTitle = document.createElement('meta');
    ogTitle.setAttribute('property', 'og:title');
    ogTitle.setAttribute('content', 'Example Docs Guide');

    const metaDesc = document.createElement('meta');
    metaDesc.setAttribute('name', 'description');
    metaDesc.setAttribute('content', 'Fallback meta description');

    const ogDesc = document.createElement('meta');
    ogDesc.setAttribute('property', 'og:description');
    ogDesc.setAttribute('content', '  Open Graph\t描述信息\n多行内容  ');

    const maskIcon = document.createElement('link');
    maskIcon.setAttribute('rel', 'mask-icon');
    maskIcon.setAttribute('href', '/safari-pinned-tab.svg');

    const dataIcon = document.createElement('link');
    dataIcon.setAttribute('rel', 'icon');
    dataIcon.setAttribute('href', 'data:image/svg+xml,<svg/>');

    const appleIcon = document.createElement('link');
    appleIcon.setAttribute('rel', 'apple-touch-icon');
    appleIcon.setAttribute('href', '/apple-touch.png');

    const stdIcon = document.createElement('link');
    stdIcon.setAttribute('rel', 'shortcut icon');
    stdIcon.setAttribute('href', '../assets/favicon.svg');

    document.head.append(base, ogTitle, metaDesc, ogDesc, maskIcon, dataIcon, appleIcon, stdIcon);

    try {
      // 1. Firefox: browser.* 仅接受单参数并返回 Promise，且需传递 injectImmediately: true
      const firefoxStore: Record<string, unknown> = {};
      (globalThis as Record<string, unknown>).browser = {
        tabs: {
          query(...args: unknown[]) {
            if (args.length !== 1) throw new TypeError('Incorrect argument types for tabs.query');
            return Promise.resolve([
              {
                id: 7,
                title: 'https://docs.example.com/guide/start.html',
                url: 'https://docs.example.com/guide/start.html',
                favIconUrl: 'https://docs.example.com/fallback.ico',
              },
            ]);
          },
        },
        scripting: {
          executeScript(...args: unknown[]) {
            if (args.length !== 1) {
              throw new TypeError('Incorrect argument types for scripting.executeScript');
            }
            const injection = args[0] as {
              target: { tabId: number };
              func: () => unknown;
              injectImmediately?: boolean;
            };
            expect(injection.target).toEqual({ tabId: 7 });
            expect(injection.injectImmediately).toBe(true);
            return Promise.resolve([{ result: runSerializedInjection(injection.func) }]);
          },
        },
        storage: {
          local: {
            get(...args: unknown[]) {
              if (args.length !== 1)
                throw new TypeError('Incorrect argument types for storage.get');
              const key = String(args[0]);
              return Promise.resolve({ [key]: firefoxStore[key] });
            },
            set(...args: unknown[]) {
              if (args.length !== 1)
                throw new TypeError('Incorrect argument types for storage.set');
              Object.assign(firefoxStore, args[0] as Record<string, unknown>);
              return Promise.resolve();
            },
            remove(...args: unknown[]) {
              if (args.length !== 1)
                throw new TypeError('Incorrect argument types for storage.remove');
              delete firefoxStore[String(args[0])];
              return Promise.resolve();
            },
          },
        },
      };

      const ffEnv = createBrowserEnvironment();
      expect(await ffEnv.getActiveTab()).toEqual({
        title: 'Example Docs Guide',
        url: 'https://docs.example.com/guide/start.html',
        description: 'Open Graph 描述信息 多行内容',
        iconUrl: 'https://docs.example.com/assets/favicon.svg',
      });
      expect(await ffEnv.loadConfig()).toBeNull();
      await ffEnv.saveConfig({ siteUrl: 'https://nav.example.com', token: 'hmn_ff_token' });
      expect(await ffEnv.loadConfig()).toEqual({
        siteUrl: 'https://nav.example.com',
        token: 'hmn_ff_token',
      });
      await ffEnv.clearConfig();
      expect(await ffEnv.loadConfig()).toBeNull();

      // 移除页面图标与元标题，验证 Chromium 下 DOM 无图标时回退 favIconUrl、抛错降级与超时降级
      ogTitle.remove();
      appleIcon.remove();
      stdIcon.remove();
      document.title = '';

      delete (globalThis as Record<string, unknown>).browser;
      const chromeStore: Record<string, unknown> = {};
      let scriptingMode: 'run' | 'throw' | 'hang' = 'run';
      (globalThis as Record<string, unknown>).chrome = {
        runtime: {},
        tabs: {
          query(_query: unknown, cb: (tabs: unknown[]) => void) {
            cb([
              {
                id: 9,
                title: 'C'.repeat(230),
                url: 'https://www.chromium.org/',
                favIconUrl: 'https://www.chromium.org/favicon.ico',
              },
            ]);
          },
        },
        scripting: {
          executeScript(
            injection: {
              target: { tabId: number };
              func: () => unknown;
              injectImmediately?: boolean;
            },
            cb: (results: Array<{ result?: unknown }>) => void,
          ) {
            expect(injection.injectImmediately).toBe(true);
            if (scriptingMode === 'throw') {
              throw new Error('Cannot access contents of url');
            }
            if (scriptingMode === 'hang') {
              return;
            }
            cb([{ result: runSerializedInjection(injection.func) }]);
          },
        },
        storage: {
          local: {
            get(key: string, cb: (items: Record<string, unknown>) => void) {
              cb({ [key]: chromeStore[key] });
            },
            set(items: Record<string, unknown>, cb: () => void) {
              Object.assign(chromeStore, items);
              cb();
            },
            remove(key: string, cb: () => void) {
              delete chromeStore[key];
              cb();
            },
          },
        },
      };

      const crEnv = createBrowserEnvironment();
      // DOM 无图标时回退至合法 tab.favIconUrl，且超长 tab.title 被截断至 200 字符
      const crTab = await crEnv.getActiveTab();
      expect(crTab?.url).toBe('https://www.chromium.org/');
      expect(crTab?.description).toBe('Open Graph 描述信息 多行内容');
      expect(crTab?.iconUrl).toBe('https://www.chromium.org/favicon.ico');
      expect(crTab?.title?.length).toBe(200);
      expect(crTab?.title?.endsWith('...')).toBe(true);

      // 受限页注入抛错时静默降级
      scriptingMode = 'throw';
      const fallbackOnThrow = await crEnv.getActiveTab();
      expect(fallbackOnThrow?.description).toBeUndefined();
      expect(fallbackOnThrow?.iconUrl).toBe('https://www.chromium.org/favicon.ico');

      // 页面阻塞导致 executeScript 永不回调时，短超时自动降级不卡死弹窗
      scriptingMode = 'hang';
      const pendingTab = crEnv.getActiveTab();
      await vi.advanceTimersByTimeAsync(700);
      const fallbackOnTimeout = await pendingTab;
      expect(fallbackOnTimeout?.url).toBe('https://www.chromium.org/');
      expect(fallbackOnTimeout?.description).toBeUndefined();
      expect(fallbackOnTimeout?.iconUrl).toBe('https://www.chromium.org/favicon.ico');

      await crEnv.saveConfig({ siteUrl: 'https://nav.example.com', token: 'hmn_cr_token' });
      expect(await crEnv.loadConfig()).toEqual({
        siteUrl: 'https://nav.example.com',
        token: 'hmn_cr_token',
      });
      await crEnv.clearConfig();
      expect(await crEnv.loadConfig()).toBeNull();
    } finally {
      base.remove();
      ogTitle.remove();
      metaDesc.remove();
      ogDesc.remove();
      maskIcon.remove();
      dataIcon.remove();
      appleIcon.remove();
      stdIcon.remove();
    }
  });

  it('在任意配置输入框粘贴连接配置可自动拆分填入并聚焦保存，校验通过后落盘并清空草稿', async () => {
    const { env, fetchMock, getStoredConfig, getStoredDraft } = createFakeEnv({
      initialConfig: null,
      activeTab: { title: 'Docs', url: 'https://docs.example.com' },
      fetchHandler: async () => jsonResponse({ ok: true }, 200),
    });

    await mountPopup(document, env);

    const siteInput = getFieldByLabel('导航站地址');
    const tokenInput = getFieldByLabel('扩展令牌');
    const submitBtn = getButton('保存并验证');
    const bundle = formatExtensionConnectionBundle({
      siteUrl: 'https://nav.example.com/settings',
      token: 'hmn_one_click_token',
    })!;

    // 粘贴到令牌框同样可自动拆分填入两个输入框并阻止默认粘贴
    const notPrevented = pasteIntoField(tokenInput, bundle);
    expect(notPrevented).toBe(false);
    expect(siteInput.value).toBe('https://nav.example.com');
    expect(tokenInput.value).toBe('hmn_one_click_token');
    expect(document.activeElement).toBe(submitBtn);
    expect(document.body.textContent).toContain('已自动识别导航站地址与扩展令牌');
    await flushMicrotasks();
    expect(getStoredDraft()).toEqual({
      siteUrl: 'https://nav.example.com',
      token: 'hmn_one_click_token',
    });

    // 兼容两行文本粘贴到导航站地址框
    const multilineNotPrevented = pasteIntoField(
      siteInput,
      'https://alt.example.com/settings\nhmn_multiline_token',
    );
    expect(multilineNotPrevented).toBe(false);
    expect(siteInput.value).toBe('https://alt.example.com');
    expect(tokenInput.value).toBe('hmn_multiline_token');

    submitForm(siteInput.form!);
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledWith(
      'https://alt.example.com/api/v1/auth/me',
      expect.objectContaining({ method: 'GET', credentials: 'omit' }),
    );
    expect(getStoredConfig()).toEqual({
      siteUrl: 'https://alt.example.com',
      token: 'hmn_multiline_token',
    });
    expect(getStoredDraft()).toBeNull();
    expect(isVisible(getFieldByLabel('标题'))).toBe(true);
  });

  it('未登录时离开弹窗重开可恢复会话草稿并自动聚焦空白项，手动清空或验证通过后清除草稿', async () => {
    const { env, getStoredConfig, getStoredDraft } = createFakeEnv({
      initialConfig: null,
      activeTab: { title: 'Guide', url: 'https://guide.example.com' },
      fetchHandler: async () => jsonResponse({ ok: true }, 200),
    });

    // 第一次打开弹窗：只填写导航站地址后模拟弹窗失焦关闭
    const unmountFirst = await mountPopup(document, env);
    setFieldValue(getFieldByLabel('导航站地址'), 'https://nav.example.com');
    await flushMicrotasks();
    expect(getStoredDraft()).toEqual({
      siteUrl: 'https://nav.example.com',
      token: '',
    });
    unmountFirst();

    // 重新渲染并挂载弹窗：自动恢复地址并聚焦至扩展令牌输入框
    renderPopupDocument();
    const unmountSecond = await mountPopup(document, env);
    const reopenedSiteInput = getFieldByLabel('导航站地址');
    const reopenedTokenInput = getFieldByLabel('扩展令牌');
    expect(reopenedSiteInput.value).toBe('https://nav.example.com');
    expect(reopenedTokenInput.value).toBe('');
    expect(document.activeElement).toBe(reopenedTokenInput);
    expect(document.body.textContent).toContain('已恢复上次未保存的输入');

    // 只填令牌、清空地址后重开：自动恢复令牌并聚焦至导航站地址输入框
    setFieldValue(reopenedSiteInput, '');
    setFieldValue(reopenedTokenInput, 'hmn_only_token_draft');
    await flushMicrotasks();
    unmountSecond();

    renderPopupDocument();
    const unmountThird = await mountPopup(document, env);
    expect(getFieldByLabel('导航站地址').value).toBe('');
    expect(getFieldByLabel('扩展令牌').value).toBe('hmn_only_token_draft');
    expect(document.activeElement).toBe(getFieldByLabel('导航站地址'));

    // 手动清空两项输入会立即清除草稿
    setFieldValue(getFieldByLabel('扩展令牌'), '');
    await flushMicrotasks();
    expect(getStoredDraft()).toBeNull();

    // 填入完整配置并提交通过后草稿保持清空
    setFieldValue(getFieldByLabel('导航站地址'), 'https://nav.example.com');
    setFieldValue(getFieldByLabel('扩展令牌'), 'hmn_complete_token');
    submitForm(getFieldByLabel('导航站地址').form!);
    await flushMicrotasks();
    expect(getStoredConfig()).toEqual({
      siteUrl: 'https://nav.example.com',
      token: 'hmn_complete_token',
    });
    expect(getStoredDraft()).toBeNull();
    unmountThird();
  });

  it('浏览器适配层在 Firefox/Chromium 下将草稿仅保存在 storage.session 并在超时后自动清理', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T12:00:00.000Z'));

    // 1. Firefox: browser.storage.session 严格 Promise-only，且草稿绝不写入 storage.local
    const ffLocal: Record<string, unknown> = {};
    const ffSession: Record<string, unknown> = {};
    (globalThis as Record<string, unknown>).browser = {
      storage: {
        local: {
          get(key: string) {
            return Promise.resolve({ [key]: ffLocal[key] });
          },
          set(items: Record<string, unknown>) {
            Object.assign(ffLocal, items);
            return Promise.resolve();
          },
          remove(key: string) {
            delete ffLocal[key];
            return Promise.resolve();
          },
        },
        session: {
          get(...args: unknown[]) {
            if (args.length !== 1) throw new TypeError('Expected single arg');
            const key = String(args[0]);
            return Promise.resolve({ [key]: ffSession[key] });
          },
          set(...args: unknown[]) {
            if (args.length !== 1) throw new TypeError('Expected single arg');
            Object.assign(ffSession, args[0] as Record<string, unknown>);
            return Promise.resolve();
          },
          remove(...args: unknown[]) {
            if (args.length !== 1) throw new TypeError('Expected single arg');
            delete ffSession[String(args[0])];
            return Promise.resolve();
          },
        },
      },
    };

    const ffEnv = createBrowserEnvironment();
    await ffEnv.saveConfigDraft({ siteUrl: 'https://nav.example.com', token: 'hmn_ff_draft' });
    expect(Object.keys(ffLocal)).toHaveLength(0);
    expect(await ffEnv.loadConfigDraft()).toEqual({
      siteUrl: 'https://nav.example.com',
      token: 'hmn_ff_draft',
    });

    // 超过草稿有效期后自动返回 null 并移除会话存储键
    vi.advanceTimersByTime(CONFIG_DRAFT_TTL_MS + 1);
    expect(await ffEnv.loadConfigDraft()).toBeNull();
    expect(Object.keys(ffSession)).toHaveLength(0);

    // 2. Chromium: chrome.storage.session 回调式 API
    delete (globalThis as Record<string, unknown>).browser;
    const crLocal: Record<string, unknown> = {};
    const crSession: Record<string, unknown> = {};
    (globalThis as Record<string, unknown>).chrome = {
      runtime: {},
      storage: {
        local: {
          get(key: string, cb: (items: Record<string, unknown>) => void) {
            cb({ [key]: crLocal[key] });
          },
          set(items: Record<string, unknown>, cb: () => void) {
            Object.assign(crLocal, items);
            cb();
          },
          remove(key: string, cb: () => void) {
            delete crLocal[key];
            cb();
          },
        },
        session: {
          get(key: string, cb: (items: Record<string, unknown>) => void) {
            cb({ [key]: crSession[key] });
          },
          set(items: Record<string, unknown>, cb: () => void) {
            Object.assign(crSession, items);
            cb();
          },
          remove(key: string, cb: () => void) {
            delete crSession[key];
            cb();
          },
        },
      },
    };

    const crEnv = createBrowserEnvironment();
    await crEnv.saveConfigDraft({ siteUrl: 'https://nav.example.com', token: '' });
    expect(Object.keys(crLocal)).toHaveLength(0);
    expect(await crEnv.loadConfigDraft()).toEqual({
      siteUrl: 'https://nav.example.com',
      token: '',
    });
    await crEnv.clearConfigDraft();
    expect(await crEnv.loadConfigDraft()).toBeNull();

    // 3. 若运行环境无 storage.session，应静默降级且绝不写入 storage.local
    (globalThis as Record<string, unknown>).chrome = {
      runtime: {},
      storage: {
        local: {
          get(key: string, cb: (items: Record<string, unknown>) => void) {
            cb({ [key]: crLocal[key] });
          },
          set(items: Record<string, unknown>, cb: () => void) {
            Object.assign(crLocal, items);
            cb();
          },
          remove(key: string, cb: () => void) {
            delete crLocal[key];
            cb();
          },
        },
      },
    };
    const noSessionEnv = createBrowserEnvironment();
    await noSessionEnv.saveConfigDraft({ siteUrl: 'https://nav.example.com', token: 'hmn_secret' });
    expect(Object.keys(crLocal)).toHaveLength(0);
    expect(await noSessionEnv.loadConfigDraft()).toBeNull();
  });

  it('支持三态访问权限提交（站点默认省略字段、公开/私有显式提交）、按服务端有效可见性回显且重开弹窗重置为站点默认', async () => {
    const serverResponses: Array<Record<string, unknown>> = [
      makeBookmark({ visibility: 'public', effectiveVisibility: 'public' }),
      makeBookmark({ visibility: 'private', effectiveVisibility: 'private' }),
      makeBookmark({ visibility: 'public', effectiveVisibility: 'public' }),
      // 极端防御场景：服务端未返回可见性字段时回退基础成功提示
      { ...makeBookmark(), visibility: undefined, effectiveVisibility: undefined },
    ];
    let responseIndex = 0;
    const savedBodies: Array<Record<string, unknown>> = [];

    const createEnv = () =>
      createFakeEnv({
        initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
        activeTab: { title: 'Docs', url: 'https://docs.example.com/' },
        fetchHandler: async (_input, init) => {
          savedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return jsonResponse(serverResponses[responseIndex++], 201);
        },
      });

    // 1. 选择「公开」显式提交
    const first = createEnv();
    const unmountFirst = await mountPopup(document, first.env);
    const fieldset = getRadioByLabel('站点默认').closest('fieldset');
    expect(fieldset?.querySelector('legend')?.textContent?.trim()).toBe('访问权限');
    expect(getRadioByLabel('站点默认').name).toBe('visibility');
    expect(getRadioByLabel('公开').name).toBe('visibility');
    expect(getRadioByLabel('私有').name).toBe('visibility');

    getRadioByLabel('公开').click();
    expect(getRadioByLabel('公开').checked).toBe(true);
    submitForm(getFieldByLabel('标题').form!);
    await flushMicrotasks();

    expect(savedBodies[0]).toEqual({
      title: 'Docs',
      url: 'https://docs.example.com/',
      visibility: 'public',
    });
    expect(document.body.textContent).toContain('已添加到未分类 · 公开 ✓');
    expect(first.env.saveConfig).not.toHaveBeenCalled();
    unmountFirst();

    // 2. 重开弹窗自动重置回「站点默认」，不跨次记忆，再切换「私有」提交
    renderPopupDocument();
    const second = createEnv();
    const unmountSecond = await mountPopup(document, second.env);
    expect(getRadioByLabel('站点默认').checked).toBe(true);
    expect(getRadioByLabel('公开').checked).toBe(false);

    getRadioByLabel('私有').click();
    submitForm(getFieldByLabel('标题').form!);
    await flushMicrotasks();

    expect(savedBodies[1]).toEqual({
      title: 'Docs',
      url: 'https://docs.example.com/',
      visibility: 'private',
    });
    expect(document.body.textContent).toContain('已添加到未分类 · 私有 ✓');
    unmountSecond();

    // 3. 保持「站点默认」提交时省略 visibility，但成功页按服务端返回公开状态准确回显
    renderPopupDocument();
    const third = createEnv();
    const unmountThird = await mountPopup(document, third.env);
    expect(getRadioByLabel('站点默认').checked).toBe(true);
    submitForm(getFieldByLabel('标题').form!);
    await flushMicrotasks();

    expect(savedBodies[2]).toEqual({
      title: 'Docs',
      url: 'https://docs.example.com/',
    });
    expect(savedBodies[2]).not.toHaveProperty('visibility');
    expect(document.body.textContent).toContain('已添加到未分类 · 公开 ✓');
    unmountThird();

    // 4. 服务端响应缺失可见性字段时安全回退基础成功提示
    renderPopupDocument();
    const fourth = createEnv();
    const unmountFourth = await mountPopup(document, fourth.env);
    submitForm(getFieldByLabel('标题').form!);
    await flushMicrotasks();
    expect(document.body.textContent).toContain('已添加到未分类 ✓');
    unmountFourth();
  });

  it('往返扩展设置与提交失败时保留已选访问权限，清除配置后重置为站点默认', async () => {
    let mode: '409' | 'network' | 'auth' = '409';
    const { env } = createFakeEnv({
      initialConfig: { siteUrl: 'https://nav.example.com', token: 'hmn_live_token' },
      activeTab: { title: 'Internal Wiki', url: 'https://wiki.example.com/' },
      fetchHandler: async (input) => {
        if (String(input).endsWith('/auth/me')) {
          return jsonResponse({ ok: true }, 200);
        }
        if (mode === '409') {
          return jsonResponse(
            { error: { code: 'conflict', message: '未分类中已存在相同网址' } },
            409,
          );
        }
        if (mode === 'network') {
          throw new TypeError('Failed to fetch');
        }
        return jsonResponse({ ok: true }, 200);
      },
    });

    await mountPopup(document, env);

    getRadioByLabel('私有').click();
    expect(getRadioByLabel('私有').checked).toBe(true);

    // 切去扩展设置再返回，保留已选访问权限
    getButton('扩展设置').click();
    getButton('返回添加视图').click();
    await flushMicrotasks();
    expect(getRadioByLabel('私有').checked).toBe(true);

    // 409 冲突与网络异常后仍保留已选访问权限
    const addForm = getFieldByLabel('标题').form!;
    submitForm(addForm);
    await flushMicrotasks();
    expect(document.body.textContent).toContain('未分类中已存在相同网址');
    expect(getRadioByLabel('私有').checked).toBe(true);

    mode = 'network';
    submitForm(addForm);
    await flushMicrotasks();
    expect(document.body.textContent).toContain('网络异常');
    expect(getRadioByLabel('私有').checked).toBe(true);

    // 清除配置后重置回「站点默认」，重新配对后进入添加视图仍为「站点默认」
    getButton('扩展设置').click();
    getButton('清除配置').click();
    await flushMicrotasks();
    expect(getRadioByLabel('站点默认').checked).toBe(true);
    expect(getRadioByLabel('私有').checked).toBe(false);

    mode = 'auth';
    setFieldValue(getFieldByLabel('导航站地址'), 'https://nav.example.com');
    setFieldValue(getFieldByLabel('扩展令牌'), 'hmn_new_token');
    submitForm(getFieldByLabel('导航站地址').form!);
    await flushMicrotasks();
    expect(isVisible(getFieldByLabel('标题'))).toBe(true);
    expect(getRadioByLabel('站点默认').checked).toBe(true);
  });
});
