import type { Settings } from '@shared/api/types';

import { isValidHexColor, MAX_SITE_SUBTITLE_LENGTH, MAX_SITE_TITLE_LENGTH } from '@shared';

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** 校验合法的 HTTP(S) URL（与后端 httpUrlSchema 对齐）。 */
export function isValidHttpUrl(value: string, maxLength = 2048): boolean {
  if (!value || value.length > maxLength || hasControlChar(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 校验站点个性化设置草稿，返回首个需要修正的字段 ID 与提示文案。 */
export function validateSiteSettingsDraft(
  draft: Settings,
): { field: string; message: string } | null {
  const title = draft.siteTitle.trim();
  if (!title) {
    return { field: 'site-title', message: '请填写站点名称' };
  }
  if (title.length > MAX_SITE_TITLE_LENGTH) {
    return { field: 'site-title', message: `站点名称最多 ${MAX_SITE_TITLE_LENGTH} 个字符` };
  }
  if (draft.siteSubtitle.trim().length > MAX_SITE_SUBTITLE_LENGTH) {
    return {
      field: 'site-subtitle',
      message: `站点简介最多 ${MAX_SITE_SUBTITLE_LENGTH} 个字符`,
    };
  }
  if (draft.defaultPalette === 'custom' && !isValidHexColor(draft.customPaletteColor)) {
    return {
      field: 'site-custom-palette-hex',
      message: '请输入有效的 3 位或 6 位 Hex 颜色值（如 #0369a1）',
    };
  }
  if (draft.backgroundImageUrl.trim() && !isValidHttpUrl(draft.backgroundImageUrl.trim())) {
    return {
      field: 'background-url',
      message: '请输入有效的 HTTP 或 HTTPS 图片网址（最多 2048 字符）',
    };
  }
  return null;
}
