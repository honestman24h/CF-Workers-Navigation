/**
 * D1 数据库默认标识与远端 ID 校验的单一真相来源，
 * 供 cloudflare.config.ts、drizzle.config.ts、远端迁移脚本与 CI 部署脚本共用。
 */
export const DEFAULT_D1_DATABASE_NAME = 'nav-db';
export const DEFAULT_LOCAL_D1_DATABASE_ID = '00000000-0000-4000-8000-000000000000';

const UUID_V4_PATTERN = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const HEX_32_PATTERN = /^[a-f\d]{32}$/i;
const PLACEHOLDER_HEX_IDS = new Set([
  '00000000000000000000000000000000',
  DEFAULT_LOCAL_D1_DATABASE_ID.replaceAll('-', ''),
]);

export function normalizeD1DatabaseId(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function isPlaceholderD1DatabaseId(value) {
  const normalized = normalizeD1DatabaseId(value);
  return normalized.length > 0 && PLACEHOLDER_HEX_IDS.has(normalized.replaceAll('-', ''));
}

export function isValidRemoteD1DatabaseId(value) {
  const normalized = normalizeD1DatabaseId(value);
  if (!UUID_V4_PATTERN.test(normalized) && !HEX_32_PATTERN.test(normalized)) {
    return false;
  }
  return !isPlaceholderD1DatabaseId(normalized);
}
