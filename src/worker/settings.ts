import type { DrizzleD1Database } from 'drizzle-orm/d1';

import type { Settings, Visibility } from '../shared/api/types';

import type { FaviconOpts } from './metadata/types';

import { eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import {
  DEFAULT_SETTINGS,
  MAX_SITE_SUBTITLE_LENGTH,
  MAX_SITE_TITLE_LENGTH,
} from '../shared/settings';
import {
  clampBgBlur,
  clampBgOverlayOpacity,
  isGlassStrength,
  isPalette,
  isValidHexColor,
  MAX_BG_BLUR,
  MAX_BG_OVERLAY_OPACITY,
  MIN_BG_BLUR,
  MIN_BG_OVERLAY_OPACITY,
  normalizeHexColor,
  normalizeViewDensity,
  parseBgBlur,
  parseBgOverlayOpacity,
} from '../shared/theme';
import { settings } from './schema';
import { isHttpUrl } from './validation';

export const settingsFieldsSchema = z.object({
  siteTitle: z.string().trim().min(1).max(MAX_SITE_TITLE_LENGTH).optional(),
  siteSubtitle: z.string().trim().max(MAX_SITE_SUBTITLE_LENGTH).optional(),
  defaultPalette: z.enum(['indigo', 'emerald', 'amber', 'rose', 'custom']).optional(),
  customPaletteColor: z
    .string()
    .trim()
    .refine((value) => isValidHexColor(value), 'Custom palette color must be a valid hex color')
    .transform((value) => normalizeHexColor(value))
    .optional(),
  backgroundImageUrl: z
    .string()
    .trim()
    .max(2048)
    .optional()
    .superRefine((value, ctx) => {
      if (value === undefined || value === '') return;
      if (!isHttpUrl(value)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Background image URL must be a valid http(s) URL',
        });
      }
    }),
  backgroundImageEnabled: z.boolean().optional(),
  bgBlur: z.number().int().min(MIN_BG_BLUR).max(MAX_BG_BLUR).optional(),
  bgOverlayOpacity: z.number().min(MIN_BG_OVERLAY_OPACITY).max(MAX_BG_OVERLAY_OPACITY).optional(),
  glassStrength: z.enum(['clear', 'balanced', 'frosted']).optional(),
  commonViewMode: z.enum(['comfortable', 'compact']).optional(),
  uncategorizedViewMode: z.enum(['comfortable', 'compact']).optional(),
  defaultCategoryVisibility: z.enum(['public', 'private']).optional(),
  defaultBookmarkVisibility: z.enum(['public', 'private']).optional(),
  faviconProxyEnabled: z.boolean().optional(),
});

/** 内置默认图标代理上游模板（不再对前端暴露编辑配置）。 */
export const DEFAULT_FAVICON_PROXY_URL = 'https://www.google.com/s2/favicons?domain={domain}&sz=64';

const DEFAULTS = {
  site_title: DEFAULT_SETTINGS.siteTitle,
  site_subtitle: DEFAULT_SETTINGS.siteSubtitle,
  default_palette: DEFAULT_SETTINGS.defaultPalette,
  custom_palette_color: DEFAULT_SETTINGS.customPaletteColor,
  background_image_url: DEFAULT_SETTINGS.backgroundImageUrl,
  background_image_enabled: DEFAULT_SETTINGS.backgroundImageEnabled ? 'true' : 'false',
  bg_blur: String(DEFAULT_SETTINGS.bgBlur),
  bg_overlay_opacity: String(DEFAULT_SETTINGS.bgOverlayOpacity),
  glass_strength: DEFAULT_SETTINGS.glassStrength,
  common_view_mode: DEFAULT_SETTINGS.commonViewMode,
  uncategorized_view_mode: DEFAULT_SETTINGS.uncategorizedViewMode,
  default_category_visibility: DEFAULT_SETTINGS.defaultCategoryVisibility,
  default_bookmark_visibility: DEFAULT_SETTINGS.defaultBookmarkVisibility,
  favicon_proxy_enabled: DEFAULT_SETTINGS.faviconProxyEnabled ? 'true' : 'false',
} as const;

export type SettingKey = keyof typeof DEFAULTS;

export type SettingsConfig = Settings;

const KEY_MAP: Record<keyof SettingsConfig, SettingKey> = {
  siteTitle: 'site_title',
  siteSubtitle: 'site_subtitle',
  defaultPalette: 'default_palette',
  customPaletteColor: 'custom_palette_color',
  backgroundImageUrl: 'background_image_url',
  backgroundImageEnabled: 'background_image_enabled',
  bgBlur: 'bg_blur',
  bgOverlayOpacity: 'bg_overlay_opacity',
  glassStrength: 'glass_strength',
  commonViewMode: 'common_view_mode',
  uncategorizedViewMode: 'uncategorized_view_mode',
  defaultCategoryVisibility: 'default_category_visibility',
  defaultBookmarkVisibility: 'default_bookmark_visibility',
  faviconProxyEnabled: 'favicon_proxy_enabled',
};

const REVERSE_MAP: Record<SettingKey, keyof SettingsConfig> = {
  site_title: 'siteTitle',
  site_subtitle: 'siteSubtitle',
  default_palette: 'defaultPalette',
  custom_palette_color: 'customPaletteColor',
  background_image_url: 'backgroundImageUrl',
  background_image_enabled: 'backgroundImageEnabled',
  bg_blur: 'bgBlur',
  bg_overlay_opacity: 'bgOverlayOpacity',
  glass_strength: 'glassStrength',
  common_view_mode: 'commonViewMode',
  uncategorized_view_mode: 'uncategorizedViewMode',
  default_category_visibility: 'defaultCategoryVisibility',
  default_bookmark_visibility: 'defaultBookmarkVisibility',
  favicon_proxy_enabled: 'faviconProxyEnabled',
};

type SettingValue = string | boolean | number;

function parseValue(key: SettingKey, raw: string): SettingValue {
  if (key === 'default_category_visibility' || key === 'default_bookmark_visibility') {
    return raw === 'public' ? 'public' : 'private';
  }
  if (key === 'favicon_proxy_enabled' || key === 'background_image_enabled') {
    return raw === 'true';
  }
  if (key === 'default_palette') {
    return isPalette(raw) ? raw : DEFAULT_SETTINGS.defaultPalette;
  }
  if (key === 'custom_palette_color') {
    return normalizeHexColor(raw);
  }
  if (key === 'bg_blur') {
    return parseBgBlur(raw);
  }
  if (key === 'bg_overlay_opacity') {
    return parseBgOverlayOpacity(raw);
  }
  if (key === 'glass_strength') {
    return isGlassStrength(raw) ? raw : DEFAULT_SETTINGS.glassStrength;
  }
  if (key === 'common_view_mode') {
    return normalizeViewDensity(raw, DEFAULT_SETTINGS.commonViewMode);
  }
  if (key === 'uncategorized_view_mode') {
    return normalizeViewDensity(raw, DEFAULT_SETTINGS.uncategorizedViewMode);
  }
  return raw;
}

function toDbValue(key: SettingKey, value: SettingValue): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (key === 'custom_palette_color' && typeof value === 'string') {
    return normalizeHexColor(value);
  }
  if (key === 'bg_blur' && typeof value === 'number') {
    return String(clampBgBlur(value));
  }
  if (key === 'bg_overlay_opacity' && typeof value === 'number') {
    return String(clampBgOverlayOpacity(value));
  }
  return String(value);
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

/** 轻量读取图标代理开关，供图标代理端点与元数据预览复用。 */
export async function getFaviconSettings(db: DrizzleD1Database): Promise<FaviconOpts> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, 'favicon_proxy_enabled'))
    .limit(1);
  return {
    faviconProxyUrl: DEFAULT_FAVICON_PROXY_URL,
    faviconProxyEnabled: (row?.value ?? DEFAULTS.favicon_proxy_enabled) === 'true',
  };
}

/** 单次轻量读取新建书签所需的图标代理开关与默认可见性配置。 */
export async function getBookmarkCreateSettings(
  db: DrizzleD1Database,
): Promise<FaviconOpts & { defaultBookmarkVisibility: Visibility }> {
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, ['favicon_proxy_enabled', 'default_bookmark_visibility']));
  const map = new Map(rows.map((row) => [row.key, row.value]));
  const rawVisibility =
    map.get('default_bookmark_visibility') ?? DEFAULTS.default_bookmark_visibility;
  return {
    faviconProxyUrl: DEFAULT_FAVICON_PROXY_URL,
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
    const dbValue = toDbValue(dbKey, value);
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
