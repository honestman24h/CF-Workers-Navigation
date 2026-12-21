export interface PageDomMetadata {
  title: string;
  description: string;
  iconUrl: string;
}

/**
 * 供 scripting.executeScript 序列化注入到当前活动页面的纯 DOM 只读提取函数。
 * 注意：该函数会被浏览器序列化后在目标网页上下文执行，严禁引用任何外部变量、函数或模块导入。
 */
export function extractPageMetadataFromDom(): PageDomMetadata {
  const MAX_TITLE_LEN = 200;
  const MAX_DESC_LEN = 320;
  const MAX_URL_LEN = 2048;

  const cleanText = (raw: string | null | undefined, maxLen: number): string => {
    if (!raw) return '';
    let out = '';
    for (let i = 0; i < raw.length; i += 1) {
      const code = raw.charCodeAt(i);
      out += code <= 0x1f || code === 0x7f ? ' ' : raw[i];
    }
    const normalized = out.replace(/\s+/g, ' ').trim();
    if (!normalized) return '';
    if (normalized.length <= maxLen) return normalized;
    return `${normalized.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`;
  };

  const resolveHttpUrl = (rawHref: string | null | undefined): string => {
    const trimmed = (rawHref ?? '').trim();
    if (!trimmed) return '';
    const lower = trimmed.toLowerCase();
    // 排除显式非 http(s) 协议（data:, javascript:, blob:, chrome: 等）
    if (
      /^[a-z][a-z0-9+.-]*:/i.test(lower) &&
      !lower.startsWith('http://') &&
      !lower.startsWith('https://')
    ) {
      return '';
    }
    try {
      const resolved = new URL(trimmed, document.baseURI).toString();
      if (resolved.length > MAX_URL_LEN) return '';
      if (!resolved.startsWith('http://') && !resolved.startsWith('https://')) return '';
      for (let i = 0; i < resolved.length; i += 1) {
        const code = resolved.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) return '';
      }
      return resolved;
    } catch {
      return '';
    }
  };

  let ogTitle = '';
  let twitterTitle = '';
  let ogDescription = '';
  let twitterDescription = '';
  let metaDescription = '';

  const metas = document.querySelectorAll('meta');
  for (let i = 0; i < metas.length; i += 1) {
    const meta = metas[i];
    const name = (meta.getAttribute('name') ?? '').trim().toLowerCase();
    const property = (meta.getAttribute('property') ?? '').trim().toLowerCase();
    const content = meta.getAttribute('content') ?? '';
    if (!content) continue;
    const key = property || name;

    if (key === 'og:title' && !ogTitle) {
      ogTitle = cleanText(content, MAX_TITLE_LEN);
    } else if (key === 'twitter:title' && !twitterTitle) {
      twitterTitle = cleanText(content, MAX_TITLE_LEN);
    } else if (key === 'og:description' && !ogDescription) {
      ogDescription = cleanText(content, MAX_DESC_LEN);
    } else if (key === 'twitter:description' && !twitterDescription) {
      twitterDescription = cleanText(content, MAX_DESC_LEN);
    } else if (name === 'description' && !metaDescription) {
      metaDescription = cleanText(content, MAX_DESC_LEN);
    }
  }

  let bestIconUrl = '';
  let bestIconPriority = 0;
  const links = document.querySelectorAll('link[rel][href]');
  for (let i = 0; i < links.length; i += 1) {
    const link = links[i];
    const relTokens = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    if (relTokens.includes('mask-icon')) continue;

    let priority = 0;
    if (relTokens.includes('icon')) {
      priority = 3;
    } else if (relTokens.some((token) => token.startsWith('apple-touch-icon'))) {
      priority = 2;
    } else if (relTokens.some((token) => token.includes('icon'))) {
      priority = 1;
    }
    if (priority <= bestIconPriority) continue;

    const resolved = resolveHttpUrl(link.getAttribute('href'));
    if (resolved) {
      bestIconPriority = priority;
      bestIconUrl = resolved;
    }
  }

  const title = ogTitle || twitterTitle || cleanText(document.title, MAX_TITLE_LEN);
  const description = ogDescription || twitterDescription || metaDescription;

  return {
    title,
    description,
    iconUrl: bestIconUrl,
  };
}
