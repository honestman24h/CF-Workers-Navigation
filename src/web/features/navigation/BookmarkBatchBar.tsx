import { FolderInput, Trash2, X } from 'lucide-react';

import { cn } from '@/lib/utils';
import { BOOKMARK_BATCH_MAX_IDS } from '@shared/api/types';

import { FrontButton } from './controls';

/** 书签批量操作底部响应式悬浮栏（适配桌面端与移动端安全区）。 */
export function BookmarkBatchBar({
  selectedCount,
  isCommonView,
  busy,
  onMove,
  onDelete,
  onClear,
}: {
  selectedCount: number;
  isCommonView: boolean;
  busy: boolean;
  onMove: () => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  if (selectedCount <= 0) return null;
  const overLimit = selectedCount > BOOKMARK_BATCH_MAX_IDS;
  const actionDisabled = busy || overLimit;

  return (
    <div
      className={cn(
        'pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center',
        'pt-2 pr-[max(0.75rem,env(safe-area-inset-right))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))]',
      )}
    >
      <div
        role="toolbar"
        aria-label="书签批量操作"
        className="glass-panel pointer-events-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-border-strong/80 px-3.5 py-2.5 shadow-xl sm:px-4"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-foreground tabular-nums">
            已选 {selectedCount} 项
          </span>
          {overLimit ? (
            <span role="alert" className="text-xs font-medium text-destructive">
              单次最多操作 {BOOKMARK_BATCH_MAX_IDS} 项，请减少选择
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <FrontButton
            tone="subtle"
            disabled={actionDisabled}
            onClick={onMove}
            className="min-h-9 gap-1.5 rounded-xl px-3 text-xs pointer-coarse:min-h-11"
          >
            <FolderInput aria-hidden="true" className="size-3.5" />
            <span>移动分类</span>
          </FrontButton>
          {!isCommonView ? (
            <FrontButton
              tone="danger"
              disabled={actionDisabled}
              onClick={onDelete}
              className="min-h-9 gap-1.5 rounded-xl px-3 text-xs pointer-coarse:min-h-11"
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
              <span>删除</span>
            </FrontButton>
          ) : null}
          <FrontButton
            tone="quiet"
            disabled={busy}
            onClick={onClear}
            className="min-h-9 gap-1 rounded-xl px-2.5 text-xs pointer-coarse:min-h-11"
          >
            <X aria-hidden="true" className="size-3.5" />
            <span>取消选择</span>
          </FrontButton>
        </div>
      </div>
    </div>
  );
}
