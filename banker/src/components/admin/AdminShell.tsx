'use client';

import Link from 'next/link';
import { useEffect, type ReactNode } from 'react';
import { api, setUnauthorizedHandler } from '@/lib/client/api';
import { toggleTheme } from '@/lib/client/theme';

/** Каркас страниц преподавателя: шапка с названием панели, темой и выходом. Если вход истёк, любое действие ведёт на страницу входа. */
export function AdminShell({ children }: { children: ReactNode }) {
  useEffect(() => {
    setUnauthorizedHandler(() => window.location.assign('/admin/login'));
    return () => setUnauthorizedHandler(null);
  }, []);

  async function logout() {
    try { await api('/api/admin/logout', { method: 'POST' }); } finally { window.location.assign('/admin/login'); }
  }

  return (
    <>
      <header className="topbar no-print" data-testid="admin-topbar">
        <div className="topbar-main">
          <Link href="/admin" className="team"><strong>Панель преподавателя</strong></Link>
        </div>
        <div className="topbar-tools">
          <button type="button" className="btn" data-testid="theme-toggle" onClick={() => toggleTheme()}>Тема</button>
          <button type="button" className="btn" onClick={logout}>Выйти</button>
        </div>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
