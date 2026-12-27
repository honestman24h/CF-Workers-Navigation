import type { Settings } from '../../shared/api/types';
import type { ViewDensity } from '../../shared/theme';

import type { TransferBookmark, TransferCategory, TransferData } from './types';

import { COMMON_SLUG } from '../../shared/api/types';
import { isViewDensity } from '../../shared/theme';
import { settingsFieldsSchema } from '../settings';
import { slugify } from '../slug';
import { isHttpUrl } from '../validation';
import { normalizeSqliteTimestamp } from './time';

const MAX_TITLE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_CATEGORY_NAME_LENGTH = 40;
const MAX_URL_LENGTH = 2048;

function visibility(value: unknown): 'public' | 'private' | undefined {
  if (value === undefined) return undefined;
  if (value === 'public' || value === 'private') return value;
  throw new Error('权限必须为 public 或 private');
}

function parsePinned(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') return value;
  throw new Error('书签置顶标记必须为布尔值');
}

function parsePinnedOrder(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  throw new Error('书签常用排序序号必须为非负整数');
}

const UNNAMED_BOOKMARK = '未命名书签';

function syntaxError(input: string, error: SyntaxError): never {
  const positionMatch = error.message.match(/position (\d+)/);
  const position = positionMatch ? Number(positionMatch[1]) : 0;
  const before = input.slice(0, position);
  const line = before.split(/\r?\n/).length;
  const column = position - before.lastIndexOf('\n');
  throw new Error(`JSON 格式有误：第 ${line} 行 第 ${column} 列（${error.message}）`);
}

function normalizeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (candidate.length > MAX_URL_LENGTH) return null;
  return isHttpUrl(candidate) ? candidate : null;
}

function normalizeIconUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  return isHttpUrl(trimmed) ? trimmed : null;
}

function normalizeCategorySlug(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const slug = slugify(value.trim()).slice(0, 64);
  return slug || null;
}

function normalizeCategory(
  raw: unknown,
  index: number,
  version: 1 | 2 | 3,
  errors: string[],
): TransferCategory | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`第 ${index + 1} 个分类不是对象，已跳过`);
    return null;
  }
  const record = raw as Record<string, unknown>;
  const name =
    typeof record.name === 'string' && record.name.trim()
      ? record.name.trim().slice(0, MAX_CATEGORY_NAME_LENGTH).trim()
      : '';
  if (!name) {
    errors.push(`第 ${index + 1} 个分类缺少名称，已跳过`);
    return null;
  }
  const slug = normalizeCategorySlug(record.slug) ?? '';
  const sortOrder =
    typeof record.sortOrder === 'number' &&
    Number.isInteger(record.sortOrder) &&
    record.sortOrder >= 0
      ? record.sortOrder
      : undefined;
  const legacyCommon = version < 3 && record.systemKey === COMMON_SLUG;
  const viewMode: ViewDensity | undefined = isViewDensity(record.viewMode)
    ? record.viewMode
    : undefined;
  return {
    name,
    slug,
    visibility: visibility(record.visibility),
    icon:
      typeof record.icon === 'string' && record.icon.trim()
        ? record.icon.trim().slice(0, 40)
        : null,
    parentSlug: normalizeCategorySlug(record.parentSlug),
    ...(sortOrder !== undefined ? { sortOrder } : {}),
    ...(legacyCommon ? { legacyCommon: true } : {}),
    ...(viewMode !== undefined ? { viewMode } : {}),
  };
}

function normalizeBookmark(raw: unknown, index: number, errors: string[]): TransferBookmark | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`第 ${index + 1} 个书签不是对象，已跳过`);
    return null;
  }
  const record = raw as Record<string, unknown>;
  const url = normalizeHttpUrl(record.url);
  if (!url) {
    errors.push(`第 ${index + 1} 个书签缺少有效的 http(s) 网址，已跳过`);
    return null;
  }
  const title =
    typeof record.title === 'string' && record.title.trim()
      ? record.title.trim().slice(0, MAX_TITLE_LENGTH).trim()
      : UNNAMED_BOOKMARK;
  const description =
    typeof record.description === 'string'
      ? record.description.slice(0, MAX_DESCRIPTION_LENGTH)
      : record.description === null
        ? null
        : undefined;
  const iconUrl = normalizeIconUrl(record.iconUrl);
  const sortOrder =
    typeof record.sortOrder === 'number' &&
    Number.isInteger(record.sortOrder) &&
    record.sortOrder >= 0
      ? record.sortOrder
      : undefined;
  const addedAt = normalizeSqliteTimestamp(record.addedAt);
  const pinned = parsePinned(record.pinned);
  const pinnedOrder = parsePinnedOrder(record.pinnedOrder);

  return {
    title,
    url,
    visibility: visibility(record.visibility),
    description,
    iconUrl,
    ...(sortOrder !== undefined ? { sortOrder } : {}),
    categorySlug: normalizeCategorySlug(record.categorySlug),
    addedAt,
    ...(pinned !== undefined ? { pinned } : {}),
    ...(pinnedOrder !== undefined ? { pinnedOrder } : {}),
  };
}

/** 从已反序列化的 JSON 对象构建 TransferData，避免 format=auto 时重复全量 JSON.parse。 */
export function parseJsonObject(parsed: unknown): TransferData {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('旧分类格式已不再支持，请使用包含 bookmarks 的 JSON 备份');
  }

  const record = parsed as Record<string, unknown>;
  const isLegacyTree =
    Array.isArray(record.categories) &&
    record.categories.some(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        (Array.isArray((item as Record<string, unknown>).children) ||
          Array.isArray((item as Record<string, unknown>).bookmarks)),
    );
  if (isLegacyTree) {
    throw new Error('旧分类格式已不再支持，请使用包含 bookmarks 的 JSON 备份');
  }
  if (record.categories !== undefined && !Array.isArray(record.categories)) {
    throw new Error('分类字段格式有误');
  }
  if (
    record.version !== undefined &&
    record.version !== 1 &&
    record.version !== 2 &&
    record.version !== 3
  ) {
    throw new Error('不支持的 JSON 备份版本');
  }
  if (!Array.isArray(record.bookmarks)) {
    throw new Error('未找到 bookmarks 数组');
  }

  const version: 1 | 2 | 3 = record.version === 3 ? 3 : record.version === 2 ? 2 : 1;
  const errors: string[] = [];
  const categories = (Array.isArray(record.categories) ? record.categories : [])
    .map((category, index) => normalizeCategory(category, index, version, errors))
    .filter((category): category is TransferCategory => category !== null);
  const bookmarks = record.bookmarks
    .map((bookmark, index) => normalizeBookmark(bookmark, index, errors))
    .filter((bookmark): bookmark is TransferBookmark => bookmark !== null);
  if (bookmarks.length === 0 && errors.length > 0) throw new Error(errors[0]);

  let settings: Partial<Settings> | undefined;
  if (record.settings !== undefined) {
    if (
      record.settings === null ||
      typeof record.settings !== 'object' ||
      Array.isArray(record.settings)
    ) {
      throw new Error('站点设置字段格式有误');
    }
    const parsedSettings = settingsFieldsSchema.safeParse(record.settings);
    if (!parsedSettings.success) {
      const firstIssue = parsedSettings.error.issues[0];
      throw new Error(
        firstIssue ? `站点设置字段有误：${firstIssue.message}` : '站点设置字段格式有误',
      );
    }
    if (Object.keys(parsedSettings.data).length > 0) {
      settings = parsedSettings.data;
    }
  }

  return {
    version,
    sourceFormat: 'json',
    exportedAt:
      typeof record.exportedAt === 'string' ? record.exportedAt : new Date().toISOString(),
    ...(settings ? { settings } : {}),
    categories,
    bookmarks,
  };
}

export function parseJson(input: string): TransferData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch (error) {
    if (error instanceof SyntaxError) syntaxError(input, error);
    throw error;
  }
  return parseJsonObject(parsed);
}
