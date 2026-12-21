import type { Bookmark, BookmarkInput } from '@shared/api/types';
import type { ApiErrorShape } from '@shared/errors';

import type { ExtensionEnvironment } from './browser';

import { ENDPOINTS, joinUrl } from '@shared/api/endpoints';

export type ApiCallResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code?: string; message: string };

async function readJsonSafely<T>(response: Response): Promise<T | null> {
  const contentType = response.headers.get('Content-Type') ?? '';
  if (!contentType.includes('application/json')) return null;
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export async function verifyConnection(
  env: Pick<ExtensionEnvironment, 'fetch'>,
  siteUrl: string,
  token: string,
): Promise<ApiCallResult<{ ok: true }>> {
  let response: Response;
  try {
    response = await env.fetch(joinUrl(siteUrl, ENDPOINTS.authMe), {
      method: 'GET',
      credentials: 'omit',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  } catch {
    return {
      ok: false,
      status: 0,
      message: '无法连接到导航站，请检查站点地址与网络连接',
    };
  }

  if (response.ok) {
    return { ok: true, data: { ok: true } };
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
  env: Pick<ExtensionEnvironment, 'fetch'>,
  siteUrl: string,
  token: string,
  input: Pick<BookmarkInput, 'title' | 'url'>,
): Promise<ApiCallResult<Bookmark>> {
  let response: Response;
  try {
    response = await env.fetch(joinUrl(siteUrl, ENDPOINTS.bookmarks), {
      method: 'POST',
      credentials: 'omit',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: input.title,
        url: input.url,
      }),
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
    if (bookmark) {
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
      message: shape.error?.message || '标题或网址格式无效，请检查后重试',
    };
  }

  return {
    ok: false,
    status: response.status,
    code: shape.error?.code,
    message: shape.error?.message || `添加失败（HTTP ${response.status}），已保留输入`,
  };
}
