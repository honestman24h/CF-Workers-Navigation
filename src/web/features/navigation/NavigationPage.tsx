import type { Bookmark, BookmarkInput, Category } from '@shared/api/types';
import type { ViewDensity } from '@shared/theme';

import { Link, useNavigate } from '@tanstack/react-router';
import {
  ArrowRight,
  FolderPlus,
  Grid3x3,
  LayoutGrid,
  LockKeyhole,
  LogIn,
  LogOut,
  Menu as MenuIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  WifiOff,
  X,
} from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { api, ApiError } from '@/api/client';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { pushToast } from '@/components/ui/toast';
import {
  Tooltip,
  TooltipContent,
  TooltipHint,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useAuthContext } from '@/features/auth/useAuthContext';
import { useBookmarkBatch } from '@/features/bookmarks/useBookmarkBatch';
import { useBookmarkMutations } from '@/features/bookmarks/useBookmarkMutations';
import { buildCategoryTree, descendantTotals } from '@/features/categories/tree';
import { useCategoryMutations } from '@/features/categories/useCategoryMutations';
import { BrandIcon } from '@/features/layout/BrandIcon';
import { ThemeModePopover } from '@/features/settings/ThemePaletteControls';
import { useSnapshot } from '@/features/snapshot/useSnapshot';
import { useAppearance, useEffectiveSiteAppearance, useTheme } from '@/hooks/useAppearance';
import { canFocusSearch, isComposingKey, isSidebarToggleShortcut } from '@/lib/keyboard';
import { cn } from '@/lib/utils';
import { canUseViewTransition, runViewTransition } from '@/lib/viewTransition';
import { BOOKMARK_BATCH_MAX_IDS, COMMON_SLUG, UNCATEGORIZED_SLUG } from '@shared/api/types';
import {
  createBookmarkSearchIndex,
  filterIndexedBookmarks,
  listPinnedBookmarks,
} from '@shared/bookmarks';

import { BookmarkBatchBar } from './BookmarkBatchBar';
import { BookmarkBatchMoveDialog } from './BookmarkBatchMoveDialog';
import {
  BookmarkSection,
  type BookmarkActions,
  type BookmarkSelectionControl,
} from './BookmarkSection';
import { CategoryGroups, type CategoryManageActions } from './CategoryGroups';
import { CategoryNavTree } from './CategoryNavTree';
import { FrontButton } from './controls';
import { NavigationMenu } from './NavigationMenu';
import { useCategoryBrowse } from './useCategoryBrowse';

const loadBookmarkForm = () => import('@/features/bookmarks/BookmarkForm');
const BookmarkForm = lazy(() =>
  loadBookmarkForm().then((module) => ({ default: module.BookmarkForm })),
);
const loadCategoryFormDialog = () => import('@/features/categories/CategoryFormDialog');
const CategoryFormDialog = lazy(() =>
  loadCategoryFormDialog().then((module) => ({ default: module.CategoryFormDialog })),
);
const loadFrontCategoryDrawer = () => import('./FrontCategoryDrawer');
const FrontCategoryDrawer = lazy(() =>
  loadFrontCategoryDrawer().then((module) => ({ default: module.FrontCategoryDrawer })),
);
const openLink = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');

type EditorState =
  | { kind: 'new'; categoryId: number | null; pinned?: boolean }
  | { kind: 'edit'; bookmark: Bookmark }
  | null;

type CategoryEditorState =
  | { kind: 'new'; parentId: number | null }
  | { kind: 'edit'; category: Category }
  | null;

/** 认证身份变化时立即卸载全部列表与编辑草稿。 */
export function NavigationPage() {
  const auth = useAuthContext();
  return <NavigationSurface key={auth.authed ? 'admin' : 'public'} />;
}

function NavigationSurface() {
  const auth = useAuthContext();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const { density, setDensity, sidebarOpen, setSidebarOpen } = useAppearance();
  const effectiveSite = useEffectiveSiteAppearance();
  const toggleSidebar = useCallback(() => {
    setSidebarOpen((prev) => !prev);
  }, [setSidebarOpen]);
  const navigate = useNavigate();

  const [composing, setComposing] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMounted, setDrawerMounted] = useState(false);
  const [editor, setEditor] = useState<EditorState>(null);
  const [categoryEditor, setCategoryEditor] = useState<CategoryEditorState>(null);
  const [pendingDelete, setPendingDelete] = useState<Bookmark | null>(null);
  const [pendingCategoryDelete, setPendingCategoryDelete] = useState<Category | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [rawSelectedIds, setRawSelectedIds] = useState<ReadonlySet<number>>(() => new Set());
  const selectionAnchorRef = useRef<{ id: number | null; action: 'select' | 'deselect' }>({
    id: null,
    action: 'select',
  });
  const [openSortScopes, setOpenSortScopes] = useState<ReadonlySet<string>>(() => new Set());
  const [batchMoveOpen, setBatchMoveOpen] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [guestDensityByScope, setGuestDensityByScope] = useState<Record<string, ViewDensity>>({});
  const viewModeSeqByScopeRef = useRef(new Map<string, number>());
  const viewModeBaselineByScopeRef = useRef(new Map<string, ViewDensity>());
  const logoutPending = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const [highlighted, setHighlighted] = useState(-1);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!auth.authed) return;
    const preload = () => {
      void loadBookmarkForm().catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(preload);
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(preload, 300);
    return () => window.clearTimeout(id);
  }, [auth.authed]);

  useEffect(() => {
    if (drawerOpen) setDrawerMounted(true);
  }, [drawerOpen]);

  const logout = useCallback(async () => {
    if (logoutPending.current) return;
    logoutPending.current = true;
    setLoggingOut(true);
    try {
      await auth.logout();
    } catch {
      if (alive.current) pushToast('退出登录失败，请重试', 'error');
    } finally {
      logoutPending.current = false;
      if (alive.current) setLoggingOut(false);
    }
  }, [auth]);

  const unauthorized = useCallback(() => {
    void logout();
  }, [logout]);

  const snapshot = useSnapshot({
    authed: auth.authed,
    allowPrivateFallback: Boolean(auth.offline),
    onUnauthorized: unauthorized,
  });
  const visibleCategories = snapshot.categories;
  const roots = useMemo(() => buildCategoryTree(visibleCategories), [visibleCategories]);
  const totals = useMemo(() => descendantTotals(visibleCategories), [visibleCategories]);
  const bookmarkIndex = useMemo(
    () => createBookmarkSearchIndex(snapshot.bookmarks),
    [snapshot.bookmarks],
  );
  const pinnedBookmarks = useMemo(
    () => listPinnedBookmarks(snapshot.bookmarks),
    [snapshot.bookmarks],
  );
  const hasPinnedBookmarks = pinnedBookmarks.length > 0;
  const commonVisible = auth.authed || hasPinnedBookmarks;
  const categoryPathById = useMemo(() => {
    const byId = new Map(visibleCategories.map((item) => [item.id, item]));
    const paths = new Map<number, string>();
    for (const item of visibleCategories) {
      const parent = item.parentId !== null ? byId.get(item.parentId) : undefined;
      paths.set(item.id, parent ? `${parent.name} / ${item.name}` : item.name);
    }
    return paths;
  }, [visibleCategories]);
  const browse = useCategoryBrowse(roots, snapshot.data !== null, {
    commonVisible,
    hasPinnedBookmarks,
  });
  const { search, update, fallbackUncategorized, selectCategory: browseSelectCategory } = browse;

  const [draft, setDraft] = useState(search.q ?? '');
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const activeQuery = draft.trim() || undefined;
  const deferredQuery = useDeferredValue(activeQuery);
  const searching = Boolean(deferredQuery);
  const isCommonView = Boolean(!searching && browse.common);
  const isUncategorizedView = Boolean(
    !searching &&
    !isCommonView &&
    (search.category === UNCATEGORIZED_SLUG || fallbackUncategorized),
  );
  const defaultLandingSlug =
    commonVisible && hasPinnedBookmarks ? COMMON_SLUG : browse.defaultRoot?.slug;

  // 在预计算索引上执行零 URL 解析、零临时字符串分配的本地过滤（结合 useDeferredValue 保持键入 0ms 响应）
  const filteredBookmarks = useMemo(() => {
    if (searching) {
      return filterIndexedBookmarks(bookmarkIndex, { query: deferredQuery });
    }
    if (isCommonView) {
      return pinnedBookmarks;
    }
    if (isUncategorizedView) {
      return filterIndexedBookmarks(bookmarkIndex, { uncategorized: true });
    }
    return snapshot.bookmarks;
  }, [
    bookmarkIndex,
    snapshot.bookmarks,
    searching,
    deferredQuery,
    isCommonView,
    pinnedBookmarks,
    isUncategorizedView,
  ]);

  // 当前展示作用域与按区域记忆同步的视图模式（管理员切换即落库，访客本地临时覆盖不改库）
  const viewScope = useMemo(() => {
    if (searching) return { kind: 'search' as const, key: 'search' };
    if (isCommonView) return { kind: 'common' as const, key: COMMON_SLUG };
    if (browse.root) {
      return { kind: 'category' as const, key: `cat:${browse.root.id}`, category: browse.root };
    }
    return { kind: 'uncategorized' as const, key: UNCATEGORIZED_SLUG };
  }, [searching, isCommonView, browse.root]);

  const visibleBookmarksInOrder = useMemo(() => {
    if (browse.root && !searching && !isCommonView) {
      const byCat = new Map<number, Bookmark[]>();
      for (const item of snapshot.bookmarks) {
        if (item.categoryId === null) continue;
        const list = byCat.get(item.categoryId);
        if (list) list.push(item);
        else byCat.set(item.categoryId, [item]);
      }
      return [browse.root, ...browse.root.children].flatMap((cat) => byCat.get(cat.id) ?? []);
    }
    return filteredBookmarks;
  }, [browse.root, searching, isCommonView, snapshot.bookmarks, filteredBookmarks]);

  const visibleBookmarkIds = useMemo(
    () => visibleBookmarksInOrder.map((item) => item.id),
    [visibleBookmarksInOrder],
  );
  const visibleBookmarkIdSet = useMemo(() => new Set(visibleBookmarkIds), [visibleBookmarkIds]);

  const selectedIds = useMemo(() => {
    if (!selectionMode || rawSelectedIds.size === 0) return new Set<number>();
    const pruned = new Set<number>();
    for (const id of rawSelectedIds) {
      if (visibleBookmarkIdSet.has(id)) pruned.add(id);
    }
    return pruned;
  }, [selectionMode, rawSelectedIds, visibleBookmarkIdSet]);

  const selectedBookmarks = useMemo(() => {
    if (selectedIds.size === 0) return [];
    return visibleBookmarksInOrder.filter((item) => selectedIds.has(item.id));
  }, [visibleBookmarksInOrder, selectedIds]);

  const viewScopeKey = viewScope.key;
  useEffect(() => {
    setSelectionMode(false);
    setRawSelectedIds(new Set());
    selectionAnchorRef.current = { id: null, action: 'select' };
    setOpenSortScopes(new Set());
    setBatchMoveOpen(false);
    setBatchDeleteOpen(false);
  }, [viewScopeKey]);

  const clearSelection = useCallback(() => {
    setRawSelectedIds(new Set());
    selectionAnchorRef.current = { id: null, action: 'select' };
  }, []);

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setRawSelectedIds(new Set());
    selectionAnchorRef.current = { id: null, action: 'select' };
    setBatchMoveOpen(false);
    setBatchDeleteOpen(false);
  }, []);

  const overBatchLimit = selectedIds.size > BOOKMARK_BATCH_MAX_IDS;
  const wasOverBatchLimitRef = useRef(false);
  useEffect(() => {
    if (overBatchLimit && !wasOverBatchLimitRef.current) {
      pushToast(
        `已选 ${selectedIds.size} 项，单次批量操作最多支持 ${BOOKMARK_BATCH_MAX_IDS} 项，请取消部分选择后再提交`,
        'info',
      );
    }
    wasOverBatchLimitRef.current = overBatchLimit;
  }, [overBatchLimit, selectedIds.size]);

  const toggleSelectionMode = useCallback(() => {
    setSelectionMode((prev) => {
      if (prev) {
        setRawSelectedIds(new Set());
        selectionAnchorRef.current = { id: null, action: 'select' };
        setBatchMoveOpen(false);
        setBatchDeleteOpen(false);
        return false;
      }
      setOpenSortScopes(new Set());
      return true;
    });
  }, []);

  const toggleSortScope = useCallback((scopeKey: string) => {
    setOpenSortScopes((prev) => {
      const next = new Set(prev);
      if (next.has(scopeKey)) {
        next.delete(scopeKey);
      } else {
        next.add(scopeKey);
        setSelectionMode(false);
        setRawSelectedIds(new Set());
        selectionAnchorRef.current = { id: null, action: 'select' };
        setBatchMoveOpen(false);
        setBatchDeleteOpen(false);
      }
      return next;
    });
  }, []);

  const toggleSelectItem = useCallback(
    (id: number, shiftKey: boolean) => {
      setRawSelectedIds((prev) => {
        const next = new Set<number>();
        for (const existing of prev) {
          if (visibleBookmarkIdSet.has(existing)) next.add(existing);
        }

        if (shiftKey && selectionAnchorRef.current.id !== null) {
          const anchorIdx = visibleBookmarkIds.indexOf(selectionAnchorRef.current.id);
          const targetIdx = visibleBookmarkIds.indexOf(id);
          if (anchorIdx !== -1 && targetIdx !== -1) {
            const start = Math.min(anchorIdx, targetIdx);
            const end = Math.max(anchorIdx, targetIdx);
            const rangeAction = selectionAnchorRef.current.action;
            for (let idx = start; idx <= end; idx += 1) {
              const rangeId = visibleBookmarkIds[idx]!;
              if (rangeAction === 'select') next.add(rangeId);
              else next.delete(rangeId);
            }
            selectionAnchorRef.current = { id, action: rangeAction };
            return next;
          }
        }

        if (next.has(id)) {
          next.delete(id);
          selectionAnchorRef.current = { id, action: 'deselect' };
        } else {
          next.add(id);
          selectionAnchorRef.current = { id, action: 'select' };
        }
        return next;
      });
    },
    [visibleBookmarkIds, visibleBookmarkIdSet],
  );

  const toggleSelectScope = useCallback(
    (ids: readonly number[]) => {
      if (ids.length === 0) return;
      setRawSelectedIds((prev) => {
        const next = new Set<number>();
        for (const existing of prev) {
          if (visibleBookmarkIdSet.has(existing)) next.add(existing);
        }
        const allSelected = ids.every((id) => next.has(id));
        if (allSelected) {
          for (const id of ids) next.delete(id);
        } else {
          for (const id of ids) next.add(id);
        }
        selectionAnchorRef.current = { id: null, action: 'select' };
        return next;
      });
    },
    [visibleBookmarkIdSet],
  );

  const selectionControl: BookmarkSelectionControl | undefined = useMemo(
    () =>
      auth.authed
        ? {
            active: selectionMode,
            selectedIds,
            onToggleMode: toggleSelectionMode,
            onToggleItem: toggleSelectItem,
            onToggleScope: toggleSelectScope,
          }
        : undefined,
    [
      auth.authed,
      selectionMode,
      selectedIds,
      toggleSelectionMode,
      toggleSelectItem,
      toggleSelectScope,
    ],
  );

  const serverDensity: ViewDensity =
    viewScope.kind === 'category'
      ? (viewScope.category.viewMode ?? 'comfortable')
      : viewScope.kind === 'common'
        ? (snapshot.settings?.commonViewMode ?? 'comfortable')
        : viewScope.kind === 'uncategorized'
          ? (snapshot.settings?.uncategorizedViewMode ?? 'comfortable')
          : density;

  const activeDensity: ViewDensity =
    viewScope.kind === 'search'
      ? density
      : auth.authed
        ? serverDensity
        : (guestDensityByScope[viewScope.key] ?? serverDensity);

  const {
    applyCategoryViewMode,
    applyCommonViewMode,
    applyUncategorizedViewMode,
    refresh: refreshSnapshot,
  } = snapshot;
  const viewModeReady = snapshot.data !== null && !browse.invalidCategory;

  const changeViewDensity = useCallback(
    (nextMode: ViewDensity, focusFallback: HTMLElement | null) => {
      if (nextMode === activeDensity) return;
      if (viewScope.kind === 'search') {
        runViewTransition(() => setDensity(nextMode), { kind: 'fade', focusFallback });
        return;
      }
      if (!viewModeReady) return;
      if (!auth.authed) {
        const key = viewScope.key;
        runViewTransition(
          () => {
            setDensity(nextMode);
            setGuestDensityByScope((prev) => ({ ...prev, [key]: nextMode }));
          },
          { kind: 'fade', focusFallback },
        );
        return;
      }

      const scopeKey = viewScope.key;
      const seq = (viewModeSeqByScopeRef.current.get(scopeKey) ?? 0) + 1;
      viewModeSeqByScopeRef.current.set(scopeKey, seq);
      if (!viewModeBaselineByScopeRef.current.has(scopeKey)) {
        viewModeBaselineByScopeRef.current.set(scopeKey, serverDensity);
      }

      const applyOptimistic =
        viewScope.kind === 'category'
          ? (mode: ViewDensity) => applyCategoryViewMode(viewScope.category.id, mode)
          : viewScope.kind === 'common'
            ? (mode: ViewDensity) => applyCommonViewMode(mode)
            : (mode: ViewDensity) => applyUncategorizedViewMode(mode);
      const persist =
        viewScope.kind === 'category'
          ? () => api.updateCategory(viewScope.category.id, { viewMode: nextMode })
          : viewScope.kind === 'common'
            ? () => api.updateSettings({ commonViewMode: nextMode })
            : () => api.updateSettings({ uncategorizedViewMode: nextMode });

      runViewTransition(() => applyOptimistic(nextMode), { kind: 'fade', focusFallback });
      void persist()
        .then(() => {
          if (viewModeSeqByScopeRef.current.get(scopeKey) === seq) {
            viewModeBaselineByScopeRef.current.delete(scopeKey);
            if (alive.current) refreshSnapshot();
          }
        })
        .catch((caught: unknown) => {
          if (
            (caught instanceof DOMException || caught instanceof Error) &&
            caught.name === 'AbortError'
          ) {
            if (viewModeSeqByScopeRef.current.get(scopeKey) === seq) {
              viewModeBaselineByScopeRef.current.delete(scopeKey);
            }
            return;
          }
          if (caught instanceof ApiError && caught.status === 401) {
            viewModeBaselineByScopeRef.current.delete(scopeKey);
            unauthorized();
            return;
          }
          if (viewModeSeqByScopeRef.current.get(scopeKey) === seq) {
            const baseline = viewModeBaselineByScopeRef.current.get(scopeKey) ?? serverDensity;
            viewModeBaselineByScopeRef.current.delete(scopeKey);
            if (alive.current) {
              applyOptimistic(baseline);
              refreshSnapshot();
              pushToast(
                caught instanceof Error ? caught.message : '视图模式保存失败，请重试',
                'error',
              );
            }
          }
        });
    },
    [
      activeDensity,
      applyCategoryViewMode,
      applyCommonViewMode,
      applyUncategorizedViewMode,
      auth.authed,
      refreshSnapshot,
      serverDensity,
      setDensity,
      unauthorized,
      viewModeReady,
      viewScope,
    ],
  );

  const siteTitle = snapshot.settings?.siteTitle || effectiveSite.siteTitle || '书签柜';
  const siteSubtitle =
    snapshot.settings?.siteSubtitle ?? effectiveSite.siteSubtitle ?? '精选个人与公开分享网站导航';
  const isAllPrivateGuestEmpty =
    !auth.authed &&
    snapshot.data !== null &&
    visibleCategories.length === 0 &&
    snapshot.bookmarks.length === 0 &&
    !searching;

  const effectiveResolvedTheme = resolvedTheme ?? (theme === 'dark' ? 'dark' : 'light');
  const currentScopeLabel = isAllPrivateGuestEmpty
    ? siteTitle
    : isCommonView
      ? '常用'
      : (browse.root?.name ?? (isUncategorizedView ? '未分类' : siteTitle));

  useEffect(() => {
    document.title = isAllPrivateGuestEmpty
      ? siteTitle
      : searching
        ? `站内搜索 · ${siteTitle}`
        : !search.category && (isCommonView || browse.root)
          ? siteTitle
          : currentScopeLabel !== siteTitle
            ? `${currentScopeLabel} · ${siteTitle}`
            : siteTitle;
  }, [
    isAllPrivateGuestEmpty,
    searching,
    search.category,
    isCommonView,
    browse.root,
    currentScopeLabel,
    siteTitle,
  ]);

  useEffect(() => {
    setDraft(search.q ?? '');
    setHighlighted(-1);
  }, [search.q, search.category]);

  useEffect(() => {
    if (composing || draft.trim() === (search.q ?? '')) return;
    const timer = window.setTimeout(() => {
      void update((prev) => ({ ...prev, q: draft.trim() || undefined }), true);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [draft, search.q, update, composing]);

  useEffect(() => {
    const anyModalOpen =
      editor !== null ||
      categoryEditor !== null ||
      pendingDelete !== null ||
      pendingCategoryDelete !== null ||
      batchMoveOpen ||
      batchDeleteOpen ||
      drawerOpen;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && selectionMode && !anyModalOpen) {
        if (isComposingKey(event)) return;
        const target = event.target;
        if (
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement
        ) {
          return;
        }
        event.preventDefault();
        exitSelectionMode();
        return;
      }
      if (isSidebarToggleShortcut(event)) {
        if (anyModalOpen) return;
        event.preventDefault();
        toggleSidebar();
        return;
      }
      if (!anyModalOpen && canFocusSearch(event)) {
        event.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    editor,
    categoryEditor,
    pendingDelete,
    pendingCategoryDelete,
    batchMoveOpen,
    batchDeleteOpen,
    drawerOpen,
    selectionMode,
    exitSelectionMode,
    toggleSidebar,
  ]);

  const selectCategory = useCallback(
    (category?: string) => {
      void browseSelectCategory(category, draftRef.current);
    },
    [browseSelectCategory],
  );
  const clearSearch = useCallback(() => {
    setDraft('');
    void update((previous) => ({ ...previous, q: undefined }), true);
  }, [update]);

  const mutations = useBookmarkMutations({
    onContentChange() {
      snapshot.refresh();
    },
    onSuccess(change) {
      if (!alive.current) return;
      if (change.kind === 'created' || change.kind === 'updated') {
        setEditor(null);
        pushToast('书签已保存', 'success');
      } else if (change.kind === 'deleted') {
        setPendingDelete(null);
        pushToast('书签已删除', 'success');
      } else if (change.kind === 'addedToCommon') {
        pushToast('已添加到常用', 'success');
      } else if (change.kind === 'removedFromCommon') {
        pushToast('已从常用移除', 'success');
      }
    },
    onError(message) {
      if (alive.current) pushToast(message, 'error');
    },
    onUnauthorized: unauthorized,
  });

  const batch = useBookmarkBatch({
    onContentChange() {
      snapshot.refresh();
    },
    onError(message) {
      if (alive.current) pushToast(message, 'error');
    },
    onUnauthorized: unauthorized,
  });

  async function submitBatchMove(categoryId: number | null) {
    const ids = selectedBookmarks.map((item) => item.id);
    if (ids.length === 0) return;
    const result = await batch.move(ids, categoryId);
    if (!alive.current || !result) return;
    setBatchMoveOpen(false);
    clearSelection();
    const parts: string[] = [];
    if (result.affected > 0) parts.push(`已移动 ${result.affected} 条书签`);
    if (result.skippedConflicts > 0) parts.push(`跳过 ${result.skippedConflicts} 条重复网址`);
    if (result.skippedMissing > 0) parts.push(`${result.skippedMissing} 条已不存在`);
    const summary = parts.length > 0 ? parts.join('，') : '所选书签均已在目标分类中';
    pushToast(summary, result.affected > 0 ? 'success' : 'info');
  }

  async function submitBatchVisibility(visibility: 'public' | 'private') {
    const ids = selectedBookmarks.map((item) => item.id);
    if (ids.length === 0) return;
    const result = await batch.setVisibility(ids, visibility);
    if (!alive.current || !result) return;
    clearSelection();
    if (result.affected === 0) {
      pushToast('所选书签已不存在', 'info');
      return;
    }
    const label = visibility === 'public' ? '公开' : '私有';
    const parts = [`已将 ${result.affected} 条书签设为${label}`];
    if (visibility === 'public' && result.inheritedPrivateCount > 0) {
      parts.push(`其中 ${result.inheritedPrivateCount} 条因所属私有分类仍对外保持私有`);
    }
    if (result.skippedMissing > 0) {
      parts.push(`跳过 ${result.skippedMissing} 条已不存在的书签`);
    }
    pushToast(parts.join('，'), 'success');
  }

  async function submitBatchPin() {
    const ids = selectedBookmarks.map((item) => item.id);
    if (ids.length === 0) return;
    const result = await batch.pin(ids);
    if (!alive.current || !result) return;
    clearSelection();
    const parts: string[] = [];
    if (result.affected > 0) parts.push(`已将 ${result.affected} 条书签加入常用`);
    if (result.skippedAlreadyPinned > 0)
      parts.push(`跳过 ${result.skippedAlreadyPinned} 条已在常用中`);
    if (result.skippedMissing > 0) parts.push(`${result.skippedMissing} 条已不存在`);
    const summary = parts.length > 0 ? parts.join('，') : '所选书签均已在常用中';
    pushToast(summary, result.affected > 0 ? 'success' : 'info');
  }

  async function submitBatchUnpin() {
    const ids = selectedBookmarks.map((item) => item.id);
    if (ids.length === 0) return;
    const result = await batch.unpin(ids);
    if (!alive.current || !result) return;
    clearSelection();
    const parts: string[] = [];
    if (result.affected > 0) parts.push(`已将 ${result.affected} 条书签移出常用`);
    if (result.skippedNotPinned > 0) parts.push(`跳过 ${result.skippedNotPinned} 条未在常用中`);
    if (result.skippedMissing > 0) parts.push(`${result.skippedMissing} 条已不存在`);
    const summary = parts.length > 0 ? parts.join('，') : '所选书签均未在常用中';
    pushToast(summary, result.affected > 0 ? 'success' : 'info');
  }

  async function confirmBatchDelete() {
    const ids = selectedBookmarks.map((item) => item.id);
    if (ids.length === 0) return;
    const result = await batch.remove(ids);
    if (!alive.current || !result) return;
    setBatchDeleteOpen(false);
    clearSelection();
    if (result.affected > 0 && result.skippedMissing > 0) {
      pushToast(
        `已删除 ${result.affected} 条书签，跳过 ${result.skippedMissing} 条已不存在的书签`,
        'success',
      );
    } else if (result.affected > 0) {
      pushToast(`已删除 ${result.affected} 条书签`, 'success');
    } else {
      pushToast('所选书签已不存在', 'info');
    }
  }

  const categoryMutations = useCategoryMutations({
    onRefresh: snapshot.refresh,
    onSuccess: (message) => {
      if (alive.current) pushToast(message, 'success');
    },
    onError: (message) => {
      if (alive.current) pushToast(message, 'error');
    },
    onUnauthorized: unauthorized,
  });

  const categoryActions: CategoryManageActions = useMemo(
    () => ({
      busy: categoryMutations.busy,
      onCreate: (parentId) => setCategoryEditor({ kind: 'new', parentId }),
      onEdit: (category) => setCategoryEditor({ kind: 'edit', category }),
      onToggleVisibility: (category) => void categoryMutations.toggleVisibility(category),
      onDelete: (category) => setPendingCategoryDelete(category),
      onReorder: (parentId, orderedIds, rollbackIds) => {
        void categoryMutations.reorder(orderedIds, rollbackIds, (ids) =>
          snapshot.applyCategoriesOrder(parentId, ids),
        );
      },
    }),
    [categoryMutations, snapshot.applyCategoriesOrder],
  );

  async function confirmDeleteCategory() {
    if (!pendingCategoryDelete) return;
    const target = pendingCategoryDelete;
    const ok = await categoryMutations.remove(target);
    if (!alive.current) return;
    if (ok) {
      setPendingCategoryDelete(null);
      if (search.category === target.slug) {
        void update({ ...search, category: undefined }, true);
      }
    } else {
      snapshot.refresh();
    }
  }

  const pendingCategoryDeleteMeta = useMemo(() => {
    if (!pendingCategoryDelete) return null;
    const latest =
      visibleCategories.find((item) => item.id === pendingCategoryDelete.id) ??
      pendingCategoryDelete;
    const childCount = visibleCategories.filter(
      (item) => item.parentId === pendingCategoryDelete.id,
    ).length;
    const bookmarkCount = latest.bookmarkCount;
    const blocked = childCount > 0 || bookmarkCount > 0;
    const parts: string[] = [];
    if (childCount > 0) parts.push(`${childCount} 个子分类`);
    if (bookmarkCount > 0) parts.push(`${bookmarkCount} 个书签`);
    return { childCount, bookmarkCount, blocked, parts };
  }, [pendingCategoryDelete, visibleCategories]);

  const currentDefaultCategoryId = useMemo(() => {
    if (isCommonView || isUncategorizedView) return null;
    if (search.category) {
      const matched = visibleCategories.find((item) => item.slug === search.category);
      if (matched) return matched.id;
    }
    return browse.root?.id ?? null;
  }, [isCommonView, isUncategorizedView, search.category, visibleCategories, browse.root]);

  const preloadEditor = useCallback(() => {
    void loadBookmarkForm();
  }, []);
  const openCreateBookmark = useCallback(
    (categoryId: number | null, options?: { pinned?: boolean }) => {
      setEditor({ kind: 'new', categoryId, pinned: options?.pinned });
    },
    [],
  );
  const notifyMessage = useCallback((message: string, kind?: 'success' | 'error' | 'info') => {
    pushToast(
      message,
      kind ?? (message.includes('失败') || message.includes('异常') ? 'error' : 'info'),
    );
  }, []);

  async function saveBookmark(value: BookmarkInput) {
    const payload = editor?.kind === 'new' && editor.pinned ? { ...value, pinned: true } : value;
    await mutations.save(payload, editor?.kind === 'edit' ? editor.bookmark.id : undefined);
  }
  async function confirmDeleteBookmark() {
    if (!pendingDelete) return;
    await mutations.remove(pendingDelete.id);
  }

  const handleEditBookmark = useCallback((bookmark: Bookmark) => {
    setEditor({ kind: 'edit', bookmark });
  }, []);
  const handleDeleteBookmark = useCallback((bookmark: Bookmark) => {
    setPendingDelete(bookmark);
  }, []);
  const handleToggleVisibility = useCallback(
    (bookmark: Bookmark) => {
      void mutations.toggleVisibility(bookmark);
    },
    [mutations.toggleVisibility],
  );
  const handleToggleCommon = useCallback(
    (bookmark: Bookmark) => {
      void mutations.setPinned(bookmark, !bookmark.pinned);
    },
    [mutations.setPinned],
  );

  const actions: BookmarkActions = useMemo(
    () => ({
      authed: auth.authed,
      density: activeDensity,
      pendingIds: mutations.pendingIds,
      categoryPathById,
      domainById: bookmarkIndex.domainById,
      onCreate: openCreateBookmark,
      onPreloadEditor: preloadEditor,
      onEdit: handleEditBookmark,
      onToggleCommon: handleToggleCommon,
      onToggleVisibility: handleToggleVisibility,
      onDelete: handleDeleteBookmark,
      onSelectCategory: selectCategory,
      onReorder: snapshot.applyBookmarksOrder,
      onReorderPinned: snapshot.applyPinnedBookmarksOrder,
      onReorderCommitted: snapshot.refresh,
      onNotice: notifyMessage,
      onUnauthorized: unauthorized,
    }),
    [
      auth.authed,
      activeDensity,
      mutations.pendingIds,
      categoryPathById,
      bookmarkIndex.domainById,
      openCreateBookmark,
      preloadEditor,
      handleEditBookmark,
      handleToggleCommon,
      handleToggleVisibility,
      handleDeleteBookmark,
      selectCategory,
      snapshot.applyBookmarksOrder,
      snapshot.applyPinnedBookmarksOrder,
      snapshot.refresh,
      notifyMessage,
      unauthorized,
    ],
  );

  function submitSearch() {
    if (composing) return;
    if (searching && highlighted >= 0 && filteredBookmarks[highlighted]) {
      openLink(filteredBookmarks[highlighted].url);
      return;
    }
    void update({ ...search, q: activeQuery }, true);
  }

  const goLogin = useCallback(() => {
    void navigate({
      to: '/login',
      search: { redirect: window.location.pathname + window.location.search },
      viewTransition: canUseViewTransition(),
    });
  }, [navigate]);
  const goSettings = useCallback(() => {
    void navigate({ to: '/settings', viewTransition: canUseViewTransition() });
  }, [navigate]);

  if (isAllPrivateGuestEmpty) {
    return (
      <div className="front-surface flex min-h-dvh flex-col text-foreground">
        <a href="#front-main" className="skip-link">
          跳至主内容
        </a>
        <header className="glass-surface sticky top-0 z-30 border-b">
          <div className="mx-auto flex h-16 w-full max-w-5xl items-center justify-between gap-3 px-4 sm:px-6">
            <Link
              to="/"
              search={{}}
              className="flex min-w-0 items-center gap-2.5 rounded-xl text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
            >
              <BrandIcon className="size-8 shrink-0" />
              <strong className="truncate font-display text-sm font-semibold sm:text-base">
                {siteTitle}
              </strong>
            </Link>
            <div className="flex shrink-0 items-center gap-1.5">
              <ThemeModePopover
                theme={theme}
                resolvedTheme={effectiveResolvedTheme}
                setTheme={setTheme}
                side="bottom"
                align="end"
                sideOffset={8}
                triggerClassName="size-9 min-h-9 rounded-xl"
              />
              <FrontButton
                tone="subtle"
                aria-label="管理员登录"
                onClick={goLogin}
                className="min-h-9 gap-1.5 rounded-xl px-3 text-xs"
              >
                <LogIn aria-hidden="true" className="size-3.5" />
                <span>登录</span>
              </FrontButton>
            </div>
          </div>
        </header>

        <main className="mx-auto flex w-full max-w-lg flex-1 items-center justify-center px-4 py-12 sm:px-6">
          <section
            aria-label={siteTitle}
            className="glass-panel flex w-full flex-col items-center rounded-3xl border px-7 py-12 text-center sm:px-10"
          >
            <BrandIcon className="mb-5 size-14 rounded-2xl shadow-sm" />
            <h1
              id="front-main"
              tabIndex={-1}
              className="font-display text-2xl font-semibold tracking-tight text-foreground outline-none sm:text-3xl"
            >
              {siteTitle}
            </h1>
            {siteSubtitle ? (
              <p className="mt-2.5 text-sm leading-6 text-muted-foreground sm:text-base">
                {siteSubtitle}
              </p>
            ) : null}
            <div className="mt-6 flex items-center gap-2 rounded-full border border-border/80 bg-background/55 px-3.5 py-1.5 text-xs text-muted-foreground">
              <LockKeyhole aria-hidden="true" className="size-3.5 text-primary" />
              <span>当前为纯个人空间，暂无公开分享的书签</span>
            </div>
            <FrontButton tone="primary" onClick={goLogin} className="mt-7 min-h-11 px-6">
              <LogIn aria-hidden="true" className="size-4" />
              <span>管理员登录</span>
            </FrontButton>
          </section>
        </main>

        <footer className="mx-auto flex w-full max-w-5xl items-center justify-center border-t border-border/70 px-4 py-4 text-xs text-muted-foreground sm:px-6">
          <span>{siteTitle}</span>
        </footer>
      </div>
    );
  }

  return (
    <div
      data-sidebar-state={sidebarOpen ? 'expanded' : 'collapsed'}
      className={cn(
        'front-surface min-h-dvh pb-[max(2rem,env(safe-area-inset-bottom))] text-foreground lg:grid lg:pb-0 motion-safe:lg:transition-[grid-template-columns] motion-safe:lg:duration-180 motion-safe:lg:ease-[cubic-bezier(0.22,1,0.36,1)]',
        sidebarOpen ? 'lg:grid-cols-[264px_minmax(0,1fr)]' : 'lg:grid-cols-[72px_minmax(0,1fr)]',
      )}
    >
      <div aria-hidden="true" className="scroll-progress-bar" />
      <a href="#front-main" className="skip-link">
        跳至主内容
      </a>

      {/* 移动端 / 平板端吸顶顶栏 */}
      <header className="glass-surface sticky top-0 z-30 flex h-16 items-center justify-between gap-2 border-b px-3 sm:px-5 lg:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <FrontButton
            aria-label="打开分类导航"
            aria-expanded={drawerOpen}
            onPointerEnter={() => void loadFrontCategoryDrawer()}
            onFocus={() => void loadFrontCategoryDrawer()}
            onClick={() => setDrawerOpen(true)}
            className="size-11 p-0"
          >
            <MenuIcon aria-hidden="true" className="size-5" />
          </FrontButton>
          <Link
            to="/"
            search={{}}
            className="flex min-w-0 items-center gap-2.5 rounded-xl text-foreground"
          >
            <BrandIcon className="size-8 shrink-0" />
            <div className="min-w-0">
              <strong className="block truncate font-display text-sm font-semibold">
                {siteTitle}
              </strong>
              <span className="block truncate text-[0.6875rem] text-muted-foreground">
                {currentScopeLabel}
              </span>
            </div>
          </Link>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {auth.authed ? (
            <FrontButton
              tone="subtle"
              onPointerEnter={preloadEditor}
              onFocus={preloadEditor}
              onClick={() =>
                openCreateBookmark(
                  isCommonView ? null : currentDefaultCategoryId,
                  isCommonView ? { pinned: true } : undefined,
                )
              }
              className="size-10 min-h-10 p-0 text-primary sm:w-auto sm:px-3"
            >
              <Plus className="size-4" />
              <span className="hidden sm:inline">添加书签</span>
              <span className="sr-only sm:hidden">添加书签</span>
            </FrontButton>
          ) : null}
          <NavigationMenu
            theme={theme}
            resolvedTheme={effectiveResolvedTheme}
            setTheme={setTheme}
            authed={auth.authed}
            loggingOut={loggingOut}
            onLogout={() => void logout()}
            onSettings={goSettings}
            onLogin={goLogin}
          />
        </div>
      </header>

      {/* 桌面端可折叠左侧边栏 */}
      <TooltipProvider delay={220} closeDelay={0}>
        <aside
          id="front-sidebar"
          data-state={sidebarOpen ? 'expanded' : 'collapsed'}
          className={cn(
            'glass-surface hidden border-r lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-full lg:flex-col lg:justify-between lg:[contain:layout_style]',
            sidebarOpen ? 'lg:px-4 lg:py-5' : 'lg:items-center lg:px-2 lg:py-4',
          )}
        >
          <div
            className={cn(
              'flex min-h-0 w-full flex-1 flex-col',
              sidebarOpen ? 'gap-4' : 'items-center gap-3',
            )}
          >
            <div
              className={cn(
                'flex w-full items-center gap-2',
                sidebarOpen ? 'justify-between' : 'justify-center',
              )}
            >
              {sidebarOpen ? (
                <Link
                  key="brand-link"
                  to="/"
                  search={{}}
                  className="flex min-w-0 items-center gap-3 rounded-xl px-2 text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
                >
                  <BrandIcon className="size-9 shrink-0" />
                  <div className="min-w-0">
                    <strong className="block truncate font-display text-base font-semibold">
                      {siteTitle}
                    </strong>
                    <span className="block truncate text-xs text-muted-foreground">
                      {siteSubtitle || '网站导航'}
                    </span>
                  </div>
                </Link>
              ) : null}

              <Tooltip key="sidebar-toggle" disabled={sidebarOpen}>
                <TooltipTrigger
                  render={
                    <FrontButton
                      aria-label={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
                      aria-expanded={sidebarOpen}
                      aria-controls="front-sidebar"
                      title={
                        sidebarOpen ? '收起为图标栏 (⌘B / Ctrl+B)' : '展开侧边栏 (⌘B / Ctrl+B)'
                      }
                      onClick={toggleSidebar}
                      className={cn(
                        'group relative rounded-xl p-0',
                        sidebarOpen ? 'size-9 min-h-9' : 'grid size-11 place-items-center',
                      )}
                    />
                  }
                >
                  {sidebarOpen ? (
                    <PanelLeftClose aria-hidden="true" className="size-4" />
                  ) : (
                    <>
                      <BrandIcon className="size-9 shrink-0 group-focus-visible:scale-90 group-focus-visible:opacity-0 motion-safe:transition-[opacity,scale] motion-safe:duration-150 hover-capable:group-hover:scale-90 hover-capable:group-hover:opacity-0" />
                      <PanelLeftOpen
                        aria-hidden="true"
                        className="pointer-events-none absolute size-4.5 scale-90 text-foreground opacity-0 group-focus-visible:scale-100 group-focus-visible:opacity-100 motion-safe:transition-[opacity,scale] motion-safe:duration-150 hover-capable:group-hover:scale-100 hover-capable:group-hover:opacity-100"
                      />
                    </>
                  )}
                </TooltipTrigger>
                {!sidebarOpen ? (
                  <TooltipContent side="right" sideOffset={10}>
                    展开侧边栏 (⌘B / Ctrl+B)
                  </TooltipContent>
                ) : null}
              </Tooltip>
            </div>

            <CategoryNavTree
              roots={roots}
              totals={totals}
              showCommon={commonVisible}
              commonCount={pinnedBookmarks.length}
              commonActive={isCommonView}
              uncategorizedActive={isUncategorizedView}
              activeRoot={browse.activeRoot}
              defaultLandingSlug={defaultLandingSlug}
              selectedCategory={search.category}
              collapsed={!sidebarOpen}
              authed={auth.authed}
              categoryActions={categoryActions}
              onSelectCategory={selectCategory}
            />
          </div>

          {sidebarOpen ? (
            <div className="flex w-full items-center justify-between gap-1 border-t border-border/70 pt-2.5">
              {auth.authed ? (
                <FrontButton
                  tone="quiet"
                  onClick={goSettings}
                  aria-label="设置"
                  className="min-h-9 gap-2 rounded-xl px-2.5 text-xs font-medium pointer-coarse:min-h-11"
                >
                  <Settings aria-hidden="true" className="size-4 shrink-0" />
                  <span>设置</span>
                </FrontButton>
              ) : (
                <FrontButton
                  tone="quiet"
                  onClick={goLogin}
                  aria-label="管理员登录"
                  className="min-h-9 gap-2 rounded-xl px-2.5 text-xs font-medium pointer-coarse:min-h-11"
                >
                  <LogIn aria-hidden="true" className="size-4 shrink-0" />
                  <span>登录</span>
                </FrontButton>
              )}

              <div className="flex items-center gap-0.5">
                <ThemeModePopover
                  theme={theme}
                  resolvedTheme={effectiveResolvedTheme}
                  setTheme={setTheme}
                  side="top"
                  align="end"
                  showTooltip
                  tooltipSide="top"
                  tooltipOffset={8}
                  triggerClassName="size-9 min-h-9 rounded-xl pointer-coarse:size-11"
                />

                {auth.authed ? (
                  <TooltipHint
                    side="top"
                    sideOffset={8}
                    content={loggingOut ? '退出中…' : '退出登录'}
                  >
                    <FrontButton
                      tone="quiet"
                      aria-label="退出登录"
                      disabled={loggingOut}
                      onClick={() => void logout()}
                      className="size-9 min-h-9 rounded-xl p-0 text-muted-foreground hover:bg-destructive/12 hover:text-destructive pointer-coarse:size-11"
                    >
                      <LogOut aria-hidden="true" className="size-4" />
                    </FrontButton>
                  </TooltipHint>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="flex w-full flex-col items-center gap-1.5 border-t border-border/70 pt-2.5">
              <ThemeModePopover
                theme={theme}
                resolvedTheme={effectiveResolvedTheme}
                setTheme={setTheme}
                side="right"
                align="end"
                showTooltip
                triggerClassName="size-11"
              />
              {auth.authed ? (
                <>
                  <TooltipHint content="设置">
                    <FrontButton
                      tone="quiet"
                      aria-label="设置"
                      onClick={goSettings}
                      className="size-11 rounded-xl p-0"
                    >
                      <Settings aria-hidden="true" className="size-4" />
                    </FrontButton>
                  </TooltipHint>
                  <TooltipHint content={loggingOut ? '退出中…' : '退出登录'}>
                    <FrontButton
                      tone="quiet"
                      aria-label="退出登录"
                      disabled={loggingOut}
                      onClick={() => void logout()}
                      className="size-11 rounded-xl p-0 text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
                    >
                      <LogOut aria-hidden="true" className="size-4" />
                    </FrontButton>
                  </TooltipHint>
                </>
              ) : (
                <TooltipHint content="管理员登录">
                  <FrontButton
                    tone="quiet"
                    aria-label="管理员登录"
                    onClick={goLogin}
                    className="size-11 rounded-xl p-0"
                  >
                    <LogIn aria-hidden="true" className="size-4" />
                  </FrontButton>
                </TooltipHint>
              )}
            </div>
          )}
        </aside>
      </TooltipProvider>

      <div
        className={cn(
          'flex min-w-0 flex-1 flex-col justify-between px-4 py-5 sm:px-6 lg:px-8 lg:py-7',
          auth.authed && selectionMode && selectedIds.size > 0 && 'pb-28 lg:pb-24',
        )}
      >
        <main className="mx-auto w-full max-w-[90rem] min-w-0 flex-1">
          <div className="glass-panel mb-5 flex flex-wrap items-center justify-between gap-3 rounded-3xl border px-5 py-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3.5">
              <BrandIcon className="hidden size-11 shrink-0 rounded-2xl shadow-xs sm:block" />
              <div className="min-w-0">
                <h1
                  id="front-main"
                  tabIndex={-1}
                  className="truncate font-display text-xl font-semibold tracking-tight text-foreground outline-none sm:text-2xl"
                >
                  {siteTitle}
                </h1>
                <p className="mt-0.5 truncate text-xs text-muted-foreground sm:text-sm">
                  {siteSubtitle ? `${siteSubtitle} · ` : ''}
                  <span className="tabular-nums">
                    {roots.length} 个分类 · {snapshot.bookmarks.length} 个书签
                  </span>
                </p>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="视图模式"
                className="inline-flex rounded-xl border border-border/75 bg-background/50 p-0.5"
              >
                <FrontButton
                  aria-label="卡片视图"
                  aria-pressed={activeDensity === 'comfortable'}
                  title="卡片视图"
                  disabled={!searching && !viewModeReady}
                  onClick={(event) => changeViewDensity('comfortable', event.currentTarget)}
                  className={cn(
                    'min-h-9 gap-1.5 rounded-lg px-2.5 text-xs',
                    activeDensity === 'comfortable'
                      ? 'bg-card font-semibold text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:bg-transparent hover:text-foreground',
                  )}
                >
                  <LayoutGrid aria-hidden="true" className="size-3.5" />
                  <span className="hidden sm:inline">卡片</span>
                </FrontButton>
                <FrontButton
                  aria-label="图标视图"
                  aria-pressed={activeDensity === 'compact'}
                  title="图标视图"
                  disabled={!searching && !viewModeReady}
                  onClick={(event) => changeViewDensity('compact', event.currentTarget)}
                  className={cn(
                    'min-h-9 gap-1.5 rounded-lg px-2.5 text-xs',
                    activeDensity === 'compact'
                      ? 'bg-card font-semibold text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:bg-transparent hover:text-foreground',
                  )}
                >
                  <Grid3x3 aria-hidden="true" className="size-3.5" />
                  <span className="hidden sm:inline">图标</span>
                </FrontButton>
              </div>
              {auth.authed ? (
                <FrontButton
                  tone="primary"
                  onPointerEnter={preloadEditor}
                  onFocus={preloadEditor}
                  onClick={() =>
                    openCreateBookmark(
                      isCommonView ? null : currentDefaultCategoryId,
                      isCommonView ? { pinned: true } : undefined,
                    )
                  }
                  className="hidden min-h-10 px-4 lg:inline-flex"
                >
                  <Plus aria-hidden="true" className="size-4" />
                  添加书签
                </FrontButton>
              ) : null}
            </div>
          </div>

          <search
            aria-label="站内搜索书签"
            className="glass-panel mb-6 block rounded-2xl border p-3 sm:p-3.5"
          >
            <form
              onSubmit={(event) => {
                event.preventDefault();
                submitSearch();
              }}
              className="flex min-h-12 items-center gap-2 rounded-xl border border-input bg-background/65 px-3.5 py-1 shadow-2xs transition-[border-color,box-shadow,background-color] focus-within:border-primary focus-within:bg-background/90 focus-within:ring-2 focus-within:ring-ring/25 sm:min-h-13 sm:px-4"
            >
              <Search aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
              <input
                ref={input}
                type="search"
                name="q"
                enterKeyHint="search"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)}
                aria-describedby="search-keyboard-help"
                maxLength={100}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setHighlighted(-1);
                }}
                aria-label="搜索站内书签"
                placeholder="即时搜索标题、简介或网址…（按 / 聚焦）"
                className="min-w-0 flex-1 bg-transparent px-1.5 text-base outline-none placeholder:text-muted-foreground"
                onKeyDown={(event) => {
                  if (isComposingKey(event.nativeEvent)) {
                    if (event.key === 'Enter') event.preventDefault();
                    return;
                  }
                  if (event.key === 'Escape') {
                    clearSearch();
                    return;
                  }
                  if (
                    searching &&
                    filteredBookmarks.length &&
                    (event.key === 'ArrowDown' || event.key === 'ArrowUp')
                  ) {
                    event.preventDefault();
                    setHighlighted((prev) =>
                      event.key === 'ArrowDown'
                        ? (prev + 1) % filteredBookmarks.length
                        : prev <= 0
                          ? filteredBookmarks.length - 1
                          : prev - 1,
                    );
                  }
                }}
              />
              {draft ? (
                <FrontButton
                  className="control-enter size-9 rounded-lg p-0"
                  aria-label="清除搜索"
                  onClick={clearSearch}
                >
                  <X aria-hidden="true" className="size-4" />
                </FrontButton>
              ) : null}
              <FrontButton
                type="submit"
                tone="primary"
                disabled={!activeQuery}
                className="size-9 rounded-lg p-0"
                aria-label="搜索站内"
              >
                <ArrowRight aria-hidden="true" className="size-4" />
              </FrontButton>
            </form>
            <p id="search-keyboard-help" className="sr-only" role="status">
              {`输入关键词即时过滤，上下方向键选择结果，回车打开。${highlighted >= 0 ? `当前选择：${filteredBookmarks[highlighted]?.title ?? ''}` : ''}`}
            </p>
          </search>

          {snapshot.offline ? (
            <div
              role="status"
              aria-live="polite"
              className="glass-surface mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-2.5 text-sm text-foreground"
            >
              <span className="flex items-center gap-2">
                <WifiOff aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span>
                  <strong className="font-semibold">离线模式</strong>
                  <span className="ml-2 text-muted-foreground">
                    当前正在浏览本地缓存快照，恢复网络后可刷新获取最新数据。
                  </span>
                </span>
              </span>
              <FrontButton
                tone="subtle"
                disabled={snapshot.refreshing}
                onClick={snapshot.refresh}
                className="min-h-8 px-3 text-xs"
              >
                {snapshot.refreshing ? '刷新中…' : '重新连接'}
              </FrontButton>
            </div>
          ) : null}

          {snapshot.error ? (
            <div
              role="alert"
              className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl border border-destructive/30 bg-destructive/8 px-4 py-3 text-sm text-destructive"
            >
              <span>{snapshot.error}</span>
              <FrontButton tone="subtle" onClick={snapshot.refresh}>
                重试加载
              </FrontButton>
            </div>
          ) : null}

          {browse.missingCategory ? (
            <p role="status" className="mb-4 text-sm text-muted-foreground">
              分类不存在或无权访问，已返回默认入口。
            </p>
          ) : null}

          {snapshot.loading && !snapshot.data ? (
            <p className="py-6 text-center text-sm text-muted-foreground">正在加载导航数据…</p>
          ) : null}

          {snapshot.data && !browse.invalidCategory ? (
            browse.root && !searching && !isCommonView ? (
              <CategoryGroups
                root={browse.root}
                bookmarks={snapshot.bookmarks}
                selectedSlug={search.category}
                actions={actions}
                categoryActions={auth.authed ? categoryActions : undefined}
                openSortScopes={openSortScopes}
                onToggleSortScope={toggleSortScope}
                selection={selectionControl}
              />
            ) : (
              <>
                {auth.authed && !searching && roots.length === 0 ? (
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-border bg-card/70 px-4 py-3 text-sm">
                    <span className="text-muted-foreground">
                      还没有任何分类，可随时新建一级分类来整理书签。
                    </span>
                    <FrontButton
                      tone="subtle"
                      onClick={() => setCategoryEditor({ kind: 'new', parentId: null })}
                      className="min-h-9 gap-1.5 px-3 text-xs text-primary"
                    >
                      <FolderPlus aria-hidden="true" className="size-3.5" />
                      <span>新建一级分类</span>
                    </FrontButton>
                  </div>
                ) : null}
                <BookmarkSection
                  key={searching ? 'search' : isCommonView ? COMMON_SLUG : UNCATEGORIZED_SLUG}
                  common={isCommonView}
                  root={searching ? undefined : browse.root}
                  selectedSlug={
                    searching
                      ? undefined
                      : isCommonView
                        ? COMMON_SLUG
                        : fallbackUncategorized
                          ? UNCATEGORIZED_SLUG
                          : search.category
                  }
                  items={filteredBookmarks}
                  searching={searching}
                  reorderable={isCommonView || isUncategorizedView}
                  sortActive={openSortScopes.has(viewScopeKey)}
                  onToggleSort={() => toggleSortScope(viewScopeKey)}
                  selection={selectionControl}
                  actions={actions}
                  highlighted={highlighted}
                  activeQuery={deferredQuery}
                  onRemoveQuery={clearSearch}
                  onClear={clearSearch}
                />
              </>
            )
          ) : null}
        </main>
        <footer className="mx-auto mt-8 flex w-full max-w-[90rem] items-center justify-between border-t border-border/70 pt-4 text-xs text-muted-foreground">
          <span>{siteTitle}</span>
          <span>按 / 搜索 · ⌘B / Ctrl+B 折叠侧栏</span>
        </footer>
      </div>

      {drawerMounted ? (
        <Suspense fallback={null}>
          <FrontCategoryDrawer
            open={drawerOpen}
            onOpenChange={setDrawerOpen}
            siteTitle={siteTitle}
            roots={roots}
            totals={totals}
            showCommon={commonVisible}
            commonCount={pinnedBookmarks.length}
            commonActive={isCommonView}
            uncategorizedActive={isUncategorizedView}
            activeRoot={browse.activeRoot}
            defaultLandingSlug={defaultLandingSlug}
            selectedCategory={search.category}
            onSelectCategory={selectCategory}
            theme={theme}
            resolvedTheme={effectiveResolvedTheme}
            setTheme={setTheme}
            authed={auth.authed}
            loggingOut={loggingOut}
            categoryActions={auth.authed ? categoryActions : undefined}
            onSettings={goSettings}
            onLogin={goLogin}
            onLogout={() => void logout()}
          />
        </Suspense>
      ) : null}

      {auth.authed && editor ? (
        <Suspense
          fallback={
            <p
              role="status"
              className="glass-surface overlay-enter fixed right-4 bottom-4 z-50 rounded-xl border border-border bg-popover p-4 text-sm shadow-lg"
            >
              正在打开编辑器…
            </p>
          }
        >
          <BookmarkForm
            open
            bookmark={editor.kind === 'edit' ? editor.bookmark : undefined}
            defaultCategoryId={editor.kind === 'new' ? editor.categoryId : null}
            onClose={() => setEditor(null)}
            onSubmit={saveBookmark}
            availableCategories={visibleCategories}
          />
        </Suspense>
      ) : null}

      {auth.authed && categoryEditor ? (
        <Suspense
          fallback={
            <p
              role="status"
              className="glass-surface overlay-enter fixed right-4 bottom-4 z-50 rounded-xl border border-border bg-popover p-4 text-sm shadow-lg"
            >
              正在打开分类编辑器…
            </p>
          }
        >
          <CategoryFormDialog
            open
            category={categoryEditor.kind === 'edit' ? categoryEditor.category : undefined}
            defaultParentId={categoryEditor.kind === 'new' ? categoryEditor.parentId : null}
            categories={visibleCategories}
            onClose={() => setCategoryEditor(null)}
            onSubmit={async (payload, id) => {
              await categoryMutations.save(payload, id);
            }}
          />
        </Suspense>
      ) : null}

      {auth.authed && selectionMode ? (
        <BookmarkBatchBar
          selectedCount={selectedIds.size}
          isCommonView={isCommonView}
          canPin={selectedBookmarks.some((item) => !item.pinned)}
          canUnpin={selectedBookmarks.some((item) => item.pinned)}
          busy={batch.busy}
          onMove={() => setBatchMoveOpen(true)}
          onSetVisibility={(visibility) => void submitBatchVisibility(visibility)}
          onPin={() => void submitBatchPin()}
          onUnpin={() => void submitBatchUnpin()}
          onDelete={() => setBatchDeleteOpen(true)}
          onClear={clearSelection}
        />
      ) : null}

      {auth.authed ? (
        <BookmarkBatchMoveDialog
          open={batchMoveOpen}
          selectedBookmarks={selectedBookmarks}
          categories={visibleCategories}
          busy={batch.busy}
          onClose={() => setBatchMoveOpen(false)}
          onSubmit={submitBatchMove}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(auth.authed && batchDeleteOpen && !isCommonView && selectedIds.size > 0)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setBatchDeleteOpen(false);
        }}
        title={`永久删除 ${selectedIds.size} 条书签？`}
        description={`即将永久删除所选的 ${selectedIds.size} 条书签，删除后无法恢复。`}
        confirmLabel={batch.busy ? '删除中…' : '确认删除'}
        busy={batch.busy}
        onConfirm={() => void confirmBatchDelete()}
      />

      <ConfirmDialog
        open={Boolean(auth.authed && pendingDelete)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingDelete(null);
        }}
        title={pendingDelete ? `删除书签「${pendingDelete.title}」？` : ''}
        description="删除后无法恢复，请确认是否彻底删除此书签。"
        confirmLabel={
          pendingDelete && mutations.pendingIds.has(pendingDelete.id) ? '删除中…' : '确认删除'
        }
        busy={Boolean(pendingDelete && mutations.pendingIds.has(pendingDelete.id))}
        onConfirm={() => void confirmDeleteBookmark()}
      />

      <ConfirmDialog
        open={Boolean(auth.authed && pendingCategoryDelete)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingCategoryDelete(null);
        }}
        title={
          pendingCategoryDelete
            ? pendingCategoryDeleteMeta?.blocked
              ? `无法删除分类「${pendingCategoryDelete.name}」`
              : `删除分类「${pendingCategoryDelete.name}」？`
            : ''
        }
        description={
          pendingCategoryDeleteMeta?.blocked
            ? `该分类下还有 ${pendingCategoryDeleteMeta.parts.join('和')}，请先将其移走或删除后再删除此分类。`
            : '删除后无法恢复，请确认是否删除此空分类。'
        }
        cancelLabel={pendingCategoryDeleteMeta?.blocked ? '知道了' : '取消'}
        hideConfirm={Boolean(pendingCategoryDeleteMeta?.blocked)}
        confirmLabel={categoryMutations.busy ? '删除中…' : '确认删除'}
        busy={categoryMutations.busy}
        onConfirm={() => void confirmDeleteCategory()}
      />
    </div>
  );
}
