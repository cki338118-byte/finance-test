'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { MeResponse } from '@/lib/api-types';
import { api } from '@/lib/client/api';
import { useApi } from '@/lib/client/useApi';
import { MeContext } from './MeContext';
import { Toast } from './Toast';
import { TopBar } from './TopBar';

export const NAV: { href: string; label: string }[] = [
  { href: '/bank', label: 'Главная' },
  { href: '/bank/calendar', label: 'Календарь денег' },
  { href: '/bank/risks', label: 'Риски' },
  { href: '/bank/earnings', label: 'Сколько я зарабатываю' },
  { href: '/bank/finance', label: 'Финансы' },
  { href: '/bank/history', label: 'История' },
  { href: '/bank/rating', label: 'Рейтинг' },
  { href: '/bank/help', label: 'Справка' },
];

/** Каркас страниц игрока: шапка, навигация, предупреждения о паузе и лицензии, уведомление о новом дне. */
export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [menu, setMenu] = useState(false);
  const { data: me, error } = useApi<MeResponse>('/api/me', { pollMs: 5_000 });
  const [toast, setToast] = useState<string | null>(null);
  const lastDay = useRef<number | null>(null);

  useEffect(() => setMenu(false), [path]);
  useEffect(() => {
    if (!me) return;
    if (lastDay.current !== null && me.game.day > lastDay.current) setToast(`Наступил день ${Math.min(me.game.day, me.game.totalDays)}. Проверьте платежи в календаре.`);
    lastDay.current = me.game.day;
  }, [me]);

  if (!me) {
    return (
      <main className="page">
        {error ? <div className="alert danger" role="alert">{error.message}</div> : <p className="muted" role="status">Загружаем данные банка…</p>}
      </main>
    );
  }

  const notice =
    me.bank.status === 'revoked' ? { cls: 'danger', text: 'Лицензия банка отозвана. Операции остановлены.' }
      : me.game.status === 'paused' && me.game.day > me.game.totalDays
        ? { cls: 'info', text: `Все ${me.game.totalDays} дней игры пройдены, операции закрыты. Преподаватель подводит итоги — результат на странице «Рейтинг».` }
        : me.game.status === 'paused' ? { cls: 'warn', text: 'Игра на паузе: операции временно недоступны.' }
        : me.game.status === 'draft' ? { cls: 'info', text: 'Игра ещё не началась. Дождитесь, пока преподаватель её запустит.' }
          : me.game.status === 'finished' ? { cls: 'info', text: 'Игра завершена. Итоги — на странице «Рейтинг».' }
            : null;

  async function backToPanel() {
    // сессия просмотра закрывается, чтобы она не осталась в браузере преподавателя
    try { await api('/api/logout', { method: 'POST' }); } finally { window.location.assign(`/admin/games/${me!.game.id}`); }
  }

  return (
    <MeContext.Provider value={me}>
      <TopBar me={me} menuOpen={menu} onMenu={() => setMenu((m) => !m)} />
      <nav id="main-nav" className={`mainnav${menu ? ' open' : ''}`} aria-label="Разделы">
        {NAV.filter((n) => n.href !== '/bank/rating' || me.game.showRating).map((n) => {
          const active = n.href === '/bank' ? path === '/bank' : path.startsWith(n.href);
          return (
            <Link key={n.href} href={n.href} aria-current={active ? 'page' : undefined} className={active ? 'active' : undefined}>{n.label}</Link>
          );
        })}
      </nav>
      {me.viewer && (
        <div className="alert info banner row between" data-testid="viewer-banner">
          <span>{`Вы смотрите банк «${me.bank.name}» как администратор. Операции недоступны.`}</span>
          <button type="button" className="btn" onClick={backToPanel}>Вернуться в панель</button>
        </div>
      )}
      {notice && <div className={`alert ${notice.cls} banner`}>{notice.text}</div>}
      <main className="page">{children}</main>
      {toast && <Toast message={toast} onClose={() => setToast(null)} />}
    </MeContext.Provider>
  );
}
