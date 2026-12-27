import type { Category, Visibility } from '@shared/api/types';

import { useEffect, useMemo, useRef, useState } from 'react';

import { DialogPanel } from '@/components/DialogPanel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useVisibilityDefaults, VisibilityField } from '@/features/visibility/VisibilityField';
import { cn } from '@/lib/utils';
import { COMMON_SYSTEM_KEY } from '@shared/api/types';

import {
  CategoryTreeSelect,
  type CategoryTreeTarget,
  type CategoryVirtualItem,
} from './CategoryTreeSelect';
import { CATEGORY_ICON_KEYS, categoryIcon, normalizeCategoryIconKey } from './icons';

export type CategoryFormPayload = {
  name: string;
  parentId: number | null;
  icon: string;
  visibility?: Visibility;
};

const ROOT_VIRTUAL_ITEM: readonly CategoryVirtualItem[] = [
  { id: 'root', label: '作为一级分类（无上级）', position: 'top' },
];

export function CategoryFormDialog({
  open,
  category,
  defaultParentId = null,
  categories,
  onClose,
  onSubmit,
}: {
  open: boolean;
  category?: Category;
  defaultParentId?: number | null;
  categories: Category[];
  onClose: () => void;
  onSubmit: (payload: CategoryFormPayload, id?: number) => Promise<void>;
}) {
  const defaults = useVisibilityDefaults();
  const [name, setName] = useState('');
  const [parentId, setParentId] = useState<number | null>(null);
  const [icon, setIcon] = useState<string>('folder');
  const [visibility, setVisibility] = useState<Visibility | undefined>(undefined);
  const [visibilityTouched, setVisibilityTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);

  const isSystemCommon = category?.systemKey === COMMON_SYSTEM_KEY;
  const hasChildren = useMemo(
    () => (category ? categories.some((item) => item.parentId === category.id) : false),
    [categories, category],
  );

  // 父级候选仅限普通一级分类（排除自身与不可建子分类的系统「常用」分类），满足最多两层约束。
  const rootCandidates = useMemo(
    () =>
      categories.filter(
        (item) =>
          item.parentId === null &&
          item.systemKey !== COMMON_SYSTEM_KEY &&
          (!category || item.id !== category.id),
      ),
    [categories, category],
  );

  useEffect(() => {
    if (!open) return;
    submitting.current = false;
    setSaving(false);
    setError(null);
    setVisibilityTouched(false);
    if (category) {
      setName(category.name);
      setParentId(category.parentId);
      setIcon(normalizeCategoryIconKey(category.icon));
      setVisibility(category.visibility);
    } else {
      setName('');
      setParentId(defaultParentId);
      setIcon('folder');
      setVisibility(undefined);
    }
  }, [open, category, defaultParentId]);

  const selectedParentTarget: CategoryTreeTarget =
    parentId !== null ? { kind: 'categoryId', id: parentId } : { kind: 'virtual', id: 'root' };
  const parentEffectivePrivate =
    parentId !== null &&
    categories.find((item) => item.id === parentId)?.effectiveVisibility === 'private';
  const movingOutOfPrivateParent = Boolean(
    category &&
    category.effectiveVisibility === 'private' &&
    category.visibility === 'public' &&
    category.parentId !== parentId &&
    !parentEffectivePrivate,
  );

  async function handleSubmit() {
    if (submitting.current) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError('请输入分类名称');
      return;
    }
    submitting.current = true;
    setSaving(true);
    setError(null);
    try {
      const shouldSendVisibility = (!category || visibilityTouched) && visibility !== undefined;
      await onSubmit(
        {
          name: trimmed,
          parentId: hasChildren || isSystemCommon ? null : parentId,
          icon,
          ...(shouldSendVisibility ? { visibility } : {}),
        },
        category?.id,
      );
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '保存失败');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <DialogPanel
      open={open}
      onClose={onClose}
      size="md"
      scrollable={false}
      dismissible={!saving}
      title={category ? '编辑分类' : defaultParentId !== null ? '新建子分类' : '新建一级分类'}
      description="最多支持两层分类结构，支持跨上级同名，非空分类需先清空后再删除。"
    >
      <form
        noValidate
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        <div className="scrollbar-safe scroll-shadow-y min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="px-4 py-3.5 sm:px-6 sm:py-5">
            <fieldset disabled={saving} className="grid min-w-0 grid-cols-1 gap-4">
              <div className="min-w-0">
                <Label htmlFor="category-name">分类名称</Label>
                <Input
                  id="category-name"
                  name="name"
                  required
                  autoFocus
                  className="mt-1.5"
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (error) setError(null);
                  }}
                  placeholder={defaultParentId !== null ? '例如：前端框架' : '例如：研发工具'}
                />
              </div>

              <div className="min-w-0">
                <Label htmlFor="category-parent">所属层级</Label>
                <div>
                  <CategoryTreeSelect
                    id="category-parent"
                    disabled={saving || hasChildren || isSystemCommon}
                    categories={rootCandidates}
                    selected={selectedParentTarget}
                    virtualItems={ROOT_VIRTUAL_ITEM}
                    onSelect={(selection) =>
                      setParentId(selection.kind === 'category' ? selection.category.id : null)
                    }
                    label="选择上级分类"
                    placeholder="搜索一级分类"
                    className="mt-1.5 w-full"
                  />
                </div>
                {isSystemCommon ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    「常用」为系统保留的平铺一级分类，不支持添加子分类或移动到其他分类下，其余属性可自由修改。
                  </p>
                ) : hasChildren ? (
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    该分类下包含子分类，为遵守最多两层约束，仅可保留为一级分类。
                  </p>
                ) : null}
              </div>

              <div className="min-w-0">
                <Label>分类图标</Label>
                <div
                  role="group"
                  aria-label="选择分类图标"
                  className="mt-2 grid grid-cols-5 gap-1.5 sm:grid-cols-10"
                >
                  {CATEGORY_ICON_KEYS.map((key) => {
                    const OptionIcon = categoryIcon(key);
                    const active = key === icon;
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-label={`图标：${key}`}
                        aria-pressed={active}
                        onClick={() => setIcon(key)}
                        className={cn(
                          'grid size-9 cursor-pointer place-items-center rounded-xl border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/45',
                          active
                            ? 'border-primary/50 bg-accent text-primary'
                            : 'border-border/70 bg-background/60 text-muted-foreground hover:border-border-strong hover:text-foreground',
                        )}
                      >
                        <OptionIcon aria-hidden="true" className="size-4" />
                      </button>
                    );
                  })}
                </div>
              </div>

              <VisibilityField
                label="访问权限"
                value={visibility ?? defaults.data?.defaultCategoryVisibility}
                onChange={(next) => {
                  setVisibilityTouched(true);
                  setVisibility(next);
                }}
                inherited={parentEffectivePrivate}
              />
              {defaults.error && !category ? (
                <p role="alert" className="text-sm text-destructive">
                  默认权限加载失败，请明确选择公开或私有。
                  <Button type="button" variant="link" onClick={defaults.refresh}>
                    重试
                  </Button>
                </p>
              ) : null}
              {movingOutOfPrivateParent ? (
                <p className="text-xs text-muted-foreground">
                  移出私有父分类时将自动固化为私有，防止意外公开。
                </p>
              ) : null}
            </fieldset>
          </div>
        </div>
        <div className="shrink-0 border-t border-border/60 bg-popover/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] sm:px-6 sm:py-3.5">
          {error ? (
            <p role="alert" className="mb-2.5 text-xs text-destructive sm:text-sm">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2 sm:justify-end">
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={onClose}
              className="flex-1 sm:flex-none"
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={saving || (!category && !visibility && !defaults.data)}
              className="flex-1 sm:flex-none"
            >
              {saving ? '保存中…' : category ? '保存修改' : '创建分类'}
            </Button>
          </div>
        </div>
      </form>
    </DialogPanel>
  );
}
