import type { ApiErrorShape } from '../errors';

import type {
  ApiToken,
  AuthSession,
  Bookmark,
  BookmarkBatchRequest,
  BookmarkBatchResponse,
  BookmarkInput,
  Category,
  CategoryInput,
  CreateApiTokenResponse,
  FaviconPreview,
  MetadataPreview,
  RotateApiTokenResponse,
  Settings,
  SnapshotPayload,
} from './types';

import { ENDPOINTS, buildQuery, joinUrl } from './endpoints';

export interface ClientOptions {
  baseUrl?: string;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(options: ClientOptions, path: string, init?: RequestInit): Promise<T> {
  init?.signal?.throwIfAborted();
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  const response = await (options.fetch ?? globalThis.fetch)(joinUrl(options.baseUrl ?? '', path), {
    ...init,
    headers,
  });
  const contentType = response.headers.get('Content-Type') ?? '';
  const body = contentType.includes('application/json')
    ? ((await response.json()) as T | ApiErrorShape)
    : null;
  if (!response.ok) {
    const shape = (body ?? {}) as ApiErrorShape;
    throw new ApiError(
      response.status,
      shape.error?.message ?? 'Request failed',
      shape.error?.code,
    );
  }
  init?.signal?.throwIfAborted();
  return body as T;
}

export interface ApiClient {
  login(password: string, persistent?: boolean): Promise<void>;
  logout(): Promise<void>;
  me(signal?: AbortSignal): Promise<{ ok: true }>;
  getAuthSessions(signal?: AbortSignal): Promise<AuthSession[]>;
  revokeAuthSession(id: string): Promise<void>;
  revokeOtherAuthSessions(): Promise<void>;
  getApiTokens(signal?: AbortSignal): Promise<ApiToken[]>;
  createApiToken(name: string): Promise<CreateApiTokenResponse>;
  renameApiToken(id: string, name: string): Promise<ApiToken>;
  rotateApiToken(id: string): Promise<RotateApiTokenResponse>;
  revokeApiToken(id: string): Promise<void>;
  getSnapshot(signal?: AbortSignal): Promise<SnapshotPayload>;
  createCategory(input: CategoryInput): Promise<Category>;
  updateCategory(id: number, input: Partial<CategoryInput>): Promise<Category>;
  deleteCategory(id: number): Promise<void>;
  reorderCategories(ids: number[]): Promise<void>;
  getMetadata(url: string, signal?: AbortSignal): Promise<MetadataPreview>;
  getFavicon(url: string, signal?: AbortSignal): Promise<FaviconPreview>;
  getSettings(signal?: AbortSignal): Promise<Settings>;
  updateSettings(input: Partial<Settings>): Promise<Settings>;
  createBookmark(input: BookmarkInput): Promise<Bookmark>;
  updateBookmark(id: number, input: Partial<BookmarkInput>): Promise<Bookmark>;
  reorderBookmarks(ids: number[]): Promise<void>;
  reorderPinnedBookmarks(ids: number[]): Promise<void>;
  batchBookmarks<T extends BookmarkBatchRequest>(payload: T): Promise<BookmarkBatchResponse<T>>;
  deleteBookmark(id: number): Promise<void>;
}

export function createApiClient(options: ClientOptions): ApiClient {
  return {
    login(password, persistent) {
      return request<void>(options, ENDPOINTS.authLogin, {
        method: 'POST',
        body: JSON.stringify({ password, persistent: Boolean(persistent) }),
      });
    },
    logout() {
      return request<void>(options, ENDPOINTS.authLogout, { method: 'POST' });
    },
    me(signal) {
      return request<{ ok: true }>(options, ENDPOINTS.authMe, { signal });
    },
    getAuthSessions(signal) {
      return request(options, ENDPOINTS.authSessions, { signal });
    },
    revokeAuthSession(id) {
      return request<void>(options, `${ENDPOINTS.authSessions}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },
    revokeOtherAuthSessions() {
      return request<void>(options, ENDPOINTS.authSessions, { method: 'DELETE' });
    },
    getApiTokens(signal) {
      return request<ApiToken[]>(options, ENDPOINTS.authTokens, { signal });
    },
    createApiToken(name) {
      return request<CreateApiTokenResponse>(options, ENDPOINTS.authTokens, {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
    },
    renameApiToken(id, name) {
      return request<ApiToken>(options, `${ENDPOINTS.authTokens}/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ name }),
      });
    },
    rotateApiToken(id) {
      return request<RotateApiTokenResponse>(
        options,
        `${ENDPOINTS.authTokens}/${encodeURIComponent(id)}/rotate`,
        {
          method: 'POST',
        },
      );
    },
    revokeApiToken(id) {
      return request<void>(options, `${ENDPOINTS.authTokens}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    },
    getSnapshot(signal) {
      return request<SnapshotPayload>(options, ENDPOINTS.snapshot, { signal });
    },
    createCategory(input) {
      return request<Category>(options, ENDPOINTS.categories, {
        method: 'POST',
        body: JSON.stringify(input),
      });
    },
    updateCategory(id, input) {
      return request<Category>(options, `${ENDPOINTS.categories}/${id}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      });
    },
    deleteCategory(id) {
      return request<void>(options, `${ENDPOINTS.categories}/${id}`, { method: 'DELETE' });
    },
    reorderCategories(ids) {
      return request<void>(options, ENDPOINTS.categoriesReorder, {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
    },
    getMetadata(url, signal) {
      return request<MetadataPreview>(
        options,
        `${ENDPOINTS.bookmarksMetadata}${buildQuery({ url })}`,
        { signal },
      );
    },
    getFavicon(url, signal) {
      return request<FaviconPreview>(
        options,
        `${ENDPOINTS.bookmarksFavicon}${buildQuery({ url })}`,
        { signal },
      );
    },
    getSettings(signal) {
      return request<Settings>(options, ENDPOINTS.settings, { signal });
    },
    updateSettings(input) {
      return request<Settings>(options, ENDPOINTS.settings, {
        method: 'PUT',
        body: JSON.stringify(input),
      });
    },
    createBookmark(input) {
      return request<Bookmark>(options, ENDPOINTS.bookmarks, {
        method: 'POST',
        body: JSON.stringify(input),
      });
    },
    updateBookmark(id, input) {
      return request<Bookmark>(options, `${ENDPOINTS.bookmarks}/${id}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      });
    },
    reorderBookmarks(ids) {
      return request<void>(options, ENDPOINTS.bookmarksReorder, {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
    },
    reorderPinnedBookmarks(ids) {
      return request<void>(options, ENDPOINTS.bookmarksPinnedReorder, {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
    },
    batchBookmarks<T extends BookmarkBatchRequest>(payload: T) {
      return request<BookmarkBatchResponse<T>>(options, ENDPOINTS.bookmarksBatch, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    deleteBookmark(id) {
      return request<void>(options, `${ENDPOINTS.bookmarks}/${id}`, { method: 'DELETE' });
    },
  };
}
