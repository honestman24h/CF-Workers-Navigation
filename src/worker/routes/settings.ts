import type { AppEnv } from '../types';

import { Hono } from 'hono';
import { z } from 'zod';

import { handleServiceError, parseJson } from '../http';
import { getSettings, updateSettings } from '../settings';
import { httpUrlSchema, isHttpUrl } from '../validation';

const settingsUpdateSchema = z
  .object({
    defaultCategoryVisibility: z.enum(['public', 'private']).optional(),
    defaultBookmarkVisibility: z.enum(['public', 'private']).optional(),
    faviconProxyUrl: httpUrlSchema(2048)
      .refine((value) => value.includes('{domain}'), 'URL must contain {domain} placeholder')
      .optional(),
    faviconProxyEnabled: z.boolean().optional(),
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
