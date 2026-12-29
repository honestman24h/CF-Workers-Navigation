import type { Bookmark, BookmarkInput } from '@shared/api/types';
import type { ApiErrorShape } from '@shared/errors';

import type { ExtensionConfig, ExtensionEnvironment } from './browser';

import { ENDPOINTS, joinUrl } from '@shared/api/endpoints';

const REQUEST_TIMEOUT_MS = 10_000;

export type ApiCallResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code?: string; message: string };

type RequestEnv = Pick<ExtensionEnvironment, 'fetch' | 'setTimeout' | 'clearTimeout'>;

async function readJsonSafely<T>(response: Response): Promise<T | null> {
  const contentType = response.headers.get('Content-Type') ?? '';
  if (!contentType.includes('application/json')) return null;
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

async function fetchWithTimeout(
  env: RequestEnv,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = env.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await env.fetch(url, {
      ...init,
      credentials: 'omit',
      signal: controller.signal,
    });
  } finally {
    env.clearTimeout(timer);
  }
}

export async function verifyConnection(
  env: RequestEnv,
  config: ExtensionConfig,
): Promise<ApiCallResult<{ ok: true }>> {
  let response: Response;
  try {
    response = await fetchWithTimeout(env, joinUrl(config.siteUrl, ENDPOINTS.authMe), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.token}`,
      },
    });
  } catch {
    return {
      ok: false,
      status: 0,
      message: '无法连接到导航站或请求超时，请检查站点地址与网络连接',
    };
  }

  if (response.ok) {
    const body = await readJsonSafely<{ ok?: unknown }>(response);
    if (body && body.ok === true) {
      return { ok: true, data: { ok: true } };
    }
    return {
      ok: false,
      status: response.status,
      message: '目标地址不是有效的导航站 API，请检查站点地址',
    };
  }

  const shape = await readJsonSafely<ApiErrorShape>(response);
  if (response.status === 401) {
    return {
      ok: false,
      status: 401,
      code: shape?.error?.code,
      message: '扩展令牌无效或已被撤销，请检查后重试',
    };
  }
  if (response.status === 403) {
    return {
      ok: false,
      status: 403,
      code: shape?.error?.code,
      message: '当前站点拒绝了此请求，请确认服务端版本与扩展令牌配置',
    };
  }

  return {
    ok: false,
    status: response.status,
    code: shape?.error?.code,
    message: shape?.error?.message || `连接校验失败（HTTP ${response.status}）`,
  };
}

export async function submitBookmark(
  env: RequestEnv,
  config: ExtensionConfig,
  input: Pick<BookmarkInput, 'title' | 'url' | 'description' | 'iconUrl' | 'visibility'>,
): Promise<ApiCallResult<Bookmark>> {
  const payload: Record<string, string> = {
    title: input.title,
    url: input.url,
  };
  if (typeof input.description === 'string' && input.description.length > 0) {
    payload.description = input.description;
  }
  if (typeof input.iconUrl === 'string' && input.iconUrl.length > 0) {
    payload.iconUrl = input.iconUrl;
  }
  if (input.visibility === 'public' || input.visibility === 'private') {
    payload.visibility = input.visibility;
  }

  let response: Response;
  try {
    response = await fetchWithTimeout(env, joinUrl(config.siteUrl, ENDPOINTS.bookmarks), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      message: '网络异常或服务超时，已保留输入，请稍后重试',
    };
  }

  if (response.ok) {
    const bookmark = await readJsonSafely<Bookmark>(response);
    if (bookmark && typeof bookmark.id === 'number') {
      return { ok: true, data: bookmark };
    }
    return {
      ok: false,
      status: response.status,
      message: '服务端返回格式异常，请稍后重试',
    };
  }

  const shape = (await readJsonSafely<ApiErrorShape>(response)) ?? {};
  if (response.status === 409) {
    return {
      ok: false,
      status: 409,
      code: shape.error?.code ?? 'conflict',
      message: shape.error?.message || '未分类中已存在该网址',
    };
  }
  if (response.status === 401) {
    return {
      ok: false,
      status: 401,
      code: shape.error?.code ?? 'unauthorized',
      message: '扩展令牌已失效，请重新配置',
    };
  }
  if (response.status === 400) {
    return {
      ok: false,
      status: 400,
      code: shape.error?.code ?? 'validation_error',
      message: shape.error?.message || '标题、网址、描述或图标地址格式无效，请检查后重试',
    };
  }

  return {
    ok: false,
    status: response.status,
    code: shape.error?.code,
    message: shape.error?.message || `添加失败（HTTP ${response.status}），已保留输入`,
  };
}
