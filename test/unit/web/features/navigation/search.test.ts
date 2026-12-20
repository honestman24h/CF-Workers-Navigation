import { describe, expect, it } from 'vitest';

import { parseNavigationSearch } from '@/features/navigation/search';

describe('parseNavigationSearch', () => {
  it('keeps only trimmed q and category and drops deprecated mode/tag/untagged/engine params', () => {
    expect(
      parseNavigationSearch({
        q: '  cloudflare  ',
        category: 'dev',
        mode: 'web',
        tag: 'js',
        untagged: true,
        engine: 'google',
      }),
    ).toEqual({
      q: 'cloudflare',
      category: 'dev',
    });
    expect(parseNavigationSearch({ q: '   ', category: '' })).toEqual({});
  });
});
