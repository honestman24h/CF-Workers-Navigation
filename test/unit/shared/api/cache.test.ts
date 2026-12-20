import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createApiClient, invalidateApiReadCaches, setApiCacheScope } from '@shared/api/client';

const EMPTY_SNAPSHOT = {
  authed: false,
  persistent: false,
  settings: { backgroundImageUrl: '', backgroundImageEnabled: false },
  categories: [],
  bookmarks: [],
};

function json(value: unknown, authenticated = 'false', status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Nav-Authenticated': authenticated },
  });
}

function setup() {
  const saved = new Map<string, unknown>();
  const storage = {
    read: async (key: string) => saved.get(key),
    write: async (key: string, value: unknown) => {
      saved.set(key, value);
    },
    clear: async () => {
      saved.clear();
    },
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => json(EMPTY_SNAPSHOT));
  const client = createApiClient({ fetch, cachePublicReads: true, publicResponseCache: storage });
  return { client, fetch, saved };
}

beforeEach(() => {
  setApiCacheScope('public');
  invalidateApiReadCaches();
});

afterEach(() => {
  invalidateApiReadCaches();
  setApiCacheScope('public');
  vi.restoreAllMocks();
});

it('coalesces concurrent public snapshot reads and expires memory cache after 60s', async () => {
  const { client, fetch } = setup();
  const now = Date.now();
  for (let index = 0; index < 10; index += 1) {
    await expect(client.getSnapshot()).resolves.toEqual(EMPTY_SNAPSHOT);
  }
  expect(fetch).toHaveBeenCalledTimes(1);
  vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
  await client.getSnapshot();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('cancelling one caller does not abort another concurrent subscriber', async () => {
  const { client, fetch } = setup();
  let finish!: (response: Response) => void;
  fetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const controller = new AbortController();
  const first = client.getSnapshot(controller.signal);
  const second = client.getSnapshot();
  const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await rejected;
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(false);
  finish(json(EMPTY_SNAPSHOT));
  await expect(second).resolves.toEqual(EMPTY_SNAPSHOT);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('falls back to saved public snapshot on network error and preserves 401 errors', async () => {
  const { client, fetch } = setup();
  const now = Date.now();
  await client.getSnapshot();
  vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
  fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await expect(client.getSnapshot()).resolves.toEqual(EMPTY_SNAPSHOT);
  fetch.mockResolvedValueOnce(
    json({ error: { message: 'Expired', code: 'unauthorized' } }, 'false', 401),
  );
  await expect(client.getSnapshot()).rejects.toMatchObject({ status: 401 });
});

it('does not persist authenticated or unmarked snapshot responses', async () => {
  const { client, fetch, saved } = setup();
  fetch.mockImplementation(async () => json({ ...EMPTY_SNAPSHOT, authed: true }, 'true'));
  await client.getSnapshot();
  await client.getSnapshot();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(saved.size).toBe(0);
  fetch.mockResolvedValueOnce(
    new Response(JSON.stringify(EMPTY_SNAPSHOT), {
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  await client.getSnapshot();
  expect(saved.size).toBe(0);
});

it('clears cache on successful writes and keeps cache on failed writes', async () => {
  const { client, fetch, saved } = setup();
  await client.getSnapshot();
  fetch.mockResolvedValueOnce(json({ error: { message: 'Invalid' } }, 'true', 400));
  await expect(client.createCategory({ name: 'bad' })).rejects.toMatchObject({ status: 400 });
  await client.getSnapshot();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(saved.size).toBe(1);
  await client.createCategory({ name: 'good' });
  expect(saved.size).toBe(0);
  await client.getSnapshot();
  expect(fetch).toHaveBeenCalledTimes(4);
});
