import type { Bookmark } from '@shared/api/types';

import { Menu } from '@base-ui/react/menu';
import { Ellipsis, Eye, LockKeyhole, Pencil, Star, StarOff, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { cn } from '@/lib/utils';

import { FrontButton } from './controls';

const menuItemClass =
  'flex min-h-9 cursor-default items-center gap-2.5 rounded-xl px-2.5 text-sm outline-none transition-colors pointer-coarse:min-h-11 data-highlighted:bg-accent data-highlighted:text-foreground data-disabled:pointer-events-none data-disabled:opacity-45';

/** 前台书签卡片与图标方格右上角「⋯」更多操作菜单。 */
export function BookmarkCardMenu({
  bookmark,
  disabled = false,
  variant = 'card',
  inCommon = false,
  onPreloadEditor,
  onEdit,
  onToggleCommon,
  onToggleVisibility,
  onDelete,
}: {
  bookmark: Bookmark;
  disabled?: boolean;
  variant?: 'card' | 'icon';
  inCommon?: boolean;
  onPreloadEditor?: () => void;
  onEdit: (bookmark: Bookmark) => void;
  onToggleCommon?: (bookmark: Bookmark) => void;
  onToggleVisibility?: (bookmark: Bookmark) => void;
  onDelete?: (bookmark: Bookmark) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const isIcon = variant === 'icon';
  const isPrivate = bookmark.visibility === 'private';

  return (
    <Menu.Root open={menuOpen} onOpenChange={setMenuOpen}>
      <Menu.Trigger
        render={
          <FrontButton
            tone="quiet"
            aria-label={`更多操作：${bookmark.title}`}
            title="更多操作"
            className={cn(
              'shrink-0 rounded-lg p-0 text-muted-foreground contrast-more:opacity-100 forced-colors:opacity-100 hover-capable:group-focus-within:opacity-100 hover-capable:group-hover:opacity-100 hover-capable:hover:opacity-100 hover-capable:focus-visible:opacity-100',
              isIcon
                ? cn(
                    'absolute top-1 right-1 z-10 size-6 min-h-6 min-w-6 border border-transparent transition-[color,background-color,border-color,opacity,transform] duration-150 pointer-coarse:size-7 pointer-coarse:min-h-7 pointer-coarse:min-w-7 pointer-coarse:border-border/70 pointer-coarse:bg-card/90 hover-capable:hover:border-border/80 hover-capable:hover:bg-popover/95',
                    menuOpen
                      ? 'border-primary/35 bg-accent text-primary opacity-100 shadow-2xs'
                      : 'bg-popover/85 opacity-85 shadow-2xs [@media(hover:hover)_and_(prefers-contrast:no-preference)_and_(forced-colors:none)]:opacity-0',
                  )
                : cn(
                    '-mt-1 -mr-1.5 size-7 min-h-7 min-w-7 transition-[color,background-color,opacity,transform] duration-150 pointer-coarse:-mt-1.5 pointer-coarse:-mr-2 pointer-coarse:size-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11',
                    menuOpen
                      ? 'bg-accent text-primary opacity-100'
                      : 'opacity-80 [@media(hover:hover)_and_(prefers-contrast:no-preference)_and_(forced-colors:none)]:opacity-40',
                  ),
            )}
          />
        }
      >
        <Ellipsis aria-hidden="true" className={isIcon ? 'size-3.5' : 'size-4'} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          side="bottom"
          align="end"
          sideOffset={6}
          className="z-50 max-w-[calc(100dvw-1.5rem)]"
        >
          <Menu.Popup
            aria-label={`操作菜单：${bookmark.title}`}
            className="front-surface glass-surface overlay-popup w-40 max-w-[calc(100dvw-1.5rem)] origin-(--transform-origin) rounded-2xl border border-border/80 bg-popover/96 p-1.5 text-popover-foreground shadow-xl outline-none"
          >
            <Menu.Item
              className={menuItemClass}
              onPointerEnter={onPreloadEditor}
              onFocus={onPreloadEditor}
              onClick={() => onEdit(bookmark)}
            >
              <Pencil aria-hidden="true" className="size-4 text-muted-foreground" />
              编辑书签
            </Menu.Item>
            {onToggleCommon ? (
              <Menu.Item
                disabled={disabled}
                className={menuItemClass}
                onClick={() => onToggleCommon(bookmark)}
              >
                {inCommon ? (
                  <StarOff aria-hidden="true" className="size-4 text-muted-foreground" />
                ) : (
                  <Star aria-hidden="true" className="size-4 text-muted-foreground" />
                )}
                {inCommon ? '移出常用' : '添加到常用'}
              </Menu.Item>
            ) : null}
            {onToggleVisibility ? (
              <Menu.Item
                disabled={disabled}
                className={menuItemClass}
                onClick={() => onToggleVisibility(bookmark)}
              >
                {isPrivate ? (
                  <Eye aria-hidden="true" className="size-4 text-muted-foreground" />
                ) : (
                  <LockKeyhole aria-hidden="true" className="size-4 text-muted-foreground" />
                )}
                {isPrivate ? '设为公开' : '设为私有'}
              </Menu.Item>
            ) : null}
            {onDelete ? (
              <>
                <Menu.Separator className="my-1.5 h-px bg-border/70" />
                <Menu.Item
                  disabled={disabled}
                  className={cn(
                    menuItemClass,
                    'text-destructive data-highlighted:bg-destructive/12 data-highlighted:text-destructive',
                  )}
                  onClick={() => onDelete(bookmark)}
                >
                  <Trash2 aria-hidden="true" className="size-4" />
                  删除书签
                </Menu.Item>
              </>
            ) : null}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
