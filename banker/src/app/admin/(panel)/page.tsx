'use client';

import Link from 'next/link';
import { useState } from 'react';
import { DemoCard } from '@/components/admin/DemoCard';
import { NewGameForm } from '@/components/admin/NewGameForm';
import { PasswordsCard } from '@/components/admin/PasswordsCard';
import type { AdminGameRow, AdminGamesResponse, CreatedDemoResponse, CreatedGameResponse } from '@/lib/admin-types';
import { useApi } from '@/lib/client/useApi';
import { plural } from '@/lib/format';

const STATUS: Record<AdminGameRow['status'], { word: string; cls: string }> = {
  draft: { word: 'Черновик', cls: 'neutral' },
  running: { word: 'Идёт', cls: 'green' },
  paused: { word: 'На паузе', cls: 'yellow' },
  finished: { word: 'Завершена', cls: 'neutral' },
};

function GameRow({ game }: { game: AdminGameRow }) {
  const s = STATUS[game.status];
  return (
    <article className="card game-row" data-testid="game-row">
      <div className="row between">
        <h2>{game.name}</h2>
        <span className={`badge ${s.cls}`}>{s.word}</span>
      </div>
      <p className="muted">
        {`День ${Math.min(game.day, game.totalDays)} из ${game.totalDays} · ${game.teams} ${plural(game.teams, 'команда', 'команды', 'команд')}`}
      </p>
      <Link className="btn primary" href={`/admin/games/${game.id}`} aria-label={`Открыть игру «${game.name}»`}>Открыть</Link>
    </article>
  );
}

/** Список игр и создание новой. Пароли команд показываются один раз сразу после создания и нигде больше не хранятся. */
export default function AdminGamesPage() {
  const { data, error, reload } = useApi<AdminGamesResponse>('/api/admin/games', { pollMs: 10_000 });
  const [created, setCreated] = useState<{ game: CreatedGameResponse; name: string } | null>(null);
  const [demoStyles, setDemoStyles] = useState<{ name: string; style: string }[] | null>(null);

  return (
    <div className="stack">
      <h1>Игры</h1>
      {created && (
        <PasswordsCard title={`Пароли команд: «${created.name}»`} rows={created.game.teams.map((t) => ({ name: t.name, password: t.password }))} onClose={() => { setCreated(null); setDemoStyles(null); }}>
          {demoStyles && (
            <div className="no-print">
              <h3>Что делает каждый банк</h3>
              <ul className="plain-list" data-testid="demo-styles">
                {demoStyles.map((d) => <li key={d.name}><strong>{d.name}.</strong> {d.style}</li>)}
              </ul>
            </div>
          )}
          <p className="no-print"><Link className="btn" href={`/admin/games/${created.game.gameId}`}>Открыть игру</Link></p>
        </PasswordsCard>
      )}
      <div className="stack no-print">
        {error && !data && <div className="alert danger" role="alert">{error.message}</div>}
        {!data && !error && <p className="muted" role="status">Загружаем игры…</p>}
        {data && data.games.length === 0 && <p className="card soft">Игр пока нет. Создайте первую игру в форме ниже.</p>}
        {data?.games.map((g) => <GameRow key={g.id} game={g} />)}
      </div>
      <DemoCard onCreated={(demo) => {
        setDemoStyles(demo.teams.map((t) => ({ name: t.name, style: t.style })));
        setCreated({ game: { gameId: demo.gameId, teams: demo.teams }, name: 'Демо-игра' });
        reload();
      }} />
      <NewGameForm onCreated={(game, name) => { setDemoStyles(null); setCreated({ game, name }); reload(); }} />
    </div>
  );
}
