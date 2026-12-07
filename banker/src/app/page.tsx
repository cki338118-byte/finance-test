'use client';

import { toggleTheme } from '@/lib/client/theme';

export default function Home() {
  return (
    <main className="page narrow">
      <h1>Банкир</h1>
      <p className="muted">Управляйте банком: сайт сам считает проценты, платежи, нормативы и риски.</p>
      <button type="button" className="btn" data-testid="theme-toggle" onClick={() => toggleTheme()}>
        Сменить тему
      </button>
    </main>
  );
}
