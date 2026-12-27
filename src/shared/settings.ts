import type { PublicSettings, Settings } from './api/types';

import {
  DEFAULT_BG_BLUR,
  DEFAULT_BG_OVERLAY_OPACITY,
  DEFAULT_CUSTOM_PALETTE_COLOR,
  DEFAULT_GLASS_STRENGTH,
  DEFAULT_PALETTE,
} from './theme';

export const DEFAULT_SITE_TITLE = '书签柜';
export const DEFAULT_SITE_SUBTITLE = '精选个人与公开分享网站导航';
export const MAX_SITE_TITLE_LENGTH = 60;
export const MAX_SITE_SUBTITLE_LENGTH = 140;

export const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  siteTitle: DEFAULT_SITE_TITLE,
  siteSubtitle: DEFAULT_SITE_SUBTITLE,
  defaultPalette: DEFAULT_PALETTE,
  customPaletteColor: DEFAULT_CUSTOM_PALETTE_COLOR,
  backgroundImageUrl: '',
  backgroundImageEnabled: false,
  bgBlur: DEFAULT_BG_BLUR,
  bgOverlayOpacity: DEFAULT_BG_OVERLAY_OPACITY,
  glassStrength: DEFAULT_GLASS_STRENGTH,
  commonViewMode: 'comfortable',
  uncategorizedViewMode: 'comfortable',
};

export const DEFAULT_SETTINGS: Settings = {
  ...DEFAULT_PUBLIC_SETTINGS,
  defaultCategoryVisibility: 'public',
  defaultBookmarkVisibility: 'public',
  faviconProxyEnabled: true,
};

/** 完整设置向公开设置契约的唯一投影出口：仅保留站点名片与站点默认外观字段。 */
export function toPublicSettings(settings: Pick<Settings, keyof PublicSettings>): PublicSettings {
  return {
    siteTitle: settings.siteTitle,
    siteSubtitle: settings.siteSubtitle,
    defaultPalette: settings.defaultPalette,
    customPaletteColor: settings.customPaletteColor,
    backgroundImageUrl: settings.backgroundImageUrl,
    backgroundImageEnabled: settings.backgroundImageEnabled,
    bgBlur: settings.bgBlur,
    bgOverlayOpacity: settings.bgOverlayOpacity,
    glassStrength: settings.glassStrength,
    commonViewMode: settings.commonViewMode,
    uncategorizedViewMode: settings.uncategorizedViewMode,
  };
}
