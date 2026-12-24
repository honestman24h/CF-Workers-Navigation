import type { PageDomMetadata } from './page-metadata';

import { isHttpUrl, normalizeSiteOrigin } from '@shared/url';

import { extractPageMetadataFromDom } from './page-metadata';

export interface ActiveTabInfo {
  title?: string;
  url?: string;
  description?: string;
  iconUrl?: string;
}

export interface ExtensionConfig {
  siteUrl: string;
  token: string;
}

export interface ExtensionConfigDraft {
  siteUrl: string;
  token: string;
}

export interface ExtensionEnvironment {
  getActiveTab(): Promise<ActiveTabInfo | null>;
  loadConfig(): Promise<ExtensionConfig | null>;
  saveConfig(config: ExtensionConfig): Promise<void>;
  clearConfig(): Promise<void>;
  loadConfigDraft(): Promise<ExtensionConfigDraft | null>;
  saveConfigDraft(draft: ExtensionConfigDraft): Promise<void>;
  clearConfigDraft(): Promise<void>;
  fetch: typeof globalThis.fetch;
  closeWindow(): void;
  setTimeout: typeof globalThis.setTimeout;
  clearTimeout: typeof globalThis.clearTimeout;
}

const STORAGE_KEY = 'hmn_quick_add_config';
const STORAGE_DRAFT_KEY = 'hmn_quick_add_config_draft';
export const CONFIG_DRAFT_TTL_MS = 10 * 60 * 1000;
const MAX_DRAFT_SITE_URL_LENGTH = 2048;
const MAX_DRAFT_TOKEN_LENGTH = 512;
const DOM_EXTRACT_TIMEOUT_MS = 600;
const MAX_TITLE_LENGTH = 200;

interface BrowserStorageArea {
  get(keys: string): Promise<Record<string, unknown>> | void;
  get(keys: string, callback: (items: Record<string, unknown>) => void): void;
  set(items: Record<string, unknown>): Promise<void> | void;
  set(items: Record<string, unknown>, callback: () => void): void;
  remove(keys: string): Promise<void> | void;
  remove(keys: string, callback: () => void): void;
}

interface BrowserTabRecord {
  id?: number;
  title?: string;
  url?: string;
  favIconUrl?: string;
}

interface BrowserTabsApi {
  query(queryInfo: { active: boolean; currentWindow: boolean }): Promise<BrowserTabRecord[]> | void;
  query(
    queryInfo: { active: boolean; currentWindow: boolean },
    callback: (tabs: BrowserTabRecord[]) => void,
  ): void;
}

interface ScriptingInjection<T> {
  target: { tabId: number };
  func: () => T;
  injectImmediately?: boolean;
}

interface ScriptingInjectionResult<T> {
  result?: T;
}

interface BrowserScriptingApi {
  executeScript<T>(
    injection: ScriptingInjection<T>,
  ): Promise<Array<ScriptingInjectionResult<T>>> | void;
  executeScript<T>(
    injection: ScriptingInjection<T>,
    callback: (results: Array<ScriptingInjectionResult<T>>) => void,
  ): void;
}

interface WebExtensionGlobal {
  runtime?: { lastError?: { message?: string } };
  storage?: {
    local?: BrowserStorageArea;
    session?: BrowserStorageArea;
  };
  tabs?: BrowserTabsApi;
  scripting?: BrowserScriptingApi;
}

interface ExtensionRuntime {
  api: WebExtensionGlobal;
  promiseOnly: boolean;
}

function getExtensionRuntime(): ExtensionRuntime | null {
  const scope = globalThis as typeof globalThis & {
    browser?: WebExtensionGlobal;
    chrome?: WebExtensionGlobal;
  };
  // Firefox 的 browser.* 为严格 Promise-only API，不可传入额外回调参数
  if (scope.browser) return { api: scope.browser, promiseOnly: true };
  if (scope.chrome) return { api: scope.chrome, promiseOnly: false };
  return null;
}

function callChromeCompat<T>(
  api: WebExtensionGlobal,
  invoke: (callback: (result: T) => void) => Promise<T> | void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (err: unknown, value?: T) => {
      if (settled) return;
      settled = true;
      if (err) {
        reject(err);
      } else {
        resolve(value as T);
      }
    };
    try {
      const maybePromise = invoke((result) => {
        const runtimeError = api.runtime?.lastError;
        if (runtimeError) {
          finish(new Error(runtimeError.message ?? 'Browser API error'));
        } else {
          finish(null, result);
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<T>).then === 'function') {
        (maybePromise as Promise<T>).then(
          (result) => finish(null, result),
          (error) => finish(error),
        );
      }
    } catch (error) {
      finish(error);
    }
  });
}

function invokeExtensionApi<T>(
  runtime: ExtensionRuntime,
  invokePromise: () => Promise<T> | void,
  invokeCallback: (callback: (result: T) => void) => Promise<T> | void,
): Promise<T> {
  if (runtime.promiseOnly) {
    return Promise.resolve(invokePromise() as Promise<T>);
  }
  return callChromeCompat<T>(runtime.api, invokeCallback);
}

function parseStoredConfig(raw: unknown): ExtensionConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.siteUrl !== 'string' || typeof record.token !== 'string') return null;
  const siteUrl = normalizeSiteOrigin(record.siteUrl);
  const token = record.token.trim();
  if (!siteUrl || !token) return null;
  return { siteUrl, token };
}

function parseStoredConfigDraft(
  raw: unknown,
  now: number,
): { draft: ExtensionConfigDraft | null; stale: boolean } {
  if (raw === undefined || raw === null) return { draft: null, stale: false };
  if (typeof raw !== 'object') return { draft: null, stale: true };
  const record = raw as Record<string, unknown>;
  if (
    typeof record.siteUrl !== 'string' ||
    typeof record.token !== 'string' ||
    typeof record.updatedAt !== 'number' ||
    !Number.isFinite(record.updatedAt)
  ) {
    return { draft: null, stale: true };
  }
  if (
    now - record.updatedAt > CONFIG_DRAFT_TTL_MS ||
    record.updatedAt - now > CONFIG_DRAFT_TTL_MS
  ) {
    return { draft: null, stale: true };
  }
  if (
    record.siteUrl.length > MAX_DRAFT_SITE_URL_LENGTH ||
    record.token.length > MAX_DRAFT_TOKEN_LENGTH
  ) {
    return { draft: null, stale: true };
  }
  if (!record.siteUrl.trim() && !record.token.trim()) {
    return { draft: null, stale: true };
  }
  return {
    draft: { siteUrl: record.siteUrl, token: record.token },
    stale: false,
  };
}

function pickHttpIconUrl(...candidates: Array<string | undefined>): string | undefined {
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed && isHttpUrl(trimmed)) return trimmed;
  }
  return undefined;
}

function cleanTabTitle(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? ' ' : raw[i];
  }
  const normalized = out.replace(/\s+/g, ' ').trim();
  if (!normalized) return undefined;
  if (normalized.length <= MAX_TITLE_LENGTH) return normalized;
  return `${normalized.slice(0, MAX_TITLE_LENGTH - 3).trimEnd()}...`;
}

async function readActiveTabDomMetadata(
  runtime: ExtensionRuntime,
  tabId: number,
): Promise<PageDomMetadata | null> {
  const scriptingApi = runtime.api.scripting;
  if (!scriptingApi) return null;
  const injection: ScriptingInjection<PageDomMetadata> = {
    target: { tabId },
    func: extractPageMetadataFromDom,
    injectImmediately: true,
  };

  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  try {
    const execPromise = invokeExtensionApi<Array<ScriptingInjectionResult<PageDomMetadata>>>(
      runtime,
      () => scriptingApi.executeScript(injection),
      (cb) => scriptingApi.executeScript(injection, cb),
    ).catch(() => null);

    const timeoutPromise = new Promise<null>((resolve) => {
      timer = globalThis.setTimeout(() => resolve(null), DOM_EXTRACT_TIMEOUT_MS);
    });

    const results = await Promise.race([execPromise, timeoutPromise]);
    const result = results?.[0]?.result;
    if (!result || typeof result !== 'object') return null;
    return {
      title: typeof result.title === 'string' ? result.title.trim() : '',
      description: typeof result.description === 'string' ? result.description.trim() : '',
      iconUrl: typeof result.iconUrl === 'string' ? result.iconUrl.trim() : '',
    };
  } catch {
    // 浏览器商店页、扩展受保护页或阻塞页无法注入脚本时静默降级至 tabs.Tab 基础信息
    return null;
  } finally {
    if (timer !== undefined) {
      globalThis.clearTimeout(timer);
    }
  }
}

export function createBrowserEnvironment(): ExtensionEnvironment {
  const runtime = getExtensionRuntime();

  return {
    async getActiveTab() {
      const tabsApi = runtime?.api.tabs;
      if (!runtime || !tabsApi) return null;
      const queryInfo = { active: true, currentWindow: true };
      const tabs = await invokeExtensionApi<BrowserTabRecord[]>(
        runtime,
        () => tabsApi.query(queryInfo),
        (cb) => tabsApi.query(queryInfo, cb),
      );
      const tab = tabs?.[0];
      if (!tab) return null;

      const rawUrl = tab.url?.trim() ?? '';
      const domMeta =
        rawUrl && isHttpUrl(rawUrl) && typeof tab.id === 'number'
          ? await readActiveTabDomMetadata(runtime, tab.id)
          : null;

      const iconUrl = pickHttpIconUrl(domMeta?.iconUrl, tab.favIconUrl);
      const description = domMeta?.description || undefined;
      // 优先采用页面元信息提取的标题（og:title > twitter:title > document.title），否则回退至清洗截断后的 tab.title
      const title = cleanTabTitle(domMeta?.title) || cleanTabTitle(tab.title);

      return {
        ...(title !== undefined ? { title } : {}),
        ...(tab.url !== undefined ? { url: tab.url } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(iconUrl !== undefined ? { iconUrl } : {}),
      };
    },

    async loadConfig() {
      const local = runtime?.api.storage?.local;
      if (!runtime || !local) return null;
      const items = await invokeExtensionApi<Record<string, unknown>>(
        runtime,
        () => local.get(STORAGE_KEY),
        (cb) => local.get(STORAGE_KEY, cb),
      );
      return parseStoredConfig(items?.[STORAGE_KEY]);
    },

    async saveConfig(config) {
      const local = runtime?.api.storage?.local;
      if (!runtime || !local) throw new Error('浏览器本地存储不可用');
      await invokeExtensionApi<void>(
        runtime,
        () => local.set({ [STORAGE_KEY]: config }),
        (cb) => local.set({ [STORAGE_KEY]: config }, cb),
      );
    },

    async clearConfig() {
      const local = runtime?.api.storage?.local;
      if (!runtime || !local) return;
      await invokeExtensionApi<void>(
        runtime,
        () => local.remove(STORAGE_KEY),
        (cb) => local.remove(STORAGE_KEY, cb),
      );
    },

    async loadConfigDraft() {
      const session = runtime?.api.storage?.session;
      if (!runtime || !session) return null;
      const items = await invokeExtensionApi<Record<string, unknown>>(
        runtime,
        () => session.get(STORAGE_DRAFT_KEY),
        (cb) => session.get(STORAGE_DRAFT_KEY, cb),
      );
      const { draft, stale } = parseStoredConfigDraft(items?.[STORAGE_DRAFT_KEY], Date.now());
      if (stale) {
        await invokeExtensionApi<void>(
          runtime,
          () => session.remove(STORAGE_DRAFT_KEY),
          (cb) => session.remove(STORAGE_DRAFT_KEY, cb),
        ).catch(() => {});
      }
      return draft;
    },

    async saveConfigDraft(draft) {
      const session = runtime?.api.storage?.session;
      if (!runtime || !session) return;
      if (!draft.siteUrl.trim() && !draft.token.trim()) {
        await invokeExtensionApi<void>(
          runtime,
          () => session.remove(STORAGE_DRAFT_KEY),
          (cb) => session.remove(STORAGE_DRAFT_KEY, cb),
        );
        return;
      }
      const payload = {
        siteUrl: draft.siteUrl.slice(0, MAX_DRAFT_SITE_URL_LENGTH),
        token: draft.token.slice(0, MAX_DRAFT_TOKEN_LENGTH),
        updatedAt: Date.now(),
      };
      await invokeExtensionApi<void>(
        runtime,
        () => session.set({ [STORAGE_DRAFT_KEY]: payload }),
        (cb) => session.set({ [STORAGE_DRAFT_KEY]: payload }, cb),
      );
    },

    async clearConfigDraft() {
      const session = runtime?.api.storage?.session;
      if (!runtime || !session) return;
      await invokeExtensionApi<void>(
        runtime,
        () => session.remove(STORAGE_DRAFT_KEY),
        (cb) => session.remove(STORAGE_DRAFT_KEY, cb),
      );
    },

    fetch: globalThis.fetch.bind(globalThis),
    closeWindow: () => window.close(),
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
  };
}
