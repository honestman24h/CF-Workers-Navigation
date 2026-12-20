import { afterEach, beforeEach } from 'vitest';

import { cleanupAll, createDefaultMatchMedia } from './render';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const nativeFetch = globalThis.fetch;

/** 拦截未打桩的站内相对 API 请求，给出可读报错替代 Node fetch 的 ERR_INVALID_URL。 */
function guardedDefaultFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('/')) {
    return Promise.reject(
      new Error(
        `Unmocked relative fetch("${url}") — stub global fetch or await pending async work before cleanup`,
      ),
    );
  }
  return nativeFetch(input, init);
}

const jsdomWindow = (globalThis as { jsdom?: { window?: Window } }).jsdom?.window;
if (jsdomWindow) {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: jsdomWindow.localStorage,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: jsdomWindow.sessionStorage,
  });
}

beforeEach(() => {
  globalThis.fetch = guardedDefaultFetch as typeof globalThis.fetch;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: createDefaultMatchMedia(),
  });
});

afterEach(async () => {
  await cleanupAll();
  globalThis.fetch = guardedDefaultFetch as typeof globalThis.fetch;
  // 动态导入确保不提前求值业务模块，避免绕过各测试文件的 vi.mock('@/api/client', ...)
  const [
    { resetSiteAppearancePreview },
    { clearVisibilityDefaultsCache },
    { resetSnapshot },
    { resetLocalPrefsStore },
  ] = await Promise.all([
    import('@/hooks/useAppearance'),
    import('@/features/visibility/useVisibilityDefaults'),
    import('@/features/snapshot/store'),
    import('@/features/settings/store'),
  ]);
  resetSiteAppearancePreview();
  clearVisibilityDefaultsCache();
  resetSnapshot();
  resetLocalPrefsStore();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  for (const key of Object.keys(document.documentElement.dataset)) {
    delete document.documentElement.dataset[key];
  }
  try {
    window.localStorage.clear();
  } catch {
    // 忽略被测试替换为抛错 Storage 的场景
  }
  try {
    window.sessionStorage.clear();
  } catch {
    // 忽略被测试替换为抛错 Storage 的场景
  }
});
