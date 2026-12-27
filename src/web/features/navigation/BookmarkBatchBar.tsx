import type { Visibility } from '@shared/api/types';

import { FolderInput, Globe, Lock, Star, StarOff, Trash2, X } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { cn } from '@/lib/utils';
import { BOOKMARK_BATCH_MAX_IDS } from '@shared/api/types';

import { FrontButton } from './controls';

/** 书签批量操作底部响应式悬浮栏（适配桌面端与移动端安全区）。 */
export function BookmarkBatchBar({
  selectedCount,
  isCommonView,
  canPin,
  canUnpin,
  busy,
  onMove,
  onSetVisibility,
  onPin,
  onUnpin,
  onDelete,
  onClear,
}: {
  selectedCount: number;
  isCommonView: boolean;
  canPin: boolean;
  canUnpin: boolean;
  busy: boolean;
  onMove: () => void;
  onSetVisibility: (visibility: Visibility) => void;
  onPin: () => void;
  onUnpin: () => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  const toolbarRef = useRef<HTMLDivElement>(null);
  const visible = selectedCount > 0;

  useEffect(() => {
    const bar = toolbarRef.current;
    if (!visible || !bar || 'focusGroup' in HTMLElement.prototype) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'ArrowRight' &&
        event.key !== 'ArrowLeft' &&
        event.key !== 'Home' &&
        event.key !== 'End'
      ) {
        return;
      }
      const buttons = [...bar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      if (buttons.length <= 1) return;
      const currentIndex = buttons.findIndex((btn) => btn === document.activeElement);
      if (currentIndex === -1) return;

      event.preventDefault();
      const rtl = getComputedStyle(bar).direction === 'rtl';
      let nextIndex = currentIndex;
      if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = buttons.length - 1;
      } else {
        const delta = event.key === 'ArrowRight' ? (rtl ? -1 : 1) : rtl ? 1 : -1;
        nextIndex = (currentIndex + delta + buttons.length) % buttons.length;
      }
      buttons[nextIndex]?.focus();
    };
    bar.addEventListener('keydown', onKeyDown);
    return () => bar.removeEventListener('keydown', onKeyDown);
  }, [visible]);

  if (!visible) return null;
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
        ref={toolbarRef}
        role="toolbar"
        aria-label="书签批量操作"
        {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
        className="glass-panel pointer-events-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-border-strong/80 px-3.5 py-2.5 shadow-xl sm:px-4"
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
          <div role="group" aria-label="常用操作" className="flex flex-wrap items-center gap-1.5">
            {isCommonView ? (
              <FrontButton
                tone="subtle"
                disabled={actionDisabled || !canUnpin}
                onClick={onUnpin}
                className="min-h-9 gap-1.5 rounded-xl px-3 text-xs pointer-coarse:min-h-11"
              >
                <StarOff aria-hidden="true" className="size-3.5" />
                <span>移出常用</span>
              </FrontButton>
            ) : (
              <>
                <FrontButton
                  tone="subtle"
                  disabled={actionDisabled || !canPin}
                  onClick={onPin}
                  className="min-h-9 gap-1.5 rounded-xl px-3 text-xs pointer-coarse:min-h-11"
                >
                  <Star aria-hidden="true" className="size-3.5" />
                  <span>加入常用</span>
                </FrontButton>
                <FrontButton
                  tone="subtle"
                  disabled={actionDisabled || !canUnpin}
                  onClick={onUnpin}
                  className="min-h-9 gap-1.5 rounded-xl px-3 text-xs pointer-coarse:min-h-11"
                >
                  <StarOff aria-hidden="true" className="size-3.5" />
                  <span>移出常用</span>
                </FrontButton>
              </>
            )}
          </div>
          <div
            role="group"
            aria-label="分类与可见性"
            className="flex flex-wrap items-center gap-1.5"
          >
            <FrontButton
              tone="subtle"
              disabled={actionDisabled}
              onClick={onMove}
              className="min-h-9 gap-1.5 rounded-xl px-3 text-xs pointer-coarse:min-h-11"
            >
              <FolderInput aria-hidden="true" className="size-3.5" />
              <span>移动分类</span>
            </FrontButton>
            <FrontButton
              tone="subtle"
              disabled={actionDisabled}
              onClick={() => onSetVisibility('public')}
              className="min-h-9 gap-1.5 rounded-xl px-3 text-xs pointer-coarse:min-h-11"
            >
              <Globe aria-hidden="true" className="size-3.5" />
              <span>设为公开</span>
            </FrontButton>
            <FrontButton
              tone="subtle"
              disabled={actionDisabled}
              onClick={() => onSetVisibility('private')}
              className="min-h-9 gap-1.5 rounded-xl px-3 text-xs pointer-coarse:min-h-11"
            >
              <Lock aria-hidden="true" className="size-3.5" />
              <span>设为私有</span>
            </FrontButton>
          </div>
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
