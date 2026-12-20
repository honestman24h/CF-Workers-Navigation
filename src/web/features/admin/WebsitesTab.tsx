import type { Bookmark, BookmarkInput } from '@shared/api/types';

import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe,
  GripVertical,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useMemo, useState } from 'react';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ImageWithFallback } from '@/components/ImageWithFallback';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { pushToast } from '@/components/ui/toast';
import { useAuthContext } from '@/features/auth/useAuthContext';
import { useBookmarkMutations } from '@/features/bookmarks/useBookmarkMutations';
import { useBookmarkReorder } from '@/features/bookmarks/useBookmarkReorder';
import { CategoryFilter } from '@/features/categories/CategoryFilter';
import { useSnapshot } from '@/features/snapshot/useSnapshot';
import { VisibilityBadge } from '@/features/visibility/VisibilityField';
import { bookmarkIconSrc, firstGlyph } from '@/lib/iconCache';
import { useSortableList } from '@/lib/sortable';
import { UNCATEGORIZED_SLUG } from '@shared/api/types';
import { domainOf, filterSnapshotBookmarks } from '@shared/bookmarks';

import { AdminErrorAlert } from './AdminErrorAlert';

const loadBookmarkForm = () => import('@/features/bookmarks/BookmarkForm');
const BookmarkForm = lazy(() =>
  loadBookmarkForm().then((module) => ({
    default: module.BookmarkForm,
  })),
);

function BookmarkRowIcon({ bookmark }: { bookmark: Bookmark }) {
  const domain = domainOf(bookmark.url);
  return (
    <ImageWithFallback
      src={bookmarkIconSrc(bookmark)}
      width={36}
      height={36}
      className="size-10 shrink-0 rounded-lg border border-border/70 bg-card object-contain p-0.5"
      loading="lazy"
      fallback={
        <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border/70 bg-muted text-xs font-semibold text-primary">
          {firstGlyph(bookmark.title || domain)}
        </span>
      }
    />
  );
}

/** 后台轻量书签管理表：基于整站快照本地筛选，支持直接硬删除与同分类排序。 */
export function WebsitesTab() {
  const auth = useAuthContext();
  const handleUnauthorized = useCallback(() => void auth.logout(), [auth]);
  const reportError = useCallback((message: string) => pushToast(message, 'error'), []);

  const snapshot = useSnapshot({ authed: true, onUnauthorized: handleUnauthorized });
  const [query, setQuery] = useState('');
  const [categorySlug, setCategorySlug] = useState<string | undefined>(undefined);
  const [categoryOnly, setCategoryOnly] = useState(false);
  const [editor, setEditor] = useState<
    { kind: 'new' } | { kind: 'edit'; bookmark: Bookmark } | null
  >(null);
  const [pendingDelete, setPendingDelete] = useState<Bookmark | null>(null);

  const selectedCategory = useMemo(
    () =>
      categorySlug && categorySlug !== UNCATEGORIZED_SLUG
        ? snapshot.categories.find((c) => c.slug === categorySlug)
        : undefined,
    [snapshot.categories, categorySlug],
  );

  const items = useMemo(() => {
    const trimmed = query.trim();
    if (categorySlug === UNCATEGORIZED_SLUG) {
      return filterSnapshotBookmarks(snapshot.bookmarks, {
        query: trimmed || undefined,
        uncategorized: true,
      });
    }
    if (selectedCategory) {
      const ids = new Set<number>([selectedCategory.id]);
      if (!categoryOnly) {
        for (const cat of snapshot.categories) {
          if (cat.parentId === selectedCategory.id) ids.add(cat.id);
        }
      }
      return filterSnapshotBookmarks(snapshot.bookmarks, {
        query: trimmed || undefined,
        categoryIds: ids,
      });
    }
    return filterSnapshotBookmarks(snapshot.bookmarks, { query: trimmed || undefined });
  }, [
    snapshot.bookmarks,
    snapshot.categories,
    categorySlug,
    categoryOnly,
    selectedCategory,
    query,
  ]);

  const canReorder =
    !query.trim() &&
    (categorySlug === UNCATEGORIZED_SLUG || Boolean(selectedCategory && categoryOnly)) &&
    items.length > 1;
  const reorderCategoryId =
    categorySlug === UNCATEGORIZED_SLUG ? null : (selectedCategory?.id ?? null);

  const reorder = useBookmarkReorder({
    items,
    scopeKey: `admin:${categorySlug ?? 'all'}:${categoryOnly ? 1 : 0}`,
    applyOrder: (orderedIds) => snapshot.applyBookmarksOrder(reorderCategoryId, orderedIds),
    onSuccess: () => pushToast('排序已保存', 'success'),
    onError: reportError,
    onUnauthorized: handleUnauthorized,
    fallbackErrorMessage: '排序保存失败',
  });

  const sortable = useSortableList({
    items,
    enabled: canReorder && !reorder.saving,
    layout: 'vertical',
    getLabel: (item) => item.title,
    onCommitOrder: (nextIds) => {
      void reorder.reorder(nextIds);
    },
  });

  const mutations = useBookmarkMutations({
    onContentChange() {
      snapshot.refresh();
    },
    onSuccess(change) {
      if (change.kind === 'created' || change.kind === 'updated') {
        setEditor(null);
        pushToast('书签已保存', 'success');
      } else if (change.kind === 'deleted') {
        setPendingDelete(null);
        pushToast('书签已删除', 'success');
      }
    },
    onError: reportError,
  });

  async function saveBookmark(input: BookmarkInput) {
    await mutations.save(input, editor?.kind === 'edit' ? editor.bookmark.id : undefined);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">书签</h1>
          <p className="mt-1 text-sm text-muted-foreground tabular-nums">
            共 {snapshot.bookmarks.length} 个书签，当前匹配 {items.length} 项
          </p>
        </div>
        <Button
          onPointerEnter={() => void loadBookmarkForm()}
          onFocus={() => void loadBookmarkForm()}
          onClick={() => setEditor({ kind: 'new' })}
        >
          <Plus aria-hidden="true" />
          添加书签
        </Button>
      </div>

      {snapshot.error ? (
        <AdminErrorAlert message={snapshot.error} onRetry={snapshot.refresh} />
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索标题、简介或网址…"
            aria-label="筛选书签"
            className="pl-9"
          />
          {query ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="清除筛选"
              onClick={() => setQuery('')}
              className="absolute top-1/2 right-2 -translate-y-1/2"
            >
              <X aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        <CategoryFilter
          categories={snapshot.categories}
          selectedSlug={categorySlug}
          onSelect={(nextSlug) => {
            setCategorySlug(nextSlug);
            if (!nextSlug || nextSlug === UNCATEGORIZED_SLUG) setCategoryOnly(false);
          }}
        />
        {selectedCategory ? (
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={categoryOnly}
              onChange={(event) => setCategoryOnly(event.target.checked)}
            />
            仅直属
          </label>
        ) : null}
      </div>

      {snapshot.loading && !snapshot.data ? (
        <div className="space-y-3" aria-label="正在加载书签">
          <Skeleton className="h-12 w-full rounded-xl" />
          <Skeleton className="h-12 w-full rounded-xl" />
          <Skeleton className="h-12 w-full rounded-xl" />
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          <Globe aria-hidden="true" className="mx-auto mb-3 size-8 opacity-50" />
          <p>{query || categorySlug ? '没有符合筛选条件的书签' : '还没有任何书签'}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <Table>
            <TableCaption className="sr-only">书签管理列表</TableCaption>
            <TableHeader>
              <TableRow>
                {canReorder ? <TableHead className="w-24">排序</TableHead> : null}
                <TableHead>网站</TableHead>
                <TableHead className="hidden md:table-cell">分类</TableHead>
                <TableHead className="hidden sm:table-cell">权限</TableHead>
                <TableHead className="w-28 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody ref={canReorder ? sortable.setListRef : undefined}>
              {sortable.orderedItems.map((bookmark, index) => {
                const itemProps = canReorder ? sortable.getItemProps(bookmark.id) : undefined;
                const handleProps = canReorder
                  ? sortable.getHandleProps(bookmark, index)
                  : undefined;
                return (
                  <TableRow key={bookmark.id} {...itemProps}>
                    {canReorder ? (
                      <TableCell>
                        <div className="flex items-center gap-1">
                          {handleProps ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              {...handleProps}
                              title="拖拽或按空格排序"
                            >
                              <GripVertical aria-hidden="true" />
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`上移：${bookmark.title}`}
                            disabled={index === 0 || reorder.saving}
                            onClick={() => sortable.moveBy(bookmark.id, -1)}
                          >
                            <ChevronUp aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`下移：${bookmark.title}`}
                            disabled={index === sortable.orderedItems.length - 1 || reorder.saving}
                            onClick={() => sortable.moveBy(bookmark.id, 1)}
                          >
                            <ChevronDown aria-hidden="true" />
                          </Button>
                        </div>
                      </TableCell>
                    ) : null}
                    <TableCell>
                      <div className="flex min-w-0 items-center gap-3">
                        <BookmarkRowIcon bookmark={bookmark} />
                        <div className="min-w-0">
                          <a
                            href={bookmark.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex max-w-full items-center gap-1 font-medium text-foreground hover:text-primary"
                          >
                            <span className="truncate">{bookmark.title}</span>
                            <ExternalLink
                              aria-hidden="true"
                              className="size-3 shrink-0 opacity-60"
                            />
                          </a>
                          <p className="truncate text-xs text-muted-foreground">
                            {bookmark.description || domainOf(bookmark.url)}
                          </p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <Badge variant="secondary">{bookmark.categoryName ?? '未分类'}</Badge>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <VisibilityBadge item={bookmark} />
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`编辑 ${bookmark.title}`}
                          onClick={() => setEditor({ kind: 'edit', bookmark })}
                        >
                          <Pencil aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`删除 ${bookmark.title}`}
                          disabled={mutations.pendingIds.has(bookmark.id)}
                          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => setPendingDelete(bookmark)}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {editor ? (
        <Suspense fallback={null}>
          <BookmarkForm
            open
            bookmark={editor.kind === 'edit' ? editor.bookmark : undefined}
            defaultCategoryId={editor.kind === 'new' ? (selectedCategory?.id ?? null) : undefined}
            availableCategories={snapshot.categories}
            onClose={() => setEditor(null)}
            onSubmit={saveBookmark}
          />
        </Suspense>
      ) : null}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingDelete(null);
        }}
        title={pendingDelete ? `删除书签「${pendingDelete.title}」？` : ''}
        description="删除后无法恢复，请确认是否彻底删除此书签。"
        confirmLabel={
          pendingDelete && mutations.pendingIds.has(pendingDelete.id) ? '删除中…' : '确认删除'
        }
        busy={Boolean(pendingDelete && mutations.pendingIds.has(pendingDelete.id))}
        onConfirm={() => {
          if (pendingDelete) void mutations.remove(pendingDelete.id);
        }}
      />
    </div>
  );
}
