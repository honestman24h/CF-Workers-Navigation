import { describe, expect, it } from 'vitest';

import {
  CUSTOM_PALETTE_SWATCHES,
  DEFAULT_BG_BLUR,
  DEFAULT_BG_OVERLAY_OPACITY,
  DEFAULT_CUSTOM_PALETTE_COLOR,
  DEFAULT_GLASS_STRENGTH,
  DEFAULT_LOCAL_PREFERENCES,
  DEFAULT_PALETTE,
  DEFAULT_THEME,
  GLASS_STRENGTH_OPTIONS,
  LOCAL_PREFS_STORAGE_KEY,
  MAX_BG_BLUR,
  MAX_BG_OVERLAY_OPACITY,
  MIN_BG_BLUR,
  MIN_BG_OVERLAY_OPACITY,
  PALETTE_OPTIONS,
  SITE_APPEARANCE_CACHE_KEY,
  applyAppearanceToDocument,
  clampBgBlur,
  clampBgOverlayOpacity,
  contrastRatio,
  contrastTextForHex,
  deriveCustomPaletteTokens,
  isGlassStrength,
  isPalette,
  isTheme,
  isValidHexColor,
  isViewDensity,
  normalizeHexColor,
  parseBgBlur,
  parseBgOverlayOpacity,
  parseLocalPreferences,
  parseSiteAppearanceCache,
  resolveInitialAppearance,
  resolveTheme,
  serializeLocalPreferences,
  serializeSiteAppearanceCache,
  type ThemeStorageReader,
} from '@shared/theme';

function reader(values: Record<string, string | undefined>): ThemeStorageReader {
  return (key) => values[key] ?? null;
}

describe('local preferences single-key contract', () => {
  it('uses a single canonical storage key with strictly theme, density and sidebarOpen', () => {
    expect(LOCAL_PREFS_STORAGE_KEY).toBe('nav-local-prefs');
    expect(SITE_APPEARANCE_CACHE_KEY).toBe('nav-site-appearance');
    expect(DEFAULT_THEME).toBe('system');
    expect(DEFAULT_LOCAL_PREFERENCES).toEqual({
      theme: 'system',
      density: 'comfortable',
      sidebarOpen: true,
    });

    const serialized = serializeLocalPreferences({
      theme: 'dark',
      density: 'compact',
      sidebarOpen: false,
    });
    expect(Object.keys(JSON.parse(serialized)).sort()).toEqual(['density', 'sidebarOpen', 'theme']);
    expect(parseLocalPreferences(serialized)).toEqual({
      theme: 'dark',
      density: 'compact',
      sidebarOpen: false,
    });
  });

  it('falls back gracefully on missing, malformed or partial JSON', () => {
    expect(parseLocalPreferences(null)).toEqual(DEFAULT_LOCAL_PREFERENCES);
    expect(parseLocalPreferences('')).toEqual(DEFAULT_LOCAL_PREFERENCES);
    expect(parseLocalPreferences('{bad json')).toEqual(DEFAULT_LOCAL_PREFERENCES);
    expect(parseLocalPreferences('[]')).toEqual(DEFAULT_LOCAL_PREFERENCES);
    expect(parseLocalPreferences(JSON.stringify({ theme: 'invalid', density: 'compact' }))).toEqual(
      {
        theme: 'system',
        density: 'compact',
        sidebarOpen: true,
      },
    );
  });

  it('validates theme, density, palette and glass strength values', () => {
    expect(isTheme('light')).toBe(true);
    expect(isTheme('dark')).toBe(true);
    expect(isTheme('system')).toBe(true);
    expect(isTheme('auto')).toBe(false);

    expect(isViewDensity('comfortable')).toBe(true);
    expect(isViewDensity('compact')).toBe(true);
    expect(isViewDensity('dense')).toBe(false);

    expect(isPalette('emerald')).toBe(true);
    expect(isPalette('custom')).toBe(true);
    expect(isPalette('violet')).toBe(false);

    expect(DEFAULT_GLASS_STRENGTH).toBe('balanced');
    expect(GLASS_STRENGTH_OPTIONS.map((item) => item.id)).toEqual(['clear', 'balanced', 'frosted']);
    expect(isGlassStrength('clear')).toBe(true);
    expect(isGlassStrength('balanced')).toBe(true);
    expect(isGlassStrength('frosted')).toBe(true);
    expect(isGlassStrength('opaque')).toBe(false);
  });

  it('resolves system preference from operating system theme', () => {
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});

describe('site appearance cache and WCAG AA contrast rules', () => {
  it('parses and serializes read-only site appearance hydration cache safely', () => {
    const serialized = serializeSiteAppearanceCache({
      defaultPalette: 'custom',
      customPaletteColor: '#0284C7',
      bgBlur: 20,
      bgOverlayOpacity: 0.65,
      glassStrength: 'frosted',
    });
    expect(parseSiteAppearanceCache(serialized)).toEqual({
      defaultPalette: 'custom',
      customPaletteColor: '#0284c7',
      bgBlur: 20,
      bgOverlayOpacity: 0.65,
      glassStrength: 'frosted',
    });
    expect(parseSiteAppearanceCache('{not-json')).toEqual({
      defaultPalette: DEFAULT_PALETTE,
      customPaletteColor: DEFAULT_CUSTOM_PALETTE_COLOR,
      bgBlur: DEFAULT_BG_BLUR,
      bgOverlayOpacity: DEFAULT_BG_OVERLAY_OPACITY,
      glassStrength: DEFAULT_GLASS_STRENGTH,
    });
  });

  it('clamps and parses background overlay opacity and blur', () => {
    expect(clampBgOverlayOpacity(0.1)).toBe(MIN_BG_OVERLAY_OPACITY);
    expect(clampBgOverlayOpacity(1.2)).toBe(MAX_BG_OVERLAY_OPACITY);
    expect(clampBgOverlayOpacity(0.684)).toBe(0.68);
    expect(clampBgOverlayOpacity(Number.NaN)).toBe(DEFAULT_BG_OVERLAY_OPACITY);
    expect(parseBgOverlayOpacity(null)).toBe(DEFAULT_BG_OVERLAY_OPACITY);
    expect(parseBgOverlayOpacity('0.05')).toBe(MIN_BG_OVERLAY_OPACITY);
    expect(parseBgOverlayOpacity('99')).toBe(MAX_BG_OVERLAY_OPACITY);

    expect(clampBgBlur(-5)).toBe(MIN_BG_BLUR);
    expect(clampBgBlur(80)).toBe(MAX_BG_BLUR);
    expect(clampBgBlur(15.6)).toBe(16);
    expect(clampBgBlur(Number.NaN)).toBe(DEFAULT_BG_BLUR);
    expect(parseBgBlur(null)).toBe(DEFAULT_BG_BLUR);
    expect(parseBgBlur('24')).toBe(24);
    expect(parseBgBlur('99')).toBe(MAX_BG_BLUR);
  });

  it('ensures WCAG AA >= 4.5:1 contrast for all preset palettes against light/dark surfaces', () => {
    for (const option of PALETTE_OPTIONS) {
      expect(contrastRatio(option.light, '#f8fafc'), `${option.id} light`).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrastRatio(option.dark, '#0f172a'), `${option.id} dark`).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(
        contrastRatio(option.light, contrastTextForHex(option.light)),
        `${option.id} light fg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(option.dark, contrastTextForHex(option.dark)),
        `${option.id} dark fg`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('derives WCAG AA >= 4.5:1 tokens for all swatches and extreme hex colors', () => {
    expect(isValidHexColor('#abc')).toBe(true);
    expect(isValidHexColor('12ab34')).toBe(true);
    expect(isValidHexColor('zzzzzz')).toBe(false);
    expect(normalizeHexColor(' #F0A ')).toBe('#ff00aa');
    expect(normalizeHexColor('invalid')).toBe(DEFAULT_CUSTOM_PALETTE_COLOR);
    expect(contrastTextForHex('#fde047')).toBe('#0b0f19');
    expect(contrastTextForHex('#312e81')).toBe('#ffffff');

    const inputs = [
      ...CUSTOM_PALETTE_SWATCHES,
      '#000000',
      '#ffffff',
      '#fef08a',
      '#e2e8f0',
      '#1e1b4b',
      '#7c3aed',
      '#0284c7',
      '#ff00aa',
      '#808080',
    ];
    for (const hex of inputs) {
      const tokens = deriveCustomPaletteTokens(hex);
      expect(
        contrastRatio(tokens.lightPrimary, '#f8fafc'),
        `${hex} light vs bg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(tokens.lightPrimary, tokens.lightForeground),
        `${hex} light vs fg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(tokens.darkPrimary, '#0f172a'),
        `${hex} dark vs bg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(tokens.darkPrimary, tokens.darkForeground),
        `${hex} dark vs fg`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('resolves initial appearance from local prefs + cached site appearance and applies idempotently', () => {
    const customSnapshot = resolveInitialAppearance(
      reader({
        [LOCAL_PREFS_STORAGE_KEY]: JSON.stringify({
          theme: 'system',
          density: 'compact',
          sidebarOpen: false,
        }),
        [SITE_APPEARANCE_CACHE_KEY]: JSON.stringify({
          defaultPalette: 'custom',
          customPaletteColor: '#fef08a',
          bgOverlayOpacity: 0.5,
          bgBlur: 20,
          glassStrength: 'clear',
        }),
      }),
      true,
    );
    expect(customSnapshot.preference).toBe('system');
    expect(customSnapshot.resolvedTheme).toBe('dark');
    expect(customSnapshot.palette).toBe('custom');
    expect(customSnapshot.glassStrength).toBe('clear');
    expect(customSnapshot.bgOverlayOpacity).toBe(0.5);
    expect(customSnapshot.bgBlur).toBe(20);
    expect(
      contrastRatio(customSnapshot.customTokens!.lightPrimary, '#f8fafc'),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(customSnapshot.customTokens!.darkPrimary, '#0f172a'),
    ).toBeGreaterThanOrEqual(4.5);

    const classes = new Set<string>(['light']);
    const styles = new Map<string, string>();
    const dataset: Record<string, string> = {};
    const meta = { content: '' };
    const favicon = { href: '' };
    const target = {
      root: {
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
      },
      colorSchemeMeta: {
        setAttribute: (_name: string, value: string) => {
          meta.content = value;
        },
      },
      favicon: {
        setAttribute: (_name: string, value: string) => {
          favicon.href = value;
        },
      },
    };

    applyAppearanceToDocument(target, customSnapshot);
    expect([...classes]).toEqual(['dark']);
    expect(target.root.style.colorScheme).toBe('dark');
    expect(meta.content).toBe('light dark');
    expect(favicon.href).toBe('/hm-dark.svg?v=1');
    expect(dataset.palette).toBe('custom');
    expect(dataset.glass).toBe('clear');
    expect(styles.has('--custom-primary')).toBe(true);
    expect(styles.get('--bg-overlay-opacity')).toBe('0.5');
    expect(styles.get('--bg-blur')).toBe('20px');

    const presetSnapshot = resolveInitialAppearance(
      reader({
        [LOCAL_PREFS_STORAGE_KEY]: JSON.stringify({ theme: 'light' }),
        [SITE_APPEARANCE_CACHE_KEY]: JSON.stringify({ defaultPalette: 'emerald' }),
      }),
      false,
    );
    applyAppearanceToDocument(target, presetSnapshot);
    expect([...classes]).toEqual(['light']);
    expect(meta.content).toBe('light');
    expect(favicon.href).toBe('/hm-light.svg?v=1');
    expect(dataset.palette).toBe('emerald');
    expect(dataset.glass).toBe('balanced');
    expect(styles.has('--custom-primary')).toBe(false);
    expect(styles.get('--bg-overlay-opacity')).toBe('0.72');
    expect(styles.get('--bg-blur')).toBe('12px');
  });
});
