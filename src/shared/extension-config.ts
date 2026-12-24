import { hasControlCharacters, normalizeSiteOrigin } from './url';

export const EXTENSION_TOKEN_PREFIX = 'hmn_';
const MAX_EXTENSION_TOKEN_LENGTH = 512;
const MAX_EXTENSION_BUNDLE_LENGTH = 4096;

export interface ExtensionConnectionConfig {
  siteUrl: string;
  token: string;
}

function isValidTokenCandidate(raw: string, requirePrefix: boolean): boolean {
  if (!raw || raw.length > MAX_EXTENSION_TOKEN_LENGTH) return false;
  if (/\s/.test(raw) || hasControlCharacters(raw)) return false;
  if (requirePrefix) {
    return raw.startsWith(EXTENSION_TOKEN_PREFIX) && raw.length > EXTENSION_TOKEN_PREFIX.length;
  }
  return true;
}

/**
 * 将导航站地址与扩展令牌序列化为单行紧凑 JSON 字符串，供 Web 设置页一键复制与扩展自动拆分粘贴。
 */
export function formatExtensionConnectionBundle(config: ExtensionConnectionConfig): string | null {
  const siteUrl = normalizeSiteOrigin(config.siteUrl);
  const token = config.token.trim();
  if (!siteUrl || !isValidTokenCandidate(token, false)) return null;
  return JSON.stringify({ siteUrl, token });
}

/**
 * 解析剪贴板中的扩展连接配置：
 * 1. 优先识别 Web 设置页生成的 JSON 对象 `{"siteUrl":"...","token":"..."}`；
 * 2. 兼容由空白（换行或空格）分隔的两段纯文本（一个 http(s) 站点地址与一个 `hmn_` 令牌，顺序不限）。
 */
export function parseExtensionConnectionBundle(raw: string): ExtensionConnectionConfig | null {
  if (!raw || raw.length > MAX_EXTENSION_BUNDLE_LENGTH) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (typeof record.siteUrl === 'string' && typeof record.token === 'string') {
          const siteUrl = normalizeSiteOrigin(record.siteUrl);
          const token = record.token.trim();
          if (siteUrl && isValidTokenCandidate(token, false)) {
            return { siteUrl, token };
          }
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  const parts = trimmed.split(/\s+/);
  if (parts.length !== 2) return null;

  const [first, second] = parts;
  const firstOrigin = normalizeSiteOrigin(first);
  if (firstOrigin && isValidTokenCandidate(second, true)) {
    return { siteUrl: firstOrigin, token: second };
  }

  const secondOrigin = normalizeSiteOrigin(second);
  if (secondOrigin && isValidTokenCandidate(first, true)) {
    return { siteUrl: secondOrigin, token: first };
  }

  return null;
}
