import type { Category } from '@shared/api/types';

import { Menu } from '@base-ui/react/menu';
import { Ellipsis, Eye, FolderPlus, LockKeyhole, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { cn } from '@/lib/utils';
import { COMMON_SYSTEM_KEY } from '@shared/api/types';

import { FrontButton } from './controls';

const menuItemClass =
  'flex min-h-9 cursor-default items-center gap-2.5 rounded-xl px-2.5 text-sm outline-none transition-colors pointer-coarse:min-h-11 data-highlighted:bg-accent data-highlighted:text-foreground data-disabled:pointer-events-none data-disabled:opacity-45';

/** 分类原地操作「⋯」菜单：新建子分类、编辑分类、切换公开/私有、删除分类。 */
export function CategoryCardMenu({
  category,
  ariaLabel,
  disabled = false,
  onCreateChild,
  onEdit,
  onToggleVisibility,
  onDelete,
  className,
}: {
  category: Category;
  ariaLabel: string;
  disabled?: boolean;
  onCreateChild?: (parentId: number) => void;
  onEdit: (category: Category) => void;
  onToggleVisibility: (category: Category) => void;
  onDelete: (category: Category) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const isPrivate = category.visibility === 'private';
  const isSystemCommon = category.systemKey === COMMON_SYSTEM_KEY;

  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger
        render={
          <FrontButton
            tone="quiet"
            aria-label={ariaLabel}
            title={ariaLabel}
            disabled={disabled}
            className={cn(
              'size-7 min-h-7 min-w-7 shrink-0 rounded-lg p-0 text-muted-foreground transition-[color,background-color,opacity] duration-150 contrast-more:opacity-100 forced-colors:opacity-100 pointer-coarse:size-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 hover-capable:group-focus-within/cat:opacity-100 hover-capable:group-hover/cat:opacity-100 hover-capable:hover:opacity-100 hover-capable:focus-visible:opacity-100',
              open ? 'bg-accent text-primary opacity-100' : 'opacity-75',
              className,
            )}
          />
        }
      >
        <Ellipsis aria-hidden="true" className="size-3.5" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          side="bottom"
          align="end"
          sideOffset={6}
          className="z-50 max-w-[calc(100dvw-1.5rem)]"
        >
          <Menu.Popup
            aria-label={`菜单：${category.name}`}
            className="front-surface glass-surface overlay-popup w-44 max-w-[calc(100dvw-1.5rem)] origin-(--transform-origin) rounded-2xl border border-border/80 bg-popover/96 p-1.5 text-popover-foreground shadow-xl outline-none"
          >
            {!isSystemCommon && category.parentId === null && onCreateChild ? (
              <Menu.Item
                disabled={disabled}
                className={menuItemClass}
                onClick={() => onCreateChild(category.id)}
              >
                <FolderPlus aria-hidden="true" className="size-4 text-muted-foreground" />
                新建子分类
              </Menu.Item>
            ) : null}
            <Menu.Item
              disabled={disabled}
              className={menuItemClass}
              onClick={() => onEdit(category)}
            >
              <Pencil aria-hidden="true" className="size-4 text-muted-foreground" />
              编辑分类
            </Menu.Item>
            <Menu.Item
              disabled={disabled}
              className={menuItemClass}
              onClick={() => onToggleVisibility(category)}
            >
              {isPrivate ? (
                <Eye aria-hidden="true" className="size-4 text-muted-foreground" />
              ) : (
                <LockKeyhole aria-hidden="true" className="size-4 text-muted-foreground" />
              )}
              {isPrivate ? '设为公开' : '设为私有'}
            </Menu.Item>
            {!isSystemCommon ? (
              <>
                <Menu.Separator className="my-1.5 h-px bg-border/70" />
                <Menu.Item
                  disabled={disabled}
                  className={cn(
                    menuItemClass,
                    'text-destructive data-highlighted:bg-destructive/12 data-highlighted:text-destructive',
                  )}
                  onClick={() => onDelete(category)}
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                  删除分类
                </Menu.Item>
              </>
            ) : null}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
