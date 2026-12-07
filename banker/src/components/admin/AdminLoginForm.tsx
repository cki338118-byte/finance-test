'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiFailure, api, setUnauthorizedHandler } from '@/lib/client/api';
import { toggleTheme } from '@/lib/client/theme';

export function AdminLoginForm() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Неверный пароль — это ответ 401, но не «сессия истекла»: со страницы входа никуда не уводим.
  useEffect(() => {
    setUnauthorizedHandler(() => {});
    return () => setUnauthorizedHandler(null);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!password) {
      setError('Укажите пароль.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('/api/admin/login', { method: 'POST', body: { password } });
      router.replace('/admin');
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiFailure ? err.message : 'Что-то пошло не так. Попробуйте ещё раз.');
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={submit} noValidate>
      <h2>Вход для преподавателя</h2>
      <div className="field">
        <label htmlFor="admin-password">Пароль</label>
        <input id="admin-password" name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      {error && <div className="alert danger" role="alert"><span aria-hidden="true">✕ </span>{error}</div>}
      <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Входим…' : 'Войти'}</button>
      <button type="button" className="btn link" data-testid="theme-toggle" onClick={() => toggleTheme()}>Сменить тему</button>
    </form>
  );
}
