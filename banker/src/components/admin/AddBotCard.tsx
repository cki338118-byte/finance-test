'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { BOT_STYLE_LIST, type BotStyle } from '@/lib/bot-styles';
import { api } from '@/lib/client/api';
import { adminErrorText } from './errors';

/**
 * Добавить в игру бота — банк, которым играет сервер по простым правилам (без ИИ). Только пока игра в черновике,
 * не больше одного бота на игру. Бот ходит сам каждый раз, когда преподаватель закрывает день.
 */
export function AddBotCard({ gameId, onAdded }: { gameId: string; onAdded: () => void }) {
  const [style, setStyle] = useState<BotStyle>('balanced');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const inflight = useRef(false);
  const titleId = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await api(`/api/admin/games/${gameId}/bots`, { method: 'POST', body: { style } });
      onAdded();
    } catch (err) {
      setFailure(adminErrorText(err));
      inflight.current = false;
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={submit} noValidate aria-labelledby={titleId} data-testid="add-bot">
      <h2 id={titleId}>Добавить бота</h2>
      <p className="muted">
        Бот — ещё один банк в игре, которым играет сервер по простым правилам (без ИИ и случайности). Он сам берёт вклады,
        выдаёт кредиты и закрывает кассовые разрывы каждый раз, когда вы закрываете день. Войти в него нельзя, но можно
        посмотреть его глазами игрока кнопкой «Зайти в банк». В игре может быть один бот.
      </p>
      <fieldset className="field">
        <legend>Стиль игры бота</legend>
        {BOT_STYLE_LIST.map((s) => (
          <label key={s.key} className="choice">
            <input type="radio" name="botStyle" value={s.key} checked={style === s.key} onChange={() => setStyle(s.key)} disabled={busy} />
            <span><strong>{s.name}</strong><span className="hint">{s.blurb}</span></span>
          </label>
        ))}
      </fieldset>
      {failure && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{failure}</div>}
      <div><button type="submit" className="btn" disabled={busy}>{busy ? 'Добавляем…' : 'Добавить бота'}</button></div>
    </form>
  );
}
