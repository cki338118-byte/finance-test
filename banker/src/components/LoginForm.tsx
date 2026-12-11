'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ApiFailure, api } from '@/lib/client/api';
import { toggleTheme } from '@/lib/client/theme';

export function LoginForm() {
  const router = useRouter();
  const [team, setTeam] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!team.trim() || !password) {
      setError('Укажите название команды и пароль.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('/api/login', { method: 'POST', body: { team: team.trim(), password } });
      router.replace('/bank');
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'Что-то пошло не так. Попробуйте ещё раз.');
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={submit} noValidate>
      <h2>Вход для команды</h2>
      <div className="field">
        <label htmlFor="team">Название команды</label>
        <input id="team" name="team" type="text" autoComplete="username" value={team} onChange={(e) => setTeam(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="password">Пароль</label>
        <input id="password" name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      {error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error}</div>}
      <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Входим…' : 'Войти'}</button>
      <button type="button" className="btn link" data-testid="theme-toggle" onClick={() => toggleTheme()}>Сменить тему</button>
      <p className="small"><Link href="/rules">Как это считается</Link></p>
    </form>
  );
}
