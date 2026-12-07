'use client';

import { useState, type FormEvent } from 'react';
import type { CreatedGameResponse } from '@/lib/admin-types';
import { ApiFailure, api } from '@/lib/client/api';

type Errors = Partial<Record<'name' | 'totalDays' | 'teams', string>>;
const lower = (s: string) => s.toLocaleLowerCase('ru');
const clip = (s: string) => (s.length > 20 ? `${s.slice(0, 20)}…` : s);

/** Проверка до отправки; правила те же, что на сервере, чтобы ошибка появлялась сразу и у нужного поля. */
export function validateNewGame(name: string, daysText: string, teamsText: string): { errors: Errors; teams: string[]; totalDays: number } {
  const errors: Errors = {};
  const title = name.trim();
  if (!title) errors.name = 'Введите название игры.';
  else if (title.length > 80) errors.name = 'Название игры — не больше 80 знаков.';
  const dayValue = daysText.trim();
  const totalDays = /^\d{1,4}$/.test(dayValue) ? Number(dayValue) : NaN;
  if (!(totalDays >= 5 && totalDays <= 120)) errors.totalDays = 'Число дней игры — целое число от 5 до 120.';
  const teams = teamsText.split('\n').map((t) => t.trim()).filter(Boolean);
  if (teams.length === 0) errors.teams = 'Укажите хотя бы одну команду: по одной в строке.';
  else if (teams.length > 40) errors.teams = `Команд должно быть не больше 40, сейчас их ${teams.length}.`;
  else {
    const long = teams.find((t) => t.length > 40);
    const seen = new Map<string, string>();
    let dup: string | null = null;
    for (const t of teams) {
      const first = seen.get(lower(t));
      if (first !== undefined && dup === null) dup = first;
      if (first === undefined) seen.set(lower(t), t);
    }
    if (long) errors.teams = `Название команды «${clip(long)}» длиннее 40 знаков: сократите его.`;
    else if (dup !== null) errors.teams = `Название команды «${dup}» повторяется: названия должны отличаться (регистр не важен).`;
  }
  return { errors, teams, totalDays };
}

/** Форма «Новая игра»: название, число дней, команды по одной в строке. */
export function NewGameForm({ onCreated }: { onCreated: (game: CreatedGameResponse, name: string) => void }) {
  const [name, setName] = useState('');
  const [days, setDays] = useState('30');
  const [teams, setTeams] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const v = validateNewGame(name, days, teams);
    setErrors(v.errors);
    setFailure(null);
    if (Object.keys(v.errors).length) return;
    setBusy(true);
    try {
      const res = await api<CreatedGameResponse>('/api/admin/games', { method: 'POST', body: { name: name.trim(), totalDays: v.totalDays, teams: v.teams } });
      onCreated(res, name.trim());
      setName('');
      setTeams('');
    } catch (err) {
      setFailure(err instanceof ApiFailure ? err.message : 'Что-то пошло не так. Попробуйте ещё раз.');
    } finally {
      setBusy(false);
    }
  }

  const describe = (field: keyof Errors, hint: string) => (errors[field] ? `${field}-error` : hint);
  return (
    <form className="card stack no-print" onSubmit={submit} noValidate aria-labelledby="new-game-title">
      <h2 id="new-game-title">Новая игра</h2>
      <div className="field">
        <label htmlFor="name">Название игры</label>
        <input id="name" name="name" type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={200}
          aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? 'name-error' : undefined} />
        {errors.name && <div className="error" id="name-error">{errors.name}</div>}
      </div>
      <div className="field">
        <label htmlFor="totalDays">Сколько дней идёт игра</label>
        <input id="totalDays" name="totalDays" type="text" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)}
          aria-invalid={errors.totalDays ? true : undefined} aria-describedby={describe('totalDays', 'totalDays-hint')} />
        {errors.totalDays ? <div className="error" id="totalDays-error">{errors.totalDays}</div> : <div className="hint" id="totalDays-hint">Целое число от 5 до 120. Обычно — 30.</div>}
      </div>
      <div className="field">
        <label htmlFor="teams">Команды</label>
        <textarea id="teams" name="teams" rows={6} value={teams} onChange={(e) => setTeams(e.target.value)}
          aria-invalid={errors.teams ? true : undefined} aria-describedby={describe('teams', 'teams-hint')} />
        {errors.teams ? <div className="error" id="teams-error">{errors.teams}</div> : <div className="hint" id="teams-hint">По одной команде в строке, не больше 40. Название будут вводить игроки при входе.</div>}
      </div>
      {failure && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{failure}</div>}
      <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Создаём…' : 'Создать игру'}</button>
    </form>
  );
}
