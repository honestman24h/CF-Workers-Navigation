import type { Settings } from '@shared/api/types';

import { Radio } from '@base-ui/react/radio';
import { RadioGroup as BaseRadioGroup } from '@base-ui/react/radio-group';
import {
  CUSTOM_PALETTE_SWATCHES,
  DEFAULT_BG_BLUR,
  DEFAULT_BG_OVERLAY_OPACITY,
  DEFAULT_CUSTOM_PALETTE_COLOR,
  GLASS_STRENGTH_OPTIONS,
  MAX_BG_BLUR,
  MAX_BG_OVERLAY_OPACITY,
  MIN_BG_BLUR,
  MIN_BG_OVERLAY_OPACITY,
  PALETTE_OPTIONS,
  clampBgBlur,
  clampBgOverlayOpacity,
  deriveCustomPaletteTokens,
  isGlassStrength,
  isPalette,
  isValidHexColor,
  normalizeHexColor,
  toPublicSettings,
} from '@shared';
import { Check, ExternalLink, Palette, RotateCcw, Shield } from 'lucide-react';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';

import { ApiError, api } from '@/api/client';
import { ImageWithFallback } from '@/components/ImageWithFallback';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { pushToast } from '@/components/ui/toast';
import { useAuthContext } from '@/features/auth/useAuthContext';
import { BrandIcon } from '@/features/layout/BrandIcon';
import { updateSnapshotSettings } from '@/features/snapshot/store';
import { setVisibilityDefaultsCache, VisibilityField } from '@/features/visibility/VisibilityField';
import { useApiData } from '@/hooks/useApiData';
import { setSiteAppearancePreview, useTheme } from '@/hooks/useAppearance';
import { cn } from '@/lib/utils';

import { isValidHttpUrl, validateSiteSettingsDraft } from './settingsValidation';

export function SiteSettingsForm({ refreshKey = 0 }: { refreshKey?: number }) {
  const auth = useAuthContext();
  const { resolvedTheme } = useTheme();
  const loadSettings = useCallback((signal: AbortSignal) => api.getSettings(signal), []);
  const {
    data: settings,
    loading,
    error: loadError,
    refresh,
    setData,
  } = useApiData(loadSettings, { onUnauthorized: () => void auth.logout() });

  useEffect(() => {
    if (refreshKey > 0) refresh();
  }, [refreshKey, refresh]);

  const [draft, setDraft] = useState<Settings | null>(null);
  const [hexInput, setHexInput] = useState(DEFAULT_CUSTOM_PALETTE_COLOR);
  const [hexInvalid, setHexInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  const [debouncedBgUrl, setDebouncedBgUrl] = useState('');

  useEffect(() => {
    if (!settings) return;
    setDraft(settings);
    setHexInput(normalizeHexColor(settings.customPaletteColor));
    setHexInvalid(false);
    setVisibilityDefaultsCache(settings);
  }, [settings]);

  // 实时所见即所得预览：仅覆盖内存 preview store，不污染本地存储或服务端只读缓存；离开页自动回滚。
  useEffect(() => {
    if (!draft) return;
    const validCustom = isValidHexColor(draft.customPaletteColor)
      ? normalizeHexColor(draft.customPaletteColor)
      : normalizeHexColor(settings?.customPaletteColor);
    setSiteAppearancePreview(
      toPublicSettings({
        ...draft,
        customPaletteColor: validCustom,
      }),
    );
  }, [draft, settings?.customPaletteColor]);

  useEffect(() => {
    return () => {
      setSiteAppearancePreview(null);
    };
  }, []);

  const rawBgUrl = draft?.backgroundImageUrl?.trim() ?? '';
  useEffect(() => {
    if (!rawBgUrl) {
      setDebouncedBgUrl('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedBgUrl(isValidHttpUrl(rawBgUrl) ? rawBgUrl : '');
    }, 300);
    return () => window.clearTimeout(timer);
  }, [rawBgUrl]);

  const dirty = Boolean(draft && settings && JSON.stringify(draft) !== JSON.stringify(settings));

  function update(patch: Partial<Settings>) {
    setDraft((current) => (current ? { ...current, ...patch } : current));
    setError(null);
    setInvalidField(null);
  }

  function revert() {
    if (!settings) return;
    setDraft(settings);
    setHexInput(normalizeHexColor(settings.customPaletteColor));
    setHexInvalid(false);
    setError(null);
    setInvalidField(null);
    setSiteAppearancePreview(null);
  }

  async function save() {
    if (!draft || !dirty || saving) return;
    if (draft.defaultPalette === 'custom' && hexInvalid) {
      setInvalidField('site-custom-palette-hex');
      setError('请输入有效的 3 位或 6 位 Hex 颜色值（如 #0369a1）');
      requestAnimationFrame(() => document.getElementById('site-custom-palette-hex')?.focus());
      return;
    }
    const normalizedDraft: Settings = {
      ...draft,
      siteTitle: draft.siteTitle.trim(),
      siteSubtitle: draft.siteSubtitle.trim(),
      backgroundImageUrl: draft.backgroundImageUrl.trim(),
      customPaletteColor: normalizeHexColor(draft.customPaletteColor),
    };
    const issue = validateSiteSettingsDraft(normalizedDraft);
    if (issue) {
      setInvalidField(issue.field);
      setError(issue.message);
      requestAnimationFrame(() => document.getElementById(issue.field)?.focus());
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await api.updateSettings(normalizedDraft);
      setData(saved);
      setDraft(saved);
      setHexInput(normalizeHexColor(saved.customPaletteColor));
      setHexInvalid(false);
      updateSnapshotSettings(saved);
      setVisibilityDefaultsCache(saved);
      setSiteAppearancePreview(null);
      pushToast('站点设置已保存并同步', 'success');
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        await auth.logout();
        return;
      }
      setError(caught instanceof Error ? caught.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  if (loading && !draft) {
    return <Skeleton className="h-72 w-full rounded-2xl" />;
  }

  if (loadError && !draft) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>{loadError}</span>
          <Button variant="outline" size="sm" onClick={refresh}>
            重试
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (!draft) return null;

  const customTokens = deriveCustomPaletteTokens(
    isValidHexColor(draft.customPaletteColor)
      ? draft.customPaletteColor
      : DEFAULT_CUSTOM_PALETTE_COLOR,
  );
  const customSwatch =
    resolvedTheme === 'dark' ? customTokens.darkPrimary : customTokens.lightPrimary;
  const overlayPercent = Math.round(draft.bgOverlayOpacity * 100);
  const overlayMinPercent = Math.round(MIN_BG_OVERLAY_OPACITY * 100);
  const overlayMaxPercent = Math.round(MAX_BG_OVERLAY_OPACITY * 100);

  return (
    <div className="flex flex-col gap-6">
      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-6">
        <Card className="glass-panel rounded-3xl border ring-0 [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(7)]">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Palette aria-hidden="true" className="size-4.5 text-primary" />
              <h2>站点个性化与液态玻璃</h2>
            </CardTitle>
            <CardDescription>
              以下配置持久化至 D1，跨设备与对所有访客同步生效。修改时实时预览，点击底部保存后生效。
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            {/* 所见即所得液态玻璃实时预览卡 */}
            <div className="liquid-glass-stage relative overflow-hidden rounded-2xl border border-border p-4 sm:p-5">
              {draft.backgroundImageEnabled && debouncedBgUrl ? (
                <>
                  <img
                    src={debouncedBgUrl}
                    alt=""
                    aria-hidden="true"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="pointer-events-none absolute inset-0 size-full object-cover"
                    style={{ filter: `blur(${Math.min(draft.bgBlur, 24)}px)` }}
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0"
                    style={{
                      backgroundColor: `rgb(var(--bg-overlay-rgb) / ${draft.bgOverlayOpacity})`,
                    }}
                  />
                </>
              ) : null}
              <div className="glass-surface relative flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-4">
                <div className="flex min-w-0 items-center gap-3">
                  <BrandIcon className="size-10 shrink-0 rounded-xl shadow-xs" />
                  <div className="min-w-0">
                    <p className="truncate font-display text-base font-semibold text-foreground">
                      {draft.siteTitle.trim() || '书签柜'}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {draft.siteSubtitle.trim() || '精选个人与公开分享网站导航'}
                    </p>
                  </div>
                </div>
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-xs">
                  实时预览
                  <ExternalLink aria-hidden="true" className="size-3" />
                </span>
              </div>
            </div>

            <FieldGroup>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field data-invalid={invalidField === 'site-title'}>
                  <FieldLabel htmlFor="site-title">站点名称</FieldLabel>
                  <Input
                    id="site-title"
                    value={draft.siteTitle}
                    maxLength={60}
                    aria-invalid={invalidField === 'site-title'}
                    onChange={(event) => update({ siteTitle: event.target.value })}
                    placeholder="书签柜"
                  />
                  <FieldDescription>显示在首页站点名片、浏览器标题与登录页。</FieldDescription>
                </Field>
                <Field data-invalid={invalidField === 'site-subtitle'}>
                  <FieldLabel htmlFor="site-subtitle">一句话简介</FieldLabel>
                  <Input
                    id="site-subtitle"
                    value={draft.siteSubtitle}
                    maxLength={140}
                    aria-invalid={invalidField === 'site-subtitle'}
                    onChange={(event) => update({ siteSubtitle: event.target.value })}
                    placeholder="精选个人与公开分享网站导航"
                  />
                  <FieldDescription>展示在站点名片与纯个人模式空态页中。</FieldDescription>
                </Field>
              </div>

              <Field>
                <FieldLabel>站点默认主题色</FieldLabel>
                <BaseRadioGroup
                  aria-label="站点默认主题色"
                  value={draft.defaultPalette}
                  onValueChange={(value) => {
                    if (isPalette(value)) update({ defaultPalette: value });
                  }}
                  className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5"
                >
                  {PALETTE_OPTIONS.map((option) => {
                    const swatch = resolvedTheme === 'dark' ? option.dark : option.light;
                    return (
                      <Radio.Root
                        key={option.id}
                        value={option.id}
                        className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-border bg-background/55 px-3 py-2 text-left text-sm font-medium text-muted-foreground transition-colors outline-none hover:border-border-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/45 data-checked:border-primary/55 data-checked:bg-accent data-checked:text-foreground"
                      >
                        <span
                          aria-hidden="true"
                          className="size-3.5 shrink-0 rounded-full ring-1 ring-black/10 forced-color-adjust-none dark:ring-white/15"
                          style={{ backgroundColor: swatch }}
                        />
                        <span className="min-w-0 flex-1 truncate">{option.label}</span>
                        <Radio.Indicator className="shrink-0">
                          <Check aria-hidden="true" className="size-4 text-primary" />
                        </Radio.Indicator>
                      </Radio.Root>
                    );
                  })}
                  <Radio.Root
                    value="custom"
                    className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-border bg-background/55 px-3 py-2 text-left text-sm font-medium text-muted-foreground transition-colors outline-none hover:border-border-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/45 data-checked:border-primary/55 data-checked:bg-accent data-checked:text-foreground"
                  >
                    <span
                      aria-hidden="true"
                      className="size-3.5 shrink-0 rounded-full ring-2 ring-primary/35 ring-offset-1 ring-offset-background forced-color-adjust-none"
                      style={{ backgroundColor: customSwatch }}
                    />
                    <span className="min-w-0 flex-1 truncate">自定义</span>
                    <Radio.Indicator className="shrink-0">
                      <Check aria-hidden="true" className="size-4 text-primary" />
                    </Radio.Indicator>
                  </Radio.Root>
                </BaseRadioGroup>

                {draft.defaultPalette === 'custom' ? (
                  <div className="mt-2.5 rounded-2xl border border-border/75 bg-secondary/45 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <label
                          htmlFor="site-custom-palette-color"
                          className="relative grid size-10 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-xl border border-border-strong bg-background shadow-2xs forced-color-adjust-none focus-within:ring-2 focus-within:ring-ring"
                          title="选择主色"
                        >
                          <span
                            aria-hidden="true"
                            className="size-6.5 rounded-lg ring-1 ring-black/10 dark:ring-white/15"
                            style={{ backgroundColor: normalizeHexColor(draft.customPaletteColor) }}
                          />
                          <input
                            id="site-custom-palette-color"
                            type="color"
                            aria-label="选择自定义主色"
                            value={normalizeHexColor(draft.customPaletteColor)}
                            onChange={(event) => {
                              const next = normalizeHexColor(event.target.value);
                              setHexInput(next);
                              setHexInvalid(false);
                              update({ customPaletteColor: next });
                            }}
                            className="absolute inset-0 size-full cursor-pointer opacity-0"
                          />
                        </label>
                        <div className="w-32">
                          <Input
                            id="site-custom-palette-hex"
                            aria-label="自定义主色十六进制值"
                            aria-invalid={hexInvalid || invalidField === 'site-custom-palette-hex'}
                            spellCheck={false}
                            autoCapitalize="none"
                            value={hexInput}
                            onChange={(event) => {
                              const next = event.target.value;
                              setHexInput(next);
                              if (isValidHexColor(next)) {
                                setHexInvalid(false);
                                update({ customPaletteColor: normalizeHexColor(next) });
                              } else {
                                setHexInvalid(true);
                              }
                            }}
                            placeholder="#0369a1"
                            className="h-10 font-mono text-xs uppercase"
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {CUSTOM_PALETTE_SWATCHES.map((hex) => {
                            const active = normalizeHexColor(draft.customPaletteColor) === hex;
                            return (
                              <button
                                key={hex}
                                type="button"
                                aria-label={`使用推荐配色 ${hex}`}
                                aria-pressed={active}
                                onClick={() => {
                                  setHexInput(hex);
                                  setHexInvalid(false);
                                  update({ customPaletteColor: hex });
                                }}
                                className={cn(
                                  'size-6 shrink-0 cursor-pointer rounded-full ring-1 ring-black/15 transition-transform forced-color-adjust-none outline-none hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring dark:ring-white/20',
                                  active &&
                                    'ring-2 ring-primary ring-offset-2 ring-offset-background',
                                )}
                                style={{ backgroundColor: hex }}
                              />
                            );
                          })}
                        </div>
                      </div>
                      {normalizeHexColor(draft.customPaletteColor) !==
                      DEFAULT_CUSTOM_PALETTE_COLOR ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setHexInput(DEFAULT_CUSTOM_PALETTE_COLOR);
                            setHexInvalid(false);
                            update({ customPaletteColor: DEFAULT_CUSTOM_PALETTE_COLOR });
                          }}
                        >
                          <RotateCcw className="size-3.5" />
                          恢复默认
                        </Button>
                      ) : null}
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">
                      {hexInvalid
                        ? '请输入 3 位或 6 位 Hex 颜色值（如 #0369a1）。'
                        : '系统将自动按 WCAG AA (>= 4.5:1) 校准浅色与深色模式主色及文字对比度。'}
                    </p>
                  </div>
                ) : null}
              </Field>

              <Field>
                <FieldLabel>液态玻璃通透度</FieldLabel>
                <BaseRadioGroup
                  aria-label="液态玻璃通透度"
                  value={draft.glassStrength}
                  onValueChange={(value) => {
                    if (isGlassStrength(value)) update({ glassStrength: value });
                  }}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                >
                  {GLASS_STRENGTH_OPTIONS.map((option) => (
                    <Radio.Root
                      key={option.id}
                      value={option.id}
                      className="flex min-h-14 cursor-pointer flex-col gap-0.5 rounded-xl border border-border bg-background/55 px-3.5 py-2.5 text-left transition-colors outline-none hover:border-border-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/45 data-checked:border-primary/55 data-checked:bg-accent"
                    >
                      <span className="flex items-center justify-between text-sm font-medium text-foreground">
                        <span>{option.label}</span>
                        <Radio.Indicator>
                          <Check aria-hidden="true" className="size-4 text-primary" />
                        </Radio.Indicator>
                      </span>
                      <span className="text-xs text-muted-foreground">{option.description}</span>
                    </Radio.Root>
                  ))}
                </BaseRadioGroup>
              </Field>

              <div className="rounded-2xl border border-border/70 bg-background/35 p-4">
                <FieldGroup>
                  <Field orientation="horizontal">
                    <FieldLabel htmlFor="background-enabled">启用自定义背景壁纸</FieldLabel>
                    <Switch
                      id="background-enabled"
                      checked={draft.backgroundImageEnabled}
                      onCheckedChange={(checked) => update({ backgroundImageEnabled: checked })}
                    />
                  </Field>
                  <Field data-invalid={invalidField === 'background-url'}>
                    <FieldLabel htmlFor="background-url">壁纸图片网址</FieldLabel>
                    <div className="flex flex-wrap gap-2">
                      <Input
                        id="background-url"
                        type="url"
                        inputMode="url"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-invalid={invalidField === 'background-url'}
                        value={draft.backgroundImageUrl}
                        onChange={(event) => update({ backgroundImageUrl: event.target.value })}
                        placeholder="https://example.com/wallpaper.jpg"
                        className="min-w-0 flex-1"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!draft.backgroundImageUrl}
                        onClick={() => update({ backgroundImageUrl: '' })}
                      >
                        清除
                      </Button>
                    </div>
                    <FieldDescription>
                      关闭后使用内置柔光渐变底色；开启后建议选用宽幅 HTTPS 壁纸。
                    </FieldDescription>
                  </Field>
                  {debouncedBgUrl ? (
                    <ImageWithFallback
                      src={debouncedBgUrl}
                      alt="背景预览"
                      loading="lazy"
                      className="h-36 w-full rounded-xl border border-border object-cover"
                      fallback={
                        <div className="flex h-36 w-full items-center justify-center rounded-xl border border-dashed border-border bg-secondary/40 text-xs text-muted-foreground">
                          背景图片预览加载失败，请检查网址是否可访问
                        </div>
                      }
                    />
                  ) : null}

                  <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                    <Field>
                      <div className="flex items-center justify-between gap-2">
                        <FieldLabel htmlFor="site-bg-blur">壁纸模糊度</FieldLabel>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-medium text-foreground tabular-nums">
                            {draft.bgBlur}px
                          </span>
                          {draft.bgBlur !== DEFAULT_BG_BLUR ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label="重置壁纸模糊度"
                              onClick={() => update({ bgBlur: DEFAULT_BG_BLUR })}
                            >
                              <RotateCcw />
                            </Button>
                          ) : null}
                        </div>
                      </div>
                      <input
                        id="site-bg-blur"
                        type="range"
                        min={MIN_BG_BLUR}
                        max={MAX_BG_BLUR}
                        step={1}
                        value={draft.bgBlur}
                        aria-valuetext={`${draft.bgBlur}px`}
                        onChange={(event) =>
                          update({ bgBlur: clampBgBlur(Number(event.target.value)) })
                        }
                        style={
                          {
                            '--slider-progress': `${((draft.bgBlur - MIN_BG_BLUR) / (MAX_BG_BLUR - MIN_BG_BLUR)) * 100}%`,
                          } as CSSProperties
                        }
                        className="appearance-slider"
                      />
                    </Field>

                    <Field>
                      <div className="flex items-center justify-between gap-2">
                        <FieldLabel htmlFor="site-bg-overlay-opacity">壁纸遮罩浓度</FieldLabel>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-medium text-foreground tabular-nums">
                            {overlayPercent}%
                          </span>
                          {draft.bgOverlayOpacity !== DEFAULT_BG_OVERLAY_OPACITY ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label="重置壁纸遮罩浓度"
                              onClick={() =>
                                update({ bgOverlayOpacity: DEFAULT_BG_OVERLAY_OPACITY })
                              }
                            >
                              <RotateCcw />
                            </Button>
                          ) : null}
                        </div>
                      </div>
                      <input
                        id="site-bg-overlay-opacity"
                        type="range"
                        min={overlayMinPercent}
                        max={overlayMaxPercent}
                        step={5}
                        value={overlayPercent}
                        aria-valuetext={`${overlayPercent}%`}
                        onChange={(event) =>
                          update({
                            bgOverlayOpacity: clampBgOverlayOpacity(
                              Number(event.target.value) / 100,
                            ),
                          })
                        }
                        style={
                          {
                            '--slider-progress': `${((overlayPercent - overlayMinPercent) / (overlayMaxPercent - overlayMinPercent)) * 100}%`,
                          } as CSSProperties
                        }
                        className="appearance-slider"
                      />
                    </Field>
                  </div>
                </FieldGroup>
              </div>
            </FieldGroup>
          </CardContent>
        </Card>

        <Card className="glass-panel rounded-3xl border ring-0 [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(7)]">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield aria-hidden="true" className="size-4.5 text-primary" />
              <h2>默认权限与图标</h2>
            </CardTitle>
            <CardDescription>
              控制新建分类/书签的默认可见性，以及是否自动为公网书签拉取网站图标。
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            <VisibilityField
              label="新分类默认权限"
              value={draft.defaultCategoryVisibility}
              onChange={(defaultCategoryVisibility) => update({ defaultCategoryVisibility })}
            />
            <VisibilityField
              label="新书签默认权限"
              value={draft.defaultBookmarkVisibility}
              onChange={(defaultBookmarkVisibility) => update({ defaultBookmarkVisibility })}
            />
            <Field orientation="horizontal" className="border-t border-border/60 pt-5">
              <div className="space-y-1">
                <FieldLabel htmlFor="favicon-enabled">自动获取网站图标</FieldLabel>
                <FieldDescription>
                  开启后经服务端同源签名代理获取图标并缓存；内网地址不会外发域名。单条书签仍可手填图标
                  URL。
                </FieldDescription>
              </div>
              <Switch
                id="favicon-enabled"
                checked={draft.faviconProxyEnabled}
                onCheckedChange={(checked) => update({ faviconProxyEnabled: checked })}
              />
            </Field>
          </CardContent>
        </Card>
      </fieldset>

      <div className="glass-surface sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
        <span role="status" className="text-sm text-muted-foreground">
          {dirty ? '有未保存修改' : '所有修改已保存'}
        </span>
        <div className="flex gap-2">
          <Button type="button" variant="outline" disabled={saving || !dirty} onClick={revert}>
            撤销修改
          </Button>
          <Button type="button" disabled={saving || !dirty} onClick={() => void save()}>
            {saving ? '保存中…' : '保存设置'}
          </Button>
        </div>
        {error ? (
          <Alert variant="destructive" className="w-full">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </div>
    </div>
  );
}
