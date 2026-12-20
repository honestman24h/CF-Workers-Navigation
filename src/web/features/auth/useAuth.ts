import { useSetAtom } from 'jotai';
import { useCallback, useEffect, useRef, useState } from 'react';

import { api, ApiError, invalidateApiRequests } from '@/api/client';
import { snapshotOfflineStorage } from '@/features/snapshot/offlineStorage';
import { resetSnapshotAtom } from '@/features/snapshot/store';
import { clearVisibilityDefaultsCacheAtom } from '@/features/visibility/useVisibilityDefaults';
import { clearIconFailureCache } from '@/lib/iconCache';

function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof ApiError && error.status === 0);
}

export function useAuth() {
  const [authed, setAuthed] = useState(false);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const authRef = useRef(false);
  const offlineRef = useRef(false);
  const clearVisibilityDefaultsCache = useSetAtom(clearVisibilityDefaultsCacheAtom);
  const resetSnapshot = useSetAtom(resetSnapshotAtom);

  const transition = useCallback(
    (value: boolean) => {
      authRef.current = value;
      generation.current += 1;
      invalidateApiRequests();
      resetSnapshot();
      clearIconFailureCache();
      clearVisibilityDefaultsCache();
      if (!value) {
        void snapshotOfflineStorage.clearPrivate();
      }
      setAuthed(value);
    },
    [clearVisibilityDefaultsCache, resetSnapshot],
  );

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const current = generation.current;
      try {
        await api.me(signal);
        if (current !== generation.current || signal?.aborted) return;
        offlineRef.current = false;
        setOffline(false);
        if (!authRef.current) transition(true);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (current !== generation.current || signal?.aborted) return;
        if (error instanceof ApiError && error.status === 401) {
          offlineRef.current = false;
          setOffline(false);
          await snapshotOfflineStorage.clearPrivate();
          if (current !== generation.current || signal?.aborted) return;
          if (authRef.current) transition(false);
        } else if (isNetworkFailure(error) && !authRef.current) {
          offlineRef.current = true;
          setOffline(true);
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [transition],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const check = () => {
      if (authRef.current && document.visibilityState === 'visible') {
        void refresh(controller.signal);
      }
    };
    const onOnline = () => {
      if (authRef.current || offlineRef.current) {
        void refresh(controller.signal);
      }
    };
    const expired = () => {
      void snapshotOfflineStorage.clearPrivate();
      if (authRef.current) transition(false);
    };
    window.addEventListener('focus', check);
    window.addEventListener('online', onOnline);
    window.addEventListener('nav-session-expired', expired);
    const timer = window.setInterval(check, 60_000);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener('focus', check);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('nav-session-expired', expired);
    };
  }, [refresh, transition]);

  return {
    authed,
    offline,
    loading,
    async login(password: string, persistent = false) {
      await api.login(password, persistent);
      if (!persistent) {
        await snapshotOfflineStorage.clearPrivate();
      }
      offlineRef.current = false;
      setOffline(false);
      transition(true);
    },
    async logout() {
      await snapshotOfflineStorage.clearPrivate();
      try {
        await api.logout();
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) throw error;
      }
      offlineRef.current = false;
      setOffline(false);
      transition(false);
    },
  };
}
