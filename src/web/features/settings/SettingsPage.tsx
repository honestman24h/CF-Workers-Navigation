import { Link } from '@tanstack/react-router';
import { ArrowLeft, LayoutDashboard, LogOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { pushToast } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useAuthContext } from '@/features/auth/useAuthContext';
import { BrandIcon } from '@/features/layout/BrandIcon';
import { useAppearance, useTheme } from '@/hooks/useAppearance';

import { LoginSessionsSection } from './LoginSessionsSection';
import { AppearancePopover } from './ThemePaletteControls';

/** 极简单页设置页：当前承载「登录设备与安全」，后续 Issue 逐步汇入个性化与导入导出。 */
export function SettingsPage() {
  const auth = useAuthContext();
  const themeSettings = useTheme();
  const appearance = useAppearance();
  const [loggingOut, setLoggingOut] = useState(false);
  const logoutPending = useRef(false);

  useEffect(() => {
    document.title = '设置 · 书签柜';
  }, []);

  async function logout() {
    if (logoutPending.current) return;
    logoutPending.current = true;
    setLoggingOut(true);
    try {
      await auth.logout();
    } catch {
      pushToast('退出登录失败，请重试', 'error');
    } finally {
      logoutPending.current = false;
      setLoggingOut(false);
    }
  }

  return (
    <TooltipProvider delay={220}>
      <div className="admin-surface app-root min-h-dvh bg-background text-foreground">
        <a href="#settings-main" className="skip-link">
          跳至主内容
        </a>
        <header className="glass-surface sticky top-0 z-30 border-b border-border bg-card/90">
          <div className="mx-auto flex min-h-16 w-full max-w-5xl items-center justify-between gap-3 px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <Link
                to="/"
                search={{}}
                className="inline-flex min-h-9 shrink-0 items-center gap-2 rounded-xl px-2.5 text-sm font-medium text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/45"
              >
                <ArrowLeft aria-hidden="true" className="size-4" />
                <span>返回首页</span>
              </Link>
              <span aria-hidden="true" className="h-4 w-px bg-border" />
              <div className="flex min-w-0 items-center gap-2">
                <BrandIcon className="size-6 shrink-0" />
                <span className="truncate font-display text-sm font-semibold">设置</span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <Link
                to="/admin/settings"
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/45"
              >
                <LayoutDashboard aria-hidden="true" className="size-3.5" />
                <span className="hidden sm:inline">管理后台</span>
              </Link>
              <AppearancePopover
                theme={themeSettings.theme}
                resolvedTheme={themeSettings.resolvedTheme}
                setTheme={themeSettings.setTheme}
                palette={appearance.palette}
                setPalette={appearance.setPalette}
                customPaletteColor={appearance.customPaletteColor}
                setCustomPaletteColor={appearance.setCustomPaletteColor}
                side="bottom"
                align="end"
                sideOffset={8}
                triggerClassName="size-9 min-h-9"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={loggingOut}
                onClick={() => void logout()}
                className="text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
              >
                <LogOut aria-hidden="true" className="size-4" />
                <span className="hidden sm:inline">{loggingOut ? '退出中…' : '退出登录'}</span>
              </Button>
            </div>
          </div>
        </header>

        <main
          id="settings-main"
          className="mx-auto flex w-full max-w-4xl flex-col gap-7 px-4 py-8 sm:px-6 sm:py-10"
        >
          <div>
            <h1
              tabIndex={-1}
              className="font-display text-3xl font-semibold tracking-tight outline-none"
            >
              设置
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              查看当前有效登录设备、IP 与地区来源，并可随时撤销任意设备访问权限。
            </p>
          </div>

          <LoginSessionsSection />
        </main>
      </div>
    </TooltipProvider>
  );
}
