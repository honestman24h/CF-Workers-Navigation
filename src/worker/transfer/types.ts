import type { CategorySystemKey, Settings, Visibility } from '../../shared/api/types';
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
};

export type TransferCategory = {
  visibility?: Visibility;
  name: string;
  slug?: string;
  icon?: string | null;
  viewMode?: ViewDensity;
  parentSlug?: string | null;
  sortOrder?: number;
  systemKey?: CategorySystemKey | null;
};

export type TransferData = {
  version: 1 | 2;
  /** 导入源格式（HTML 不含权限/完整图标元数据，strategy=update 时需保留已有字段）。 */
  sourceFormat?: ExportFormat;
  exportedAt: string;
  settings?: Partial<Settings>;
  bookmarks: TransferBookmark[];
  categories?: TransferCategory[];
};

export type { ImportStrategy, ImportSummary } from '../../shared/api/types';

export type ExportFormat = 'html' | 'json';
