import type { AppEnv } from '../types';

import { Hono } from 'hono';
import { z } from 'zod';

import { BOOKMARK_BATCH_MAX_IDS } from '../../shared/api/types';
import { handleServiceError, idParamSchema, parseJson } from '../http';
import { batchBookmarks } from '../services/bookmark-batch';
import {
  createBookmark,
  deleteBookmark,
  previewBookmarkFavicon,
  previewBookmarkMetadata,
  reorderBookmarks,
  reorderPinnedBookmarks,
  updateBookmark,
} from '../services/bookmarks';
import { httpUrlSchema } from '../validation';

const bookmarkInputSchema = z.object({
  visibility: z.enum(['public', 'private']).optional(),
  title: z.string().trim().min(1).max(200),
  url: httpUrlSchema(2048),
  description: z.string().max(2000).nullable().optional(),
  iconUrl: httpUrlSchema(2048).nullable().optional(),
  categoryId: z.number().int().positive().nullable().optional(),
  pinned: z.boolean().optional(),
});

const bookmarkUpdateSchema = bookmarkInputSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'At least one field is required' });

const metadataQuerySchema = httpUrlSchema(2048);

const reorderSchema = z.object({
  ids: z.array(z.number().int().positive()).max(500),
});

const pinnedReorderSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(500),
});

const batchIdsSchema = z.array(z.number().int().positive()).min(1).max(BOOKMARK_BATCH_MAX_IDS);

const bookmarkBatchSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('move'),
    ids: batchIdsSchema,
    categoryId: z.number().int().positive().nullable(),
  }),
  z.object({
    action: z.literal('visibility'),
    ids: batchIdsSchema,
    visibility: z.enum(['public', 'private']),
  }),
  z.object({
    action: z.literal('pin'),
    ids: batchIdsSchema,
  }),
  z.object({
    action: z.literal('unpin'),
    ids: batchIdsSchema,
  }),
  z.object({
    action: z.literal('delete'),
    ids: batchIdsSchema,
  }),
]);

const bookmarksRoutes = new Hono<AppEnv>();

bookmarksRoutes.get('/metadata', async (c) => {
  const url = metadataQuerySchema.parse(c.req.query('url'));
  return c.json(await previewBookmarkMetadata(c.get('db'), url, c.get('iconSigner')));
});

bookmarksRoutes.get('/favicon', async (c) => {
  const url = metadataQuerySchema.parse(c.req.query('url'));
  return c.json(await previewBookmarkFavicon(c.get('db'), url, c.get('iconSigner')));
});

bookmarksRoutes.post('/', async (c) => {
  const body = await parseJson(c);
  if (!body.ok) return body.response;
  try {
    const input = bookmarkInputSchema.parse(body.body);
    return c.json(await createBookmark(c.get('db'), input, c.get('iconSigner')), 201);
  } catch (error) {
    return handleServiceError(c, error);
  }
});

bookmarksRoutes.post('/reorder', async (c) => {
  const body = await parseJson(c);
  if (!body.ok) return body.response;
  try {
    const input = reorderSchema.parse(body.body);
    await reorderBookmarks(c.get('db'), input.ids);
    return c.body(null, 204);
  } catch (error) {
    return handleServiceError(c, error);
  }
});

bookmarksRoutes.post('/pinned/reorder', async (c) => {
  const body = await parseJson(c);
  if (!body.ok) return body.response;
  try {
    const input = pinnedReorderSchema.parse(body.body);
    await reorderPinnedBookmarks(c.get('db'), input.ids);
    return c.body(null, 204);
  } catch (error) {
    return handleServiceError(c, error);
  }
});

bookmarksRoutes.post('/batch', async (c) => {
  const body = await parseJson(c);
  if (!body.ok) return body.response;
  try {
    const input = bookmarkBatchSchema.parse(body.body);
    return c.json(await batchBookmarks(c.get('db'), input));
  } catch (error) {
    return handleServiceError(c, error);
  }
});

bookmarksRoutes.put('/:id', async (c) => {
  const body = await parseJson(c);
  if (!body.ok) return body.response;
  try {
    const id = idParamSchema.parse(c.req.param('id'));
    const input = bookmarkUpdateSchema.parse(body.body);
    return c.json(await updateBookmark(c.get('db'), id, input, c.get('iconSigner')));
  } catch (error) {
    return handleServiceError(c, error);
  }
});

bookmarksRoutes.delete('/:id', async (c) => {
  try {
    await deleteBookmark(c.get('db'), idParamSchema.parse(c.req.param('id')));
    return c.body(null, 204);
  } catch (error) {
    return handleServiceError(c, error);
  }
});

export default bookmarksRoutes;
