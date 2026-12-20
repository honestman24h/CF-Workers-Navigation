import type { Settings } from '@shared/api/types';

import { DEFAULT_SETTINGS } from '@shared';
import { describe, expect, it } from 'vitest';

import { isValidHttpUrl, validateSiteSettingsDraft } from '@/features/settings/settingsValidation';

function makeValidDraft(overrides: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...overrides,
  };
}

describe('isValidHttpUrl', () => {
  it('仅接受无控制字符且在长度限制内的 HTTP/HTTPS 网址', () => {
    expect(isValidHttpUrl('https://example.com/path?a=1')).toBe(true);
    expect(isValidHttpUrl('http://example.com')).toBe(true);
    expect(isValidHttpUrl('')).toBe(false);
    expect(isValidHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isValidHttpUrl('data:image/png;base64,abc')).toBe(false);
    expect(isValidHttpUrl('https://example.com/\nnewline')).toBe(false);
    expect(isValidHttpUrl('https://example.com/\x7fdel')).toBe(false);
    expect(isValidHttpUrl(`https://example.com/${'a'.repeat(2040)}`)).toBe(false);
  });
});

describe('validateSiteSettingsDraft', () => {
  it('有效设置返回 null', () => {
    expect(validateSiteSettingsDraft(makeValidDraft())).toBeNull();
  });

  it('校验站点标题与简介长度', () => {
    expect(validateSiteSettingsDraft(makeValidDraft({ siteTitle: '   ' }))).toMatchObject({
      field: 'site-title',
    });
    expect(validateSiteSettingsDraft(makeValidDraft({ siteTitle: 'a'.repeat(61) }))).toMatchObject({
      field: 'site-title',
    });
    expect(
      validateSiteSettingsDraft(makeValidDraft({ siteSubtitle: 'b'.repeat(141) })),
    ).toMatchObject({ field: 'site-subtitle' });
  });

  it('校验自定义主色 Hex 与背景图片网址', () => {
    expect(
      validateSiteSettingsDraft(
        makeValidDraft({ defaultPalette: 'custom', customPaletteColor: 'invalid' }),
      ),
    ).toMatchObject({ field: 'site-custom-palette-hex' });
    expect(
      validateSiteSettingsDraft(makeValidDraft({ backgroundImageUrl: 'javascript:alert(1)' })),
    ).toMatchObject({ field: 'background-url' });
  });
});
