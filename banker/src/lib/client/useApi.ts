'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiFailure, api } from './api';

interface State<T> { path: string | null; data: T | null; error: ApiFailure | null }

/**
 * Загружает данные и при желании обновляет их сам (pollMs). Старые данные остаются на экране, если обновление не удалось;
 * пока вкладка скрыта, запросы не идут, а при возвращении данные обновляются сразу.
 */
export function useApi<T>(path: string | null, opts: { pollMs?: number } = {}): {
  data: T | null; error: ApiFailure | null; loading: boolean; reload(): void;
} {
  const [state, setState] = useState<State<T>>({ path: null, data: null, error: null });
  const [tick, setTick] = useState(0);
  const pollMs = opts.pollMs ?? 0;

  useEffect(() => {
    if (path === null) return;
    let cancelled = false;
    let inflight = false;
    const load = async () => {
      if (inflight) return;
      inflight = true;
      try {
        const data = await api<T>(path);
        if (!cancelled) setState({ path, data, error: null });
      } catch (e) {
        if (!cancelled) setState((s) => ({ path, data: s.path === path ? s.data : null, error: e as ApiFailure }));
      } finally {
        inflight = false;
      }
    };
    void load();
    const timer = pollMs > 0 ? setInterval(() => { if (!document.hidden) void load(); }, pollMs) : null;
    const onVisible = () => { if (!document.hidden && pollMs > 0) void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [path, pollMs, tick]);

  const current = state.path === path ? state : { data: null, error: null };
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: current.data, error: current.error, loading: path !== null && current.data === null && current.error === null, reload };
}
