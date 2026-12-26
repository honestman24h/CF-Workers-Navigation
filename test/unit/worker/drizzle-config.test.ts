import { afterEach, describe, expect, it, vi } from 'vitest';

const originalDatabaseId = process.env.D1_DATABASE_ID;

afterEach(() => {
  if (originalDatabaseId === undefined) {
    delete process.env.D1_DATABASE_ID;
  } else {
    process.env.D1_DATABASE_ID = originalDatabaseId;
  }
  vi.resetModules();
});

async function loadDrizzleConfig(databaseId: string | undefined) {
  vi.resetModules();
  if (databaseId === undefined) {
    delete process.env.D1_DATABASE_ID;
  } else {
    process.env.D1_DATABASE_ID = databaseId;
  }
  const mod = await import('../../../drizzle.config');
  return mod.default;
}

describe('drizzle.config.ts 导出配置契约', () => {
  it('未设置 D1_DATABASE_ID 或为空白时回退到本地占位 UUID v4', async () => {
    const emptyConfig = await loadDrizzleConfig(undefined);
    expect(emptyConfig.dbCredentials.databaseId).toBe('00000000-0000-4000-8000-000000000000');

    const whitespaceConfig = await loadDrizzleConfig('   ');
    expect(whitespaceConfig.dbCredentials.databaseId).toBe('00000000-0000-4000-8000-000000000000');
  });

  it('设置 D1_DATABASE_ID 时裁剪空白并透传给 dbCredentials', async () => {
    const configured = await loadDrizzleConfig('  11111111-1111-4111-8111-111111111111  ');
    expect(configured.dbCredentials.databaseId).toBe('11111111-1111-4111-8111-111111111111');
  });
});
