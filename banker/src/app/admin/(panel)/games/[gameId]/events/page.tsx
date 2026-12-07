'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { EVENT_SPECS, EventForm, type EventContext } from '@/components/admin/EventForm';
import { GameNav } from '@/components/admin/GameNav';
import type { AdminEventsResponse, AdminGameResponse, SettingsPage } from '@/lib/admin-types';
import { useApi } from '@/lib/client/useApi';

/** События администратора: восемь карточек и список проведённых (в том числе случайных дефолтов, помеченных «автоматически»). */
export default function AdminEventsPage() {
  const { gameId } = useParams<{ gameId: string }>();
  const game = useApi<AdminGameResponse>(`/api/admin/games/${gameId}`, { pollMs: 5_000 });
  const settings = useApi<SettingsPage>(`/api/admin/games/${gameId}/settings`);
  const events = useApi<AdminEventsResponse>(`/api/admin/games/${gameId}/events`, { pollMs: 5_000 });

  if (!game.data || !settings.data) {
    const err = game.error ?? settings.error;
    return (
      <div className="stack">
        <p><Link href="/admin">← Все игры</Link></p>
        {err
          ? <div className="alert danger" role="alert">{err.status === 404 ? 'Игра не найдена. Возможно, её удалили или адрес набран неверно.' : err.message}</div>
          : <p className="muted" role="status">Загружаем игру…</p>}
      </div>
    );
  }

  const { game: g, banks } = game.data;
  const playing = g.status === 'running' || g.status === 'paused';
  const ctx: EventContext = {
    gameId, day: Math.min(g.day, g.totalDays), fxRate: settings.data.fxRate,
    banks: banks.map((b) => ({ id: b.id, name: b.name })),
    borrowers: settings.data.borrowers.map((b) => ({ id: b.id, name: b.name, rating: b.rating })),
  };
  return (
    <div className="stack">
      <p className="no-print"><Link href={`/admin/games/${gameId}`}>← К панели игры</Link></p>
      <h1>{`События игры «${g.name}»`}</h1>
      <GameNav gameId={gameId} current="events" />
      {g.status === 'draft' && <div className="alert info" role="note">Игра ещё не началась. Начните игру на странице «Панель», и события станут доступны.</div>}
      {g.status === 'finished' && <div className="alert info" role="note">Игра завершена: события больше недоступны. Ниже — всё, что было проведено.</div>}
      <p className="muted">События меняют игру для всех выбранных команд сразу, и отменить их нельзя. Каждое нажатие «Применить» — отдельное событие.</p>

      <div className="grid cols-2">
        {EVENT_SPECS.map((s) => <EventForm key={s.type} type={s.type} ctx={ctx} disabled={!playing} onApplied={() => { events.reload(); game.reload(); }} />)}
      </div>

      <section className="card stack" aria-labelledby="applied-title">
        <h2 id="applied-title">Проведённые события</h2>
        {!events.data && <p className="muted" role="status">Загружаем список…</p>}
        {events.data && events.data.events.length === 0 && <p className="muted">Событий пока не было.</p>}
        <ul className="plain-list">
          {events.data?.events.map((e) => (
            <li key={e.id} data-testid="event-row">
              <strong>{`День ${e.day} · ${e.title}`}</strong>{e.auto && <> <span className="badge neutral">автоматически</span></>}
              <div>{e.description}</div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
