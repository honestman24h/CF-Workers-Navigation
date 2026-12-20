import type { AppEnv } from '../types';

import { Hono } from 'hono';

import { handleServiceError, parseJson } from '../http';
import { getSettings, settingsFieldsSchema, updateSettings } from '../settings';

const settingsUpdateSchema = settingsFieldsSchema.refine((value) => Object.keys(value).length > 0, {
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
