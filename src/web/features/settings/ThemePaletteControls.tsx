import type { RefObject } from 'react';

import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { isTheme, type ResolvedTheme, type Theme } from '@shared';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useRef } from 'react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { TooltipHint } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { runViewTransition } from '@/lib/viewTransition';

const THEME_ITEMS = [
  { value: 'light', label: '亮色', icon: Sun },
  { value: 'dark', label: '暗色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor },
] as const;

const themeSegmentItem =
  'group flex min-h-12 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 text-xs font-medium text-muted-foreground transition-[background-color,color,box-shadow,scale] duration-150 ease-out outline-none focus-visible:ring-2 focus-visible:ring-ring/45 motion-safe:active:scale-[0.97] data-checked:bg-card data-checked:text-foreground data-checked:shadow-xs data-checked:ring-1 data-checked:ring-primary/25 hover:text-foreground';

export type ThemeModeProps = {
  theme: Theme;
  resolvedTheme?: ResolvedTheme;
  setTheme: (theme: Theme) => void;
  originRef?: RefObject<HTMLElement | null>;
  showMetaBadges?: boolean;
};

/** 仅控制当前浏览器的亮暗主题覆盖（不写入站点默认外观）。 */
export function ThemeModePanel({
  theme,
  resolvedTheme,
  setTheme,
  originRef,
  showMetaBadges = true,
}: ThemeModeProps) {
  const isDark = resolvedTheme === 'dark';

  function handleThemeChange(value: unknown) {
    if (typeof value !== 'string' || !isTheme(value)) return;
    runViewTransition(() => setTheme(value), {
      kind: originRef?.current ? 'ripple' : 'fade',
      origin: originRef?.current,
    });
  }

  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-1.5">
        <span className="text-xs font-semibold text-muted-foreground">主题</span>
        {showMetaBadges ? (
          <span className="text-[11px] text-muted-foreground">
            {isDark ? '深色生效' : '浅色生效'}
          </span>
        ) : null}
      </div>
      <RadioGroup
        aria-label="主题"
        value={theme}
        onValueChange={handleThemeChange}
        className="grid grid-cols-3 gap-1 rounded-xl border border-border/60 bg-secondary/75 p-1"
      >
        {THEME_ITEMS.map(({ value, label, icon: Icon }) => (
          <Radio.Root key={value} value={value} className={themeSegmentItem}>
            <Icon
              aria-hidden="true"
              className="size-4 transition-colors group-data-checked:text-primary"
            />
            <span>{label}</span>
          </Radio.Root>
        ))}
      </RadioGroup>
      <p className="mt-2 px-1 text-[11px] leading-4 text-muted-foreground">
        仅保存在当前浏览器，不影响站点默认主题色与访客外观。
      </p>
    </div>
  );
}

/** 前后台共用的轻量「亮暗模式」浮层入口。 */
export function ThemeModePopover({
  theme,
  resolvedTheme,
  setTheme,
  side = 'top',
  align = 'end',
  sideOffset = 8,
  showTooltip = false,
  tooltipSide = 'right',
  tooltipOffset = 10,
  triggerClassName,
}: Omit<ThemeModeProps, 'originRef' | 'showMetaBadges'> & {
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  showTooltip?: boolean;
  tooltipSide?: 'top' | 'bottom' | 'left' | 'right';
  tooltipOffset?: number;
  triggerClassName?: string;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const currentLabel = THEME_ITEMS.find((item) => item.value === theme)?.label ?? '跟随系统';
  const TriggerIcon = resolvedTheme === 'dark' ? Moon : theme === 'system' ? Monitor : Sun;

  const triggerButton = (
    <Button
      ref={triggerRef}
      type="button"
      variant="ghost"
      size="icon"
      aria-label="外观与主题设置"
      className={cn(
        'size-10 rounded-xl p-0 text-muted-foreground hover:bg-secondary hover:text-foreground',
        triggerClassName,
      )}
    />
  );

  return (
    <Popover>
      <TooltipHint
        enabled={showTooltip}
        side={tooltipSide}
        sideOffset={tooltipOffset}
        content={`外观 · ${currentLabel}`}
      >
        <PopoverTrigger render={triggerButton}>
          <TriggerIcon aria-hidden="true" className="size-4" />
        </PopoverTrigger>
      </TooltipHint>
      <PopoverContent
        side={side}
        align={align}
        sideOffset={sideOffset}
        aria-label="外观与主题设置"
        className="glass-panel w-60 max-w-[calc(100dvw-1.5rem)] rounded-2xl border p-2.5 shadow-2xl"
      >
        <ThemeModePanel
          theme={theme}
          resolvedTheme={resolvedTheme}
          setTheme={setTheme}
          originRef={triggerRef}
        />
      </PopoverContent>
    </Popover>
  );
}
