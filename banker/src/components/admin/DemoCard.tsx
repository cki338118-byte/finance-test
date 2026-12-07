'use client';

import { useRef, useState } from 'react';
import type { CreatedDemoResponse } from '@/lib/admin-types';
import { api } from '@/lib/client/api';
import { adminErrorText } from './errors';

/**
 * «Создать демо-игру»: пять банков с разными стратегиями сами проигрывают 11 дней, чтобы сразу было что смотреть.
 * Создание занимает от нескольких секунд до полминуты (на хостинге каждый запрос к базе идёт по сети), поэтому на это время кнопка заблокирована (двойной щелчок — одна игра).
 */
export function DemoCard({ onCreated }: { onCreated: (demo: CreatedDemoResponse) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef(false);

  async function create() {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setError(null);
    try {
      onCreated(await api<CreatedDemoResponse>('/api/admin/demo', { method: 'POST', body: {} }));
    } catch (e) {
      setError(adminErrorText(e));
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="card stack no-print" data-testid="demo-card" aria-labelledby="demo-title">
      <h2 id="demo-title">Демо-игра</h2>
      <p>
        Пять банков с разными стратегиями сами сыграют 11 дней: осторожный, кредитный, межбанковский, рисковый и сбалансированный.
        Игра останется на 12-м дне — её можно продолжить с панели или войти в любой банк и посмотреть, как он выглядит для игрока.
      </p>
      {error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error}</div>}
      {busy && <p className="muted" role="status">Создаём демо-игру… это может занять до минуты: не закрывайте страницу.</p>}
      <div><button type="button" className="btn" disabled={busy} onClick={create}>Создать демо-игру</button></div>
    </section>
  );
}
