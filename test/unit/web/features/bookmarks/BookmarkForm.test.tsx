import type { Bookmark, BookmarkInput, Category } from '@shared/api/types';

import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { api } from '@/api/client';
import { BookmarkForm } from '@/features/bookmarks/BookmarkForm';

import { buttonWithText, click, fill, mount } from '../../render';

vi.mock('@/features/visibility/VisibilityField', () => ({
  VisibilityField: ({
    onChange,
  }: {
    value?: 'public' | 'private';
    onChange: (v: 'public' | 'private') => void;
  }) => (
    <div role="group" aria-label="权限测试控件">
      <button type="button" onClick={() => onChange('public')}>
        切换公开
      </button>
      <button type="button" onClick={() => onChange('private')}>
        切换私有
      </button>
    </div>
  ),
  useVisibilityDefaults: () => ({ data: { defaultBookmarkVisibility: 'private' }, error: null }),
}));
vi.mock('@/api/client', async () => {
  const { ApiError } = await import('@shared/api/client');
  return {
    api: { getFavicon: vi.fn(), getMetadata: vi.fn() },
    ApiError,
  };
});

let app: Awaited<ReturnType<typeof mount>>;
const bookmark = {
  id: 1,
  title: '手写标题',
  url: 'https://example.com',
  iconUrl: 'https://example.com/icon.png',
  visibility: 'private',
  effectiveVisibility: 'private',
  categoryId: null,
} as Bookmark;
beforeEach(() => vi.clearAllMocks());

async function setup(
  onSubmit = vi.fn<(input: BookmarkInput) => Promise<void>>().mockResolvedValue(),
) {
  app = await mount(
    <BookmarkForm open bookmark={bookmark} onClose={vi.fn()} onSubmit={onSubmit} />,
  );
  return onSubmit;
}

async function submit() {
  const button = document.body.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
  await click(button);
}

it('提交时不包含废弃标签字段，并保留既有图标地址', async () => {
  const onSubmit = await setup();
  await submit();
  expect(onSubmit).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: '手写标题',
      url: 'https://example.com',
      iconUrl: bookmark.iconUrl,
    }),
  );
  expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty('tags');
});

it('保存失败保留用户修改的标题', async () => {
  const onSubmit = await setup(vi.fn().mockRejectedValue(new Error('保存失败')));
  const input = document.body.querySelector<HTMLInputElement>('#bookmark-title')!;
  await fill(input, '修改后标题');
  await submit();
  expect(input.value).toBe('修改后标题');
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ title: '修改后标题' }));
  expect(document.body.textContent).toContain('保存失败');
});

it('图标设置默认折叠，展开后仍保留既有值', async () => {
  await setup();
  const trigger = buttonWithText(document.body, '自定义图标');
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  await click(trigger);
  expect(document.body.querySelector<HTMLInputElement>('#bookmark-icon')?.value).toBe(
    bookmark.iconUrl,
  );
  await click(trigger);
  await click(trigger);
  expect(document.body.querySelector<HTMLInputElement>('#bookmark-icon')?.value).toBe(
    bookmark.iconUrl,
  );
});

it('部分网页信息展示补充提示，保留手写标题', async () => {
  vi.mocked(api.getMetadata).mockResolvedValue({
    title: '抓取标题',
    description: '描述',
    iconUrl: '',
    partial: true,
  } as Awaited<ReturnType<typeof api.getMetadata>>);
  await setup();
  await click(buttonWithText(document.body, '自动填写'));
  expect(document.body.textContent).toContain('部分信息未获取到，可手动补充');
  expect(document.body.querySelector<HTMLInputElement>('#bookmark-title')?.value).toBe('手写标题');
});

it('网址变化取消元数据请求，迟到响应不覆盖新网址的编辑内容', async () => {
  let resolve!: (value: Awaited<ReturnType<typeof api.getMetadata>>) => void;
  vi.mocked(api.getMetadata).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await setup();
  await click(document.body.querySelector<HTMLButtonElement>('[aria-label="自动填写"]')!);
  const signal = vi.mocked(api.getMetadata).mock.calls[0][1]!;
  await fill(
    document.body.querySelector<HTMLInputElement>('#bookmark-url')!,
    'https://new.example.com',
  );
  expect(signal.aborted).toBe(true);
  await act(async () =>
    resolve({
      url: bookmark.url,
      title: '旧标题',
      description: '旧网页描述',
      iconUrl: '',
      partial: true,
      keywords: [],
      language: '',
      metadata: {
        page_url: bookmark.url,
        canonical_url: bookmark.url,
        keywords: [],
        language: '',
        open_graph: {},
      },
    }),
  );
  expect(document.body.querySelector<HTMLTextAreaElement>('#bookmark-description')!.value).toBe('');
  expect(document.body.textContent).not.toContain('部分信息未获取到');
});

it('清空图标可直接保存为 null，不额外请求图标接口', async () => {
  const onSubmit = await setup();
  await click(buttonWithText(document.body, '自定义图标'));
  await fill(document.body.querySelector<HTMLInputElement>('#bookmark-icon')!, '');
  await submit();
  expect(api.getFavicon).not.toHaveBeenCalled();
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ iconUrl: null }));
});

it('卸载编辑器取消手动图标获取，迟到结果不再触发提交', async () => {
  let resolve!: (value: Awaited<ReturnType<typeof api.getFavicon>>) => void;
  vi.mocked(api.getFavicon).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const onSubmit = await setup();
  await click(buttonWithText(document.body, '自定义图标'));
  await click(document.body.querySelector<HTMLButtonElement>('[aria-label="获取图标"]')!);
  const signal = vi.mocked(api.getFavicon).mock.calls[0][1]!;
  await app.cleanup();
  expect(signal.aborted).toBe(true);
  await act(async () =>
    resolve({ url: bookmark.url, iconUrl: 'https://example.com/late.ico', source: 'proxy' }),
  );
  expect(onSubmit).not.toHaveBeenCalled();
});

it('新建模式传入 defaultCategoryId 时自动提交对应分类', async () => {
  const onSubmit = vi.fn<(input: BookmarkInput) => Promise<void>>().mockResolvedValue();
  app = await mount(
    <BookmarkForm open defaultCategoryId={2} onClose={vi.fn()} onSubmit={onSubmit} />,
  );
  await fill(
    document.body.querySelector<HTMLInputElement>('#bookmark-url')!,
    'https://docs.example.com',
  );
  await fill(document.body.querySelector<HTMLInputElement>('#bookmark-title')!, '示例文档');
  await submit();
  expect(onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({
      title: '示例文档',
      url: 'https://docs.example.com',
      categoryId: 2,
    }),
  );
});

it('编辑继承私有书签并仅更改分类时省略 visibility 以触发后端私有固化，显式切换权限时才提交', async () => {
  const categories: Category[] = [
    {
      id: 1,
      name: '私有父级',
      slug: 'priv',
      parentId: null,
      icon: null,
      sortOrder: 0,
      bookmarkCount: 1,
      visibility: 'private',
      effectiveVisibility: 'private',
    },
    {
      id: 2,
      name: '公开目标',
      slug: 'pub',
      parentId: null,
      icon: null,
      sortOrder: 1,
      bookmarkCount: 0,
      visibility: 'public',
      effectiveVisibility: 'public',
    },
  ];
  const inheritedBookmark = {
    ...bookmark,
    visibility: 'public',
    effectiveVisibility: 'private',
    categoryId: 1,
  } as Bookmark;

  const onSubmit = vi.fn<(input: BookmarkInput) => Promise<void>>().mockResolvedValue();
  app = await mount(
    <BookmarkForm
      open
      bookmark={inheritedBookmark}
      availableCategories={categories}
      onClose={vi.fn()}
      onSubmit={onSubmit}
    />,
  );

  // Move to public category without touching visibility
  await click(document.body.querySelector<HTMLElement>('button[aria-label="选择分类"]')!);
  const target = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((el) =>
    el.textContent?.includes('公开目标'),
  )!;
  await click(target);
  await submit();

  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit.mock.calls[0]?.[0].categoryId).toBe(2);
  expect(onSubmit.mock.calls[0]?.[0].visibility).toBeUndefined();

  // Explicitly changing visibility sends the selected value
  await click(buttonWithText(document.body, '切换公开'));
  await submit();
  expect(onSubmit).toHaveBeenCalledTimes(2);
  expect(onSubmit.mock.calls[1]?.[0].visibility).toBe('public');
});
