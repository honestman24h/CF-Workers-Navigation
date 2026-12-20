import type { AppEnv } from '../types';

import { Hono } from 'hono';
import { z } from 'zod';

import { MAX_SITE_SUBTITLE_LENGTH, MAX_SITE_TITLE_LENGTH } from '../../shared/settings';
import {
  isValidHexColor,
  MAX_BG_BLUR,
  MAX_BG_OVERLAY_OPACITY,
  MIN_BG_BLUR,
  MIN_BG_OVERLAY_OPACITY,
  normalizeHexColor,
} from '../../shared/theme';
import { handleServiceError, parseJson } from '../http';
import { getSettings, updateSettings } from '../settings';
import { isHttpUrl } from '../validation';

const settingsUpdateSchema = z
  .object({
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
    defaultCategoryVisibility: z.enum(['public', 'private']).optional(),
    defaultBookmarkVisibility: z.enum(['public', 'private']).optional(),
    faviconProxyEnabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field is required',
  });

const settingsRoutes = new Hono<AppEnv>();

settingsRoutes.get('/', async (c) => {
  return c.json(await getSettings(c.get('db')));
});

settingsRoutes.put('/', async (c) => {
  const body = await parseJson(c);
  if (!body.ok) {
    return body.response;
  }

  try {
    const input = settingsUpdateSchema.parse(body.body);
    return c.json(await updateSettings(c.get('db'), input));
  } catch (error) {
    return handleServiceError(c, error);
  }
});

export default settingsRoutes;
