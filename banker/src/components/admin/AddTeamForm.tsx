'use client';

import { useState, type FormEvent } from 'react';
import { api } from '@/lib/client/api';
import { adminErrorText } from './errors';

/** Добавить команду в игру, пока она в черновике: пароль возвращается один раз. */
export function AddTeamForm({ gameId, existing, onAdded }: { gameId: string; existing: string[]; onAdded: (name: string, password: string) => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const title = name.trim();
    setFailure(null);
    if (!title) return setError('Введите название команды.');
    if (title.length > 40) return setError('Название команды — не больше 40 знаков.');
    if (existing.some((n) => n.toLocaleLowerCase('ru') === title.toLocaleLowerCase('ru'))) return setError(`Команда «${title}» уже есть: названия должны отличаться (регистр не важен).`);
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ name: string; password: string }>(`/api/admin/games/${gameId}/teams`, { method: 'POST', body: { name: title } });
      setName('');
      onAdded(r.name, r.password);
    } catch (err) {
      setFailure(adminErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={submit} noValidate aria-labelledby="add-team-title">
      <h2 id="add-team-title">Добавить команду</h2>
      <div className="field">
        <label htmlFor="teamName">Название новой команды</label>
        <div className="row inputs">
          <input id="teamName" name="teamName" type="text" value={name} onChange={(e) => setName(e.target.value)}
            aria-invalid={error ? true : undefined} aria-describedby={error ? 'teamName-error' : undefined} />
          <button type="submit" className="btn" disabled={busy}>Добавить команду</button>
        </div>
        {error && <div className="error" id="teamName-error">{error}</div>}
      </div>
      {failure && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{failure}</div>}
    </form>
  );
}
