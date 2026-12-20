import type { AuthContext } from '@/features/auth/context';

import { createRouter, parseSearchWith, stringifySearchWith } from '@tanstack/react-router';

import { rootRoute } from './routes/__root';
import { indexRoute } from './routes/index';
import { loginRoute } from './routes/login';
import { settingsRoute } from './routes/settings';

const routeTree = rootRoute.addChildren([indexRoute, loginRoute, settingsRoute]);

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
