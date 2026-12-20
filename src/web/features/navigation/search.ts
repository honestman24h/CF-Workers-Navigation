export type NavigationSearch = {
  q?: string;
  category?: string;
};

export function parseNavigationSearch(raw: Record<string, unknown>): NavigationSearch {
  const search: NavigationSearch = {};
  for (const key of ['q', 'category'] as const) {
    const value = raw[key];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      const text = String(value).trim();
      if (text) search[key] = text;
    }
  }
  return search;
}
