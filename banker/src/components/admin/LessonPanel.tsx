'use client';

import { useState, type FormEvent } from 'react';
import type { AdminGameResponse, GameOptions } from '@/lib/admin-types';
import { api } from '@/lib/client/api';
import { adminErrorText } from './errors';

const SWITCHES: { key: keyof GameOptions; label: string; hint: string }[] = [
  { key: 'randomDefaults', label: 'Случайные дефолты заёмщиков', hint: 'Каждый день у заёмщиков есть небольшой шанс обанкротиться. Каждый заёмщик может упасть только один раз за игру.' },
  { key: 'autoInspection', label: 'Автоматические проверки регулятора', hint: 'Регулятор сам проверяет банки с несколькими нарушениями и назначает штрафы.' },
  { key: 'depositInsurance', label: 'Страхование вкладов населения', hint: 'Как в реальности: вклады физических лиц застрахованы государством, поэтому при массовом снятии население не забирает деньги из банка. Предприятия и текущие счета снимают деньги как обычно. По умолчанию выключено.' },
  { key: 'showRating', label: 'Показывать рейтинг игрокам', hint: 'Если выключить, игроки не увидят таблицу мест, пока вы не включите её обратно.' },
];

const clock = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** Таймер занятия (его видят игроки в шапке) и параметры игры с пояснениями. */
export function LessonPanel({ game, onChanged }: { game: AdminGameResponse['game']; onChanged: () => void }) {
  const [minutes, setMinutes] = useState('');
  const [minutesError, setMinutesError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Partial<GameOptions>>({});
  const base = `/api/admin/games/${game.id}`;

  async function setTimer(value: number | null) {
    setError(null);
    try {
      await api(`${base}/lesson-timer`, { method: 'POST', body: { minutes: value } });
      setMinutes('');
      onChanged();
    } catch (e) { setError(adminErrorText(e)); }
  }
  function submitTimer(e: FormEvent) {
    e.preventDefault();
    setMinutesError(null);
    const text = minutes.trim();
    const n = /^\d{1,3}$/.test(text) ? Number(text) : NaN;
    if (!(n >= 1 && n <= 240)) return setMinutesError('Введите целое число минут от 1 до 240.');
    void setTimer(n);
  }
  async function toggle(key: keyof GameOptions, value: boolean) {
    setError(null);
    setPending((p) => ({ ...p, [key]: value }));
    try {
      await api(`${base}/options`, { method: 'POST', body: { [key]: value } });
      onChanged();
    } catch (e) {
      setError(adminErrorText(e));
    } finally {
      setPending((p) => { const { [key]: _drop, ...rest } = p; return rest; });
    }
  }

  return (
    <section className="card stack" aria-labelledby="lesson-title">
      <h2 id="lesson-title">Занятие и параметры</h2>
      {error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error}</div>}

      <form className="field" onSubmit={submitTimer} noValidate>
        <label htmlFor="minutes">Таймер занятия, минут</label>
        <div className="row inputs">
          <input id="minutes" name="minutes" type="text" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)}
            aria-invalid={minutesError ? true : undefined} aria-describedby={minutesError ? 'minutes-error' : 'minutes-hint'} />
          <button type="submit" className="btn">Включить таймер</button>
          <button type="button" className="btn" onClick={() => setTimer(null)} disabled={!game.lessonEnd}>Сбросить</button>
        </div>
        {minutesError ? <div className="error" id="minutes-error">{minutesError}</div>
          : <div className="hint" id="minutes-hint">{game.lessonEnd ? `Занятие закончится в ${clock(game.lessonEnd)}. Игроки видят, сколько минут осталось.` : 'Таймер не включён. Игроки видят оставшееся время в шапке.'}</div>}
      </form>

      <div className="stack">
        {SWITCHES.map((s) => {
          const checked = pending[s.key] ?? game.options[s.key];
          return (
            <div key={s.key} className="field">
              <div className="choice">
                <input id={`opt-${s.key}`} name={s.key} type="checkbox" role="switch" checked={checked} aria-describedby={`opt-${s.key}-hint`}
                  onChange={(e) => toggle(s.key, e.target.checked)} />
                <label htmlFor={`opt-${s.key}`}>{s.label}</label>
              </div>
              <div className="hint" id={`opt-${s.key}-hint`}>{s.hint}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
