import type { SnapshotPayload } from '../../shared/api/types';
import type { IconProxySigner } from '../icon-proxy';
import type { Db } from '../types';

import { toPublicSettings } from '../../shared/settings';
import { attachBookmarkIconProxies } from '../icon-proxy';
import { DEFAULT_FAVICON_PROXY_URL, getSettings } from '../settings';
import { listAllBookmarks } from './bookmarks';
import { listCategories } from './categories';

export async function getSnapshotPayload(
  db: Db,
  authed: boolean,
  persistent: boolean,
  iconSigner: IconProxySigner,
): Promise<SnapshotPayload> {
  const [fullSettings, categories, rawBookmarks] = await Promise.all([
    getSettings(db),
    listCategories(db, authed),
    listAllBookmarks(db, authed),
  ]);
  const bookmarks = await attachBookmarkIconProxies(iconSigner, rawBookmarks, {
    faviconProxyEnabled: fullSettings.faviconProxyEnabled,
    faviconProxyUrl: DEFAULT_FAVICON_PROXY_URL,
  });

  return {
    authed,
    persistent: authed ? persistent : false,
    settings: toPublicSettings(fullSettings),
    categories,
    bookmarks,
    ...(authed
      ? {
          visibilityDefaults: {
            defaultCategoryVisibility: fullSettings.defaultCategoryVisibility,
            defaultBookmarkVisibility: fullSettings.defaultBookmarkVisibility,
          },
        }
      : {}),
  };
}
