import type { ApiToken, CreateApiTokenResponse } from '@shared/api/types';

import { formatExtensionConnectionBundle } from '@shared';
import { Check, Copy, KeyRound, Pencil, Plus, RotateCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api, ApiError } from '@/api/client';
import { isAbortError } from '@/api/errors';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { pushToast } from '@/components/ui/toast';
import { useAuthContext } from '@/features/auth/useAuthContext';

export function ExtensionTokensPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const auth = useAuthContext();
  const authRef = useRef(auth);
  authRef.current = auth;
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const refreshControllerRef = useRef<AbortController | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const pendingFocusTokenIdRef = useRef<string | null>(null);
  const secretBannerRef = useRef<HTMLDivElement | null>(null);

  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [editingToken, setEditingToken] = useState<{ id: string; name: string } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [rotateTarget, setRotateTarget] = useState<ApiToken | null>(null);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [secretBannerState, setSecretBannerState] = useState<{
    action: 'created' | 'rotated';
    secret: CreateApiTokenResponse;
    copiedMode: 'config' | 'token' | null;
  } | null>(null);

  const editingId = editingToken?.id ?? null;
  const activeSecret = secretBannerState?.secret ?? null;
  const copiedMode = secretBannerState?.copiedMode ?? null;
  const hasPendingAction =
    creating || Boolean(renamingId) || Boolean(rotatingId) || Boolean(revokingId);

  const invalidateInFlightRefresh = useCallback(() => {
    refreshControllerRef.current?.abort();
    requestSeqRef.current += 1;
    setLoading(false);
  }, []);

  const clearTokenInteractionState = useCallback((tokenId: string) => {
    setSecretBannerState((current) => (current?.secret.item.id === tokenId ? null : current));
    setRotateTarget((current) => (current?.id === tokenId ? null : current));
    setEditingToken((current) => (current?.id === tokenId ? null : current));
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      refreshControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (editingId) {
      const input = renameInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
      return;
    }
    const targetId = pendingFocusTokenIdRef.current;
    if (targetId) {
      pendingFocusTokenIdRef.current = null;
      renameButtonRefs.current.get(targetId)?.focus();
    }
  }, [editingId]);

  useEffect(() => {
    if (secretBannerState?.action === 'rotated') {
      secretBannerRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [secretBannerState?.action, secretBannerState?.secret.token]);

  const refreshTokens = useCallback(async (options?: { preserveError?: boolean }) => {
    if (!mountedRef.current) return;
    refreshControllerRef.current?.abort();
    const controller = new AbortController();
    refreshControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    if (!options?.preserveError) {
      setError(null);
    }
    try {
      const next = await api.getApiTokens(controller.signal);
      if (controller.signal.aborted || !mountedRef.current || seq !== requestSeqRef.current) return;
      setTokens(next);
      setEditingToken((current) =>
        current && next.some((item) => item.id === current.id) ? current : null,
      );
      setRotateTarget((current) => {
        if (!current) return null;
        return next.find((item) => item.id === current.id) ?? null;
      });
      setSecretBannerState((current) => {
        if (!current) return null;
        const matched = next.find((item) => item.id === current.secret.item.id);
        if (!matched || matched.tokenPrefix !== current.secret.item.tokenPrefix) {
          return null;
        }
        return matched.name === current.secret.item.name &&
          matched.lastUsedAt === current.secret.item.lastUsedAt
          ? current
          : { ...current, secret: { ...current.secret, item: matched } };
      });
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

  const handleMissingToken = useCallback(
    (tokenId: string) => {
      clearTokenInteractionState(tokenId);
      setError('该扩展令牌已不存在，已刷新列表');
      void refreshTokens({ preserveError: true });
    },
    [clearTokenInteractionState, refreshTokens],
  );

  useEffect(() => {
    void refreshTokens();
    return () => {
      refreshControllerRef.current?.abort();
    };
  }, [refreshTokens, refreshKey]);

  async function handleCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (hasPendingAction) return;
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
      invalidateInFlightRefresh();
      setSecretBannerState({ action: 'created', secret: created, copiedMode: null });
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

  function handleStartRename(item: ApiToken) {
    if (hasPendingAction) return;
    setError(null);
    setEditingToken({ id: item.id, name: item.name });
  }

  function handleCancelRename(id: string) {
    if (renamingId) return;
    pendingFocusTokenIdRef.current = id;
    setEditingToken(null);
    setError(null);
  }

  async function handleRenameSubmit(event: React.FormEvent<HTMLFormElement>, item: ApiToken) {
    event.preventDefault();
    if (hasPendingAction || editingToken?.id !== item.id) return;
    const trimmed = editingToken.name.trim();
    if (!trimmed) {
      setError('请输入令牌名称（例如：家用 Firefox）');
      renameInputRef.current?.focus();
      return;
    }
    if (trimmed === item.name) {
      handleCancelRename(item.id);
      return;
    }

    setRenamingId(item.id);
    setError(null);
    try {
      const updated = await api.renameApiToken(item.id, trimmed);
      if (!mountedRef.current) return;
      invalidateInFlightRefresh();
      setTokens((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
      setSecretBannerState((current) =>
        current?.secret.item.id === updated.id
          ? { ...current, secret: { ...current.secret, item: updated } }
          : current,
      );
      pendingFocusTokenIdRef.current = item.id;
      setEditingToken(null);
      pushToast('已更新扩展令牌名称', 'success');
    } catch (caught) {
      if (isAbortError(caught) || !mountedRef.current) return;
      if (caught instanceof ApiError && caught.status === 401) {
        await authRef.current.logout();
        return;
      }
      if (caught instanceof ApiError && caught.status === 404) {
        handleMissingToken(item.id);
        return;
      }
      setError(caught instanceof Error ? caught.message : '修改扩展令牌名称失败');
    } finally {
      if (mountedRef.current) setRenamingId(null);
    }
  }

  async function handleConfirmRotate() {
    if (!rotateTarget || hasPendingAction) return;
    const target = rotateTarget;
    setRotatingId(target.id);
    setError(null);
    try {
      const rotated = await api.rotateApiToken(target.id);
      if (!mountedRef.current) return;
      invalidateInFlightRefresh();
      setTokens((prev) =>
        prev.map((entry) => (entry.id === rotated.item.id ? rotated.item : entry)),
      );
      setSecretBannerState({ action: 'rotated', secret: rotated, copiedMode: null });
      setRotateTarget(null);
      pushToast('已重置扩展令牌密钥，旧密钥已立即失效', 'success');
    } catch (caught) {
      if (isAbortError(caught) || !mountedRef.current) return;
      if (caught instanceof ApiError && caught.status === 401) {
        await authRef.current.logout();
        return;
      }
      if (caught instanceof ApiError && caught.status === 404) {
        handleMissingToken(target.id);
        return;
      }
      setRotateTarget(null);
      setError(caught instanceof Error ? caught.message : '重置扩展令牌密钥失败');
    } finally {
      if (mountedRef.current) setRotatingId(null);
    }
  }

  async function handleCopyConfig() {
    if (!activeSecret) return;
    const targetToken = activeSecret.token;
    const bundle = formatExtensionConnectionBundle({
      siteUrl: window.location.origin,
      token: activeSecret.token,
    });
    if (!bundle) {
      pushToast('当前页面地址无效，请改用「复制令牌」并手动填写导航站地址', 'error');
      return;
    }
    try {
      await navigator.clipboard.writeText(bundle);
      if (!mountedRef.current) return;
      setSecretBannerState((current) =>
        current?.secret.token === targetToken ? { ...current, copiedMode: 'config' } : current,
      );
      pushToast('已复制扩展配置，粘贴到扩展任意输入框即可自动填入', 'success');
    } catch {
      if (!mountedRef.current) return;
      pushToast('复制失败，请手动复制或改用「复制令牌」', 'error');
    }
  }

  async function handleCopyToken() {
    if (!activeSecret) return;
    const targetToken = activeSecret.token;
    try {
      await navigator.clipboard.writeText(activeSecret.token);
      if (!mountedRef.current) return;
      setSecretBannerState((current) =>
        current?.secret.token === targetToken ? { ...current, copiedMode: 'token' } : current,
      );
      pushToast('已复制扩展令牌', 'success');
    } catch {
      if (!mountedRef.current) return;
      pushToast('复制失败，请手动选中复制', 'error');
    }
  }

  async function handleRevoke(item: ApiToken) {
    if (hasPendingAction) return;
    setRevokingId(item.id);
    setError(null);
    try {
      await api.revokeApiToken(item.id);
      if (!mountedRef.current) return;
      clearTokenInteractionState(item.id);
      pushToast('已撤销该扩展令牌并立即生效', 'success');
      await refreshTokens();
    } catch (caught) {
      if (isAbortError(caught) || !mountedRef.current) return;
      if (caught instanceof ApiError && caught.status === 401) {
        await authRef.current.logout();
        return;
      }
      if (caught instanceof ApiError && caught.status === 404) {
        handleMissingToken(item.id);
        return;
      }
      setError(caught instanceof Error ? caught.message : '撤销扩展令牌失败');
    } finally {
      if (mountedRef.current) setRevokingId(null);
    }
  }

  return (
    <>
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
            为浏览器扩展按设备签发长期有效的独立令牌，仅具备连通性校验与新增书签权限，支持原地改名、重置密钥与
            0 秒即时撤销。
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
          <Button
            type="submit"
            size="sm"
            disabled={hasPendingAction || !name.trim()}
            className="shrink-0"
          >
            <Plus aria-hidden="true" className="size-3.5" />
            {creating ? '创建中…' : '创建令牌'}
          </Button>
        </form>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {secretBannerState && activeSecret ? (
          <div
            ref={secretBannerRef}
            role="status"
            className="flex flex-col gap-3 rounded-xl border border-primary/35 bg-primary/8 p-4"
          >
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                {secretBannerState.action === 'rotated'
                  ? `已重置令牌「${activeSecret.item.name}」的密钥 — 明文仅展示一次`
                  : `已创建令牌「${activeSecret.item.name}」— 明文仅展示一次`}
              </p>
              <p className="text-xs text-muted-foreground">
                {secretBannerState.action === 'rotated' ? '原密钥已 0 秒立即失效，' : ''}
                关闭或离开此页面后将无法再次查看完整令牌。推荐点击「复制扩展配置」并粘贴到浏览器扩展任意输入框，自动填入站点地址与令牌。
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <code className="block w-full overflow-x-auto rounded-lg border border-border/70 bg-background/85 px-3 py-2 font-mono text-xs break-all text-foreground select-all">
                {activeSecret.token}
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
                    setSecretBannerState(null);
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
          const isEditing = editingToken?.id === item.id;
          const editingValue = isEditing ? editingToken.name : '';
          const isRenaming = renamingId === item.id;
          const isRotating = rotatingId === item.id;
          const isRevoking = revokingId === item.id;
          const renameInputId = `rename-api-token-${item.id}`;
          return (
            <div
              key={item.id}
              className="flex flex-col gap-3 rounded-xl border border-border/60 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1 space-y-1.5">
                {isEditing ? (
                  <form
                    onSubmit={(event) => void handleRenameSubmit(event, item)}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <label htmlFor={renameInputId} className="sr-only">
                      修改令牌「{item.name}」的名称
                    </label>
                    <Input
                      id={renameInputId}
                      ref={renameInputRef}
                      name="renameTokenName"
                      value={editingValue}
                      onChange={(event) =>
                        setEditingToken((current) =>
                          current?.id === item.id
                            ? { ...current, name: event.target.value }
                            : current,
                        )
                      }
                      onKeyDown={(event) => {
                        if (
                          event.key === 'Escape' &&
                          !isRenaming &&
                          !(event.nativeEvent.isComposing || event.keyCode === 229)
                        ) {
                          event.preventDefault();
                          handleCancelRename(item.id);
                        }
                      }}
                      maxLength={60}
                      placeholder="输入新的设备名称"
                      disabled={isRenaming}
                      className="h-8 sm:max-w-xs"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={hasPendingAction || !editingValue.trim()}
                    >
                      {isRenaming ? '保存中…' : '保存'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={isRenaming}
                      onClick={() => handleCancelRename(item.id)}
                    >
                      取消
                    </Button>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-medium text-foreground">{item.name}</p>
                    <Badge variant="outline" className="font-mono text-xs">
                      {item.tokenPrefix}
                    </Badge>
                  </div>
                )}
                <p className="text-xs text-muted-foreground tabular-nums">
                  创建于 {new Date(item.createdAt * 1000).toLocaleString()} ·{' '}
                  {item.lastUsedAt > 0
                    ? `最近活跃 ${new Date(item.lastUsedAt * 1000).toLocaleString()}`
                    : '尚未使用'}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2 self-start sm:self-center">
                {!isEditing ? (
                  <Button
                    ref={(node) => {
                      if (node) {
                        renameButtonRefs.current.set(item.id, node);
                      } else {
                        renameButtonRefs.current.delete(item.id);
                      }
                    }}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={hasPendingAction}
                    aria-label={`重命名「${item.name}」`}
                    onClick={() => handleStartRename(item)}
                  >
                    <Pencil aria-hidden="true" className="size-3.5" />
                    重命名
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={hasPendingAction}
                  aria-label={isRotating ? `重置中…「${item.name}」` : `重置密钥「${item.name}」`}
                  onClick={() => {
                    setError(null);
                    setRotateTarget(item);
                  }}
                >
                  <RotateCw aria-hidden="true" className="size-3.5" />
                  {isRotating ? '重置中…' : '重置密钥'}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={hasPendingAction}
                  aria-label={isRevoking ? `撤销中…「${item.name}」` : `撤销令牌「${item.name}」`}
                  onClick={() => void handleRevoke(item)}
                >
                  {isRevoking ? '撤销中…' : '撤销令牌'}
                </Button>
              </div>
            </div>
          );
        })}
      </section>

      <ConfirmDialog
        open={rotateTarget !== null}
        onOpenChange={(open) => {
          if (!open && !rotatingId) {
            setRotateTarget(null);
          }
        }}
        title={rotateTarget ? `重置「${rotateTarget.name}」的密钥？` : '重置扩展令牌密钥？'}
        description="将原地生成新的随机密钥并覆盖原密钥，旧密钥会 0 秒立即失效。已配置旧密钥的浏览器扩展需要粘贴新的扩展配置后才能继续使用。"
        confirmLabel={rotatingId ? '重置中…' : '确认重置'}
        destructive
        busy={Boolean(rotatingId)}
        onConfirm={() => void handleConfirmRotate()}
      />
    </>
  );
}
