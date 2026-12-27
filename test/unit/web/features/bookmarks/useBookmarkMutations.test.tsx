import type { Bookmark, BookmarkInput } from '@shared/api/types';

import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { useBookmarkEditor } from '@/features/bookmarks/useBookmarkEditor';
import { useBookmarkMutations } from '@/features/bookmarks/useBookmarkMutations';

import { mount } from '../../render';

vi.mock('@/api/client', async () => {
  const { ApiError } = await import('@shared/api/client');
  return {
    api: {
      createBookmark: vi.fn(),
      updateBookmark: vi.fn(),
      deleteBookmark: vi.fn(),
    },
    ApiError,
  };
});

const bookmark: Bookmark = {
  id: 1,
  title: '网站',
  url: 'https://example.com',
  sortOrder: 0,
  pinned: false,
  pinnedOrder: null,
  iconUrl: 'https://example.com/icon.png',
  description: null,
  categoryId: null,
  categorySlug: null,
  categoryName: null,
  visibility: 'public',
  effectiveVisibility: 'public',
  createdAt: '2026-10-01 00:00:00',
  updatedAt: '2026-10-01 00:00:00',
};
const input: BookmarkInput = { title: bookmark.title, url: bookmark.url };
const effects = {
  onContentChange: vi.fn(),
  onSuccess: vi.fn(),
  onError: vi.fn(),
};
let current!: ReturnType<typeof useBookmarkMutations>;
let app: Awaited<ReturnType<typeof mount>> | undefined;
function Harness() {
  current = useBookmarkMutations(effects);
  return null;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.createBookmark).mockResolvedValue(bookmark);
  vi.mocked(api.updateBookmark).mockResolvedValue({ ...bookmark, title: '已更新网站' });
  vi.mocked(api.deleteBookmark).mockResolvedValue(undefined);
});
afterEach(async () => {
  await app?.cleanup();
  app = undefined;
});

it('新增和编辑共用写后刷新规则，向呈现提供已保存记录', async () => {
  app = await mount(<Harness />);
  await act(async () => {
    expect(await current.save(input)).toEqual(bookmark);
  });
  expect(api.createBookmark).toHaveBeenCalledWith(input);
  expect(effects.onContentChange).toHaveBeenLastCalledWith({ kind: 'created', bookmark });
  await act(async () => {
    await current.save(input, bookmark.id);
  });
  expect(api.updateBookmark).toHaveBeenCalledWith(bookmark.id, input);
  expect(effects.onSuccess).toHaveBeenLastCalledWith({
    kind: 'updated',
    bookmark: { ...bookmark, title: '已更新网站' },
  });
});

it('保存失败由编辑器处理，不刷新、不提示成功，随后仍可重试', async () => {
  const failure = new Error('保存失败');
  vi.mocked(api.updateBookmark).mockRejectedValueOnce(failure);
  app = await mount(<Harness />);
  await act(async () => {
    await expect(current.save(input, 1)).rejects.toBe(failure);
  });
  expect(current.pendingIds.size).toBe(0);
  for (const effect of Object.values(effects)) expect(effect).not.toHaveBeenCalled();
  await act(async () => {
    await current.save(input, 1);
  });
  expect(effects.onSuccess).toHaveBeenCalledOnce();
});

it('直接硬删除成功后通知刷新，失败则反馈错误且不刷新', async () => {
  app = await mount(<Harness />);
  await act(async () => {
    await current.remove(1);
  });
  expect(api.deleteBookmark).toHaveBeenCalledWith(1);
  expect(effects.onContentChange).toHaveBeenCalledWith({ kind: 'deleted', id: 1 });
  expect(effects.onSuccess).toHaveBeenCalledWith({ kind: 'deleted', id: 1 });

  vi.clearAllMocks();
  vi.mocked(api.deleteBookmark).mockRejectedValueOnce(new Error('删除失败'));
  await act(async () => {
    await current.remove(1);
  });
  expect(effects.onError).toHaveBeenCalledWith('删除失败');
  expect(effects.onContentChange).not.toHaveBeenCalled();
  expect(effects.onSuccess).not.toHaveBeenCalled();
});

it('同一书签删除期间提交编辑会被拒绝并保留草稿', async () => {
  let editor!: ReturnType<typeof useBookmarkEditor>;
  function EditorHarness() {
    current = useBookmarkMutations(effects);
    editor = useBookmarkEditor({
      open: true,
      bookmark,
      onSubmit: async (value) => {
        await current.save(value, bookmark.id);
      },
    });
    return null;
  }
  let resolve!: () => void;
  vi.mocked(api.deleteBookmark).mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        resolve = done;
      }),
  );
  app = await mount(<EditorHarness />);
  let deleting!: Promise<void>;
  await act(() => {
    editor.setForm((previous) => ({ ...previous, title: '修改后的标题' }));
    deleting = current.remove(1);
  });
  await act(async () => {
    await editor.submit();
  });
  expect(editor.error).toContain('正在处理');
  expect(editor.form.title).toBe('修改后的标题');
  expect(api.updateBookmark).not.toHaveBeenCalled();
  await act(async () => {
    resolve();
    await deleting;
  });
  expect(current.pendingIds.has(1)).toBe(false);
});
