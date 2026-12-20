import { describe, expect, it } from 'vitest';

import { toPublicSettings } from '@shared/settings';

describe('toPublicSettings', () => {
  it('projects only public background settings and omits admin-only fields', () => {
    const publicSettings = toPublicSettings({
      defaultCategoryVisibility: 'private',
      defaultBookmarkVisibility: 'private',
      faviconProxyUrl: 'https://proxy.example.com?d={domain}',
      faviconProxyEnabled: true,
      backgroundImageUrl: 'https://cdn.example.com/bg.webp',
      backgroundImageEnabled: true,
    } as Parameters<typeof toPublicSettings>[0] & Record<string, unknown>);

    expect(publicSettings).toEqual({
      backgroundImageUrl: 'https://cdn.example.com/bg.webp',
      backgroundImageEnabled: true,
    });
    expect(Object.keys(publicSettings).sort()).toEqual([
      'backgroundImageEnabled',
      'backgroundImageUrl',
    ]);
  });
});
