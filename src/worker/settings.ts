import type { DrizzleD1Database } from 'drizzle-orm/d1';

import type { Settings, Visibility } from '../shared/api/types';

import type { FaviconOpts } from './metadata/types';

import { eq, inArray, sql } from 'drizzle-orm';

import { settings } from './schema';

const DEFAULTS = {
  default_category_visibility: 'public',
  default_bookmark_visibility: 'public',
  favicon_proxy_url: 'https://www.google.com/s2/favicons?domain={domain}&sz=64',
  favicon_proxy_enabled: 'true',
  background_image_url: '',
  background_image_enabled: 'false',
} as const;

export type SettingKey = keyof typeof DEFAULTS;

export type SettingsConfig = Settings;

const KEY_MAP: Record<keyof SettingsConfig, SettingKey> = {
  defaultCategoryVisibility: 'default_category_visibility',
  defaultBookmarkVisibility: 'default_bookmark_visibility',
  faviconProxyUrl: 'favicon_proxy_url',
  faviconProxyEnabled: 'favicon_proxy_enabled',
  backgroundImageUrl: 'background_image_url',
  backgroundImageEnabled: 'background_image_enabled',
};

const REVERSE_MAP: Record<SettingKey, keyof SettingsConfig> = {
  default_category_visibility: 'defaultCategoryVisibility',
  default_bookmark_visibility: 'defaultBookmarkVisibility',
  favicon_proxy_url: 'faviconProxyUrl',
  favicon_proxy_enabled: 'faviconProxyEnabled',
  background_image_url: 'backgroundImageUrl',
  background_image_enabled: 'backgroundImageEnabled',
};

type SettingValue = string | boolean;

function parseValue(key: SettingKey, raw: string): SettingValue {
  if (key === 'default_category_visibility' || key === 'default_bookmark_visibility') {
    return raw === 'public' ? 'public' : 'private';
  }
  if (key === 'favicon_proxy_enabled' || key === 'background_image_enabled') {
    return raw === 'true';
  }
  return raw;
}

function toDbValue(value: SettingValue): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return value;
}

/** 轻量读取单个默认权限键，避免新建分类时扫描整张设置表。 */
export async function getDefaultVisibility(
  db: DrizzleD1Database,
  key: 'default_category_visibility' | 'default_bookmark_visibility',
): Promise<Visibility> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key))
    .limit(1);
  const raw = row?.value ?? DEFAULTS[key];
  return raw === 'public' ? 'public' : 'private';
}

/** 轻量读取图标代理配置，供图标代理端点与元数据预览复用。 */
export async function getFaviconSettings(db: DrizzleD1Database): Promise<FaviconOpts> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, ['favicon_proxy_url', 'favicon_proxy_enabled']));
  const map = new Map(rows.map((row) => [row.key, row.value]));
  return {
    faviconProxyUrl: map.get('favicon_proxy_url') ?? DEFAULTS.favicon_proxy_url,
    faviconProxyEnabled:
      (map.get('favicon_proxy_enabled') ?? DEFAULTS.favicon_proxy_enabled) === 'true',
  };
}

/** 单次轻量读取新建书签所需的图标代理与默认可见性配置。 */
export async function getBookmarkCreateSettings(
  db: DrizzleD1Database,
): Promise<FaviconOpts & { defaultBookmarkVisibility: Visibility }> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(
      inArray(settings.key, [
        'favicon_proxy_url',
        'favicon_proxy_enabled',
        'default_bookmark_visibility',
      ]),
    );
  const map = new Map(rows.map((row) => [row.key, row.value]));
  const rawVisibility =
    map.get('default_bookmark_visibility') ?? DEFAULTS.default_bookmark_visibility;
  return {
    faviconProxyUrl: map.get('favicon_proxy_url') ?? DEFAULTS.favicon_proxy_url,
    faviconProxyEnabled:
      (map.get('favicon_proxy_enabled') ?? DEFAULTS.favicon_proxy_enabled) === 'true',
    defaultBookmarkVisibility: rawVisibility === 'public' ? 'public' : 'private',
  };
}

export async function getSettings(db: DrizzleD1Database): Promise<SettingsConfig> {
  const rows = await db.select().from(settings);
  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.key, row.value);
  }

  const result = {} as Record<keyof SettingsConfig, SettingValue>;
  for (const dbKey of Object.keys(DEFAULTS) as SettingKey[]) {
    const raw = map.get(dbKey) ?? DEFAULTS[dbKey];
    result[REVERSE_MAP[dbKey]] = parseValue(dbKey, raw);
  }

  return result as unknown as SettingsConfig;
}

export async function updateSettings(
  db: DrizzleD1Database,
  partial: Partial<SettingsConfig>,
): Promise<SettingsConfig> {
  const entries = Object.entries(partial) as [keyof SettingsConfig, SettingValue][];
  const [first, ...rest] = entries.map(([configKey, value]) => {
    const dbKey = KEY_MAP[configKey];
    const dbValue = toDbValue(value);
    return db
      .insert(settings)
      .values({ key: dbKey, value: dbValue })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: dbValue, updatedAt: sql`CURRENT_TIMESTAMP` },
      });
  });

  if (first !== undefined) {
    await db.batch([first, ...rest]);
  }

  return getSettings(db);
}
