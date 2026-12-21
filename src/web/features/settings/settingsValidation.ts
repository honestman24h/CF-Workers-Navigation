import type { Settings } from '@shared/api/types';

import {
  isHttpUrl,
  isValidHexColor,
  MAX_HTTP_URL_LENGTH,
  MAX_SITE_SUBTITLE_LENGTH,
  MAX_SITE_TITLE_LENGTH,
} from '@shared';

/** 校验合法的 HTTP(S) URL（复用 shared 跨端规则，与后端 httpUrlSchema 对齐）。 */
export function isValidHttpUrl(value: string, maxLength = MAX_HTTP_URL_LENGTH): boolean {
  return isHttpUrl(value, maxLength);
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
