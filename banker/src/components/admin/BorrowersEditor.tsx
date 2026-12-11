'use client';

import { useState } from 'react';
import type { BorrowerSetting } from '@/lib/admin-types';
import { api } from '@/lib/client/api';
import { adminErrorText } from './errors';

const norm = (s: string) => s.trim().replace(',', '.');
const RATINGS = ['A', 'B', 'C', 'D'] as const;

function BorrowerCard({ b, gameId, disabled, onSaved }: { b: BorrowerSetting; gameId: string; disabled: boolean; onSaved: () => void }) {
  const [rating, setRating] = useState<string>(b.rating);
  const [demand, setDemand] = useState(b.demandLimit);
  const [maxRate, setMaxRate] = useState(b.maxRatePercent);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);

  const changed: Record<string, string> = {};
  if (rating !== b.rating) changed.rating = rating;
  if (norm(demand) !== norm(b.demandLimit)) changed.demandLimitBn = demand.trim();
  if (norm(maxRate) !== norm(b.maxRatePercent)) changed.maxRatePercent = maxRate.trim();
  const dirty = Object.keys(changed).length > 0;

  async function save() {
    if (busy || !dirty) return;
    setBusy(true);
    setError(null);
    setOk(false);
    try {
      await api(`/api/admin/games/${gameId}/borrowers/${b.id}`, { method: 'PATCH', body: changed });
      setOk(true);
      onSaved();
    } catch (e) {
      setError(adminErrorText(e));
    } finally {
      setBusy(false);
    }
  }
  const touch = () => setOk(false);

  return (
    <div className="card soft borrower-card" data-borrower={b.id}>
      <h3>{b.name}</h3>
      <p className="muted small">{b.sector}</p>
      <div className="grid cols-3">
        <div className="field">
          <label htmlFor={`rating-${b.id}`}>Рейтинг</label>
          <select id={`rating-${b.id}`} name={`rating-${b.id}`} value={rating} disabled={disabled} onChange={(e) => { setRating(e.target.value); touch(); }}>
            {RATINGS.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`demand-${b.id}`}>Спрос, млрд сумов</label>
          <input id={`demand-${b.id}`} name={`demand-${b.id}`} type="text" inputMode="decimal" value={demand} disabled={disabled}
            aria-invalid={error ? true : undefined} onChange={(e) => { setDemand(e.target.value); touch(); }} />
        </div>
        <div className="field">
          <label htmlFor={`maxRate-${b.id}`}>Максимальная ставка, %</label>
          <input id={`maxRate-${b.id}`} name={`maxRate-${b.id}`} type="text" inputMode="decimal" value={maxRate} disabled={disabled}
            aria-invalid={error ? true : undefined} onChange={(e) => { setMaxRate(e.target.value); touch(); }} />
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row">
        <button type="button" className="btn" disabled={disabled || busy || !dirty} aria-label={`Сохранить заёмщика «${b.name}»`} onClick={save}>Сохранить</button>
        {ok && <span role="status" className="muted">Сохранено</span>}
      </div>
    </div>
  );
}

/** Профили заёмщиков: рейтинг, сколько денег заёмщик готов занять у всех банков и до какой ставки он согласен платить. */
export function BorrowersEditor({ gameId, borrowers, disabled, onSaved }: { gameId: string; borrowers: BorrowerSetting[]; disabled: boolean; onSaved: () => void }) {
  return (
    <div className="stack">
      <p className="muted">
        Здесь меняются заёмщики, которым команды выдают кредиты. Новый рейтинг, спрос и ставка действуют на новые кредиты;
        уже выданные кредиты не меняются.
      </p>
      {borrowers.map((b) => <BorrowerCard key={b.id} b={b} gameId={gameId} disabled={disabled} onSaved={onSaved} />)}
    </div>
  );
}
