import { normalizeSiteOrigin } from '@shared/url';

export interface ActiveTabInfo {
  title?: string;
  url?: string;
}

export interface ExtensionConfig {
  siteUrl: string;
  token: string;
}

export interface ExtensionEnvironment {
  getActiveTab(): Promise<ActiveTabInfo | null>;
  loadConfig(): Promise<ExtensionConfig | null>;
  saveConfig(config: ExtensionConfig): Promise<void>;
  clearConfig(): Promise<void>;
  fetch: typeof globalThis.fetch;
  closeWindow(): void;
  setTimeout: typeof globalThis.setTimeout;
  clearTimeout: typeof globalThis.clearTimeout;
}

const STORAGE_KEY = 'hmn_quick_add_config';

interface BrowserStorageArea {
  get(keys: string): Promise<Record<string, unknown>> | void;
  get(keys: string, callback: (items: Record<string, unknown>) => void): void;
  set(items: Record<string, unknown>): Promise<void> | void;
  set(items: Record<string, unknown>, callback: () => void): void;
  remove(keys: string): Promise<void> | void;
  remove(keys: string, callback: () => void): void;
}

interface BrowserTabsApi {
  query(queryInfo: { active: boolean; currentWindow: boolean }): Promise<ActiveTabInfo[]> | void;
  query(
    queryInfo: { active: boolean; currentWindow: boolean },
    callback: (tabs: ActiveTabInfo[]) => void,
  ): void;
}

interface WebExtensionGlobal {
  runtime?: { lastError?: { message?: string } };
  storage?: { local?: BrowserStorageArea };
  tabs?: BrowserTabsApi;
}

function getExtensionRuntime(): { api: WebExtensionGlobal; promiseOnly: boolean } | null {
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

function parseStoredConfig(raw: unknown): ExtensionConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.siteUrl !== 'string' || typeof record.token !== 'string') return null;
  const siteUrl = normalizeSiteOrigin(record.siteUrl);
  const token = record.token.trim();
  if (!siteUrl || !token) return null;
  return { siteUrl, token };
}

export function createBrowserEnvironment(): ExtensionEnvironment {
  const runtime = getExtensionRuntime();

  return {
    async getActiveTab() {
      const tabsApi = runtime?.api.tabs;
      if (!runtime || !tabsApi) return null;
      const queryInfo = { active: true, currentWindow: true };
      const tabs = runtime.promiseOnly
        ? await (tabsApi.query(queryInfo) as Promise<ActiveTabInfo[]>)
        : await callChromeCompat<ActiveTabInfo[]>(runtime.api, (cb) =>
            tabsApi.query(queryInfo, cb),
          );
      return tabs?.[0] ?? null;
    },

    async loadConfig() {
      const local = runtime?.api.storage?.local;
      if (!runtime || !local) return null;
      const items = runtime.promiseOnly
        ? await (local.get(STORAGE_KEY) as Promise<Record<string, unknown>>)
        : await callChromeCompat<Record<string, unknown>>(runtime.api, (cb) =>
            local.get(STORAGE_KEY, cb),
          );
      return parseStoredConfig(items?.[STORAGE_KEY]);
    },

    async saveConfig(config) {
      const local = runtime?.api.storage?.local;
      if (!runtime || !local) throw new Error('浏览器本地存储不可用');
      if (runtime.promiseOnly) {
        await (local.set({ [STORAGE_KEY]: config }) as Promise<void>);
      } else {
        await callChromeCompat<void>(runtime.api, (cb) => local.set({ [STORAGE_KEY]: config }, cb));
      }
    },

    async clearConfig() {
      const local = runtime?.api.storage?.local;
      if (!runtime || !local) return;
      if (runtime.promiseOnly) {
        await (local.remove(STORAGE_KEY) as Promise<void>);
      } else {
        await callChromeCompat<void>(runtime.api, (cb) => local.remove(STORAGE_KEY, cb));
      }
    },

    fetch: globalThis.fetch.bind(globalThis),
    closeWindow: () => window.close(),
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
  };
}
