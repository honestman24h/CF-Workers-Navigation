import type { Bookmark, Category } from '@shared/api/types';

import { useEffect, useMemo, useState } from 'react';

import { DialogPanel } from '@/components/DialogPanel';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { CategoryTreeSelect } from '@/features/categories/CategoryTreeSelect';
import { BOOKMARK_BATCH_MAX_IDS, UNCATEGORIZED_SLUG } from '@shared/api/types';

const UNCATEGORIZED_ITEM = [{ id: UNCATEGORIZED_SLUG, label: '未分类', position: 'top' }] as const;

/** 批量移动书签到指定分类或未分类的复用对话框。 */
export function BookmarkBatchMoveDialog({
  open,
  selectedBookmarks,
  categories,
  busy,
  onClose,
  onSubmit,
}: {
  open: boolean;
  selectedBookmarks: readonly Bookmark[];
  categories: Category[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (categoryId: number | null) => Promise<void>;
}) {
  const [targetCategoryId, setTargetCategoryId] = useState<number | null>(null);

  useEffect(() => {
    if (open) setTargetCategoryId(null);
  }, [open]);

  const targetCategory = useMemo(
    () =>
      targetCategoryId !== null
        ? categories.find((item) => item.id === targetCategoryId)
        : undefined,
    [categories, targetCategoryId],
  );

  // 目标分类在实时快照中消失时自动回退重置为未分类，避免提交已删除的过期分类 ID。
  const effectiveTargetCategoryId = targetCategory ? targetCategory.id : null;
  useEffect(() => {
    if (targetCategoryId !== null && !targetCategory) {
      setTargetCategoryId(null);
    }
  }, [targetCategoryId, targetCategory]);

  const willSolidifyPrivate = useMemo(() => {
    const targetIsPrivate = targetCategory?.effectiveVisibility === 'private';
    if (targetIsPrivate) return false;
    return selectedBookmarks.some(
      (item) =>
        item.effectiveVisibility === 'private' &&
        item.visibility === 'public' &&
        item.categoryId !== effectiveTargetCategoryId,
    );
  }, [selectedBookmarks, targetCategory, effectiveTargetCategoryId]);

  const selectedCount = selectedBookmarks.length;
  const overLimit = selectedCount > BOOKMARK_BATCH_MAX_IDS;

  return (
    <DialogPanel
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title="移动书签到分类"
      description={`将已选的 ${selectedCount} 条书签移动到目标分类或未分类。`}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || selectedCount === 0 || overLimit) return;
          void onSubmit(effectiveTargetCategoryId);
        }}
      >
        <div className="min-w-0">
          <Label htmlFor="batch-move-category">目标分类</Label>
          <CategoryTreeSelect
            id="batch-move-category"
            disabled={busy}
            categories={categories}
            selected={
              effectiveTargetCategoryId !== null
                ? { kind: 'categoryId', id: effectiveTargetCategoryId }
                : { kind: 'virtual', id: UNCATEGORIZED_SLUG }
            }
            virtualItems={UNCATEGORIZED_ITEM}
            onSelect={(selection) =>
              setTargetCategoryId(selection.kind === 'category' ? selection.category.id : null)
            }
            label="选择目标分类"
            placeholder="搜索分类或上级名称"
            className="mt-2 w-full"
          />
        </div>

        {willSolidifyPrivate ? (
          <p className="text-xs leading-5 text-muted-foreground">
            移出私有分类的公开书签将自动固化为私有，防止意外公开。
          </p>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={busy || selectedCount === 0 || overLimit}>
            {busy ? '移动中…' : '确认移动'}
          </Button>
        </div>
      </form>
    </DialogPanel>
  );
}
