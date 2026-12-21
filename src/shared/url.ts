export const MAX_HTTP_URL_LENGTH = 2048;

export function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseHttpUrl(raw: string, maxLength = MAX_HTTP_URL_LENGTH): URL | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLength || hasControlCharacters(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** 规范化网址用于同分类查重与跨端「是否在常用中」匹配。 */
export function normalizeUrl(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    parsed.hash = '';
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    return parsed.toString();
  } catch {
    return raw.trim().toLowerCase().replace(/\/$/, '');
  }
}

/** 跨端统一校验合法的 http(s) 绝对网址（无控制字符、含主机名且不超过长度上限）。 */
export function isHttpUrl(raw: string, maxLength = MAX_HTTP_URL_LENGTH): boolean {
  return parseHttpUrl(raw, maxLength) !== null;
}

/** 校验并归一化自部署导航站根来源（去掉尾部斜杠、路径、查询串与哈希）。 */
export function normalizeSiteOrigin(raw: string): string | null {
  return parseHttpUrl(raw)?.origin ?? null;
}
