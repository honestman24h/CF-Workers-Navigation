export type Theme = 'light' | 'dark' | 'system';
export type ResolvedTheme = Exclude<Theme, 'system'>;
export type ThemeStorageReader = (key: string) => string | null;

/** 浏览器本机显示覆盖偏好（仅存单一 localStorage JSON 键）。 */
export const LOCAL_PREFS_STORAGE_KEY = 'nav-local-prefs';

/** 服务端公开站点外观的首屏只读水合缓存（防止首帧主题色/玻璃档位闪烁）。 */
export const SITE_APPEARANCE_CACHE_KEY = 'nav-site-appearance';

export const DEFAULT_THEME: Theme = 'system';

export type PresetPalette = 'indigo' | 'emerald' | 'amber' | 'rose';
export type Palette = PresetPalette | 'custom';
export const DEFAULT_PALETTE: Palette = 'indigo';
export const DEFAULT_CUSTOM_PALETTE_COLOR = '#0369a1';
export const CUSTOM_PALETTE_SWATCHES = [
  '#0369a1',
  '#314e8a',
  '#1d6650',
  '#475569',
  '#925318',
  '#9c334b',
] as const;

export type PaletteOption = {
  readonly id: PresetPalette;
  readonly label: string;
  readonly light: string;
  readonly dark: string;
};

export const PALETTE_OPTIONS: readonly PaletteOption[] = [
  { id: 'indigo', label: '靛蓝晴空', light: '#314e8a', dark: '#8aa9de' },
  { id: 'emerald', label: '翡翠森语', light: '#1d6650', dark: '#6fc3a7' },
  { id: 'amber', label: '暖珀微光', light: '#925318', dark: '#dcae62' },
  { id: 'rose', label: '玫瑰暮霞', light: '#9c334b', dark: '#dc90a1' },
] as const;

export type GlassStrength = 'clear' | 'balanced' | 'frosted';
export const DEFAULT_GLASS_STRENGTH: GlassStrength = 'balanced';

export type GlassStrengthOption = {
  readonly id: GlassStrength;
  readonly label: string;
  readonly description: string;
};

export const GLASS_STRENGTH_OPTIONS: readonly GlassStrengthOption[] = [
  { id: 'clear', label: '通透', description: '轻薄高透，光感最强' },
  { id: 'balanced', label: '均衡', description: '通透与可读性的推荐平衡' },
  { id: 'frosted', label: '磨砂', description: '更强雾面与对比度保护' },
] as const;

export type ViewDensity = 'comfortable' | 'compact';
export const DEFAULT_VIEW_DENSITY: ViewDensity = 'comfortable';

export const DEFAULT_BG_OVERLAY_OPACITY = 0.72;
export const MIN_BG_OVERLAY_OPACITY = 0.25;
export const MAX_BG_OVERLAY_OPACITY = 0.95;

export const DEFAULT_BG_BLUR = 12;
export const MIN_BG_BLUR = 0;
export const MAX_BG_BLUR = 32;

export const DEFAULT_SIDEBAR_OPEN = true;

export type LocalPreferences = {
  theme: Theme;
  density: ViewDensity;
  sidebarOpen: boolean;
};

export const DEFAULT_LOCAL_PREFERENCES: LocalPreferences = {
  theme: DEFAULT_THEME,
  density: DEFAULT_VIEW_DENSITY,
  sidebarOpen: DEFAULT_SIDEBAR_OPEN,
};

export type SiteAppearanceCache = {
  defaultPalette: Palette;
  customPaletteColor: string;
  bgBlur: number;
  bgOverlayOpacity: number;
  glassStrength: GlassStrength;
};

export const DEFAULT_SITE_APPEARANCE_CACHE: SiteAppearanceCache = {
  defaultPalette: DEFAULT_PALETTE,
  customPaletteColor: DEFAULT_CUSTOM_PALETTE_COLOR,
  bgBlur: DEFAULT_BG_BLUR,
  bgOverlayOpacity: DEFAULT_BG_OVERLAY_OPACITY,
  glassStrength: DEFAULT_GLASS_STRENGTH,
};

const HEX_COLOR_RE = /^#?(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const LIGHT_SURFACE_HEX = '#f8fafc';
const DARK_SURFACE_HEX = '#0f172a';
const DARK_FG_HEX = '#0b0f19';

export function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function isPalette(value: unknown): value is Palette {
  return (
    value === 'indigo' ||
    value === 'emerald' ||
    value === 'amber' ||
    value === 'rose' ||
    value === 'custom'
  );
}

export function isGlassStrength(value: unknown): value is GlassStrength {
  return value === 'clear' || value === 'balanced' || value === 'frosted';
}

export function isViewDensity(value: unknown): value is ViewDensity {
  return value === 'comfortable' || value === 'compact';
}

export function normalizeViewDensity(
  value: unknown,
  fallback: ViewDensity = DEFAULT_VIEW_DENSITY,
): ViewDensity {
  return isViewDensity(value) ? value : fallback;
}

export function isValidHexColor(value: string | null | undefined): boolean {
  if (!value) return false;
  return HEX_COLOR_RE.test(value.trim());
}

export function normalizeHexColor(
  value: string | null | undefined,
  fallback = DEFAULT_CUSTOM_PALETTE_COLOR,
): string {
  if (!value) return fallback;
  const trimmed = value.trim();
  if (!HEX_COLOR_RE.test(trimmed)) return fallback;
  const raw = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  const expanded =
    raw.length === 3
      ? raw
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : raw;
  return `#${expanded.toLowerCase()}`;
}

export function parseLocalPreferences(raw: string | null | undefined): LocalPreferences {
  if (!raw) return { ...DEFAULT_LOCAL_PREFERENCES };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_LOCAL_PREFERENCES };
    }
    const record = parsed as Record<string, unknown>;
    return {
      theme: isTheme(record.theme) ? record.theme : DEFAULT_THEME,
      density: isViewDensity(record.density) ? record.density : DEFAULT_VIEW_DENSITY,
      sidebarOpen:
        typeof record.sidebarOpen === 'boolean' ? record.sidebarOpen : DEFAULT_SIDEBAR_OPEN,
    };
  } catch {
    return { ...DEFAULT_LOCAL_PREFERENCES };
  }
}

export function serializeLocalPreferences(prefs: LocalPreferences): string {
  return JSON.stringify({
    theme: isTheme(prefs.theme) ? prefs.theme : DEFAULT_THEME,
    density: isViewDensity(prefs.density) ? prefs.density : DEFAULT_VIEW_DENSITY,
    sidebarOpen: typeof prefs.sidebarOpen === 'boolean' ? prefs.sidebarOpen : DEFAULT_SIDEBAR_OPEN,
  });
}

export function parseSiteAppearanceCache(raw: string | null | undefined): SiteAppearanceCache {
  if (!raw) return { ...DEFAULT_SITE_APPEARANCE_CACHE };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_SITE_APPEARANCE_CACHE };
    }
    const record = parsed as Record<string, unknown>;
    return {
      defaultPalette: isPalette(record.defaultPalette) ? record.defaultPalette : DEFAULT_PALETTE,
      customPaletteColor:
        typeof record.customPaletteColor === 'string'
          ? normalizeHexColor(record.customPaletteColor)
          : DEFAULT_CUSTOM_PALETTE_COLOR,
      bgBlur:
        typeof record.bgBlur === 'number'
          ? clampBgBlur(record.bgBlur)
          : parseBgBlur(typeof record.bgBlur === 'string' ? record.bgBlur : null),
      bgOverlayOpacity:
        typeof record.bgOverlayOpacity === 'number'
          ? clampBgOverlayOpacity(record.bgOverlayOpacity)
          : parseBgOverlayOpacity(
              typeof record.bgOverlayOpacity === 'string' ? record.bgOverlayOpacity : null,
            ),
      glassStrength: isGlassStrength(record.glassStrength)
        ? record.glassStrength
        : DEFAULT_GLASS_STRENGTH,
    };
  } catch {
    return { ...DEFAULT_SITE_APPEARANCE_CACHE };
  }
}

export function serializeSiteAppearanceCache(cache: SiteAppearanceCache): string {
  return JSON.stringify({
    defaultPalette: isPalette(cache.defaultPalette) ? cache.defaultPalette : DEFAULT_PALETTE,
    customPaletteColor: normalizeHexColor(cache.customPaletteColor),
    bgBlur: clampBgBlur(cache.bgBlur),
    bgOverlayOpacity: clampBgOverlayOpacity(cache.bgOverlayOpacity),
    glassStrength: isGlassStrength(cache.glassStrength)
      ? cache.glassStrength
      : DEFAULT_GLASS_STRENGTH,
  });
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = normalizeHexColor(hex);
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clampByte(r), clampByte(g), clampByte(b)]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('')}`;
}

function mixHex(hexA: string, hexB: string, ratio: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, ratio));
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

function relativeLuminance(hex: string): number {
  const linearize = (channel: number) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function contrastTextForHex(hex: string): '#ffffff' | '#0b0f19' {
  const whiteContrast = contrastRatio(hex, '#ffffff');
  const darkContrast = contrastRatio(hex, DARK_FG_HEX);
  return darkContrast > whiteContrast ? DARK_FG_HEX : '#ffffff';
}

export type CustomPaletteTokens = {
  lightPrimary: string;
  lightHover: string;
  lightForeground: '#ffffff' | '#0b0f19';
  darkPrimary: string;
  darkHover: string;
  darkForeground: '#ffffff' | '#0b0f19';
};

/**
 * 按 WCAG AA (>= 4.5:1) 从任意 Hex 派生浅色与深色主色 Token：
 * - lightPrimary 对 #f8fafc 背景及自身前景色均 >= 4.5:1
 * - darkPrimary 对 #0f172a 背景及自身前景色均 >= 4.5:1
 */
export function deriveCustomPaletteTokens(rawHex: string): CustomPaletteTokens {
  const base = normalizeHexColor(rawHex);

  let lightPrimary = base;
  for (let i = 0; i < 20; i += 1) {
    const fg = contrastTextForHex(lightPrimary);
    if (
      contrastRatio(lightPrimary, LIGHT_SURFACE_HEX) >= 4.5 &&
      contrastRatio(lightPrimary, fg) >= 4.5
    ) {
      break;
    }
    lightPrimary = mixHex(lightPrimary, '#000000', 0.14);
  }
  const lightHover = mixHex(lightPrimary, '#000000', 0.14);
  const lightForeground = contrastTextForHex(lightPrimary);

  let darkPrimary = base;
  for (let i = 0; i < 20; i += 1) {
    const fg = contrastTextForHex(darkPrimary);
    if (
      contrastRatio(darkPrimary, DARK_SURFACE_HEX) >= 4.5 &&
      contrastRatio(darkPrimary, fg) >= 4.5
    ) {
      break;
    }
    darkPrimary = mixHex(darkPrimary, '#ffffff', 0.14);
  }
  const darkHover = mixHex(darkPrimary, '#000000', 0.12);
  const darkForeground = contrastTextForHex(darkPrimary);

  return {
    lightPrimary,
    lightHover,
    lightForeground,
    darkPrimary,
    darkHover,
    darkForeground,
  };
}

export function clampBgOverlayOpacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_BG_OVERLAY_OPACITY;
  const clamped = Math.min(MAX_BG_OVERLAY_OPACITY, Math.max(MIN_BG_OVERLAY_OPACITY, value));
  return Math.round(clamped * 100) / 100;
}

export function parseBgOverlayOpacity(value: string | null | undefined): number {
  if (value === null || value === undefined || value.trim() === '') {
    return DEFAULT_BG_OVERLAY_OPACITY;
  }
  const parsed = Number(value);
  return clampBgOverlayOpacity(parsed);
}

export function clampBgBlur(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_BG_BLUR;
  return Math.round(Math.min(MAX_BG_BLUR, Math.max(MIN_BG_BLUR, value)));
}

export function parseBgBlur(value: string | null | undefined): number {
  if (value === null || value === undefined || value.trim() === '') {
    return DEFAULT_BG_BLUR;
  }
  const parsed = Number(value);
  return clampBgBlur(parsed);
}

export function resolveTheme(theme: Theme, prefersDark: boolean): ResolvedTheme {
  if (theme === 'system') return prefersDark ? 'dark' : 'light';
  return theme;
}

export type AppearanceSnapshot = {
  preference: Theme;
  resolvedTheme: ResolvedTheme;
  palette: Palette;
  customTokens: CustomPaletteTokens | null;
  bgOverlayOpacity: number;
  bgBlur: number;
  glassStrength: GlassStrength;
};

export type AppearanceDomTarget = {
  root: {
    classList: { add: (...tokens: string[]) => void; remove: (...tokens: string[]) => void };
    dataset: Record<string, string | undefined>;
    style: {
      colorScheme: string;
      setProperty: (property: string, value: string) => void;
      removeProperty: (property: string) => unknown;
    };
  };
  colorSchemeMeta?: { setAttribute: (name: string, value: string) => void } | null;
  favicon?: { setAttribute: (name: string, value: string) => void } | null;
};

const CUSTOM_PALETTE_CSS_VARS = [
  '--custom-primary',
  '--custom-primary-hover',
  '--custom-primary-fg',
  '--custom-primary-dark',
  '--custom-primary-dark-hover',
  '--custom-primary-dark-fg',
] as const;

/** 从单一本机偏好键与站点外观缓存解析完整的首屏外观快照。 */
export function resolveInitialAppearance(
  read: ThemeStorageReader,
  prefersDark: boolean,
): AppearanceSnapshot {
  const localPrefs = parseLocalPreferences(read(LOCAL_PREFS_STORAGE_KEY));
  const siteCache = parseSiteAppearanceCache(read(SITE_APPEARANCE_CACHE_KEY));
  const preference = localPrefs.theme;
  const resolvedTheme = resolveTheme(preference, prefersDark);
  const palette = siteCache.defaultPalette;
  const customTokens =
    palette === 'custom' ? deriveCustomPaletteTokens(siteCache.customPaletteColor) : null;
  return {
    preference,
    resolvedTheme,
    palette,
    customTokens,
    bgOverlayOpacity: siteCache.bgOverlayOpacity,
    bgBlur: siteCache.bgBlur,
    glassStrength: siteCache.glassStrength,
  };
}

/** 将外观快照幂等应用到文档根元素、color-scheme meta 与站点图标。首屏脚本与运行时共用。 */
export function applyAppearanceToDocument(
  target: AppearanceDomTarget,
  snapshot: AppearanceSnapshot,
) {
  const { root, colorSchemeMeta, favicon } = target;
  colorSchemeMeta?.setAttribute(
    'content',
    snapshot.preference === 'system' ? 'light dark' : snapshot.preference,
  );
  root.classList.remove('dark', 'light');
  root.classList.add(snapshot.resolvedTheme);
  root.style.colorScheme = snapshot.resolvedTheme;
  root.dataset.palette = snapshot.palette;
  root.dataset.glass = snapshot.glassStrength;
  if (snapshot.palette === 'custom' && snapshot.customTokens) {
    const tokens = snapshot.customTokens;
    root.style.setProperty('--custom-primary', tokens.lightPrimary);
    root.style.setProperty('--custom-primary-hover', tokens.lightHover);
    root.style.setProperty('--custom-primary-fg', tokens.lightForeground);
    root.style.setProperty('--custom-primary-dark', tokens.darkPrimary);
    root.style.setProperty('--custom-primary-dark-hover', tokens.darkHover);
    root.style.setProperty('--custom-primary-dark-fg', tokens.darkForeground);
  } else {
    for (const key of CUSTOM_PALETTE_CSS_VARS) {
      root.style.removeProperty(key);
    }
  }
  root.style.setProperty(
    '--bg-overlay-opacity',
    String(clampBgOverlayOpacity(snapshot.bgOverlayOpacity)),
  );
  root.style.setProperty('--bg-blur', `${clampBgBlur(snapshot.bgBlur)}px`);
  favicon?.setAttribute('href', `/hm-${snapshot.resolvedTheme}.svg?v=1`);
}
