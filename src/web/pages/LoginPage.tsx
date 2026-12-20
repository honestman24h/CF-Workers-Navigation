import { ArrowLeft, Eye, EyeOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { ApiError } from '@/api/client';
import { BrandIcon } from '@/features/layout/BrandIcon';
import { FrontButton as Button, FrontInput as Input } from '@/features/navigation/controls';
import { useEffectiveSiteAppearance } from '@/hooks/useAppearance';

export function LoginPage({
  onSubmit,
}: {
  onSubmit: (password: string, persistent: boolean) => Promise<void>;
}) {
  const site = useEffectiveSiteAppearance();
  const siteTitle = site.siteTitle || '书签柜';
  const [password, setPassword] = useState('');
  const [persistent, setPersistent] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const passwordInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = `登录 · ${siteTitle}`;
  }, [siteTitle]);

  return (
    <main className="front-surface flex min-h-dvh items-center justify-center px-4 py-12 text-foreground sm:px-6 sm:py-16">
      <div className="w-full max-w-sm">
        <form
          noValidate
          className="glass-panel w-full rounded-3xl border p-7 sm:p-8"
          onSubmit={async (event) => {
            event.preventDefault();
            if (loading) return;
            if (!password.trim()) {
              setError('请输入管理员密码');
              passwordInput.current?.focus();
              return;
            }
            setLoading(true);
            setError(null);
            try {
              await onSubmit(password, persistent);
            } catch (caught) {
              setError(caught instanceof ApiError ? caught.message : '连接失败，请检查网络后重试');
              passwordInput.current?.focus();
            } finally {
              setLoading(false);
            }
          }}
        >
          <BrandIcon className="mb-5 size-12 rounded-2xl shadow-xs" />
          <h1
            tabIndex={-1}
            className="font-display text-2xl leading-tight font-semibold tracking-tight outline-none sm:text-3xl"
          >
            登录{siteTitle}
          </h1>
          <p className="mt-2.5 text-sm leading-6 text-muted-foreground">
            输入管理员密码，查看私有书签并整理内容。
          </p>

          <div className="mt-7 flex flex-col gap-2">
            <label htmlFor="cabinet-password" className="text-sm font-semibold">
              密码
            </label>
            <div className="relative flex items-center">
              <Input
                ref={passwordInput}
                id="cabinet-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                required
                autoFocus
                autoComplete="current-password"
                enterKeyHint="done"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'cabinet-password-error' : undefined}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (error) setError(null);
                }}
                placeholder="管理员密码"
                className="pr-12"
              />
              <button
                type="button"
                aria-pressed={showPassword}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-1 grid size-10 cursor-pointer place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/45"
              >
                {showPassword ? (
                  <EyeOff aria-hidden="true" className="size-4" />
                ) : (
                  <Eye aria-hidden="true" className="size-4" />
                )}
              </button>
            </div>
          </div>

          <label
            htmlFor="cabinet-persistent"
            className="mt-5 flex cursor-pointer items-start gap-2.5 text-sm select-none"
          >
            <input
              id="cabinet-persistent"
              name="persistent"
              type="checkbox"
              checked={persistent}
              onChange={(event) => setPersistent(event.target.checked)}
              className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary"
            />
            <span className="flex flex-col gap-0.5">
              <span className="font-medium text-foreground">信任此设备（保持登录 7 天）</span>
              <span className="text-xs leading-5 text-muted-foreground">
                仅在个人设备上勾选：允许本机离线缓存私有书签。未勾选时关闭浏览器即退出，且不落盘任何私有数据。
              </span>
            </span>
          </label>

          {error ? (
            <p id="cabinet-password-error" role="alert" className="mt-3 text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <Button tone="primary" className="mt-6 w-full" disabled={loading} type="submit">
            {loading ? '登录中…' : '登录'}
          </Button>

          <div className="mt-5 text-center">
            <a
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/45"
            >
              <ArrowLeft aria-hidden="true" className="size-3.5" />
              <span>返回首页</span>
            </a>
          </div>
        </form>
      </div>
    </main>
  );
}
