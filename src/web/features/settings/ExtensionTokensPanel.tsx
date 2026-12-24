import type { ApiToken, CreateApiTokenResponse } from '@shared/api/types';

import { formatExtensionConnectionBundle } from '@shared';
import { Check, Copy, KeyRound, Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api, ApiError } from '@/api/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { pushToast } from '@/components/ui/toast';
import { useAuthContext } from '@/features/auth/useAuthContext';

function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError';
}

export function ExtensionTokensPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const auth = useAuthContext();
  const authRef = useRef(auth);
  authRef.current = auth;
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const refreshControllerRef = useRef<AbortController | null>(null);

  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [createdSecretState, setCreatedSecretState] = useState<{
    secret: CreateApiTokenResponse;
    copiedMode: 'config' | 'token' | null;
  } | null>(null);

  const createdSecret = createdSecretState?.secret ?? null;
  const copiedMode = createdSecretState?.copiedMode ?? null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      refreshControllerRef.current?.abort();
    };
  }, []);

  const refreshTokens = useCallback(async () => {
    if (!mountedRef.current) return;
    refreshControllerRef.current?.abort();
    const controller = new AbortController();
    refreshControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setError(null);
    try {
      const next = await api.getApiTokens(controller.signal);
      if (controller.signal.aborted || !mountedRef.current || seq !== requestSeqRef.current) return;
      setTokens(next);
    } catch (caught) {
      if (isAbortError(caught) || controller.signal.aborted || !mountedRef.current) return;
      if (seq !== requestSeqRef.current) return;
      if (caught instanceof ApiError && caught.status === 401) {
        await authRef.current.logout();
        return;
      }
      setError(caught instanceof Error ? caught.message : '扩展令牌加载失败');
    } finally {
      if (!controller.signal.aborted && mountedRef.current && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refreshTokens();
    return () => {
      refreshControllerRef.current?.abort();
    };
  }, [refreshTokens, refreshKey]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError('请输入令牌名称（例如：家用 Firefox）');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const created = await api.createApiToken(trimmed);
      if (!mountedRef.current) return;
      // 作废任何早于本次创建的在途列表查询，避免旧响应覆盖刚创建的令牌
      refreshControllerRef.current?.abort();
      requestSeqRef.current += 1;
      setLoading(false);
      setCreatedSecretState({ secret: created, copiedMode: null });
      setName('');
      setTokens((prev) => [created.item, ...prev.filter((item) => item.id !== created.item.id)]);
      pushToast('已创建扩展令牌，请立即复制保存', 'success');
    } catch (caught) {
      if (isAbortError(caught) || !mountedRef.current) return;
      if (caught instanceof ApiError && caught.status === 401) {
        await authRef.current.logout();
        return;
      }
      setError(caught instanceof Error ? caught.message : '创建扩展令牌失败');
    } finally {
      if (mountedRef.current) setCreating(false);
    }
  }

  async function handleCopyConfig() {
    if (!createdSecret) return;
    const targetId = createdSecret.item.id;
    const bundle = formatExtensionConnectionBundle({
      siteUrl: window.location.origin,
      token: createdSecret.token,
    });
    if (!bundle) {
      pushToast('当前页面地址无效，请改用「复制令牌」并手动填写导航站地址', 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(bundle);
      if (!mountedRef.current) return;
      setCreatedSecretState((current) =>
        current?.secret.item.id === targetId ? { ...current, copiedMode: 'config' } : current,
      );
      pushToast('已复制扩展配置，粘贴到扩展任意输入框即可自动填入', 'success');
    } catch {
      if (!mountedRef.current) return;
      pushToast('复制失败，请手动复制或改用「复制令牌」', 'error');
    }
  }

  async function handleCopyToken() {
    if (!createdSecret) return;
    const targetId = createdSecret.item.id;
    try {
      await navigator.clipboard.writeText(createdSecret.token);
      if (!mountedRef.current) return;
      setCreatedSecretState((current) =>
        current?.secret.item.id === targetId ? { ...current, copiedMode: 'token' } : current,
      );
      pushToast('已复制扩展令牌', 'success');
    } catch {
      if (!mountedRef.current) return;
      pushToast('复制失败，请手动选中复制', 'error');
    }
  }

  async function handleRevoke(item: ApiToken) {
    if (revokingId || creating) return;
    setRevokingId(item.id);
    setError(null);
    try {
      await api.revokeApiToken(item.id);
      if (!mountedRef.current) return;
      setCreatedSecretState((current) => (current?.secret.item.id === item.id ? null : current));
      pushToast('已撤销该扩展令牌并立即生效', 'success');
      await refreshTokens();
    } catch (caught) {
      if (isAbortError(caught) || !mountedRef.current) return;
      if (caught instanceof ApiError && caught.status === 401) {
        await authRef.current.logout();
        return;
      }
      setError(caught instanceof Error ? caught.message : '撤销扩展令牌失败');
    } finally {
      if (mountedRef.current) setRevokingId(null);
    }
  }

  return (
    <section
      aria-labelledby="extension-tokens-heading"
      className="mt-2 flex flex-col gap-4 border-t border-border/60 pt-5"
    >
      <div className="space-y-1">
        <h3
          id="extension-tokens-heading"
          className="flex items-center gap-2 text-sm font-semibold text-foreground"
        >
          <KeyRound aria-hidden="true" className="size-4 text-primary" />
          <span>扩展令牌</span>
        </h3>
        <p className="text-xs text-muted-foreground">
          为浏览器扩展按设备签发长期有效的独立令牌，仅具备连通性校验与新增书签权限，撤销后 0
          秒即时生效。
        </p>
      </div>

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="flex flex-col gap-2 sm:flex-row"
      >
        <label htmlFor="api-token-name" className="sr-only">
          扩展令牌名称
        </label>
        <Input
          id="api-token-name"
          name="tokenName"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={60}
          placeholder="设备名称（例如：家用 Firefox、公司 Chrome）"
          disabled={creating}
          className="sm:max-w-sm"
        />
        <Button type="submit" size="sm" disabled={creating || !name.trim()} className="shrink-0">
          <Plus aria-hidden="true" className="size-3.5" />
          {creating ? '创建中…' : '创建令牌'}
        </Button>
      </form>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {createdSecret ? (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-xl border border-primary/35 bg-primary/8 p-4"
        >
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">
              已创建令牌「{createdSecret.item.name}」— 明文仅展示一次
            </p>
            <p className="text-xs text-muted-foreground">
              关闭或离开此页面后将无法再次查看完整令牌。推荐点击「复制扩展配置」并粘贴到浏览器扩展任意输入框，自动填入站点地址与令牌。
            </p>
          </div>
          <div className="flex flex-col gap-2">
            <code className="block w-full overflow-x-auto rounded-lg border border-border/70 bg-background/85 px-3 py-2 font-mono text-xs break-all text-foreground select-all">
              {createdSecret.token}
            </code>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" onClick={() => void handleCopyConfig()}>
                {copiedMode === 'config' ? (
                  <Check aria-hidden="true" className="size-3.5" />
                ) : (
                  <Copy aria-hidden="true" className="size-3.5" />
                )}
                {copiedMode === 'config' ? '已复制配置' : '复制扩展配置'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleCopyToken()}
              >
                {copiedMode === 'token' ? (
                  <Check aria-hidden="true" className="size-3.5" />
                ) : (
                  <Copy aria-hidden="true" className="size-3.5" />
                )}
                {copiedMode === 'token' ? '已复制令牌' : '复制令牌'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setCreatedSecretState(null);
                }}
              >
                我已保存
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {loading && tokens.length === 0 ? (
        <p className="text-sm text-muted-foreground">正在加载扩展令牌…</p>
      ) : null}
      {!loading && tokens.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          还没有扩展令牌，按设备名称创建后即可在浏览器扩展中使用。
        </p>
      ) : null}

      {tokens.map((item) => {
        const isBusy = revokingId === item.id;
        return (
          <div
            key={item.id}
            className="flex flex-col gap-3 rounded-xl border border-border/60 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <p className="truncate text-sm font-medium text-foreground">{item.name}</p>
                <Badge variant="outline" className="font-mono text-xs">
                  {item.tokenPrefix}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">
                创建于 {new Date(item.createdAt * 1000).toLocaleString()} ·{' '}
                {item.lastUsedAt > 0
                  ? `最近活跃 ${new Date(item.lastUsedAt * 1000).toLocaleString()}`
                  : '尚未使用'}
              </p>
            </div>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={isBusy || creating}
              onClick={() => void handleRevoke(item)}
              className="shrink-0 self-start sm:self-center"
            >
              {isBusy ? '撤销中…' : '撤销令牌'}
            </Button>
          </div>
        );
      })}
    </section>
  );
}
