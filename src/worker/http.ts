import type { Context } from 'hono';

import type { AppEnv } from './types';

import { z } from 'zod';

import { jsonError } from './errors';
import { ServiceError } from './services/errors';

export async function parseJson(c: Context<AppEnv>) {
  const contentType = c.req.header('Content-Type') ?? '';
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return {
      ok: false as const,
      response: jsonError(c, 415, 'validation_error', 'Content-Type must be application/json'),
    };
  }
  try {
    return { ok: true as const, body: (await c.req.json()) as unknown };
  } catch {
    return { ok: false as const, response: jsonError(c, 400, 'validation_error', 'Invalid JSON') };
  }
}

export function handleServiceError(c: Context<AppEnv>, error: unknown): Response {
  if (error instanceof ServiceError) return jsonError(c, error.status, error.code, error.message);
  throw error;
}

export const idParamSchema = z.coerce.number().int().positive();
