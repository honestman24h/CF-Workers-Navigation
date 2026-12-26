import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { createBuilder, createServer } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import {
  LOCAL_PREFS_STORAGE_KEY,
  SITE_APPEARANCE_CACHE_KEY,
  applyAppearanceToDocument,
  resolveInitialAppearance,
} from '@shared/theme';

import { appearanceInitScript, compileAppearanceInitScript } from '../../../vite.config';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));

function createSimulatedBrowser(storageData: Record<string, string>, prefersDark: boolean) {
  const classes = new Set<string>(['light']);
  const styles = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const meta = {
    content: 'light dark',
    setAttribute(name: string, value: string) {
      if (name === 'content') this.content = value;
    },
  };
  const favicon = {
    href: '/hm-light.svg?v=1',
    setAttribute(name: string, value: string) {
      if (name === 'href') this.href = value;
    },
  };
  const root = {
    classList: {
      add: (...items: string[]) => items.forEach((c) => classes.add(c)),
      remove: (...items: string[]) => items.forEach((c) => classes.delete(c)),
    },
    dataset,
    style: {
      colorScheme: '',
      setProperty: (key: string, value: string) => {
        styles.set(key, value);
      },
      removeProperty: (key: string) => {
        styles.delete(key);
      },
    },
  };
  const doc = {
    documentElement: root,
    querySelector: (selector: string) => (selector === 'meta[name="color-scheme"]' ? meta : null),
    getElementById: (id: string) => (id === 'site-favicon' ? favicon : null),
  };
  const storage = {
    getItem: (key: string) => storageData[key] ?? null,
  };
  const win = {
    matchMedia: (query: string) => ({
      matches: query === '(prefers-color-scheme: dark)' ? prefersDark : false,
    }),
  };
  return { classes, styles, dataset, meta, favicon, root, doc, storage, win };
}

function createIsolatedWorkspaceRoot() {
  const isolatedRoot = mkdtempSync(path.join(tmpdir(), 'nav-build-output-'));
  for (const file of ['cloudflare.config.ts', 'index.html']) {
    copyFileSync(path.join(projectRoot, file), path.join(isolatedRoot, file));
  }
  for (const entry of [
    'node_modules',
    'package.json',
    'public',
    'scripts',
    'src',
    'tsconfig.base.json',
    'tsconfig.json',
    'tsconfig.web.json',
    'tsconfig.worker.json',
  ]) {
    symlinkSync(path.join(projectRoot, entry), path.join(isolatedRoot, entry));
  }
  return isolatedRoot;
}

describe('首屏外观初始化脚本构建期注入与 CSP 哈希一致性', () => {
  it('构建期生成的首屏脚本执行结果与共享运行时外观快照完全一致', async () => {
    const script = await compileAppearanceInitScript();
    expect(script.length).toBeGreaterThan(50);

    const cases: Array<{ storage: Record<string, string>; prefersDark: boolean }> = [
      {
        storage: {
          [LOCAL_PREFS_STORAGE_KEY]: JSON.stringify({
            theme: 'system',
            density: 'compact',
            sidebarOpen: false,
          }),
          [SITE_APPEARANCE_CACHE_KEY]: JSON.stringify({
            defaultPalette: 'custom',
            customPaletteColor: '#1e1b4b',
            bgOverlayOpacity: 0.55,
            bgBlur: 24,
            glassStrength: 'clear',
          }),
        },
        prefersDark: true,
      },
      {
        storage: {
          [LOCAL_PREFS_STORAGE_KEY]: JSON.stringify({ theme: 'light' }),
          [SITE_APPEARANCE_CACHE_KEY]: JSON.stringify({
            defaultPalette: 'rose',
            bgOverlayOpacity: 99,
            bgBlur: -5,
            glassStrength: 'frosted',
          }),
        },
        prefersDark: false,
      },
    ];

    for (const testCase of cases) {
      const fromScript = createSimulatedBrowser(testCase.storage, testCase.prefersDark);
      const runner = new Function('window', 'document', 'localStorage', script);
      runner(fromScript.win, fromScript.doc, fromScript.storage);

      const fromRuntime = createSimulatedBrowser(testCase.storage, testCase.prefersDark);
      const snapshot = resolveInitialAppearance(
        (key) => testCase.storage[key] ?? null,
        testCase.prefersDark,
      );
      applyAppearanceToDocument(
        {
          root: fromRuntime.root,
          colorSchemeMeta: fromRuntime.meta,
          favicon: fromRuntime.favicon,
        },
        snapshot,
      );

      expect([...fromScript.classes]).toEqual([...fromRuntime.classes]);
      expect(fromScript.root.style.colorScheme).toBe(fromRuntime.root.style.colorScheme);
      expect(fromScript.dataset).toEqual(fromRuntime.dataset);
      expect([...fromScript.styles.entries()]).toEqual([...fromRuntime.styles.entries()]);
      expect(fromScript.meta.content).toBe(fromRuntime.meta.content);
      expect(fromScript.favicon.href).toBe(fromRuntime.favicon.href);
    }
  });

  it('统一多环境 Build Output 完整产出 ssr Worker（含 source map）、清单与隔离后的 client 静态产物', async () => {
    const isolatedRoot = createIsolatedWorkspaceRoot();
    const originalDbId = process.env.D1_DATABASE_ID;
    const originalDbName = process.env.D1_DATABASE_NAME;
    process.env.D1_DATABASE_NAME = 'preview-nav-db';
    process.env.D1_DATABASE_ID = '33333333-3333-4333-8333-333333333333';

    try {
      const builder = await createBuilder({
        configFile: path.join(projectRoot, 'vite.config.ts'),
        root: isolatedRoot,
        logLevel: 'silent',
      });
      await builder.buildApp();

      const outputRoot = path.join(isolatedRoot, '.cloudflare/output/v1');
      const rootConfig = JSON.parse(readFileSync(path.join(outputRoot, 'config.json'), 'utf8'));
      expect(rootConfig.buildContext?.mode).toBe('production');

      const defaultWorkerDir = path.join(outputRoot, 'workers/default');
      const workerConfig = JSON.parse(
        readFileSync(path.join(defaultWorkerDir, 'worker.config.json'), 'utf8'),
      );
      expect(workerConfig).toMatchObject({
        name: 'nav',
        assets: {
          notFoundHandling: 'single-page-application',
          runWorkerFirst: ['/api', '/api/*', '/health'],
        },
        env: {
          DB: {
            type: 'd1',
            name: 'preview-nav-db',
            id: '33333333-3333-4333-8333-333333333333',
          },
          ADMIN_PASSWORD: { type: 'secret' },
        },
      });
      expect(workerConfig.env.SESSION_SECRET).toBeUndefined();

      const bundleDir = path.join(defaultWorkerDir, 'bundle');
      expect(existsSync(path.join(bundleDir, 'index.js'))).toBe(true);
      expect(existsSync(path.join(bundleDir, 'index.js.map'))).toBe(true);
      expect(existsSync(path.join(bundleDir, '_headers'))).toBe(false);
      expect(existsSync(path.join(bundleDir, 'sw.js'))).toBe(false);
      expect(existsSync(path.join(bundleDir, 'index.html'))).toBe(false);

      const assetsDir = path.join(defaultWorkerDir, 'assets');
      const html = readFileSync(path.join(assetsDir, 'index.html'), 'utf8');
      const headers = readFileSync(path.join(assetsDir, '_headers'), 'utf8');
      const serviceWorker = readFileSync(path.join(assetsDir, 'sw.js'), 'utf8');
      expect(serviceWorker).not.toContain('__NAV_BUILD__');
      expect(serviceWorker).not.toContain('__NAV_PRECACHE__');

      const emittedAssetPaths = readdirSync(path.join(assetsDir, 'assets'))
        .filter((name) => !name.endsWith('.map'))
        .map((name) => `/assets/${name}`)
        .sort();
      expect(emittedAssetPaths.length).toBeGreaterThan(0);

      let precachedUrls: string[] = [];
      const handlers = new Map<string, (event: { waitUntil(p: Promise<unknown>): void }) => void>();
      runInNewContext(serviceWorker, {
        URL,
        Response,
        fetch: async () => new Response('ok'),
        caches: {
          open: async () => ({
            addAll: async (urls: string[]) => {
              precachedUrls = urls;
            },
          }),
          keys: async () => [],
          delete: async () => true,
        },
        self: {
          location: { origin: 'https://nav.example' },
          skipWaiting: async () => undefined,
          clients: { claim: async () => undefined },
          addEventListener: (
            type: string,
            handler: (event: { waitUntil(p: Promise<unknown>): void }) => void,
          ) => {
            handlers.set(type, handler);
          },
        },
      });
      let installDone: Promise<unknown> | undefined;
      handlers.get('install')!({
        waitUntil(promise) {
          installDone = promise;
        },
      });
      await installDone;
      expect(precachedUrls).toEqual(['/', ...emittedAssetPaths]);

      const inlineScripts = [
        ...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi),
      ].map((match) => match[1]);
      expect(inlineScripts).toHaveLength(1);
      const expectedHash = `'sha256-${createHash('sha256').update(inlineScripts[0]!).digest('base64')}'`;
      expect(headers).toContain(`script-src 'self' ${expectedHash}`);
    } finally {
      if (originalDbId === undefined) delete process.env.D1_DATABASE_ID;
      else process.env.D1_DATABASE_ID = originalDbId;
      if (originalDbName === undefined) delete process.env.D1_DATABASE_NAME;
      else process.env.D1_DATABASE_NAME = originalDbName;
      rmSync(isolatedRoot, { recursive: true, force: true });
    }
  }, 30_000);

  it('开发态监听真实默认首屏外观源文件，修改时触发客户端整页重载且无关文件不误触发', async () => {
    const server = await createServer({
      configFile: false,
      root: projectRoot,
      logLevel: 'silent',
      server: { middlewareMode: true },
      plugins: [appearanceInitScript()],
    });
    const sendSpy = vi.spyOn(server.environments.client.hot, 'send');

    try {
      const baseHtml = '<!doctype html><html><head></head><body></body></html>';
      const initialHtml = await server.transformIndexHtml('/', baseHtml);
      expect(initialHtml).toContain(LOCAL_PREFS_STORAGE_KEY);
      expect(initialHtml).toContain(SITE_APPEARANCE_CACHE_KEY);

      server.watcher.emit('change', path.join(projectRoot, 'src/web/App.tsx'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sendSpy).not.toHaveBeenCalledWith({ type: 'full-reload' });

      for (const watchedPath of [
        path.join(projectRoot, 'src/web/appearance-init.ts'),
        path.join(projectRoot, 'src/shared/theme.ts'),
      ]) {
        sendSpy.mockClear();
        server.watcher.emit('change', watchedPath);
        await vi.waitFor(() => {
          expect(sendSpy).toHaveBeenCalledWith({ type: 'full-reload' });
        });
        const refreshedHtml = await server.transformIndexHtml('/', baseHtml);
        expect(refreshedHtml).toContain(LOCAL_PREFS_STORAGE_KEY);
      }
    } finally {
      await server.close();
    }
  });
});
