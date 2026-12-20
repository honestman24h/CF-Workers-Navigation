import type { PublicSettings, SnapshotPayload } from '@shared/api/types';

import { Provider, createStore } from 'jotai';
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { updateSettingsCacheAtom } from '@/features/settings/store';
import { useSettings } from '@/hooks/useSettings';

import { buttonWithText, click, mount } from '../../render';

vi.mock('@/api/client', async () => {
  const { ApiError } = await import('@shared/api/client');
  return {
    api: { getSnapshot: vi.fn() },
    ApiError,
  };
});

const settings: PublicSettings = {
  backgroundImageUrl: 'https://bg.example.com/a.webp',
  backgroundImageEnabled: true,
};
const snap = (s: PublicSettings): SnapshotPayload => ({
  authed: false,
  persistent: false,
  settings: s,
  categories: [],
  bookmarks: [],
});

beforeEach(() => vi.clearAllMocks());

function Consumer({ label }: { label: string }) {
  const { settings, error, loading, retry } = useSettings();
  return (
    <section aria-label={label}>
      <p>{loading ? '正在加载' : settings?.backgroundImageUrl}</p>
      {error ? <p role="alert">{error}</p> : null}
      <button disabled={loading} onClick={retry}>
        重试{label}
      </button>
    </section>
  );
}

it('同时挂载的消费者共享在途快照请求，刷新失败保留已加载设置且可重试', async () => {
  let resolve!: (value: SnapshotPayload) => void;
  vi.mocked(api.getSnapshot).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const app = await mount(
    <Provider store={createStore()}>
      <Consumer label="前台" />
      <Consumer label="菜单" />
    </Provider>,
  );
  expect(api.getSnapshot).toHaveBeenCalledOnce();
  expect(app.container.querySelectorAll('button:disabled')).toHaveLength(2);
  await act(() => resolve(snap(settings)));
  expect(app.container.textContent).toContain('a.webp');
  vi.mocked(api.getSnapshot).mockRejectedValueOnce(new Error('网络中断'));
  await click(buttonWithText(app.container, '重试前台'));
  expect(app.container.querySelectorAll('[role="alert"]')).toHaveLength(2);
  expect(app.container.querySelector('[aria-label="前台"]')?.textContent).toContain('a.webp');
  vi.mocked(api.getSnapshot).mockResolvedValueOnce(
    snap({ ...settings, backgroundImageUrl: 'https://bg.example.com/b.webp' }),
  );
  await click(buttonWithText(app.container, '重试菜单'));
  expect(app.container.querySelectorAll('[role="alert"]')).toHaveLength(0);
  expect(app.container.querySelector('[aria-label="前台"]')?.textContent).toContain('b.webp');
  expect(api.getSnapshot).toHaveBeenCalledTimes(3);
});

it('保存设置更新共享缓存后，先前在途响应不会覆盖新设置', async () => {
  let resolve!: (value: SnapshotPayload) => void;
  vi.mocked(api.getSnapshot).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const store = createStore();
  const app = await mount(
    <Provider store={store}>
      <Consumer label="前台" />
    </Provider>,
  );
  await act(() =>
    store.set(updateSettingsCacheAtom, {
      ...settings,
      backgroundImageUrl: 'https://bg.example.com/new.webp',
    }),
  );
  await act(() => resolve(snap(settings)));
  expect(app.container.textContent).toContain('new.webp');
  expect(app.container.textContent).not.toContain('a.webp');
});
