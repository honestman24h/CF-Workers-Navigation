import type { Settings } from '@shared/api/types';

import { describe, expect, it } from 'vitest';

import { DEFAULT_PUBLIC_SETTINGS, DEFAULT_SETTINGS, toPublicSettings } from '@shared/settings';

describe('toPublicSettings', () => {
  it('projects site card and default appearance fields while omitting admin-only policies', () => {
    const fullSettings: Settings = {
      ...DEFAULT_SETTINGS,
      siteTitle: '我的空间',
      siteSubtitle: '极简液态玻璃书签柜',
      defaultPalette: 'custom',
      customPaletteColor: '#7c3aed',
      backgroundImageUrl: 'https://cdn.example.com/bg.webp',
      backgroundImageEnabled: true,
      bgBlur: 18,
      bgOverlayOpacity: 0.65,
      glassStrength: 'frosted',
      commonViewMode: 'compact',
      uncategorizedViewMode: 'compact',
      defaultCategoryVisibility: 'private',
      defaultBookmarkVisibility: 'private',
      faviconProxyEnabled: false,
    };
    const publicSettings = toPublicSettings(fullSettings);

    expect(publicSettings).toEqual({
      siteTitle: '我的空间',
      siteSubtitle: '极简液态玻璃书签柜',
      defaultPalette: 'custom',
      customPaletteColor: '#7c3aed',
      backgroundImageUrl: 'https://cdn.example.com/bg.webp',
      backgroundImageEnabled: true,
      bgBlur: 18,
      bgOverlayOpacity: 0.65,
      glassStrength: 'frosted',
      commonViewMode: 'compact',
      uncategorizedViewMode: 'compact',
    });
    expect(Object.keys(DEFAULT_SETTINGS)).toHaveLength(14);
    expect(Object.keys(DEFAULT_PUBLIC_SETTINGS)).toHaveLength(11);
    expect(DEFAULT_PUBLIC_SETTINGS.commonViewMode).toBe('comfortable');
    expect(Object.keys(publicSettings).sort()).toEqual(Object.keys(DEFAULT_PUBLIC_SETTINGS).sort());
    expect(publicSettings).not.toHaveProperty('defaultCategoryVisibility');
    expect(publicSettings).not.toHaveProperty('defaultBookmarkVisibility');
    expect(publicSettings).not.toHaveProperty('faviconProxyEnabled');
    expect(publicSettings).not.toHaveProperty('faviconProxyUrl');
  });
});
