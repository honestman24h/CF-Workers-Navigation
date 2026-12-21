import type { AuthSession } from '@shared/api/types';

import { RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api, ApiError } from '@/api/client';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { pushToast } from '@/components/ui/toast';
import { useAuthContext } from '@/features/auth/useAuthContext';

import { ExtensionTokensPanel } from './ExtensionTokensPanel';

function describeDevice(userAgent: string) {
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : '浏览器';
  const platform = /Windows/.test(userAgent)
    ? 'Windows'
    : /Android/.test(userAgent)
      ? 'Android'
      : /iPhone|iPad/.test(userAgent)
        ? 'iOS'
        : /Macintosh|Mac OS/.test(userAgent)
          ? 'macOS'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : '设备';
  return `${browser} · ${platform}`;
}

export function LoginSessionsSection() {
  const auth = useAuthContext();
  const authRef = useRef(auth);
  authRef.current = auth;
  const [sessions, setSessions] = useState<AuthSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [confirmOthersOpen, setConfirmOthersOpen] = useState(false);
  const [tokensRefreshKey, setTokensRefreshKey] = useState(0);

  const otherCount = sessions.filter((session) => !session.current).length;

  const refreshSessions = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const next = await api.getAuthSessions(signal);
      if (signal?.aborted) return;
      setSessions(next);
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      if (signal?.aborted) return;
      if (caught instanceof ApiError && caught.status === 401) {
        await authRef.current.logout();
        return;
      }
      setError(caught instanceof Error ? caught.message : '设备列表加载失败');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refreshSessions(controller.signal);
    return () => controller.abort();
  }, [refreshSessions]);

  async function removeSession(session: AuthSession) {
    if (busyId || revokingOthers) return;
    setBusyId(session.id);
    setError(null);
    try {
      await api.revokeAuthSession(session.id);
      if (session.current) {
        await authRef.current.logout();
        return;
      }
      pushToast('已踢出该设备并立即生效', 'success');
      await refreshSessions();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        await authRef.current.logout();
        return;
      }
      setError(caught instanceof Error ? caught.message : '踢出设备失败');
    } finally {
      setBusyId(null);
    }
  }

  async function revokeAllOthers() {
    if (revokingOthers || busyId) return;
    setRevokingOthers(true);
    setError(null);
    try {
      await api.revokeOtherAuthSessions();
      pushToast('已撤销所有其他设备', 'success');
      await refreshSessions();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        await authRef.current.logout();
        return;
      }
      setError(caught instanceof Error ? caught.message : '撤销其他设备失败');
    } finally {
      setRevokingOthers(false);
      setConfirmOthersOpen(false);
    }
  }

  return (
    <>
      <Card className="glass-panel rounded-3xl border ring-0 [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(7)]">
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck aria-hidden="true" className="size-4.5 text-primary" />
              <h2>登录设备与安全</h2>
            </CardTitle>
            <CardDescription>
              显示所有有效登录会话的设备、IP、Cloudflare 地区与活跃时间。撤销任意设备后 0
              秒即时生效。
            </CardDescription>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading || revokingOthers}
              onClick={() => {
                void refreshSessions();
                setTokensRefreshKey((count) => count + 1);
              }}
            >
              <RefreshCw aria-hidden="true" className="size-3.5" />
              刷新列表
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={loading || revokingOthers || otherCount === 0}
              onClick={() => setConfirmOthersOpen(true)}
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
              {revokingOthers ? '撤销中…' : '撤销所有其他设备'}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {loading && sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground">正在加载设备…</p>
          ) : null}
          {!loading && sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground">没有有效登录设备</p>
          ) : null}
          {sessions.map((session) => {
            const isBusy = busyId === session.id;
            const locationLabel = session.location.trim() || '未知地区';
            const ipLabel = session.ip.trim() || 'local';
            return (
              <div
                key={session.id}
                className="flex flex-col gap-3 rounded-xl border border-border/60 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-medium text-foreground">
                      {describeDevice(session.userAgent)}
                    </p>
                    {session.current ? <Badge variant="default">当前设备</Badge> : null}
                    <Badge variant={session.persistent ? 'secondary' : 'outline'}>
                      {session.persistent ? '信任设备（7 天）' : '临时会话'}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    IP：<span className="font-mono">{ipLabel}</span> · 地区：{locationLabel}
                  </p>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    登录于 {new Date(session.createdAt * 1000).toLocaleString()} · 最近活跃{' '}
                    {new Date(session.lastSeenAt * 1000).toLocaleString()} · 到期于{' '}
                    {new Date(session.expiresAt * 1000).toLocaleString()}
                  </p>
                </div>
                <Button
                  type="button"
                  variant={session.current ? 'outline' : 'destructive'}
                  size="sm"
                  disabled={isBusy || revokingOthers}
                  onClick={() => void removeSession(session)}
                  className="shrink-0 self-start sm:self-center"
                >
                  {isBusy ? '处理中…' : session.current ? '退出当前设备' : '踢出设备'}
                </Button>
              </div>
            );
          })}
          <ExtensionTokensPanel refreshKey={tokensRefreshKey} />
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmOthersOpen}
        onOpenChange={setConfirmOthersOpen}
        title="撤销所有其他设备？"
        description={`将立即退出除当前设备外的 ${otherCount} 台登录设备，被撤销设备的下一次请求会立刻返回未授权。`}
        confirmLabel={revokingOthers ? '撤销中…' : '确认撤销'}
        destructive
        busy={revokingOthers}
        onConfirm={() => void revokeAllOthers()}
      />
    </>
  );
}
