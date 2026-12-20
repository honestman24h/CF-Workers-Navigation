import type { ResolvedTheme, Theme } from '@shared';

import { LogIn, LogOut, Settings, Settings2 } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { ThemeModePanel } from '@/features/settings/ThemePaletteControls';

import { FrontButton } from './controls';

export function NavigationMenu({
  theme,
  resolvedTheme,
  setTheme,
  authed,
  loggingOut,
  onSettings,
  onLogin,
  onLogout,
}: {
  theme: Theme;
  resolvedTheme?: ResolvedTheme;
  setTheme: (theme: Theme) => void;
  authed: boolean;
  loggingOut: boolean;
  onSettings: () => void;
  onLogin: () => void;
  onLogout: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<FrontButton aria-label="打开菜单" className="size-10 p-0" />}>
        <Settings2 aria-hidden="true" className="size-4" />
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={8}
        aria-label="导航菜单与外观设置"
        className="glass-panel w-60 max-w-[calc(100dvw-1.5rem)] gap-0 rounded-2xl border p-2.5 shadow-2xl"
      >
        <ThemeModePanel
          theme={theme}
          resolvedTheme={resolvedTheme}
          setTheme={setTheme}
          showMetaBadges={false}
        />
        <Separator className="my-2" />
        <div className="flex flex-col gap-0.5">
          {authed ? (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setOpen(false);
                  onSettings();
                }}
                className="min-h-10 w-full justify-start gap-2.5 rounded-xl px-3 text-sm font-normal"
              >
                <Settings aria-hidden="true" className="size-4 text-muted-foreground" />
                设置
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={loggingOut}
                onClick={() => {
                  setOpen(false);
                  onLogout();
                }}
                className="min-h-10 w-full justify-start gap-2.5 rounded-xl px-3 text-sm font-normal text-destructive hover:bg-destructive/12 hover:text-destructive"
              >
                <LogOut aria-hidden="true" className="size-4" />
                {loggingOut ? '退出中…' : '退出登录'}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                onLogin();
              }}
              className="min-h-10 w-full justify-start gap-2.5 rounded-xl px-3 text-sm font-normal"
            >
              <LogIn aria-hidden="true" className="size-4 text-muted-foreground" />
              管理员登录
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
