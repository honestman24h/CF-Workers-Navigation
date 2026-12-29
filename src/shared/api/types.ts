import type { GlassStrength, Palette, ViewDensity } from '../theme';

/** 跨端 API DTO：Worker 与 Web 的唯一契约。 */

/** 保留的「未分类」筛选值：任何分类 slug 不得与之相同。 */
export const UNCATEGORIZED_SLUG = 'uncategorized';

/** 保留的「常用」系统视图筛选值：任何分类 slug 不得与之相同。 */
export const COMMON_SLUG = 'common';

export type Visibility = 'public' | 'private';

export type Bookmark = {
  id: number;
  visibility: Visibility;
  effectiveVisibility: Visibility;
  title: string;
  url: string;
  description: string | null;
  iconUrl: string | null;
  /** 服务端签名的同源缓存图标代理地址（公网书签享边缘缓存，私有书签仅私有缓存，内网书签为 null）。 */
  iconProxyUrl?: string | null;
  sortOrder: number;
  /** 是否置顶引用到首页顶部「常用」视图。 */
  pinned: boolean;
  /** 在「常用」视图中的排序序号（未置顶时为 null，置顶时为非负整数）。 */
  pinnedOrder: number | null;
  categoryId: number | null;
  categorySlug: string | null;
  categoryName: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BookmarkInput = {
  visibility?: Visibility;
  title: string;
  url: string;
  description?: string | null;
  iconUrl?: string | null;
  categoryId?: number | null;
  pinned?: boolean;
};

/** 单次书签批量操作最多支持的书签 ID 数量。 */
export const BOOKMARK_BATCH_MAX_IDS = 500;

export type BookmarkBatchMoveRequest = {
  action: 'move';
  ids: number[];
  categoryId: number | null;
};

export type BookmarkBatchVisibilityRequest = {
  action: 'visibility';
  ids: number[];
  visibility: Visibility;
};

export type BookmarkBatchPinRequest = {
  action: 'pin';
  ids: number[];
};

export type BookmarkBatchUnpinRequest = {
  action: 'unpin';
  ids: number[];
};

export type BookmarkBatchDeleteRequest = {
  action: 'delete';
  ids: number[];
};

export type BookmarkBatchRequest =
  | BookmarkBatchMoveRequest
  | BookmarkBatchVisibilityRequest
  | BookmarkBatchPinRequest
  | BookmarkBatchUnpinRequest
  | BookmarkBatchDeleteRequest;

export type BookmarkBatchMoveResponse = {
  affected: number;
  skippedConflicts: number;
  skippedMissing: number;
};

export type BookmarkBatchVisibilityResponse = {
  affected: number;
  inheritedPrivateCount: number;
  skippedMissing: number;
};

export type BookmarkBatchPinResponse = {
  affected: number;
  skippedAlreadyPinned: number;
  skippedMissing: number;
};

export type BookmarkBatchUnpinResponse = {
  affected: number;
  skippedNotPinned: number;
  skippedMissing: number;
};

export type BookmarkBatchDeleteResponse = {
  affected: number;
  skippedMissing: number;
};

export type BookmarkBatchResponseMap = {
  move: BookmarkBatchMoveResponse;
  visibility: BookmarkBatchVisibilityResponse;
  pin: BookmarkBatchPinResponse;
  unpin: BookmarkBatchUnpinResponse;
  delete: BookmarkBatchDeleteResponse;
};

export type BookmarkBatchResponse<T extends BookmarkBatchRequest = BookmarkBatchRequest> =
  BookmarkBatchResponseMap[T['action']];

export type Category = {
  id: number;
  visibility: Visibility;
  effectiveVisibility: Visibility;
  parentId: number | null;
  name: string;
  slug: string;
  icon: string | null;
  /** 分类书签展示视图模式（卡片 / 图标），跨设备同步并对访客生效。 */
  viewMode?: ViewDensity;
  sortOrder: number;
  /** 该分类下直属书签数。 */
  bookmarkCount: number;
};

export type CategoryInput = {
  visibility?: Visibility;
  name: string;
  parentId?: number | null;
  icon?: string | null;
  viewMode?: ViewDensity;
};

export type MetadataPreview = {
  url: string;
  title: string;
  description: string;
  iconUrl: string;
  iconProxyUrl?: string | null;
  keywords: string[];
  language: string;
  partial?: boolean;
  metadata: {
    page_url: string;
    canonical_url: string;
    keywords: string[];
    language: string;
    open_graph: Record<string, unknown>;
  };
};

export type FaviconPreview = {
  url: string;
  iconUrl: string;
  iconProxyUrl?: string | null;
  source: 'proxy' | 'none';
};

export type Settings = {
  /** 站点名片标题（1–60 字符）。 */
  siteTitle: string;
  /** 站点名片一句话简介（0–140 字符）。 */
  siteSubtitle: string;
  /** 站点默认主题色预设或 custom。 */
  defaultPalette: Palette;
  /** 自定义主题主色（6 位小写 Hex）。 */
  customPaletteColor: string;
  /** 导航首页背景图片（空串表示使用默认柔光渐变）。 */
  backgroundImageUrl: string;
  /** 是否启用背景图片。 */
  backgroundImageEnabled: boolean;
  /** 壁纸高斯模糊度（0–32px）。 */
  bgBlur: number;
  /** 壁纸遮罩浓度（0.25–0.95）。 */
  bgOverlayOpacity: number;
  /** 液态玻璃通透度档位。 */
  glassStrength: GlassStrength;
  /** 「常用」视图的区域视图模式（卡片视图 / 图标视图），跨设备同步。 */
  commonViewMode: ViewDensity;
  /** 「未分类」区域的默认书签展示视图模式（卡片视图 / 图标视图），跨设备同步。 */
  uncategorizedViewMode: ViewDensity;
  /** 新建分类默认可见性。 */
  defaultCategoryVisibility: Visibility;
  /** 新建书签默认可见性。 */
  defaultBookmarkVisibility: Visibility;
  /** 自动获取网站图标总开关。 */
  faviconProxyEnabled: boolean;
};

export type TransferFormat = 'html' | 'json';
export type ImportStrategy = 'skip' | 'create' | 'update';

export type ImportSummary = {
  categoriesFlattened: number;
  bookmarksCreated: number;
  bookmarksSkipped: number;
  bookmarksUpdated: number;
  settingsUpdated?: boolean;
  errors: string[];
};

export type PublicSettings = Pick<
  Settings,
  | 'siteTitle'
  | 'siteSubtitle'
  | 'defaultPalette'
  | 'customPaletteColor'
  | 'backgroundImageUrl'
  | 'backgroundImageEnabled'
  | 'bgBlur'
  | 'bgOverlayOpacity'
  | 'glassStrength'
  | 'commonViewMode'
  | 'uncategorizedViewMode'
>;

export type SnapshotPayload = {
  authed: boolean;
  persistent: boolean;
  settings: PublicSettings;
  categories: Category[];
  bookmarks: Bookmark[];
  visibilityDefaults?: Pick<Settings, 'defaultCategoryVisibility' | 'defaultBookmarkVisibility'>;
};

export type AuthSession = {
  id: string;
  userAgent: string;
  ip: string;
  location: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  persistent: boolean;
  current: boolean;
};

export type ApiToken = {
  id: string;
  name: string;
  tokenPrefix: string;
  createdAt: number;
  lastUsedAt: number;
};

export type CreateApiTokenResponse = {
  token: string;
  item: ApiToken;
};

export type RotateApiTokenResponse = CreateApiTokenResponse;
