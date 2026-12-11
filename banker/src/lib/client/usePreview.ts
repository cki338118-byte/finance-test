'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CommitResponse, PreviewView } from '../api-types';
import { ApiFailure, api, newKey } from './api';

export interface PreviewFlow {
  preview: PreviewView | null;
  /** Идёт запрос предпросмотра. */
  checking: boolean;
  /** Ошибка запроса предпросмотра (сеть, сервер) — не отказ движка. */
  error: string | null;
  busy: boolean;
  /** Сообщение после неудачного подтверждения (например, «Условия изменились…»). */
  notice: string | null;
  /** Результат успешного подтверждения: условия дословно. */
  done: { headline: string; replayed: boolean } | null;
  confirm(): Promise<void>;
  /** Сбросить результат «Готово!» и начать заново. */
  reset(): void;
}

/**
 * Предпросмотр и подтверждение одной операции для экранов «Привлечь деньги», «Выдать кредит» и других.
 * Предпросмотр обновляется сам (с паузой 300 мс после последнего изменения); на одно осознанное действие —
 * один ключ идемпотентности, поэтому повторное нажатие и повтор после обрыва связи не создают вторую операцию.
 */
export function usePreview(input: Record<string, unknown> | null, opts: { onDone?: (result: { headline: string; replayed: boolean }) => void } = {}): PreviewFlow {
  const [preview, setPreview] = useState<PreviewView | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [done, setDone] = useState<PreviewFlow['done']>(null);
  const [refresh, setRefresh] = useState(0);
  const keyRef = useRef<string | null>(null);
  const inflight = useRef(false);
  const onDone = useRef(opts.onDone);
  onDone.current = opts.onDone;

  const serialized = input ? JSON.stringify(input) : null;

  useEffect(() => {
    keyRef.current = null;
    setNotice((n) => (done ? null : n));
    if (serialized === null) {
      setPreview(null);
      setChecking(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setChecking(true);
    const timer = setTimeout(async () => {
      try {
        const p = await api<PreviewView>('/api/bank/preview', { method: 'POST', body: { input: JSON.parse(serialized) } });
        if (!cancelled) { setPreview(p); setError(null); }
      } catch (e) {
        if (!cancelled) { setPreview(null); setError(e instanceof ApiFailure ? e.message : 'Не удалось получить предпросмотр.'); }
      } finally {
        if (!cancelled) setChecking(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serialized, refresh]);

  const confirm = useCallback(async () => {
    if (inflight.current || !preview || !preview.ok || serialized === null) return;
    inflight.current = true;
    setBusy(true);
    setNotice(null);
    const key = (keyRef.current ??= newKey());
    try {
      const r = await api<CommitResponse>('/api/bank/commit', {
        method: 'POST', body: { input: JSON.parse(serialized), idempotencyKey: key, expectedHash: preview.termsHash },
      });
      keyRef.current = null;
      const result = { headline: r.preview.headline, replayed: r.status === 'replayed' };
      setDone(result);
      setPreview(null);
      onDone.current?.(result);
    } catch (e) {
      const f = e as ApiFailure;
      if (f.code === 'terms_changed') {
        keyRef.current = null;
        setNotice('Условия изменились, посмотрите ещё раз.');
        setRefresh((n) => n + 1);
      } else if (f.status === 0) {
        setNotice(`${f.message} Нажмите «Подтвердить» ещё раз: операция не будет проведена дважды.`);
      } else {
        keyRef.current = null;
        setNotice(f.message ?? 'Не удалось провести операцию.');
        setRefresh((n) => n + 1);
      }
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }, [preview, serialized]);

  const reset = useCallback(() => { setDone(null); setNotice(null); }, []);
  return { preview, checking, error, busy, notice, done, confirm, reset };
}
