'use client';

import { useCallback, useEffect, useState } from 'react';
import type { MeResponse, NewsView } from '@/lib/api-types';
import { plural } from '@/lib/format';
import { api } from '@/lib/client/api';
import { toggleTheme } from '@/lib/client/theme';
import { useApi } from '@/lib/client/useApi';

const SEEN_KEY = 'banker-news-seen';

export const daysLeftText = (n: number): string =>
  `${plural(n, 'остался', 'осталось', 'осталось')} ${n} ${plural(n, 'день', 'дня', 'дней')}`;

function minutesLeft(lessonEnd: string, now: number): number {
  return Math.max(0, Math.ceil((new Date(lessonEnd).getTime() - now) / 60_000));
}

function readSeen(): number {
  try { return Number(localStorage.getItem(SEEN_KEY) ?? 0) || 0; } catch { return 0; }
}

/** Шапка: команда, игровой день, время занятия, новости, тема и выход. */
export function TopBar({ me, menuOpen, onMenu }: { me: MeResponse; menuOpen: boolean; onMenu: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  // таймер, включённый или изменённый преподавателем позже, должен сразу показывать верные минуты, а не ждать очередного тика
  const lessonEnd = me.game.lessonEnd;
  useEffect(() => { setNow(Date.now()); }, [lessonEnd]);

  const { data: news } = useApi<{ items: NewsView[] }>('/api/bank/news', { pollMs: 15_000 });
  const [seen, setSeen] = useState(0);
  const [open, setOpen] = useState(false);
  useEffect(() => setSeen(readSeen()), []);
  const items = news?.items ?? [];
  const unread = items.filter((n) => n.id > seen).length;
  const markSeen = useCallback(() => {
    const top = items.reduce((m, n) => Math.max(m, n.id), 0);
    setSeen(top);
    try { localStorage.setItem(SEEN_KEY, String(top)); } catch { /* приватный режим */ }
  }, [items]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); markSeen(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, markSeen]);

  async function logout() {
    try { await api('/api/logout', { method: 'POST' }); } finally { window.location.assign('/'); }
  }

  const g = me.game;
  return (
    <header className="topbar" data-testid="topbar">
      <div className="topbar-main">
        <button type="button" className="btn menu-btn" aria-expanded={menuOpen} aria-controls="main-nav" onClick={onMenu}>Меню</button>
        <strong className="team">{me.bank.name}</strong>
        <span className="muted topbar-day">
          {`День ${Math.min(g.day, g.totalDays)} из ${g.totalDays} · ${daysLeftText(g.daysLeft)}`}
        </span>
        {g.lessonEnd && (
          <span className="badge neutral" data-testid="lesson-timer">
            {minutesLeft(g.lessonEnd, now) > 0 ? `Занятие: ${minutesLeft(g.lessonEnd, now)} мин` : 'Занятие закончилось'}
          </span>
        )}
      </div>
      <div className="topbar-tools">
        <div className="bell">
          <button
            type="button" className="btn" aria-expanded={open} aria-label={unread ? `Новости, непрочитанных: ${unread}` : 'Новости'}
            onClick={() => { if (open) markSeen(); setOpen(!open); }}
          >
            <span aria-hidden="true">🔔</span>
            {unread > 0 && <span className="count" data-testid="news-count">{unread}</span>}
          </button>
          {open && (
            <div className="news-panel card" role="region" aria-label="Новости">
              {items.length === 0 && <p className="muted">Новостей пока нет.</p>}
              <ul>
                {items.slice(0, 20).map((n) => (
                  <li key={n.id}><span className="muted small">{`День ${n.day}`}</span><br />{n.text}</li>
                ))}
              </ul>
              <button type="button" className="btn link" onClick={() => { setOpen(false); markSeen(); }}>Закрыть</button>
            </div>
          )}
        </div>
        <button type="button" className="btn" data-testid="theme-toggle" onClick={() => toggleTheme()}>Тема</button>
        <button type="button" className="btn" onClick={logout}>Выйти</button>
      </div>
    </header>
  );
}
