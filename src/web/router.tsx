import type { AuthContext } from '@/features/auth/context';

import {
  createRoute,
  createRouter,
  parseSearchWith,
  redirect,
  stringifySearchWith,
} from '@tanstack/react-router';

import { rootRoute } from './routes/__root';
import { adminRoute } from './routes/admin';
import { adminCategoriesRoute } from './routes/admin.categories';
import { adminDataRoute } from './routes/admin.data';
import { adminSettingsRoute } from './routes/admin.settings';
import { adminWebsitesRoute } from './routes/admin.websites';
import { indexRoute } from './routes/index';
import { loginRoute } from './routes/login';
import { settingsRoute } from './routes/settings';

const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/admin/websites', replace: true });
  },
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  settingsRoute,
  adminRoute.addChildren([
    adminIndexRoute,
    adminWebsitesRoute,
    adminCategoriesRoute,
    adminSettingsRoute,
    adminDataRoute,
  ]),
]);

/** search 参数使用普通字符串编码（URLSearchParams 风格），而非默认 JSON 编码。 */
const parseSearch = parseSearchWith((value: string) => value);
const stringifySearch = stringifySearchWith((value: unknown) => JSON.stringify(value));

const initialAuthContext: AuthContext = {
  authed: false,
  login: async () => {},
  logout: async () => {},
};

export const router = createRouter({
  routeTree,
  context: { auth: initialAuthContext },
  parseSearch,
  stringifySearch,
  defaultPreload: 'intent',
  scrollRestoration: ({ location }) => location.pathname !== '/',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
