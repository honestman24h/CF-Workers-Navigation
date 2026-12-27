import type { Settings, Visibility } from '../../shared/api/types';
import type { ViewDensity } from '../../shared/theme';

export type TransferBookmark = {
  visibility?: Visibility;
  title: string;
  url: string;
  description?: string | null;
  iconUrl?: string | null;
  sortOrder?: number;
  categorySlug?: string | null;
  addedAt?: string | null;
  pinned?: boolean;
  pinnedOrder?: number | null;
};

export type TransferCategory = {
  visibility?: Visibility;
  name: string;
  slug?: string;
  icon?: string | null;
  viewMode?: ViewDensity;
  parentSlug?: string | null;
  sortOrder?: number;
  /** 仅用于内部识别旧版 JSON v1/v2 备份中带 systemKey='common' 的系统常用分类，导出时不输出。 */
  legacyCommon?: boolean;
};

export type TransferData = {
  version: 1 | 2 | 3;
  /** 导入源格式（HTML 不含权限/完整图标元数据，strategy=update 时需保留已有字段）。 */
  sourceFormat?: ExportFormat;
  exportedAt: string;
  settings?: Partial<Settings>;
  bookmarks: TransferBookmark[];
  categories?: TransferCategory[];
};

export type { ImportStrategy, ImportSummary } from '../../shared/api/types';

export type ExportFormat = 'html' | 'json';
