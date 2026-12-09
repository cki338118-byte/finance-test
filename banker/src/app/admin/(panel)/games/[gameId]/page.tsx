'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { AddBotCard } from '@/components/admin/AddBotCard';
import { AddTeamForm } from '@/components/admin/AddTeamForm';
import { BanksTable } from '@/components/admin/BanksTable';
import { DeleteGameCard } from '@/components/admin/DeleteGameCard';
import { GameControls } from '@/components/admin/GameControls';
import { GameNav } from '@/components/admin/GameNav';
import { LessonPanel } from '@/components/admin/LessonPanel';
import { PasswordsCard, type PasswordRow } from '@/components/admin/PasswordsCard';
import { Ranking } from '@/components/admin/Ranking';
import type { AdminGameResponse } from '@/lib/admin-types';
import { useApi } from '@/lib/client/useApi';
import { plural } from '@/lib/format';

const STATUS = { draft: ['Черновик', 'neutral'], running: ['Идёт', 'green'], paused: ['На паузе', 'yellow'], finished: ['Завершена', 'neutral'] } as const;

/** Панель игры: ход, занятие и параметры, таблица банков; обновляется сама каждые 5 секунд. */
export default function AdminGamePage() {
  const { gameId } = useParams<{ gameId: string }>();
  const { data, error, reload } = useApi<AdminGameResponse>(`/api/admin/games/${gameId}`, { pollMs: 5_000 });
  const [passwords, setPasswords] = useState<{ title: string; rows: PasswordRow[] } | null>(null);

  if (!data) {
    return (
      <div className="stack">
        <p><Link href="/admin">← Все игры</Link></p>
        {error
          ? <div className="alert danger" role="alert">{error.status === 404 ? 'Игра не найдена. Возможно, её удалили или адрес набран неверно.' : error.message}</div>
          : <p className="muted" role="status">Загружаем игру…</p>}
        {error?.status === 404 && <p><Link className="btn" href="/admin">Все игры</Link></p>}
      </div>
    );
  }

  const { game, banks } = data;
  const [word, cls] = STATUS[game.status];
  return (
    <div className="stack">
      <p className="no-print"><Link href="/admin">← Все игры</Link></p>
      <header className="stack" data-testid="game-header">
        <div className="row between">
          <h1>{game.name}</h1>
          <span className={`badge ${cls}`}>{word}</span>
        </div>
        <p className="muted">{`День ${Math.min(game.day, game.totalDays)} из ${game.totalDays} · ${game.teams} ${plural(game.teams, 'команда', 'команды', 'команд')}`}</p>
        {error && <div className="alert warn" role="status">Нет связи с сервером: показаны прежние данные.</div>}
      </header>
      <GameNav gameId={game.id} current="panel" />

      {passwords && (
        <PasswordsCard title={passwords.title} rows={passwords.rows} onClose={() => setPasswords(null)} />
      )}
      <GameControls game={game} onChanged={reload} />
      <LessonPanel game={game} onChanged={reload} />
      {game.status === 'finished' && <Ranking banks={banks} />}
      <BanksTable gameId={game.id} banks={banks} onPasswords={(title, rows) => setPasswords({ title, rows })} onChanged={reload} />
      {game.status === 'draft' && (
        <AddTeamForm gameId={game.id} existing={banks.map((b) => b.name)} onAdded={(name, password) => { setPasswords({ title: `Пароль команды «${name}»`, rows: [{ name, password }] }); reload(); }} />
      )}
      {game.status === 'draft' && !banks.some((b) => b.bot) && <AddBotCard gameId={game.id} onAdded={reload} />}
      <DeleteGameCard gameId={game.id} name={game.name} />
    </div>
  );
}
