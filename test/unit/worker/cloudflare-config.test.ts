import { afterEach, describe, expect, it } from 'vitest';

import cloudflareConfig from '../../../cloudflare.config';

const ENV_KEYS = ['D1_DATABASE_NAME', 'NAME', 'D1_DATABASE_ID'] as const;
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function restoreEnv() {
  for (const key of ENV_KEYS) {
    const value = originalEnv[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function evaluateConfig(
  overrides: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>,
  mode?: string,
) {
  for (const key of ENV_KEYS) {
    const value = overrides[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  expect(typeof cloudflareConfig).toBe('function');
  if (typeof cloudflareConfig !== 'function') {
    throw new Error('cloudflare.config.ts must export a config function for dynamic evaluation');
  }
  return cloudflareConfig({ isPreview: false, mode });
}

afterEach(restoreEnv);

describe('cloudflare.config.ts 公共配置契约', () => {
  it('未设置环境变量或仅为空白字符时回退到默认 Worker、SPA 路由、限流与本地 D1 绑定', () => {
    const config = evaluateConfig(
      {
        D1_DATABASE_NAME: '   ',
        NAME: '  ',
        D1_DATABASE_ID: '\t ',
      },
      'production',
    );

    expect(config.worker).toMatchObject({
      name: 'nav',
      compatibilityDate: '2026-06-19',
      compatibilityFlags: ['nodejs_compat'],
      observability: { enabled: true, headSamplingRate: 1 },
      assets: {
        notFoundHandling: 'single-page-application',
        runWorkerFirst: ['/api', '/api/*', '/health'],
      },
      env: {
        DB: {
          type: 'd1',
          name: 'nav-db',
          id: '00000000-0000-4000-8000-000000000000',
        },
        AUTH_RATE_LIMITER: {
          type: 'rate-limit',
          namespace: '1001',
          simple: { limit: 10, period: 60 },
        },
        ADMIN_PASSWORD: {
          type: 'secret',
        },
        SESSION_SECRET: undefined,
      },
    });
  });

  it('仅在 development 模式下声明可选 SESSION_SECRET 以便 cf dev 加载 .dev.vars', () => {
    const devConfig = evaluateConfig({}, 'development');
    expect(devConfig.worker?.env?.SESSION_SECRET).toEqual({ type: 'secret' });

    const prodConfig = evaluateConfig({}, 'production');
    expect(prodConfig.worker?.env?.SESSION_SECRET).toBeUndefined();

    const testConfig = evaluateConfig({}, 'test');
    expect(testConfig.worker?.env?.SESSION_SECRET).toBeUndefined();
  });

  it('按 D1_DATABASE_NAME > NAME > 默认值的优先级解析并裁剪首尾空白', () => {
    const fromName = evaluateConfig({
      D1_DATABASE_NAME: '   ',
      NAME: '  staging-db  ',
      D1_DATABASE_ID: '  11111111-1111-4111-8111-111111111111  ',
    });
    expect(fromName.worker?.env?.DB).toEqual({
      type: 'd1',
      name: 'staging-db',
      id: '11111111-1111-4111-8111-111111111111',
    });

    const fromExplicit = evaluateConfig({
      D1_DATABASE_NAME: '  prod-db  ',
      NAME: 'staging-db',
      D1_DATABASE_ID: '22222222-2222-4222-8222-222222222222',
    });
    expect(fromExplicit.worker?.env?.DB).toEqual({
      type: 'd1',
      name: 'prod-db',
      id: '22222222-2222-4222-8222-222222222222',
    });
  });
});
