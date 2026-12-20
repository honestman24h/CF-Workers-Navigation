/** 跨端 API DTO：Worker 与 Web 的唯一契约。 */

/** 保留的「未分类」筛选值：任何分类 slug 不得与之相同。 */
export const UNCATEGORIZED_SLUG = 'uncategorized';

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
};

export type Category = {
  id: number;
  visibility: Visibility;
  effectiveVisibility: Visibility;
  parentId: number | null;
  name: string;
  slug: string;
  icon: string | null;
  sortOrder: number;
  /** 该分类下直属书签数。 */
  bookmarkCount: number;
};

export type CategoryInput = {
  visibility?: Visibility;
  name: string;
  parentId?: number | null;
  icon?: string | null;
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
  defaultCategoryVisibility: Visibility;
  defaultBookmarkVisibility: Visibility;
  faviconProxyUrl: string;
  faviconProxyEnabled: boolean;
  /** 导航首页背景图片（空串表示不启用）。 */
  backgroundImageUrl: string;
  /** 是否启用背景图片。 */
  backgroundImageEnabled: boolean;
};

export type TransferFormat = 'html' | 'json';
export type ImportStrategy = 'skip' | 'create' | 'update';

export type ImportSummary = {
  categoriesFlattened: number;
  bookmarksCreated: number;
  bookmarksSkipped: number;
  bookmarksUpdated: number;
  errors: string[];
};

export type PublicSettings = Pick<Settings, 'backgroundImageUrl' | 'backgroundImageEnabled'>;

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
