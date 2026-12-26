import { bindings, defineConfig } from 'cf/config';

import { DEFAULT_D1_DATABASE_NAME, DEFAULT_LOCAL_D1_DATABASE_ID } from './scripts/d1-config.mjs';
import * as entrypoint from './src/worker/index.ts' with { type: 'cf-worker' };

function readEnv(key: 'D1_DATABASE_NAME' | 'NAME' | 'D1_DATABASE_ID'): string | undefined {
  const value = process.env[key]?.trim();
  return value ? value : undefined;
}

export default defineConfig((ctx) => ({
  worker: {
    name: 'nav',
    entrypoint,
    compatibilityDate: '2026-06-19',
    compatibilityFlags: ['nodejs_compat'],
    observability: {
      enabled: true,
      headSamplingRate: 1,
    },
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api', '/api/*', '/health'],
    },
    env: {
      DB: bindings.d1({
        name: readEnv('D1_DATABASE_NAME') ?? readEnv('NAME') ?? DEFAULT_D1_DATABASE_NAME,
        id: readEnv('D1_DATABASE_ID') ?? DEFAULT_LOCAL_D1_DATABASE_ID,
      }),
      AUTH_RATE_LIMITER: bindings.rateLimit({
        namespace: '1001',
        simple: { limit: 10, period: 60 },
      }),
      ADMIN_PASSWORD: bindings.secret(),
      // 本地开发模式下声明可选 SESSION_SECRET 以支持从 .dev.vars 加载；
      // 生产构建省略以保留未配置时回退 ADMIN_PASSWORD 的既有契约。
      SESSION_SECRET: ctx.mode === 'development' ? bindings.secret() : undefined,
    },
  },
}));
