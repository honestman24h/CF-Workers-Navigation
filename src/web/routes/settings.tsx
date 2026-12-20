import { createRoute, lazyRouteComponent } from '@tanstack/react-router';

import { rootRoute } from './__root';
import { requireAuth } from './guards';

export const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  beforeLoad: requireAuth,
  component: lazyRouteComponent(() => import('@/features/settings/SettingsPage'), 'SettingsPage'),
  pendingComponent: SettingsPending,
});

function SettingsPending() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background text-muted-foreground">
      正在打开设置…
    </main>
  );
}
